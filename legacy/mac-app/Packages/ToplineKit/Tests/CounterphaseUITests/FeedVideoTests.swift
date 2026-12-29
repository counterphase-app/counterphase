// YouTube in Feeds (3 December 2026): video ids from every address form and from the feed, the thumbnail and the
// privacy-enhanced embed, Shorts, the reader's labels, the player's hosts and rules, the crop of a letterboxed
// thumbnail, and the reader drawn with a video (light and dark; PNGs with COUNTERPHASE_FEEDS_SNAPSHOTS). Synthetic
// feeds and made-up ids only; no network.

import Testing
import Foundation
import AppKit
import SwiftUI
import WebKit
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseUI

private let now = Date(timeIntervalSince1970: 1_796_137_200)
private let vid = "Ab3_dE-9xYz"

private func video(link: String?, videoID: String? = nil, duration: Int? = nil, kind: FeedURL.Kind = .video) -> SocialItem {
    var i = SocialItem(id: 1, feedID: 1, creator: "Canal Walks", title: "Along the dry cut", link: link.flatMap(URL.init(string:)),
                       published: now, text: "A short description.", kind: kind)
    i.videoID = videoID
    i.duration = duration
    return i
}

@MainActor @Suite struct FeedVideoTests {
    // MARK: Ids

    @Test(arguments: [
        "https://www.youtube.com/watch?v=\(vid)",
        "https://youtube.com/watch?v=\(vid)&t=42s",
        "https://m.youtube.com/watch?feature=share&v=\(vid)",
        "http://www.youtube.com/watch?v=\(vid)",
        "https://youtu.be/\(vid)",
        "https://youtu.be/\(vid)?si=abc",
        "https://www.youtube.com/embed/\(vid)",
        "https://www.youtube-nocookie.com/embed/\(vid)",
        "https://www.youtube.com/live/\(vid)",
        "https://www.youtube.com/v/\(vid)?version=3",
    ])
    func idFromEveryLinkForm(_ link: String) throws {
        let parsed = try #require(FeedVideo.parse(URL(string: link)!))
        #expect(parsed.id == vid && !parsed.isShort)
    }

    @Test func shortsAreDetected() throws {
        let parsed = try #require(FeedVideo.parse(URL(string: "https://www.youtube.com/shorts/\(vid)")!))
        #expect(parsed.id == vid && parsed.isShort)
        let short = try #require(FeedVideo.of(video(link: "https://www.youtube.com/shorts/\(vid)", videoID: vid)))
        #expect(short.isShort && short.aspect < 1 && abs(short.aspect - 9.0 / 16.0) < 0.001)
        #expect(short.watch.absoluteString == "https://www.youtube.com/shorts/\(vid)")
        #expect(FeedVideo.of(video(link: "https://www.youtube.com/watch?v=\(vid)"))?.isShort == false)
    }

    @Test func notVideos() {
        for link in ["https://www.youtube.com/channel/UC1234567890123456789012", "https://www.youtube.com/watch?v=short",
                     "https://youtu.be/", "https://example.org/watch?v=\(vid)", "https://www.youtube.com/@canalwalks",
                     "ftp://youtu.be/\(vid)", "https://youtu.be/Ab3_dE-9xY!"] {
            #expect(FeedVideo.parse(URL(string: link) ?? URL(string: "https://x.example")!) == nil, "\(link)")
        }
        #expect(FeedVideo.of(video(link: "https://fernwood.example.org/tomatoes", kind: .blog)) == nil)
        #expect(FeedVideo.of(video(link: nil)) == nil)
    }

    @Test func idFromTheFeedItself() throws {
        // A channel feed: yt:videoId and the media:group, the link pointing nowhere useful.
        let atom = """
            <?xml version="1.0" encoding="UTF-8"?>
            <feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/" xmlns="http://www.w3.org/2005/Atom">
             <title>Canal Walks</title>
             <entry>
              <id>yt:video:\(vid)</id>
              <yt:videoId>\(vid)</yt:videoId>
              <title>Along the dry cut</title>
              <link rel="alternate" href="https://www.youtube.com/watch?v=\(vid)"/>
              <published>2026-12-01T10:00:00+00:00</published>
              <media:group>
               <media:title>Along the dry cut</media:title>
               <media:content url="https://www.youtube.com/v/\(vid)?version=3" type="application/x-shockwave-flash" width="640" height="390" duration="754"/>
               <media:thumbnail url="https://i1.ytimg.com/vi/\(vid)/hqdefault.jpg" width="480" height="360"/>
               <media:description>Walking the cut.</media:description>
              </media:group>
             </entry>
             <entry>
              <id>yt:video:Zz9_yY8-xX7</id>
              <title>Only the entry id</title>
              <link rel="alternate" href="https://example.org/elsewhere"/>
              <published>2026-12-01T09:00:00+00:00</published>
             </entry>
             <entry>
              <id>tag:example.org,2026:3</id>
              <title>Only the media group</title>
              <link rel="alternate" href="https://example.org/three"/>
              <published>2026-12-01T08:00:00+00:00</published>
              <media:group><media:content url="https://www.youtube.com/v/Qq1_wW2-eE3?version=3" type="application/x-shockwave-flash"/></media:group>
             </entry>
            </feed>
            """
        let feed = try FeedParser.parse(Data(atom.utf8))
        #expect(feed.entries.map(\.videoID) == [vid, "Zz9_yY8-xX7", "Qq1_wW2-eE3"])
        #expect(feed.entries[0].duration == 754 && feed.entries[1].duration == nil)

        // Kept through the store, and read back onto the item.
        let store = try CounterphaseStore.inMemory()
        let feeds = FeedStore(store.db)
        let id = try feeds.add(URL(string: "https://www.youtube.com/feeds/videos.xml?channel_id=UC1234567890123456789012")!, kind: .video,
                               title: "Canal Walks", now: now)
        try feeds.record(feed, feedID: id, now: now)
        let items = try feeds.items()
        let first = try #require(items.first { $0.title == "Along the dry cut" })
        #expect(first.videoID == vid && first.duration == 754)
        let second = try #require(items.first { $0.title == "Only the entry id" })
        #expect(FeedVideo.of(second)?.id == "Zz9_yY8-xX7", "the stored id wins over a link that is not YouTube")
    }

    @Test func durations() throws {
        #expect(FeedVideo.seconds("754") == 754)
        #expect(FeedVideo.seconds("12:34") == 754)
        #expect(FeedVideo.seconds("1:02:03") == 3723)
        #expect(FeedVideo.seconds("") == nil && FeedVideo.seconds("soon") == nil && FeedVideo.seconds("0") == nil)
        #expect(FeedVideo.durationText(754) == "12:34")
        #expect(FeedVideo.durationText(3723) == "1:02:03")
        #expect(FeedVideo.durationText(59) == "0:59")
        let rss = """
            <rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel><title>Potting Shed</title>
            <item><guid>e88</guid><title>Episode 88</title><itunes:duration>41:05</itunes:duration></item></channel></rss>
            """
        #expect(try FeedParser.parse(Data(rss.utf8)).entries.first?.duration == 2465)
    }

    // MARK: Addresses

    @Test func thumbnailAndEmbed() throws {
        let v = try #require(FeedVideo.of(video(link: "https://youtu.be/\(vid)", duration: 754)))
        #expect(v.thumbnail.absoluteString == "https://i.ytimg.com/vi/\(vid)/hqdefault.jpg")
        let embed = try #require(URLComponents(url: v.embed, resolvingAgainstBaseURL: false))
        #expect(embed.scheme == "https" && embed.host == "www.youtube-nocookie.com" && embed.path == "/embed/\(vid)")
        let q = Dictionary(uniqueKeysWithValues: (embed.queryItems ?? []).map { ($0.name, $0.value ?? "") })
        #expect(q == ["autoplay": "1", "rel": "0", "modestbranding": "1", "playsinline": "1"])
        #expect(v.watch.absoluteString == "https://www.youtube.com/watch?v=\(vid)")
        #expect(v.duration == 754 && abs(v.aspect - 16.0 / 9.0) < 0.001)
        #expect(YouTubePlayerPolicy.referer(bundleID: "dev.Example.App") == "https://dev.example.app")
    }

    // MARK: The reader's words

    @Test func labels() {
        let v = video(link: "https://www.youtube.com/watch?v=\(vid)")
        let article = video(link: "https://fernwood.example.org/tomatoes", kind: .blog)
        #expect(FeedReading.hereLabel(v) == "Watch here")
        #expect(FeedReading.hereLabel(article) == "Full article")
        #expect(FeedReading.browserLabel(v) == "Open on YouTube")
        #expect(FeedReading.browserLabel(article) == "Open in browser")
    }

    @Test func playStopsWhenAnotherItemIsSelected() throws {
        let m = SocialModel.fixtures()
        let v = try #require(m.items.first { FeedVideo.of($0) != nil })
        m.select("i:\(v.id)")
        m.play(v)
        #expect(m.playingItemID == v.id)
        let other = try #require(m.items.first { FeedVideo.of($0) == nil })
        m.play(other)
        #expect(m.playingItemID == v.id, "an item that is not a video does not play")
        m.select("i:\(other.id)")
        #expect(m.playingItemID == nil)
        m.select("i:\(v.id)")
        m.play(v)
        m.closeReader()
        #expect(m.playingItemID == nil)
    }

    @Test func browserSettingOpensYouTubeInstead() throws {
        let defaults = try #require(UserDefaults(suiteName: "FeedVideoTests.\(UUID().uuidString)"))
        let m = SocialModel.fixtures()
        m.defaults = defaults
        var opened: [URL] = []
        m.openURL = { opened.append($0) }
        let v = try #require(m.items.first { FeedVideo.of($0) != nil })
        #expect(FeedVideoSetting.playsHere(defaults), "playing in Counterphase is the default")
        FeedVideoSetting.set(playsHere: false, defaults)
        m.select("i:\(v.id)")
        m.play(v)
        #expect(m.playingItemID == nil && opened == [FeedVideo.of(v)!.watch], "no player; the video opens on YouTube")
        FeedVideoSetting.set(playsHere: true, defaults)
        m.play(v)
        #expect(m.playingItemID == v.id && opened.count == 1)
        m.stopVideo()
        #expect(m.playingItemID == nil, "Close video")
    }

    /// The player's settings, read from its configuration alone (no web view is made, nothing loads or plays).
    @Test func playerStaysInThePane() {
        let c = YouTubePlayerView.configuration()
        #expect(!c.websiteDataStore.isPersistent)
        #expect(!c.preferences.isElementFullscreenEnabled)
        #expect(!c.preferences.javaScriptCanOpenWindowsAutomatically)
        let scripts = c.userContentController.userScripts
        #expect(scripts.count == 1 && scripts[0].injectionTime == .atDocumentStart && !scripts[0].isForMainFrameOnly)
        #expect(scripts[0].source.contains("disablePictureInPicture = true") && scripts[0].source.contains("requestPictureInPicture"))
    }

    // MARK: Where the player may go

    @Test func networkDestinationsIncludeTheYouTubeHosts() throws {
        let line = try #require(NetworkDestinations.all.first { $0.name == "YouTube videos" })
        for host in ["www.youtube-nocookie.com", "i.ytimg.com", "googlevideo.com", "yt3.ggpht.com", "www.gstatic.com", "jnn-pa.googleapis.com"] {
            #expect(line.hosts.contains(host), "\(host) is disclosed")
        }
        #expect(line.status == .official)
        // Every host the player may load from is disclosed.
        for h in YouTubePlayerPolicy.hosts {
            #expect(line.hosts.contains(h), "\(h) is in Settings")
        }
    }

    @Test func playerPolicy() {
        func d(_ s: String, click: Bool = false, main: Bool = true) -> ArticlePolicy.Decision {
            YouTubePlayerPolicy.decide(URL(string: s)!, userClick: click, mainFrame: main)
        }
        #expect(d("https://www.youtube-nocookie.com/embed/\(vid)?autoplay=1") == .allow)
        #expect(d("https://rr1---sn-abc.googlevideo.com/videoplayback", main: false) == .allow)
        #expect(d("https://www.youtube.com/watch?v=\(vid)", click: true) == .external, "links leave for the browser")
        #expect(d("https://www.youtube-nocookie.com/embed/other", click: true) == .external)
        #expect(d("https://ads.example.com/frame", main: false) == .block)
        #expect(d("https://www.youtube.com/watch?v=\(vid)") == .block, "the player never becomes youtube.com")
        #expect(d("http://www.youtube-nocookie.com/embed/\(vid)") == .block)
        #expect(d("youtube://watch") == .block)
        #expect(d("blob:https://www.youtube-nocookie.com/1", main: false) == .allow)
    }

    @Test func playerRuleListCompiles() async throws {
        let rules = YouTubePlayerPolicy.rules
        let parsed = try #require(try JSONSerialization.jsonObject(with: Data(rules.utf8)) as? [[String: Any]])
        #expect(parsed.count == 4 + YouTubePlayerPolicy.hosts.count)
        #expect(rules.contains(#"youtube-nocookie\\.com[:/]"#))
        let compiled = BlockAllRules(store: try ReaderWebViewTests.temporaryStore(), identifier: YouTubePlayerPolicy.ruleListIdentifier,
                                     rules: rules)
        #expect(await compiled.list() != nil, "WebKit accepts the player's rule list")
    }

    // MARK: Pictures

    @Test func letterboxedThumbnailIsCroppedTo16by9() {
        // hqdefault: 480×360 with a 16:9 picture (480×270) between two 45-pixel bands.
        #expect(FeedIcons.cropRect(width: 480, height: 360, aspect: 16.0 / 9.0) == CGRect(x: 0, y: 45, width: 480, height: 270))
        // A Short in the same frame: the 9:16 middle (about 202 pixels wide).
        let short = FeedIcons.cropRect(width: 480, height: 360, aspect: 9.0 / 16.0)
        #expect(short?.height == 360 && short?.width == 203 && short?.minX == 138)
        #expect(FeedIcons.cropRect(width: 1280, height: 720, aspect: 16.0 / 9.0) == nil, "already 16:9")
    }

    // MARK: Snapshots

    /// The reader with a video whose thumbnail is a known letterboxed picture: the header, actions and summary stay
    /// above the picture; nothing is drawn over them.
    @Test(arguments: [ColorScheme.light, .dark])
    func readerWithVideo(_ scheme: ColorScheme) throws {
        let m = SocialModel.fixtures()
        m.gists = { _ in [:] }
        let v = try #require(m.items.first { FeedVideo.of($0) != nil })
        let thumb = try #require(FeedVideo.of(v)?.thumbnail)
        FeedImageStore.shared.seed(Self.letterboxed(), for: thumb, pixels: 1400)
        FeedImageStore.shared.seed(Self.letterboxed(), for: thumb, pixels: 160)
        m.select("i:\(v.id)")
        try render("reader-video", scheme: scheme, size: CGSize(width: 760, height: 1000), FeedReaderPane(model: m))
        try render("reader-video-narrow", scheme: scheme, size: CGSize(width: 460, height: 900), FeedReaderPane(model: m))
        try render("split-video", scheme: scheme, size: CGSize(width: 1400, height: 1000), SocialTab(model: m))
    }

    @Test(arguments: [ColorScheme.light, .dark])
    func readerWithShortAndPicture(_ scheme: ColorScheme) throws {
        var short = video(link: "https://www.youtube.com/shorts/\(vid)", videoID: vid, duration: 41)
        short.sourceTitle = "Canal Walks"
        short.gist = "Fifty seconds on the lock gates."
        let m = SocialModel(items: [short], feeds: 1, now: { now })
        m.select("i:1")
        try render("reader-short", scheme: scheme, size: CGSize(width: 760, height: 1000), FeedReaderPane(model: m))

        var post = video(link: "https://social.example.net/@jo/1", kind: .post)
        post.image = URL(string: "https://social.example.net/media/seeds.jpg")
        post.sourceTitle = "Jo"
        FeedImageStore.shared.seed(Self.letterboxed(width: 900, height: 1200), for: post.image!, pixels: 1400)
        let pm = SocialModel(items: [post], feeds: 1, now: { now })
        pm.select("i:1")
        try render("reader-picture", scheme: scheme, size: CGSize(width: 760, height: 1000), FeedReaderPane(model: pm))

        var episode = video(link: "https://pottingshed.example.net/88", kind: .podcast)
        episode.image = URL(string: "https://pottingshed.example.net/art.jpg")
        episode.sourceTitle = "The Potting Shed"
        FeedImageStore.shared.seed(Self.letterboxed(width: 600, height: 600), for: episode.image!, pixels: 600)
        let em = SocialModel(items: [episode], feeds: 1, now: { now })
        em.select("i:1")
        try render("reader-podcast", scheme: scheme, size: CGSize(width: 760, height: 900), FeedReaderPane(model: em))
    }

    func render(_ name: String, scheme: ColorScheme, size: CGSize, _ view: some View) throws {
        let content = view.counterphaseTheme().environment(\.colorScheme, scheme).environment(\.apStaticRendering, true)
            .frame(width: size.width, height: size.height)
        let renderer = ImageRenderer(content: content)
        renderer.scale = 2
        let image = try #require(renderer.cgImage, "render \(name)")
        #expect(image.width == Int(size.width * 2))
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_FEEDS_SNAPSHOTS"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("feeds-\(name)-\(scheme == .dark ? "dark" : "light").png"))
    }

    /// A made-up thumbnail: black bands top and bottom around a coloured 16:9 middle with a frame line, so a crop or an
    /// overflow shows.
    static func letterboxed(width: Int = 480, height: Int = 360) -> NSImage {
        let image = NSImage(size: NSSize(width: width, height: height))
        image.lockFocus()
        NSColor.black.setFill()
        NSRect(x: 0, y: 0, width: width, height: height).fill()
        let inner = width * 9 / 16 <= height
            ? NSRect(x: 0, y: CGFloat(height - width * 9 / 16) / 2, width: CGFloat(width), height: CGFloat(width * 9 / 16))
            : NSRect(x: 0, y: 0, width: CGFloat(width), height: CGFloat(height))
        NSColor(calibratedRed: 0.36, green: 0.55, blue: 0.42, alpha: 1).setFill()
        inner.fill()
        NSColor(calibratedRed: 0.95, green: 0.78, blue: 0.35, alpha: 1).setFill()
        NSRect(x: inner.minX + inner.width * 0.1, y: inner.minY + inner.height * 0.15, width: inner.width * 0.35, height: inner.height * 0.5).fill()
        NSColor.white.setStroke()
        let edge = NSBezierPath(rect: inner.insetBy(dx: 3, dy: 3))
        edge.lineWidth = 6
        edge.stroke()
        image.unlockFocus()
        return image
    }
}

