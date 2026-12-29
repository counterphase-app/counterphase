// Hand to agent on every surface (docs/proposals/2026-12-06-hand-to-agent-inline.md, slices 2 to 7): ⇧A opens the
// composer in the item's own slot in the Mail reader, Feeds, the Brief and the Agenda's details; surfaces without a
// slot fall back to the sheet; hidden and blocked items never open it; a reply box and a composer never show together;
// an answer becomes a reply draft that is never sent; the reader's selection goes along; and the old window is gone.
// Fixture shell, a fake Hermes; synthetic data only. No window is opened.

import AppKit
import CounterphaseCore
import CounterphaseDispatch
import CounterphaseMail
import CounterphaseModels
import CounterphaseStore
import Foundation
import SwiftUI
import Testing
@testable import CounterphaseUI

@MainActor
struct SurfaceFixture {
    let handover: HandoverFixture
    let shell: ShellModel
    let actions = PreviewMailActions()
    var model: AgentSendModel { handover.model }

    init(tab: ShellTab, show: Bool = true) throws {
        handover = try HandoverFixture(now: { MailFixtures.now })
        let reminders = RemindersViewModel.fixtures(records: UpcomingFixtures.reminderRecords)
        shell = ShellModel(tab: tab,
                           mail: MailViewModel(items: MailFixtures.items, actions: actions, clock: MailFixtures.clock, body: { MailFixtures.body($0) }),
                           reminders: reminders, brief: BriefFixtures.model(mailActions: actions), agents: .fixtures(), social: .fixtures(),
                           upcoming: .fixtures(reminders: reminders))
        let services = MemoryKnowledgeServices()
        services.settings.showHandover = show ? .on : .off
        shell.knowledge.services = services
        shell.knowledge.platform = .inert
        shell.knowledge.refreshAvailability()
        handover.model.knowledge = shell.knowledge
        shell.attachHandover(handover.model)
        shell.selectionProbe = nil
    }

    func shiftA() -> Bool { shell.handleKnowledgeKey(.char("A")) }

    /// The first mail in the list, selected as a click on its row does (the reader is not open yet).
    func selectFirstMail() throws -> MailItem {
        let row = try #require(shell.mail.rows.first { $0.item != nil })
        shell.mail.select(row.id)
        return try #require(shell.mail.current)
    }
}

/// The page behind a slot, as a reader or a card gives it.
private struct SlotBackdrop<Content: View>: View {
    @Environment(\.apPalette) private var p
    @ViewBuilder var content: Content
    var body: some View {
        VStack(spacing: 0) { content; Spacer(minLength: 0) }.frame(maxWidth: .infinity, maxHeight: .infinity).background(p.background)
    }
}

@MainActor
@Suite struct HandoverSurfaceTests {
    // MARK: Mail

    @Test func shiftAOpensTheComposerOnceInTheMailReader() throws {
        let f = try SurfaceFixture(tab: .mail)
        let item = try f.selectFirstMail()
        let key = KnowledgeSubject.mailKey(item)
        #expect(f.shiftA())
        let s = try #require(f.model.session)
        #expect(s.slot == key && f.model.slotState(key) == .composing)
        #expect(f.shell.mail.openItem?.id == item.id, "the reader shows the mail the composer is about")
        #expect(f.shell.knowledge.handover == nil, "no sheet and no window")
        #expect(s.item?.subject.title == item.subject)
        // Again: the same composer; nothing opens twice.
        #expect(f.shiftA() && f.model.session === s)
        // Esc closes it and keeps what was typed.
        s.prompt = "Draft a reply"
        #expect(f.shell.handleKnowledgeKey(.escape))
        #expect(f.model.session == nil)
        #expect(f.shiftA() && f.model.session?.prompt == "Draft a reply")
    }

    @Test func theComposerGetsTheMailsTextAndThreadFromTheStore() async throws {
        let f = try SurfaceFixture(tab: .mail)
        let item = try f.selectFirstMail()
        let key = KnowledgeSubject.mailKey(item)
        let services = try #require(f.shell.knowledge.services as? MemoryKnowledgeServices)
        services.bodies[key] = "The whole message, as stored."
        services.threads[key] = [HandoverThreadTurn(sender: "You", date: MailFixtures.now.addingTimeInterval(-7200), text: "What I wrote before.")]
        #expect(f.shiftA())
        for _ in 0..<200 where f.model.session?.item?.body == nil || f.model.session?.item?.thread.isEmpty == true {
            try? await Task.sleep(for: .milliseconds(10))
        }
        let s = try #require(f.model.session)
        #expect(s.item?.body == "The whole message, as stored." && s.item?.thread.count == 1)
        let packet = try #require(s.packet)
        #expect(packet.contains("The whole message, as stored.") && packet.contains("## Previous messages in this thread") && packet.contains("What I wrote before."))
        #expect(s.whatGoes == "full mail with 1 earlier message")
    }

    @Test func aReplyAndAHandOverNeverShowTogetherAndBothKeepTheirWords() throws {
        let f = try SurfaceFixture(tab: .mail)
        let item = try #require(f.shell.mail.items.first { f.shell.mail.canReply($0) })
        let key = KnowledgeSubject.mailKey(item)
        f.shell.mail.startReply(item)
        var reply = try #require(f.shell.mail.compose)
        reply.text = "Half a reply."
        f.shell.mail.compose = reply
        // Hand to agent while replying: the composer takes the slot; the reply is kept, folded away.
        f.shell.knowledge.handOver(.mail(item))
        #expect(f.model.composing == key && f.shell.mail.compose?.text == "Half a reply.")
        f.model.session?.prompt = "Check the dates first"
        // Reply again: the composer folds away with its words; the reply is back as it was.
        f.shell.mail.startReply(item)
        #expect(f.model.session == nil && f.model.drafts[key] == "Check the dates first")
        #expect(f.shell.mail.compose?.text == "Half a reply." && f.shell.mail.compose?.itemID == item.id)
    }

    @Test func useAsReplyFillsTheReplyAndSendsNothing() async throws {
        let f = try SurfaceFixture(tab: .brief)
        let item = try #require(f.shell.mail.items.first { f.shell.mail.canReply($0) })
        let key = KnowledgeSubject.mailKey(item)
        #expect(f.model.useAsReply?(key, "  Dear Grace,\nYes, I can come on Friday.  ") == true)
        #expect(f.shell.tab == .mail && f.shell.mail.openItem?.id == item.id)
        let compose = try #require(f.shell.mail.compose)
        #expect(compose.itemID == item.id && compose.text == "Dear Grace,\nYes, I can come on Friday.")
        #expect(await f.actions.sends.isEmpty, "the draft waits for the reader; nothing is sent")
        #expect(await f.actions.drafts.isEmpty)
        #expect(SendStubHermes.posts(f.handover.host).isEmpty)
        // What was already typed stays under the answer.
        #expect(f.shell.useAsReply(itemKey: key, text: "A second draft."))
        #expect(f.shell.mail.compose?.text == "A second draft.\n\nDear Grace,\nYes, I can come on Friday.")
        // A mail that is gone, or an empty answer: nothing happens, and it says so.
        #expect(!f.shell.useAsReply(itemKey: "<gone@example.test>", text: "x"))
        #expect(!f.shell.useAsReply(itemKey: key, text: "   "))
    }

    // MARK: Selection

    @Test func theReadersSelectionGoesAlongInsideTheFence() throws {
        let f = try SurfaceFixture(tab: .mail)
        _ = try f.selectFirstMail()
        f.shell.selectionProbe = { "  Can you walk with the group from 9:00?  " }
        #expect(f.shiftA())
        let s = try #require(f.model.session)
        #expect(s.item?.selection == "Can you walk with the group from 9:00?")
        #expect(s.parts.contains(.selection) && s.whatGoes.hasSuffix(", your selection first"))
        let packet = try #require(s.packet)
        let start = try #require(packet.range(of: s.fence.start, options: .backwards))
        let sel = try #require(packet.range(of: "## Selection"))
        #expect(start.upperBound < sel.lowerBound && packet.contains("Can you walk with the group from 9:00?"))
        s.includes.selection = false
        #expect(s.packet?.contains("## Selection") == false)
        // A stray click's worth of text is not a selection; a huge one is cut.
        let subject = try #require(f.shell.knowledgeSubject())
        f.shell.selectionProbe = { "ok" }
        #expect(f.shell.readerSelection(for: subject) == nil)
        f.shell.selectionProbe = { String(repeating: "x", count: 50_000) }
        #expect(f.shell.readerSelection(for: subject)?.count == HandoverSelection.maxCharacters)
        f.shell.selectionProbe = nil
        #expect(f.shell.readerSelection(for: subject) == nil)
    }

    // MARK: Hidden, blocked

    @Test func hiddenMeansNoKeyNoComposer() throws {
        let f = try SurfaceFixture(tab: .mail, show: false)
        #expect(!f.shell.knowledge.showsHandOver)
        #expect(!f.shiftA(), "the key passes on")
        #expect(f.model.session == nil && f.shell.knowledge.handover == nil)
        #expect(!f.shell.knowledgeActions.canHandOver, "no pill, no menu item")
    }

    @Test func aSourceAIMayNotUseNeverOpensTheComposer() throws {
        let f = try SurfaceFixture(tab: .brief)
        var item = SocialItem(id: 1, feedID: 1, creator: "Writer", title: "A post", link: URL(string: "https://example.org/1"),
                              published: MailFixtures.now.addingTimeInterval(-3600), text: "", kind: .blog, seen: false)
        item.sourceTitle = "Source 1"
        item.aiBlocked = "Not summarised: this source's terms"
        let social = SocialModel(items: [item], feeds: 1, now: { MailFixtures.now })
        social.favourites = FeedFavourites(["Source 1"])
        f.shell.brief.feeds = social
        f.shell.brief.repickFeeds()
        f.shell.brief.hoveredFeedID = 1
        #expect(f.shiftA(), "the key is taken")
        #expect(f.model.session == nil && f.shell.knowledge.handover == nil)
        #expect(f.shell.brief.status == "Not summarised: this source's terms")
    }

    // MARK: Brief

    @Test func onTheBriefTheComposerOpensUnderTheCardOrRow() throws {
        let f = try SurfaceFixture(tab: .brief)
        var a = SocialItem(id: 2, feedID: 2, creator: "Writer 2", title: "Item 2", link: URL(string: "https://example.org/2"),
                           published: MailFixtures.now.addingTimeInterval(-3600), text: "", kind: .blog, seen: false)
        a.sourceTitle = "Source 2"
        let social = SocialModel(items: [a], feeds: 1, now: { MailFixtures.now })
        social.favourites = FeedFavourites(["Source 2"])
        f.shell.brief.feeds = social
        f.shell.brief.repickFeeds()
        // A feed row under the pointer.
        f.shell.brief.hoveredFeedID = 2
        #expect(f.shiftA() && f.model.composing == "feed:2:2" && f.shell.knowledge.handover == nil)
        #expect(f.shell.brief.handoverKeys.contains("feed:2:2"))
        // Each kind of card hosts its own slot; the details popover closes so it does not cover the composer.
        f.shell.brief.hoveredFeedID = nil
        for card in f.shell.brief.cards {
            let subject = f.shell.brief.subject(for: card)
            let knowledge: KnowledgeSubject = switch card {
            case .mail(let m): .mail(m)
            case .event(let e): .event(e, timeZone: f.shell.brief.calendar.timeZone)
            case .reminder(let r): .reminder(r)
            }
            _ = subject
            f.shell.brief.showDetail(card.id)
            #expect(f.shell.hostHandover(knowledge), "\(card.id)")
            #expect(f.shell.brief.detailID == nil)
            f.shell.knowledge.handOver(knowledge)
            #expect(f.model.composing == knowledge.key && f.shell.brief.handoverKeys.contains(knowledge.key), "\(card.id)")
        }
        #expect(Set(f.shell.brief.cards.map { card -> String in
            switch card { case .mail: "mail"; case .event: "event"; case .reminder: "reminder" }
        }).count >= 2, "the fixture Brief shows more than one kind of card")
        // An item the Brief does not show has no slot here: the sheet.
        let stranger = KnowledgeSubject(key: "stranger@example.test", kind: .mail, title: "Elsewhere", date: MailFixtures.now)
        #expect(!f.shell.hostHandover(stranger))
    }

    @Test func theBriefListsARequestOnceOnItsItem() throws {
        let f = try SurfaceFixture(tab: .brief)
        let card = try #require(f.shell.brief.cards.first { $0.mail != nil })
        let key = KnowledgeSubject.mailKey(try #require(card.mail))
        try f.handover.store.insertDispatch(f.handover.row("on-brief", item: key, at: MailFixtures.now.addingTimeInterval(-60)))
        try f.handover.store.insertDispatch(f.handover.row("elsewhere", item: "<elsewhere@example.test>", at: MailFixtures.now.addingTimeInterval(-30)))
        f.model.reloadLog()
        #expect(Set(f.model.briefRequests.map(\.sendID)) == ["on-brief", "elsewhere"])
        #expect(f.model.briefRequests(onBrief: f.shell.brief.handoverKeys).map(\.sendID) == ["elsewhere"], "the card's own slot shows it")
        if case .request(let cue) = f.model.slotState(key) { #expect(cue.sendID == "on-brief") } else { Issue.record("the card's slot is empty") }
        #expect(f.shell.brief.extras.sentRequests, "the other request still shows under Your agents")
    }

    // MARK: Agenda

    @Test func onTheAgendaTheComposerOpensInTheItemsDetails() async throws {
        let f = try SurfaceFixture(tab: .reminders)
        await f.shell.reminders.refresh(requestAccess: true)
        await f.shell.upcoming.start()
        await f.shell.upcoming.settle()
        func find(_ match: (UpcomingItem) -> Bool) -> (row: UpcomingItem, day: Int)? {
            for day in 0..<21 { if let row = f.shell.upcoming.rows(for: day).first(where: match) { return (row, day) } }
            return nil
        }
        let reminder = try #require(find { $0.reminder != nil && !$0.isDone })
        let event = try #require(find { $0.event != nil && ($0.kind == .event || $0.kind == .allDay) })
        for (row, day) in [reminder, event] {
            f.shell.upcoming.select(row.id, on: day)
            #expect(f.shell.upcoming.selected?.id == row.id)
            let subject = try #require(f.shell.knowledgeSubject())
            #expect(subject.key == ShellModel.handoverKey(row))
            #expect(subject.kind == (row.reminder != nil ? .reminder : .event))
            #expect(f.shiftA())
            #expect(f.shell.upcoming.detailID == row.id, "the details open beside the row and host the composer")
            #expect(f.model.composing == subject.key && f.shell.knowledge.handover == nil)
            #expect(f.shell.upcoming.detailActions(row).handOver)
        }
        // A parcel has nothing to hand over.
        if let parcel = find({ $0.kind == .parcel }) {
            f.shell.upcoming.select(parcel.row.id, on: parcel.day)
            #expect(f.shell.upcoming.selected?.kind == .parcel && f.shell.knowledgeSubject() == nil)
        }
        // The Brief's popover leaves the slot to the row under it.
        let card = try #require(f.shell.brief.cards.first { $0.mail == nil })
        #expect(!f.shell.brief.detailActions(card).handOver)
    }

    @Test func eventsAndRemindersCarryWhatCalendarAndRemindersHold() async throws {
        let cal = MailFixtures.clock.calendar
        let start = MailFixtures.now.addingTimeInterval(86_400)
        let event = EventDetail(id: "EV-1", title: "Allotment committee", start: start, end: start.addingTimeInterval(3600), location: "Site office",
                                calendar: "Home", url: URL(string: "https://fieldnotes.example.org/agenda"),
                                notes: "Bring the plot map.\nAgenda: water butts, seed swap.", organiser: "Rowan Vale",
                                attendees: (1...45).map { "Person \($0)" }, repeatRule: RepeatRule(.monthly))
        let context = HandoverCalendarContext.event(event, calendar: cal)
        #expect(context.body == "Bring the plot map.\nAgenda: water butts, seed swap.")
        let fields = Dictionary(uniqueKeysWithValues: context.details.map { ($0.label, $0.value) })
        #expect(fields["Organiser"] == "Rowan Vale" && fields["Repeats"] == RepeatRule(.monthly).text(calendar: cal))
        #expect(fields["Invited"]?.hasPrefix("Person 1, Person 2") == true && fields["Invited"]?.hasSuffix("Person 40 and 5 more") == true)
        #expect(fields["Meeting link"] == "https://fieldnotes.example.org/agenda" && fields["Link"] == nil, "the link is named once")
        // The row's own details stay; a field of the same label is replaced, not doubled.
        let reminder = ReminderDetail(id: "R-1", title: "Pay the plot fee", notes: "Reference PLOT-14B.", url: URL(string: "https://fieldnotes.example.org/pay"),
                                      priority: 1, repeatRule: RepeatRule(.yearly))
        let own = [HandoverField("List", "Home"), HandoverField("Recurrence", "Repeats")]
        let merged = HandoverCalendarContext.reminder(reminder, calendar: cal).merged(into: own)
        #expect(merged.map(\.label) == ["List", "Recurrence", "Priority", "Link"])
        #expect(merged[1].value == RepeatRule(.yearly).text(calendar: cal) && merged[2].value == "High")
        // Read through the same reader as the details popover, by the item's key; without one, what the row knows goes.
        let details = InMemoryCalendarDetails(reminders: [reminder], events: [event])
        let r = KnowledgeSubject(key: "reminder:R-1", kind: .reminder, title: "Pay the plot fee", date: start)
        #expect(await HandoverCalendarContext.read(r, details: details, own: "Row note.").body == "Reference PLOT-14B.")
        #expect(await HandoverCalendarContext.read(r, details: nil, own: "Row note.") == HandoverContext(body: "Row note."))
        let e = KnowledgeSubject(key: "event:EV-1:\(Int(start.timeIntervalSince1970))", kind: .event, title: "Allotment committee", date: start)
        #expect(await HandoverCalendarContext.read(e, details: details, own: nil).details.contains(HandoverField("Organiser", "Rowan Vale")))
        // In the packet they sit inside the fence with the rest.
        var subject = e
        subject.details = context.merged(into: [HandoverField("Where", "Site office")])
        let fence = UntrustedFence.handover(nonce: "feed12345678")
        let packet = HandoverPacket.markdown(HandoverItem(subject: subject, body: context.body), includes: HandoverIncludes(), prompt: "Prepare me.",
                                             target: .other, now: MailFixtures.now, timeZone: cal.timeZone, fence: fence)
        let fenceStart = try #require(packet.range(of: fence.start, options: .backwards))
        for piece in ["- Where: Site office", "- Organiser: Rowan Vale", "- Invited: Person 1,", "Bring the plot map."] {
            #expect(try #require(packet.range(of: piece)).lowerBound > fenceStart.upperBound, "\(piece)")
        }
    }

    // MARK: No slot: the sheet; no window anywhere

    @Test func surfacesWithoutASlotUseTheSheet() async throws {
        let f = try SurfaceFixture(tab: .agents)
        let subject = KnowledgeSubject(key: "agent:t3:thread-1", kind: .agent, title: "A thread", date: MailFixtures.now)
        #expect(!f.shell.hostHandover(subject))
        f.shell.knowledge.handOver(subject)
        for _ in 0..<100 where f.shell.knowledge.handover == nil { try? await Task.sleep(for: .milliseconds(10)) }
        #expect(f.shell.knowledge.handover?.item.subject.key == subject.key && f.model.session == nil)
    }

    @Test func askAnAgentGoesToTheAgentsBar() throws {
        let f = try SurfaceFixture(tab: .mail)
        f.model.compose(nil).prompt = "Half a thought"
        let focus = f.shell.agents.page.barFocus
        f.shell.askAnAgent(text: "Book a table for Friday")
        #expect(f.shell.tab == .agents && f.model.session == nil, "no composer floats over the page")
        if f.shell.agents.agentRows.contains(where: { $0.ask != nil }) {
            #expect(f.shell.agents.page.barFocus == focus + 1 && f.shell.agents.page.barText == "Book a table for Friday")
        }
    }

    @Test func theOldWindowIsGone() throws {
        // Slice 6: nothing in the package or the app refers to the pop-up window or its model state.
        let tests = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        let package = tests.deletingLastPathComponent().deletingLastPathComponent()
        let roots = [package.appendingPathComponent("Sources"), package.deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("CounterphaseApp")]
        var seen = 0
        for root in roots {
            guard let files = FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil) else { continue }
            for case let url as URL in files where url.pathExtension == "swift" {
                let text = try String(contentsOf: url, encoding: .utf8)
                seen += 1
                for gone in ["AgentSendWindow", "AgentSendView(", "openSendWindow", "NSPanel(contentRect"] where url.lastPathComponent != "HandoverSurfaceTests.swift" {
                    if gone == "NSPanel(contentRect" && !url.path.contains("/Agents/Dispatch/") { continue }
                    #expect(!text.contains(gone), "\(url.lastPathComponent) still has \(gone)")
                }
            }
        }
        #expect(seen > 200, "the sources were read (\(seen) files)")
    }

    // MARK: Snapshots

    func render(_ name: String, scheme: ColorScheme, width: CGFloat, height: CGFloat, _ view: some View) throws {
        let content = view.counterphaseTheme().environment(\.colorScheme, scheme).environment(\.apStaticRendering, true)
            .frame(width: width, height: height, alignment: .top)
        let renderer = ImageRenderer(content: content)
        renderer.scale = 2
        let image = try #require(renderer.cgImage, "render \(name)")
        #expect(image.width == Int(width * 2))
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_HANDOVER_SNAPSHOTS"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("handover-\(name)-\(Int(width))-\(scheme == .dark ? "dark" : "light").png"))
    }

    @Test(arguments: [ColorScheme.light, .dark])
    func slotSnapshots(_ scheme: ColorScheme) throws {
        let f = try HandoverFixture()
        let m = f.model
        var item = HandoverFixture.mail()
        item.thread = (1...3).map { HandoverThreadTurn(sender: "Sam <sam@example.test>", date: HandoverFixture.start.addingTimeInterval(TimeInterval(-86_400 * $0)),
                                                       text: "Earlier message \($0).") }
        let subject = item.subject
        func slot(_ density: HandoverDensity) -> some View {
            SlotBackdrop {
                HandoverSlot(subject, density: density, insets: EdgeInsets(top: 12, leading: 16, bottom: 12, trailing: 16))
                    .environment(\.agentRequests, m).environment(\.knowledgeCenter, f.center)
            }
        }
        for width in [520.0, 760.0] {
            // Composing, the first time to this address: What goes is open.
            let s = m.compose(item)
            s.prompt = "Draft a reply in my voice."
            try render("composer-first-use", scheme: scheme, width: width, height: 620, slot(.regular))
            s.drawerOpen = false
            try render("composer", scheme: scheme, width: width, height: 260, slot(.regular))
            try render("composer-compact", scheme: scheme, width: width, height: 220, slot(.compact))
            m.closeComposer()
            m.drafts[subject.key] = nil
        }
        // Working, then answered, then the answer open.
        try f.store.insertDispatch(f.row("s1", item: subject.key, title: "Draft a reply in my voice"))
        m.reloadLog()
        for width in [520.0, 760.0] { try render("strip-working", scheme: scheme, width: width, height: 80, slot(.regular)) }
        try f.store.insertDispatch(f.row("s2", run: "completed", reply: "Dear Rowan,\n\nYes, I will renew for another year.\n\n- The 14th suits me.\n- Same terms.",
                                         item: subject.key, title: "Draft a reply in my voice", at: HandoverFixture.start.addingTimeInterval(60)))
        m.reloadLog()
        for width in [520.0, 760.0] {
            m.setAnswerOpen(false, slot: subject.key)
            try render("strip-answered", scheme: scheme, width: width, height: 80, slot(.regular))
            m.setAnswerOpen(true, slot: subject.key)
            try render("answer", scheme: scheme, width: width, height: 360, slot(.regular))
            try render("answer-compact", scheme: scheme, width: width, height: 300, slot(.compact))
        }
        #expect(!m.isViewed("s2"), "a render is not a read")
        // An idle slot draws nothing.
        let other = HandoverSlot(HandoverFixture.feed().subject).environment(\.agentRequests, m)
        try render("idle", scheme: scheme, width: 520, height: 40, other)
        #expect(m.slotState("feed:3:9") == .idle)
    }
}
