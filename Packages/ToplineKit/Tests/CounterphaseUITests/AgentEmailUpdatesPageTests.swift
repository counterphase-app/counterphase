// An email agent's updates on the Agents page (Marc's screenshot, 7 December 2026): Muse's update and question were
// filed and shown on the Brief, but its list row was blank and its page read "Last post 1 h · Nothing posted yet" once
// they were dismissed there. The row takes its line from the newest update or question, open or not, and shows Needs
// you while a question waits; the page shows the posts (dismissed ones marked) and the question with an email quick
// reply. Synthetic names and addresses only.

import Testing
import Foundation
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseUI

/// 7 December 2026, 14:05 UTC.
private let now = Date(timeIntervalSince1970: 1_796_652_300)
private let museAddress = "muse@agents.example"

@MainActor @Suite struct AgentEmailUpdatesPageTests {
    /// Muse paired by email; its set-up reply (a result post) at 11:52, then a question at 12:32 that came by email.
    static func model(dismissed: Bool) throws -> (AgentsModel, AgentStatus) {
        let h = try PushHarness()
        try h.engine.pairEmail(agent: "muse", name: "Muse", address: "alex@example.test", account: "icloud", via: .copied, trust: .sender,
                               senders: [museAddress])
        let m = AgentsModel(now: { now })
        m.push = PushAgentsModel(engine: h.engine)
        m.email = agentOutbox(FakeAgentMail())
        let pairing = try #require(m.push?.email.pairings["muse"])
        m.page.connections = AgentConnections.rows(roster: AgentRoster(), dispatch: [], personal: [], sources: AgentSourceSettings(),
                                                   mail: [pairing], installed: { _ in false })

        let postTime = now.addingTimeInterval(-2 * 3600 - 13 * 60)
        let post = AgentPost(agent: "muse", id: "setup-ok", kind: .result, title: "Set-up confirmed", ts: "2026-12-07T11:52:00Z",
                             body: "Updates will come by email from now on.")
        var snap = PersonalSnapshot()
        snap.agents = [PersonalAgent(id: "muse", name: "Muse", created: now.addingTimeInterval(-86_400))]
        snap.posts = [StoredAgentPost(agent: "muse", postID: "setup-ok", digest: "d1", status: .accepted, ts: postTime,
                                      imported: now.addingTimeInterval(-3600), file: "push:setup-ok", dismissed: dismissed, post: post)]
        let personal = PersonalAgentsModel(now: { now })
        personal.show(snap)
        m.personal = personal

        // As PushInboxEngine.upsertNeed files a needs_input post from an email update.
        var row = PushedStatus(id: "drop:muse:post-evt-7", source: .drop, thread: "post-evt-7", agent: "Muse", project: "",
                               line: "Which hotel?", state: .needsYou, detail: "Needs your input", ts: now.addingTimeInterval(-93 * 60),
                               link: nil, request: "evt-7", hooked: false, owner: "muse", question: "Which hotel for Porto, the river or the old town?")
        row.askText = "Which hotel for Porto, the river or the old town?"
        let s = row.status
        m.setPushed([s])
        if dismissed { m.setDismissed(s.dismissKey, s.ts.timeIntervalSince1970) }
        return (m, s)
    }

    @Test func anOpenEmailQuestionShowsOnTheRowAndThePageWithAnEmailReply() throws {
        let (m, s) = try Self.model(dismissed: false)
        let row = try #require(m.agentRows.first { $0.key == "muse" })
        #expect(row.state == .needsYou, "Needs you, with the dot")
        #expect(row.line == "Which hotel for Porto, the river or the old town?", "the newer question, not the older post's line")
        #expect(row.latest == s.ts)
        // The page: the question under Needs you, answered by email (no answer file, no Open only).
        #expect(m.visible.contains { $0.id == s.id })
        guard case .email(let r, _)? = m.quickReplyRoute(s) else { Issue.record("an email agent's question is answered by email"); return }
        #expect(r.address == museAddress)
        // Its update is listed, and "Last post" names it.
        let personal = try #require(m.personal)
        #expect(personal.pagePosts(of: "muse").map(\.postID) == ["setup-ok"])
        #expect(personal.lastPost(of: "muse")?.postID == "setup-ok")
        #expect(m.earlierAsks(of: "muse").isEmpty, "an open question sits under Needs you, not Asked earlier")
    }

    @Test func afterDismissingOnTheBriefThePageStillShowsWhatTheAgentSent() throws {
        let (m, s) = try Self.model(dismissed: true)
        #expect(!m.visible.contains { $0.id == s.id }, "off Needs you and the Brief")
        let row = try #require(m.agentRows.first { $0.key == "muse" })
        #expect(row.state == .ready, "dismissed: no longer Needs you")
        #expect(row.line == "Which hotel for Porto, the river or the old town?", "the row is never blank")
        #expect(row.latest == s.ts)
        // The question is still answerable by email (Show cleared, then Reply).
        #expect(m.earlierAsks(of: "muse").map(\.id) == [s.id])
        guard case .email? = m.quickReplyRoute(s) else { Issue.record("still answerable by email"); return }
        let personal = try #require(m.personal)
        #expect(personal.oneOffs(of: "muse").isEmpty, "the Brief leaves it out")
        // Dismiss removes (Marc, 7 December 2026: "Clicking Dismiss does nothing"): off the page too; the conversation
        // lists it only under Show cleared.
        #expect(personal.pagePosts(of: "muse").isEmpty, "gone from the page, not greyed")
        #expect(m.conversation(of: "muse").clearedCount == 2, "the post and the question, behind Show cleared")
        #expect(personal.lastPost(of: "muse")?.postID == "setup-ok", "the row and Last post still name what Muse sent last")
    }

    @Test func aPostedQuestionWithOptionsFromAnEmailAgentIsAnsweredByEmailWithItsOptionsAsPills() throws {
        let (m, _) = try Self.model(dismissed: false)
        // As postedQuestions(of:) builds a personal agent's question with options.
        var s = AgentStatus(id: "post:q-2", source: .drop, thread: "muse:q-2", agent: "Muse", project: "", line: "Dinner",
                            state: .needsYou, detail: "Asks a question", ts: now.addingTimeInterval(-300))
        let r = AgentRequestParse.pushed(id: "q-2", text: "Dinner on Friday?", options: [("a", "Tapas"), ("b", "Seafood")],
                                         asked: now.addingTimeInterval(-300))
        s.requests = [r]
        #expect(m.replyRoute(s, r) == nil, "no answer file for an agent that reads only email")
        guard case .email? = m.quickReplyRoute(s) else { Issue.record("answered by email"); return }
        #expect(m.quickOptions(s).map(\.label) == ["Tapas", "Seafood"])
        m.quickChoose("Seafood", on: s)
        #expect(m.quickChoice(s) == "Seafood" && m.canQuickReply(s), "a pill fills the reply; Send sends it")
    }
}
