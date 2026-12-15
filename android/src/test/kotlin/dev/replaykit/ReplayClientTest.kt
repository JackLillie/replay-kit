package dev.replaykit

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.io.IOException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

private const val URL = "https://api.example.com/api/replays"
private fun ReplayClient.awaitWorker() = worker.submit {}.get(5, TimeUnit.SECONDS)
private fun ReplayRequest.json() = JSONObject(body)
private fun JSONObject.events() = getJSONArray("events").let { rows ->
    List(rows.length()) { rows.getJSONObject(it) }
}

class ReplayClientTest {
    private val requests = mutableListOf<ReplayRequest>()
    private val accept = ReplayTransport { requests.add(it); 202 }

    @Test fun sendsAndroidHeatmapWithRelativeTimesAndCumulativeSummary() {
        var now = 900L
        ReplayClient(
            "$URL///", buildId = "2.1.0", clientKey = "fixture-only", clockMs = { now },
            transport = accept, flushIntervalMs = 0,
        ).use { client ->
            assertNull(client.startSession("Disabled", 360, 720))
            client.grantConsent()
            val id = client.startSession(
                "Home", 360, 720, locale = "en-GB", variant = "a",
                utm = UtmTags(source = "link", campaign = "spring"),
            )!!
            assertTrue(id.matches(Regex("[0-9a-f]{32}")))
            now += 10
            client.trackScreen("Choose Plan", "paywall")
            now += 30
            client.trackTap(90f, 360f, 360f, 720f, "choose", "plans", ctaLabel = "subscribe")
            client.trackTap(92f, 364f, 360f, 720f)
            client.trackTap(92f, 365f, 360f, 720f)
            client.trackTap(10f, 70f, 360f, 720f, interactive = false)
            client.trackScroll(88, "plans")
            now += 100
            client.trackMilestone("order-created", "checkout")
            client.awaitWorker()

            val request = requests.single() // Immediate stage flushed without a timer.
            assertEquals("$URL/heatmap", request.url)
            assertEquals("android", request.headers["x-replay-platform"])
            assertEquals("application/json", request.headers["Content-Type"])
            assertEquals("fixture-only", request.headers["x-replay-client-key"])
            assertEquals(15_000, request.timeoutMs)
            val batch = request.json()
            assertEquals(id, batch.getString("sessionId"))
            assertEquals("android", batch.getString("platform"))
            assertEquals("screen:Home", batch.getString("path"))
            assertEquals("screen:Choose_Plan", batch.getString("lastPath"))
            assertEquals("checkout", batch.getString("furthestStage"))
            assertEquals("en-GB", batch.getString("locale"))
            assertEquals("spring", batch.getString("utmCampaign"))
            assertEquals("mobile", batch.getString("deviceType"))
            assertEquals(4, batch.getInt("clickCount"))
            assertEquals(1, batch.getInt("rageClickCount"))
            assertEquals(1, batch.getInt("deadClickCount"))
            assertTrue(batch.getBoolean("ctaClicked"))
            assertEquals("subscribe", batch.getString("ctaLabel"))
            assertEquals(88, batch.getInt("maxScrollPct"))
            assertEquals(140, batch.getInt("durationMs"))
            val events = batch.events()
            assertEquals(listOf("screen_view", "screen_view", "tap", "tap", "rage_tap",
                "dead_click", "section_view", "milestone"), events.map { it.getString("kind") })
            assertEquals(listOf(0, 10, 40, 40, 40, 40, 40, 140), events.map { it.getInt("tMs") })
            assertEquals(0.25, events[2].getDouble("pageXRatio"), 0.0)
            assertEquals(0.25, events[2].getDouble("relX"), 0.0)
            assertEquals(0.5, events[2].getDouble("relY"), 0.0)
            assertEquals(360, events[2].getInt("pageY"))

            // Feed the exact JSON and headers into the repository's server adapter.
            System.getProperty("replay.fixture")?.let {
                File(it).writeText(JSONObject().put("url", request.url)
                    .put("headers", JSONObject(request.headers)).put("body", request.body).toString())
            }

            client.trackMilestone("review", "entry")
            client.trackTap(360f, 720f, 360f, 720f, ctaLabel = "later")
            client.endSession()
            client.awaitWorker()
            assertNull(client.sessionId)
            val second = requests.last().json()
            assertEquals(2, second.events().size)
            assertEquals(5, second.getInt("clickCount"))
            assertEquals("checkout", second.getString("furthestStage"))
            assertEquals("subscribe", second.getString("ctaLabel"))
        }
    }

    @Test fun dropsSuspectLabelsSyntheticOriginsAndInvalidGeometry() {
        ReplayClient(URL, buildId = "user@example.test", transport = accept, flushIntervalMs = 0).use { client ->
            client.grantConsent()
            assertNull(client.startSession("foo@example.test", 360, 720))
            client.startSession("Safe", -1, 99_999, locale = "x", variant = "foo%40example.test",
                utm = UtmTags(term = "123-45-6789"))
            client.trackScreen("/offers?code=private#hidden", "unlisted")
            client.trackMilestone("Bearer abcdefghijklmnop", "paywall")
            repeat(3) { client.trackTap(0f, 0.4f, 360f, 640f) }
            client.trackTap(Float.NaN, 30f, 360f, 640f)
            client.trackTap(10f, 30f, Float.POSITIVE_INFINITY, 640f)
            client.trackTap(10f, 30f, 360f, 0f)
            client.trackTap(-1f, 30f, 360f, 640f)
            client.trackTap(10f, 650f, 360f, 640f)
            client.trackTap(20f, 30f, 360f, 640f, "user@example.test", "123-456-7890",
                ctaLabel = "https://example.test")
            client.flush()
            client.awaitWorker()
            val request = requests.single()
            assertFalse(request.headers.containsKey("x-replay-client-key"))
            val batch = request.json()
            assertEquals("screen:Safe", batch.getString("path"))
            assertEquals("android-app", batch.getString("buildId"))
            assertEquals("/offers", batch.getString("lastPath"))
            assertEquals("entry", batch.getString("furthestStage"))
            assertEquals(200, batch.getInt("viewportW"))
            assertEquals(10_000, batch.getInt("viewportH"))
            assertEquals(1, batch.getInt("clickCount"))
            assertEquals(3, batch.events().size)
            assertEquals("/offers", batch.events().last().getString("targetKey"))
            assertFalse(batch.getBoolean("ctaClicked"))
            assertFalse(Regex("example|123-|Bearer|private|hidden").containsMatchIn(request.body))
            client.trackScreen("alice@example.test")
            client.trackTap(30f, 30f, 360f, 640f)
            client.flush()
            client.awaitWorker()
            assertNull(client.sessionId)
            assertEquals(1, requests.size)
        }
    }

    @Test fun enforcesVisitBatchAndDurationLimits() {
        var now = 100L
        ReplayClient(URL, transport = accept, flushIntervalMs = 0, clockMs = { now }).use { client ->
            client.grantConsent()
            client.trackScreen("A", viewportW = 768, viewportH = 1024)
            val first = client.sessionId
            now += 1_500_000
            client.trackTap(Float.NaN, 30f, 768f, 1024f)
            assertEquals(first, client.sessionId)
            repeat(160) { client.trackScroll(120, "details") }
            client.flush()
            client.awaitWorker()
            val batches = requests.map { it.json() }
            val visits = batches.groupBy { it.getString("sessionId") }
            assertEquals(listOf(1, 160, 2), visits.values.map { visit -> visit.sumOf { it.events().size } })
            assertTrue(batches.all { it.events().size in 1..25 && it.getString("deviceType") == "tablet" })
            assertEquals(1_200_000L, batches.first().getLong("durationMs"))
            assertTrue(batches.drop(1).all { it.getLong("durationMs") == 0L && it.getInt("maxScrollPct") == 100 })
            assertTrue(batches.flatMap { it.events() }.all { it.getLong("tMs") == 0L })
        }
    }

    @Test fun separatesSessionsAndScrollOnlyUpdates() {
        var now = 0L
        ReplayClient(URL, funnelStages = listOf("first", "done"), transport = accept,
            flushIntervalMs = 0, clockMs = { now }).use { client ->
            client.grantConsent()
            val first = client.startSession("One", 1100, 900, initialStage = "done")
            client.trackTap(2f, 2f, 400f, 800f)
            client.trackTap(2f, 2f, 400f, 800f)
            val second = client.startSession("screen:Two", 420, 860)
            assertNotEquals(first, second)
            client.trackTap(2f, 2f, 400f, 800f)
            client.trackTap(2f, 2f, 400f, 800f)
            now += 1_001
            client.trackTap(2f, 2f, 400f, 800f)
            client.trackScreen("More")
            client.trackTap(2f, 2f, 400f, 800f)
            client.trackTap(2f, 2f, 400f, 800f)
            client.flush()
            client.trackScroll(78)
            client.flush()
            client.trackScroll(19)
            client.endSession()
            client.trackTap(2f, 2f, 400f, 800f)
            client.flush()
            client.awaitWorker()
            assertEquals(listOf(first, second, second), requests.map { it.json().getString("sessionId") })
            assertEquals("desktop", requests.first().json().getString("deviceType"))
            assertEquals("done", requests.first().json().getString("furthestStage"))
            val summary = requests.last().json()
            assertEquals("first", summary.getString("furthestStage"))
            assertEquals(0, summary.getInt("rageClickCount"))
            assertEquals(78, summary.getInt("maxScrollPct"))
            assertTrue(summary.events().isEmpty())
        }
    }

    @Test fun retriesWithCooldownAndDropsPermanentOrExhaustedBatches() {
        var now = 0L
        val send = ReplayTransport {
            requests.add(it)
            when (requests.size) {
                1 -> throw IOException("Offline")
                2 -> 429
                3 -> 503
                4 -> 413
                5 -> 204
                else -> 202
            }
        }
        ReplayClient(URL, transport = send, flushIntervalMs = 0, maxRetriesPerBatch = 3,
            clockMs = { now }).use { client ->
            client.grantConsent()
            client.startSession("A", 400, 800)
            client.flush()
            client.awaitWorker()
            assertEquals(1, client.queuedBatchCount)
            now = 999
            repeat(25) { client.trackScroll(10, "part") }
            client.awaitWorker()
            assertEquals(1, requests.size)
            assertEquals(2, client.queuedBatchCount)
            now = 1_000
            repeat(25) { client.trackScroll(20, "more") }
            client.awaitWorker()
            assertEquals(2, requests.size)
            assertEquals(3, client.queuedBatchCount)
            now = 2_999
            repeat(25) { client.trackScroll(30, "end") }
            client.awaitWorker()
            assertEquals(2, requests.size)
            client.flush()
            client.awaitWorker()
            assertEquals(6, requests.size)
            assertEquals(1, requests.take(3).map { it.body }.distinct().size)
            assertEquals(0, client.queuedBatchCount)
        }
    }

    @Test fun boundsQueueWhileOfflineAndDiscardsOnRevocation() {
        val send = ReplayTransport { requests.add(it); 503 }
        ReplayClient(URL, transport = send, flushIntervalMs = 0, maxOfflineQueue = 2).use { client ->
            client.grantConsent()
            client.startSession("One", 390, 844)
            client.flush()
            client.awaitWorker()
            client.trackScreen("Two")
            client.flush()
            client.awaitWorker()
            client.trackScreen("Three")
            client.flush()
            client.awaitWorker()
            assertEquals(2, client.queuedBatchCount)
            assertEquals("screen:Two", requests.last().json().getString("lastPath"))
            client.trackScreen("Four")
            client.revokeConsent()
            assertNull(client.sessionId)
            assertEquals(0, client.queuedBatchCount)
            client.grantConsent()
            client.flush()
            client.awaitWorker()
            assertEquals(3, requests.size)
        }
    }

    @Test fun revokingInFlightCannotResurrectOrDequeueAnotherVisit() {
        val started = CountDownLatch(1)
        val resume = CountDownLatch(1)
        val send = ReplayTransport {
            requests.add(it)
            if (requests.size == 1) {
                started.countDown()
                resume.await(5, TimeUnit.SECONDS)
                503
            } else 202
        }
        val client = ReplayClient(URL, transport = send, flushIntervalMs = 0)
        client.use {
            client.grantConsent()
            client.startSession("Before", 390, 844)
            client.flush()
            assertTrue(started.await(5, TimeUnit.SECONDS))
            client.trackScreen("Discard")
            repeat(100) { client.flush() }
            client.revokeConsent()
            assertTrue(requests.first().isCancelled)
            client.grantConsent()
            client.startSession("After", 390, 844)
            client.flush()
            resume.countDown()
            client.awaitWorker()
            assertEquals(listOf("screen:Before", "screen:After"), requests.map { it.json().getString("path") })
            assertEquals(0, client.queuedBatchCount)
        }
        client.grantConsent()
        assertNull(client.startSession("Closed", 390, 844))
        client.close()
    }

    @Test fun backgroundFlushesAndForegroundRetriesWithoutRecordingWhilePaused() {
        val send = ReplayTransport { requests.add(it); if (requests.size == 1) 503 else 202 }
        ReplayClient(URL, transport = send, flushIntervalMs = 0).use { client ->
            client.grantConsent()
            client.startSession("Visible", 390, 844)
            client.onBackground()
            client.awaitWorker()
            client.trackScreen("Paused")
            client.onBackground()
            assertNull(client.startSession("Hidden", 390, 844))
            assertEquals(1, client.queuedBatchCount)
            client.onForeground()
            client.awaitWorker()
            assertEquals(0, client.queuedBatchCount)
            assertEquals(2, requests.size)
            assertEquals(requests.first().body, requests.last().body)
        }
    }

    @Test fun timerRunsOffCallerThreadAndStopsOnRevoke() {
        val sent = CountDownLatch(1)
        val caller = Thread.currentThread()
        var sender: Thread? = null
        val send = ReplayTransport { sender = Thread.currentThread(); sent.countDown(); 202 }
        ReplayClient(URL, transport = send, flushIntervalMs = 20).use { client ->
            client.grantConsent()
            client.startSession("Home", 390, 844)
            assertTrue(sent.await(5, TimeUnit.SECONDS))
            assertNotSame(caller, sender)
            client.revokeConsent()
            client.awaitWorker()
            assertTrue(client.worker.queue.isEmpty())
        }
    }

    @Test fun validatesEndpointHeaderAndStagesBeforeRecording() {
        assertThrows(IllegalArgumentException::class.java) { ReplayClient("http://example.test") }
        assertThrows(IllegalArgumentException::class.java) { ReplayClient("$URL?token=value") }
        assertThrows(IllegalArgumentException::class.java) { ReplayClient(URL, clientKey = "x\r\ny") }
        assertThrows(IllegalArgumentException::class.java) { ReplayClient(URL, funnelStages = listOf("bad stage")) }
    }
}
