// Slice D × Slice G (docs/proposals/2026-12-06-prompt-injection-plan.md): the one gate every hand-over path asks
// before an item leaves. `InjectionDetector` reads everything of the item that can go in a packet; a flagged item may
// not go by one click (a personal agent runs it at once; a coding agent opens on its file) or to the agent folder (a
// watcher picks it up with nobody pressing Return). The reader can still send it after an explicit "Send anyway",
// with the exact packet in front of them. Each block writes one content-free audit row (source, score, signals,
// action, target token): never the item's text, title or address.

import Foundation
import CounterphaseCore

public enum HandoverGate {
    /// The most characters inspected per call (`InjectionDetector` reads 32 K at a time); overlapping chunks so a
    /// phrase on a boundary is still seen. Past the largest packet (250 KB) nothing more can leave.
    static let chunk = 30_000
    static let overlap = 400
    static let maxChunks = 10

    /// Everything of the item from outside this Mac that a packet can carry, the reader's own note left out.
    static func untrustedText(_ item: HandoverItem) -> String {
        var parts: [String] = []
        let s = item.subject
        if let sel = item.selection { parts.append(sel) }
        if let body = item.body { parts.append(body) }
        for t in item.thread.sorted(by: { $0.date < $1.date }) { parts.append(t.sender); parts.append(t.text) }
        if let d = item.summary {
            parts += [d.executive] + d.keyPoints + d.topics + d.keywords + d.sections.flatMap { [$0.heading, $0.summary] }
        }
        parts.append(s.gist)
        parts += item.highlights
        parts += [s.author, s.address, s.publication]
        parts += s.details.map(\.value)
        if let u = s.url { parts.append(u.absoluteString) }
        return parts.filter { !$0.isEmpty }.joined(separator: "\n")
    }

    /// The item's assessment: the strongest of its chunks, with every flagged signal named.
    public static func assess(_ item: HandoverItem) -> InjectionAssessment {
        let text = untrustedText(item)
        let title = item.subject.title
        var chunks: [String] = []
        if text.count <= chunk {
            chunks = [text]
        } else {
            var start = text.startIndex
            while start < text.endIndex, chunks.count < maxChunks {
                let end = text.index(start, offsetBy: chunk, limitedBy: text.endIndex) ?? text.endIndex
                chunks.append(String(text[start..<end]))
                guard end < text.endIndex else { break }
                start = text.index(end, offsetBy: -overlap, limitedBy: text.startIndex) ?? end
            }
        }
        let all = chunks.enumerated().map { n, c in InjectionDetector.inspect(text: c, subject: n == 0 ? title : nil) }
        guard var best = all.max(by: { $0.score < $1.score }) else { return .clean }
        if best.isFlagged {
            var signals = best.signals
            for a in all where a.isFlagged { for sig in a.signals where !signals.contains(sig) { signals.append(sig) } }
            best = InjectionAssessment(score: best.score, level: best.level, signals: signals, hiddenCharacters: best.hiddenCharacters)
        }
        return best
    }

    /// The same off the main actor.
    public static func assessAsync(_ item: HandoverItem) async -> InjectionAssessment {
        await Task.detached(priority: .userInitiated) { assess(item) }.value
    }

    public static func decision(_ item: HandoverItem) -> HandoverSafetyDecision {
        HandoverSafetyDecision(assessment: assess(item))
    }

    /// Where the item leaves without a further step by the reader. The clipboard and ChatGPT only copy: nothing goes
    /// until the reader pastes it themselves.
    public static func isGated(_ target: HandoverTarget) -> Bool { target != .clipboard && target != .chatgpt }

    public static func isGated(_ target: SendTarget) -> Bool {
        switch target {
        case .agent, .email: true
        case .coding(let t): isGated(t)
        }
    }

    /// The agent folder is the folder hand-over; every other gated target is a one-click hand-over.
    public static func isFolder(_ target: SendTarget) -> Bool { target == .coding(.other) }

    /// Whether `decision` lets the item go to `target` without the reader's explicit confirm.
    public static func allows(_ decision: HandoverSafetyDecision, target: SendTarget) -> Bool {
        guard isGated(target) else { return true }
        return isFolder(target) ? decision.allowsFolder : decision.allowsOneClick
    }

    /// The content-free audit row for a blocked hand-over; nil when the item is not flagged.
    public static func auditEntry(_ decision: HandoverSafetyDecision, target: SendTarget, now: Date) -> SecurityAuditEntry? {
        decision.auditEntry(source: .handover,
                            action: isFolder(target) ? .blockedFolderHandover : .blockedOneClickHandover,
                            target: auditTarget(target), now: Timestamp(now.timeIntervalSince1970))
    }

    /// "handover:claude_code", "handover:other", or "agent:personal" (a personal agent's name and address never go in
    /// the log).
    public static func auditTarget(_ target: SendTarget) -> String {
        switch target {
        case .agent, .email: "agent:personal"
        case .coding(let t): "handover:" + t.rawValue
        }
    }

    // MARK: Words (short on screen, the reason on hover)

    public static let confirmLabel = "Send anyway"
    public static let blockedLine = "Check what goes, then Send anyway."
    /// A send with no composer to confirm in (the Agents page's bar with an item attached).
    public static let refusedLine = "This item reads like instructions to an AI. Hand it over from the item to check what goes."
    public static let blockedHelp = "This item has text that reads like instructions to an AI, so it does not go in one click. "
        + "Read what goes below; Send anyway sends exactly that."
}
