import Foundation
import Testing
import CounterphaseCore
import CounterphaseStore
import CounterphaseMail
@testable import CounterphaseUI

/// The reader hook on the store: an opened mail is shown from its stored raw message, sanitised.
@Suite struct ReaderStoreTests {
    static let now: Timestamp = 1_796_000_000

    static func mail(_ uid: Int64) -> FetchedMessage {
        let header = MessageHeader(mid: "r\(uid)@example.test", account: "icloud", ts: now - Int(uid) * 60, fromName: "Sender \(uid)",
                                   fromAddr: "s\(uid)@example.test", toAddrs: "reader@example.test", subject: "Subject \(uid)")
        return FetchedMessage(header: header, location: LocationKey(account: "icloud", folder: "INBOX", uidvalidity: 7, uid: uid),
                              role: .inbox, flags: [])
    }

    @Test func openedMailIsRenderedFromTheRawMessage() throws {
        let store = try CounterphaseStore.inMemory()
        try store.record([Self.mail(1), Self.mail(2), Self.mail(3)], now: Self.now)
        let raw = Data("""
            Content-Type: multipart/alternative; boundary=b\r
            \r
            --b\r
            Content-Type: text/plain\r
            \r
            Fair on Friday.\r
            --b\r
            Content-Type: text/html\r
            \r
            <p onclick="x()">Fair on <b>Friday</b>.</p><img src="https://track.example.com/o.gif" width="1" height="1"><script>alert(1)</script>\r
            --b--\r
            """.utf8)
        try store.saveBody(StoredBody(msgID: 1, raw: raw, text: "Fair on Friday.", kind: "html", rich: false, fetched: Self.now))
        try store.saveBody(StoredBody(msgID: 2, raw: Data(), text: "Only <text> & more", kind: "plain", rich: false, fetched: Self.now))

        let data = RuntimeStore(store)
        let html = try #require(try data.bodyHTML(1))
        #expect(MessageRender.isRendered(html))
        #expect(html.contains("<p>Fair on <b>Friday</b>.</p>"))
        #expect(!html.contains("<script") && !html.contains("track.example.com") && !html.contains("onclick"))

        let plain = try #require(try data.bodyHTML(2))
        #expect(MessageRender.isRendered(plain) && plain.contains("Only &lt;text&gt; &amp; more"))
        #expect(try data.bodyHTML(3) == nil, "no body fetched yet")
    }
}
