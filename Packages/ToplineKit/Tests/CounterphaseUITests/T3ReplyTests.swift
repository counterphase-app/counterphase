// T3 Code follow-ups from the Agents pane (10 December 2026): the `message.dispatch` frame, the owner's words for each
// outcome, and the Personal rail's footprint that keeps it inside the window.

import Foundation
import Testing
@testable import CounterphaseUI

@Suite struct T3ReplyTests {
    @Test func followUpIsAQueuedUserMessageWithTextOnly() throws {
        let command = T3ReplyProtocol.followUp(commandID: "counterphase:1", messageID: "counterphase-msg:1", thread: "thread-9", text: "And the footer?")
        #expect(command["type"] as? String == "message.dispatch")
        #expect(command["threadId"] as? String == "thread-9")
        #expect(command["messageId"] as? String == "counterphase-msg:1")
        #expect(command["text"] as? String == "And the footer?")
        #expect((command["attachments"] as? [Any])?.isEmpty == true)
        #expect((command["dispatchMode"] as? [String: String])?["type"] == "queue_after_active")
        #expect(command["createdBy"] as? String == "user")
        // Nothing that changes the thread's model, mode or permissions.
        for key in ["modelSelection", "runtimeMode", "interactionMode", "deliveryIntent", "freshContext"] { #expect(command[key] == nil) }
        let frame = try T3ReplyProtocol.frame(id: "1", command: command)
        #expect(frame.contains(#""tag":"orchestration.dispatchCommand""#))
        #expect(frame.contains(#""type":"message.dispatch""#))
    }

    @Test func emptyFollowUpsAreNotSent() async {
        let client = T3ReplyClient(runtime: { T3Runtime(port: 1) }, timeout: 1)
        #expect(await client.send(token: "k", thread: "t", text: "  \n ") == .refused("The message is empty."))
    }

    @Test func notRunningWithoutARuntime() async {
        let client = T3ReplyClient(runtime: { nil }, timeout: 1)
        #expect(await client.send(token: "k", thread: "t", text: "Hi") == .notRunning)
    }

    @MainActor @Test func outcomeLines() {
        #expect(AgentsModel.t3FollowUpLine(.accepted).sent)
        for outcome: T3ReplyOutcome in [.gone, .notRunning, .unauthorised, .refused("no"), .unclear] {
            let result = AgentsModel.t3FollowUpLine(outcome)
            #expect(!result.sent)
            #expect(!result.line.isEmpty)
        }
        #expect(AgentsModel.t3FollowUpLine(.unauthorised).line.contains("Settings"))
    }

    @MainActor @Test func railFootprintKeepsTheRailInsideTheWindow() {
        #expect(AgentsTab.railFootprint(total: 1400, hasPersonal: false, collapsed: false, railWidth: 300) == PersonalAgentsRail.collapsedWidth)
        #expect(AgentsTab.railFootprint(total: 1400, hasPersonal: true, collapsed: false, railWidth: 300) == 300)
        #expect(AgentsTab.railFootprint(total: 1400, hasPersonal: true, collapsed: true, railWidth: 300) == PersonalAgentsRail.collapsedWidth)
        #expect(AgentsTab.railFootprint(total: 1400, hasPersonal: true, collapsed: false, railWidth: 900) == PersonalAgentsRail.maxWidth)
        #expect(AgentsTab.railFootprint(total: 900, hasPersonal: true, collapsed: false, railWidth: 300) == PersonalAgentsRail.collapsedWidth)
        #expect(AgentsTab.railFootprint(total: 700, hasPersonal: true, collapsed: false, railWidth: 300) == 0)
    }

    @Test func settleAndUnsettleCommandsMatchT3Protocol() throws {
        let settle = T3ReplyProtocol.settle(commandID: "counterphase:2", thread: "thread-9", settled: true)
        #expect(settle["type"] as? String == "thread.settle")
        #expect(settle["threadId"] as? String == "thread-9")
        let unsettle = T3ReplyProtocol.settle(commandID: "counterphase:3", thread: "thread-9", settled: false)
        #expect(unsettle["type"] as? String == "thread.unsettle")
        #expect(unsettle["threadId"] as? String == "thread-9")
    }

    @Test func t3SettledStateDetection() {
        let now = Date(timeIntervalSince1970: 1_796_900_000)
        var row = T3StateReader.Row(id: "t1", title: "Test", updated: "2026-12-10T12:00:00Z",
                                    archived: nil, project: nil, branch: nil, prNumber: nil,
                                    prURL: nil, status: "completed", done: "2026-12-10T12:00:00Z", asks: [])
        #expect(T3StateReader.settledDate(row, fallback: now) == nil)
        row.settledOverride = "settled"
        row.settledAt = "2026-12-10T13:00:00Z"
        #expect(T3StateReader.settledDate(row, fallback: now) != nil)
        row.settledOverride = "unsettled"
        #expect(T3StateReader.settledDate(row, fallback: now) == nil)
        row.settledOverride = nil
        row.unsettledAt = "2026-12-10T13:05:00Z"
        #expect(T3StateReader.settledDate(row, fallback: now) == nil)
        row.unsettledAt = "2026-12-10T12:30:00Z"
        #expect(T3StateReader.settledDate(row, fallback: now) != nil)
    }

    @Test func socialMentionAndHashtagLinksAreSkipped() {
        #expect(LinkedFeedItems.isSocialMentionOrTag(URL(string: "https://mastodon.social/@alice")!))
        #expect(LinkedFeedItems.isSocialMentionOrTag(URL(string: "https://mastodon.social/users/alice")!))
        #expect(LinkedFeedItems.isSocialMentionOrTag(URL(string: "https://mastodon.social/tags/swift")!))
        #expect(LinkedFeedItems.isSocialMentionOrTag(URL(string: "https://bsky.app/profile/alice.bsky.social")!))
        #expect(!LinkedFeedItems.isSocialMentionOrTag(URL(string: "https://example.org/2026/12/article")!))
        #expect(!LinkedFeedItems.isSocialMentionOrTag(URL(string: "https://bsky.app/profile/alice.bsky.social/post/123")!))
    }

    @Test func signInHostPolicyExcludesStripeAndGoogle() {
        #expect(!ArticlePolicy.isSignInHost(URL(string: "https://checkout.stripe.com/c/pay")!))
        #expect(!ArticlePolicy.isSignInHost(URL(string: "https://accounts.google.com/o/oauth2/auth")!))
        #expect(ArticlePolicy.isSignInHost(URL(string: "https://id.piano.io/auth")!))
    }

    @Test func senderRequestOmitsOwnerMailLoopWhenCannotReadMail() {
        let withMail = AgentMailSetup.senderRequest(name: "Muse", address: "alex@example.test", canReadMail: true)
        let withoutMail = AgentMailSetup.senderRequest(name: "ChatGPT dots", address: "alex@example.test", canReadMail: false)
        #expect(withMail.contains(AgentMailSetup.checkLine))
        #expect(!withoutMail.contains(AgentMailSetup.checkLine))
    }
}
