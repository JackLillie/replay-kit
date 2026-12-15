import Foundation

/// Delivery limits and funnel order. Times are in seconds.
public struct ReplayOptions: Sendable {
    public var funnelStages = ["entry", "engage", "signup", "paywall", "checkout", "paid"]
    public var flushImmediateStages: Set<String> = ["checkout", "paid"]
    /// Set to zero to disable periodic delivery.
    public var flushInterval: TimeInterval = 15
    public var requestTimeout: TimeInterval = 15
    public var maxQueuedBatches = 25
    public var maxQueueBytes = 512 * 1024
    /// Includes the first delivery attempt.
    public var maxAttempts = 5

    public init() {}

    func validate() throws {
        guard !funnelStages.isEmpty, Set(funnelStages).count == funnelStages.count,
              funnelStages.allSatisfy(Identifier.isStage) else {
            throw ReplayConfigurationError.invalidFunnel
        }
        guard flushInterval == 0 || (1...86_400).contains(flushInterval),
              (0.05...60).contains(requestTimeout),
              (1...200).contains(maxQueuedBatches),
              (16_384...4_194_304).contains(maxQueueBytes),
              (1...20).contains(maxAttempts) else {
            throw ReplayConfigurationError.invalidLimits
        }
    }
}

public enum ReplayConfigurationError: Error {
    case invalidBaseURL
    case invalidClientKey
    case invalidFunnel
    case invalidLimits
}

/// Optional, app-defined campaign codes. Never pass raw links or user input.
public struct ReplayCampaign: Sendable {
    public var source: String?
    public var medium: String?
    public var campaign: String?
    public var content: String?
    public var term: String?

    public init(
        source: String? = nil, medium: String? = nil, campaign: String? = nil,
        content: String? = nil, term: String? = nil
    ) {
        self.source = source
        self.medium = medium
        self.campaign = campaign
        self.content = content
        self.term = term
    }
}

// Use only fixed app identifiers. Reject a suspect value in full, before truncation.
// This is a second line of defense, never a way to anonymize arbitrary strings.
enum Identifier {
    private static let allowed = CharacterSet(
        charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 ./:_-"
    )
    private static let sensitive = try? NSRegularExpression(
        pattern: [
            #"(?:bearer|basic) +[a-z0-9._/-]{8,}"#,
            #"(?:password|token|secret|authorization):"#,
            #"eyJ[a-z0-9_-]{8}|github_pat_"#,
            #"(?:sk|pk|rk|whsec|gh[pousr]|xox[baprs]|AIza|AKIA|ASIA)[_-]?[a-z0-9_-]{16}"#,
            #"[a-f0-9]{8}-[a-f0-9]{4}-|[a-z0-9]{32}"#
        ].joined(separator: "|"),
        options: .caseInsensitive
    )

    static func tag(_ input: String?, limit: Int = 80) -> String? {
        guard let input, input.utf8.count <= 512 else { return nil }
        let value = input.trimmingCharacters(in: .whitespaces)
        guard let sensitive, !value.isEmpty, value.unicodeScalars.allSatisfy(allowed.contains),
              !value.contains("//"), !value.contains(".."),
              value.filter(\.isNumber).count < 7,
              sensitive.firstMatch(in: value, range: NSRange(value.startIndex..., in: value)) == nil
        else { return nil }
        return String(value.prefix(limit))
    }

    static func screen(_ raw: String) -> String? {
        guard let value = tag(raw, limit: 512) else { return nil }
        let name = value.split(separator: " ").joined(separator: "_")
        if name == "screen:" { return nil }
        let path = name.hasPrefix("screen:") || name.hasPrefix("/") ? name : "screen:" + name
        return String(path.prefix(140))
    }

    static func isStage(_ value: String) -> Bool {
        tag(value, limit: 64) == value &&
            value.range(of: #"^[a-z0-9_:-]+$"#, options: .regularExpression) != nil
    }

    static func locale(_ input: String?) -> String? {
        guard let value = tag(input, limit: 16),
              value.range(of: #"^[a-zA-Z]{2,3}([-_][a-zA-Z0-9]{2,8})*$"#, options: .regularExpression) != nil
        else { return nil }
        return value
    }
}
