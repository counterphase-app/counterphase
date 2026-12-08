// The iPhone companion's screens and model (phase 0, docs/ios-companion.md). The screens are rendered on the Mac at an
// iPhone's size (393 × 852 pt) with synthetic data; PNGs are written only when COUNTERPHASE_SNAPSHOTS names a folder.

import Testing
import SwiftUI
import AppKit
import CounterphaseSync
import CounterphaseDesign
import CounterphaseMobileCore
import CounterphaseMobileServices
@testable import CounterphaseMobileUI

@MainActor @Suite struct CompanionModelTests {
    var utc: Calendar { var c = Calendar(identifier: .gregorian); c.timeZone = TimeZone(identifier: "UTC")!; return c }

    @Test func triageTakesACardAndUndoPutsItBack() async {
        let m = CompanionModel.sample(calendar: utc)
        var sent: [ActionIntent] = []
        m.send = { sent.append($0) }
        let first = try! #require(m.current)
        #expect(m.position == "1 of \(m.queueTotal)")
        m.choose(.archive)
        #expect(m.current != first)
        #expect(m.position == "2 of \(m.queueTotal)")
        #expect(m.sent.last?.verb == .archive && m.sent.last?.target == .init(.mail, first.id))
        await Task.yield()
        m.undo()
        #expect(m.current == first)
        #expect(m.sent.isEmpty)
        #expect(m.notice == "Undone")
    }

    @Test func laterMeansThisEveningOrTomorrowMorning() {
        let morning = CompanionModel.sample(calendar: utc)
        morning.choose(.later)
        guard case .later(let until) = morning.sent.last?.verb else { Issue.record("no later"); return }
        #expect(utc.component(.hour, from: until) == 18)
        #expect(utc.isDate(until, inSameDayAs: CompanionSamples.morning))

        let night = CompanionModel.sample(calendar: utc, now: CompanionSamples.morning.addingTimeInterval(13 * 3600))   // 20:40
        night.choose(.later)
        guard case .later(let next) = night.sent.last?.verb else { Issue.record("no later"); return }
        #expect(utc.component(.hour, from: next) == 8)
    }

    @Test func aCardTheMacRefusedComesBackWithItsLine() throws {
        let m = CompanionModel.sample(calendar: utc)
        let first = try #require(m.current)
        m.choose(.archive)
        let intent = try #require(m.sent.last)
        m.receive(ActionAck(intent: intent.id, outcome: .rejected, message: "Mail could not move that message", at: CompanionSamples.morning))
        #expect(m.current == first)
        #expect(m.notice == "Mail could not move that message")
        #expect(!m.canUndo)                       // it is back already; undo would put it back twice
        #expect(m.queue.filter { $0.id == first.id }.count == 1)
    }

    @Test func alreadyDoneStaysAwayWithoutAWord() throws {
        let m = CompanionModel.sample(calendar: utc)
        let first = try #require(m.current)
        m.choose(.archive)
        let intent = try #require(m.sent.last)
        m.receive(ActionAck(intent: intent.id, outcome: .alreadyDone, message: "That mail is no longer in your inbox", at: CompanionSamples.morning))
        #expect(m.current != first)
        #expect(m.notice == CompanionModel.Choice.archive.done)
        // A Brief composed before the Mac's answer, still listing the card, does not bring it back.
        m.receive(CompanionSamples.brief(now: CompanionSamples.morning.addingTimeInterval(-1)))
        m.receive(CompanionSamples.brief(now: CompanionSamples.morning.addingTimeInterval(-0.5)))
        #expect(!m.queue.contains(first))
    }

    @Test func theDemoIsNeverAutomatic() {
        let waiting = CompanionModel.launch(hasKey: false)
        #expect(waiting.mode == .waitingForKey)
        #expect(waiting.brief == nil && waiting.queue.isEmpty)
        waiting.startDemo()
        #expect(waiting.mode == .demo && waiting.brief != nil)
        waiting.endDemo()
        #expect(waiting.mode == .waitingForKey && waiting.brief == nil)
        #expect(CompanionModel.launch(hasKey: true).mode == .live)
        #expect(CompanionModel.launch(hasKey: true).brief == nil)   // live waits for the mirror, never the samples
    }

    @Test func anOlderBriefChangesNothing() {
        let m = CompanionModel.sample(calendar: utc)
        var old = CompanionSamples.brief(now: CompanionSamples.morning.addingTimeInterval(-3600))
        old.greeting = "Old"
        m.receive(old)
        #expect(m.brief?.greeting == "Good morning, Alex")
        var new = CompanionSamples.brief(now: CompanionSamples.morning.addingTimeInterval(60))
        new.greeting = "New"
        m.receive(new)
        #expect(m.brief?.greeting == "New")
    }

    @Test func theUpdatedLineSaysWhenAndFromWhere() {
        let m = CompanionModel.sample(calendar: utc)
        #expect(m.updatedLine == "Updated 07:40 from your Mac")
        #expect(CompanionModel(calendar: utc).updatedLine == "Waiting for your Mac")
    }

    @Test func theShelvesSplitTheReadingItems() {
        let m = CompanionModel.sample(calendar: utc)
        #expect(m.readingItems.allSatisfy { $0.shelf == .readingList })
        m.shelf = .forYou
        #expect(!m.readingItems.isEmpty && m.readingItems.allSatisfy { $0.shelf == .forYou })
    }

    @Test func theColoursAreTheMacs() {
        #expect(CompanionPalette.light == CompanionPalette(.light))
        #expect(CompanionPalette.light.today == Color(token: PaletteTokens.light.today))
    }
}

@MainActor @Suite struct BriefAndTodayModelTests {
    var utc: Calendar { var c = Calendar(identifier: .gregorian); c.timeZone = TimeZone(identifier: "UTC")!; return c }

    @Test func theHeadlineCountsDownToAllClear() {
        let m = CompanionModel.sample(calendar: utc)
        #expect(m.headline == "Five things need you.")          // three Needs you mail, two waiting questions
        #expect(m.bloom == .agents)
        for card in m.briefMail where !card.replies.isEmpty { m.reply(card, with: card.replies[0]) }
        for q in m.waitingQuestions { m.answer(q, with: q.choices[0]) }
        #expect(m.headline == "One thing needs you.")           // the dentist has no chips
        #expect(m.bloom == .mail)
        #expect(m.pulse.allClear == 0)
        m.answer(m.waitingQuestions[0], with: "again")          // already answered: nothing changes
        #expect(m.pulse.sent == 4)
    }

    @Test func answeringTheLastCardSaysAllClearOnceAndUndoTakesItBack() {
        let m = CompanionModel(brief: BriefSnapshot(composed: CompanionSamples.morning, device: "mac", greeting: "Good morning, Alex",
                                                    mail: [CompanionSamples.mail()[0]], worthReading: 2),
                               mode: .demo, calendar: utc, now: { CompanionSamples.morning })
        let card = m.briefMail[0]
        m.reply(card, with: card.replies[0])
        #expect(m.headline == "All clear.")
        #expect(m.pulse.allClear == 1)
        #expect(m.undoWindow?.label == "Reply to Sam Rivera · demo")
        m.undoLast()
        #expect(m.undoWindow == nil)
        #expect(m.pulse.undo == 1)
    }

    @Test func liveChipsStayOffUntilTheirSlice() {
        let m = CompanionModel(brief: CompanionSamples.brief(), mode: .live, calendar: utc, now: { CompanionSamples.morning })
        let card = m.briefMail[0]
        m.reply(card, with: card.replies[0])
        #expect(m.answered.isEmpty && !m.canAnswer)
    }

    @Test func theDemoTodayMergesTheMacsNoteIntoThePhonesEvent() async {
        let m = CompanionModel.sample(calendar: utc)
        await m.today.start()
        let strip = m.today.content(mac: m.brief)
        #expect(strip.events.map(\.title) == ["Design review", "Call with the landlord", "Lunch with Jordan", "Run club"])
        #expect(strip.events.first?.id == "phone-e1")
        #expect(strip.events.first?.prep == "Bring the two venue options.")
        #expect(!m.today.eventsFromMac)
    }

    @Test func aTickedReminderLeavesTheStripAndUndoBringsItBack() async throws {
        let m = CompanionModel.sample(calendar: utc)
        await m.today.start()
        let r = try #require(m.today.content(mac: m.brief).reminders.first)
        #expect(await m.today.tick(r))
        #expect(!m.today.content(mac: m.brief).reminders.contains(r))
        await m.today.reload()
        #expect(!m.today.content(mac: m.brief).reminders.contains { $0.externalID == r.externalID })
        await m.today.untick(r)
        #expect(m.today.content(mac: m.brief).reminders.contains(r))
    }

    @Test func deniedAccessShowsTheMacsCopy() async {
        let fake = FakeCalendarService(access: CalendarAccessState(events: .denied, reminders: .denied))
        let m = CompanionModel(brief: CompanionSamples.brief(), mode: .live, calendarService: fake, calendar: utc,
                               now: { CompanionSamples.morning })
        await m.today.start()
        #expect(m.today.eventsFromMac)
        #expect(m.today.content(mac: m.brief).events.map(\.id) == ["e1", "e2", "e3"])
        await m.today.requestAccess()                    // denied stays denied: never asked again
        #expect(m.today.access.events == .denied)
    }

    @Test func theOrbAddsOnThePhoneAndUndoRemovesIt() async throws {
        let fake = FakeCalendarService(access: .unknown, answer: .granted)
        let m = CompanionModel(mode: .waitingForKey, calendarService: fake, calendar: utc, now: { CompanionSamples.morning })
        await m.today.start()
        m.query = "lunch with Tom Saturday 1pm"
        #expect(m.outcome == .add)
        #expect(m.addDraft?.capsule(now: CompanionSamples.morning, calendar: utc) == "Add event · Tomorrow 13:00")
        m.submit()
        try await waitUntil { !m.added.isEmpty }
        #expect(m.query.isEmpty)
        #expect(await fake.access() == .granted)              // asked once, when adding
        #expect(await fake.allEvents.map(\.title) == ["Lunch with Tom"])
        #expect(m.undoWindow?.label == "Added to Calendar")
        m.undoLast()
        try await waitUntil { m.added.isEmpty }
        #expect(await fake.allEvents.isEmpty)
    }

    @Test func returnDoesNothingYetForAskAndSend() async {
        let m = CompanionModel.sample(calendar: utc)
        m.query = "have Hermes summarise the newsletters"
        #expect(m.outcome == .send)
        m.cycleOutcome()
        #expect(m.outcome == .ask)
        m.submit()
        #expect(m.added.isEmpty && m.query == "have Hermes summarise the newsletters")
        m.queryChanged()
        #expect(m.outcome == .send)
    }

    @Test func theSyncPillTellsTheTruth() {
        let demo = CompanionModel.sample(calendar: utc)
        #expect(demo.syncLine == "Demo")
        var t = CompanionSamples.morning
        let live = CompanionModel(brief: CompanionSamples.brief(), mode: .live, calendar: utc, now: { t })
        #expect(live.syncLine == "Synced 07:40" && !live.syncIsStale)
        t = t.addingTimeInterval(3 * 3600)
        #expect(live.syncLine == "From 07:40 · Mac asleep?" && live.syncIsStale)
        #expect(CompanionModel(mode: .waitingForKey, calendar: utc).syncLine == "Not connected")
    }

    @Test func theAccessoryShowsTheFirstWaitingAgentThenTheNewestRun() {
        let m = CompanionModel.sample(calendar: utc)
        #expect(m.liveAgent?.agent == "Trip planner" && m.liveAgent?.waiting == true)
        for q in m.waitingQuestions { m.answer(q, with: q.choices[0]) }
        #expect(m.liveAgent?.agent == "Hermes" && m.liveAgent?.waiting == false)
    }

    func waitUntil(_ done: @MainActor () -> Bool) async throws {
        for _ in 0..<200 where !done() { try await Task.sleep(for: .milliseconds(10)) }
        #expect(done())
    }
}

/// Plan §5.2 rule 2: custom glass lives in one file. Reads the module's sources.
@Suite struct GlassRuleTests {
    static let module = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().appendingPathComponent("Sources/CounterphaseMobileUI")

    @Test func glassAppearsOnlyInCompanionGlass() throws {
        let files = try #require(FileManager.default.enumerator(at: Self.module, includingPropertiesForKeys: nil))
            .compactMap { $0 as? URL }.filter { $0.pathExtension == "swift" }
        #expect(files.count > 10)
        let banned = ["glassEffect", "GlassEffectContainer", "buttonStyle(.glass", ".glassProminent", "Glass.regular"]
        var offenders: [String] = []
        for f in files where f.lastPathComponent != "CompanionGlass.swift" {
            let text = try String(contentsOf: f, encoding: .utf8)
            for b in banned where text.contains(b) { offenders.append("\(f.lastPathComponent): \(b)") }
        }
        #expect(offenders.isEmpty, "Glass outside Glass/CompanionGlass.swift: \(offenders)")
        let glass = try String(contentsOf: Self.module.appendingPathComponent("Glass/CompanionGlass.swift"), encoding: .utf8)
        #expect(glass.contains("glassEffect("))
    }
}

@MainActor @Suite(.serialized) struct CompanionSnapshotTests {
    static let size = CGSize(width: 393, height: 852)
    var utc: Calendar { var c = Calendar(identifier: .gregorian); c.timeZone = TimeZone(identifier: "UTC")!; return c }

    /// Renders on the Mac at an iPhone's width with flat chrome (glass as `card2`, the sky still). `height`: the phone's
    /// screen, or taller for a page that scrolls. `largestText`: AX5, the largest Dynamic Type size.
    func write(_ name: String, _ view: some View, scheme: ColorScheme, height: CGFloat = CompanionSnapshotTests.size.height,
               largestText: Bool = false, model: CompanionModel? = nil) throws {
        let p = CompanionPalette.forScheme(scheme)
        CompanionType.macLargest = largestText
        defer { CompanionType.macLargest = false }
        let framed = VStack(spacing: 0) { view.fixedSize(horizontal: false, vertical: true); Spacer(minLength: 0) }
            .padding(.top, 54)                                  // the status bar's height
            .frame(width: Self.size.width, height: height, alignment: .top)
            .ambientBackground(bloom: model?.bloom == nil ? nil : p.agents, now: { CompanionSamples.morning },
                               zone: TimeZone(identifier: "Europe/London")!)
            .environment(\.colorScheme, scheme)
            .environment(\.companionPalette, p)
            .environment(\.companionFlatChrome, true)
            .environment(\.dynamicTypeSize, largestText ? .accessibility5 : .large)
        let renderer = ImageRenderer(content: framed)
        let scale: CGFloat = largestText ? 1.5 : 3           // AX5 pages are very tall
        renderer.scale = scale
        let image = try #require(renderer.cgImage, "render \(name)")
        #expect(abs(Double(image.width) - Self.size.width * scale) <= 1)
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_SNAPSHOTS"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name).png"))
    }

    func started() async -> CompanionModel {
        let m = CompanionModel.sample(calendar: utc)
        await m.today.start()
        return m
    }

    @Test(arguments: [ColorScheme.light, .dark])
    func theScreens(_ scheme: ColorScheme) async throws {
        let s = scheme == .dark ? "dark" : "light"
        let m = await started()
        try write("companion-brief-\(s)", BriefScreen(model: m), scheme: scheme, height: 1500, model: m)
        try write("companion-mail-\(s)", MailScreen(model: m), scheme: scheme)
        try write("companion-agents-\(s)", AgentsScreen(model: m), scheme: scheme)
        try write("companion-reading-\(s)", ReadingScreen(model: m), scheme: scheme)
        try write("companion-ask-\(s)", AskScreen(model: m), scheme: scheme)
        try write("companion-triage-\(s)", TriageScreen(model: m), scheme: scheme)
    }

    @Test func theLargestTextSize() async throws {
        let m = await started()
        try write("companion-brief-ax5", BriefScreen(model: m), scheme: .light, height: 9000, largestText: true, model: m)
        try write("companion-agents-ax5", AgentsScreen(model: m), scheme: .dark, height: 4000, largestText: true)
    }

    @Test func theWaitingBriefWithCalendarStates() async throws {
        let unknown = CompanionModel(mode: .waitingForKey, calendarService: FakeCalendarService(access: .unknown),
                                     calendar: utc, now: { CompanionSamples.morning })
        await unknown.today.start()
        try write("companion-waiting-light", BriefScreen(model: unknown), scheme: .light, height: 1000)
        let denied = CompanionModel(brief: CompanionSamples.brief(), mode: .live,
                                    calendarService: FakeCalendarService(access: CalendarAccessState(events: .denied, reminders: .denied)),
                                    calendar: utc, now: { CompanionSamples.morning })
        await denied.today.start()
        try write("companion-brief-denied-dark", BriefScreen(model: denied), scheme: .dark, height: 600)
        try write("companion-welcome-dark", WelcomeContent(), scheme: .dark)
    }

    @Test func theBriefAfterEverythingIsAnswered() async throws {
        let m = await started()
        for card in m.briefMail where !card.replies.isEmpty { m.reply(card, with: card.replies[0]) }
        for q in m.waitingQuestions { m.answer(q, with: q.choices[0]) }
        try write("companion-brief-answered-light", BriefScreen(model: m), scheme: .light, height: 1300, model: m)
    }

    @Test func triageAfterAChoiceAndWhenClear() throws {
        let m = CompanionModel.sample(calendar: utc)
        m.choose(.archive)
        try write("companion-triage-undo-light", TriageScreen(model: m), scheme: .light)
        while m.current != nil { m.choose(.archive) }
        try write("companion-triage-clear-light", TriageScreen(model: m), scheme: .light)
    }
}
