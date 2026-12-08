// From the Mac's own types to the companion's records, and from the phone's intents back to Mail's actions.
// Only what the Brief shows leaves the Mac: sender name, subject and Counterphase's line, never a body or an address.

import Foundation
import CounterphaseCore
import CounterphaseSync

public enum CompanionSnapshots {
    /// How many mails the phone may triage beyond the Brief's own.
    public static let triageCap = 30

    public static func card(_ m: MailItem) -> MailCard {
        let place: MailCard.Place = switch m.lane {
        case .needsYou: .needsYou
        case .worthReading: .worthReading
        case .held: .held
        }
        let line = m.summary.isEmpty ? m.why : m.summary
        return MailCard(id: cardID(m), from: m.from, subject: m.subject, line: line, place: place,
                        received: Date(timeIntervalSince1970: TimeInterval(m.ts)), needsReply: m.needs == .reply, unread: m.unread)
    }

    /// The account and Message-ID hashed; mail without a Message-ID falls back to its row (stable until a rebuild).
    public static func cardID(_ m: MailItem) -> String {
        MailCardID.make(account: m.account, messageID: m.mid.isEmpty ? "row:\(m.id)" : m.mid)
    }

    /// The Brief as the phone shows it. `mail` is Mail's list (the store's items): live inbox mail in Needs you and
    /// Worth reading, newest first after the Brief's own cards, goes to Triage.
    public static func brief(_ c: BriefContent, greeting: String, mail: [MailItem], device: String, at now: Date) -> BriefSnapshot {
        let briefIDs = Set(c.mail.map(\.id))
        let rest = mail
            .filter { $0.inbox && ($0.later ?? 0) == 0 && $0.lane != .held && !briefIDs.contains($0.id) }
            .sorted { $0.ts > $1.ts }
        let triage = (c.mail + rest).prefix(triageCap).map(card)
        return BriefSnapshot(
            composed: now, device: device, greeting: greeting,
            mail: c.mail.map(card), mailMore: c.mailMore,
            events: c.events.map { e in
                EventCard(id: e.id, title: e.title, start: Date(timeIntervalSince1970: TimeInterval(e.start)),
                          end: Date(timeIntervalSince1970: TimeInterval(e.end)), location: e.location, color: e.color)
            },
            reminders: c.reminders.map { r in
                ReminderCard(id: r.id, title: r.title, list: r.list, due: r.due.map { Date(timeIntervalSince1970: TimeInterval($0)) })
            },
            questions: [],      // agent questions: a later slice (docs/ios-companion.md)
            held: c.heldMail, worthReading: c.worthReading, triage: Array(triage))
    }
}

/// Applies the phone's intents through Mail's own actions: the same optimistic change, guarded writer, status line and
/// Undo (Z / ⌘Z) as a key pressed on the Mac.
///
/// The answer is the mailbox's, never the optimistic one (amendment 2): Archive and Later wait for the writer to confirm,
/// or to refuse and put the mail back, before the processor records anything or acknowledges the phone. While the
/// store's mail has not been read yet (a cold launch), an unknown card waits for a later drain instead of being refused.
public struct CompanionIntentHandler: IntentHandler {
    let isReady: @MainActor @Sendable () -> Bool
    let resolve: @MainActor @Sendable (String) -> MailItem?
    let perform: @MainActor @Sendable (MailAction, MailItem) async -> Result<MailActionOutcome, MailActionError>
    let teach: @MainActor @Sendable (MailVerb, MailItem) -> Void

    public init(isReady: @escaping @MainActor @Sendable () -> Bool = { true },
                resolve: @escaping @MainActor @Sendable (String) -> MailItem?,
                perform: @escaping @MainActor @Sendable (MailAction, MailItem) async -> Result<MailActionOutcome, MailActionError>,
                teach: @escaping @MainActor @Sendable (MailVerb, MailItem) -> Void) {
        self.isReady = isReady
        self.resolve = resolve
        self.perform = perform
        self.teach = teach
    }

    /// On Mail's view model: cards resolve against the store's items.
    @MainActor public static func mail(_ vm: MailViewModel) -> CompanionIntentHandler {
        CompanionIntentHandler(
            isReady: { [weak vm] in vm?.storeLoaded ?? false },
            resolve: { [weak vm] id in vm?.storeItems.first { CompanionSnapshots.cardID($0) == id } },
            perform: { [weak vm] action, item in
                guard let vm else { return .failure(MailActionError("Mail is not open")) }
                return await vm.performConfirmed(action, on: item)
            },
            teach: { [weak vm] verb, item in vm?.teachMail(verb, on: item, reader: false) })
    }

    @MainActor public func apply(_ intent: ActionIntent) async -> IntentResult {
        switch intent.verb {
        case .unknown: return .done(.unsupported, "Your Mac needs an update for that")
        case .archive, .later, .show, .holdBack: break
        case .reply:
            // Replies from the phone ship as drafts on the Mac until the claim path passes on real devices (amendment 3).
            return .done(.unsupported, "Replies from your iPhone come in a later version")
        default:
            return .done(.unsupported, "Your Mac does not do that from the iPhone yet")
        }
        guard intent.target.kind == .mail else { return .done(.unsupported, "Only mail can be sorted from the phone for now") }
        guard isReady() else { return .deferred("Your Mac is still loading your inbox") }
        guard let item = resolve(intent.target.id), item.inbox else {
            return .done(.alreadyDone, "That mail is no longer in your inbox")
        }
        switch intent.verb {
        case .archive:
            if let refusal = MailPresentation.archiveRefusal(item) { return .done(.rejected, refusal) }
            return Self.answer(await perform(.archive, item), done: "Archived")
        case .later(let until):
            return Self.answer(await perform(.later(until: Timestamp(until.timeIntervalSince1970)), item), done: "Later")
        case .show:
            teach(.show, item)
            return .done(.applied, "Shown from now on")
        case .holdBack:
            teach(.holdBack, item)
            return .done(.applied, "Held back from now on")
        default:
            return .done(.unsupported, "Your Mac needs an update for that")
        }
    }

    /// The writer's answer as the phone hears it: done, or refused with the writer's own fixed line.
    static func answer(_ result: Result<MailActionOutcome, MailActionError>, done: String) -> IntentResult {
        switch result {
        case .success: .done(.applied, done)
        case .failure(let error): .done(.rejected, error.message)
        }
    }
}
