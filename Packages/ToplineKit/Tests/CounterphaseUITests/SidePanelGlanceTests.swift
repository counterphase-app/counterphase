// The Brief vs the side panel (4 December 2026): the first look that moves the top bar's chips into glance sections
// (settings untouched), the one-time "moved" line, "Add a section…" and Hide with Undo, the day rows on the Brief
// (parcels, your flight, a countdown on its day), and snapshots of the side panel with its glances, light and dark.
// Synthetic values only; nothing opens a window.

import Testing
import Foundation
import SwiftUI
import AppKit
import CounterphaseCore
@testable import CounterphaseUI

@MainActor @Suite struct SidePanelGlanceTests {
    static let chips: [BriefChipSpec] = [
        BriefChipSpec(.clock), BriefChipSpec(.worldClock, zone: "Asia/Hong_Kong"), BriefChipSpec(.worldClock, zone: "America/New_York"),
        BriefChipSpec(.weather, place: "Testville"), BriefChipSpec(.currency, from: "GBP", to: "CHF"),
        BriefChipSpec(.flight, date: "2026-12-20", flight: "BA117"),
    ]

    // MARK: First look (migration)

    @Test func sectionsWithYourChipsOpenAtTheTopTheRestWait() {
        let old = ExtrasPreferences(met: ExtrasSection.allCases.filter { $0.glance == nil })
        let p = old.meeting(ExtrasLegacy(glances: BriefChipPlacement.glances(Self.chips)))
        #expect(p.shows(.clocks) && p.shows(.markets) && p.shows(.trips))
        #expect(!p.shows(.weather) && !p.shows(.countdowns), "no chip there: it waits in Add a section…")
        #expect(!p.isFolded(.clocks) && !p.isFolded(.markets) && !p.isFolded(.trips), "open")
        #expect(Array(p.ordered.prefix(6)) == [.needsAHand, .clocks, .weather, .markets, .countdowns, .trips], "under Needs a hand, in the bar's order")
        #expect(Set(p.met) == Set(ExtrasSection.allCases))
        #expect(p.meeting(ExtrasLegacy(glances: [])) == p, "once")
    }

    @Test func yourOwnOrderFoldsAndHiddenAreKept() {
        let old = ExtrasPreferences(hidden: [.spending], folded: [.someday], order: [.notes, .tracking, .needsAHand, .someday],
                                    met: ExtrasSection.allCases.filter { $0.glance == nil })
        let p = old.meeting(ExtrasLegacy(glances: [.clocks, .trips]))
        #expect(Array(p.ordered.prefix(5)) == [.notes, .tracking, .needsAHand, .clocks, .trips], "arrivals go under Needs a hand")
        #expect(p.hidden.contains(.spending) && p.folded == [.someday])
    }

    @Test func clockOnlyStoreMovesNothing() {
        let p = ExtrasPreferences(met: ExtrasSection.allCases.filter { $0.glance == nil })
            .meeting(ExtrasLegacy(glances: BriefChipPlacement.glances([BriefChipSpec(.clock)])))
        #expect(ExtrasSection.glances.allSatisfy { !p.shows($0) }, "no new section")
        #expect(BriefChipPlacement.movedLine([BriefChipSpec(.clock)]) == nil, "no moved line")
        let fresh = ExtrasPreferences().meeting(ExtrasLegacy())
        #expect(ExtrasSection.glances.allSatisfy { !fresh.shows($0) })
    }

    @Test func storedChipsAreNotRewritten() throws {
        let json = #"{"chips":[{"kind":"clock"},{"kind":"world_clock","zone":"Asia/Tokyo"},{"kind":"weather","place":"Testville"}],"chipConsents":{},"lastWeatherPlace":"Testville","sidePanel":true,"travelOn":false,"travelModes":["drive"],"travelFromHome":false,"travelHome":""}"#
        let prefs = try JSONDecoder().decode(BriefPreferences.self, from: Data(json.utf8))
        let again = try JSONDecoder().decode(BriefPreferences.self, from: try JSONEncoder().encode(prefs))
        #expect(again.chips == prefs.chips && again.chips.count == 3)
        let keys = try #require(try JSONSerialization.jsonObject(with: JSONEncoder().encode(prefs)) as? [String: Any]).keys
        #expect(!keys.contains("dayRowsOff"), "nothing new is written until a day row is switched off")
    }

    @Test func movedLineIsToldOnceForSevenDays() {
        let now = MailFixtures.now
        #expect(SideMoveNotice.line(chips: Self.chips, shownAt: nil, done: false, now: now) == nil, "never due: a new install")
        #expect(SideMoveNotice.line(chips: Self.chips, shownAt: now, done: false, now: now) == "Your clocks, rates and flights are in the side panel now.")
        #expect(SideMoveNotice.line(chips: Self.chips, shownAt: now, done: true, now: now) == nil, "× or Show retires it")
        #expect(SideMoveNotice.line(chips: Self.chips, shownAt: now, done: false, now: now.addingTimeInterval(7 * 86_400 + 1)) == nil)
        let store = MemorySideMove()
        store.markDue(at: now)
        store.markDue(at: now.addingTimeInterval(3600))
        #expect(store.shownAt == now, "the first time counts")
    }

    @Test func showOnTheMovedLineOpensThePanelOnTheFirstSection() {
        let shell = ShellModel.fixtures()
        shell.sideOpen = false
        shell.brief.settings = BriefSettings(chips: Self.chips)
        shell.brief.settings.movedLine = "x"
        shell.extras.setShown(.clocks, false)
        shell.brief.showMovedSections()
        #expect(shell.sideOpen && shell.extras.shows(.clocks) && shell.extras.scrollTarget == .clocks)
        #expect(shell.brief.settings.movedLine == nil)
    }

    // MARK: Add a section… and Hide

    @Test func catalogueOffersEverySectionButNeedsAHand() {
        let all = ExtrasSection.catalogue.flatMap(\.sections)
        #expect(Set(all) == Set(ExtrasSection.allCases).subtracting([.needsAHand]) && all.count == ExtrasSection.allCases.count - 1)
        #expect(ExtrasSection.catalogue.map(\.title) == ["Glances", "From your mail", "Lists and notes", "Reading", "Focus and calm"])
        #expect(ExtrasSection.allCases.allSatisfy { !$0.help.isEmpty && !$0.title.isEmpty && $0.title.count <= 12 })
    }

    @Test func anEmptyGlanceOpensItsFirstItemsForm() {
        let chips = [BriefChipSpec(.clock), BriefChipSpec(.worldClock, zone: "Asia/Tokyo")]
        #expect(SectionCatalogueStep.pick(.weather, chips: chips, fromFile: false) == .firstItem(.weather))
        #expect(SectionCatalogueStep.pick(.clocks, chips: chips, fromFile: false) == .added(.clocks), "has items: just shown")
        #expect(SectionCatalogueStep.pick(.notes, chips: chips, fromFile: false) == .added(.notes), "nothing to set up")
        #expect(SectionCatalogueStep.pick(.markets, chips: chips, fromFile: true) == .added(.markets), "set in the file: no form")
    }

    @Test func addingAWorldClockFromAnEmptyPanel() {
        // Add a section… → Clocks → the city form's Add: the chip list gains one item and the section shows, open.
        let e = ExtrasModel(now: { MailFixtures.now })
        e.load(ExtrasPreferences().meeting(ExtrasLegacy()))
        #expect(!e.shows(.clocks))
        let model = BriefFixtures.model(settings: BriefSettings(chips: [BriefChipSpec(.clock)]))
        guard case .firstItem(let g) = SectionCatalogueStep.pick(.clocks, chips: model.settings.chips, fromFile: false) else {
            Issue.record("expected the form"); return
        }
        var list = model.chipFormContext.chips
        BriefChipList.add(BriefChipSpec(.worldClock, zone: "Asia/Tokyo"), to: &list)
        model.chipFormContext.commit(list, [], nil)
        e.add(ExtrasSection(glance: g))
        #expect(e.shows(.clocks) && !e.isFolded(.clocks) && e.scrollTarget == .clocks)
        #expect(BriefChipPlacement.items(.clocks, in: model.settings.chips).map(\.zone) == ["Asia/Tokyo"])
    }

    @Test func hideThenUndoOrReAddRestoresTheSection() {
        let e = ExtrasModel(now: { MailFixtures.now })
        var saved: ExtrasPreferences?
        e.savePreferences = { saved = $0 }
        e.load(ExtrasPreferences(order: [.notes, .clocks, .tracking]))
        let before = e.ordered
        e.hide(.clocks)
        #expect(!e.shows(.clocks) && e.hiddenNotice == .clocks && saved?.hidden == [.clocks])
        e.undoHide()
        #expect(e.shows(.clocks) && e.hiddenNotice == nil && e.ordered == before, "back where it was")
        e.hide(.clocks)
        e.add(.clocks)
        #expect(e.shows(.clocks) && e.hiddenNotice == nil && e.ordered == before)
    }

    // MARK: Day rows

    static let cal = MailFixtures.clock.calendar
    static let now = MailFixtures.now                              // Tuesday 1 December 2026, 10:30 in London

    static func card(_ title: String, eta: String = "", rank: Int = 3, status: String = "Shipped", late: Bool? = nil,
                     kind: String = "delivery", received: Bool = false, carrier: String = "Parcel Express") -> TrackingCard {
        let t = Tracker(key: title, merchant: "Shop", carrier: carrier, status: status, rank: rank, kind: kind, order: "", eta: eta,
                        msgId: 1, ts: Timestamp(now.timeIntervalSince1970), late: late, item: title)
        return TrackingCard(tracker: t, group: .arriving, received: received, receivedAt: nil)
    }

    @Test func parcelsTodayTomorrowLateAndOther() {
        let today = Self.card("Walking boots", eta: "2026-12-01")
        let r = BriefDayRows.parcels([today], now: Self.now, calendar: Self.cal)
        #expect(r?.title == "Walking boots arrives" && r?.time == "Today" && r?.detail == "Parcel Express")
        #expect(r?.parcels == [today] && r?.help.contains("Click to open the email.") == true)
        #expect(BriefDayRows.parcels([Self.card("Lamp", eta: "2026-12-02")], now: Self.now, calendar: Self.cal)?.time == "Tomorrow")
        #expect(BriefDayRows.parcels([Self.card("Lamp", eta: "2026-11-28", late: true)], now: Self.now, calendar: Self.cal)?.title == "Lamp is late")
        #expect(BriefDayRows.parcels([Self.card("Lamp", rank: 4, status: "Ready to collect")], now: Self.now, calendar: Self.cal)?.title == "Lamp is ready to collect")
        #expect(BriefDayRows.parcels([Self.card("Lamp", rank: 4, status: "Out for delivery")], now: Self.now, calendar: Self.cal)?.title == "Lamp is out for delivery")
        #expect(BriefDayRows.parcels([Self.card("Lamp", eta: "2026-12-05")], now: Self.now, calendar: Self.cal) == nil, "later: Tracking only")
        #expect(BriefDayRows.parcels([Self.card("Lamp", eta: "2026-12-01", received: true)], now: Self.now, calendar: Self.cal) == nil, "received leaves at once")
        #expect(BriefDayRows.parcels([Self.card("Refund", eta: "2026-12-01", kind: "return")], now: Self.now, calendar: Self.cal) == nil)
    }

    @Test func fourParcelsAreOneRow() {
        let cards = [Self.card("A", eta: "2026-12-01"), Self.card("B", eta: "2026-12-01"), Self.card("C", eta: "2026-12-01"),
                     Self.card("D", eta: "2026-12-02")]
        let r = BriefDayRows.parcels(cards, now: Self.now, calendar: Self.cal)
        #expect(r?.title == "3 parcels today, 1 tomorrow" && r?.time == "Today")
        #expect(r?.help.contains("D: arriving tomorrow") == true)
        let rows = BriefDayRows.rows(chips: [], parcels: cards, events: [], days: [:], off: [], now: Self.now, calendar: Self.cal)
        #expect(rows.map(\.kind) == [.parcels])
        #expect(BriefDayRows.parcels([Self.card("A", eta: "2026-12-02"), Self.card("B", eta: "2026-11-27", late: true)],
                                     now: Self.now, calendar: Self.cal)?.title == "1 parcel tomorrow, 1 late")
        #expect(BriefDayRows.parcels([Self.card("A", eta: "2026-12-02"), Self.card("B", eta: "2026-11-27", late: true)],
                                     now: Self.now, calendar: Self.cal)?.time == "Today", "a late parcel is today's business")
    }

    @Test func yourFlightOnItsDayOnce() {
        let today = BriefChipSpec(.flight, date: "2026-12-01", time: "14:05", flight: "TP1351")
        let tomorrow = BriefChipSpec(.flight, date: "2026-12-02", flight: "BA117")
        let r = BriefDayRows.flight(chips: [today, tomorrow], events: [], days: [:], now: Self.now, calendar: Self.cal)
        #expect(r?.title == "Flight TP 1351" || r?.title == "Flight TP1351")
        #expect(r?.time == "14:05" && r?.detail.hasPrefix("in ") == true)
        #expect(BriefDayRows.flight(chips: [tomorrow], events: [], days: [:], now: Self.now, calendar: Self.cal) == nil, "not the day before")
        // Already a calendar event today: its own row is there, so no second one.
        let start = Timestamp(Self.now.timeIntervalSince1970) + 3 * 3600
        let event = BriefEvent(id: "e1:\(start)", title: "Flight to Lisbon (TP 1351)", start: start, end: start + 7200)
        #expect(BriefDayRows.flight(chips: [today], events: [event], days: [:], now: Self.now, calendar: Self.cal) == nil)
        // Destination weather when Agenda knows the trip.
        let key = DayKey.of(Self.now, calendar: Self.cal)
        let days = [key: DayWeather(homeName: "Testville", home: nil, away: TripStop(town: "Lisbon", kind: .flight, reason: "Flight to Lisbon"),
                                    awayName: "Lisbon", awayForecast: DayForecast(day: key, code: 0, high: 17, low: 11))]
        let w = BriefDayRows.flight(chips: [today], events: [], days: days, now: Self.now, calendar: Self.cal)
        #expect(w?.detail.contains("Lisbon 17°") == true && w?.help.contains("Open-Meteo") == true)
    }

    @Test func aCountdownOnItsDayOnly() {
        let day = BriefChipSpec(.countdown, label: "Lisbon trip", date: "2026-12-01")
        let later = BriefChipSpec(.countdown, label: "Holiday", date: "2026-12-24")
        let since = BriefChipSpec(.countdown, label: "New job", date: "2026-12-01", since: true)
        #expect(BriefDayRows.countdown(chips: [day, later, since], now: Self.now, calendar: Self.cal)?.title == "Today: Lisbon trip")
        #expect(BriefDayRows.countdown(chips: [later, since], now: Self.now, calendar: Self.cal) == nil)
        let two = BriefDayRows.countdown(chips: [day, BriefChipSpec(.countdown, label: "Recital", date: "2026-12-01")], now: Self.now, calendar: Self.cal)
        #expect(two?.title == "Today: Lisbon trip and Recital")
    }

    @Test func switchedOffKindsStayOffTheBrief() {
        let chips = [BriefChipSpec(.countdown, label: "Lisbon trip", date: "2026-12-01"), BriefChipSpec(.flight, date: "2026-12-01", flight: "BA117")]
        let parcels = [Self.card("A", eta: "2026-12-01")]
        let all = BriefDayRows.rows(chips: chips, parcels: parcels, events: [], days: [:], off: [], now: Self.now, calendar: Self.cal)
        #expect(all.map(\.kind) == [.trips, .parcels, .countdowns])
        let some = BriefDayRows.rows(chips: chips, parcels: parcels, events: [], days: [:], off: [.parcels], now: Self.now, calendar: Self.cal)
        #expect(some.map(\.kind) == [.trips, .countdowns])
        var prefs = BriefPreferences()
        prefs.setDayRow(.parcels, on: false)
        #expect(!prefs.dayRowOn(.parcels) && prefs.briefSettings(weather: nil).dayRowsOff == [.parcels])
        let model = BriefFixtures.model(settings: BriefSettings(chips: chips))
        model.dayRowOff(.countdowns)
        #expect(model.settings.dayRowsOff == [.countdowns], "Not on the Brief")
        #expect(BriefDayRows.rows(chips: [], parcels: [], events: [], days: [:], off: [], now: Self.now, calendar: Self.cal).isEmpty,
                "a day with nothing: no rows")
    }

    // MARK: Snapshots

    func write(_ name: String, _ view: some View, width: CGFloat, height: CGFloat, scheme: ColorScheme) throws {
        let framed = view.counterphaseTheme()
            .environment(\.colorScheme, scheme)
            .environment(\.apStaticRendering, true)
            .frame(width: width, height: height)
        let renderer = ImageRenderer(content: framed)
        renderer.scale = 2
        let image = try #require(renderer.cgImage, "render \(name)")
        #expect(image.width == Int(width * 2))
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_SNAPSHOTS"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name).png"))
    }

    @Test(arguments: [ColorScheme.light, .dark])
    func panelWithGlances(_ scheme: ColorScheme) async throws {
        let mode = scheme == .dark ? "dark" : "light"
        let s = TrackingFixtures.shell()
        let settings = BriefTopBarSnapshotTests.grouped()
        var withPlace = settings
        withPlace.chips.append(BriefChipSpec(.weather, place: "Otherton"))
        let key = DayKey.of(MailFixtures.now, calendar: s.brief.calendar)
        withPlace.elsewhere = [HomeTown.fold("Otherton"): DayForecast(day: key, code: 61, high: 12, low: 6)]
        s.brief.settings = withPlace
        s.extras.load(ExtrasPreferences(met: ExtrasSection.allCases.filter { $0.glance == nil })
            .meeting(ExtrasLegacy(glances: BriefChipPlacement.glances(withPlace.chips))))
        #expect(s.extras.ordered.filter(s.extras.shows).prefix(6).contains(.clocks))
        try write("side-glances-\(mode)", ExtrasPanel(shell: s), width: 300, height: 2700, scheme: scheme)
        try write("side-glances-narrow-\(mode)", ExtrasPanel(shell: s), width: 260, height: 2800, scheme: scheme)
        // The Brief beside it: only the weather chip on top, the day rows in Today.
        try write("brief-window-glances-\(mode)", ShellView(model: s), width: 1320, height: 900, scheme: scheme)
    }

    @Test func sideWeatherPlacesReadTheirForecast() {
        var s = BriefSettings(chips: [BriefChipSpec(.weather, place: "Testville"), BriefChipSpec(.weather, place: "Otherton")],
                              consented: [BriefChipHosts.weather])
        let other = s.chips[1]
        #expect(ChipDisplays.display(other, settings: s, now: Self.now, calendar: Self.cal)?.state == .loading)
        s.elsewhere = [HomeTown.fold("Otherton"): DayForecast(day: DayKey.of(Self.now, calendar: Self.cal), code: 61, high: 12.2, low: 6)]
        let d = ChipDisplays.display(other, settings: s, now: Self.now, calendar: Self.cal)
        #expect(d?.state == .ready && d?.value.text.hasPrefix("12°") == true && d?.label == "Otherton")
        s.consented = []
        #expect(ChipDisplays.display(other, settings: s, now: Self.now, calendar: Self.cal)?.state == .needsConsent)
    }
}
