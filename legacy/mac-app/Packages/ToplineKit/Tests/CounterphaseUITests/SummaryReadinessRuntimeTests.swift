// Never summarise a mail with no text to read (8 December 2026): no body yet waits; a body with no text is "no text";
// a newsletter body stored before the hidden-text fix (its text lost) is read again from the stored message.
// Synthetic data only (example.test).

import CounterphaseCore
import CounterphaseMail
import CounterphaseModels
import CounterphaseStore
import Foundation
import Testing
@testable import CounterphaseUI

@Suite struct SummaryReadinessRuntimeTests {
    private func seed(_ store: CounterphaseStore, mid: String) throws -> Int64 {
        let msg = FetchedMessage(
            header: MessageHeader(mid: mid, account: "a", ts: 1_000, fromName: "Example Letters", fromAddr: "letters@example.test",
                                  toAddrs: "reader@example.test", subject: "The same trap", snippet: "View in browser"),
            location: LocationKey(account: "a", folder: "INBOX", uidvalidity: 1, uid: Int64(mid.count)), role: .inbox, flags: [])
        try store.record([msg], now: 1)
        return try #require(try store.message(mid: mid, account: "a")).id
    }

    static func newsletter(padding: Int) -> Data {
        let filler = String(repeating: "<!-- layout -->\n", count: padding)
        return Data("""
            From: Example Letters <letters@example.test>\r
            Subject: The same trap\r
            Content-Type: text/html; charset=utf-8\r
            \r
            <html><body>\(filler)<table><tr><td style="direction:ltr;font-size:0px;padding:20px 0;">
            <div style="font-family:Georgia;font-size:16px;">Rome and Paris are drifting into the same trap, the writer argues, as both governments court the far right.</div>
            </td></tr></table></body></html>
            """.utf8)
    }

    @Test func waitsForTheBody_noTextIsNoText_lostTextIsReadAgain() throws {
        let store = try CounterphaseStore.inMemory()
        let data = RuntimeStore(store)

        let waiting = try seed(store, mid: "w@example.test")
        guard case .waitingForBody = try data.summaryOutcome(waiting) else { Issue.record("no body yet: waits"); return }
        #expect(try data.summaryInput(waiting) == nil, "never summarised from the snippet alone")

        let empty = try seed(store, mid: "empty@example.test")
        try store.saveBody(StoredBody(msgID: empty, raw: Data("Subject: x\r\n\r\n".utf8), text: "", kind: "plain", rich: false, fetched: 2))
        guard case .noText = try data.summaryOutcome(empty) else { Issue.record("an empty body has no text"); return }

        // Stored before the fix: the text was lost (empty), the message itself is big and has it.
        let lost = try seed(store, mid: "lost@example.test")
        let raw = Self.newsletter(padding: 900)
        #expect(raw.count >= SummaryReadiness.bigBody)
        try store.saveBody(StoredBody(msgID: lost, raw: raw, text: "", kind: "html", rich: true, fetched: 2))
        guard case .ready(let input) = try data.summaryOutcome(lost) else { Issue.record("the text is read again"); return }
        #expect(input.text.contains("Rome and Paris are drifting into the same trap"))
    }
}
