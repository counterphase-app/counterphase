// Reply drafts in the owner's own style, on the runtime (3 December 2026).
//
//   drafting: `replyStyleHint` gives the composer and the draft prompt the card for the mail's language, a note about
//     the person and up to two past replies to them (DB reads only);
//   after a send: `captureReply` keeps the reply as a sample, off the main thread, and starts learning when a card
//     is due;
//   after a sync: `learnReplyStyle` checks staged Sent mail against the owner's own addresses and rewrites due cards
//     on the assistant model, in the background, with a working line.
//
// "Learn from my Sent mail" is read by the mail sync through one store flag (`StyleStore.sentWantedKey`), written here
// from the settings and the assistant route: by default on only when that model runs on this Mac.

import Foundation
import CounterphaseCore
import CounterphaseMail
import CounterphaseModels
import CounterphaseStore

extension RuntimeStore {
    /// The owner's own addresses for learning from Sent mail: "Your accounts" and the signed-in accounts only. Not
    /// every From address found in Sent (which `ownerIdentity` also counts for greetings): a message filed in Sent
    /// by a rule, or sent by someone else from a shared mailbox, must not teach Counterphase how the owner writes.
    func styleOwnAddresses() -> OwnerIdentity {
        var addresses = OwnerProfile.load(from: store)?.cleaned.addresses ?? []
        for a in (try? MailAccounts.load(from: store)) ?? [] where a.username.contains("@") {
            let x = a.username.lowercased()
            if !addresses.contains(x) { addresses.append(x) }
        }
        return OwnerIdentity(addresses: addresses)
    }

    /// What was learned that a reply to mail `id` can use; nil when nothing was.
    func replyStyleHint(_ id: Int64) -> ReplyStyleHint? {
        guard let header = try? store.message(id: id) else { return nil }
        let text = ((try? messageText(id)) ?? nil).flatMap { $0.isEmpty ? nil : $0 } ?? header.snippet
        let language = StyleLanguage.detect(QuoteStripper.split(text).body, fallback: "en")
        let contact = header.replyTo.split(whereSeparator: { $0 == " " || $0 == "," }).map(String.init).first { $0.contains("@") }
            ?? header.fromAddr
        let names = [ReplyFrame.firstName(header.fromName)].compactMap { $0 }
        return ReplyStyleLearner(store: store).hint(language: language, contact: contact, names: names)
    }

    /// Writes whether the mail sync should read Sent mail for learning.
    static func updateSentStylePolicy(_ store: CounterphaseStore) {
        let local = ((try? ModelRouteSetting.load(from: store)) ?? nil)?.route.isLocal ?? false
        let wanted = ReplyStyleLearner(store: store).settings.learnsFromSent(routeIsLocal: local)
        if ((try? store.meta(StyleStore.sentWantedKey, as: Bool.self)) ?? nil) != wanted {
            try? store.setMeta(StyleStore.sentWantedKey, wanted)
        }
    }
}

extension CounterphaseRuntime {
    func configureReplyStyle() {
        let data = data
        shell.mail.replyStyle = { item in data.replyStyleHint(item.id) }
        shell.mail.onReplySent = { [weak self] item, compose in self?.captureReply(item, compose) }
        RuntimeStore.updateSentStylePolicy(store)
    }

    /// A reply that went: its sample is kept (when learning is on), and learning starts if a card is now due.
    func captureReply(_ item: MailItem, _ c: ReplyCompose) {
        let store = store, now = nowStamp
        let reply = SentReply(session: c.session, account: item.account, to: c.to, proposed: c.proposed, text: c.text,
                              original: c.quote, ts: now)
        track { [weak self] in
            let due = await Task.detached { () -> Bool in
                let learner = ReplyStyleLearner(store: store)
                _ = try? learner.capture(reply, now: now)
                return !((try? learner.due(now: now)) ?? []).isEmpty
            }.value
            if due { self?.learnReplyStyle() }
        }
    }

    /// Staged Sent mail is checked against the owner's own addresses; due cards are rewritten on the assistant model.
    /// Never on scrolling or selection; one run at a time.
    func learnReplyStyle() {
        guard !styleLearning else { return }
        styleLearning = true
        let data = data, store = store, deps = deps, now = nowStamp
        track { [weak self] in
            defer { self?.styleLearning = false }
            let own = data.styleOwnAddresses()
            let due = await Task.detached { () -> [String] in
                let learner = ReplyStyleLearner(store: store)
                _ = try? learner.processStaged(isMe: { own.isMe($0) }, now: now)
                return (try? learner.due(now: now)) ?? []
            }.value
            guard !due.isEmpty, let model = (try? deps.summaries(store)) ?? nil else { return }
            let engine = StyleDistilEngine(model: model, database: store.db, now: deps.now)
            self?.shell.activity.set(.mail, "style", "Learning how you write…")
            defer { self?.shell.activity.set(.mail, "style", nil) }
            _ = await Task.detached { try? await ReplyStyleLearner(store: store).distil(engine, now: now) }.value
        }
    }
}
