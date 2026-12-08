import Testing
import Foundation
import CounterphaseCore
@testable import CounterphaseUI

@Suite struct MailFeedTests {
    let items = MailFixtures.items

    private func ids(_ rows: [MailRow]) -> [String] { rows.map(\.id) }

    @Test func hierarchyFollowsThePrototype() {
        let rows = MailFeed.build(items: items, expanded: [])
        #expect(ids(rows) == [
            "g:todo",
            "h:new", "i:1", "i:4", "i:5", "g:newmore",
            "h:recent", "i:2", "i:8", "i:9", "i:10", "i:11", "g:recentmore",
            "g:earlier",
            "h:rest", "g:newsletter", "g:notification", "g:promotion", "g:receipt", "g:delivery", "g:other", "g:older", "g:later",
        ])
    }

    @Test func groupLinesCarryTheRightSummaries() throws {
        let rows = MailFeed.build(items: items, expanded: [])
        let g = Dictionary(uniqueKeysWithValues: rows.compactMap { r in r.group.map { ($0.cat, $0) } })
        // Still to do: open requests and pins, any tier.
        #expect(try #require(g["todo"]).items.map(\.id) == [1, 6, 2, 3, 14])
        #expect(g["todo"]?.peek == "", "the line stays short; the explanation is on hover")
        #expect(g["todo"]?.showsCount == true)
        #expect(g["newmore"]?.label == "2 more new")
        #expect(g["newmore"]?.showsCount == false)
        #expect(g["newmore"]?.peek == "1 need you")
        #expect(g["recentmore"]?.label == "Show 2 more")
        #expect(g["earlier"]?.peek == "1 open request", "R2-A explainer")
        #expect(g["newsletter"]?.peek == "The Weekly Ledger, Field Notes, Design Digest, Tech Briefing")
        #expect(g["newsletter"]?.fresh == true)
        #expect(g["older"]?.label == "Older than a week")
        #expect(g["later"]?.items.map(\.id) == [50])
        #expect(g["other"]?.fresh == false)
    }

    @Test func recentRowsShowTheWhyAndStandAlone() {
        let rows = MailFeed.build(items: items, expanded: [])
        guard case .compact(_, let why, let solo, let att) = rows.first(where: { $0.id == "i:2" })?.kind else {
            Issue.record("Recent row missing"); return
        }
        #expect(why && solo && att == .none)
    }

    @Test func openGroupsListTheirMailAttached() {
        let rows = MailFeed.build(items: items, expanded: ["newsletter", "todo"])
        let todo = rows.filter { $0.id.hasPrefix("i:todo:") }
        #expect(todo.count == 5)
        if case .compact(_, let why, _, let att) = todo.last!.kind { #expect(why && att == .last) }
        let news = rows.filter { $0.id.hasPrefix("i:newsletter:") }
        #expect(news.count == 4)
        if case .compact(_, let why, _, _) = news.first!.kind { #expect(!why) }
        #expect(Set(rows.map(\.id)).count == rows.count, "row ids are unique even when a mail shows twice")
    }

    @Test func emptyInboxSaysSo() {
        let rows = MailFeed.build(items: [], expanded: [])
        #expect(rows.count == 1)
        #expect(rows[0].kind == .head(.new, empty: "The inbox is empty, or nothing has been fetched yet."))
        let quiet = MailFeed.build(items: items.filter { $0.tier != .new }, expanded: [])
        #expect(quiet.first { $0.id == "h:new" }?.kind == .head(.new, empty: "Nothing new needs you."))
    }

    @Test func noAccountSaysWhereToAddOne() {
        let rows = MailFeed.build(items: [], expanded: [], noAccount: true)
        #expect(rows.count == 1 && rows[0].kind == .head(.new, empty: MailFeed.noAccountNote))
        #expect(MailFeed.noAccountNote.contains("Settings → Accounts"))
    }

    @Test func frozenTierKeepsAnOpenedMailInPlace() {
        var changed = items
        let n = changed.firstIndex { $0.id == 4 }!
        changed[n].unread = false
        changed[n].tier = .recent
        let moved = MailFeed.build(items: changed, expanded: [])
        #expect(!ids(moved).contains("i:4") || ids(moved).firstIndex(of: "i:4")! > ids(moved).firstIndex(of: "h:recent")!)
        let kept = MailFeed.build(items: changed, expanded: [], frozen: [4: .new])
        #expect(Array(ids(kept)[1...4]) == ["h:new", "i:1", "i:4", "i:5"])
    }
}

@Suite struct MailPresentationTests {
    @Test func initialsAndHueMatchThePrototype() {
        #expect(MailPresentation.initials("Grace Okafor") == "GO")
        #expect(MailPresentation.initials("Paper & Ink") == "PI")
        #expect(MailPresentation.initials("élodie") == "É")
        #expect(MailPresentation.initials("!!!") == "?")
        // JS: let h = 0; for (const ch of "Ana") h = (h * 31 + ch.codePointAt(0)) % 360
        #expect(MailPresentation.hue("Ana") == ((((0 * 31 + 65) % 360) * 31 + 110) % 360 * 31 + 97) % 360)
    }

    @Test func categoryLabelsFollowTheWhy() {
        func item(_ why: String, pinned: Bool = false, kind: ItemKind = .people) -> MailItem {
            MailItem(id: 1, from: "A", subject: "S", ts: 0, pinned: pinned, kind: kind, why: why)
        }
        #expect(MailPresentation.categoryLabel(item("Waiting for your reply · X")) == "reply")
        #expect(MailPresentation.categoryLabel(item("Asks you to act · X")) == "to do")
        #expect(MailPresentation.categoryLabel(item("Family · school")) == "school")
        #expect(MailPresentation.categoryLabel(item("Favourite writer · cities")) == "writer")
        #expect(MailPresentation.categoryLabel(item("anything", pinned: true)) == "pinned")
        #expect(MailPresentation.categoryLabel(item("", kind: .shopping)) == "shopping")
        #expect(MailPresentation.chipHue("reply") == .coral)
        #expect(MailPresentation.chipHue("unknown") == .grey)
    }

    @Test func fileTags() {
        #expect(MailPresentation.fileTag([]) == nil)
        #expect(MailPresentation.fileTag(["a.PDF"]) == "PDF")
        #expect(MailPresentation.fileTag(["a.jpg", "b.jpg", "c.jpg"]) == "image +2")
        #expect(MailPresentation.fileTag(["invite.ics"]) == "invite")
        #expect(MailPresentation.fileTag(["x.zip"]) == "file")
    }

    @Test func clockFormats() {
        let clock = MailFixtures.clock
        let now = Int(MailFixtures.now.timeIntervalSince1970)
        #expect(clock.short(now - 3600) == "09:30")
        #expect(clock.short(now - 3 * 86400) == "28 Nov")
        #expect(clock.short(now - 400 * 86400) == "27 Oct 2025")
        #expect(clock.long(now) == "Tue 1 Dec 2026, 10:30")
        // Later: this evening 18:00, tomorrow 08:00, Saturday 09:00, Monday 08:00.
        #expect(clock.later(1) - now == Int(7.5 * 3600))
        #expect(clock.later(2) - now == Int(21.5 * 3600))
        #expect(clock.later(3) - now == 4 * 86400 - Int(1.5 * 3600))
        #expect(clock.later(4) - now == 6 * 86400 - Int(2.5 * 3600))
    }
}
