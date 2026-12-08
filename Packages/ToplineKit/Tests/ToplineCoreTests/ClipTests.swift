import Foundation
import Testing
@testable import ToplineCore

/// P4-P: clip input from every entry point, validation and caps, the item it becomes, and its R1 class.
@Suite struct ClipTests {
    // MARK: URL scheme

    @Test func pinLinkCarriesURLTitleTextAndSource() throws {
        let link = try #require(URL(string:
            "topline://pin?url=https%3A%2F%2Fexample.com%2Fstory%3Fid%3D1&title=A%20story&text=Line%20one%0ALine%20two&source=Shortcuts"))
        let input = try ClipInput.pinLink(link)
        #expect(input.url == URL(string: "https://example.com/story?id=1"))
        #expect(input.title == "A story")
        #expect(input.text == "Line one\nLine two")
        #expect(input.origin == ClipOrigin(channel: .urlScheme, name: "Shortcuts", identifier: "example.com"))
    }

    @Test func pinLinkWithOnlyTextTakesItsFirstLineAsTitle() throws {
        let input = try ClipInput.pinLink(try #require(URL(string: "topline://pin?text=%20%20Call%20the%20plumber%0A%0A%0Aabout%20the%20boiler")))
        #expect(input.url == nil)
        #expect(input.title == "Call the plumber")
        #expect(input.text == "Call the plumber\n\nabout the boiler") // blank runs collapsed to one
    }

    @Test func pinLinkRejectsOtherHostsEmptyAndUnsafeLinks() throws {
        #expect(throws: ClipInput.Failure.notAPinLink) { try ClipInput.pinLink(URL(string: "topline://open?url=https://example.com")!) }
        #expect(throws: ClipInput.Failure.notAPinLink) { try ClipInput.pinLink(URL(string: "https://pin?url=x")!) }
        #expect(throws: ClipInput.Failure.empty) { try ClipInput.pinLink(URL(string: "topline://pin?title=Only%20a%20title")!) }
        #expect(throws: ClipInput.Failure.unsupportedLink) {
            try ClipInput.pinLink(URL(string: "topline://pin?url=javascript%3Aalert(1)")!)
        }
        #expect(throws: ClipInput.Failure.unsupportedLink) {
            try ClipInput.pinLink(URL(string: "topline://pin?url=file%3A%2F%2F%2Fetc%2Fhosts")!)
        }
        let long = "https://example.com/" + String(repeating: "a", count: ClipInput.Limit.url)
        let encoded = try #require(long.addingPercentEncoding(withAllowedCharacters: .alphanumerics))
        #expect(throws: ClipInput.Failure.linkTooLong) { try ClipInput.pinLink(URL(string: "topline://pin?url=\(encoded)")!) }
        let huge = String(repeating: "b", count: ClipInput.Limit.pinLink)
        #expect(throws: ClipInput.Failure.linkTooLong) { try ClipInput.pinLink(URL(string: "topline://pin?text=\(huge)")!) }
    }

    // MARK: Caps

    @Test func textAndTitleAreCutAtTheirCaps() throws {
        let text = String(repeating: "word ", count: 5_000)
        let input = try ClipInput(title: String(repeating: "T", count: 500), text: text,
                                  origin: ClipOrigin(channel: .urlScheme)).validated()
        #expect(input.text!.count == ClipInput.Limit.text)
        #expect(input.text!.hasSuffix("…"))
        #expect(input.title!.count == ClipInput.Limit.title)
        // Control characters go; newlines and tabs stay.
        let tidy = try ClipInput(text: "a\u{0}b\u{7}\tc\nd", origin: ClipOrigin(channel: .drop)).validated()
        #expect(tidy.text == "ab\tc\nd")
    }

    @Test func aLinkWithoutTitleIsNamedByItsHostAndPath() throws {
        let input = try ClipInput(url: URL(string: "https://news.example.org/2026/calm-software"),
                                  origin: ClipOrigin(channel: .drop)).validated()
        #expect(input.title == "news.example.org/2026/calm-software")
        let root = try ClipInput(url: URL(string: "https://example.org/"), origin: ClipOrigin(channel: .drop)).validated()
        #expect(root.title == "example.org")
    }

    // MARK: Services

    @Test func servicesTextBecomesTextAndAPlainLinkBecomesTheLink() throws {
        let text = try ClipInput.services(text: "Remember to renew the parking permit", url: nil,
                                          appName: "Notes", bundleID: "com.apple.Notes")
        #expect(text.url == nil && text.text == "Remember to renew the parking permit")
        #expect(text.origin == ClipOrigin(channel: .services, name: "Notes", identifier: "com.apple.Notes"))

        let link = try ClipInput.services(text: "  https://example.com/article  ", url: nil, appName: "Safari",
                                          bundleID: "com.apple.Safari")
        #expect(link.url == URL(string: "https://example.com/article") && link.text == nil)

        let both = try ClipInput.services(text: "the quote", url: URL(string: "https://example.com/a"),
                                          appName: "Safari", bundleID: nil)
        #expect(both.url == URL(string: "https://example.com/a") && both.text == "the quote")

        // A file link from Finder is not a web link: only the text, if any, is kept.
        #expect(throws: ClipInput.Failure.empty) {
            try ClipInput.services(text: nil, url: URL(fileURLWithPath: "/tmp/x"), appName: "Finder", bundleID: nil)
        }
        #expect(throws: ClipInput.Failure.empty) {
            try ClipInput.services(text: "   \n ", url: nil, appName: nil, bundleID: nil)
        }
    }

    // MARK: Drops

    @Test func dropsTakeTheFirstWebLinkAndTheFirstText() throws {
        let input = try ClipInput.drop(urls: [URL(fileURLWithPath: "/tmp/a.pdf"), URL(string: "https://example.com/b")!],
                                       texts: ["https://example.com/ignored", "A note about b"])
        #expect(input.url == URL(string: "https://example.com/b"))
        #expect(input.text == "A note about b")
        #expect(input.origin.channel == .drop)
        let linkText = try ClipInput.drop(urls: [], texts: ["https://example.com/c"])
        #expect(linkText.url == URL(string: "https://example.com/c") && linkText.text == nil)
        #expect(throws: ClipInput.Failure.unsupportedLink) { try ClipInput.drop(urls: [URL(fileURLWithPath: "/tmp/a")], texts: []) }
        #expect(throws: ClipInput.Failure.empty) { try ClipInput.drop(urls: [], texts: []) }
    }

    // MARK: Web panes

    @Test func messagingPanesKeepOnlyTheSelectionAndTheLink() throws {
        let url = try #require(URL(string: "https://web.whatsapp.com/"))
        let selected = try ClipInput.webPane(name: "WhatsApp", presetID: "whatsapp", url: url,
                                             pageTitle: "(3) WhatsApp · Jordan Example", selection: "Dinner at 8 on Friday?")
        #expect(selected.title == "Dinner at 8 on Friday?")     // never the page title, which names the chat
        #expect(selected.text == "Dinner at 8 on Friday?")
        #expect(selected.url == url)
        let nothing = try ClipInput.webPane(name: "WhatsApp", presetID: "whatsapp", url: url,
                                            pageTitle: "(3) WhatsApp · Jordan Example", selection: nil)
        #expect(nothing.title == "WhatsApp" && nothing.text == nil)
        // A public feed pane keeps the page title.
        let post = try ClipInput.webPane(name: "X", presetID: "x", url: URL(string: "https://x.com/example/status/1")!,
                                         pageTitle: "Example on X: a post", selection: nil)
        #expect(post.title == "Example on X: a post")
    }

    // MARK: Item and privacy

    @Test func aClipBecomesAPinnedLocalItem() throws {
        let created = Date(timeIntervalSince1970: 1_795_000_000)
        let input = try ClipInput(title: "Weekend plan", url: URL(string: "https://example.com/plan"), text: "Hike, then lunch",
                                  origin: ClipOrigin(channel: .webPane, name: "Threads", identifier: "pane:threads")).validated()
        var clip = Clip(id: "c-1", input: input, createdAt: created)
        let item = clip.item()
        #expect(item.id == ItemID(source: Clip.sourceID, externalID: "c-1"))
        #expect(item.kind == .clip && item.sourceKind == .clip)
        #expect(item.title == "Weekend plan" && item.body == "Hike, then lunch")
        #expect(item.webURL == URL(string: "https://example.com/plan") && item.deepLink == item.webURL)
        #expect(item.author == Person(name: "Threads", address: "pane:threads"))
        #expect(item.timestamp == created && item.dateProvenance == .created)
        #expect(item.state.isPinned && !item.state.isDone)
        clip.doneAt = created
        #expect(!clip.item().state.isPinned && clip.item().state.isDone)
    }

    @Test func clipsFromMessagingAreMessagesAndPublicPagesAreFeeds() throws {
        func item(_ url: String?, origin: String?) -> Item {
            Item(source: Clip.sourceID, sourceKind: .clip, kind: .clip, externalID: UUID().uuidString,
                 author: Person(name: "Origin", address: origin), title: "t", timestamp: .now,
                 webURL: url.flatMap(URL.init(string:)))
        }
        // Messaging panes and apps.
        #expect(DataClass.of(item("https://web.whatsapp.com/", origin: "pane:whatsapp")) == .messages)
        #expect(DataClass.of(item("https://discord.com/channels/1/2", origin: "pane:discord")) == .messages)
        #expect(DataClass.of(item("https://app.example.com/", origin: "pane:custom")) == .messages)
        #expect(DataClass.of(item(nil, origin: "com.apple.Notes")) == .messages)
        #expect(DataClass.of(item("https://mail.google.com/mail/u/0", origin: "com.apple.Safari")) == .messages)
        #expect(DataClass.of(item("https://x.com/messages/123", origin: "pane:x")) == .messages)
        #expect(DataClass.of(item("https://www.linkedin.com/messaging/thread/1", origin: nil)) == .messages)
        // Public feeds and pages.
        #expect(DataClass.of(item("https://x.com/example/status/1", origin: "pane:x")) == .feeds)
        #expect(DataClass.of(item("https://www.threads.net/@example/post/1", origin: "pane:threads")) == .feeds)
        #expect(DataClass.of(item("https://www.linkedin.com/feed/update/1", origin: "pane:linkedin")) == .feeds)
        #expect(DataClass.of(item("https://blog.example.com/calm", origin: "com.apple.Safari")) == .feeds)
        // Without the item, a clip is private.
        #expect(DataClass.of(sourceKind: .clip, kind: .clip) == .messages)
        #expect(DataClass.messages.isSensitive)
    }

    @Test func clipFilesRoundTripAsJSON() throws {
        let input = try ClipInput(url: URL(string: "https://example.com"), text: "x", origin: ClipOrigin(channel: .drop)).validated()
        let clip = Clip(id: "abc", input: input, createdAt: Date(timeIntervalSince1970: 1_795_000_000))
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        #expect(try decoder.decode(Clip.self, from: encoder.encode(clip)) == clip)
    }
}
