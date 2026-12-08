// Rules revision 2: the sync keeps List-Unsubscribe-Post and the unsubscribe link's host, and the store returns them.
// Synthetic headers only.

import Foundation
import Testing
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseMail

@Suite struct BulkHeaderTests {
    @Test func oneClickAndTheUnsubscribeHost() throws {
        let raw = """
            Message-ID: <issue5@writer.example.org>\r
            From: Ada Writer <ada@writer.example.org>\r
            Subject: Essay 5\r
            List-Id: "Ada Writer" <ada.writer.example.org>\r
            List-Unsubscribe: <mailto:unsub@list.example.org?subject=stop>, <https://Click.Mailchimp.example/u/abc>\r
            List-Unsubscribe-Post: List-Unsubscribe=One-Click\r
            \r

            """
        let h = HeaderFields.parse(Data(raw.utf8), account: "acct", fallbackTS: 0)
        #expect(h.listUnsub && h.listUnsubPost && h.listUnsubHost == "click.mailchimp.example")
        #expect(HeaderFields.names.contains("LIST-UNSUBSCRIBE-POST"))
        #expect(HeaderFields.unsubscribeHost("<mailto:leave@lists.example.net>") == "lists.example.net")
        #expect(HeaderFields.unsubscribeHost(nil) == "")

        let store = try CounterphaseStore.inMemory()
        let loc = LocationKey(account: "acct", folder: "INBOX", uidvalidity: 1, uid: 1)
        _ = try store.record([FetchedMessage(header: h, location: loc, role: .inbox, flags: [])], now: 0)
        let m = try #require(try store.pipelineMessages().first)
        #expect(m.listUnsubPost == 1 && m.listUnsubHost == "click.mailchimp.example")
        #expect(Categoriser.bulkVerdict(m.categoriserInput).strong)
    }
}
