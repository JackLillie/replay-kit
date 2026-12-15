import XCTest
@testable import ReplayKitClient

private typealias Object = [String: Any]

@MainActor
private final class Fixture {
    var time: TimeInterval = 100
    var requests: [URLRequest] = []
    var statuses: [Int] = []
    var options = ReplayOptions()
    let size = CGSize(width: 400, height: 800)

    init() { options.flushInterval = 0 }

    func makeClient(
        platform: ReplayPlatform = .ios, buildID: String? = nil, key: String? = nil,
        post: ReplayPost? = nil
    ) throws -> ReplayClient {
        try ReplayClient(
            apiBaseURL: URL(string: "https://example.invalid/api/replays/")!,
            buildID: buildID, clientKey: key, options: options, platform: platform,
            now: { self.time }, post: post ?? { request in
                self.requests.append(request)
                let status = self.statuses.isEmpty ? 202 : self.statuses.removeFirst()
                if status == 0 { throw URLError(.timedOut) }
                return status
            }
        )
    }

    func batch(_ index: Int = 0) throws -> Object {
        let data = try XCTUnwrap(requests.dropFirst(index).first?.httpBody)
        return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? Object)
    }

    func events(_ index: Int = 0) throws -> [Object] {
        try XCTUnwrap(batch(index)["events"] as? [Object])
    }
}

@MainActor
final class ReplayClientTests: XCTestCase {
    func testNativeRequestAndTimeline() async throws {
        for platform in [ReplayPlatform.ios, .macos] {
            let f = Fixture()
            let client = try f.makeClient(platform: platform, buildID: "2.1.0", key: "public-test")
            client.setConsent(true)
            let id = try XCTUnwrap(client.startSession(
                screen: "  Start Here ", viewport: f.size, locale: "en-GB", variant: "A",
                campaign: .init(source: "store", medium: "referral", campaign: "spring")
            ))
            f.time += 0.25
            client.trackScreen("screen:Plans", stage: "paywall")
            f.time += 0.1
            client.trackTap(
                at: CGPoint(x: 100, y: 400), in: f.size, targetKey: "choose-plan",
                sectionKey: "plans", ctaLabel: "Choose"
            )
            client.trackTap(at: CGPoint(x: 101, y: 405), in: f.size, interactive: false)
            f.time += 0.9
            client.trackTap(at: CGPoint(x: 104, y: 399), in: f.size)
            client.trackScroll(84.7, sectionKey: "features")
            client.trackMilestone("selected", stage: "engage")
            f.time += 0.25
            await client.flush()
            await client.flush()
            XCTAssertEqual(f.requests.count, 1)
            let request = try XCTUnwrap(f.requests.first)
            XCTAssertEqual(request.httpMethod, "POST")
            XCTAssertEqual(request.url?.absoluteString, "https://example.invalid/api/replays/heatmap")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "application/json")
            XCTAssertEqual(request.value(forHTTPHeaderField: "x-replay-platform"), platform.rawValue)
            XCTAssertEqual(request.value(forHTTPHeaderField: "x-replay-client-key"), "public-test")
            XCTAssertNil(request.value(forHTTPHeaderField: "Cookie"))
            XCTAssertNil(request.value(forHTTPHeaderField: "Origin"))
            XCTAssertEqual(request.timeoutInterval, 15)
            let batch = try f.batch()
            XCTAssertEqual(batch["sessionId"] as? String, id)
            XCTAssertEqual(id.count, 32)
            XCTAssertEqual(batch["platform"] as? String, platform.rawValue)
            XCTAssertEqual(batch["buildId"] as? String, "2.1.0")
            XCTAssertEqual(batch["deviceType"] as? String, "mobile")
            XCTAssertEqual(batch["locale"] as? String, "en-GB")
            XCTAssertEqual(batch["variant"] as? String, "A")
            XCTAssertEqual(batch["utmCampaign"] as? String, "spring")
            XCTAssertEqual(batch["path"] as? String, "screen:Start_Here")
            XCTAssertEqual(batch["lastPath"] as? String, "screen:Plans")
            XCTAssertEqual(batch["furthestStage"] as? String, "paywall")
            XCTAssertEqual(batch["durationMs"] as? Int, 1500)
            XCTAssertEqual(batch["clickCount"] as? Int, 3)
            XCTAssertEqual(batch["rageClickCount"] as? Int, 1)
            XCTAssertEqual(batch["deadClickCount"] as? Int, 1)
            XCTAssertEqual(batch["maxScrollPct"] as? Int, 85)
            XCTAssertEqual(batch["ctaClicked"] as? Bool, true)
            XCTAssertEqual(batch["ctaLabel"] as? String, "Choose")
            let events = try f.events()
            XCTAssertEqual(events.compactMap { $0["kind"] as? String },
                           ["screen_view", "screen_view", "tap", "dead_click", "rage_tap", "section_view", "milestone"])
            XCTAssertEqual(events.compactMap { $0["tMs"] as? Int }, [0, 250, 350, 350, 1250, 1250, 1250])
            let tap = try XCTUnwrap(events.dropFirst(2).first)
            XCTAssertEqual(tap["relX"] as? Double, 0.25)
            XCTAssertEqual(tap["pageXRatio"] as? Double, 0.25)
            XCTAssertEqual(tap["relY"] as? Double, 0.5)
            XCTAssertEqual(tap["pageY"] as? Int, 400)
            XCTAssertEqual(tap["targetKey"] as? String, "choose-plan")
            XCTAssertEqual(tap["sectionKey"] as? String, "plans")

            // Optional handoff to apple/check-ingest.mjs, outside the package build.
            if let folder = ProcessInfo.processInfo.environment["REPLAY_KIT_FIXTURES"] {
                let fixture: Object = [
                    "url": try XCTUnwrap(request.url?.absoluteString),
                    "method": try XCTUnwrap(request.httpMethod),
                    "headers": try XCTUnwrap(request.allHTTPHeaderFields),
                    "body": String(decoding: try XCTUnwrap(request.httpBody), as: UTF8.self)
                ]
                let file = URL(fileURLWithPath: folder, isDirectory: true)
                    .appendingPathComponent("\(platform.rawValue).json")
                try JSONSerialization.data(withJSONObject: fixture).write(to: file, options: .atomic)
            }
        }
    }

    func testConsentAndRevocationDropPendingAndQueuedEvents() async throws {
        let f = Fixture()
        f.statuses = [503]
        let client = try f.makeClient()
        XCTAssertNil(client.startSession(screen: "Home", viewport: f.size))
        client.trackScreen("Other")
        await client.flush()
        XCTAssertTrue(f.requests.isEmpty)
        client.setConsent(true)
        client.trackScreen("Home")
        let first = try XCTUnwrap(client.sessionID)
        await client.flush()
        XCTAssertEqual(client.queuedBatchCount, 1)
        client.trackScreen("Next")
        client.revokeConsent()
        XCTAssertNil(client.sessionID)
        XCTAssertEqual(client.queuedBatchCount, 0)
        client.trackScreen("Off")
        await client.flush()
        XCTAssertEqual(f.requests.count, 1)
        client.setConsent(true)
        client.trackScreen("New")
        XCTAssertNotEqual(first, client.sessionID)
        await client.flush()
        XCTAssertEqual(f.requests.count, 2)
        XCTAssertEqual(try f.events(1).count, 1)
    }

    func testInvalidLabelsNeverReachTheWireOrKeepAPreviousScreenActive() async throws {
        let f = Fixture()
        let email = "person@example.invalid"
        let client = try f.makeClient(buildID: email)
        client.setConsent(true)
        for invalid in ["", "screen:", "/route?q=test", "//example.invalid", "reset%40invalid",
                        "token:synthetic", "Password:example", email] {
            XCTAssertNil(client.startSession(screen: invalid, viewport: f.size))
        }
        client.startSession(
            screen: "/pricing", viewport: f.size, locale: email, variant: "123-45-6789",
            campaign: .init(source: "https://example.invalid", campaign: email)
        )
        client.trackTap(at: CGPoint(x: 40, y: 40), in: f.size, targetKey: "basic-plan")
        client.trackTap(
            at: CGPoint(x: 5, y: 10), in: f.size, targetKey: email,
            sectionKey: "Bearer synthetic-test-token", ctaLabel: "1234 5678 1234 5678"
        )
        client.trackMilestone("user%40example.invalid", stage: "checkout")
        client.trackScreen("Login?token=private")
        XCTAssertNil(client.sessionID)
        client.trackTap(at: CGPoint(x: 5, y: 10), in: f.size)
        await client.flush()
        let batch = try f.batch()
        XCTAssertEqual(batch["path"] as? String, "/pricing")
        XCTAssertEqual(batch["buildId"] as? String, "ios-app")
        XCTAssertEqual(batch["furthestStage"] as? String, "entry")
        for field in ["locale", "variant", "utmSource", "utmCampaign", "ctaLabel"] {
            XCTAssertNil(batch[field])
        }
        let events = try f.events()
        XCTAssertEqual(events.count, 3)
        XCTAssertEqual(events.dropFirst().first?["targetKey"] as? String, "basic-plan")
        XCTAssertEqual(events.last?["targetKey"] as? String, "/pricing")
        XCTAssertNil(events.last?["sectionKey"])
        XCTAssertNil(f.requests.first?.value(forHTTPHeaderField: "x-replay-client-key"))
    }

    func testCoordinateBoundsAndScrollOnlyUpdates() async throws {
        let f = Fixture()
        let client = try f.makeClient()
        client.setConsent(true)
        client.startSession(screen: "Home", viewport: CGSize(width: CGFloat.nan, height: 20_000))
        for point in [CGPoint.zero, CGPoint(x: 0, y: 0.4), CGPoint(x: CGFloat.nan, y: 1)] {
            client.trackTap(at: point, in: f.size)
        }
        client.trackTap(at: CGPoint(x: 20, y: 30), in: .zero)
        client.trackTap(at: CGPoint(x: 1_000, y: 200_000), in: f.size)
        client.trackScroll(.nan, sectionKey: "ignored")
        await client.flush()
        XCTAssertEqual(try f.batch()["viewportW"] as? Int, 390)
        XCTAssertEqual(try f.batch()["viewportH"] as? Int, 10_000)
        XCTAssertEqual(try f.events().count, 2)
        XCTAssertEqual(try f.events().last?["relX"] as? Double, 1)
        XCTAssertEqual(try f.events().last?["relY"] as? Double, 1)
        XCTAssertEqual(try f.events().last?["pageY"] as? Int, 100_000)
        client.trackScroll(150)
        await client.flush()
        client.trackScroll(10)
        await client.flush()
        XCTAssertEqual(f.requests.count, 2)
        XCTAssertTrue(try f.events(1).isEmpty)
        XCTAssertEqual(try f.batch(1)["maxScrollPct"] as? Int, 100)
        XCTAssertEqual(try f.batch(1)["clickCount"] as? Int, 1)
    }
}

extension ReplayClientTests {
    func testSessionAndBatchLimitsWithAutomaticRotation() async throws {
        let f = Fixture()
        let client = try f.makeClient()
        client.setConsent(true)
        client.trackScreen("Home", viewport: CGSize(width: 768, height: 1024))
        let first = try XCTUnwrap(client.sessionID)
        for _ in 0..<159 { client.trackScroll(10, sectionKey: "intro") }
        XCTAssertEqual(client.sessionID, first)
        client.trackScreen("Next", viewport: CGSize(width: 1100, height: 900))
        let second = try XCTUnwrap(client.sessionID)
        XCTAssertNotEqual(first, second)
        f.time += 1200
        client.trackMilestone("started", stage: "engage")
        XCTAssertNotEqual(client.sessionID, second)
        await client.flush()
        XCTAssertEqual(f.requests.count, 9)
        var count = 0
        for index in 0..<7 {
            let events = try f.events(index)
            count += events.count
            XCTAssertLessThanOrEqual(events.count, 25)
            XCTAssertEqual(try f.batch(index)["sessionId"] as? String, first)
            XCTAssertEqual(try f.batch(index)["deviceType"] as? String, "tablet")
        }
        XCTAssertEqual(count, 160)
        XCTAssertEqual(try f.batch(7)["path"] as? String, "screen:Next")
        XCTAssertEqual(try f.batch(7)["deviceType"] as? String, "desktop")
        XCTAssertEqual(try f.batch(7)["durationMs"] as? Int, 1_200_000)
        XCTAssertEqual(try f.batch(8)["durationMs"] as? Int, 0)
        XCTAssertEqual(try f.events(8).compactMap { $0["kind"] as? String }, ["screen_view", "milestone"])
    }

    func testInactiveAndBackgroundPauseCaptureAndResumeAfterExpiry() async throws {
        let f = Fixture()
        let client = try f.makeClient()
        client.setConsent(true)
        client.trackScreen("Home")
        let initial = client.sessionID
        client.handleAppStateChange(.inactive)
        XCTAssertEqual(client.queuedBatchCount, 1)
        client.handleAppStateChange(.background)
        client.trackScreen("Background")
        client.trackTap(at: CGPoint(x: 10, y: 12), in: f.size)
        client.trackMilestone("ignored", stage: "paid")
        client.trackScroll(99)
        f.time += 1300
        client.handleAppStateChange(.active)
        client.trackScreen("Returned")
        await client.flush()
        XCTAssertEqual(f.requests.count, 2)
        XCTAssertEqual(try f.events().count, 1)
        XCTAssertEqual(try f.events(1).count, 1)
        XCTAssertEqual(try f.batch(1)["path"] as? String, "screen:Returned")
        XCTAssertNotEqual(initial, client.sessionID)
    }

    func testCustomFunnelAndImmediateFlush() async throws {
        let f = Fixture()
        f.options.funnelStages = ["start", "preview", "finish"]
        f.options.flushImmediateStages = ["finish"]
        let client = try f.makeClient()
        client.setConsent(true)
        client.trackScreen("Home", stage: "preview")
        client.trackMilestone("unknown", stage: "not_configured")
        XCTAssertEqual(client.queuedBatchCount, 0)
        client.trackMilestone("done", stage: "finish")
        XCTAssertEqual(client.queuedBatchCount, 1)
        client.trackScreen("Home", stage: "start")
        await client.flush()
        XCTAssertEqual(f.requests.count, 2)
        XCTAssertEqual(try f.batch(1)["furthestStage"] as? String, "finish")
    }

    func testAutomaticFlushesShareAWorkerAndRespectExponentialBackoff() async throws {
        let f = Fixture()
        f.options.maxQueuedBatches = 1
        f.statuses = [503, 429, 202]
        let visit = Visit(
            path: "screen:Home", viewport: f.size, stage: nil, stages: f.options.funnelStages,
            platform: .ios, buildID: "demo", locale: nil, variant: nil, campaign: nil, now: f.time
        )
        weak var sending: Delivery?
        let delivery = try Delivery(
            baseURL: URL(string: "https://example.invalid")!, clientKey: nil, platform: .ios,
            options: f.options, now: { f.time }, post: { request in
                f.requests.append(request)
                guard !f.statuses.isEmpty else { return 400 }
                let status = f.statuses.removeFirst()
                if status == 429 {
                    // A new batch evicts the in-flight one before the server responds.
                    visit.screen("screen:Next", stage: nil)
                    sending?.enqueue(visit.batch)
                }
                return status
            }
        )
        sending = delivery
        delivery.enqueue(visit.batch)
        let first = try XCTUnwrap(delivery.send())
        XCTAssertEqual(delivery.send(), first)
        await first.value
        f.time += 0.5
        XCTAssertNil(delivery.send())
        f.time += 0.5
        let second = try XCTUnwrap(delivery.send())
        await second.value
        XCTAssertEqual(delivery.count, 1)
        f.time += 1.5
        XCTAssertNil(delivery.send())
        f.time += 0.5
        let final = try XCTUnwrap(delivery.send())
        await final.value
        XCTAssertTrue(f.statuses.isEmpty)
        XCTAssertEqual(delivery.count, 0)
        XCTAssertEqual(try f.batch(2)["lastPath"] as? String, "screen:Next")
    }

    func testExplicitFlushRetryLimitAndPermanentFailures() async throws {
        let f = Fixture()
        f.statuses = [0, 503, 429, 413, 204, 202]
        f.options.maxAttempts = 3
        let client = try f.makeClient()
        client.setConsent(true)
        client.trackScreen("A")
        await client.flush()
        XCTAssertEqual(client.queuedBatchCount, 1)
        await client.flush()
        XCTAssertEqual(client.queuedBatchCount, 1)
        await client.flush()
        XCTAssertEqual(client.queuedBatchCount, 0)
        XCTAssertEqual(f.requests.count, 3)
        XCTAssertEqual(Set(f.requests.compactMap(\.httpBody)).count, 1)
        for name in ["B", "C", "D"] { client.startSession(screen: name, viewport: f.size) }
        await client.flush()
        XCTAssertEqual(f.requests.count, 6)
        XCTAssertEqual(client.queuedBatchCount, 0)
    }

    func testQueueRetainsNewestBatchesWithinCountAndByteLimits() async throws {
        let f = Fixture()
        f.options.maxQueuedBatches = 2
        let client = try f.makeClient()
        client.setConsent(true)
        for name in ["A", "B", "C", "D"] {
            client.startSession(screen: name, viewport: f.size)
        }
        await client.flush()
        XCTAssertEqual(f.requests.count, 2)
        XCTAssertEqual(try f.batch()["path"] as? String, "screen:C")
        XCTAssertEqual(try f.batch(1)["path"] as? String, "screen:D")

        let limited = Fixture()
        limited.options.maxQueueBytes = 16_384
        let small = try limited.makeClient()
        small.setConsent(true)
        small.trackScreen("Home")
        for _ in 0..<125 {
            small.trackTap(at: CGPoint(x: 5, y: 10), in: f.size,
                           targetKey: String(repeating: "card_", count: 40))
        }
        await small.flush()
        XCTAssertLessThan(limited.requests.count, 6)
        XCTAssertLessThanOrEqual(limited.requests.reduce(0) { $0 + ($1.httpBody?.count ?? 0) }, 16_384)
        XCTAssertEqual(try limited.batch(limited.requests.count - 1)["clickCount"] as? Int, 125)
    }

    func testRevokeDuringDeliveryCannotDequeueAfterReconsent() async throws {
        let f = Fixture()
        let (sent, notify) = AsyncStream<Void>.makeStream()
        var iterator = sent.makeAsyncIterator()
        var release: CheckedContinuation<Void, Never>?
        let client = try f.makeClient { request in
            f.requests.append(request)
            if f.requests.count == 1 {
                await withCheckedContinuation { continuation in
                    release = continuation
                    notify.yield()
                }
                XCTAssertTrue(Task.isCancelled)
                return 202
            }
            return 503
        }
        client.setConsent(true)
        client.trackScreen("Old")
        let sending = Task { await client.flush() }
        _ = await iterator.next()
        client.revokeConsent()
        client.setConsent(true)
        client.trackScreen("New")
        await client.flush()
        release?.resume()
        await sending.value
        XCTAssertEqual(client.queuedBatchCount, 1)
        XCTAssertEqual(f.requests.count, 2)
        XCTAssertEqual(try f.batch(1)["path"] as? String, "screen:New")
    }

    func testConfigValidationAndClientLifetime() async throws {
        let baseURL = URL(string: "https://example.invalid")!
        for invalid in ["http://example.invalid", "https://example.invalid/?q=x", "https://u@example.invalid"] {
            XCTAssertThrowsError(try ReplayClient(apiBaseURL: URL(string: invalid)!))
        }
        XCTAssertThrowsError(try ReplayClient(apiBaseURL: baseURL, clientKey: "invalid\r\nheader"))
        var options = ReplayOptions()
        options.funnelStages = []
        XCTAssertThrowsError(try ReplayClient(apiBaseURL: baseURL, options: options))
        options.funnelStages = ["invalid stage"]
        XCTAssertThrowsError(try ReplayClient(apiBaseURL: baseURL, options: options))
        options.funnelStages = ["ok"]
        options.flushInterval = .infinity
        XCTAssertThrowsError(try ReplayClient(apiBaseURL: baseURL, options: options))

        let f = Fixture()
        f.options.flushInterval = 15
        weak var reference: ReplayClient?
        do {
            let client = try f.makeClient()
            client.setConsent(true)
            client.trackScreen("Home")
            reference = client
        }
        XCTAssertNil(reference)
    }
}
