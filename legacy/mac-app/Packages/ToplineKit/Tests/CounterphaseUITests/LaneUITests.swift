// Rules revision 2 on screen: the Worth reading section (budgeted, out of every count), "Not sure" with the evidence on
// hover, one teach path with the list scope, the Brief's closing line, and a snapshot of the Mail list. Synthetic mail.

import Foundation
import Testing
import SwiftUI
import AppKit
import GRDB
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseUI

enum LaneFixtures {
    static let now = Timestamp(MailFixtures.now.timeIntervalSince1970)

    static func reading(_ id: Int64, _ from: String, _ addr: String, _ subject: String, hoursAgo: Int, topic: String,
                        unread: Bool = true) -> MailItem {
        MailItem(id: id, account: "Gmail", from: from, addr: addr, subject: subject, ts: now - hoursAgo * 3600, unread: unread,
                 category: .newsletter, kind: .content, matters: false, why: "Newsletter you usually open · " + topic,
                 summary: "", tier: .held, lane: .worthReading, confidence: .medium,
                 evidence: ["Sent to a mailing list (List-Id \(addr.split(separator: "@").last ?? ""))"], bulk: true)
    }

    /// Six writers (one twice), so the budget shows five, one per sender.
    static let readingItems: [MailItem] = [
        reading(201, "Ada Writer", "ada@writer.example.org", "Essay 5: reply and tell me what you think", hoursAgo: 3, topic: "gardens"),
        reading(202, "Ada Writer", "ada@writer.example.org", "Essay 4: on small gardens", hoursAgo: 30, topic: "gardens"),
        reading(203, "The Long Read", "editor@longread.example.com", "Why rivers move", hoursAgo: 5, topic: "rivers, maps"),
        reading(204, "Field Notes", "notes@fieldnotes.example.net", "Twelve birds in a city park", hoursAgo: 8, topic: "birds",
                unread: false),
        reading(205, "Carl Column", "carl@columns.example.com", "An update on the vote", hoursAgo: 20, topic: "politics"),
        reading(206, "Kitchen Letters", "hello@kitchen.example.org", "Soup, three ways", hoursAgo: 40, topic: "cooking"),
        reading(207, "Maps Weekly", "maps@weekly.example.net", "The oldest map in the library", hoursAgo: 50, topic: "maps"),
    ]

    /// A mail the rules put in front of you without being sure.
    static let unsure = MailItem(id: 210, account: "iCloud", from: "Tom Baker", addr: "tom.baker@example.com",
                                 subject: "Quick question about the shared drive", ts: now - 2 * 3600, category: .other, kind: .people,
                                 matters: true, why: "Waiting for your reply", needs: .reply, tier: .new, lane: .needsYou,
                                 confidence: .low, evidence: ["Only the model says it needs you", "First mail from this sender"])

    static var items: [MailItem] { MailFixtures.items + readingItems + [unsure] }
}

@MainActor @Suite struct WorthReadingFeedTests {
    @Test func budgetedOnePerSenderAndOutOfTheCounts() {
        let rows = MailFeed.build(items: LaneFixtures.items, expanded: [])
        let head = rows.firstIndex { $0.id == "h:reading" }
        #expect(head != nil)
        let shown = rows.compactMap { r -> MailItem? in
            guard case .compact(let i, _, _, _) = r.kind, i.lane == .worthReading, r.id == "i:\(i.id)" else { return nil }
            return i
        }
        #expect(shown.map(\.id) == [201, 203, 204, 205, 206], "latest five, one per sender, newest first")
        // Out of the badge: never in Still to do, never counted as needing you.
        let todo = rows.first { $0.id == "g:todo" }?.group?.items ?? []
        #expect(!todo.contains { $0.lane == .worthReading })
        #expect(!MailPresentation.needCount(LaneFixtures.items).isEmpty)
        #expect(MailPresentation.needCount(LaneFixtures.readingItems).isEmpty)
        // The rest wait under Held back, and the held count leaves out what Worth reading shows.
        let newsletters = rows.first { $0.id == "g:newsletter" }?.group?.items.map(\.id) ?? []
        #expect(newsletters.contains(202) && newsletters.contains(207) && !newsletters.contains(201))
        // Placed after the needs-you sections, before Held back.
        let held = rows.firstIndex { $0.id == "h:rest" }!
        let new = rows.firstIndex { $0.id == "h:new" }!
        #expect(new < head! && head! < held)
    }

    @Test func expiresAfterAWeek() {
        var old = LaneFixtures.readingItems[0]
        old.ts = LaneFixtures.now - 8 * 86_400
        old.tier = .heldOld
        #expect(MailFeed.worthReading([old]).isEmpty)
        #expect(!old.isWorthReading)
    }

    @Test func notSureShowsTheEvidenceOnHover() {
        let u = LaneFixtures.unsure
        #expect(MailPresentation.displayWhy(u) == "Not sure · Waiting for your reply")
        #expect(MailPresentation.whyHelp(u).contains("Only the model says it needs you"))
        #expect(MailPresentation.rowLine(for: u, showWhy: true).text == "Not sure · Waiting for your reply")
        #expect(u.why == "Waiting for your reply", "the stored why is unchanged, so Still to do still sees a request")
        #expect(Freshness.isRequest(why: u.why, replied: false))
        var sure = u
        sure.confidence = .medium
        #expect(MailPresentation.displayWhy(sure) == "Waiting for your reply")
        #expect(MailPresentation.tierBadge(LaneFixtures.readingItems[0]) == "Worth reading")
        #expect(WhySignals.signals(for: u, reasons: []).contains("only the model says it needs you"))
    }

    @Test func briefDoesNotCountSnoozedWorthReadingMail() throws {
        let visible = try #require(LaneFixtures.readingItems.first)
        var snoozed = visible
        snoozed.later = LaneFixtures.now + 3600
        let before = BriefContent.compute(BriefInputs(mail: [visible]), now: LaneFixtures.now, timeZone: .gmt)
        let after = BriefContent.compute(BriefInputs(mail: [snoozed]), now: LaneFixtures.now, timeZone: .gmt)
        #expect(before.worthReading == 1)
        #expect(after.worthReading == 0 && after.heldMail == 0)
    }

    @Test func briefNamesWorthReadingAndLeavesItOutOfHeldBack() {
        let c = BriefContent.compute(BriefInputs(mail: LaneFixtures.items), now: LaneFixtures.now, timeZone: .gmt)
        #expect(c.worthReading == 5)
        #expect(!c.mail.contains { $0.lane == .worthReading })
        let line = BriefText.closing(heldMail: c.heldMail, heldReminders: 0, worthReading: c.worthReading)
        #expect(line.hasPrefix("That's everything. 5 worth reading in Mail."))
        #expect(BriefText.closing(heldMail: 2, heldReminders: 0, worthReading: 0) == BriefText.closing(heldMail: 2, heldReminders: 0))
    }
}

@MainActor @Suite struct LaneFeedbackTests {
    @Test func bulkMailMarksTheWholeListAndOffersItsScopes() async throws {
        let sink = PreviewMailFeedback()
        let m = MailViewModel(items: LaneFixtures.items, actions: PreviewMailActions(), clock: MailFixtures.clock)
        m.feedbackSink = sink
        let issue = LaneFixtures.readingItems[0]
        m.giveFeedback(.down, on: issue)
        #expect(m.feedbackPrompt?.scope == .list && m.feedbackPrompt?.choices == [.item, .list, .kind])
        #expect(m.status.contains("future issues from this list"))
        #expect(m.handle(.char("1")), "1 narrows it to just this")
        await m.pending?.value
        #expect(await sink.applied.map(\.scope) == [.list, .item])
        #expect(await sink.undone.map(\.scope) == [.list])
    }

    @Test func theReadersPillsTakeTheSamePath() async throws {
        let sink = PreviewMailFeedback()
        let actions = PreviewMailActions()
        let m = MailViewModel(items: LaneFixtures.items, actions: actions, clock: MailFixtures.clock)
        m.feedbackSink = sink
        let person = MailFixtures.items[0]
        m.perform(.teachNotMatters, on: person)
        #expect(m.feedbackPrompt?.direction == .down && m.feedbackPrompt?.choices == [.item, .sender, .kind])
        await m.pending?.value
        #expect(await sink.applied.map(\.scope) == [.item])
        m.dismissFeedbackPrompt()
        m.perform(.teachMatters, on: LaneFixtures.readingItems[2])
        await m.pending?.value
        #expect(await sink.applied.map(\.direction) == [.down, .up])
        #expect(await sink.applied.last?.scope == .list)
    }

    @Test func theListScopeIsStoredUnderTheListKeyAndUndone() async throws {
        let store = try CounterphaseStore.inMemory()
        try await store.db.write { db in
            try db.execute(sql: "INSERT INTO message(id, mid, account, ts, from_addr) VALUES (1, 'a@example.org', 'acct', 0, 'ada@writer.example.org')")
            try db.execute(sql: "INSERT INTO message(id, mid, account, ts, from_addr) VALUES (2, 'b@example.org', 'acct', 0, 'jo@example.com')")
            try db.execute(sql: """
                INSERT INTO decision(msg_id, category, score, bucket, detail, matters, why, updated) VALUES
                (1, 'newsletter', 0.1, 'cancelled', '{"skey":"ada@writer.example.org","listKey":"list:acct|ada.writer.example.org","bulkStrong":true}', 0, '', 0),
                (2, 'other', 0.5, 'unsorted', '{"skey":"jo@example.com"}', 0, '', 0)
                """)
        }
        let sink = StoreMailFeedback(store: store, clock: { MailFixtures.now })
        var issue = LaneFixtures.readingItems[0]
        issue.id = 1
        let r = try await sink.apply(.down, scope: .list, to: issue)
        #expect(r.sender == "list:acct|ada.writer.example.org")
        let teaching = try RuntimeStore(store).teachingEvents()
        #expect(teaching.last?.sender == "list:acct|ada.writer.example.org", "the list key survives, not the sender's")
        let (_, nudges) = Pipeline.teaching(teaching)
        #expect((nudges["list:acct|ada.writer.example.org"] ?? 0) < 0)
        try await sink.undo(r)
        let (_, after) = Pipeline.teaching(try RuntimeStore(store).teachingEvents())
        #expect(after["list:acct|ada.writer.example.org"] == nil)
        // No List-Id: the sender key stands in.
        let plain = try await sink.apply(.up, scope: .list, to: MailItem(id: 2, from: "Jo", addr: "jo@example.com", subject: "S", ts: 0))
        #expect(plain.sender == "jo@example.com")
    }

    @Test func kindWeightLiftsBulkToWorthReadingOnly() {
        let held = MailItem(id: 1, from: "A", subject: "S", ts: LaneFixtures.now - 600, category: .newsletter, tier: .held, bulk: true)
        let up = KindWeights.apply(1, to: held, now: LaneFixtures.now)
        #expect(up.lane == .worthReading && !up.matters)
        var person = held
        person.bulk = false
        #expect(KindWeights.apply(1, to: person, now: LaneFixtures.now).lane == .needsYou)
    }
}

/// The Mail list with the Worth reading section, light and dark. Always renders; writes PNGs only when
/// COUNTERPHASE_SNAPSHOTS names a folder.
@MainActor @Suite struct WorthReadingSnapshotTests {
    @Test(arguments: [ColorScheme.light, .dark])
    func mailList(_ scheme: ColorScheme) throws {
        let actions = PreviewMailActions()
        let mail = MailViewModel(items: LaneFixtures.items, actions: actions, clock: MailFixtures.clock, body: { MailFixtures.body($0) })
        let m = ShellModel(tab: .mail, sideOpen: false, mail: mail, brief: BriefFixtures.model(mailActions: actions))
        m.mail.select("i:201")
        let view = ShellView(model: m)
            .counterphaseTheme()
            .environment(\.colorScheme, scheme)
            .environment(\.apStaticRendering, true)
            .frame(width: 1320, height: 2300)
        let renderer = ImageRenderer(content: view)
        renderer.scale = 2
        let image = try #require(renderer.cgImage)
        #expect(image.width == 2640)
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_SNAPSHOTS"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("lanes-mail-\(scheme == .dark ? "dark" : "light").png"))
    }
}
