// Learning how the owner writes (3 December 2026). The runtime calls these off the main thread:
//
//   after a reply is sent here: `capture` stores the sample (the proposal and what went, or a reply written from
//     scratch), authored part only;
//   after a sync: `processStaged` keeps Sent mail only when it came from one of the owner's own addresses;
//   in the background: `distil` asks the assistant model for a short card per language once 5 new replies are in,
//     or daily while any are new. A card the owner edited is theirs: learning only adds to it;
//   when drafting: `hint` gives the card, a contact note and at most two past replies to that person.
//
// Stop learning stops capture and distillation. Nothing here sends mail or leaves this Mac except the distillation
// call, which goes to the assistant model the owner chose (on this Mac by default).

import CounterphaseCore
import CounterphaseStore
import Foundation
import GRDB
import ToplineAI
import ToplineCore

/// A reply that just left from Counterphase's composer.
public struct SentReply: Sendable, Hashable {
    /// The compose session: one sample per reply.
    public var session: String
    public var account: String
    public var to: [String]
    /// The proposal the owner accepted, as it was shown (greeting and closing included); nil when written from scratch.
    public var proposed: String?
    /// What was sent: the owner's own text (the quoted original is added later by the writer, so it is not here).
    public var text: String
    /// The mail being answered, for the language when the reply is too short to tell.
    public var original: String
    public var ts: Timestamp

    public init(session: String, account: String = "", to: [String], proposed: String? = nil, text: String, original: String = "",
                ts: Timestamp) {
        self.session = session; self.account = account; self.to = to; self.proposed = proposed; self.text = text
        self.original = original; self.ts = ts
    }
}

public struct StyleDistilEngine: Sendable {
    public let model: ConfiguredModel
    let ledger: UsageLedger?

    public init(model: ConfiguredModel, database: (any DatabaseWriter)?, pricing: PriceBook = .bundled,
                now: @escaping @Sendable () -> Date = { Date() }) {
        self.model = model
        self.ledger = database.map { UsageLedger($0, pricing: pricing, now: now) }
    }

    /// The card, or nil when the model could not answer (the old card stands).
    public func distil(language: String, samples: [StyleSample], current: StyleBody?, evidence: [String: Int], now: Timestamp) async
        -> StyleDistilResult? {
        let letters = StyleDistilPrompt.contactLetters(samples)
        let fence = UntrustedFence(name: StyleDistilPrompt.fenceName)
        let user = StyleDistilPrompt.user(language: language, samples: samples, current: current, contacts: letters, now: now, fence: fence)
        let request = ModelRequest(tier: .fast, model: model.route.model, system: StyleDistilPrompt.system(fence: fence),
                                   messages: [ChatMessage(.user, user)], maxTokens: model.route.isLocal ? 500 : 1200,
                                   format: .jsonSchema(Data(StyleDistilPrompt.schemaJSON.utf8)))
        guard let r = try? await model.complete(request, purpose: .other, ledger: ledger), r.stopReason != .refusal else { return nil }
        return StyleDistilPrompt.parse(r.text, contacts: letters, evidence: evidence, userOwned: current?.userOwned ?? false)
    }
}

public struct ReplyStyleLearner: Sendable {
    public let store: CounterphaseStore
    public init(store: CounterphaseStore) { self.store = store }

    var styles: StyleStore { StyleStore(store.db) }

    public var settings: ReplyStyleSettings { ((try? store.setting(ReplyStyleSettings.key, as: ReplyStyleSettings.self)) ?? nil) ?? ReplyStyleSettings() }

    public func save(_ s: ReplyStyleSettings) throws { try store.setSetting(ReplyStyleSettings.key, json: s) }

    // MARK: Capture

    /// Stores a reply sent here as a sample. Returns its language, or nil when learning is stopped or nothing was
    /// authored.
    @discardableResult
    public func capture(_ reply: SentReply, now: Timestamp) throws -> String? {
        guard settings.learning else { return nil }
        let text = ReplyStyleText.authored(reply.text)
        guard !text.isEmpty, let to = reply.to.first(where: { $0.contains("@") }) else { return nil }
        let proposed = reply.proposed.map(ReplyStyleText.authored).flatMap { $0.isEmpty ? nil : $0 }
        let language = StyleLanguage.detect(text, fallback: StyleLanguage.detect(reply.original, fallback: "en"))
        let sample = StyleSample(kind: proposed == nil ? .scratch : .edit, ref: "reply:" + reply.session, language: language,
                                 contact: to, proposed: proposed, text: text, ts: reply.ts)
        return try styles.add(sample, account: reply.account, now: now) ? language : nil
    }

    // MARK: Sent mail

    /// Staged Sent mail becomes samples when it came from one of the owner's own addresses (`isMe`); anything else,
    /// or a message with nothing authored, is skipped and never fetched again. Returns the samples kept.
    @discardableResult
    public func processStaged(isMe: (String) -> Bool, now: Timestamp, limit: Int = 50) throws -> Int {
        var kept = 0
        for staged in try styles.staged(limit: limit) {
            let account = staged.account.isEmpty ? nil : staged.account
            guard settings.learning, let (_, header) = try store.message(mid: staged.mid, account: account), isMe(header.fromAddr) else {
                try styles.resolve(ref: staged.ref, as: nil, now: now)
                continue
            }
            let text = ReplyStyleText.authored(staged.text)
            let to = header.toAddrs.split(separator: " ").map(String.init).first { $0.contains("@") && !isMe($0) }
            guard !text.isEmpty, let to else { try styles.resolve(ref: staged.ref, as: nil, now: now); continue }
            let sample = StyleSample(kind: .sent, ref: staged.ref, language: StyleLanguage.detect(text), contact: to, text: text,
                                     ts: header.ts)
            try styles.resolve(ref: staged.ref, as: sample, now: now)
            kept += 1
        }
        return kept
    }

    // MARK: Distillation

    /// Languages whose card is due (5 new replies, or a day since the last card with any new).
    public func due(now: Timestamp) throws -> [String] {
        guard settings.learning else { return [] }
        return try styles.counts().keys.sorted().filter { lang in
            let record = try styles.cardRecord(lang)
            if record?.state == .paused { return false }
            let card = record?.style
            return StyleDistil.isDue(newSamples: try styles.newSamples(language: lang, since: card?.distilledAt ?? 0), card: card, now: now)
        }
    }

    /// Writes the due cards. Returns the languages updated.
    @discardableResult
    public func distil(_ engine: StyleDistilEngine, now: Timestamp) async throws -> [String] {
        var updated: [String] = []
        for lang in try due(now: now) {
            let all = try styles.samples(language: lang)
            let current = try styles.cardRecord(lang)?.style
            let picked = StyleDistil.pick(all, now: now)
            let evidence = Dictionary(all.map { ($0.contact, 1) }, uniquingKeysWith: +)
            guard let result = await engine.distil(language: lang, samples: picked, current: current, evidence: evidence, now: now)
            else { continue }
            // Stop learning while the model ran: nothing is written.
            guard settings.learning, (try styles.cardRecord(lang))?.style == current else { continue }
            try styles.saveCard(Self.merged(current, result, language: lang, learnedFrom: all.count, now: now),
                                origin: current?.userOwned == true ? .told : .behaviour, action: "learn", now: now)
            updated.append(lang)
        }
        return updated
    }

    /// A new result on top of the current card. The owner's own card is never changed: the result only becomes the
    /// addition after it, and contact notes are only added; its greeting and closing stay as they were.
    public static func merged(_ current: StyleBody?, _ r: StyleDistilResult, language: String, learnedFrom: Int, now: Timestamp) -> StyleBody {
        var body = current ?? StyleBody(language: language)
        if body.userOwned {
            body.addendum = r.card
            for n in r.contacts where body.note(for: n.address) == nil { body.contacts.append(n) }
        } else {
            body.learned = r.card
            body.greeting = r.greeting
            body.closing = r.closing
            body.contacts = r.contacts
        }
        body.learnedFrom = learnedFrom
        body.distilledAt = now
        return body
    }

    // MARK: Editing (the knowledge page)

    /// The owner's edit: the card becomes theirs. Learning from now on only adds after it.
    @discardableResult
    public func edit(language: String, text: String, now: Timestamp) throws -> String? {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty else { return nil }
        var body = try styles.cardRecord(language)?.style ?? StyleBody(language: language)
        guard body.text != t else { return nil }
        body.userText = t
        body.addendum = ""
        return try styles.saveCard(body, origin: .told, action: "update", now: now)
    }

    /// Reset: the card and its samples go. The card's history keeps it, so Undo on the page brings the card back.
    @discardableResult
    public func reset(language: String, now: Timestamp) throws -> String? {
        try styles.delete(language: language)
        guard try styles.cardRecord(language) != nil else { return nil }
        return try KnowledgeStore(store.db).delete([StyleBody.recordID(language)], now: now)
    }

    // MARK: Drafting

    /// What a reply in `language` to `contact` gets: the card, a note about this person when there is clear evidence,
    /// and at most two of the owner's own past replies to them. Nil when nothing was learned.
    public func hint(language: String, contact: String, names: [String] = []) -> ReplyStyleHint? {
        let card = (try? styles.card(language)) ?? nil
        let past = contact.isEmpty ? [] : ((try? styles.samples(contact: contact)) ?? [])
        let exemplars = ReplyStyle.exemplars(past, contact: contact, language: language, names: names)
        let hint = ReplyStyleHint(language: language, card: card?.text ?? "", contactNote: card?.note(for: contact), exemplars: exemplars,
                                  greeting: card?.greeting, closing: card?.closing, learnedFrom: card?.learnedFrom ?? 0)
        return hint.isEmpty && hint.greeting == nil && hint.closing == nil ? nil : hint
    }
}
