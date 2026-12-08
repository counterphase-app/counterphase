// Organised highlights (3 December 2026): notes in a folder per source, updated in place, with honest front matter;
// the Highlights list grouped by source or date, with search. Invented data only; no window, nothing played.

import Foundation
import SwiftUI
import Testing
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseUI

private let home = URL(fileURLWithPath: "/Users/tester", isDirectory: true)
private let root = "/Users/tester/Documents/Counterphase"
private let utc = TimeZone(identifier: "UTC")!
private let day = Date(timeIntervalSince1970: 1_796_083_200)   // 1 December 2026, 00:00 UTC

private var utcCalendar: Calendar {
    var c = Calendar(identifier: .gregorian)
    c.timeZone = utc
    return c
}

// MARK: - Names and folders

@Suite struct HighlightNamingTests {
    @Test func folderNamesAreSafeEverywhere() {
        #expect(HighlightExport.folderName("The Example Gazette") == "The Example Gazette")
        #expect(HighlightExport.folderName("Bits/Bytes: Weekly?") == "Bits Bytes Weekly")
        #expect(HighlightExport.folderName("  ..Hidden notes..  ") == "Hidden notes", "no hidden folder, no trailing dot")
        #expect(HighlightExport.folderName("Tabs\tand\nlines") == "Tabs and lines")
        #expect(HighlightExport.folderName("#tags [and] ^links|") == "tags and links")
        #expect(HighlightExport.folderName("") == "Other")
        #expect(HighlightExport.folderName("???") == "Other")
        #expect(HighlightExport.folderName("con") == "con (source)", "Windows reserves CON")
        #expect(HighlightExport.folderName("LPT1.txt") == "LPT1.txt (source)")
        #expect(HighlightExport.folderName(String(repeating: "Long name ", count: 20)).count <= 60)
        // Decomposed é becomes one character, so the same source never makes two folders.
        #expect(HighlightExport.folderName("Cafe\u{301} Letters") == "Caf\u{E9} Letters")
        #expect(HighlightExport.folderName("Garden 🌱 notes") == "Garden 🌱 notes")
    }

    @Test func pathIsSourceThenTitleAndTheItemsDate() {
        let feed = HighlightExport.Source(title: "Balcony gardens: a guide", sender: "Example Writer", address: "", date: day,
                                          key: "feed:3:9", kind: .feedArticle, publication: "The Example Gazette")
        #expect(HighlightExport.relativePath(feed, timeZone: utc) == "The Example Gazette/Balcony gardens a guide 2026-12-01.md")
        let mail = HighlightExport.Source(title: "Plans", sender: "Sam Example", address: "sam@example.org", date: day, key: "<m1@example.org>",
                                          kind: .mail)
        #expect(HighlightExport.relativePath(mail, timeZone: utc) == "Sam Example/Plans 2026-12-01.md")
        let bare = HighlightExport.Source(title: "Plans", sender: "", address: "news@letters.example.net", date: day)
        #expect(bare.sourceName == "letters.example.net")
    }

    @Test func frontMatterSaysWhatTheItemIs() {
        let source = HighlightExport.Source(title: "Balcony gardens", sender: "Example Writer", address: "", date: day, key: "feed:3:9",
                                            kind: .feedArticle, publication: "The Example Gazette",
                                            url: URL(string: "https://gazette.example.org/balconies"))
        let md = HighlightExport.markdown(source, highlights: ["Soil first.", "  ", "Then light."], exported: day.addingTimeInterval(86_400 * 2),
                                          firstHighlighted: day.addingTimeInterval(86_400), timeZone: utc)
        let id = HighlightExport.itemID("feed:3:9")
        #expect(md.hasPrefix("""
        ---
        title: "Balcony gardens"
        author: "Example Writer"
        publication: "The Example Gazette"
        url: "https://gazette.example.org/balconies"
        kind: feed article
        date: 2026-12-01
        created: 2026-12-02
        updated: 2026-12-03
        highlights: 2
        source: counterphase
        counterphase_id: \(id)
        tags:
          - highlights
          - feed-article
        ---

        # Balcony gardens

        From The Example Gazette · 1 December 2026
        """))
        #expect(!md.contains("antiphase") && !md.contains("feed:3:9"), "the old name and the raw key stay out")
        #expect(HighlightExport.itemID(in: md) == id)
        #expect(HighlightExport.itemID(in: "# Just a note\ncounterphase_id: abc\n") == nil, "only front matter counts")
        #expect(HighlightKind.allCases.map(\.tag) == ["newsletter", "mail", "feed-article", "post", "video", "podcast"])
    }

    @Test func kindsFromMailAndStoredValues() {
        let letter = MailItem(id: 1, mid: "<a@example.org>", from: "Letters", subject: "Issue", ts: 0, category: .newsletter, kind: .content)
        let note = MailItem(id: 2, mid: "<b@example.org>", from: "Sam", subject: "Hi", ts: 0, category: .other, kind: .people)
        #expect(HighlightKind.of(mail: letter) == .newsletter && HighlightKind.of(mail: note) == .mail)
        #expect(HighlightExport.Source.of(note).kind == .mail)
        let feed = MailItem(id: -9, mid: "feed:3:9", from: "Writer", subject: "Post", ts: 0, inbox: false, kind: .content)
        #expect(HighlightExport.Source.of(feed).kind == .feedArticle)
        #expect(HighlightKind(stored: "") == .newsletter && HighlightKind(stored: "feed article") == .feedArticle)
        #expect(HighlightItemRecord.kind(feedKind: "blog") == "feed article" && HighlightItemRecord.kind(feedKind: "video") == "video")
        #expect(HighlightItemRecord.kind(feedKind: "hackernews") == "post" && HighlightItemRecord.kind(savedKind: "article") == "feed article")
    }
}

// MARK: - Saving in place

@MainActor
@Suite struct HighlightNoteSavingTests {
    func folders(_ files: FakeFiles) -> KnowledgeFolders {
        var s = KnowledgeSettings()
        s.rootPath = root
        let platform = KnowledgePlatform(copy: { _ in }, chooseFolder: { _, _ in nil }, chooseSaveURL: { _ in nil }, open: { _ in true },
                                         openApp: { _ in true }, reveal: { _ in }, hasApp: { _ in true }, bookmark: { _ in nil })
        return KnowledgeFolders(load: { s }, save: { s = $0 }, platform: platform, writer: files, home: home, resolve: { _ in nil })
    }

    func note(_ id: String, _ body: String) -> String { "---\ntitle: \"T\"\ncounterphase_id: \(id)\n---\n\n\(body)\n" }

    @Test func firstSaveMakesTheSourceFolderThenUpdatesInPlace() throws {
        let files = FakeFiles()
        let f = folders(files)
        let id = HighlightExport.itemID("<m1@example.org>")
        let first = try f.saveHighlights(note(id, "one"), existing: nil, relative: "Letters/Issue 2026-12-01.md", itemID: id).get()
        #expect(first.url.path == root + "/Highlights/Letters/Issue 2026-12-01.md" && first.relative == "Letters/Issue 2026-12-01.md")
        #expect(files.folders.contains(root + "/Highlights/Letters"))
        let again = try f.saveHighlights(note(id, "two"), existing: first.relative, relative: "Letters/Issue 2026-12-01.md", itemID: id).get()
        #expect(again.url == first.url && files.written.count == 1 && files.text(first.url.path)?.contains("two") == true)
    }

    @Test func withoutARecordItsOwnNoteIsStillUpdated() throws {
        let files = FakeFiles()
        let f = folders(files)
        let id = HighlightExport.itemID("<m1@example.org>")
        files.put(root + "/Highlights/Letters/Issue 2026-12-01.md", note(id, "old"))
        let saved = try f.saveHighlights(note(id, "new"), existing: nil, relative: "Letters/Issue 2026-12-01.md", itemID: id).get()
        #expect(saved.relative == "Letters/Issue 2026-12-01.md" && files.written.count == 1, "never a “… 2.md” for the same item")
        #expect(files.text(saved.url.path)?.contains("new") == true)
    }

    @Test func anotherItemsOrTheReadersFileIsNeverWrittenOver() throws {
        let files = FakeFiles()
        let f = folders(files)
        let path = root + "/Highlights/Letters/Issue 2026-12-01.md"
        files.put(path, note(HighlightExport.itemID("<other@example.org>"), "someone else's"))
        let id = HighlightExport.itemID("<m1@example.org>")
        let saved = try f.saveHighlights(note(id, "mine"), existing: nil, relative: "Letters/Issue 2026-12-01.md", itemID: id).get()
        #expect(saved.relative == "Letters/Issue 2026-12-01 2.md")
        #expect(files.text(path)?.contains("someone else's") == true)
        let hand = root + "/Highlights/Letters/Notes 2026-12-01.md"
        files.put(hand, "My own notes, no front matter.")
        let other = try f.saveHighlights(note(id, "mine"), existing: nil, relative: "Letters/Notes 2026-12-01.md", itemID: id).get()
        #expect(other.relative == "Letters/Notes 2026-12-01 2.md" && files.text(hand) == "My own notes, no front matter.")
    }

    @Test func anOlderFlatNoteKeepsWorkingWhereItIs() throws {
        let files = FakeFiles()
        let f = folders(files)
        let flat = root + "/Highlights/Issue 2026-11-30.md"
        files.put(flat, "---\nsource: antiphase\n---\nold\n")
        let id = HighlightExport.itemID("<m1@example.org>")
        let saved = try f.saveHighlights(note(id, "updated"), existing: "Issue 2026-11-30.md", relative: "Letters/Issue 2026-12-01.md", itemID: id).get()
        #expect(saved.url.path == flat && saved.relative == "Issue 2026-11-30.md", "updated in place, not moved")
        #expect(files.written == [flat] && files.text(flat)?.contains("updated") == true)
        #expect(f.highlightsNote("Issue 2026-11-30.md")?.path == flat && f.highlightsNote(saved.relative) != nil)
    }

    @Test func recordedPathsNeverLeaveTheFolder() throws {
        let files = FakeFiles()
        let f = folders(files)
        let id = HighlightExport.itemID("k")
        files.put("/Users/tester/Documents/escape.md", "x")
        for bad in ["../escape.md", "/etc/hosts", "a/../../escape.md", "a/b/c.md", "", "./x.md"] {
            let saved = try f.saveHighlights(note(id, "n"), existing: bad, relative: "Letters/N 2026-12-01.md", itemID: id).get()
            #expect(saved.url.path.hasPrefix(root + "/Highlights/Letters/"), "\(bad) is not followed")
            #expect(f.highlightsNote(bad) == nil)
        }
        #expect(files.text("/Users/tester/Documents/escape.md") == "x")
        #expect(KnowledgeFolders.contained("Letters/N.md", in: URL(fileURLWithPath: "/h")) != nil)
        #expect(f.highlightsNote(nil) == nil)
    }

    @Test func focusReadingFilesAFeedArticleUnderItsFeed() throws {
        var s = KnowledgeSettings()
        s.rootPath = root
        let files = FakeFiles()
        let services = MemoryFocusServices()
        let presenter = FocusPresenter(services: services, player: SilentAmbientPlayer())
        let platform = KnowledgePlatform(copy: { _ in }, chooseFolder: { _, _ in nil }, chooseSaveURL: { _ in nil }, open: { _ in true },
                                         openApp: { _ in true }, reveal: { _ in }, hasApp: { _ in true }, bookmark: { _ in nil })
        let knowledge = KnowledgeCenter()
        knowledge.platform = platform
        knowledge.writer = files
        knowledge.home = home
        knowledge.resolveBookmark = { _ in nil }
        knowledge.services.settings = s
        presenter.knowledge = knowledge
        presenter.describe = { item, key in
            HighlightExport.Source(title: item.subject, sender: "Example Writer", address: "", date: day, key: key, kind: .feedArticle,
                                   publication: "The Example Gazette", url: URL(string: "https://gazette.example.org/a"))
        }
        var changes = 0
        presenter.highlightsChanged = { changes += 1 }
        let item = MailItem(id: -9, mid: "feed:3:9", from: "Example Writer", subject: "Balcony gardens", ts: Int(day.timeIntervalSince1970),
                            inbox: false, kind: .content, snippet: "Soil comes first. Then light, then water.")
        presenter.open(item, html: nil)
        let m = try #require(presenter.session)
        m.selection = (m.document.text as NSString).range(of: "Soil comes first.")
        m.highlightSelection()
        #expect(files.written == [root + "/Highlights/The Example Gazette/Balcony gardens 2026-12-01.md"])
        let text = try #require(files.text(files.written[0]))
        #expect(text.contains("kind: feed article") && text.contains("  - feed-article") && text.contains("url: \"https://gazette.example.org/a\""))
        #expect(!text.contains("  - newsletter"), "a feed article is not tagged as a newsletter")
        #expect(services.items["feed:3:9"]?.source == "The Example Gazette" && services.items["feed:3:9"]?.kind == "feed article")
        #expect(services.autoFiles["feed:3:9"] == "The Example Gazette/Balcony gardens 2026-12-01.md")
        m.selection = (m.document.text as NSString).range(of: "then water.")
        m.highlightSelection()
        #expect(files.written.count == 1 && changes == 2)
        presenter.close()
    }
}

// MARK: - Grouping and search

private func h(_ id: Int64, _ key: String, _ text: String, at: Date) -> Highlight {
    Highlight(id: id, mid: key, start: Int(id) * 10, length: text.utf16.count, text: text, created: Int(at.timeIntervalSince1970))
}

private func record(_ key: String, _ title: String, _ source: String, _ kind: String, date: Date = day) -> HighlightItemRecord {
    HighlightItemRecord(key: key, title: title, source: source, kind: kind, date: Int(date.timeIntervalSince1970))
}

/// Now: 10 December 2026, 15:00 UTC.
private let now = day.addingTimeInterval(86_400 * 9 + 3_600 * 15)

private let snapshot = HighlightsSnapshot(
    highlights: [
        h(1, "<a@example.org>", "Walking to school rose within a year.", at: now.addingTimeInterval(-3_600)),
        h(2, "<a@example.org>", "Shopkeepers became lookouts.", at: now.addingTimeInterval(-3_000)),
        h(3, "feed:3:9", "Soil comes first.", at: now.addingTimeInterval(-86_400 * 2)),
        h(4, "<b@example.org>", "Rivers remember their old beds.", at: now.addingTimeInterval(-86_400 * 20)),
        h(5, "feed:4:1", "A café that lends umbrellas.", at: now.addingTimeInterval(-86_400 * 6 - 3_600)),
        h(6, "", "No key, never listed.", at: now),
        h(7, "<gone@example.org>", "An item nothing is known about any more, with a long first passage.", at: now.addingTimeInterval(-86_400 * 40)),
    ],
    items: [
        "<a@example.org>": record("<a@example.org>", "The quiet streets", "Maya Example", "newsletter"),
        "feed:3:9": record("feed:3:9", "Balcony gardens", "The Example Gazette", "feed article"),
        "<b@example.org>": record("<b@example.org>", "Old rivers", "Maya Example", "newsletter"),
        "feed:4:1": record("feed:4:1", "Rainy towns", "the example gazette", "feed article"),
    ],
    files: ["<a@example.org>": "Maya Example/The quiet streets 2026-12-01.md"])

@Suite struct HighlightsLibraryTests {
    @Test func oneEntryPerItemNewestFirst() {
        let e = HighlightsLibrary.entries(snapshot)
        #expect(e.map(\.key) == ["<a@example.org>", "feed:3:9", "feed:4:1", "<b@example.org>", "<gone@example.org>"])
        #expect(e[0].count == 2 && e[0].quotes == ["Walking to school rose within a year.", "Shopkeepers became lookouts."])
        #expect(e[0].file == "Maya Example/The quiet streets 2026-12-01.md" && e[1].file == nil)
        #expect(e[1].kind == .feedArticle && e[0].kind == .newsletter)
        let gone = e[4]
        #expect(gone.source == "Other" && gone.title.hasPrefix("An item nothing is known about") && gone.title.count <= 60)
    }

    @Test func bySourceGroupsCaseAndAccentsAside() {
        let groups = HighlightsLibrary.bySource(HighlightsLibrary.entries(snapshot))
        #expect(groups.map(\.title) == ["Maya Example", "The Example Gazette", "Other"])
        #expect(groups[0].entries.map(\.title) == ["The quiet streets", "Old rivers"])
        #expect(groups[1].entries.map(\.title) == ["Balcony gardens", "Rainy towns"], "“the example gazette” joins its group")
        #expect(groups[0].highlightCount == 3 && groups[1].kind == .feedArticle && groups[0].kind == .newsletter)
    }

    @Test func byDateTodayThisWeekEarlier() {
        let cal = utcCalendar
        let groups = HighlightsLibrary.byDate(HighlightsLibrary.entries(snapshot), now: now, calendar: cal)
        #expect(groups.map(\.title) == ["Today", "This week", "Earlier"])
        #expect(groups[0].entries.map(\.title) == ["The quiet streets"])
        #expect(groups[1].entries.map(\.title) == ["Balcony gardens", "Rainy towns"])
        #expect(groups[2].entries.map(\.title).first == "Old rivers")
        let midnight = cal.startOfDay(for: now)
        #expect(HighlightsLibrary.bucket(midnight, now: now, calendar: cal) == .today)
        #expect(HighlightsLibrary.bucket(midnight.addingTimeInterval(-1), now: now, calendar: cal) == .thisWeek)
        #expect(HighlightsLibrary.bucket(midnight.addingTimeInterval(-86_400 * 6), now: now, calendar: cal) == .thisWeek)
        #expect(HighlightsLibrary.bucket(midnight.addingTimeInterval(-86_400 * 6 - 1), now: now, calendar: cal) == .earlier)
        #expect(HighlightsLibrary.byDate([], now: now, calendar: cal).isEmpty)
    }

    @Test func searchFindsWordsInPassagesTitlesAndSources() {
        let e = HighlightsLibrary.entries(snapshot)
        let lookouts = HighlightsLibrary.search(e, "LOOKOUTS")
        #expect(lookouts.map(\.title) == ["The quiet streets"] && lookouts[0].matches == ["Shopkeepers became lookouts."])
        #expect(HighlightsLibrary.search(e, "cafe").map(\.title) == ["Rainy towns"], "accents aside")
        #expect(HighlightsLibrary.search(e, "gazette soil").map(\.title) == ["Balcony gardens"], "every word, anywhere in the item")
        #expect(HighlightsLibrary.search(e, "gazette rivers").isEmpty)
        let bySource = HighlightsLibrary.search(e, "maya")
        #expect(bySource.count == 2 && bySource.allSatisfy { $0.matches.isEmpty }, "a source match marks no passage")
        #expect(HighlightsLibrary.search(e, "   ").count == e.count)
        let grouped = HighlightsLibrary.groups(e, by: .source, query: "school", now: now, calendar: utcCalendar)
        #expect(grouped.map(\.title) == ["Maya Example"] && grouped[0].entries.count == 1)
    }

    @Test func dayLabel() {
        let cal = utcCalendar
        #expect(HighlightsLibrary.day(day, now: now, calendar: cal) == "1 Dec")
        #expect(HighlightsLibrary.day(day.addingTimeInterval(-86_400 * 400), now: now, calendar: cal) == "27 Oct 2025")
    }
}

// MARK: - The model and its home

@MainActor
@Suite struct HighlightsLibraryModelTests {
    func model() -> (HighlightsLibraryModel, Box) {
        let m = HighlightsLibraryModel()
        let box = Box()
        m.load = { box.loads += 1; return box.snapshot }
        m.now = { now }
        m.calendar = utcCalendar
        m.openItem = { box.opened.append($0.key) }
        m.noteURL = { $0.file.map { URL(fileURLWithPath: root + "/Highlights/" + $0) } }
        m.reveal = { box.revealed.append($0) }
        return (m, box)
    }

    final class Box {
        var snapshot = HighlightsLibraryTests.data
        var loads = 0
        var opened: [String] = []
        var revealed: [URL] = []
    }

    @Test func readsOnceUntilSomethingChanges() {
        let (m, box) = model()
        m.appear(); m.appear()
        #expect(box.loads == 1 && m.entries.count == 5 && m.subtitle == "6 highlights from 5 items")
        m.invalidate(visible: false)
        #expect(box.loads == 1)
        m.appear()
        #expect(box.loads == 2)
        m.invalidate(visible: true)
        #expect(box.loads == 3)
        #expect(m.sourceCount == 3)
    }

    @Test func groupsFollowTheToggleAndTheSearch() {
        let (m, _) = model()
        m.appear()
        #expect(m.groups.map(\.title) == ["Maya Example", "The Example Gazette", "Other"])
        m.grouping = .date
        #expect(m.groups.map(\.title) == ["Today", "This week", "Earlier"])
        m.query = "umbrellas"
        #expect(m.isSearching && m.groups.map(\.title) == ["This week"] && m.groups[0].entries[0].matches.count == 1)
    }

    @Test func openingAndShowingInFinder() {
        let (m, box) = model()
        m.appear()
        m.open("feed:3:9")
        #expect(box.opened == ["feed:3:9"] && m.selectedKey == "feed:3:9")
        m.showInFinder("feed:3:9")
        #expect(box.revealed.isEmpty && m.notice == "No note saved for “Balcony gardens” yet.")
        m.showInFinder("<a@example.org>")
        #expect(box.revealed.map(\.lastPathComponent) == ["The quiet streets 2026-12-01.md"] && m.notice == nil)
    }

    @Test func keys() {
        let (m, box) = model()
        m.appear()
        #expect(m.handle(.char("j")) && m.selectedKey == "<a@example.org>")
        m.handle(.down)
        #expect(m.selectedKey == "<b@example.org>", "rows in the order shown: by source")
        m.handle(.enter)
        #expect(box.opened == ["<b@example.org>"])
        m.query = "soil"
        #expect(m.handle(.escape) && m.query.isEmpty)
        #expect(m.handle(.escape) && m.selectedKey == nil)
        #expect(!m.handle(.escape))
    }

    @Test func theReadingListShowsItAndEscGoesBack() {
        let list = ReadingListModel()
        let box = Box()
        list.highlights.load = { box.loads += 1; return box.snapshot }
        list.showingHighlights = true
        #expect(box.loads == 1 && list.status == "6 highlights from 5 items")
        #expect(list.keyHints.map(\.1).contains("show in Finder"))
        #expect(list.handle(.escape) && !list.showingHighlights)
        #expect(list.keyHints.map(\.1) == ReadingListModel.keyHints.map(\.1))
    }

    @Test func theViewRendersOffscreen() {
        let (m, _) = model()
        m.appear()
        for grouping in HighlightsGrouping.allCases {
            m.grouping = grouping
            for dark in [false, true] {
                let view = HighlightsLibraryView(model: m, back: {}).counterphaseTheme()
                    .environment(\.apStaticRendering, true)
                    .environment(\.colorScheme, dark ? .dark : .light)
                    .frame(width: 900, height: 700)
                #expect(ImageRenderer(content: view).cgImage != nil)
            }
        }
        let empty = HighlightsLibraryModel()
        empty.appear()
        #expect(empty.subtitle == "Nothing highlighted yet" && empty.groups.isEmpty)
        #expect(ImageRenderer(content: HighlightsLibraryView(model: empty, back: {}).counterphaseTheme()
            .environment(\.apStaticRendering, true).frame(width: 600, height: 500)).cgImage != nil)
    }
}

extension HighlightsLibraryTests {
    static var data: HighlightsSnapshot { snapshot }
}

// MARK: - The store

@Suite struct HighlightStoreTests {
    @Test func recordsAndFallbacks() throws {
        let store = try CounterphaseStore.inMemory()
        let t = Int(day.timeIntervalSince1970)
        try store.db.write { db in
            try db.execute(sql: "INSERT INTO message(id, mid, account, ts, from_name, from_addr, subject, list_unsub) VALUES (7, '<n@example.org>', 'a', ?, 'Letters Weekly', 'news@letters.example.org', 'Issue 9', 1)", arguments: [t])
            try db.execute(sql: "INSERT INTO message(id, mid, account, ts, from_name, from_addr, subject) VALUES (8, '<p@example.org>', 'a', ?, '', 'sam@example.org', 'Hello')", arguments: [t])
            try db.execute(sql: "INSERT INTO feed(id, url, title, kind, added) VALUES (3, 'https://gazette.example.org/feed', 'The Example Gazette', 'blog', ?)", arguments: [t])
            try db.execute(sql: "INSERT INTO feed_item(id, feed_id, guid, title, link, author, published, text, fetched) VALUES (9, 3, 'g9', 'Balcony gardens', 'https://gazette.example.org/b', 'Example Writer', ?, 'Soil first.', ?)", arguments: [t, t])
        }
        for (i, key) in ["<n@example.org>", "<p@example.org>", "feed:3:9", "<kept@example.org>", "<unknown@example.org>"].enumerated() {
            try store.addHighlight(mid: key, start: 0, length: 4, text: "Text \(i)", now: t + i)
        }
        try store.saveHighlightItem(record("<kept@example.org>", "Kept title", "Kept source", "mail"), now: t)
        try store.recordAutoHighlights(item: "<n@example.org>", file: "Issue 9 2026-12-01.md", now: t)
        try store.recordAutoHighlights(item: "<n@example.org>", file: "Letters Weekly/Issue 9 2026-12-01.md", now: t + 5)

        let snap = HighlightsSnapshot.read(store)
        #expect(snap.highlights.count == 5 && snap.highlights.first?.mid == "<unknown@example.org>", "newest first")
        #expect(snap.items["<n@example.org>"]?.kind == "newsletter" && snap.items["<n@example.org>"]?.source == "Letters Weekly")
        #expect(snap.items["<n@example.org>"]?.mailID == 7)
        #expect(snap.items["<p@example.org>"]?.kind == "mail" && snap.items["<p@example.org>"]?.source == "sam@example.org")
        #expect(snap.items["feed:3:9"]?.source == "The Example Gazette" && snap.items["feed:3:9"]?.author == "Example Writer")
        #expect(snap.items["feed:3:9"]?.kind == "feed article" && snap.items["feed:3:9"]?.url == "https://gazette.example.org/b")
        #expect(snap.items["<kept@example.org>"]?.title == "Kept title")
        #expect(snap.items["<unknown@example.org>"] == nil)
        #expect(snap.files == ["<n@example.org>": "Letters Weekly/Issue 9 2026-12-01.md"], "the latest note")
        #expect(try store.highlightItemText(key: "feed:3:9") == "Soil first.")
        #expect(try store.highlightItemFromSources(key: "<kept@example.org>") == nil)

        // A record is refreshed, not duplicated.
        try store.saveHighlightItem(record("<kept@example.org>", "New title", "Kept source", "mail"), now: t + 1)
        #expect(try store.highlightItems(keys: ["<kept@example.org>"])["<kept@example.org>"]?.title == "New title")
    }
}
