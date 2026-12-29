// Held back since you last looked (owner, 4 December 2026): a quiet count on Mail and the Brief of the mail Counterphase
// held back since you last looked. Counting (only the Held back kinds, after the watermark, still there), the watermark
// (first launch, the header's one-second debounce, opened groups, the cue, bulk actions; never the Brief), the marks,
// and the words (kinds, the person clause, time words, 99+, nothing at 0). Synthetic data only; no windows.

import Testing
import Foundation
import CounterphaseCore
import CounterphaseMail
@testable import CounterphaseUI

@MainActor @Suite struct HeldCueTests {
    nonisolated static var stamp: Timestamp { Timestamp(MailFixtures.now.timeIntervalSince1970) }
    /// The watermark the tests start from: two hours before the fixtures' now.
    static var mark: Date { MailFixtures.now.addingTimeInterval(-7200) }

    static func held(_ id: Int64, _ category: MailCategory, ago minutes: Int, person: Bool = false) -> MailItem {
        MailItem(id: id, mid: "<h\(id)@example.test>", account: "icloud", from: "Sender \(id)", addr: "s\(id)@example.test",
                 subject: "Message \(id)", ts: stamp - minutes * 60, category: category,
                 kind: person ? .people : (category == .newsletter ? .content : .notification), tier: .held,
                 bulk: !person && category == .newsletter)
    }

    /// Four newsletters, two notifications and one other from a person after the mark; one of each before it.
    static var items: [MailItem] {
        [
            MailItem(id: 1, from: "Pat Example", subject: "A question", ts: stamp - 600, matters: true, needs: .reply, tier: .new),
            held(11, .newsletter, ago: 10), held(12, .newsletter, ago: 20), held(13, .newsletter, ago: 30), held(14, .newsletter, ago: 40),
            held(21, .notification, ago: 15), held(22, .notification, ago: 25),
            held(31, .other, ago: 50, person: true),
            held(91, .newsletter, ago: 300), held(92, .notification, ago: 400),
        ]
    }

    static func model(_ items: [MailItem] = items, actions: any MailActions = HeldBulkTests.Fake()) -> MailViewModel {
        let m = MailViewModel(items: items, actions: actions, clock: MailFixtures.clock)
        m.bulkNoticeSeconds = 60
        m.heldCue.now = { MailFixtures.now }
        m.heldCue.reset(to: mark)
        return m
    }

    // MARK: Counting

    @Test func countsHeldMailAfterTheWatermark() {
        let cue = HeldCue.compute(items: Self.items, since: Self.mark)
        #expect(cue.count == 7)
        #expect(Set(cue.ids) == [11, 12, 13, 14, 21, 22, 31])
        #expect(cue.ids.first == 11)                       // newest first
        #expect(cue.kinds == [HeldCue.Kind(category: .newsletter, count: 4), HeldCue.Kind(category: .notification, count: 2),
                              HeldCue.Kind(category: .other, count: 1)])
        #expect(cue.people == 1)
    }

    @Test func leavesOutLaterJunkHandledAndOtherSections() {
        var items = Self.items
        func change(_ id: Int64, _ edit: (inout MailItem) -> Void) { edit(&items[items.firstIndex { $0.id == id }!]) }
        change(11) { $0.later = Self.stamp + 3600 }             // Later: the user put it there
        change(12) { $0.folder = "Junk" }                       // Junk
        change(13) { $0.replied = true }                        // handled
        change(14) { $0.pinned = true }
        change(21) { $0.todo = true }
        change(22) { $0.tier = .new; $0.matters = true }        // not held back
        let cue = HeldCue.compute(items: items, since: Self.mark)
        #expect(cue.ids == [31])
    }

    @Test func worthReadingIsNotHeldBack() {
        var items = Self.items
        items[items.firstIndex { $0.id == 11 }!].lane = .worthReading
        let cue = HeldCue.compute(items: items, since: Self.mark)
        #expect(!cue.ids.contains(11))
        #expect(cue.count == 6)
    }

    @Test func archivedAndHiddenMailLeaveTheCount() async {
        let m = Self.model()
        #expect(m.heldCue.cue.count == 7)
        m.update(items: Self.items.filter { $0.id != 21 })      // archived elsewhere
        #expect(m.heldCue.cue.count == 6)
        m.heldCue.reset(to: Self.mark)
        m.hideGroup("newsletter")
        await m.pending?.value
        #expect(m.heldCue.cue.count == 0)                      // Hide also counts as having looked
        #expect(!m.items.contains { $0.id == 11 })
    }

    @Test func liveArrivalsRaiseTheCount() {
        let m = Self.model()
        m.update(items: Self.items + [Self.held(15, .newsletter, ago: 1)])
        #expect(m.heldCue.cue.count == 8)
        #expect(m.heldCue.cue.ids.first == 15)
    }

    // MARK: Watermark

    @Test func firstLaunchStartsAtNowAndIsKept() throws {
        let suite = "counterphase.tests.heldcue.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let now = MailFixtures.now
        let first = HeldCueModel(now: { now })
        first.use(defaults)
        #expect(first.seenAt == now)
        #expect(defaults.object(forKey: HeldCueModel.key) as? Date == now)

        let m = MailViewModel(items: Self.items, actions: HeldBulkTests.Fake(), clock: MailFixtures.clock)
        m.heldCue.now = { now }
        m.heldCue.use(defaults)
        #expect(m.heldCue.cue.count == 0)                      // never "2,300 held back" on a first launch

        defaults.set(Self.mark, forKey: HeldCueModel.key)
        let later = HeldCueModel(now: { now.addingTimeInterval(3600) })
        later.use(defaults)
        #expect(later.seenAt == Self.mark)                     // read back, not reset
    }

    @Test func aFastScrollPastDoesNotCount() async {
        let m = Self.model()
        m.heldCue.pause = { _ in try await Task.sleep(for: .seconds(30)) }
        m.heldCue.headerVisible(true)
        #expect(m.heldCue.headerOnScreen)
        let task = m.heldCue.pendingSeen
        m.heldCue.headerVisible(false)
        await task?.value
        #expect(m.heldCue.seenAt == Self.mark)
        #expect(m.heldCue.cue.count == 7)
    }

    @Test func theHeaderOnScreenForASecondCounts() async {
        let m = Self.model()
        m.heldCue.pause = { _ in }
        m.heldCue.headerVisible(true)
        await m.heldCue.pendingSeen?.value
        #expect(m.heldCue.seenAt == MailFixtures.now)
        #expect(m.heldCue.cue.count == 0)
        #expect(m.heldCue.marked.count == 7)                   // still marked, so you can see which were new
        #expect(m.heldCue.seenDelay == 1)
    }

    @Test func openingAHeldGroupCountsButNotOtherGroups() {
        let m = Self.model()
        m.toggleGroup("todo", open: true)
        #expect(m.heldCue.cue.count == 7)
        m.toggleGroup("notification", open: true)
        #expect(m.heldCue.cue.count == 0)
        #expect(m.heldCue.marked == [11, 12, 13, 14, 21, 22, 31])
    }

    @Test func archiveAllCounts() async {
        let m = Self.model()
        m.beginArchiveAll("notification")
        #expect(m.heldCue.cue.count == 7)                      // asking is not yet looking
        m.confirmArchiveAll()
        #expect(m.heldCue.cue.count == 0)
        await m.pending?.value
    }

    @Test func theCueOpensTheGroupsWithNewMailAndScrolls() {
        let m = Self.model([Self.held(11, .newsletter, ago: 10), Self.held(41, .receipt, ago: 300)])
        m.showHeldBack()
        #expect(m.expanded.contains("newsletter"))
        #expect(!m.expanded.contains("receipt"))               // nothing new there
        #expect(m.heldCue.cue.count == 0)
        #expect(m.heldCue.scrollPending)
        #expect(m.heldCue.scrollRequest == 1)
        m.heldCue.scrolled()
        #expect(!m.heldCue.scrollPending)
    }

    @Test func theBriefNeverMovesTheWatermark() {
        let actions = HeldBulkTests.Fake()
        let mail = Self.model(actions: actions)
        let brief = BriefFixtures.model(mailActions: actions, inputs: BriefInputs(mail: mail.storeItems))
        let shell = ShellModel(tab: .brief, sideOpen: false, mail: mail, brief: brief)
        #expect(brief.heldCue === mail.heldCue)
        brief.noteVisit()
        brief.refresh()
        shell.select(.brief)
        #expect(mail.heldCue.seenAt == Self.mark)
        #expect(mail.heldCue.cue.count == 7)
        // Its line's click opens Mail at Held back, which does count.
        shell.go(.heldBack)
        #expect(shell.tab == .mail)
        #expect(mail.heldCue.cue.count == 0)
        #expect(mail.heldCue.scrollPending)
    }

    // MARK: Marks

    @Test func marksStayUntilYouLeaveMailOrNewerMailIsSeen() {
        let m = Self.model()
        m.heldCue.advance()
        #expect(m.heldCue.highlighted.count == 7)
        let g = m.rows.compactMap(\.group).first { $0.cat == "newsletter" }!
        #expect(m.heldCue.newCount(in: g, highlighted: m.heldCue.highlighted) == 4)
        m.heldCue.advance()                                    // a move with nothing new keeps the marks
        #expect(m.heldCue.marked.count == 7)
        m.heldCue.now = { MailFixtures.now.addingTimeInterval(600) }
        m.update(items: Self.items + [Self.held(16, .newsletter, ago: -5)])
        #expect(m.heldCue.highlighted.count == 8)
        m.heldCue.advance()                                    // the next move past new mail replaces them
        #expect(m.heldCue.marked == [16])
        m.heldCue.leftMail()
        #expect(m.heldCue.marked.isEmpty)
        #expect(!m.heldCue.headerOnScreen)
    }

    // MARK: Words

    @Test func theHoverSentence() {
        let cue = HeldCue.compute(items: Self.items, since: Self.mark)
        #expect(cue.help == "7 arrived since you last looked: 4 newsletters, 2 notifications, 1 other. Counterphase thinks they can wait. One is from a person.")
        #expect(cue.label == "7 held back")
        #expect(cue.accessibilityLabel == "7 new held back, Show")

        let one = HeldCue.compute(items: [Self.held(11, .newsletter, ago: 10)], since: Self.mark)
        #expect(one.help == "1 arrived since you last looked: a newsletter. Counterphase thinks it can wait.")
        #expect(one.kindsTail == "a newsletter")
        #expect(one.peopleTail == nil)

        let person = HeldCue.compute(items: [Self.held(31, .other, ago: 10, person: true)], since: Self.mark)
        #expect(person.peopleSentence == "It is from a person.")
        #expect(person.peopleTail == "1 from a person")
    }

    @Test func theBriefLine() {
        let cue = HeldCue.compute(items: Self.items, since: Self.mark)
        #expect(cue.briefLead(since: "since this morning") == "Also held back · 7 since this morning")
        #expect(cue.kindsTail == "mostly newsletters")
        #expect(cue.peopleTail == "1 from a person")

        let even = HeldCue.compute(items: [Self.held(11, .newsletter, ago: 10), Self.held(21, .notification, ago: 20)], since: Self.mark)
        #expect(even.kindsTail == "newsletters and notifications")
        let three = HeldCue.compute(items: [Self.held(11, .newsletter, ago: 10), Self.held(21, .notification, ago: 20),
                                           Self.held(41, .receipt, ago: 30)], since: Self.mark)
        #expect(three.kindsTail == "newsletters, notifications and more")
        let same = HeldCue.compute(items: [Self.held(41, .receipt, ago: 10), Self.held(42, .receipt, ago: 20)], since: Self.mark)
        #expect(same.kindsTail == "all receipts")
        let people = HeldCue.compute(items: [Self.held(31, .other, ago: 10, person: true), Self.held(32, .other, ago: 20, person: true),
                                            Self.held(11, .newsletter, ago: 30)], since: Self.mark)
        #expect(people.peopleTail == "2 from people")
        #expect(people.peopleSentence == "2 are from people.")
    }

    @Test func aboveNinetyNine() {
        let many = (1...120).map { Self.held(Int64(1000 + $0), .promotion, ago: $0 % 100) }
        let cue = HeldCue.compute(items: many, since: Self.mark)
        #expect(cue.count == 120)
        #expect(cue.label == "99+ held back")
        #expect(cue.accessibilityLabel == "99+ new held back, Show")
        #expect(cue.briefLead(since: "since 14:10").hasPrefix("Also held back · 99+ since"))
    }

    @Test func zeroShowsNothing() {
        let cue = HeldCue.compute(items: Self.items, since: MailFixtures.now)
        #expect(cue.count == 0)
        #expect(!cue.shows)
        #expect(cue.label == nil)
        #expect(cue.help.isEmpty)
        #expect(HeldCue.none.label == nil)
    }

    @Test func timeWords() {
        let cal = MailFixtures.clock.calendar
        func at(_ day: Int, _ hour: Int, _ minute: Int = 0) -> Date {
            cal.date(from: DateComponents(year: 2026, month: 12, day: day, hour: hour, minute: minute))!
        }
        let now = at(4, 16)                                    // Friday 4 December, 16:00
        #expect(HeldCue.since(at(4, 7, 45), now: now, calendar: cal) == "since this morning")
        #expect(HeldCue.since(at(4, 14, 10), now: now, calendar: cal) == "since 14:10")
        #expect(HeldCue.since(at(3, 21), now: now, calendar: cal) == "since yesterday")
        #expect(HeldCue.since(at(1, 9), now: now, calendar: cal) == "since Tuesday")
        #expect(HeldCue.since(at(20, 9).addingTimeInterval(-30 * 86400), now: now, calendar: cal) == "since 20 November")
    }
}
