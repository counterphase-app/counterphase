// The phone's state: the Mac's last Brief, Agents and Reading snapshots, the phone's own Today, the triage queue, the
// orb's field and Undo. The phone never changes a mailbox itself; each choice becomes an ActionIntent the Mac applies
// once (CounterphaseSync). Until slice 1 wires the pipe, `send` and `withdraw` record only.
//
// Slice 0 (6 December 2026): the launch mode (waiting for the key, the demo only by choice, live), and the local
// overlay, so a card the Mac refused comes back and one it found already done stays away quietly.
// Slice 2 (6 December 2026): four tabs and the search-role orb, the phone's own Today (EventKit, authoritative), the
// Brief's words (greeting, the headline that counts down, "All clear."), one Undo window with a fixed deadline, and
// the orb's field with the Add outcome. In the demo, chips on Brief cards collapse the card locally; nothing is sent.

import Foundation
import Observation
import CounterphaseSync
import CounterphaseCore
import CounterphaseDesign
import CounterphaseMobileCore
import CounterphaseMobileServices

@MainActor @Observable
public final class CompanionModel {
    public enum Tab: String, CaseIterable, Sendable { case brief, mail, agents, reading, ask }
    public enum Shelf: String, CaseIterable, Sendable { case readingList, forYou }

    public var tab: Tab = .brief
    public var shelf: Shelf = .readingList
    public private(set) var brief: BriefSnapshot?
    public private(set) var agents: AgentsSnapshot?
    public private(set) var reading: ReadingSnapshot?
    /// Mail still to triage, in order. A choice takes the card out; Undo puts it back.
    public private(set) var queue: [MailCard] = []
    /// How many cards were in the queue when the snapshot arrived ("3 of 6").
    public private(set) var queueTotal = 0
    /// One line under the triage card after a choice ("Archived · Undo").
    public private(set) var notice: String?
    /// The last choices, newest last, for Undo.
    public private(set) var undoStack: [(card: MailCard, intent: ActionIntent)] = []
    /// What was sent, in order (until slice 1: recorded only).
    public private(set) var sent: [ActionIntent] = []
    /// Waiting for the key, the demo, or live (CompanionMode.decide).
    public private(set) var mode: CompanionMode
    /// Cards acted on and not yet settled by the Mac's answer.
    public private(set) var overlay = LocalOverlay()

    /// The phone's own Calendar and Reminders.
    public let today: TodayModel
    /// Brief cards answered from the phone (card id → the collapsed line, "Replied · Yes, option B").
    public private(set) var answered: [String: String] = [:]
    /// The one Undo on screen, if any, and what it undoes.
    public private(set) var undoWindow: UndoWindow?
    @ObservationIgnored private var undoAction: (@MainActor () async -> Void)?
    /// The owner answered the last card that needed them ("All clear.").
    public private(set) var cleared = false
    public private(set) var pulse = FeelPulse()

    /// The orb's field.
    public var query = ""
    /// The outcome the owner chose by tapping the capsule; nil follows the guess.
    public var outcomeOverride: AskOutcome?
    /// What the orb added this session, newest first.
    public private(set) var added: [AddedItem] = []

    public struct AddedItem: Identifiable, Equatable, Sendable {
        public var id: String
        public var title: String
        public var when: String
    }

    /// The device id intents carry.
    public let deviceID: String
    /// The Mac's name for "Updated 07:40 from …".
    public var macName = "your Mac"
    /// Checks whether the Mac's key has arrived (slice 1 wires iCloud Keychain); false until then.
    @ObservationIgnored public var checkForKey: @MainActor () async -> Bool = { false }
    @ObservationIgnored let liveCalendar: any CalendarService
    let now: @MainActor () -> Date
    let calendar: Calendar
    /// Sends an intent; until slice 1 the default records it.
    @ObservationIgnored public var send: @MainActor (ActionIntent) async -> Void = { _ in }
    /// Takes an intent back before the Mac applies it; true when it was withdrawn in time.
    @ObservationIgnored public var withdraw: @MainActor (UUID) async -> Bool = { _ in true }

    public init(brief: BriefSnapshot? = nil, agents: AgentsSnapshot? = nil, reading: ReadingSnapshot? = nil,
                deviceID: String = "sample-phone", mode: CompanionMode = .demo, calendarService: (any CalendarService)? = nil,
                calendar: Calendar = .current, now: @escaping @MainActor () -> Date = { Date() }) {
        self.deviceID = deviceID
        self.mode = mode
        self.now = now
        var c = calendar
        c.locale = Locale(identifier: "en_GB")
        self.calendar = c
        let live = calendarService ?? FakeCalendarService(access: .unknown)
        liveCalendar = live
        let first = mode == .demo && calendarService == nil ? CompanionSamples.calendar(now: now()) : live
        today = TodayModel(service: first, calendar: c, now: now)
        if let brief { receive(brief) }
        if let agents { receive(agents) }
        if let reading { receive(reading) }
    }

    /// The sample phone: the synthetic Brief, Agents and Reading, fixed at 07:40. Marked as the demo.
    public static func sample(calendar: Calendar = .current, now: Date = CompanionSamples.morning) -> CompanionModel {
        CompanionModel(brief: CompanionSamples.brief(now: now, calendar: calendar), agents: CompanionSamples.agents(now: now),
                       reading: CompanionSamples.reading(now: now), mode: .demo, calendar: calendar, now: { now })
    }

    /// The app at launch: live with a key; otherwise waiting for it, with the demo one tap away (never automatic).
    /// `calendarService` is the phone's EventKit; the demo swaps in invented events while it runs.
    public static func launch(hasKey: Bool, demoChosen: Bool = false, calendarService: (any CalendarService)? = nil) -> CompanionModel {
        let mode = CompanionMode.decide(hasKey: hasKey, demoChosen: demoChosen)
        let m = CompanionModel(mode: mode == .demo ? .waitingForKey : mode, calendarService: calendarService)
        if mode == .demo { m.startDemo() }
        return m
    }

    /// Try the demo: the sample data, clearly marked, at the current time, with invented Calendar items.
    public func startDemo() {
        guard mode != .live else { return }
        mode = .demo
        let t = now()
        receive(CompanionSamples.brief(now: t, calendar: calendar))
        receive(CompanionSamples.agents(now: t))
        receive(CompanionSamples.reading(now: t))
        let sample = CompanionSamples.calendar(now: t)
        Task { await today.use(sample) }
    }

    /// Leaves the demo for the waiting screen, and the phone's own Calendar again.
    public func endDemo() {
        guard mode == .demo else { return }
        mode = .waitingForKey
        brief = nil
        agents = nil
        reading = nil
        queue = []
        queueTotal = 0
        undoStack = []
        answered = [:]
        cleared = false
        undoWindow = nil
        tab = .brief
        let live = liveCalendar
        Task { await today.use(live) }
    }

    /// "Check again" on the waiting screen.
    public func checkAgain() async -> Bool {
        let found = await checkForKey()
        if found { mode = .live }
        return found
    }

    // MARK: The Mac's answers

    /// An ack from the Mac. A refused card comes back to the front of the queue with the Mac's line; one the Mac found
    /// already done stays away without a word.
    public func receive(_ ack: ActionAck) {
        switch overlay.receive(ack) {
        case .restore(let id, let line):
            undoStack.removeAll { $0.intent.id == ack.intent }
            sent.removeAll { $0.id == ack.intent }
            if let card = (brief?.triage ?? []).first(where: { $0.id == id }), !queue.contains(card) {
                queue.insert(card, at: 0)
            }
            notice = line
        case .check(let line):
            notice = line
        case .keep, .silent, .unknown:
            break
        }
    }

    // MARK: Snapshots

    /// A Brief from the Mac. Last writer wins by the Mac's compose time, so a late, older one changes nothing.
    public func receive(_ snapshot: BriefSnapshot) {
        let winner = SnapshotRule.winner(held: brief, incoming: snapshot)
        guard winner != brief else { return }
        brief = winner
        let done = Set(undoStack.map(\.card.id))
        overlay.snapshot(cards: Set(winner.triage.map(\.id)), composed: winner.composed)
        queue = winner.triage.filter { !done.contains($0.id) && !overlay.hides($0.id) }
        queueTotal = queue.count
    }

    public func receive(_ snapshot: AgentsSnapshot) {
        agents = SnapshotRule.winner(held: agents, incoming: snapshot)
    }

    public func receive(_ snapshot: ReadingSnapshot) {
        reading = SnapshotRule.winner(held: reading, incoming: snapshot)
    }

    /// "Updated 07:40 from your Mac", or "Not updated yet".
    public var updatedLine: String {
        guard let brief else { return "Waiting for your Mac" }
        return "Updated \(clock(brief.composed, withDay: !calendar.isDate(brief.composed, inSameDayAs: now()))) from \(macName)"
    }

    /// The sync pill: "Synced 08:02", "Demo", "Waiting for your Mac", "From 06:10 · Mac asleep?".
    public var syncLine: String {
        switch mode {
        case .demo: return "Demo"
        case .waitingForKey: return "Not connected"
        case .live:
            guard let brief else { return "Waiting for your Mac" }
            let at = clock(brief.composed, withDay: !calendar.isDate(brief.composed, inSameDayAs: now()))
            return syncIsStale ? "From \(at) · Mac asleep?" : "Synced \(at)"
        }
    }

    /// Older than two hours: the amber dot.
    public var syncIsStale: Bool {
        guard mode == .live, let brief else { return false }
        return now().timeIntervalSince(brief.composed) > 2 * 3600
    }

    /// The pill's popover: the connection in one plain sentence.
    public var connectionLine: String {
        switch mode {
        case .demo: return CompanionMode.demo.line + ". Calendar items here are invented too; your own Calendar is untouched."
        case .waitingForKey: return CompanionMode.waitingForKey.line
        case .live: return updatedLine + "."
        }
    }

    public var readingItems: [ReadingItem] {
        let want: ReadingItem.Shelf = shelf == .readingList ? .readingList : .forYou     // feeds and x: slice 7
        return (reading?.items ?? []).filter { $0.shelf == want }
    }

    // MARK: The Brief's words

    /// Needs you mail on the Brief not yet answered or acted on.
    public var briefMail: [MailCard] {
        (brief?.mail ?? []).filter { card in !overlay.hides(card.id) && !undoStack.contains { $0.card.id == card.id } }
    }

    /// Waiting questions: the Agents snapshot's when there is one, else the Brief's.
    public var waitingQuestions: [AgentQuestionCard] {
        let all = agents?.questions ?? brief?.questions ?? []
        return all.sorted { $0.asked < $1.asked }
    }

    public var needsYouCount: Int { briefMail.filter { answered[$0.id] == nil }.count }
    public var waitingCount: Int { waitingQuestions.filter { answered[$0.id] == nil }.count }

    public var greeting: String {
        Greeting.line(mac: brief?.greeting, composed: brief?.composed, name: brief?.name ?? "", now: now(), calendar: calendar)
    }

    public var headline: String {
        guard brief != nil else {
            return mode == .waitingForKey ? "Your Brief appears here once your Mac is connected." : "Waiting for your Mac."
        }
        return Headline.line(needs: needsYouCount + waitingCount, worthReading: brief?.worthReading ?? 0, cleared: cleared)
    }

    public var bloom: Bloom? {
        Bloom.section(waitingAgents: waitingCount, needsYouMail: needsYouCount,
                      todayLeft: today.content(mac: brief).count)
    }

    /// Up to three reading items for Out there: the Brief's picks, else the newest of For you.
    public var outThere: [ReadingItem] {
        let items = reading?.items ?? []
        let picked = (brief?.outThere ?? []).compactMap { id in items.first { $0.id == id } }
        return picked.isEmpty ? Array(items.filter { $0.shelf != .readingList }.prefix(3)) : picked
    }

    /// The first waiting question, else the newest running run: the bottom accessory, when there is one.
    public var liveAgent: LiveAgent? {
        if let q = waitingQuestions.first(where: { answered[$0.id] == nil }) {
            return LiveAgent(agent: q.agent, line: "is waiting", since: q.asked, waiting: true)
        }
        if let r = (agents?.runs ?? []).filter({ $0.state == .running }).max(by: { $0.started < $1.started }) {
            return LiveAgent(agent: r.agent, line: r.step.isEmpty ? r.title : r.step, since: r.started, waiting: false)
        }
        return nil
    }

    public struct LiveAgent: Equatable, Sendable {
        public var agent: String
        public var line: String
        public var since: Date
        public var waiting: Bool
    }

    // MARK: Answering on the Brief

    /// Chips answer in one tap. In the demo the card collapses on the phone only; replies and answers from the phone are
    /// sent by slices 5 and 6, so live chips stay off until then.
    public var canAnswer: Bool { mode == .demo }

    public func reply(_ card: MailCard, with chip: ReplyChip) {
        answer(card.id, line: "Replied · \(chip.label)", undoLabel: "Reply to \(card.from) · demo")
    }

    public func answer(_ question: AgentQuestionCard, with choice: String) {
        answer(question.id, line: "\(choice) · \(question.agent) is on it", undoLabel: "\(choice) · demo")
    }

    private func answer(_ id: String, line: String, undoLabel: String) {
        guard canAnswer, answered[id] == nil else { return }
        answered[id] = line
        pulse.sent += 1
        if needsYouCount + waitingCount == 0 {
            cleared = true
            pulse.allClear += 1
        }
        offerUndo(undoLabel) { [weak self] in
            self?.answered[id] = nil
            self?.cleared = false
        }
    }

    // MARK: Undo

    /// Shows "label · Undo" for five seconds from now; `action` runs if the owner taps Undo before the deadline.
    func offerUndo(_ label: String, action: @escaping @MainActor () async -> Void) {
        let w = UndoWindow(label: label, from: now(), length: MotionTokens.undoWindow)
        undoWindow = w
        undoAction = action
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(MotionTokens.undoWindow))
            guard let self, self.undoWindow == w else { return }
            self.undoWindow = nil
            self.undoAction = nil
        }
    }

    public func undoLast() {
        guard let w = undoWindow, w.isOpen(at: now()), let action = undoAction else { return }
        undoWindow = nil
        undoAction = nil
        pulse.undo += 1
        Task { await action() }
    }

    // MARK: Today

    public func tick(_ r: ReminderCard) {
        Task {
            guard await today.tick(r) else { pulse.failed += 1; return }
            pulse.commit += 1
            let today = today
            offerUndo("Ticked off · \(r.title)") { await today.untick(r) }
        }
    }

    // MARK: The orb's field

    /// The outcome Return will carry out.
    public var outcome: AskOutcome {
        outcomeOverride ?? AskOutcome.guess(query, agents: rosterNames, now: now(), calendar: calendar)
    }

    var rosterNames: [String] {
        let names = (agents?.agents ?? []).map(\.name) + (agents?.runs ?? []).map(\.agent) + waitingQuestions.map(\.agent)
        return Array(Set(names)).sorted { $0.count > $1.count }
    }

    /// The Add outcome's draft, when the line reads as one.
    public var addDraft: PhoneAdd? { PhoneAdd.read(query, now: now(), calendar: calendar) }

    public func cycleOutcome() {
        outcomeOverride = outcome.next
        pulse.orb += 1
    }

    public func queryChanged() { outcomeOverride = nil }

    /// Return in the orb's field. Slice 2 carries out Add only; Ask and Send arrive with the live connection.
    public func submit() {
        guard outcome == .add, let draft = addDraft else { return }
        let when = draft.capsule(now: now(), calendar: calendar).components(separatedBy: " · ").last ?? ""
        Task {
            do {
                let id = try await today.add(draft)
                added.insert(AddedItem(id: id, title: draft.title, when: when), at: 0)
                query = ""
                outcomeOverride = nil
                pulse.sent += 1
                offerUndo(draft.addedLine) {
                    await self.today.remove(id)
                    self.added.removeAll { $0.id == id }
                }
            } catch {
                pulse.failed += 1
                notice = draft.kind == .event ? "Calendar is off for Counterphase. Turn it on in Settings to add events."
                                              : "Reminders is off for Counterphase. Turn it on in Settings to add reminders."
            }
        }
    }

    // MARK: Triage

    public var current: MailCard? { queue.first }
    public var position: String {
        guard queueTotal > 0, !queue.isEmpty else { return "" }
        return "\(queueTotal - queue.count + 1) of \(queueTotal)"
    }

    /// The Mail tab's lanes: what is still to sort, in each place.
    public func lane(_ place: MailCard.Place) -> [MailCard] { queue.filter { $0.place == place } }

    public enum Choice: Sendable, Equatable {
        case archive, later, show, holdBack

        public var title: String {
            switch self {
            case .archive: "Archive"
            case .later: "Later"
            case .show: "Show"
            case .holdBack: "Hold back"
            }
        }

        public var done: String {
            switch self {
            case .archive: "Archived"
            case .later: "Later: this evening"
            case .show: "Shown from now on"
            case .holdBack: "Held back from now on"
            }
        }

        public var symbol: String {
            switch self {
            case .archive: "archivebox"
            case .later: "clock"
            case .show: "eye"
            case .holdBack: "eye.slash"
            }
        }
    }

    /// Later from the phone means this evening at 18:00, or tomorrow at 08:00 once evening has come (the Mac's first
    /// Later choice; the full chooser is a later slice).
    func laterTime() -> Date {
        let t = now()
        let evening = calendar.date(bySettingHour: 18, minute: 0, second: 0, of: t) ?? t.addingTimeInterval(3600 * 4)
        if evening > t.addingTimeInterval(1800) { return evening }
        let tomorrow = calendar.date(byAdding: .day, value: 1, to: t) ?? t.addingTimeInterval(86_400)
        return calendar.date(bySettingHour: 8, minute: 0, second: 0, of: tomorrow) ?? tomorrow
    }

    /// Acts on the first card: it leaves the queue at once and an intent goes to the Mac.
    public func choose(_ choice: Choice) {
        guard let card = queue.first else { return }
        choose(choice, card: card)
    }

    /// Acts on any card still in the queue (a swipe in the Mail lanes).
    public func choose(_ choice: Choice, card: MailCard) {
        guard let index = queue.firstIndex(of: card) else { return }
        let verb: ActionIntent.Verb = switch choice {
        case .archive: .archive
        case .later: .later(until: laterTime())
        case .show: .show
        case .holdBack: .holdBack
        }
        let intent = ActionIntent(created: now(), device: deviceID, target: .init(.mail, card.id), verb: verb)
        queue.remove(at: index)
        undoStack.append((card, intent))
        sent.append(intent)
        overlay.acted(on: card.id, intent: intent.id, at: now())
        notice = choice.done
        pulse.commit += 1
        let send = send
        Task { await send(intent) }
    }

    public var canUndo: Bool { !undoStack.isEmpty }

    /// Puts the last card back and takes its intent back, if the Mac has not applied it yet.
    public func undo() {
        guard let last = undoStack.popLast() else { return }
        queue.insert(last.card, at: 0)
        sent.removeAll { $0.id == last.intent.id }
        _ = overlay.receive(ActionAck(intent: last.intent.id, outcome: .withdrawn, message: "", at: now()))
        notice = "Undone"
        pulse.undo += 1
        let withdraw = withdraw
        Task { [weak self] in
            let ok = await withdraw(last.intent.id)
            if !ok { self?.notice = "Your Mac already did that; undo it there" }
        }
    }

    // MARK: Formatting

    /// "4 m", "1 h 5 m": how long something has waited.
    public func waited(since: Date) -> String {
        let m = max(0, Int(now().timeIntervalSince(since) / 60))
        return m < 60 ? "\(m) m" : (m % 60 == 0 ? "\(m / 60) h" : "\(m / 60) h \(m % 60) m")
    }

    func clock(_ d: Date, withDay: Bool = false) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.timeZone = calendar.timeZone
        f.dateFormat = withDay ? "d MMM, HH:mm" : "HH:mm"
        return f.string(from: d)
    }
}
