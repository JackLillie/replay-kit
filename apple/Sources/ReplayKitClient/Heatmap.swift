import CoreGraphics
import Foundation

enum ReplayPlatform: String, Encodable {
    case ios, macos

    #if os(macOS) || targetEnvironment(macCatalyst)
    static let current = Self.macos
    #elseif os(iOS)
    static let current = Self.ios
    #else
    #error("ReplayKitClient requires iOS or macOS")
    #endif
}

// Keep the JSON field names in sync with heatmapBatchSchema in src/core/schemas.ts.
struct HeatmapEvent: Encodable {
    var kind: String
    var tMs: Int
    var targetKey: String?
    var sectionKey: String?
    var relX: CGFloat?
    var relY: CGFloat?
    var pageXRatio: CGFloat?
    var pageY: Int?
    var scrollPct: Int?
}

struct HeatmapBatch: Encodable {
    let sessionId = UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
    let path: String
    let platform: ReplayPlatform
    let buildId: String
    let locale: String?
    let variant: String?
    let utmSource: String?
    let utmMedium: String?
    let utmCampaign: String?
    let utmContent: String?
    let utmTerm: String?
    let deviceType: String
    let viewportW: Int
    let viewportH: Int
    var durationMs = 0
    var maxScrollPct = 0
    var clickCount = 0
    var rageClickCount = 0
    var deadClickCount = 0
    var ctaClicked = false
    var ctaLabel: String?
    var furthestStage: String
    var lastPath: String
    var events: [HeatmapEvent] = []
}

final class Visit {
    private static let maxDurationMs = 20 * 60 * 1000
    private let started: TimeInterval
    private let stages: [String]
    private var emitted = 0
    private var dirty = false
    private var recentTaps: [(point: CGPoint, time: Int)] = []
    private(set) var batch: HeatmapBatch
    var viewport: CGSize

    init(
        path: String, viewport: CGSize, stage: String?, stages: [String],
        platform: ReplayPlatform, buildID: String, locale: String?, variant: String?,
        campaign: ReplayCampaign?, now: TimeInterval
    ) {
        self.started = now
        self.stages = stages
        self.viewport = viewport
        func dimension(_ value: CGFloat, fallback: Int) -> Int {
            value.isFinite ? Int(min(10_000, max(200, value.rounded()))) : fallback
        }
        let width = dimension(viewport.width, fallback: 390)
        batch = HeatmapBatch(
            path: path, platform: platform, buildId: buildID,
            locale: Identifier.locale(locale), variant: Identifier.tag(variant, limit: 64),
            utmSource: Identifier.tag(campaign?.source), utmMedium: Identifier.tag(campaign?.medium),
            utmCampaign: Identifier.tag(campaign?.campaign), utmContent: Identifier.tag(campaign?.content),
            utmTerm: Identifier.tag(campaign?.term),
            deviceType: width < 768 ? "mobile" : (width < 1100 ? "tablet" : "desktop"),
            viewportW: width, viewportH: dimension(viewport.height, fallback: 844),
            furthestStage: stages[0], lastPath: path
        )
        screen(path, stage: stage)
    }

    /// Advance once per interaction so the batch duration always covers its events.
    func advance(to now: TimeInterval) {
        let elapsed = min(Double(Self.maxDurationMs), max(0, (now - started) * 1000))
        batch.durationMs = max(batch.durationMs, Int(elapsed.rounded()))
    }

    var expired: Bool { emitted >= 160 || batch.durationMs >= Self.maxDurationMs }

    func takeBatch() -> HeatmapBatch? {
        guard dirty else { return nil }
        dirty = false
        let snapshot = batch
        batch.events = []
        return snapshot
    }

    private func record(_ event: HeatmapEvent, stage: String? = nil) {
        if let stage, let rank = stages.firstIndex(of: stage),
           rank > (stages.firstIndex(of: batch.furthestStage) ?? 0) {
            batch.furthestStage = stage
        }
        emitted += 1
        batch.events.append(event)
        dirty = true
    }

    func screen(_ path: String, stage: String?) {
        recentTaps.removeAll()
        batch.lastPath = path
        record(.init(kind: "screen_view", tMs: batch.durationMs, targetKey: path), stage: stage)
    }

    func milestone(_ name: String, stage: String) {
        record(.init(kind: "milestone", tMs: batch.durationMs, targetKey: name), stage: stage)
    }

    func scroll(_ percent: Int, section: String?) {
        if percent > batch.maxScrollPct {
            batch.maxScrollPct = percent
            dirty = true
        }
        if let section {
            record(.init(kind: "section_view", tMs: batch.durationMs, sectionKey: section, scrollPct: percent))
        }
    }

    func tap(
        _ point: CGPoint, in size: CGSize, target: String?, section: String?,
        interactive: Bool, cta: String?
    ) {
        if viewport != size { recentTaps.removeAll() }
        viewport = size
        let time = batch.durationMs
        recentTaps.removeAll { time - $0.time > 1000 }
        if recentTaps.count >= 20 { recentTaps.removeFirst() }
        recentTaps.append((point, time))
        let nearby = recentTaps.filter { hypot($0.point.x - point.x, $0.point.y - point.y) <= 30 }
        var kind = "tap"
        if nearby.count >= 3 {
            kind = "rage_tap"
            batch.rageClickCount += 1
            recentTaps.removeAll()
        } else if !interactive {
            kind = "dead_click"
            batch.deadClickCount += 1
        }
        batch.clickCount += 1
        if let cta, !batch.ctaClicked {
            batch.ctaClicked = true
            batch.ctaLabel = cta
        }
        let x = min(1, point.x / size.width)
        let y = min(1, point.y / size.height)
        record(.init(
            kind: kind, tMs: time, targetKey: target ?? batch.lastPath, sectionKey: section,
            relX: x, relY: y, pageXRatio: x, pageY: Int(min(100_000, point.y.rounded()))
        ))
    }
}
