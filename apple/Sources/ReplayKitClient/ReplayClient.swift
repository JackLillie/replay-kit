import CoreGraphics
import Foundation

/// A manual screen, tap and funnel recorder. Use one instance per scene.
/// All screen and event names must be stable app-defined identifiers.
@MainActor
public final class ReplayClient {
    public enum AppState: Sendable { case active, inactive, background }

    public private(set) var hasConsent = false
    public var sessionID: String? { visit?.batch.sessionId }
    /// Includes the in-flight batch, excludes events still being collected.
    public var queuedBatchCount: Int { delivery.count }

    private let options: ReplayOptions
    private let platform: ReplayPlatform
    private let buildID: String
    private let now: () -> TimeInterval
    private let delivery: Delivery
    private var visit: Visit?
    private var active = true
    private var timer: Task<Void, Never>?

    /// Pass the HTTPS base URL without the trailing /heatmap.
    /// A client key is public app configuration, never a privileged server key.
    public convenience init(
        apiBaseURL: URL, buildID: String? = nil, clientKey: String? = nil,
        options: ReplayOptions = ReplayOptions()
    ) throws {
        try self.init(
            apiBaseURL: apiBaseURL, buildID: buildID, clientKey: clientKey,
            options: options, platform: .current, now: Self.makeClock(), post: nil
        )
    }

    init(
        apiBaseURL: URL, buildID: String? = nil, clientKey: String? = nil,
        options: ReplayOptions, platform: ReplayPlatform,
        now: @escaping () -> TimeInterval, post: ReplayPost?
    ) throws {
        try options.validate()
        self.options = options
        self.platform = platform
        self.buildID = Identifier.tag(buildID, limit: 64) ?? "\(platform.rawValue)-app"
        self.now = now
        delivery = try Delivery(
            baseURL: apiBaseURL, clientKey: clientKey, platform: platform,
            options: options, now: now, post: post
        )
    }

    deinit { timer?.cancel() }

    private static func makeClock() -> () -> TimeInterval {
        if #available(iOS 16, macOS 13, *) {
            let start = ContinuousClock.now
            return {
                let elapsed = start.duration(to: .now).components
                return Double(elapsed.seconds) + Double(elapsed.attoseconds) / 1e18
            }
        }
        return { Date.timeIntervalSinceReferenceDate }
    }

    /// Consent is off by default and never stored on disk.
    public func setConsent(_ granted: Bool) {
        hasConsent = granted
        if !granted {
            stopTimer()
            visit = nil
            delivery.clear()
        }
    }

    /// Cancels delivery and discards pending data. Cannot recall previously sent requests.
    public func revokeConsent() { setConsent(false) }

    /// Starts a new visit, preserving any unsent batches from the previous visit.
    @discardableResult
    public func startSession(
        screen: String, viewport: CGSize, locale: String? = nil, variant: String? = nil,
        campaign: ReplayCampaign? = nil, initialStage: String? = nil
    ) -> String? {
        guard active, hasConsent else { return nil }
        endSession()
        guard let path = Identifier.screen(screen) else { return nil }
        visit = Visit(
            path: path, viewport: viewport, stage: initialStage, stages: options.funnelStages,
            platform: platform, buildID: buildID, locale: locale, variant: variant,
            campaign: campaign, now: now()
        )
        startTimer()
        flushIfNeeded(stage: initialStage)
        return sessionID
    }

    /// Stop collecting until the next approved screen. Existing batches remain eligible for delivery.
    public func endSession() {
        guard visit != nil else { return }
        flushPending()
        visit = nil
    }

    /// Starts a visit if needed. An invalid screen ends capture to avoid misattributing later taps.
    public func trackScreen(_ name: String, stage: String? = nil, viewport: CGSize? = nil) {
        guard active, hasConsent else { return }
        guard let path = Identifier.screen(name) else {
            endSession()
            return
        }
        if let visit {
            visit.advance(to: now())
            if !visit.expired {
                if let viewport { visit.viewport = viewport }
                visit.screen(path, stage: stage)
                flushIfNeeded(stage: stage)
                return
            }
        }
        startSession(
            screen: name, viewport: viewport ?? visit?.viewport ?? defaultViewport, initialStage: stage
        )
    }

    /// Point and viewport must use the same top-left coordinate space, in points.
    public func trackTap(
        at point: CGPoint, in size: CGSize, targetKey: String? = nil, sectionKey: String? = nil,
        interactive: Bool = true, ctaLabel: String? = nil
    ) {
        guard point.x.isFinite, point.y.isFinite, size.width.isFinite, size.height.isFinite,
              size.width > 0, size.height > 0 else { return }
        let location = CGPoint(x: max(0, point.x), y: max(0, point.y))
        // Test the rounded wire coordinates used by the server's synthetic tap guard.
        guard location.x / size.width > 0 || location.y.rounded() > 0,
              let visit = currentVisit(viewport: size) else { return }
        visit.tap(
            location, in: size, target: Identifier.tag(targetKey, limit: 200),
            section: Identifier.tag(sectionKey), interactive: interactive,
            cta: Identifier.tag(ctaLabel, limit: 100)
        )
        flushIfNeeded()
    }

    /// Record maximum depth from 0 to 100. A section also records a section_view event.
    public func trackScroll(_ percent: Double, sectionKey: String? = nil) {
        guard percent.isFinite, let visit = currentVisit() else { return }
        visit.scroll(Int(min(100, max(0, percent.rounded()))), section: Identifier.tag(sectionKey))
        flushIfNeeded()
    }

    public func trackMilestone(_ name: String, stage: String) {
        guard let key = Identifier.tag(name, limit: 120), let visit = currentVisit() else { return }
        visit.milestone(key, stage: stage)
        flushIfNeeded(stage: stage)
    }

    /// Forward scene changes here. Background delivery is best effort.
    public func handleAppStateChange(_ state: AppState) {
        let next = state == .active
        guard next != active else { return }
        active = next
        if active {
            startTimer()
        } else {
            stopTimer()
        }
        flushPending()
    }

    /// Join the current delivery or attempt queued batches immediately, bypassing backoff.
    public func flush() async {
        await flushPending(force: true)?.value
    }

    private var defaultViewport: CGSize {
        platform == .ios ? CGSize(width: 390, height: 844) : CGSize(width: 1440, height: 900)
    }

    private func currentVisit(viewport: CGSize? = nil) -> Visit? {
        guard hasConsent, active, let current = visit else { return nil }
        current.advance(to: now())
        if current.expired {
            startSession(screen: current.batch.lastPath, viewport: viewport ?? current.viewport)
        }
        return visit
    }

    private func flushIfNeeded(stage: String? = nil) {
        guard let visit else { return }
        // Snapshot synchronously at 25, below the server's 80-event ceiling even when offline.
        if visit.batch.events.count >= 25 || stage.map(options.flushImmediateStages.contains) == true {
            flushPending()
        }
    }

    @discardableResult
    private func flushPending(force: Bool = false) -> Task<Void, Never>? {
        guard hasConsent else { return nil }
        visit?.advance(to: now())
        if let batch = visit?.takeBatch() { delivery.enqueue(batch) }
        return delivery.send(force: force)
    }

    private func startTimer() {
        guard timer == nil, options.flushInterval > 0, active, hasConsent,
              visit != nil || delivery.count > 0 else { return }
        let delay = UInt64(options.flushInterval * 1_000_000_000)
        timer = Task { [weak self] in
            while !Task.isCancelled {
                do { try await Task.sleep(nanoseconds: delay) } catch { return }
                guard !Task.isCancelled, let self else { return }
                self.flushPending()
                if self.visit == nil, self.delivery.count == 0 {
                    self.stopTimer()
                    return
                }
            }
        }
    }

    private func stopTimer() {
        timer?.cancel()
        timer = nil
    }
}
