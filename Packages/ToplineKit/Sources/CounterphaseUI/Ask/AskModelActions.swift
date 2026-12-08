// What an Ask answer offers to do next (7 December 2026; docs/proposals/2026-12-07-ask-actions-fable.md). After an
// answer that cites a mail or an agenda item, one small call proposes up to three actions; CounterphaseCore
// (Ask/AskActions.swift) reads its reply as data and checks every field. What passes shows as quiet pills. A pill only
// opens the reply box, the New message sheet or the quick-add card: nothing is sent, saved or added from here.

import Foundation
import CounterphaseCore

/// Who a new email may go to: the people on each cited mail (by item id) and the owner's contacts.
public struct AskActionPeople: Sendable {
    public var participants: [String: [AskContact]]
    public var contacts: [AskContact]

    public init(participants: [String: [AskContact]] = [:], contacts: [AskContact] = []) {
        self.participants = participants; self.contacts = contacts
    }
}

extension AskModel {
    /// Forgets the actions on screen and drops a proposing call still running (a new question, Esc, another mail).
    func resetActions() {
        actionsGeneration += 1
        actionsTask?.cancel()
        actionsTask = nil
        actions = []
        proposingActions = false
    }

    /// Starts the proposing call for an answer just shown. Skipped when no call is set up, or when the answer cites
    /// no mail or agenda item. A failed or unreadable reply leaves the answer as it is, with no pills.
    func proposeActions(question: String, answer: AskAnswer, items: [AskItem]) {
        resetActions()
        guard let propose = services.proposeActions else { return }
        let lookup = Dictionary(items.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        let cited = answer.cited.compactMap { lookup[$0] }
        guard AskActionPrompt.worthAsking(cited: cited) else { return }
        let gen = actionsGeneration
        let now = now(), calendar = calendar
        let request = AskActionRequest(question: question, answer: Self.shownText(answer), cited: cited, now: now, calendar: calendar)
        proposingActions = true
        actionsTask = Task { [weak self] in
            let reply = await propose(request)
            guard let self, gen == self.actionsGeneration, !Task.isCancelled else { return }
            var found: [AskAction] = []
            let raw = reply.map(AskActionParser.parse) ?? []
            if !raw.isEmpty {
                let people = await self.services.actionPeople?(cited) ?? AskActionPeople()
                guard gen == self.actionsGeneration, !Task.isCancelled else { return }
                let context = AskActionContext(cited: cited, participants: people.participants, contacts: people.contacts,
                                               question: question, now: now, calendar: calendar)
                found = AskActionValidator.validate(raw, context: context)
                // An event or a reminder needs the quick-add card to be checked in; without it neither is offered.
                if self.services.quickAdd?() == nil { found.removeAll { $0.kind == .event || $0.kind == .reminder } }
            }
            if !found.contains(where: { $0.kind == .reply || $0.kind == .email }),
               let fallback = AskActionValidator.fallbackReply(question: question, answer: request.answer, cited: cited) {
                found.insert(fallback, at: 0)
                if found.count > AskActionPrompt.maxActions { found = Array(found.prefix(AskActionPrompt.maxActions)) }
            }
            self.actions = found
            self.proposingActions = false
        }
    }

    /// The answer as the reader sees it, with its citation numbers.
    static func shownText(_ answer: AskAnswer) -> String {
        answer.parts.map { part -> String in
            switch part {
            case .text(let s): s
            case .cite(let n, _): "[\(n)]"
            }
        }.joined()
    }

    /// The reader clicked a pill. Only an action on screen runs, and running it only opens a composer or the card.
    public func perform(_ action: AskAction) {
        guard actions.contains(action) else { return }
        services.perform?(action, byID[action.itemID])
    }

    /// Waits for the proposing call (tests).
    public func settleActions() async { await actionsTask?.value }
}
