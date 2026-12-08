// The side panel's model (owner's decision, 3 December 2026): the right-hand panel that used to show only Tracking is
// the home for little extras, good to have but not essential, each a collapsible section that can be switched off in the
// panel's menu or Settings → Appearance. In order: Needs a hand, Tracking, Spending, Someday, Quick note, then the
// three that moved from the Brief the same day (owner: "The brief is an overview, you don't spend time there"): Focus
// timer, Sound and Bonsai. Nothing here polls: each section reads models and signals the app already keeps (the sync
// reports, the Brief's trackers, Reminders' last read, order mail, the timer's own clock), and the view redraws when
// those change.

import Foundation
import Observation
import CounterphaseCore
import CounterphaseMail
import CounterphaseModels
import CounterphaseStore
#if os(macOS)
import AppKit
#endif

public enum ExtrasSection: String, Codable, Sendable, CaseIterable, Identifiable, Hashable {
    case needsAHand
    /// The glances that were the Brief's top bar until 4 December 2026 (CounterphaseCore/SidePlacement.swift).
    case clocks, calendar, weather, markets, countdowns, trips
    case tracking, spending, stats, someday, notes, focusTimer, sound, bonsai
    public var id: String { rawValue }

    /// The three that came from the Brief: listed together in the panel's ⋯ menu and Settings.
    public static let calm: [ExtrasSection] = [.focusTimer, .sound, .bonsai]
    public var isCalm: Bool { Self.calm.contains(self) }

    /// The glance sections, in the old bar's order.
    public static let glances: [ExtrasSection] = SideGlance.allCases.map(ExtrasSection.init(glance:))

    public init(glance: SideGlance) {
        switch glance {
        case .clocks: self = .clocks
        case .weather: self = .weather
        case .markets: self = .markets
        case .countdowns: self = .countdowns
        case .trips: self = .trips
        }
    }

    /// The chip section this is, if it is one.
    public var glance: SideGlance? { SideGlance(rawValue: rawValue) }

    /// "Add a section…"'s groups, in order. Needs a hand is not offered: it is there when something stops.
    public static let catalogue: [(title: String, sections: [ExtrasSection])] = [
        ("Glances", [.clocks, .calendar, .weather, .markets, .countdowns, .trips]),
        ("From your mail", [.tracking, .spending]),
        ("Lists and notes", [.someday, .notes]),
        ("Reading", [.stats]),
        ("Focus and calm", calm),
    ]

    public var title: String {
        switch self {
        case .needsAHand: "Needs a hand"
        case .clocks: "Clocks"
        case .calendar: "Calendar"
        case .weather: "Weather"
        case .markets: "Markets"
        case .countdowns: "Countdowns"
        case .trips: "Trips"
        case .tracking: "Tracking"
        case .spending: "Spending"
        case .stats: "Stats"
        case .someday: "Someday"
        case .notes: "Quick note"
        case .focusTimer: "Focus timer"
        case .sound: "Sound"
        case .bonsai: "Bonsai"
        }
    }

    /// Where it comes from, said beside the title when that is not obvious ("Someday · from Reminders").
    public var source: String? { self == .someday ? "from Reminders" : nil }

    public var symbol: String {
        switch self {
        case .needsAHand: "wrench.adjustable"
        case .clocks: "globe"
        case .calendar: "calendar"
        case .weather: "cloud.sun"
        case .markets: "chart.line.uptrend.xyaxis"
        case .countdowns: "hourglass"
        case .trips: "airplane"
        case .tracking: "shippingbox.fill"
        case .spending: "sterlingsign.circle"
        case .stats: "chart.bar.fill"
        case .someday: "tray"
        case .notes: "note.text"
        case .focusTimer: "timer"
        case .sound: "speaker.wave.2.fill"
        case .bonsai: "leaf.fill"
        }
    }

    /// What it holds, for hover help in the panel, its menu and Settings.
    public var help: String {
        switch self {
        case .needsAHand: "Only when something has stopped and needs you: a refused password or key, no credit, a permission. When all is well, one quiet line."
        case .clocks: "The time in other cities, with +1 when it is already tomorrow there."
        case .calendar: "A compact month calendar for checking dates and weekdays at a glance."
        case .weather: "Today's weather in other places. Your own is on the Brief."
        case .markets: "Exchange rates, coins and shares you follow. Daily or delayed; each row names its source."
        case .countdowns: "Days to a date, or since one. On the day itself it shows on the Brief."
        case .trips: "Flights you add. On the day you travel they show on the Brief."
        case .tracking: "Parcels, returns and refunds from your mail. Anything arriving today or tomorrow also shows on the Brief."
        case .spending: "What your order mail says you spent this week and this month. An estimate from your mail, read on this Mac."
        case .stats: "Reading time and mail activity on this Mac."
        case .someday: "Reminders with no date or alert, in any list. Tick them off, or give one a day to move it to Agenda."
        case .notes: "Jot a line (⌘⇧N). Kept on this Mac; copy it or send it on."
        case .focusTimer: "A Pomodoro: 25 minutes of focus, then a 5-minute break, with a soft chime at the end of each. It keeps running on every tab."
        case .sound: "White, pink or brown noise, or soft rain, made on this Mac. The same sound as focus reading."
        case .bonsai: "A little tree that grows with the seasons. Click it now and then to water it."
        }
    }
}

/// What the side panel needs to know from before the move, for its first look (`ExtrasPreferences.meeting`).
public struct ExtrasLegacy: Sendable, Hashable {
    /// The Pomodoro and the Sound widget were on the Brief.
    public var timer = false
    public var sound = false
    /// The bonsai grew beside the Brief.
    public var bonsaiGrowing = false
    /// The bonsai was turned down or hidden on purpose.
    public var bonsaiDeclined = false
    /// The glance sections with at least one of your top-bar chips (4 December 2026).
    public var glances: Set<SideGlance> = []

    public init(timer: Bool = false, sound: Bool = false, bonsaiGrowing: Bool = false, bonsaiDeclined: Bool = false,
                glances: Set<SideGlance> = []) {
        self.timer = timer; self.sound = sound; self.bonsaiGrowing = bonsaiGrowing; self.bonsaiDeclined = bonsaiDeclined
        self.glances = glances
    }

    public init(focus: FocusToolPreferences, bonsai: BonsaiPreferences, chips: [BriefChipSpec] = []) {
        self.init(timer: focus.hadTimer, sound: focus.hadSound, bonsaiGrowing: bonsai.enabled,
                  bonsaiDeclined: !bonsai.enabled && bonsai.offerAnswered, glances: BriefChipPlacement.glances(chips))
    }
}

/// Which sections show and which are folded; also the Someday lists folded. Kept in the store (`prefs.extras`).
public struct ExtrasPreferences: Codable, Sendable, Hashable {
    public static let key = "prefs.extras"
    public var hidden: [ExtrasSection] = []
    public var folded: [ExtrasSection] = []
    public var foldedLists: [String] = []
    /// The reader's order (Marc, 3 December 2026: "quick notes at the top"); sections missing from it follow in the
    /// default order.
    public var order: [ExtrasSection] = []
    /// Sections this record has already set up (`meeting`), so a section added later gets its first look once.
    public var met: [ExtrasSection] = []
    public init(hidden: [ExtrasSection] = [], folded: [ExtrasSection] = [], foldedLists: [String] = [], order: [ExtrasSection] = [],
                met: [ExtrasSection] = []) {
        self.hidden = hidden; self.folded = folded; self.foldedLists = foldedLists; self.order = order; self.met = met
    }

    /// Every section, in the reader's order.
    public var ordered: [ExtrasSection] {
        var seen = Set<ExtrasSection>()
        return (order + ExtrasSection.allCases).filter { seen.insert($0).inserted }
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        // A section from a newer build is dropped rather than failing the record.
        func sections(_ key: CodingKeys) -> [ExtrasSection] {
            ((try? c.decodeIfPresent([String].self, forKey: key)) ?? []).compactMap(ExtrasSection.init(rawValue:))
        }
        hidden = sections(.hidden)
        folded = sections(.folded)
        foldedLists = (try? c.decodeIfPresent([String].self, forKey: .foldedLists)) ?? []
        order = sections(.order)
        met = sections(.met)
    }

    public func shows(_ s: ExtrasSection) -> Bool { !hidden.contains(s) }
    public func isFolded(_ s: ExtrasSection) -> Bool { folded.contains(s) }

    /// The first look at sections this record has not met (3 December 2026, when Focus timer, Sound and Bonsai moved
    /// here from the Brief). Gentlest first: nothing new opens itself and nothing is hidden from you. A section you
    /// had on the Brief shows open, as it was; one you never used shows folded, its title one line in the panel and
    /// its ⋯ menu; the bonsai you turned down or hid stays hidden (the ⋯ menu brings it back). Older sections are only
    /// noted as met. Applied once per section: the result lists every section in `met`.
    ///
    /// The glance sections (4 December 2026, when the top bar moved here): one holding at least one of your chips
    /// shows open, at the top of the panel under Needs a hand, in the old bar's order; one with none stays out of the
    /// panel (hidden) and waits in "Add a section…". Your order, folds and hidden sections are kept.
    public func meeting(_ legacy: ExtrasLegacy) -> ExtrasPreferences {
        var p = self
        var arrived: [ExtrasSection] = []
        for s in ExtrasSection.allCases where !p.met.contains(s) {
            p.met.append(s)
            if s == .calendar {
                p.folded.removeAll { $0 == s }
                p.hidden.removeAll { $0 == s }
                p.hidden.append(s)
                continue
            }
            if let g = s.glance {
                p.folded.removeAll { $0 == s }
                p.hidden.removeAll { $0 == s }
                if legacy.glances.contains(g) { arrived.append(s) } else { p.hidden.append(s) }
                continue
            }
            guard s.isCalm else { continue }
            let had = switch s {
            case .focusTimer: legacy.timer
            case .sound: legacy.sound
            default: legacy.bonsaiGrowing
            }
            p.hidden.removeAll { $0 == s }
            p.folded.removeAll { $0 == s }
            if had { continue }
            if s == .bonsai && legacy.bonsaiDeclined { p.hidden.append(s) } else { p.folded.append(s) }
        }
        // A reader's own order lists the old sections only; the arrivals go to the top, under Needs a hand.
        if !arrived.isEmpty && !p.order.isEmpty {
            var list = p.ordered.filter { !arrived.contains($0) }
            let at = list.firstIndex(of: .needsAHand).map { $0 + 1 } ?? 0
            list.insert(contentsOf: arrived, at: at)
            p.order = list
        }
        return p
    }
}

// MARK: - Quick notes

public struct QuickNote: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    public var text: String
    public var created: Date
    public init(id: String = UUID().uuidString, text: String, created: Date) { self.id = id; self.text = text; self.created = created }

    /// The first line, for a title.
    public var title: String {
        let line = text.split(whereSeparator: \.isNewline).first.map(String.init) ?? text
        return String(line.trimmingCharacters(in: .whitespaces).prefix(80))
    }

    /// The first web link in the note, for the Reading list.
    public var link: URL? {
        let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue)
        let ns = text as NSString
        return detector?.matches(in: text, range: NSRange(location: 0, length: ns.length)).compactMap(\.url)
            .first { $0.scheme == "https" || $0.scheme == "http" }
    }
}

/// Where the notes are kept: the store's `setting` table in the app, memory in tests.
@MainActor public protocol QuickNotesStoring: AnyObject {
    func load() -> [QuickNote]
    func save(_ notes: [QuickNote])
}

@MainActor public final class MemoryQuickNotes: QuickNotesStoring {
    public var notes: [QuickNote]
    public init(_ notes: [QuickNote] = []) { self.notes = notes }
    public func load() -> [QuickNote] { notes }
    public func save(_ notes: [QuickNote]) { self.notes = notes }
}

@MainActor public final class StoreQuickNotes: QuickNotesStoring {
    public static let key = "extras.notes"
    let store: CounterphaseStore
    public init(store: CounterphaseStore) { self.store = store }
    public func load() -> [QuickNote] { (try? store.setting(Self.key, as: [QuickNote].self)) ?? [] }
    public func save(_ notes: [QuickNote]) { try? store.setSetting(Self.key, json: notes) }
}

/// Quick note's "Send to…".
public enum QuickNoteDestination: String, Sendable, CaseIterable, Hashable {
    case readingList, knowledge, agent, reminder

    public var title: String {
        switch self {
        case .readingList: "Reading list"
        case .knowledge: "Knowledge folder"
        case .agent: "An agent…"
        case .reminder: "A reminder…"
        }
    }

    public var help: String {
        switch self {
        case .readingList: "Save the note's link to read later"
        case .knowledge: "Save the note as Markdown in your Knowledge folder (Obsidian reads it there)"
        case .agent: "Open Ask an agent with the note as the prompt. Nothing is sent until you press Send."
        case .reminder: "Open quick add in Agenda with the note filled in. Nothing is added until you press Add."
        }
    }
}

// MARK: - Someday

public struct SomedayGroup: Identifiable, Hashable, Sendable {
    public var list: String
    public var items: [ReminderItem]
    public var id: String { list }
}

// MARK: - The model

@MainActor @Observable
public final class ExtrasModel {
    public private(set) var preferences = ExtrasPreferences()
    @ObservationIgnored public var savePreferences: (ExtrasPreferences) -> Void = { _ in }

    /// What Needs a hand reads. The shell sets a closure over its own models; the runtime adds what only it knows.
    @ObservationIgnored public var inputs: @MainActor () -> HealthInputs = { HealthInputs(now: Date()) }
    /// The on-device assistant's shared state: what it waits for from the person, and its download. The app reads
    /// and drives `OnDeviceSetup.shared` (CounterphaseRuntime.live); elsewhere nothing waits.
    @ObservationIgnored public var onDeviceWait: @MainActor () -> OnDeviceWait? = { nil }
    @ObservationIgnored public var downloadOnDevice: @MainActor () -> Void = {}
    /// The runtime's part (sync streaks, the assistant's last failure, offline). Observed, so a change redraws.
    public var runtimeHealth = RuntimeHealth()
    /// "Everything's connected" unfolded; folds again when the panel closes.
    public var connectionsOpen = false

    /// Orders with an amount since the start of this month or week (the runtime reads them after each reload).
    public var orders: [SpendingOrder] = [] {
        didSet {
            spendingMemo = nil
            LocalOrderHistory.shared.update(orders: orders)
        }
    }
    /// The Spending period unfolded to its orders.
    public var spendingOpen: SpendingKind?
    public enum SpendingKind: String, Sendable { case week, month }

    public private(set) var notes: [QuickNote] = []
    public var draft = ""
    /// Bumped to put the keyboard in the note field (⌘⇧N).
    public private(set) var noteFocusRequest = 0
    /// The last note deleted, for Undo.
    public private(set) var deleted: QuickNote?
    /// A short line under the notes: what happened.
    public var noteStatus = ""
    @ObservationIgnored private(set) var notesStore: any QuickNotesStoring

    /// A section was switched off: the focus timer stops quietly, the sound stops. Set by the shell.
    @ObservationIgnored public var sectionHidden: @MainActor (ExtrasSection) -> Void = { _ in }
    /// Set by the shell and the runtime.
    @ObservationIgnored public var perform: @MainActor (HealthFix) -> Void = { _ in }
    @ObservationIgnored public var send: @MainActor (QuickNote, QuickNoteDestination) -> Void = { _, _ in }
    @ObservationIgnored public var canSend: @MainActor (QuickNoteDestination, QuickNote) -> Bool = { _, _ in false }
    @ObservationIgnored public var copy: @MainActor (String) -> Void = { text in
        #if os(macOS)
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
        #endif
    }
    @ObservationIgnored public var now: () -> Date
    @ObservationIgnored public var calendar: Calendar

    public init(notes: any QuickNotesStoring = MemoryQuickNotes(), calendar: Calendar = .current, now: @escaping () -> Date = { Date() }) {
        self.notesStore = notes; self.calendar = calendar; self.now = now
        self.notes = notes.load().sorted { $0.created > $1.created }
    }

    /// The runtime's store-backed notes in place of the memory ones.
    public func useNotes(_ store: any QuickNotesStoring) {
        notesStore = store
        notes = store.load().sorted { $0.created > $1.created }
    }

    // MARK: Sections

    /// The stored record, at launch and after Settings saves. A section switched off meanwhile stops what it runs.
    public func load(_ prefs: ExtrasPreferences) {
        let before = preferences
        preferences = prefs
        for s in ExtrasSection.allCases where before.shows(s) && !prefs.shows(s) { sectionHidden(s) }
    }

    public func shows(_ s: ExtrasSection) -> Bool { preferences.shows(s) }
    public func isFolded(_ s: ExtrasSection) -> Bool { preferences.isFolded(s) }

    public func setShown(_ s: ExtrasSection, _ on: Bool) {
        let was = shows(s)
        update { p in
            p.hidden.removeAll { $0 == s }
            if !on { p.hidden.append(s) }
        }
        if was && !on { sectionHidden(s) }
    }

    /// Shows a section, open: from the ⋯ menu, the toolbar's timer cue, or a shortcut.
    public func reveal(_ s: ExtrasSection) {
        if !shows(s) { setShown(s, true) }
        if isFolded(s) { toggleFold(s) }
    }

    // MARK: Add a section… and Hide (4 December 2026)

    /// The last section hidden from its title's menu, for one line with Undo ("Clocks hidden. Undo").
    public private(set) var hiddenNotice: ExtrasSection?
    /// "Add a section…" is open (the dashed row's popover; the panel's ⋯ opens it too).
    public var catalogueOpen = false
    /// A section the panel should scroll to and show (added from the catalogue, or "Show" on the Brief's line).
    public var scrollTarget: ExtrasSection?

    /// Hide from a section's title: its items and settings are kept; the catalogue brings it back as it was.
    public func hide(_ s: ExtrasSection) {
        setShown(s, false)
        hiddenNotice = s
    }

    public func undoHide() {
        guard let s = hiddenNotice else { return }
        setShown(s, true)
        hiddenNotice = nil
    }

    public func dismissHideNotice() { hiddenNotice = nil }

    /// Picking a section in the catalogue: shown and open, and scrolled to. Picking one already there only scrolls.
    public func add(_ s: ExtrasSection) {
        reveal(s)
        if hiddenNotice == s { hiddenNotice = nil }
        scrollTarget = s
    }

    /// The sections "Add a section…" ticks: those showing.
    public func inPanel(_ s: ExtrasSection) -> Bool { shows(s) }

    /// The sections in the reader's order.
    public var ordered: [ExtrasSection] { preferences.ordered }

    public enum Move: Sendable { case top, up, down, bottom }

    /// Moves a section; the panel and Settings use it.
    public func move(_ s: ExtrasSection, _ where_: Move) {
        update { p in p.order = Self.moved(p.ordered, s, where_) }
    }

    /// Drops `s` where `target` is (a drag onto another section's header).
    public func move(_ s: ExtrasSection, before target: ExtrasSection) {
        guard s != target else { return }
        update { p in
            var list = p.ordered.filter { $0 != s }
            list.insert(s, at: list.firstIndex(of: target) ?? list.endIndex)
            p.order = list
        }
    }

    public func canMove(_ s: ExtrasSection, _ where_: Move) -> Bool { Self.moved(ordered, s, where_) != ordered }

    nonisolated static func moved(_ list: [ExtrasSection], _ s: ExtrasSection, _ where_: Move) -> [ExtrasSection] {
        Reorder.moved(list, s, where_)
    }

    public func toggleFold(_ s: ExtrasSection) {
        update { p in
            if p.folded.contains(s) { p.folded.removeAll { $0 == s } } else { p.folded.append(s) }
        }
    }

    func update(_ change: (inout ExtrasPreferences) -> Void) {
        var p = preferences
        change(&p)
        guard p != preferences else { return }
        preferences = p
        savePreferences(p)
    }

    // MARK: Needs a hand

    public var report: HealthReport { HealthReport.build(inputs()) }
    /// The coral dot on the title-strip button: only when the section is on and a needs-you card exists.
    public var needsHand: Bool { shows(.needsAHand) && report.needsHand }

    public func panelClosed() { connectionsOpen = false }

    // MARK: Spending

    /// Worked out when the orders or the day change, not on every draw (final review: the panel's body recomputed it).
    public var spending: SpendingTotals {
        let now = now()
        let day = calendar.startOfDay(for: now)
        if let m = spendingMemo, m.day == day { _ = orders; return m.totals }
        let totals = OrderSpending.totals(orders, now: now, calendar: calendar)
        spendingMemo = (day, totals)
        return totals
    }
    @ObservationIgnored private var spendingMemo: (day: Date, totals: SpendingTotals)?

    /// `somedayGroups` for the panel, worked out again only when the undated reminders change.
    func somedayGroups(_ items: [ReminderItem]) -> [SomedayGroup] {
        if let m = somedayMemo, m.items == items { return m.groups }
        let groups = Self.somedayGroups(items)
        somedayMemo = (items, groups)
        return groups
    }
    @ObservationIgnored private var somedayMemo: (items: [ReminderItem], groups: [SomedayGroup])?

    public func toggleSpending(_ k: SpendingKind) { spendingOpen = spendingOpen == k ? nil : k }

    // MARK: Someday

    /// Undated reminders grouped by list, lists A–Z, newest first inside each.
    public static func somedayGroups(_ items: [ReminderItem]) -> [SomedayGroup] {
        let byList = Dictionary(grouping: items) { $0.list.isEmpty ? "Reminders" : $0.list }
        return byList.keys.sorted { $0.localizedStandardCompare($1) == .orderedAscending }.map { list in
            SomedayGroup(list: list, items: byList[list]!.sorted { a, b in
                (a.created ?? 0) != (b.created ?? 0) ? (a.created ?? 0) > (b.created ?? 0) : a.title.localizedStandardCompare(b.title) == .orderedAscending
            })
        }
    }

    public func isListFolded(_ list: String) -> Bool { preferences.foldedLists.contains(list) }

    public func toggleList(_ list: String) {
        update { p in
            if p.foldedLists.contains(list) { p.foldedLists.removeAll { $0 == list } } else { p.foldedLists.append(list) }
        }
    }

    /// The day choices for "Give it a day": today, tomorrow, Saturday, next Monday.
    public func dayChoices() -> [(label: String, day: Date)] {
        let today = calendar.startOfDay(for: now())
        func add(_ n: Int) -> Date { calendar.date(byAdding: .day, value: n, to: today) ?? today }
        let weekday = calendar.component(.weekday, from: today)        // 1 Sunday … 7 Saturday
        let toSaturday = (7 - weekday + 7) % 7
        let toMonday = (9 - weekday) % 7 == 0 ? 7 : (9 - weekday) % 7
        var out: [(String, Date)] = [("Today", today), ("Tomorrow", add(1))]
        if toSaturday > 1 { out.append(("This weekend", add(toSaturday))) }
        out.append(("Next week", add(toMonday)))
        return out
    }

    // MARK: Quick notes

    public func focusNote() { noteFocusRequest += 1 }

    /// ↵ in the field: the note is kept, newest first.
    @discardableResult
    public func addNote() -> QuickNote? {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return nil }
        let note = QuickNote(text: String(text.prefix(4000)), created: now())
        notes.insert(note, at: 0)
        notesStore.save(notes)
        draft = ""
        noteStatus = ""
        return note
    }

    public func deleteNote(_ id: String) {
        guard let i = notes.firstIndex(where: { $0.id == id }) else { return }
        deleted = notes.remove(at: i)
        notesStore.save(notes)
        noteStatus = "Note deleted"
    }

    public func undoDelete() {
        guard let d = deleted else { return }
        notes.append(d)
        notes.sort { $0.created > $1.created }
        notesStore.save(notes)
        deleted = nil
        noteStatus = ""
    }

    public func copyNote(_ id: String) {
        guard let n = notes.first(where: { $0.id == id }) else { return }
        copy(n.text)
        noteStatus = "Copied"
    }

    public func sendNote(_ id: String, to destination: QuickNoteDestination) {
        guard let n = notes.first(where: { $0.id == id }) else { return }
        send(n, destination)
    }
}

/// What only the runtime knows about health, kept current by it after each sync and summary request.
public struct RuntimeHealth: Sendable, Equatable {
    public var mail: [MailAccountHealth] = []
    public var offline = false
    public var assistant: String?
    public var assistantRouteProblem: String?
    public var summaryError: String?
    public var assistantFailure: AssistantFailure?
    /// Which backup answers, or that none did (`ModelHealth.shared.status`); nil while the assistant model answers.
    public var fallback: ModelFallbackStatus?
    public var calendar: EventKitPermission?
    public var feeds = 0
    public init() {}
}
