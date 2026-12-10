// The folder-grant dialog (invariant 9). The runner draws it itself with CFUserNotificationDisplayAlert, so the
// sandboxed app can neither draw it nor word it. It shows only values the runner verified: the agent's fixed display
// name, the canonical folder path and the resolved binary path. The default button (Return) is "Don't allow"; a
// timeout or any failure is also "Don't allow". Dialogs are rate-limited so a misbehaving app cannot pester the user
// into clicking through.

import CoreFoundation
import Foundation

public enum GrantAnswer: Sendable, Equatable {
    case deny
    case grant(GrantLevel)
}

public protocol GrantPrompter: Sendable {
    /// Ask the user. Blocking; never called on the main thread.
    func ask(agent: RunAgent, folder: VerifiedFolder, binary: ResolvedBinary) -> GrantAnswer
}

public struct GrantDialogText: Sendable, Equatable {
    public var header: String
    public var message: String
    public var defaultButton: String
    public var alternateButton: String
    public var otherButton: String

    /// Built from verified values only.
    public static func make(agent: RunAgent, folder: VerifiedFolder, binary: ResolvedBinary) -> GrantDialogText {
        GrantDialogText(
            header: "Let \(agent.displayName) work in this folder from Counterphase?",
            message: """
            Folder: \(folder.path)
            Program: \(binary.path)

            Look only: it can read files here but not change them.
            Can edit: it can change files in this folder.
            """,
            defaultButton: "Don't allow",
            alternateButton: "Look only",
            otherButton: "Can edit")
    }
}

/// The real dialog.
public struct SystemGrantPrompter: GrantPrompter {
    public var timeout: TimeInterval

    public init(timeout: TimeInterval = 120) { self.timeout = timeout }

    public func ask(agent: RunAgent, folder: VerifiedFolder, binary: ResolvedBinary) -> GrantAnswer {
        let text = GrantDialogText.make(agent: agent, folder: folder, binary: binary)
        var response: CFOptionFlags = 0
        let status = CFUserNotificationDisplayAlert(
            timeout, CFOptionFlags(kCFUserNotificationCautionAlertLevel), nil, nil, nil,
            text.header as CFString, text.message as CFString,
            text.defaultButton as CFString, text.alternateButton as CFString, text.otherButton as CFString,
            &response)
        guard status == 0 else { return .deny }
        switch response & 0x3 {
        case CFOptionFlags(kCFUserNotificationAlternateResponse): return .grant(.lookOnly)
        case CFOptionFlags(kCFUserNotificationOtherResponse): return .grant(.canEdit)
        default: return .deny   // default button, cancel or timeout
        }
    }
}

/// At most one dialog at a time, at least `minimumGap` between dialogs, at most `maxPerWindow` per `window`, and no
/// new dialog for the same agent and folder for `afterDenial` once the user said Don't allow.
public struct GrantRateLimiter: Sendable {
    public var minimumGap: TimeInterval = 10
    public var window: TimeInterval = 600
    public var maxPerWindow = 5
    public var afterDenial: TimeInterval = 600

    private var shown: [Date] = []
    private var denials: [String: Date] = [:]
    private var showing = false

    public init() {}

    static func key(_ agent: RunAgent, _ folder: VerifiedFolder) -> String { "\(agent.rawValue)|\(folder.path.lowercased())" }

    /// Reserve a dialog slot; false when the dialog must not be shown now.
    public mutating func begin(agent: RunAgent, folder: VerifiedFolder, now: Date) -> Bool {
        guard !showing else { return false }
        if let denied = denials[Self.key(agent, folder)], now.timeIntervalSince(denied) < afterDenial { return false }
        shown = shown.filter { now.timeIntervalSince($0) < window }
        if let last = shown.last, now.timeIntervalSince(last) < minimumGap { return false }
        guard shown.count < maxPerWindow else { return false }
        shown.append(now)
        showing = true
        return true
    }

    public mutating func end(agent: RunAgent, folder: VerifiedFolder, answer: GrantAnswer, now: Date) {
        showing = false
        if answer == .deny { denials[Self.key(agent, folder)] = now }
    }
}
