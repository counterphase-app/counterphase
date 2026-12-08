import Foundation
import Testing
@testable import CounterphaseCore

@Suite struct ContractTests {
    @Test func mailItemDecodesThePrototypeShape() throws {
        let json = #"""
        {"id": 7, "mid": "a@example.com", "acct": "icloud", "from": "Ada", "addr": "ada@example.com", "subj": "Hi", "ts": 1700000000,
          "unread": true, "pinned": false, "replied": false, "inbox": true, "cat": "other", "kind": "people", "matters": true,
          "why": "Written to you by a person", "needs": "reply", "action": "", "summary": "", "summarised": false, "snippet": "",
          "files": [], "later": null, "tier": "held_old", "todo": false}
        """#
        let it = try JSONDecoder().decode(MailItem.self, from: Data(json.utf8))
        #expect(it.subject == "Hi" && it.account == "icloud" && it.tier == .heldOld && it.needs == .reply)
    }

    @Test func classificationTopLabel() {
        let c = Classification(classifier: ClassifierID("rules/v1"), questionSet: "v1", modelRevision: "1",
                               answers: ["needs": ["reply": 0.7, "none": 0.3]], latencyMs: 1)
        #expect(c.top("needs") == "reply")
        #expect(c.top("sender") == nil)
    }
}
