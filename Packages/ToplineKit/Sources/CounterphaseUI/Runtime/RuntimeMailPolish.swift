// The store reads behind the mail polish pass: conversations (Message-ID references), who a reply goes to and what it
// quotes, attachments and invitations from the stored raw message, and a message's text for the conversation view.
// All read-only and local; nothing here fetches from a server or writes to a mailbox.

import Foundation
#if canImport(AppKit)
import AppKit
#endif
import Contacts
import GRDB
import CounterphaseCore
import CounterphaseStore
import CounterphaseMail
import CounterphaseModels

extension RuntimeStore {
    /// Per inbox mail, its conversation root (`MailThreads.conversationRoot`).
    public func conversationRoots(_ ids: [Int64]) throws -> [Int64: String] {
        guard !ids.isEmpty else { return [:] }
        let list = ids.map(String.init).joined(separator: ",")
        return try db.read { db in
            var out: [Int64: String] = [:]
            for r in try Row.fetchAll(db, sql: "SELECT id, mid, in_reply_to, refs FROM message WHERE id IN (\(list))") {
                if let root = MailThreads.conversationRoot(mid: r["mid"] ?? "", inReplyTo: r["in_reply_to"] ?? "", refs: r["refs"] ?? "") {
                    out[r["id"]] = root
                }
            }
            return out
        }
    }

    /// The addresses this account sends from: seen in its sent folder, plus its sign-in name when it is an address. The
    /// account is the one whose copy supplied the stored header, the same one a reply is sent from (`replySource`).
    func ownAddresses(_ header: MessageHeader, msgID: Int64) throws -> [String] {
        let accountID = header.account
        var known = try store.sentFromAddresses(account: accountID)
        if let account = try MailAccounts.load(from: store).first(where: { $0.id == accountID }), account.username.contains("@") {
            known.append(account.username.lowercased())
        }
        return known
    }

    /// The owner's own names, addresses and handles, so a greeting never names them and their own mail is known: "Your
    /// accounts", the names and addresses on their Sent mail (all accounts, most used first) and the accounts' sign-in
    /// addresses. Ask it `isMe`.
    public func ownerIdentity() throws -> OwnerIdentity {
        let rows = try db.read { db in
            try Row.fetchAll(db, sql: """
                SELECT m.from_name, m.from_addr FROM message m JOIN location l ON l.msg_id = m.id WHERE l.role = 'sent'
                GROUP BY m.from_name, m.from_addr ORDER BY COUNT(*) DESC LIMIT 20
                """)
        }
        var names: [String] = [], addresses: [String] = [], handles: [String] = []
        // What the owner confirmed in "Your accounts" comes first; Sent mail and the accounts add to it.
        if let profile = OwnerProfile.load(from: store)?.cleaned {
            if !profile.name.isEmpty { names.append(profile.name) }
            addresses = profile.addresses
            handles = profile.handles
        }
        for r in rows {
            if let n = r["from_name"] as String?, !n.isEmpty, !names.contains(n) { names.append(n) }
            if let a = (r["from_addr"] as String?)?.lowercased(), !a.isEmpty, !addresses.contains(a) { addresses.append(a) }
        }
        for account in (try? MailAccounts.load(from: store)) ?? [] where account.username.contains("@") {
            let a = account.username.lowercased()
            if !addresses.contains(a) { addresses.append(a) }
        }
        return OwnerIdentity(names: names, addresses: addresses, handles: handles)
    }

    /// Who Reply and Reply all reach, the subject and the quoted original, from the stored header and text.
    public func replyContext(_ id: Int64, timeZone: TimeZone = .current) throws -> ReplyContext? {
        // The same copy the writer sends from: header, quote and own addresses all from one account.
        guard let source = try store.replySource(msgID: id) else { return nil }
        let header = source.header
        // Who a reply reaches also leaves out the addresses confirmed in "Your accounts" (another account's, an alias):
        // mail from one of them is the owner's own, so the reply goes to the other person. The address a reply is
        // sent from still comes from this account alone (`ownAddresses`).
        var known = try ownAddresses(header, msgID: id)
        for a in OwnerProfile.load(from: store)?.cleaned.addresses ?? [] where !known.contains(a) { known.append(a) }
        let quoteText = source.quoteText
        let one = ReplyBuilder.recipients(header: header, known: known, all: false)
        let all = ReplyBuilder.recipients(header: header, known: known, all: true)
        let (fromOptions, defaultFrom) = try replyFromChoices(header: header, receivingAccountID: source.account)
        return ReplyContext(reply: one, replyAll: all, subject: ReplyBuilder.replySubject(header.subject),
                            quote: ReplyBuilder.quoteBlock(header: header, quoteText: quoteText, timeZone: timeZone),
                            fromOptions: fromOptions, defaultFrom: defaultFrom)
    }

    /// Full conversation for `item` from the store (inbound + Sent + archived turns sharing `message.root`), oldest first.
    func storedConversation(id: Int64) -> [MailItem]? {
        guard let info = try? store.conversationRoot(msgID: id) else { return nil }
        guard let hits = try? store.conversation(root: info.root, account: info.account), hits.count > 1 else { return nil }
        return hits.map(MailSearch.item)
    }

    /// Builds quick-pick recipients from saved email assistants, Favourite people, macOS Contacts (iCloud/Gmail/Outlook),
    /// and recent correspondents from synced mail.
    public func allQuickRecipients() -> [QuickRecipient] {
        var list: [QuickRecipient] = []
        var seenAddresses = Set<String>()

        // 1. Saved email assistants (ChatGPT dots, Claude Duet, Meta Muse, custom)
        for assistant in MailAssistantBook.load(from: store).assistants {
            for sender in assistant.senders {
                let addr = sender.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
                guard !addr.isEmpty, seenAddresses.insert(addr).inserted else { continue }
                list.append(QuickRecipient(name: assistant.name, address: addr, kind: .agent, symbol: assistant.kind.symbol))
            }
        }

        // 2. Favourite people with email addresses
        let people = (try? FavouritePeopleStore(store.db).all()) ?? []
        for person in people {
            let addr = person.address.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            guard !addr.isEmpty, seenAddresses.insert(addr).inserted else { continue }
            list.append(QuickRecipient(name: person.name, address: addr, kind: .person, symbol: "star.fill"))
        }

        // 3. macOS Contacts (aggregates iCloud, Gmail, and Outlook/Exchange contacts synced to this Mac)
        if CNContactStore.authorizationStatus(for: .contacts) == .authorized {
            let contactStore = CNContactStore()
            let keys: [CNKeyDescriptor] = [
                CNContactGivenNameKey as CNKeyDescriptor,
                CNContactFamilyNameKey as CNKeyDescriptor,
                CNContactNicknameKey as CNKeyDescriptor,
                CNContactOrganizationNameKey as CNKeyDescriptor,
                CNContactEmailAddressesKey as CNKeyDescriptor,
            ]
            let req = CNContactFetchRequest(keysToFetch: keys)
            try? contactStore.enumerateContacts(with: req) { contact, _ in
                let full = [contact.givenName, contact.familyName].filter { !$0.isEmpty }.joined(separator: " ")
                let baseName = full.isEmpty ? contact.organizationName : full
                let nick = contact.nickname.trimmingCharacters(in: .whitespacesAndNewlines)
                let name: String
                if !baseName.isEmpty && !nick.isEmpty && !baseName.localizedCaseInsensitiveContains(nick) {
                    name = "\(baseName) (\(nick))"
                } else {
                    name = baseName.isEmpty ? nick : baseName
                }
                for email in contact.emailAddresses {
                    let addr = (email.value as String).trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
                    guard addr.contains("@"), seenAddresses.insert(addr).inserted else { continue }
                    list.append(QuickRecipient(name: name.isEmpty ? addr : name, address: addr, kind: .contact, symbol: "person.crop.circle"))
                }
            }
        }

        // 4. Recent correspondents from synced iCloud / Gmail / Outlook mail (Sent recipients + non-bulk senders)
        let own = Set(((try? ownerIdentity())?.addresses ?? []).map { $0.lowercased() })
        let recentRows: [(String, String)] = (try? store.db.read { db in
            var out: [(String, String)] = []
            let sentRows = try Row.fetchAll(db, sql: """
                SELECT m.to_addrs FROM message m
                WHERE EXISTS (SELECT 1 FROM location l WHERE l.msg_id = m.id AND l.gone_at IS NULL AND (\(CounterphaseStore.sentFilter)))
                  AND m.to_addrs <> ''
                ORDER BY m.ts DESC LIMIT 200
                """)
            for r in sentRows {
                let raw: String = r["to_addrs"] ?? ""
                for addr in raw.split(whereSeparator: { ",; \t\n".contains($0) }) {
                    let clean = addr.trimmingCharacters(in: CharacterSet(charactersIn: "<>\"'")).lowercased()
                    if clean.contains("@"), !own.contains(clean) { out.append(("", clean)) }
                }
            }
            let inboundRows = try Row.fetchAll(db, sql: """
                SELECT m.from_name, m.from_addr FROM message m
                WHERE m.from_addr <> '' AND m.list_id = '' AND m.list_unsub = 0 AND m.auto_submitted = ''
                ORDER BY m.ts DESC LIMIT 300
                """)
            for r in inboundRows {
                let name: String = r["from_name"] ?? ""
                let addr: String = (r["from_addr"] ?? "").lowercased()
                if addr.contains("@"), !own.contains(addr), !addr.contains("noreply"), !addr.contains("no-reply") {
                    out.append((name, addr))
                }
            }
            return out
        }) ?? []
        var recentCount = 0
        for (name, addr) in recentRows where recentCount < 150 {
            guard seenAddresses.insert(addr).inserted else { continue }
            list.append(QuickRecipient(name: name.isEmpty ? addr : name, address: addr, kind: .recent, symbol: "clock"))
            recentCount += 1
        }
        return list
    }

    public static var contactsAuthorized: Bool {
        CNContactStore.authorizationStatus(for: .contacts) == .authorized
    }

    /// All send-capable account/address options across connected accounts (for New message From picker).
    public func allFromOptions() -> [ReplyFromOption] {
        guard let accounts = try? MailAccounts.load(from: store) else { return [] }
        var options: [ReplyFromOption] = []
        var seen = Set<String>()
        for account in accounts {
            let addrs = (try? MailAccounts.sendingAddresses(for: account, in: store)) ?? []
            let canSend = account.submission != nil
            for addr in addrs {
                let opt = ReplyFromOption(accountID: account.id, address: addr, canSend: canSend)
                if seen.insert(opt.id).inserted { options.append(opt) }
            }
        }
        return options
    }

    /// Available send-capable From options across all connected accounts, plus the default choice for `receivingAccountID`.
    public func replyFromChoices(header: MessageHeader, receivingAccountID: String) throws -> (options: [ReplyFromOption], defaultOption: ReplyFromOption?) {
        let accounts = try MailAccounts.load(from: store)
        var options: [ReplyFromOption] = []
        var seen = Set<String>()
        for account in accounts where account.submission != nil {
            for addr in try MailAccounts.sendingAddresses(for: account, in: store) {
                let opt = ReplyFromOption(accountID: account.id, address: addr, canSend: true)
                if seen.insert(opt.id).inserted { options.append(opt) }
            }
        }
        let receiving = accounts.first { $0.id == receivingAccountID }
        let chosenAccount: MailAccount?
        if let defID = receiving?.defaultReplyAccountID,
           let def = accounts.first(where: { $0.id == defID && $0.submission != nil }) {
            chosenAccount = def
        } else {
            chosenAccount = receiving
        }
        var defaultOption: ReplyFromOption?
        if let chosenAccount {
            let addrs = try MailAccounts.sendingAddresses(for: chosenAccount, in: store)
            if let addr = (try? ReplyBuilder.myAddress(header: header, known: addrs)) ?? addrs.first {
                defaultOption = ReplyFromOption(accountID: chosenAccount.id, address: addr, canSend: chosenAccount.submission != nil)
            }
        }
        return (options, defaultOption)
    }

    /// Who the message went to, from the stored header; this account's and "Your accounts" addresses read "me".
    public func recipients(_ id: Int64) throws -> MailRecipients? {
        guard let header = try store.message(id: id) else { return nil }
        let accounts = try MailAccounts.load(from: store)
        let account = accounts.first { $0.id == header.account }
        var own = Set(try store.sentFromAddresses(account: header.account).map { $0.lowercased() })
        if let addr = account?.username, addr.contains("@") { own.insert(addr.lowercased()) }
        for a in OwnerProfile.load(from: store)?.cleaned.addresses ?? [] { own.insert(a.lowercased()) }
        let accountAddress = account.flatMap { $0.username.contains("@") ? $0.username.lowercased() : nil }
        return MailRecipients.from(to: header.toAddrs, cc: header.ccAddrs, own: own, accountAddress: accountAddress)
    }

    /// The message's attachments, from the stored raw message (nothing is fetched).
    public func attachments(_ id: Int64) throws -> [MailAttachment] {
        guard let row = try db.read({ try Row.fetchOne($0, sql: "SELECT raw, truncated FROM body WHERE msg_id = ?", arguments: [id]) }),
              let raw = row["raw"] as Data?, !raw.isEmpty else { return [] }
        return MailMIME.attachmentList(raw, truncated: row["truncated"] ?? false)
    }

    public func attachmentData(_ id: Int64, index: Int) throws -> Data? {
        try db.read { try Data.fetchOne($0, sql: "SELECT raw FROM body WHERE msg_id = ?", arguments: [id]) }
            .flatMap { MailMIME.attachmentData($0, index: index) }
    }

    /// The invitation's first event, when the message carries one.
    public func invitation(_ id: Int64, timeZone: TimeZone = .current) throws -> CalendarInvite? {
        try calendarText(id).flatMap { CalendarInvite.parse($0, timeZone: timeZone) }
    }

    /// The stored plain text of a message.
    public func messageText(_ id: Int64) throws -> String? {
        try db.read { try String.fetchOne($0, sql: "SELECT text FROM body WHERE msg_id = ?", arguments: [id]) }
    }
}

/// Per-message results the reader asks for repeatedly while a mail is open; cleared on each reload.
@MainActor final class ReaderExtrasCache {
    var attachments: [Int64: [MailAttachment]] = [:]
    var invitations: [Int64: CalendarInvite?] = [:]
    var contexts: [Int64: ReplyContext?] = [:]
    var recipients: [Int64: MailRecipients?] = [:]
    func clear() { attachments = [:]; invitations = [:]; contexts = [:]; recipients = [:] }
}

extension CounterphaseRuntime {
    /// Hooks the reader's extras to the store. Reads are small and local; results are cached until the next reload.
    func wireMailPolish(cache: ReaderExtrasCache) {
        let mail = shell.mail
        let data = RuntimeStore(store)
        let tz = deps.calendar.timeZone
        mail.replyAutosave = DefaultsReplyAutosave()
        mail.newMailDrafts = DefaultsNewMailDraftStore()
        mail.refreshQuickRecipients = { [weak self] in self?.refreshQuickRecipients() }
        mail.requestContactsAccess = { [weak self] in
            let status = CNContactStore.authorizationStatus(for: .contacts)
            if status == .denied || status == .restricted {
                #if canImport(AppKit)
                if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Contacts") {
                    NSWorkspace.shared.open(url)
                }
                #endif
                return
            }
            _ = try? await CNContactStore().requestAccess(for: .contacts)
            await self?.refreshQuickRecipients().value
        }
        mail.replyContext = { item in
            if let hit = cache.contexts[item.id] { return hit }
            let ctx = try? data.replyContext(item.id, timeZone: tz)
            cache.contexts[item.id] = ctx
            return ctx
        }
        mail.forwardText = { [weak self] item in
            // The copy Reply quotes from: the stored body when this account holds it, else the snippet.
            guard let text = try? self?.store.replySource(msgID: item.id)?.quoteText, !text.isEmpty else { return nil }
            return text
        }
        mail.recipients = { item in
            if let hit = cache.recipients[item.id] { return hit }
            let r = try? data.recipients(item.id)
            cache.recipients[item.id] = r
            return r
        }
        let resolveAttachments: @MainActor (Int64, [String]) -> [MailAttachment] = { id, files in
            if let hit = cache.attachments[id] { return hit }
            let list = (try? data.attachments(id)) ?? []
            // Bodies not fetched yet: the names sync stored, without sizes.
            let shown = list.isEmpty ? files.enumerated().map { MailAttachment(index: $0.offset, name: $0.element, type: "", size: 0, complete: false) } : list
            if !list.isEmpty { cache.attachments[id] = shown }
            return shown
        }
        mail.attachments = { item in resolveAttachments(item.id, item.files) }
        mail.attachmentData = { item, a in try? data.attachmentData(item.id, index: a.index) }
        shell.brief.mailAttachments = { id, files in
            guard !files.isEmpty else { return [] }
            return resolveAttachments(id, files)
        }
        shell.brief.mailAttachmentData = { id, a in try? data.attachmentData(id, index: a.index) }
        mail.invitation = { item in
            if let hit = cache.invitations[item.id] { return hit }
            let invite = try? data.invitation(item.id, timeZone: tz)
            cache.invitations[item.id] = invite
            return invite
        }
        mail.messageText = { item in try? data.messageText(item.id) }
        // A conversation turn with no stored text (your replies in Sent, older archived turns): read from its mailbox,
        // read-only, when expanded. Kept in memory for the session, never written to the store.
        if let sync = deps.sync as? MailSync {
            mail.fetchConversationText = { item in
                do {
                    guard let raw = try await sync.readStoredMessage(id: item.id, accountID: item.account) else {
                        return .unavailable("This message could not be found in its mailbox.")
                    }
                    return .text(await Task.detached { MessageRender.plainText(raw: raw) }.value)
                } catch is CancellationError {
                    return .unavailable("Reading this message was stopped.")
                } catch {
                    return .unavailable("Could not reach the mail server to read this message.")
                }
            }
        }
        mail.loadStoredConversation = { id in
            await Task.detached { data.storedConversation(id: id) }.value
        }
    }

    @discardableResult
    func refreshQuickRecipients() -> Task<Void, Never> {
        quickRecipientsRefresh?.cancel()
        let data = data
        let task = Task { [weak self] in
            guard !Task.isCancelled else { return }
            let (recipients, authorized) = await Task.detached(priority: .utility) {
                (data.allQuickRecipients(), RuntimeStore.contactsAuthorized)
            }.value
            guard let self, !Task.isCancelled else { return }
            self.shell.mail.contactsAuthorized = authorized
            self.shell.mail.quickRecipients = recipients
        }
        quickRecipientsRefresh = task
        return task
    }

    /// Reply drafting on the summaries model (same route and consent; no cloud fallback from a failed local model). Only
    /// text for the grey proposal comes back; saving and sending stay the reader's explicit actions.
    func makeDraftReply(_ engine: DraftEngine) -> @MainActor (MailItem, ReplyDraftAsk) async -> DraftResult {
        let data = RuntimeStore(store)
        let tz = deps.calendar.timeZone
        let mail = shell.mail
        return { item, ask in
            let modelWriter = mail.insights[item.id]?.writer.flatMap { $0.source == .model ? $0.name : nil }
            let instructions = mail.replyInstructions
            let input: DraftInput? = await Task.detached {
                guard let header = try? data.store.message(id: item.id) else { return nil }
                let text = (try? data.messageText(item.id)) ?? header.snippet
                let owner = (try? data.ownerIdentity()) ?? .unknown
                // The writer from the whole text: the sign-off sits above the quote but may be inside the signature
                // block QuoteStripper folds away.
                let writer = ReplyWriter.resolve(text: text, displayName: header.fromName, address: header.fromAddr,
                                                 modelWriter: modelWriter, owner: owner)
                return DraftInput(fromName: header.fromName, fromAddr: header.fromAddr, subject: header.subject,
                                  text: String(QuoteStripper.split(text).body.prefix(6000)), now: Date(), timeZone: tz,
                                  intent: ask.intent, instruction: ask.instruction, gist: ask.gist, question: ask.question,
                                  sent: Date(timeIntervalSince1970: TimeInterval(header.ts)), writer: writer,
                                  style: data.replyStyleHint(item.id), instructions: instructions)
            }.value
            guard let input else { return .failed("This mail's text is not on this Mac yet") }
            return await engine.draft(input)
        }
    }
}
