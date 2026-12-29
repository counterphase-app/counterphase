// "Remember…" and "Not quite" on an Ask card (8 December 2026). A calm one-line field under any answer, a not-found
// line included: what should Counterphase remember for next time? Save (↩) keeps the sentence in the knowledge store
// that Settings → Learning & You lists (AskMemory, an ordinary fact record), with Undo (Z) on the card; Cancel (Esc)
// closes it. Typing "remember that…" straight into Ask does the same without the field.

import Foundation
import CounterphaseCore

/// A sentence remembered from Ask: the record's id, what it says, and the batch for Undo.
public struct AskRemembered: Equatable, Sendable {
    public var id: String
    public var says: String
    public var batch: String?
    /// It was already remembered: Undo leaves it as it was.
    public var existed: Bool
    public init(id: String, says: String, batch: String? = nil, existed: Bool = false) {
        self.id = id; self.says = says; self.batch = batch; self.existed = existed
    }

    /// "Remembered: Mum is priya@example.test"
    public var line: String { AskMemory.confirmation(says) }
}

extension AskModel {
    public static let teachPlaceholder = "What should Counterphase remember for next time? e.g. ‘Mum is priya@example.test’ or ‘Write to Sam in French’"
    public static let notQuitePlaceholder = "What was not quite right? e.g. ‘Mum is priya@example.test’ or ‘Use Sam’s work email’"

    /// Remembering is set up here (the knowledge store is attached).
    public var canTeach: Bool { services.remember != nil }

    /// The card can offer Remember… and Not quite: an answer, a not-found line, a blocked line or a compose question.
    public var offersTeach: Bool {
        guard canTeach else { return false }
        switch state {
        case .answered, .notFound, .blocked: return true
        case .idle, .working, .failed, .remembered: return false
        }
    }

    public var isTeaching: Bool { if case .editing = teach { true } else { false } }

    /// The saved sentence on the card, for Undo (Z).
    public var rememberedNow: AskRemembered? { if case .saved(let r) = teach { r } else { nil } }

    /// Opens the Remember field (Not quite also records that the answer missed, on this Mac).
    public func beginTeach(notQuite: Bool = false) {
        guard canTeach else { return }
        if notQuite { services.signal?(.notQuite) }
        teachText = ""
        teach = .editing(notQuite: notQuite)
        teachFocus += 1
    }

    /// Esc in the field, or Cancel.
    public func cancelTeach() {
        guard isTeaching || { if case .failed = teach { true } else { false } }() else { return }
        teachText = ""
        teach = .closed
    }

    /// Save (↩): the sentence goes to the knowledge store; the card says what was remembered, with Undo.
    public func saveTeach() async {
        guard isTeaching, let remember = services.remember else { return }
        let text = AskMemory.clean(teachText)
        guard !text.isEmpty else { cancelTeach(); return }
        teach = .saving
        guard let saved = await remember(text) else {
            teach = .failed("That could not be saved.")
            return
        }
        services.signal?(.remembered)
        teachText = ""
        teach = .saved(saved)
    }

    /// Undo (Z): the remembered sentence is taken back.
    public func undoRemember() async {
        guard let r = rememberedNow ?? rememberedDirect else { return }
        await services.forget?(r)
        if case .remembered = state {
            state = .idle
            rememberedDirect = nil
            lastQuestion = nil
        }
        teach = .closed
    }

    /// The fact typed straight into Ask ("remember that…"): saved at once, the card says so with Undo.
    func rememberDirect(_ fact: String, remember: (@MainActor (String) async -> AskRemembered?), generation gen: Int) async {
        items = []
        lastRequest = nil
        previousTurn = nil
        state = .working(partial: "")
        let saved = await remember(fact)
        guard gen == generation, !Task.isCancelled else { return }
        guard let saved else {
            state = .failed("That could not be remembered.")
            return
        }
        services.signal?(.remembered)
        rememberedDirect = saved
        teach = .saved(saved)
        state = .remembered(saved.line)
    }

    func resetTeach() {
        teach = .closed
        teachText = ""
        rememberedDirect = nil
    }

    /// Shows "Which email from Priya do you want to reply to? 1. …" and waits for the pick.
    public func askWhichReply(_ pending: PendingReply, calendar: Calendar) {
        pendingReply = pending
        showComposeQuestion(AskReplyPicker.question(person: pending.person, pending.candidates, calendar: calendar))
    }

    /// Closes the reply question once Reply opened.
    public func finishReply() {
        pendingReply = nil
        state = .idle
        items = []
    }
}
