// One conversation per email agent (Marc, 7 December 2026, build 1084: "Muse interface still a mess. Clicking Dismiss
// does nothing it seems."). The owner's messages and the agent's updates in one timeline, each answer right under the
// message it answers; Clear takes an update off at once with Undo and stays off after a reload; Show cleared brings them
// back greyed; Needs you stays pinned; a correction folds into what it corrects; a failed message retries from its
// bubble; each message's receipt (Delivered, Read by, picked up, answered) is honest about what is known. Synthetic
// names, addresses and conversations only.

import Testing
import SwiftUI
import AppKit
import Foundation
import CounterphaseCore
import CounterphaseDispatch
import CounterphaseStore
import CounterphaseAgentKit
@testable import CounterphaseMail
@testable import CounterphaseUI

/// 7 December 2026, 18:00 UTC.
private let t0 = Date(timeIntervalSince1970: 1_796_666_400)
private let museAddress = "alex@mail.example"     // Muse reads and writes from the owner's Gmail (a connected account)
private let pass = "Authentication-Results: mx.example.test; dkim=pass header.d=mail.example; dmarc=pass header.from=mail.example"

private func at(_ minutes: Double) -> Date { t0.addingTimeInterval(minutes * 60) }

private func send(_ id: String, _ title: String, minutes: Double, state: AgentEmailSend.State = .sent, about: String? = nil,
                  thread: AgentEmailThread? = nil) -> AgentEmailSend {
    var s = AgentEmailSend(id: id, agent: "muse", name: "Muse", title: title, to: museAddress, account: "icloud",
                           mid: "\(id)@example.test", threaded: thread != nil, about: about, at: at(minutes), state: state)
    s.whole = true
    s.thread = thread
    return s
}

private func post(_ id: String, _ title: String, body: String? = nil, minutes: Double, dismissed: Bool = false) -> StoredAgentPost {
    let p = AgentPost(agent: "muse", id: id, kind: .result, title: title, ts: AgentPostDates.iso(at(minutes)), body: body)
    return StoredAgentPost(agent: "muse", postID: id, digest: id, status: .accepted, ts: at(minutes), imported: at(minutes),
                           file: "push:" + id, dismissed: dismissed, post: p)
}

@MainActor
private struct Muse {
    let h: PushHarness
    let model: AgentsModel
    let outbox: AgentEmailOutbox
    let mail = FakeAgentMail()

    /// Muse paired by email; its book (threads, pickups), sends, posts and rows as given.
    init(sends: [AgentEmailSend] = [], posts: [StoredAgentPost] = [], threads: [String: AgentEmailThread] = [:],
         pickups: [String: Date] = [:], rows: [AgentStatus] = [], held: Set<String> = [], personalStore: Bool = false) throws {
        var h = try PushHarness()
        h.clock = at(60)
        try h.engine.pairEmail(agent: "muse", name: "Muse", address: "alex@example.test", account: "icloud", via: .copied, trust: .sender,
                               senders: [museAddress])
        var book = EmailPairingBook.load(from: h.store)
        book.threads = threads
        book.pickups = pickups
        try book.save(to: h.store)
        try h.store.setSetting(AgentEmailOutbox.key, json: sends)
        self.h = h
        let m = AgentsModel(now: { at(60) })
        m.push = PushAgentsModel(engine: h.engine)
        let o = AgentEmailOutbox(store: h.store, now: { at(60) })
        let mail = self.mail
        o.transport = { r, a, s in try mail.send(r, a, s) }
        o.undoSeconds = { 3 }
        o.pause = { _ in try await Task.sleep(for: .milliseconds(40)) }
        o.fromOptions = {
            [ReplyFromOption(accountID: "gmail", address: museAddress), ReplyFromOption(accountID: "icloud", address: "alex@example.test")]
        }
        m.email = o
        outbox = o
        let pairing = try #require(m.push?.email.pairings["muse"])
        m.page.connections = AgentConnections.rows(roster: AgentRoster(), dispatch: [], personal: [], sources: AgentSourceSettings(),
                                                   mail: [pairing], installed: { _ in false })
        if personalStore {
            let personal = PersonalAgentsModel(engine: PersonalAgentsEngine(store: h.store, key: { _ in nil }), now: { at(60) })
            personal.reload()
            m.personal = personal
        } else {
            var snap = PersonalSnapshot()
            snap.agents = [PersonalAgent(id: "muse", name: "Muse", created: at(-600))]
            snap.posts = posts
            // As the on-Mac model judged them when they arrived: shown, except the ones it held as quiet notes.
            for p in posts {
                let key = p.agent + ":" + p.postID
                snap.pushed.pushed[key] = p.ts
                snap.pushed.byPost[key] = AgentPushJudgement(title: p.post?.title ?? "", signal: held.contains(p.postID) ? .held : .done, why: "")
            }
            let personal = PersonalAgentsModel(now: { at(60) })
            personal.show(snap)
            m.personal = personal
        }
        m.setPushed(rows)
        m.selectAgent("muse")
        model = m
    }

    var titles: [String] { model.conversation(of: "muse").entries.map(\.title) }
}

/// A needs_me update as the intake files it (PushInboxEngine.upsertNeed).
private func ask(_ event: String, _ line: String, minutes: Double) -> AgentStatus {
    var row = PushedStatus(id: "drop:muse:post-\(event)", source: .drop, thread: "post-\(event)", agent: "Muse", project: "",
                           line: line, state: .needsYou, detail: "Needs your input", ts: at(minutes), link: nil, request: event,
                           hooked: false, owner: "muse", question: line)
    row.askText = line
    return row.status
}

@MainActor @Suite struct AgentConversationTests {
    @Test func receiptsShareOneAccountLookupAndRefreshWhenAccountsChange() throws {
        let sends = (0..<80).map { send("s\($0)", "Note", minutes: Double($0)) }
        let muse = try Muse(sends: sends)
        var reads = 0
        var options = [ReplyFromOption(accountID: "gmail", address: museAddress)]
        muse.outbox.fromOptions = { reads += 1; return options }

        let first = muse.model.conversationReceipts()
        #expect(sends.allSatisfy { first.receipt($0).mailboxConnected })
        #expect(reads == 1)
        _ = muse.model.conversationReceipts()
        #expect(reads == 1, "drawing again reads no store: the outbox keeps the options it loaded")
        options = []
        muse.outbox.reloadFromOptions()      // the runtime, after a mail reload: accounts may have changed
        let next = muse.model.conversationReceipts()
        #expect(sends.allSatisfy { !next.receipt($0).mailboxConnected })
        #expect(reads == 2)
    }

    // MARK: Order and threading

    @Test func oneTimelineOldestFirstWithEachAnswerRightUnderItsMessage() throws {
        let s1 = send("s1", "What's the time in New York?", minutes: 0)
        let s2 = send("s2", "Can you book the Porto hotel?", minutes: 30)
        let muse = try Muse(sends: [s2, s1], posts: [
            post("morning", "Three things today", minutes: -60),
            post("ny", "It's 13:05 in New York", minutes: 50),        // arrived late, answers s1
            post("parcel", "Parcel arrives tomorrow", minutes: 10),
        ], threads: ["muse:ny": AgentEmailThread(messageID: "ny-reply@mail.example", subject: "Re: [Counterphase] What's the time", answers: s1.mid)])
        #expect(muse.titles == ["Three things today", "What's the time in New York?", "It's 13:05 in New York",
                                "Parcel arrives tomorrow", "Can you book the Porto hotel?"])
        let entries = muse.model.conversation(of: "muse").entries
        let reply = try #require(entries.first { $0.title == "It's 13:05 in New York" })
        #expect(reply.reply && !reply.root && reply.parent == "send:s1")
        #expect(entries.first { $0.title == "Parcel arrives tomorrow" }?.root == true)
        #expect(entries.filter(\.isMine).count == 2, "the owner's messages are bubbles in the same list, no separate section")
    }

    @Test func theOwnersAnswerToAQuestionSitsUnderTheQuestion() throws {
        let q = ask("evt-7", "Which hotel for Porto, river or old town?", minutes: 0)
        let a = send("s3", "The river one", minutes: 40, about: q.dismissKey)
        let muse = try Muse(sends: [a], posts: [post("later", "Weather for Saturday", minutes: 20)], rows: [q])
        // Answered from its card: off Needs you (as settleQuickReplies does), into the conversation with the answer under it.
        muse.model.dismissQuietly(q)
        #expect(muse.titles == ["Which hotel for Porto, river or old town?", "The river one", "Weather for Saturday"])
        #expect(muse.model.conversation(of: "muse").clearedCount == 0, "an answered question is not cleared")
    }

    @Test func dayOrderIsPureAndKeepsEveryLine() {
        func e(_ id: String, _ m: Double, parent: String? = nil) -> AgentConversationEntry {
            var x = AgentConversationEntry(id: id, kind: .post(post(id, id, minutes: m)), ts: at(m))
            x.parent = parent
            return x
        }
        // A loop (two lines naming each other) never loses either.
        let ordered = AgentConversation.order([e("a", 0, parent: "b"), e("b", 5, parent: "a"), e("c", 2)])
        #expect(Set(ordered.map(\.id)) == ["a", "b", "c"])
        #expect(AgentConversation.order([e("x", 9), e("y", 1), e("z", 3, parent: "x")]).map(\.id) == ["y", "x", "z"])
    }

    // MARK: Needs you, corrections

    @Test func anOpenQuestionIsPinnedAboveNotRepeatedInTheConversation() throws {
        let q = ask("evt-8", "Approve the plumber's quote?", minutes: 5)
        let muse = try Muse(posts: [post("p", "Bins go out tonight", minutes: 0)], rows: [q])
        #expect(muse.model.visible.contains { $0.id == q.id }, "under Needs you")
        #expect(muse.titles == ["Bins go out tonight"], "not repeated below")
        // Dismissed under Needs you: it leaves both, and counts as cleared.
        muse.model.dismiss(q)
        let c = muse.model.conversation(of: "muse")
        #expect(c.entries.map(\.title) == ["Bins go out tonight"] && c.clearedCount == 1)
    }

    @Test func aCorrectionFoldsIntoTheUpdateItCorrects() throws {
        let muse = try Muse(posts: [
            post("evt-9", "Dinner at Nonna's booked for Friday", body: "Table for four at 19:30.", minutes: 0),
            post("fix-1", "Correction", body: "Please ignore the Nonna's dinner booking for Friday, it was sent by mistake.", minutes: 20),
            post("other", "Library books due Monday", minutes: 30),
        ])
        let entries = muse.model.conversation(of: "muse").entries
        #expect(entries.map(\.title) == ["Dinner at Nonna's booked for Friday", "Library books due Monday"])
        let booked = try #require(entries.first)
        #expect(booked.corrections.map(\.id) == ["post:muse:fix-1"] && booked.corrections.first?.correction == true)
        // A correction naming nothing still shows, small and quiet.
        let lone = try Muse(posts: [post("fix-2", "Correction", body: "Ignore my last note, it was sent by mistake.", minutes: 0)])
        let only = try #require(lone.model.conversation(of: "muse").entries.first)
        #expect(only.correction && only.quiet)
    }

    // MARK: Clear, Undo, Show cleared

    @Test func clearHidesAtOnceUndoBringsItBackAndItStaysClearedAfterAReload() throws {
        // Real posts through the intake and the store, as Muse's mail makes them.
        let muse = try Muse(personalStore: true)
        func mail(_ id: Int64, _ json: String) -> AgentMail {
            AgentMail(id: id, messageID: "<muse\(id)@mail.example>", subject: "[Counterphase] Update", sender: museAddress, text: json, headers: pass)
        }
        _ = muse.h.engine.receive(mail: [mail(1, #"{"event_id":"hello-1","status":"done","summary":"Set up and ready."}"#)])
        _ = muse.h.engine.allow("muse")
        _ = muse.h.engine.receive(mail: [mail(2, #"{"event_id":"ev-2","status":"done","title":"Porto hotel booked","summary":"River view, two nights."}"#)])
        let personal = try #require(muse.model.personal)
        personal.reload()
        #expect(muse.titles.contains("Porto hotel booked"))
        let entry = try #require(muse.model.conversation(of: "muse").entries.first { $0.title == "Porto hotel booked" })

        muse.model.clear(entry)
        #expect(!muse.titles.contains("Porto hotel booked"), "gone at once, not greyed")
        #expect(muse.model.conversation(of: "muse").clearedCount == 1)
        #expect(muse.model.page.undo?.kind == .post && muse.model.page.undo?.text == "Cleared from Muse's page.")
        #expect(muse.model.handle(.char("z")), "Z undoes")
        #expect(muse.titles.contains("Porto hotel booked"), "Undo brings it back as it was")

        muse.model.clear(entry)
        // A fresh model on the same store (a refresh, a relaunch): still cleared.
        let again = PersonalAgentsModel(engine: PersonalAgentsEngine(store: muse.h.store, key: { _ in nil }), now: { at(60) })
        again.reload()
        muse.model.personal = again
        #expect(!muse.titles.contains("Porto hotel booked"))
        #expect(again.oneOffs(of: "muse").allSatisfy { $0.postID != "ev-2" } && again.pagePosts(of: "muse").allSatisfy { $0.postID != "ev-2" },
                "the Brief and the page agree")

        // Show cleared (1) brings it back greyed; Hide cleared hides it again.
        muse.model.toggleCleared("muse")
        let shown = muse.model.conversation(of: "muse")
        #expect(shown.showsCleared && shown.entries.first { $0.title == "Porto hotel booked" }?.cleared == true)
        muse.model.toggleCleared("muse")
        #expect(!muse.titles.contains("Porto hotel booked"))
    }

    @Test func theKeyboardMovesThroughLinesClearsWithEAndRepliesWithR() throws {
        // Finished results as rows (a question once answered is the same kind of line).
        func done(_ id: String, _ line: String, _ minutes: Double) -> AgentStatus {
            var s = ask(id, line, minutes: minutes)
            s.state = .done
            return s
        }
        let muse = try Muse(rows: [done("a", "First", 0), done("b", "Second", 10), done("c", "Third", 20)])
        let m = muse.model
        #expect(m.handle(.enter), "Return puts the keyboard on the newest line")
        #expect(m.page.cursor == "status:drop:muse:post-c")
        #expect(m.handle(.up) && m.page.cursor == "status:drop:muse:post-b")
        #expect(m.handle(.char("e")))
        #expect(muse.titles == ["First", "Third"] && m.page.cursor == "status:drop:muse:post-c", "the next line takes its place")
        #expect(m.page.undo != nil, "with Undo")
        let focus = m.page.barFocus
        #expect(m.handle(.char("r")))
        #expect(m.page.replyingTo["muse"] == "status:drop:muse:post-c" && m.page.barFocus == focus + 1, "R answers that line in the composer")
        #expect(m.handle(.escape) && m.page.cursor == nil, "Esc gives ↑/↓ back to the agents list")
    }

    @Test func briefDismissOfAPostHidesWithUndoOnTheBrief() throws {
        let muse = try Muse(personalStore: true)
        func mail(_ id: Int64, _ json: String) -> AgentMail {
            AgentMail(id: id, messageID: "<b\(id)@mail.example>", subject: "[Counterphase] Update", sender: museAddress, text: json, headers: pass)
        }
        _ = muse.h.engine.receive(mail: [mail(1, #"{"event_id":"hello-1","status":"done","summary":"Ready."}"#)])
        _ = muse.h.engine.allow("muse")
        _ = muse.h.engine.receive(mail: [mail(2, #"{"event_id":"ev-3","status":"done","title":"Tickets bought","summary":"Two for Saturday."}"#)])
        let personal = try #require(muse.model.personal)
        personal.reload()
        var said: String?
        personal.onDismiss = { said = $0 }
        let p = try #require(personal.snapshot.posts.first { $0.postID == "ev-3" })
        let entry = PersonalAdmission.entry(p, post: p.post!, item: nil, agentName: "Muse", stored: nil, mail: [:])
        personal.dismiss(entry)
        #expect(said == "Muse", "the Brief shows Z to undo")
        #expect(personal.oneOffs(of: "muse").allSatisfy { $0.postID != "ev-3" })
        #expect(personal.undoDismiss())
        #expect(personal.oneOffs(of: "muse").contains { $0.postID == "ev-3" })
        personal.dismiss(entry)
        let fresh = PersonalAgentsModel(engine: PersonalAgentsEngine(store: muse.h.store, key: { _ in nil }), now: { at(60) })
        fresh.reload()
        #expect(fresh.oneOffs(of: "muse").allSatisfy { $0.postID != "ev-3" }, "kept after a relaunch")
    }

    // MARK: Retry, receipts

    @Test func aFailedMessageRetriesFromItsBubble() async throws {
        var failed = send("f1", "Is the gate code still 2468?", minutes: 0, state: .failed)
        failed.problem = "the server refused it"
        let muse = try Muse(sends: [failed])
        let bubble = try #require(muse.model.conversation(of: "muse").entries.first)
        guard case .mine(let s) = bubble.kind else { Issue.record("the owner's bubble"); return }
        #expect(muse.model.receipt(s).line(now: at(60)) == "Not sent: the server refused it")
        // The bubble's Retry.
        _ = muse.model.email?.retry(s.id)
        await settle(muse.outbox)
        #expect(muse.mail.calls.count == 1 && muse.mail.calls.first?.request.plain == "Is the gate code still 2468?")
        let after = muse.model.conversation(of: "muse").entries.filter(\.isMine)
        #expect(after.count == 1, "one bubble for the message, not two")
        guard case .mine(let again)? = after.first?.kind else { return }
        #expect(again.state == .sent && muse.model.receipt(again).step == .sent)
    }

    /// The owner's message as sync stores its copy in Muse's mailbox (the owner's Gmail).
    private func deliver(_ s: AgentEmailSend, to store: CounterphaseStore, seen: Bool, uid: Int64 = 41) throws {
        let header = MessageHeader(mid: s.mid, account: "gmail", ts: Int(at(1).timeIntervalSince1970), fromAddr: "alex@example.test",
                                   toAddrs: museAddress, subject: "[Counterphase] " + s.title)
        try store.record([FetchedMessage(header: header, location: LocationKey(account: "gmail", folder: "[Gmail]/All Mail", uidvalidity: 7, uid: uid),
                                         role: .all, flags: seen ? ["\\Seen"] : [], labels: ["\\Inbox"])],
                         now: Int(at(2).timeIntervalSince1970))
    }

    @Test func deliveredAndReadComeFromTheConnectedMailboxAndASeenCounterphaseSetDoesNotCount() async throws {
        let s = send("r1", "Dinner on Friday?", minutes: 0)
        let muse = try Muse(sends: [s])
        try deliver(s, to: muse.h.store, seen: false)
        await muse.outbox.readAnswers()
        var r = muse.model.receipt(try #require(muse.outbox.sends.first))
        #expect(r.mailboxConnected && r.step == .delivered && r.delivered == at(2))
        #expect(r.line(now: at(60)).hasPrefix("Delivered"))
        // Muse reads it: \Seen, not set by Counterphase.
        try deliver(s, to: muse.h.store, seen: true)
        await muse.outbox.readAnswers()
        r = muse.model.receipt(try #require(muse.outbox.sends.first))
        #expect(r.step == .read && r.line(now: at(60)).hasPrefix("Read by Muse"))
        #expect(r.trail(now: at(60)).contains("Delivered to Muse's mailbox"), "the whole trail on hover")
        // Persisted with the trail (a relaunch keeps it).
        let reloaded = AgentEmailOutbox(store: muse.h.store, now: { at(60) })
        #expect(reloaded.sends.first?.read != nil && reloaded.sends.first?.delivered != nil)
    }

    @Test func aSeenThatCounterphaseSetIsNotReadByTheAgent() async throws {
        let s = send("r2", "Can you water the plants?", minutes: 0)
        let muse = try Muse(sends: [s])
        try deliver(s, to: muse.h.store, seen: true, uid: 52)
        try muse.h.store.appendWriteLog(WriteLogEntry(ts: Int(at(3).timeIntervalSince1970), account: "gmail", folder: "[Gmail]/All Mail",
                                                     uid: 52, action: "+Seen", result: "ok"))
        await muse.outbox.readAnswers()
        let r = muse.model.receipt(try #require(muse.outbox.sends.first))
        #expect(r.step == .delivered && r.read == nil, "Counterphase's own \\Seen is not Muse reading it")
    }

    @Test func withoutAConnectedMailboxDeliveryIsNeverClaimed() throws {
        var s = send("r3", "Hello", minutes: 0)
        s.to = "someone@agents.example"
        let muse = try Muse(sends: [s])
        let r = muse.model.receipt(s)
        #expect(!r.mailboxConnected && r.step == .sent && r.line(now: at(60)).hasPrefix("Sent"))
        #expect(r.trail(now: at(60)).contains("can't be seen"))
    }

    @Test func aReceivedNoteIsAReceiptOnTheMessageNotALine() async throws {
        let s = send("p1", "Find me a dentist for next week", minutes: 0)
        let muse = try Muse(sends: [s], personalStore: true)
        func mail(_ id: Int64, _ json: String, replyTo: String? = nil) -> AgentMail {
            var m = AgentMail(id: id, messageID: "<rcv\(id)@mail.example>", subject: "[Counterphase] Re: Find me a dentist", sender: museAddress,
                              text: json, headers: pass + (replyTo.map { "\r\nIn-Reply-To: <\($0)>" } ?? ""))
            m.answersOwner = replyTo != nil
            m.answers = m.ownerMessage(in: [s.mid])
            return m
        }
        _ = muse.h.engine.receive(mail: [mail(1, #"{"event_id":"hello-1","status":"done","summary":"Ready."}"#)])
        _ = muse.h.engine.allow("muse")
        let got = muse.h.engine.receive(mail: [mail(2, #"{"event_id":"rc-1","status":"received","summary":"Got it, working on it."}"#, replyTo: s.mid)])
        #expect(got.pickups == [s.mid] && got.accepted == 0 && got.filed == [2], "filed, never an item")
        muse.model.push?.reloadStored()
        muse.model.personal?.reload()
        #expect(!muse.titles.contains { $0.contains("Got it") })
        var r = muse.model.receipt(s)
        #expect(r.step == .pickedUp && r.line(now: at(60)).hasPrefix("Muse picked it up"))
        // The answer then comes in the same thread: under the message, and the receipt says answered.
        _ = muse.h.engine.receive(mail: [mail(3, #"{"event_id":"ans-1","status":"done","title":"Dentist booked","summary":"Tuesday 10:00 with Dr Lee."}"#, replyTo: s.mid)])
        muse.model.push?.reloadStored()
        muse.model.personal?.reload()
        r = muse.model.receipt(s)
        #expect(r.step == .answered)
        let titles = muse.titles
        let i = try #require(titles.firstIndex(of: "Find me a dentist for next week"))
        #expect(titles.indices.contains(i + 1) && titles[i + 1] == "Dentist booked")
        // A received note outside the owner's thread is dropped, never shown.
        let stray = muse.h.engine.receive(mail: [mail(4, #"{"event_id":"rc-2","status":"received","summary":"Got it."}"#)])
        #expect(stray.pickups.isEmpty && stray.accepted == 0)
    }

    @Test func aReceivedNoteDoesNotCountAsTheAnswer() async throws {
        let s = send("p2", "Remind me what's on Sunday", minutes: 0)
        let muse = try Muse(sends: [s])
        let note = MessageHeader(mid: "note-1@mail.example", account: "icloud", ts: Int(at(5).timeIntervalSince1970), fromAddr: museAddress,
                                 subject: "[Counterphase] Re: Remind me", inReplyTo: "<\(s.mid)>")
        try muse.h.store.record([FetchedMessage(header: note, location: LocationKey(account: "icloud", folder: "INBOX", uidvalidity: 1, uid: 9),
                                                role: .inbox, flags: [])], now: Int(at(5).timeIntervalSince1970))
        muse.outbox.receiptMails = { ["note-1@mail.example"] }
        await muse.outbox.readAnswers()
        #expect(muse.outbox.answered(s) == nil, "\"Got it\" is not the answer")
        muse.outbox.receiptMails = { [] }
        await muse.outbox.readAnswers()
        #expect(muse.outbox.answered(s) != nil)
    }

    // MARK: The set-up text

    @Test func theSetUpAsksForAReceivedNoteAndStillFitsTheRunsAPI() {
        #expect(AgentMailSetup.revision == 6, "paired agents get the new text once")
        for text in [AgentMailSetup.senderRequest(name: "Muse", address: "alex@example.test"),
                     AgentMailSetup.request(name: "Hermes", address: "alex@example.test", hermes: true)] {
            #expect(text.contains("received"))
        }
        let full = AgentMailSetup.request(name: "Hermes", address: "alex+counterphase@example.test", hermes: true, from: "hermes@agents.example",
                                          correspondence: (agentID: "hermes", plusAddress: "alex+hermes@example.test"))
        #expect(full.count <= 4_000, "\(full.count)")
        #expect(AgentMailTransport.lenientEvent(Data(#"{"status":"received","summary":"Got it"}"#.utf8))?.status == .received)
    }

    // MARK: Answer linking, no raw JSON, failed-send Clear

    @Test func anAnswerWithoutAThreadAnswersLinkStillLinksUnderItsMessageIsNotQuietAndDropsRedundantReceipt() async throws {
        // Reproduces Marc's build 1106 screenshot: the post was held as quiet and its thread record had no `answers` link,
        // while the store's message table has In-Reply-To naming the owner's send.
        let s1 = send("ny-ask", "What's the time in New York?", minutes: 0)
        let nyPost = post("ny-post", "Time in New York", body: "It's 3:05pm in New York (EST).", minutes: 5)
        let muse = try Muse(sends: [s1], posts: [nyPost],
                            threads: ["muse:ny-post": AgentEmailThread(messageID: "ny-reply@mail.example", subject: "Re: [Counterphase] Time in New York", answers: nil)],
                            held: ["ny-post"])
        let replyHeader = MessageHeader(mid: "<ny-reply@mail.example>", account: "icloud", ts: Int(at(5).timeIntervalSince1970),
                                        fromAddr: museAddress, toAddrs: "alex@example.test", subject: "Re: [Counterphase] Time in New York",
                                        inReplyTo: "<\(s1.mid)>")
        try muse.h.store.record([FetchedMessage(header: replyHeader, location: LocationKey(account: "icloud", folder: "INBOX", uidvalidity: 1, uid: 70),
                                                role: .inbox, flags: [])], now: Int(at(5).timeIntervalSince1970))
        await muse.outbox.readAnswers()

        let entries = muse.model.conversation(of: "muse").entries
        #expect(entries.map(\.title) == ["What's the time in New York?", "Time in New York"])
        let mine = try #require(entries.first)
        let answer = try #require(entries.last)
        #expect(answer.parent == "send:ny-ask" && answer.reply && !answer.quiet, "never collapsed to a bodyless quiet line")
        #expect(answer.text == "It's 3:05pm in New York (EST).")
        #expect(mine.hasVisibleAnswer, "answer bubble is shown directly below")
        let receipt = muse.model.receipt(s1)
        #expect(receipt.step == .answered)
        #expect(receipt.visibleLine(now: at(60), answerShown: mine.hasVisibleAnswer) == nil, "drops redundant 'Muse answered' receipt")
    }

    @Test func uningestedReplyEmailsRenderParsedTextNeverRawJSON() async throws {
        // Store holds Muse's reply with raw JSON in the snippet/body (never ingested into personal posts):
        // it still appears directly under the owner's bubble, parsed cleanly, with no raw JSON or [Counterphase] prefix.
        let s1 = send("ask-1", "What's the time in New York?", minutes: 0)
        let muse = try Muse(sends: [s1])
        let rawJSON = #"{"status":"done","summary":"It's 3:05pm in New York (EST)."}"#
        let replyHeader = MessageHeader(mid: "<raw-1@mail.example>", account: "icloud", ts: Int(at(3).timeIntervalSince1970),
                                        fromAddr: museAddress, toAddrs: "alex@example.test", subject: "Re: [Counterphase] Time in New York",
                                        inReplyTo: "<\(s1.mid)>", snippet: rawJSON)
        try muse.h.store.record([FetchedMessage(header: replyHeader, location: LocationKey(account: "icloud", folder: "INBOX", uidvalidity: 1, uid: 71),
                                                role: .inbox, flags: [])], now: Int(at(3).timeIntervalSince1970))
        await muse.outbox.readAnswers()

        let entries = muse.model.conversation(of: "muse").entries
        #expect(entries.count == 2)
        let answer = try #require(entries.last)
        #expect(answer.parent == "send:ask-1" && !answer.quiet)
        #expect(answer.title == "Time in New York", "strips Re: and [Counterphase]")
        #expect(answer.text == "It's 3:05pm in New York (EST).")
        #expect(!(answer.text ?? "").contains("{\"status\""), "never raw JSON")
        // Also verify raw JSON stored inside a post body is cleaned before rendering.
        #expect(AgentConversationEntry.cleanText(rawJSON) == "It's 3:05pm in New York (EST).")
    }

    @Test func failedSendHasPlainReasonClearsWithUndoAndDropsWhenSuperseded() throws {
        var failed = send("old-fail", "Can you check the train?", minutes: 0, state: .failed)
        failed.problem = "Sending is not available here."
        let muse = try Muse(sends: [failed])
        let entry = try #require(muse.model.conversation(of: "muse").entries.first)
        #expect(entry.clearable, "failed sends can be cleared")
        #expect(muse.model.receipt(failed).line(now: at(60)) == "Not sent: Sending isn't set up for this account")

        // Clear removes it at once with Undo; Z restores it.
        muse.model.clear(entry)
        #expect(muse.model.conversation(of: "muse").entries.isEmpty)
        #expect(muse.model.page.undo?.kind == .failedSend)
        #expect(muse.model.handle(.char("z")))
        #expect(muse.model.conversation(of: "muse").entries.count == 1)

        // When a later send with the same title succeeded, the stale failed send is dropped automatically.
        let laterSent = send("later-ok", "Can you check the train?", minutes: 10, state: .sent)
        try muse.h.store.setSetting(AgentEmailOutbox.key, json: [laterSent, failed])
        let reloaded = AgentEmailOutbox(store: muse.h.store, now: { at(60) })
        #expect(reloaded.sends.map(\.id) == ["later-ok"], "earlier failed send dropped once a later send succeeded")
    }

    // MARK: Runs API agents (Hermes) unified chat view

    private func hermesModel(exchanges: [AgentExchange], now: Date = t0) -> AgentsModel {
        var utc = Calendar(identifier: .gregorian)
        utc.timeZone = TimeZone(secondsFromGMT: 0)!
        let m = AgentsModel(now: { now }, calendar: utc)
        m.page.connections = [
            AgentConnection(key: "hermes", name: "Hermes", known: .hermes,
                            dispatch: [DispatchConnection(id: "hermes", name: "Hermes",
                                                          baseURL: URL(string: "https://hermes.example.test")!, created: now)]),
            AgentConnection(key: KnownAgent.codex.key, name: "Codex", known: .codex),
            AgentConnection(key: KnownAgent.claudeCode.key, name: "Claude Code", known: .claudeCode),
        ]
        m.page.fixtureExchanges = exchanges
        m.selectAgent("hermes")
        return m
    }

    @Test func runsAPIAgentBuildsSingleColumnChatWithRequestAnswerRunningAndFailedStates() throws {
        let m = hermesModel(exchanges: [
            AgentExchange(id: "ex-1", agent: "hermes", agentName: "Hermes", asked: at(-90),
                          prompt: "What matters in the allotment email?",
                          item: ExchangeItem(key: "<allotment@example.test>", kind: "Email", title: "Allotment renewal"),
                          state: .answered, answered: at(-88),
                          reply: "Renewal is due by 14 December. Pay at the site office or online.",
                          line: "Two dates to act on"),
            AgentExchange(id: "ex-fail", agent: "hermes", agentName: "Hermes", asked: at(-30),
                          prompt: "Book the dentist for Thursday",
                          state: .problem("Could not reach Hermes yet.")),
            AgentExchange(id: "ex-run", agent: "hermes", agentName: "Hermes", asked: at(-2),
                          prompt: "Find a free evening next week for book club",
                          state: .waiting),
        ])

        #expect(m.isConversation("hermes"), "Runs API agent uses the unified conversation view")
        #expect(!m.isConversation(KnownAgent.codex.key) && !m.isConversation(KnownAgent.claudeCode.key),
                "session agents stay on their own session page")

        let convo = m.conversation(of: "hermes")
        #expect(convo.entries.map(\.id) == ["ask:ex-1", "answer:ex-1", "ask:ex-fail", "ask:ex-run"])

        // Request bubble + answer bubble directly underneath.
        let req1 = convo.entries[0]
        let ans1 = convo.entries[1]
        #expect(req1.isMine && req1.root && req1.title == "What matters in the allotment email?" && req1.hasVisibleAnswer)
        #expect(!ans1.isMine && ans1.reply && !ans1.root && ans1.parent == "ask:ex-1")
        #expect(ans1.title == "Two dates to act on")
        #expect(ans1.text == "Renewal is due by 14 December. Pay at the site office or online.")

        // Failed request: right-side bubble, clearable with Undo.
        let failed = convo.entries[2]
        #expect(failed.isMine && failed.clearable && failed.isBulkClearable)
        m.clear(failed)
        #expect(!m.conversation(of: "hermes").entries.contains { $0.id == "ask:ex-fail" })
        #expect(m.handle(.char("z")), "Z restores the cleared failed request")
        #expect(m.conversation(of: "hermes").entries.contains { $0.id == "ask:ex-fail" })

        // Running request: right-side bubble, not clearable while in flight.
        let running = convo.entries[3]
        #expect(running.isMine && !running.clearable && !running.isBulkClearable)

        // Copy and Reply (follow-up) on an answer bubble.
        var copied = ""
        m.copyText = { copied = $0 }
        m.copyEntry(ans1)
        #expect(copied == "Renewal is due by 14 December. Pay at the site office or online.")
        let focusBefore = m.page.barFocus
        m.replyTo(ans1, of: "hermes")
        #expect(m.page.barFocus == focusBefore + 1)
        #expect(m.page.barFollowUp?.agent == "hermes")

        // Static render of Hermes's unified conversation view succeeds in light and dark mode.
        for scheme in [ColorScheme.light, .dark] {
            let view = AgentsTab(model: m).counterphaseTheme().environment(\.colorScheme, scheme).environment(\.apStaticRendering, true)
                .frame(width: 1_100, height: 1_200)
            let renderer = ImageRenderer(content: view)
            renderer.scale = 1
            #expect(renderer.cgImage != nil)
        }
    }

    // MARK: Bulk tidy-up (Clear older than today, older than 7 days, Clear all) + Undo

    @Test func bulkTidyUpForHermesClearsByCutoffAndUndoRestoresEverything() throws {
        // t0 = 7 Dec 2026 18:00 UTC.
        let tenDaysAgo = t0.addingTimeInterval(-10 * 86_400)
        let twoDaysAgo = t0.addingTimeInterval(-2 * 86_400)
        let earlierToday = t0.addingTimeInterval(-3_600)

        let m = hermesModel(exchanges: [
            AgentExchange(id: "old-10d", agent: "hermes", agentName: "Hermes", asked: tenDaysAgo,
                          prompt: "Summarise November receipts", state: .answered,
                          answered: tenDaysAgo.addingTimeInterval(60), reply: "12 receipts filed.", line: "November receipts"),
            AgentExchange(id: "mid-2d", agent: "hermes", agentName: "Hermes", asked: twoDaysAgo,
                          prompt: "Check train times to Bristol", state: .answered,
                          answered: twoDaysAgo.addingTimeInterval(60), reply: "09:15 and 09:45 direct.", line: "Trains to Bristol"),
            AgentExchange(id: "today-1", agent: "hermes", agentName: "Hermes", asked: earlierToday,
                          prompt: "Draft a note to the plumber", state: .answered,
                          answered: earlierToday.addingTimeInterval(60), reply: "Draft ready.", line: "Plumber note"),
            AgentExchange(id: "running-now", agent: "hermes", agentName: "Hermes", asked: t0.addingTimeInterval(-60),
                          prompt: "Compare energy tariffs", state: .waiting),
        ])
        // Mark only today-1 as viewed; old-10d and mid-2d are unviewed so we verify Undo restores unread dots too.
        m.page.fixtureViewed = ["today-1"]

        let counts = m.tidyCounts(of: "hermes")
        #expect(counts.olderThan7Days == 2, "old-10d ask + answer")
        #expect(counts.olderThanToday == 4, "old-10d + mid-2d")
        #expect(counts.all == 6, "all 3 finished exchanges, excluding the in-flight waiting request")
        #expect(counts.cleared == 0)

        // 1. Clear older than 7 days + Undo.
        m.clearOlderThan7Days(of: "hermes")
        #expect(m.page.undo?.kind == .bulkClear)
        #expect(m.conversation(of: "hermes").entries.map(\.id) == ["ask:mid-2d", "answer:mid-2d", "ask:today-1", "answer:today-1", "ask:running-now"])
        #expect(m.conversation(of: "hermes").clearedCount == 2)
        #expect(!m.isUnviewed(requestID: "old-10d"), "clearing marks unviewed answers seen")
        m.undoLast()
        #expect(m.conversation(of: "hermes").entries.count == 7)
        #expect(m.conversation(of: "hermes").clearedCount == 0)
        #expect(m.isUnviewed(requestID: "old-10d"), "Undo restores unviewed status cleanly")

        // 2. Clear older than today + Undo.
        m.clearOlderThanToday(of: "hermes")
        #expect(m.conversation(of: "hermes").entries.map(\.id) == ["ask:today-1", "answer:today-1", "ask:running-now"])
        #expect(m.conversation(of: "hermes").clearedCount == 4)
        #expect(m.tidyCounts(of: "hermes").olderThanToday == 0)
        #expect(m.handle(.char("z")), "Z undoes bulk clear")
        #expect(m.conversation(of: "hermes").entries.count == 7 && m.conversation(of: "hermes").clearedCount == 0)

        // 3. Clear all (keeps in-flight waiting request) + Show cleared + Undo.
        m.clearAll(of: "hermes")
        #expect(m.conversation(of: "hermes").entries.map(\.id) == ["ask:running-now"])
        #expect(m.conversation(of: "hermes").clearedCount == 6)
        #expect(m.tidyCounts(of: "hermes").all == 0)
        m.toggleCleared("hermes")
        let shown = m.conversation(of: "hermes")
        #expect(shown.showsCleared && shown.entries.count == 7 && shown.entries.filter(\.cleared).count == 6)
        m.toggleCleared("hermes")
        m.undoLast()
        #expect(m.conversation(of: "hermes").entries.count == 7 && m.conversation(of: "hermes").clearedCount == 0)
    }

    @Test func bulkTidyUpForMuseClearsPostsAndSendsLocallyWithUndo() throws {
        let oldSend = send("s-old", "Check passport expiry", minutes: -10 * 1_440)
        let yestSend = send("s-yest", "Order coffee beans", minutes: -1_500)
        let todaySend = send("s-today", "What's on tonight?", minutes: -10)
        let oldPost = post("p-old", "Passport expires in 2029", minutes: -10 * 1_440 + 5)
        let yestPost = post("p-yest", "Coffee beans ordered", minutes: -1_495)
        let todayPost = post("p-today", "Dinner at 19:30", minutes: -5)
        let muse = try Muse(sends: [todaySend, yestSend, oldSend], posts: [todayPost, yestPost, oldPost], threads: [
            "muse:p-old": AgentEmailThread(messageID: "old@mail.example", subject: "Re", answers: oldSend.mid),
            "muse:p-yest": AgentEmailThread(messageID: "yest@mail.example", subject: "Re", answers: yestSend.mid),
            "muse:p-today": AgentEmailThread(messageID: "today@mail.example", subject: "Re", answers: todaySend.mid),
        ])

        let counts = muse.model.tidyCounts(of: "muse")
        #expect(counts.olderThan7Days == 2)
        #expect(counts.olderThanToday == 4)
        #expect(counts.all == 6)

        muse.model.clearOlderThanToday(of: "muse")
        #expect(muse.titles == ["What's on tonight?", "Dinner at 19:30"])
        #expect(muse.model.conversation(of: "muse").clearedCount == 4)

        muse.model.undoLast()
        #expect(muse.model.conversation(of: "muse").entries.count == 6)
        #expect(muse.model.conversation(of: "muse").clearedCount == 0)

        muse.model.clearAll(of: "muse")
        #expect(muse.model.conversation(of: "muse").entries.isEmpty)
        #expect(muse.model.conversation(of: "muse").clearedCount == 6)
        muse.model.undoLast()
        #expect(muse.model.conversation(of: "muse").entries.count == 6)
    }

    // MARK: Snapshots

    fileprivate static func realistic() throws -> Muse {
        let q = ask("evt-20", "Which train for Saturday: 08:10 or 09:40?", minutes: 55)
        let s1 = send("c1", "What's the time in New York?", minutes: -1_440)
        var s2 = send("c2", "Can you find a plumber for Thursday morning?", minutes: 5)
        s2.delivered = at(6)
        s2.read = at(12)
        var failed = send("c4", "And cancel the window cleaner", minutes: 42, state: .failed)
        failed.problem = "the server refused it"
        let long = String(repeating: "The first one can come at 8:00 and quoted £95 for the call-out, parts extra. ", count: 6)
        let posts = [
            post("m1", "Three things for today", body: "Bins tonight, a parcel at noon, and the dentist at 16:00.", minutes: -1_500),
            post("ny", "It's 13:05 in New York", minutes: -1_400),
            post("hb", "Inbox checked, nothing new", minutes: -1_300),
            post("pl", "Two plumbers free on Thursday", body: long, minutes: 30),
            post("bk", "Booked the 19:30 table at Nonna's", minutes: 20),
            post("fx", "Correction", body: "Please ignore the Nonna's table booking, it was sent by mistake.", minutes: 25),
            post("old", "Weekly summary", minutes: -1_350, dismissed: true),
        ]
        let muse = try Muse(sends: [failed, s2, s1], posts: posts, threads: [
            "muse:ny": AgentEmailThread(messageID: "ny@mail.example", subject: "Re", answers: s1.mid),
            "muse:pl": AgentEmailThread(messageID: "pl@mail.example", subject: "Re", answers: s2.mid),
        ], pickups: [s2.mid: at(14)], rows: [q], held: ["hb"])
        return muse
    }

    @Test(arguments: [ColorScheme.light, .dark])
    func musePage(_ scheme: ColorScheme) throws {
        let muse = try Self.realistic()
        let c = muse.model.conversation(of: "muse")
        #expect(c.clearedCount == 1)
        #expect(c.entries.first { $0.title == "Booked the 19:30 table at Nonna's" }?.corrections.count == 1)
        for (name, size) in [("muse", CGSize(width: 1_135, height: 1_400)), ("muse-narrow", CGSize(width: 640, height: 1_500))] {
            let content = AgentsTab(model: muse.model).counterphaseTheme().environment(\.colorScheme, scheme).environment(\.apStaticRendering, true)
                .frame(width: size.width, height: size.height)
            let renderer = ImageRenderer(content: content)
            renderer.scale = 2
            let image = try #require(renderer.cgImage, "render \(name)")
            #expect(image.width == Int(size.width * 2))
            guard let root = ProcessInfo.processInfo.environment["COUNTERPHASE_SNAPSHOTS"] else { continue }
            let dir = URL(fileURLWithPath: root).appendingPathComponent("agent-conversation")
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
            try data.write(to: dir.appendingPathComponent("\(name)-\(scheme == .dark ? "dark" : "light").png"))
        }
    }
}
