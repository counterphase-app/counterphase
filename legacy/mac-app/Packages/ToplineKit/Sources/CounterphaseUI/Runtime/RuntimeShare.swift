// Share… on the runtime (3 December 2026). The sheet's services on the real store:
//
//   accounts: the connected mail accounts that can send (iCloud, Gmail, Outlook), the last one used first;
//   names: favourite people (store), then the Mac's Contacts (only with the system permission, asked on a click),
//     then people corresponded with (store; never lists or no-reply senders); never the owner's own addresses;
//   the item: title, sender or source, link, the gist already written (mail summary or feed gist) and the deep
//     summary's key points when there is one; a mail's text is read only for the opt-in "Include the email's text";
//   the note and the To-line fallback: the assistant model ("Summaries and drafts" route), with the style card;
//   Send: the guarded mailbox writer, once, from the chosen account (`LiveMailActions.sendNew`).

import Foundation
@preconcurrency import Contacts
import GRDB
import CounterphaseCore
import CounterphaseMail
import CounterphaseModels
import CounterphaseStore

/// New mail (not a reply) through the guarded writer. `LiveMailActions` implements it; previews do not.
public protocol NewMailSending: Sendable {
    func sendNew(_ request: NewMessageRequest, accountID: String, session: String) async throws -> SendReceipt
}

extension LiveMailActions: NewMailSending {}

struct LiveShareServices: ShareServices {
    static let accountKey = "share.account"

    let store: CounterphaseStore
    let model: @Sendable () -> ConfiguredModel?
    let sender: (any NewMailSending)?
    let ownAddresses: @Sendable () -> OwnerIdentity
    let signatureText: @Sendable () -> String
    let now: @Sendable () -> Date

    func accounts() async -> [ShareAccount] {
        let all = ((try? MailAccounts.load(from: store)) ?? []).filter { $0.submission != nil }
        let last = (try? store.setting(Self.accountKey)) ?? nil
        let list = all.map { ShareAccount(id: $0.id, address: $0.username.contains("@") ? $0.username : $0.id) }
        guard let last, let i = list.firstIndex(where: { $0.id == last }) else { return list }
        var out = list
        out.insert(out.remove(at: i), at: 0)
        return out
    }

    func rememberAccount(_ id: String) async { try? store.setSetting(Self.accountKey, id) }

    func favourites() async -> [FavouritePerson] { (try? FavouritePeopleStore(store.db).all()) ?? [] }

    func resolver() async -> RecipientResolver {
        let own = ownAddresses()
        return RecipientResolver(favourites: await favourites(),
                                 contacts: CNContactStore.authorizationStatus(for: .contacts) == .authorized ? SystemContactsLookup() : nil,
                                 correspondents: StoreCorrespondents(store: store), isMe: { own.isMe($0) })
    }

    func prepare(_ subject: KnowledgeSubject) async -> SharePrepared {
        let store = store
        return await Task.detached { () -> SharePrepared in
            let deep = (try? DeepSummaryStore(store.db).best(item: subject.key, model: nil))??.summary
            let points = deep.map { $0.refused ? [] : $0.keyPoints } ?? []
            switch subject.kind {
            case .mail:
                let id = subject.mailID
                let text = id.flatMap { (try? RuntimeStore(store).plainText($0)) ?? nil } ?? ""
                let gist = id.flatMap { (try? SummaryStore(store.db).best(messageID: $0, model: nil)) ?? nil }
                    .map { $0.gist.isEmpty ? ($0.fallback ? "" : $0.summary) : $0.gist } ?? ""
                let item = ShareItem(kind: .mail, title: subject.title, source: subject.author, date: subject.date,
                                     gist: ShareNotePrompt.cleanGist(gist), keyPoints: points, mailText: text.isEmpty ? nil : text)
                return SharePrepared(item: item, excerpt: String(text.prefix(ShareNotePrompt.excerptChars)), aiBlocked: subject.aiBlocked)
            case .feed:
                let row = Self.feedRow(subject.key, store: store)
                let item = ShareItem(kind: .article, title: subject.title, source: subject.sourceLine, link: subject.url, date: subject.date,
                                     gist: ShareNotePrompt.cleanGist(row.gist), keyPoints: points)
                return SharePrepared(item: item, excerpt: String(row.text.prefix(ShareNotePrompt.excerptChars)), aiBlocked: subject.aiBlocked)
            case .event, .reminder, .agent:
                return SharePrepared(item: ShareItem(kind: .article, title: subject.title, link: subject.url, date: subject.date),
                                     aiBlocked: subject.aiBlocked)
            }
        }.value
    }

    static func feedRow(_ key: String, store: CounterphaseStore) -> (gist: String, text: String) {
        let parts = key.split(separator: ":")
        guard parts.count == 3, parts[0] == "feed", let id = Int64(parts[2]) else { return ("", "") }
        let row = try? store.db.read { try Row.fetchOne($0, sql: "SELECT gist, text FROM feed_item WHERE id = ?", arguments: [id]) }
        guard let row = row ?? nil else { return ("", "") }
        return ((row["gist"] as String?) ?? "", (row["text"] as String?) ?? "")
    }

    /// The card in the owner's language, else the only (or newest) card there is.
    func styleCard() async -> String {
        let styles = StyleStore(store.db)
        let language = String((OwnerProfile.load(from: store)?.language ?? "en").prefix(2)).lowercased()
        if let card = try? styles.card(language.isEmpty ? "en" : language) { return card.text }
        let any = ((try? styles.cardRecords()) ?? []).filter { $0.state == .active }.compactMap(\.style)
            .max { $0.distilledAt < $1.distilledAt }
        return any?.text ?? ""
    }

    func signature() async -> String { signatureText() }

    func writeNote(_ input: ShareNoteInput) async -> ShareNoteResult {
        guard let m = model() else { return .unavailable }
        let engine = ShareNoteEngine(model: m, database: store.db, now: now)
        return await Task.detached { await engine.write(input) }.value
    }

    func parsePhrase(_ text: String) async -> SharePhrase.Parsed? {
        guard let m = model() else { return nil }
        let engine = SharePhraseEngine(model: m, database: store.db, now: now)
        return await Task.detached { await engine.parse(text) }.value
    }

    func send(_ outgoing: ShareOutgoing, session: String) async throws -> String {
        guard let sender else { throw ShareSendError("This mail account cannot send from Counterphase.") }
        let r = outgoing.request
        let request = NewMessageRequest(to: r.to, cc: r.cc, bcc: r.bcc, subject: r.subject, plain: r.plain, html: r.html)
        do {
            let receipt = try await sender.sendNew(request, accountID: outgoing.accountID, session: session)
            return switch receipt.sentCopy {
            case .filedByServer, .appended: "Sent · a copy is in Sent"
            case .unconfirmed: "Sent · the copy in Sent could not be confirmed"
            }
        } catch MailWriteError.sendUncertain {
            throw ShareSendError("The connection dropped while sending, so it may have gone. Check Sent before sending again.", uncertain: true)
        } catch let e as MailWriteError {
            throw ShareSendError(LiveMailActions.capitalised(e.description) + ". Nothing was sent.")
        } catch {
            throw ShareSendError("That did not send; nothing left this Mac.")
        }
    }

    func addFavourite(_ person: FavouritePerson) async throws {
        try FavouritePeopleStore(store.db).save(person, now: Timestamp(now().timeIntervalSince1970))
    }

    func contactsAccess() async -> ShareContactsAccess {
        switch CNContactStore.authorizationStatus(for: .contacts) {
        case .authorized, .limited: .granted
        case .notDetermined: .notAsked
        default: .denied
        }
    }

    func requestContactsAccess() async -> Bool {
        (try? await CNContactStore().requestAccess(for: .contacts)) ?? false
    }
}

/// The Mac's Contacts, by name; one candidate per email address. Used only once access was granted.
struct SystemContactsLookup: ShareContactsLookup {
    func people(matching name: String) async -> [ShareCandidate] {
        await Task.detached { () -> [ShareCandidate] in
            let store = CNContactStore()
            let keys: [CNKeyDescriptor] = [CNContactGivenNameKey as CNKeyDescriptor, CNContactFamilyNameKey as CNKeyDescriptor,
                                           CNContactNicknameKey as CNKeyDescriptor, CNContactEmailAddressesKey as CNKeyDescriptor]
            let predicate = CNContact.predicateForContacts(matchingName: name)
            guard let found = try? store.unifiedContacts(matching: predicate, keysToFetch: keys) else { return [] }
            var out: [ShareCandidate] = []
            for c in found.prefix(20) {
                let full = [c.givenName, c.familyName].filter { !$0.isEmpty }.joined(separator: " ")
                // A nickname counts as a name too: the resolver's rule matches it.
                let display = NameMatch.matches(name, name: full, aliases: []) || c.nickname.isEmpty ? full : c.nickname
                for e in c.emailAddresses {
                    let label = e.label.map { CNLabeledValue<NSString>.localizedString(forLabel: $0) } ?? ""
                    out.append(ShareCandidate(name: display.isEmpty ? full : display, address: e.value as String, origin: .contacts,
                                              detail: label))
                }
            }
            return out
        }.value
    }
}

/// People in the store's mail, by name or address.
struct StoreCorrespondents: ShareCorrespondentLookup {
    let store: CounterphaseStore
    func people(matching name: String) async -> [ShareCandidate] {
        let people = (try? CorrespondentStore(store.db).people(matching: name)) ?? []
        return people.map { ShareCandidate(name: $0.name, address: $0.address, origin: .correspondent, detail: "\($0.count) mails") }
    }
}

extension CounterphaseRuntime {
    /// Share… is offered once there is a store; Send needs an account that can send (the sheet says so otherwise).
    func configureShare() {
        let store = store, deps = deps, data = data
        shell.shareServices = LiveShareServices(
            store: store, model: { (try? deps.summaries(store)) ?? nil }, sender: deps.mailActions as? NewMailSending,
            ownAddresses: { data.styleOwnAddresses() },
            signatureText: { store.preference(MailPreferences.key, default: MailPreferences()).signature }, now: deps.now)
    }
}
