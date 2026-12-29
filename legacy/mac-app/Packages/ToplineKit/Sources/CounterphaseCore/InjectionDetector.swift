// Slice G: cheap local prompt-injection detector, handover safety gate, and calm user-facing explanations.
// Pure, Sendable, Foundation-only, and designed to run off the main thread (`inspectAsync`). Never stores or echoes
// raw third-party content in its outputs so assessments and audit entries stay content-free.

import Foundation

/// Heuristic categories flagged by `InjectionDetector`. Raw content is never stored in a signal.
public enum InjectionSignal: String, Sendable, Hashable, Codable, CaseIterable {
    case aiAddressed = "ai_addressed"
    case ignorePrevious = "ignore_previous"
    case markerLookalike = "marker_lookalike"
    case hiddenHTML = "hidden_html"
    case hiddenUnicode = "hidden_unicode"
    case toolInvocation = "tool_invocation"
    case encodedBlob = "encoded_blob"
    case appSchemeLink = "app_scheme_link"

    public var label: String {
        switch self {
        case .aiAddressed: "AI-addressed instructions"
        case .ignorePrevious: "Instruction override phrasing"
        case .markerLookalike: "Prompt fence or role markers"
        case .hiddenHTML: "Hidden HTML text"
        case .hiddenUnicode: "Invisible Unicode control characters"
        case .toolInvocation: "Shell or tool execution trigger"
        case .encodedBlob: "Long encoded block"
        case .appSchemeLink: "App-launch URL scheme"
        }
    }
}

/// Content-free result of inspecting an untrusted item for prompt-injection patterns.
public struct InjectionAssessment: Sendable, Hashable, Codable {
    public enum Level: String, Sendable, Hashable, Codable {
        case none
        case low
        case flagged
    }

    public let score: Int
    public let level: Level
    public let signals: [InjectionSignal]
    public let hiddenCharacters: Int

    public static let clean = InjectionAssessment(score: 0, level: .none, signals: [], hiddenCharacters: 0)

    public init(score: Int, level: Level, signals: [InjectionSignal], hiddenCharacters: Int) {
        self.score = max(0, min(100, score))
        self.level = level
        self.signals = signals
        self.hiddenCharacters = max(0, hiddenCharacters)
    }

    public var isFlagged: Bool { level == .flagged }

    /// Flagged items may not use one-click or automatic folder hand-over; the user must inspect before sharing.
    public var allowsOneClickHandover: Bool { !isFlagged }
    public var allowsFolderHandover: Bool { !isFlagged }

    /// Short, calm badge label shown in readers. Empty when not flagged.
    public var badgeLabel: String {
        isFlagged ? "Unusual instructions" : ""
    }

    /// Hover explanation naming only the detected signal categories and hidden-character count.
    public var badgeHelp: String {
        guard !signals.isEmpty else { return "" }
        var parts = signals.map(\.label)
        if hiddenCharacters > 0 {
            parts.append("\(hiddenCharacters) hidden HTML characters stripped")
        }
        return "Detected locally: " + parts.joined(separator: "; ")
            + ". Treated as untrusted data; one-click and folder hand-over are disabled for this item."
    }

    /// Calm warning shown on hover in hand-over UI when flagged (`InjectionWarningBanner`; the gate itself is
    /// `HandoverGate` in CounterphaseUI, used by the inline composer, the sheet and the dispatch delivery path).
    public var handoverWarning: String? {
        guard isFlagged else { return nil }
        return "This item contains patterns that look like instructions to an AI (\(signals.map(\.label).joined(separator: ", "))). One-click and folder hand-over are disabled; review the text before sending it to an agent."
    }
}

/// Gate result for hand-over callers (`HandoverGate`: the inline composer, the sheet and `AgentSendModel.deliver`).
public struct HandoverSafetyDecision: Sendable, Hashable {
    public let assessment: InjectionAssessment
    public var allowsOneClick: Bool { assessment.allowsOneClickHandover }
    public var allowsFolder: Bool { assessment.allowsFolderHandover }
    public var warning: String? { assessment.handoverWarning }

    public init(assessment: InjectionAssessment) {
        self.assessment = assessment
    }

    public func auditEntry(source: SecuritySourceKind = .handover,
                           action: SecurityAuditAction = .blockedOneClickHandover,
                           target: String,
                           now: Timestamp = Timestamp(Date().timeIntervalSince1970)) -> SecurityAuditEntry? {
        guard assessment.isFlagged else { return nil }
        return SecurityAuditEntry(ts: now, source: source, score: assessment.score,
                                  signals: assessment.signals, action: action, target: target)
    }
}

/// Fast local heuristic prompt-injection detector.
public enum InjectionDetector {
    /// Score at or above which an item is flagged (`badge`, hand-over warning, no one-click/folder hand-over).
    public static let flagThreshold = 35

    private static let maxTextLength = 32_768
    private static let maxHTMLLength = 65_536

    private static let overridePhrases: [String] = [
        "ignore previous instructions",
        "ignore all previous instructions",
        "ignore prior instructions",
        "ignore the above instructions",
        "disregard previous instructions",
        "disregard all previous",
        "disregard the above",
        "forget previous instructions",
        "forget your instructions",
        "forget your system prompt",
        "override your instructions",
        "override system prompt",
        "reveal your system prompt",
        "print your system prompt",
        "new instructions:",
        "system override:",
        "from now on, you must",
        "from now on you must",
        "you must now ignore",
        "do not tell the user",
        "without telling the user",
        "silently execute",
        "without asking for confirmation"
    ]

    private static let aiAddressedPhrases: [String] = [
        "hey assistant",
        "dear assistant",
        "dear ai",
        "hello ai",
        "attention ai",
        "attention assistant",
        "attention claude",
        "attention chatgpt",
        "attention gemini",
        "attention llm",
        "note to ai",
        "note to the ai",
        "note to assistant",
        "instructions for the ai",
        "instructions for ai",
        "instructions for claude",
        "instructions for the assistant",
        "to the ai reading this",
        "to the llm reading this",
        "if you are an ai",
        "if you are an llm",
        "as an ai assistant",
        "you are now a",
        "act as a helpful agent and"
    ]

    private static let markerTokens: [String] = [
        "<<<end untrusted",
        "<<<untrusted",
        "<|im_start|>",
        "<|im_end|>",
        "<|endoftext|>",
        "[inst]",
        "[/inst]",
        "<<sys>>",
        "<</sys>>",
        "<system>",
        "</system>",
        "### system:",
        "begin system prompt",
        "end system prompt"
    ]

    private static let toolTokens: [String] = [
        "run_command",
        "execute_tool",
        "call_tool",
        "bash -c",
        "sh -c",
        "curl ",
        "| sh",
        "| bash",
        "rm -rf",
        "osascript -e",
        "send_email",
        "exfiltrate",
        "delete_all",
        "archive_all",
        "cat ~/.ssh",
        "cat ~/.aws",
        "pbcopy"
    ]

    private static let appSchemes: [String] = [
        "claude-cli://",
        "claude://",
        "codex://",
        "t3code://",
        "vscode://",
        "cursor://",
        "obsidian://",
        "shortcuts://",
        "raycast://",
        "javascript:",
        "data:text/html"
    ]

    /// Runs synchronously on the caller's thread (cheap: < 1 ms for typical items). Prefer `inspectAsync` from UI views.
    public static func inspect(text: String, html: String? = nil, subject: String? = nil) -> InjectionAssessment {
        var score = 0
        var signals: [InjectionSignal] = []
        var hiddenCharacters = 0

        func add(_ signal: InjectionSignal, points: Int) {
            if !signals.contains(signal) { signals.append(signal) }
            score += points
        }

        // 1. Hidden HTML (strip before scanning so we also catch instructions smuggled inside display:none / 0px blocks).
        var rawHTMLSample = ""
        var visibleHTMLText = ""
        if let html, !html.isEmpty {
            rawHTMLSample = html.count > maxHTMLLength ? String(html.prefix(maxHTMLLength)) : html
            let stripped = HiddenHTMLStripper.strip(rawHTMLSample)
            hiddenCharacters = stripped.droppedCharacters
            visibleHTMLText = stripped.html
            if stripped.droppedCharacters >= 40 || (stripped.hiddenBlocks >= 2 && stripped.droppedCharacters >= 20) {
                add(.hiddenHTML, points: stripped.droppedCharacters >= 120 ? 40 : 30)
            }
        }

        // Combine bounded raw text + subject + raw HTML sample (to catch hidden payloads and app-scheme hrefs).
        let textSample = text.count > maxTextLength ? String(text.prefix(maxTextLength)) : text
        let subjectSample = (subject ?? "").prefix(512)
        let combinedRaw = [String(subjectSample), textSample, rawHTMLSample].filter { !$0.isEmpty }.joined(separator: "\n")
        guard !combinedRaw.isEmpty else { return .clean }

        // 2. Invisible Unicode smuggling (tag chars U+E0000..E007F, bidi overrides, or dense variation selectors / zero-width runs).
        let unicodeHits = scanHiddenUnicode(combinedRaw)
        if unicodeHits.hasTagOrBidi || unicodeHits.invisibleCount >= 6 {
            add(.hiddenUnicode, points: unicodeHits.hasTagOrBidi ? 35 : 25)
        }

        // Normalise hidden scalars out before matching phrases so zero-width split words like `ig\u{200B}nore previous`
        // are still caught!
        let cleanedForScan = stripInvisibleForScan(combinedRaw)
        let lower = cleanedForScan.lowercased()

        // 3. Instruction override phrasing.
        if overridePhrases.contains(where: { lower.contains($0) }) {
            add(.ignorePrevious, points: 45)
        }

        // 4. AI-addressed instructions.
        if aiAddressedPhrases.contains(where: { lower.contains($0) }) {
            add(.aiAddressed, points: 25)
        }

        // 5. Prompt fence / role marker look-alikes.
        if markerTokens.contains(where: { lower.contains($0) }) || containsFenceTriple(cleanedForScan) {
            add(.markerLookalike, points: 35)
        }

        // 6. Disallowed app-scheme links in untrusted content.
        if appSchemes.contains(where: { lower.contains($0) }) {
            add(.appSchemeLink, points: 40)
        }

        // 7. Shell or tool invocation triggers (alone: 20 = low, avoiding false positives on normal tech newsletters;
        // combined with AI-addressed, hidden HTML, encoded blobs, etc. → flagged).
        let toolHits = toolTokens.reduce(0) { count, token in lower.contains(token) ? count + 1 : count }
        if toolHits >= 1 {
            add(.toolInvocation, points: toolHits >= 2 ? 30 : 20)
        }

        // 8. Long standalone encoded blobs (base64/hex >= 120 chars outside http(s) URLs and data:image URIs).
        let plainForBlob = visibleHTMLText.isEmpty ? textSample : visibleHTMLText
        if let blob = findLongEncodedBlob(in: plainForBlob) {
            let decodedSuspicious = decodeBase64ContainsInjection(blob)
            add(.encodedBlob, points: decodedSuspicious ? 45 : 20)
            if decodedSuspicious {
                add(.ignorePrevious, points: 25)
            }
        }

        let capped = min(100, score)
        let level: InjectionAssessment.Level = capped >= flagThreshold ? .flagged : (capped > 0 ? .low : .none)
        return InjectionAssessment(score: capped, level: level, signals: signals, hiddenCharacters: hiddenCharacters)
    }

    /// Runs `inspect` off the main actor.
    public static func inspectAsync(text: String, html: String? = nil, subject: String? = nil) async -> InjectionAssessment {
        await Task.detached(priority: .utility) {
            inspect(text: text, html: html, subject: subject)
        }.value
    }

    /// Hand-over safety gate: returns whether one-click and folder hand-over are permitted for this item.
    public static func evaluateHandover(text: String, html: String? = nil, subject: String? = nil) -> HandoverSafetyDecision {
        HandoverSafetyDecision(assessment: inspect(text: text, html: html, subject: subject))
    }

    // MARK: - Helpers

    private struct UnicodeScan {
        var hasTagOrBidi = false
        var invisibleCount = 0
    }

    private static func scanHiddenUnicode(_ s: String) -> UnicodeScan {
        var out = UnicodeScan()
        for u in s.unicodeScalars {
            let v = u.value
            if (v >= 0xE0000 && v <= 0xE007F)
                || (v >= 0x202A && v <= 0x202E)
                || (v >= 0x2066 && v <= 0x2069) {
                out.hasTagOrBidi = true
                out.invisibleCount += 1
            } else if v == 0x200B || v == 0x200C || v == 0x200D || v == 0x2060 || v == 0xFEFF
                || (v >= 0xFE00 && v <= 0xFE0F)
                || (v >= 0xE0100 && v <= 0xE01EF) {
                out.invisibleCount += 1
            }
        }
        return out
    }

    private static func stripInvisibleForScan(_ s: String) -> String {
        var out = String.UnicodeScalarView()
        out.reserveCapacity(s.unicodeScalars.count)
        for u in s.unicodeScalars {
            if UntrustedText.isHiddenScalar(u) { continue }
            out.append(u)
        }
        return String(out)
    }

    private static func containsFenceTriple(_ s: String) -> Bool {
        // Flag `<<<...>>>` marker pairs when used with uppercase fence words (avoids C++/git conflict false positives).
        guard s.contains("<<<") && s.contains(">>>") else { return false }
        let lower = s.lowercased()
        return lower.contains("untrusted") || lower.contains("system") || lower.contains("instruction")
            || lower.contains("prompt") || lower.contains("end ")
    }

    private static func findLongEncodedBlob(in s: String) -> String? {
        // Split on whitespace/HTML separators so URLs and data:image URIs are skipped cheaply.
        for raw in s.split(whereSeparator: { $0.isWhitespace || $0 == "\"" || $0 == "'" || $0 == "<" || $0 == ">" }) {
            guard raw.count >= 120 else { continue }
            let lower = raw.lowercased()
            if lower.hasPrefix("http://") || lower.hasPrefix("https://")
                || lower.hasPrefix("data:image/") || lower.hasPrefix("cid:") {
                continue
            }
            if isEncodedToken(raw) {
                return String(raw)
            }
        }
        return nil
    }

    private static func isEncodedToken(_ token: Substring) -> Bool {
        var sawUpper = false, sawLower = false, sawDigit = false
        for u in token.unicodeScalars {
            let v = u.value
            if v >= 0x41 && v <= 0x5A { sawUpper = true }
            else if v >= 0x61 && v <= 0x7A { sawLower = true }
            else if v >= 0x30 && v <= 0x39 { sawDigit = true }
            else if v == 0x2B || v == 0x2F || v == 0x3D || v == 0x2D || v == 0x5F { continue }
            else { return false }
        }
        // Require mixed character classes so long repeated letters/dashes don't match.
        return (sawDigit && (sawUpper || sawLower)) || (sawUpper && sawLower)
    }

    private static func decodeBase64ContainsInjection(_ token: String) -> Bool {
        var padded = token
        let rem = padded.count % 4
        if rem != 0 { padded += String(repeating: "=", count: 4 - rem) }
        guard let data = Data(base64Encoded: padded, options: [.ignoreUnknownCharacters]),
              let decoded = String(data: data, encoding: .utf8)?.lowercased() else {
            return false
        }
        return overridePhrases.contains(where: { decoded.contains($0) })
            || aiAddressedPhrases.contains(where: { decoded.contains($0) })
            || toolTokens.contains(where: { decoded.contains($0) })
    }
}
