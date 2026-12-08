// What an agent needs on its own side (owner, 7 December 2026): the checklist's words for an email agent, for coding
// agents only where something applies, on the finish step of Add an agent, and in onboarding. Synthetic names only.

import Testing
import Foundation
import CounterphaseCore
@testable import CounterphaseUI

@MainActor @Suite struct AgentNeedsTests {
    @Test func anEmailAgentsChecklistSaysWhatItNeedsAndWhereThatIsSet() {
        let needs = AgentNeeds.email("Muse", address: "muse@agents.example")
        #expect(needs.title == "What Muse needs")
        #expect(needs.whereSet == "Set these in Muse's own service, not in Counterphase.")
        #expect(needs.items.map(\.line) == [
            "Read its mailbox, with the Counterphase label or folder",
            "Send from it, replying in the same thread",
            "Manage labels or folders",
            "Run on a schedule, about every 15 minutes",
        ])
        #expect(needs.items.map(\.optional) == [false, false, true, false], "labels are optional: Counterphase files mail itself")
        #expect(needs.items[0].help.contains("muse@agents.example"))
        #expect(needs.items[2].help.hasPrefix("Not required."))
        #expect(needs.items[3].help.contains("up to Muse"))
        #expect(needs.items.allSatisfy { $0.line.count <= 60 }, "short lines; the detail is on hover")
    }

    @Test func codingAgentsShowOnlyWhatApplies() {
        let claude = AgentNeeds.of(AgentConnection(key: KnownAgent.claudeCode.key, name: "Claude Code", known: .claudeCode))
        #expect(claude?.items.map(\.line) == ["Counterphase's hooks in Claude Code"])
        let t3 = AgentNeeds.of(AgentConnection(key: KnownAgent.t3Code.key, name: "T3 Code", known: .t3Code))
        #expect(t3?.items.map(\.line) == ["Allow replies, to answer its questions here"] && t3?.items.first?.optional == true)
        #expect(AgentNeeds.of(AgentConnection(key: "hermes", name: "Hermes", known: .hermes)) == nil, "Hermes on this Mac by its Runs API: nothing on its side")
        #expect(AgentNeeds.of(AgentConnection(key: "hermes", name: "Hermes", known: .hermes, remote: true))?.title == "What Hermes needs")
        #expect(AgentNeeds.onboarding.whereSet == "Set these in your agent's own service, not in Counterphase.")
    }

    @Test func addingAMailAssistantShowsTheChecklistOnTheFinishStep() async throws {
        let f = try AgentFlowHarness()
        let o = agentOutbox(FakeAgentMail())
        f.agentEmail = o
        let m = f.settings()
        m.startAddingAgent()
        m.startAddingAssistant()
        m.chooseAssistantKind(.metaMuse)
        m.agentsState.assistantSender = "muse@agents.example"
        m.addEmailingAssistant()
        await settle(o)
        let row = try #require(m.finishingRow)
        let needs = try #require(m.agentFinish(row).needs)
        #expect(needs == AgentNeeds.of(row))
        #expect(needs.items.count == 4 && needs.title == "What \(row.name) needs")
    }
}
