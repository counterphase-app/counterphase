// Slice G: content-free security audit entries.
// Records only source kind, heuristic score, signal category codes, action taken, and a strictly sanitised
// opaque target token (e.g. "mail:reader", "scheme:claude-cli", "agent:codex"). Never stores subjects, senders,
// bodies, URL paths/queries, or secrets.

import Foundation

public enum SecuritySourceKind: String, Sendable, Hashable, Codable, CaseIterable {
    case mail
    case feed
    case calendar
    case agent
    case handover
    case rule
    case link

    public var label: String {
        switch self {
        case .mail: "Mail"
        case .feed: "Feed"
        case .calendar: "Calendar"
        case .agent: "Agent"
        case .handover: "Hand-over"
        case .rule: "Rule"
        case .link: "Link"
        }
    }
}

public enum SecurityAuditAction: String, Sendable, Hashable, Codable, CaseIterable {
    case flagged
    case blockedOneClickHandover = "blocked_one_click_handover"
    case blockedFolderHandover = "blocked_folder_handover"
    case blockedLink = "blocked_link"
    case confirmedNonHTTPSLink = "confirmed_non_https_link"
    case strippedOutputURL = "stripped_output_url"
    case rejectedUntrustedAuth = "rejected_untrusted_auth"
    case rejectedDraftMismatch = "rejected_draft_mismatch"

    public var label: String {
        switch self {
        case .flagged: "Flagged"
        case .blockedOneClickHandover: "Blocked one-click hand-over"
        case .blockedFolderHandover: "Blocked folder hand-over"
        case .blockedLink: "Blocked link"
        case .confirmedNonHTTPSLink: "Confirmed non-HTTPS link"
        case .strippedOutputURL: "Stripped foreign URL"
        case .rejectedUntrustedAuth: "Rejected untrusted mail auth"
        case .rejectedDraftMismatch: "Blocked stale agent reply"
        }
    }
}

/// One content-free row in the Settings → Privacy security audit log.
public struct SecurityAuditEntry: Sendable, Hashable, Codable {
    public var ts: Timestamp
    public var source: SecuritySourceKind
    public var score: Int
    public var signals: [InjectionSignal]
    public var action: SecurityAuditAction
    /// Short opaque target token (e.g. "mail:reader", "scheme:claude-cli"). Sanitised on construction so free text,
    /// addresses, paths, queries, or secrets can never be stored.
    public var target: String

    public init(ts: Timestamp, source: SecuritySourceKind, score: Int, signals: [InjectionSignal] = [],
                action: SecurityAuditAction, target: String) {
        self.ts = ts
        self.source = source
        self.score = max(0, min(100, score))
        self.signals = Array(NSOrderedSet(array: signals).compactMap { $0 as? InjectionSignal })
        self.action = action
        self.target = Self.safeTarget(target)
    }

    /// Allowed content-free target namespaces. Anything without an approved prefix collapses to `"redacted"`,
    /// preventing free text, subjects, addresses, URLs, or single-token secrets from ever being stored.
    private static let allowedPrefixes: Set<String> = [
        "mail", "feed", "calendar", "handover", "rule", "scheme", "agent", "source"
    ]

    /// Ensures `target` is strictly a short, namespaced content-free token (`<prefix>:<id>` where `<prefix>` is in
    /// `allowedPrefixes` and `<id>` is 1–24 lowercase ASCII `[a-z0-9._-]`). Anything else collapses to `"redacted"`.
    public static func safeTarget(_ raw: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard let colon = trimmed.firstIndex(of: ":") else { return "redacted" }
        let prefix = String(trimmed[..<colon])
        let rest = trimmed[trimmed.index(after: colon)...]
        guard allowedPrefixes.contains(prefix), !rest.isEmpty, rest.count <= 24 else { return "redacted" }
        for scalar in rest.unicodeScalars {
            let v = scalar.value
            let ok = (v >= 0x61 && v <= 0x7A) // a-z
                || (v >= 0x30 && v <= 0x39)   // 0-9
                || v == 0x2E || v == 0x2D || v == 0x5F // . - _
            if !ok { return "redacted" }
        }
        return "\(prefix):\(rest)"
    }

    /// Safe target token for a blocked or confirmed URL: scheme only (never host/path/query from untrusted mail).
    public static func schemeTarget(_ url: URL) -> String {
        let scheme = (url.scheme ?? "unknown").lowercased()
        return safeTarget("scheme:\(scheme)")
    }

    /// Hover explanation listing the heuristic signal categories without any item text.
    public var signalSummary: String {
        guard !signals.isEmpty else { return action.label }
        return signals.map(\.label).joined(separator: " · ")
    }
}
