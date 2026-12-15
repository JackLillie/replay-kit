package dev.replaykit

import java.io.Closeable
import java.util.ArrayDeque
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit
import kotlin.math.roundToInt

/**
 * Explicit Android heatmap and funnel events. Starts opted out. Use one long-lived
 * client, grant consent before starting a session and close it when finished.
 *
 * Public calls are thread-safe and never wait for HTTP. All dimensions are in dp.
 */
class ReplayClient(
    apiBaseUrl: String,
    buildId: String = "android-app",
    clientKey: String? = null,
    funnelStages: List<String> = listOf("entry", "engage", "signup", "paywall", "checkout", "paid"),
    flushImmediateStages: Set<String> = setOf("checkout", "paid"),
    private val maxOfflineQueue: Int = 25,
    private val maxRetriesPerBatch: Int = 5,
    private val requestTimeoutMs: Int = 15_000,
    private val flushIntervalMs: Long = 15_000,
    private val transport: ReplayTransport = UrlConnectionTransport,
    private val clockMs: () -> Long = { System.nanoTime() / 1_000_000 },
) : Closeable {
    private val url = heatmapUrl(apiBaseUrl)
    private val build = identifier(buildId, 64) ?: "android-app"
    private val stages = funnelStages.toList()
    private val immediate = flushImmediateStages.toSet()
    private val headers = buildMap {
        put("Content-Type", "application/json")
        put("User-Agent", "ReplayKit/Android")
        put("x-replay-platform", "android")
        if (!clientKey.isNullOrBlank()) {
            require(clientKey.length <= 1024 && clientKey.all { it in '!'..'~' }) { "Invalid replay client header" }
            put("x-replay-client-key", clientKey)
        }
    }

    init {
        val stagePattern = Regex("[a-z0-9_:-]{1,64}")
        require(stages.isNotEmpty() && stages.distinct().size == stages.size &&
            stages.all { it.matches(stagePattern) && identifier(it, 64) == it }) {
            "Provide an ordered list of unique, valid replay stages"
        }
        require(maxOfflineQueue in 1..200 && maxRetriesPerBatch in 1..20)
        require(requestTimeoutMs in 50..60_000 && flushIntervalMs >= 0)
    }

    private class Batch(val request: ReplayRequest, var attempts: Int = 0)

    // Keep at most one drain runnable scheduled, even if a blocked network call
    // overlaps thousands of flushes. The bounded queue includes the active batch.
    internal val worker = ScheduledThreadPoolExecutor(1, { task ->
        Thread(task, "ReplayKit").apply { isDaemon = true }
    }).apply { removeOnCancelPolicy = true }
    private val queue = ArrayDeque<Batch>()
    private var session: Session? = null
    private var consented = false
    private var backgrounded = false
    private var draining = false
    private var retryAt: Long? = null
    private var timer: ScheduledFuture<*>? = null

    val sessionId: String? @Synchronized get() = session?.id
    val queuedBatchCount: Int @Synchronized get() = queue.size

    @Synchronized
    fun grantConsent() {
        if (!worker.isShutdown) consented = true
    }

    /** Discard all unsent data. A request already written to the network cannot be recalled. */
    @Synchronized
    fun revokeConsent() {
        consented = false
        session = null
        queue.forEach { it.request.isCancelled = true }
        queue.clear()
        retryAt = null
        updateTimer()
    }

    /** Return a new random session ID or null if inactive or the screen is invalid. */
    @Synchronized
    fun startSession(
        screen: String,
        viewportW: Int,
        viewportH: Int,
        locale: String? = null,
        variant: String? = null,
        utm: UtmTags? = null,
        initialStage: String? = null,
    ): String? {
        if (!consented || backgrounded) return null
        if (session != null) {
            enqueueAndSend(force = false)
            session = null
            updateTimer()
        }
        val path = screenPath(screen) ?: return null
        val next = Session(path, viewportW, viewportH, build, locale, variant, utm, initialStage, stages, clockMs())
        session = next
        updateTimer()
        if (initialStage in immediate) enqueueAndSend(force = true)
        return next.id
    }

    /** A valid screen can start a visit. An invalid screen ends collection for the previous one. */
    @Synchronized
    fun trackScreen(screen: String, stage: String? = null, viewportW: Int? = null, viewportH: Int? = null) {
        if (!consented || backgrounded) return
        val current = session
        if (current == null || current.expired(clockMs())) {
            startSession(screen, viewportW ?: current?.width ?: 390, viewportH ?: current?.height ?: 844,
                initialStage = stage)
            return
        }
        val path = screenPath(screen) ?: return endSession()
        current.screen(path, stage, clockMs())
        flushIfNeeded(current, stage)
    }

    /** Pass a confirmed tap relative to the same viewport as the supplied dimensions. */
    @Synchronized
    fun trackTap(
        x: Float,
        y: Float,
        screenWidth: Float,
        screenHeight: Float,
        targetKey: String? = null,
        sectionKey: String? = null,
        interactive: Boolean = true,
        ctaLabel: String? = null,
    ) {
        if (!x.isFinite() || !y.isFinite() || !screenWidth.isFinite() || !screenHeight.isFinite()) return
        if (screenWidth <= 0 || screenHeight <= 0 || x !in 0f..screenWidth || y !in 0f..screenHeight) return
        if (x == 0f && y.roundToInt() == 0) return
        record { tap(x, y, screenWidth, screenHeight, targetKey, sectionKey, interactive, ctaLabel, clockMs()) }
    }

    @Synchronized
    fun trackScroll(scrollPct: Int, sectionKey: String? = null) = record {
        scroll(scrollPct, sectionKey, clockMs())
    }

    @Synchronized
    fun trackMilestone(name: String, stage: String) {
        val key = identifier(name, 120) ?: return
        record(stage) { milestone(key, stage, clockMs()) }
    }

    private inline fun record(stage: String? = null, action: Session.() -> Unit) {
        if (backgrounded) return
        var current = session ?: return
        if (current.expired(clockMs())) {
            startSession(current.lastPath, current.width, current.height)
            current = session ?: return
        }
        current.action()
        flushIfNeeded(current, stage)
    }

    private fun flushIfNeeded(current: Session, stage: String?) {
        val force = stage in immediate
        if (force || current.ready) enqueueAndSend(force)
    }

    @Synchronized
    fun onBackground() {
        if (backgrounded) return
        backgrounded = true
        updateTimer()
        flush()
    }

    @Synchronized
    fun onForeground() {
        if (!backgrounded) return
        backgrounded = false
        updateTimer()
        flush()
    }

    /** Queue remaining events, retaining retries and consent for the next session. */
    @Synchronized
    fun endSession() {
        flush()
        session = null
        updateTimer()
    }

    /** Schedule delivery now, bypassing automatic retry cooldown. */
    @Synchronized
    fun flush() {
        if (consented) enqueueAndSend(force = true)
    }

    /** Permanently opt out, discard pending work and shut down the worker. */
    @Synchronized
    override fun close() {
        revokeConsent()
        worker.shutdownNow()
    }

    private fun updateTimer() {
        if (backgrounded || !consented || flushIntervalMs == 0L || (session == null && queue.isEmpty())) {
            timer?.cancel(false)
            timer = null
        } else if (timer == null) {
            timer = worker.scheduleWithFixedDelay({
                synchronized(this) {
                    if (consented && !backgrounded) enqueueAndSend(force = false)
                }
            }, flushIntervalMs, flushIntervalMs, TimeUnit.MILLISECONDS)
        }
    }

    private fun enqueueAndSend(force: Boolean) {
        val now = clockMs()
        session?.takeBatch(now)?.let {
            if (queue.size == maxOfflineQueue) {
                queue.removeFirst().request.isCancelled = true
                retryAt = null
            }
            queue.addLast(Batch(ReplayRequest(url, headers, it, requestTimeoutMs)))
        }
        if (draining || queue.isEmpty() || (!force && retryAt?.let { now < it } == true)) return
        draining = true
        worker.execute(::drain)
    }

    private fun drain() {
        while (true) {
            val batch = synchronized(this) {
                queue.peekFirst() ?: run {
                    draining = false
                    updateTimer()
                    return
                }
            }
            val status = try {
                if (batch.request.isCancelled) 204 else transport.post(batch.request)
            } catch (_: Exception) {
                0 // Offline or timed out. Never log payloads or throw into the app.
            }
            synchronized(this) {
                // Revocation or eviction while posting can replace the head. A late
                // response must never remove a new session's batch or delay its send.
                if (queue.peekFirst() !== batch) return@synchronized
                val transient = status <= 0 || status == 408 || status == 425 ||
                    status == 429 || status >= 500
                if (transient && ++batch.attempts < maxRetriesPerBatch) {
                    val delay = (1_000L shl minOf(6, batch.attempts - 1)).coerceAtMost(60_000L)
                    retryAt = clockMs() + delay
                    draining = false
                    return
                }
                queue.removeFirst()
                retryAt = null
            }
        }
    }
}
