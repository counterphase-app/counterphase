// The Brief: what a PA would tell you right now, and nothing more. The greeting, the date and time and the weather
// chip, then Today as an agenda (with the day's own rows: parcels arriving, your flight, a countdown on its day),
// To process, Your agents, From your favourites and From your feeds (or the Feeds line when nothing is picked), ending
// with what Counterphase held back. Empty sections are left out.

import SwiftUI
import CounterphaseConfig
import AppKit
import Combine
import CounterphaseCore

public struct BriefView: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apConfig) private var config
    @Environment(\.apStaticRendering) private var staticRendering
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Bindable var model: BriefModel
    @State private var initialRevealDone = false
    @State private var fallbackQuickAddOpen = false

    public init(model: BriefModel) { self.model = model }

    public var body: some View {
        Group {
            if staticRendering {
                Color.clear
                    .overlay(alignment: .top) { feed.fixedSize(horizontal: false, vertical: true) }
                    .clipped()
            } else {
                ScrollViewReader { proxy in
                    ScrollView {
                        // Times on the strip and the countdowns move on their own; nothing else changes under you.
                        TimelineView(.periodic(from: .now, by: 20)) { _ in feed }
                            // A card that leaves after an action fades out and the rest close up; none with Reduce Motion.
                            .animation(reduceMotion ? nil : .easeOut(duration: 0.18), value: model.content.cards.map(\.id))
                    }
                    .onChange(of: model.selectedID) { _, id in
                        guard let id else { return }
                        withAnimation(.easeOut(duration: 0.12)) { proxy.scrollTo(id) }
                    }
                }
                .onAppear { model.noteVisit(); model.refresh() }
                .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
                    model.noteVisit(); model.activated()
                }
                .onReceive(NotificationCenter.default.publisher(for: NSApplication.didResignActiveNotification)) { _ in model.noteVisit() }
                .onReceive(NotificationCenter.default.publisher(for: UserDefaults.didChangeNotification).receive(on: RunLoop.main)) { _ in
                    model.reloadCalmness()
                }
                .task {
                    // Safety cap on first cold load: never hold the Brief longer than 5 s if an upstream server is slow.
                    if !initialRevealDone {
                        let deadline = ContinuousClock.now + .seconds(5)
                        while !Task.isCancelled && !initialRevealDone {
                            if !model.isWaitingOnSources || ContinuousClock.now >= deadline {
                                withAnimation(reduceMotion ? nil : .easeOut(duration: 0.25)) {
                                    initialRevealDone = true
                                }
                                break
                            }
                            try? await Task.sleep(for: .milliseconds(250))
                        }
                    }
                    while !Task.isCancelled {
                        try? await Task.sleep(for: .seconds(120))
                        if Task.isCancelled { break }
                        if NSApp.isActive { model.noteVisit() }      // only while you are here: a break is time away
                        model.refresh()
                    }
                }
            }
        }
        .background(p.background)
        .overlay(alignment: .bottom) { BriefMailDragDropDock(model: model) }
        // A thumbs down took the card off the Brief: its bar floats here until it closes (Undo brings the card back).
        .overlay(alignment: .bottom) { FeedbackLeftDock(.brief) }
    }

    private var feed: some View {
        let c = model.content
        let now = model.now()
        let pb = model.personal?.brief ?? PersonalBrief()     // R4
        let stamp = Timestamp(now.timeIntervalSince1970)
        return VStack(alignment: .leading, spacing: 0) {
            BriefHero(model: model, now: now)
            if let adding = model.addingLine {
                BriefAddingLine(text: adding)
                    .padding(.top, 4)
                    .transition(.opacity)
            }
            AskBar(model: model.ask, tint: p.voice, openSettings: model.openSettings.map { open in { open(.models) } })
                .padding(.top, 12)
                // ⌘K puts the keyboard in Ask, as it does in the bar on every other page.
                .background {
                    Button("Ask") { model.ask.focus() }.keyboardShortcut("k", modifiers: .command)
                        .opacity(0).frame(width: 0, height: 0).accessibilityHidden(true)
                }
                .popover(isPresented: $fallbackQuickAddOpen, arrowEdge: .bottom) {
                    if let quick = model.quickAdd {
                        QuickAddBar(model: quick)
                            .padding(14)
                            .frame(width: 460)
                    }
                }
                .onChange(of: model.ask.quickAddRequest) { _, _ in
                    // If the Today section isn't mounted (e.g. zero events/reminders today), open Quick Add here
                    // so creating a calendar event from the Brief Omnibar never fails silently.
                    if !c.showsToday && pb.today.isEmpty && model.dayRows(now: now).isEmpty {
                        fallbackQuickAddOpen = true
                    }
                }
            let holdingInitialLoad = !staticRendering && !initialRevealDone && model.isWaitingOnSources
            if holdingInitialLoad {
                FirstLoadCard(
                    tint: p.voice,
                    title: "Your brief is in the oven…",
                    detail: "Hang tight — pulling together your mail, feeds, and what matters."
                )
                .padding(.top, 36)
                .transition(.opacity)
            }

            // The PA's note on the day (BriefOverview.swift): only with a model, items and text (or the first one
            // being written); never an empty box.
            if !holdingInitialLoad, BriefOverviewCard.shows(model.overview, staticRendering: staticRendering) {
                let overviewSources = model.overview.text.map { model.overviewSources(for: $0) } ?? []
                BriefOverviewCard(model: model.overview, sources: overviewSources)
                    .padding(.top, 14)
                    .transition(.opacity)
            }
            // Attention first: an agent waiting on a decision shows before the day's agenda.
            if !holdingInitialLoad, let agents = model.agents, BriefAgentsNeedYou.shows(agents) {
                BriefAgentsNeedYou(agents: agents, brief: model) { model.navigate(.agentsTab) }
                    .padding(.top, 30)
            }

            let dayRows = model.dayRows(now: now)
            if !holdingInitialLoad, c.showsToday || !pb.today.isEmpty || !dayRows.isEmpty {
                let heading = TileHeading.compute(events: c.events, reminders: c.reminders.count, now: stamp, calendar: model.calendar)
                VStack(alignment: .leading, spacing: 0) {
                    ClearableHeader(model: model, section: .today) {
                        SectionHeader(icon: .today, title: heading.title == SectionID.briefToday.builtIn.title ? config.section(.briefToday).title : heading.title,
                                      subtitle: heading.title == SectionID.briefToday.builtIn.title ? config.section(.briefToday).subtitle : heading.subtitle, tint: p.today,
                                      link: c.remindersMore > 0 ? "\(c.remindersMore) more due" : "Agenda",
                                      onLink: { model.navigate(.remindersTab) })
                    } trailing: {
                        if let quick = model.quickAdd { BriefQuickAddButton(quickAdd: quick) }     // Agenda's quick add
                    }
                    .padding(.bottom, 12)
                    if !c.agenda.isEmpty || !dayRows.isEmpty {
                        BriefAgendaList(model: model, days: c.agenda, now: stamp, dayRows: dayRows)
                    }
                    if let personal = model.personal, !pb.today.isEmpty {
                        VStack(spacing: 6) {
                            ForEach(pb.today.prefix(PersonalBrief.cap)) { e in
                                PersonalEntryRow(entry: e, now: now, calendar: model.calendar, model: personal)
                            }
                        }
                        .padding(.top, c.events.isEmpty && c.reminders.isEmpty ? 0 : 10)
                    }
                    ForEach(c.errors, id: \.self) { e in
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            Text(e).font(.system(size: 12.5)).foregroundStyle(p.faint)
                            if let url = BriefContent.privacyLink(for: e) {
                                Button("Allow in System Settings") { model.navigate(.appURL(url)) }
                                    .buttonStyle(.plain).font(.system(size: 12.5, weight: .medium)).foregroundStyle(p.today)
                                    .fixedSize()
                                    .help("Opens Privacy & Security, where you can turn on access for Counterphase")
                            }
                        }
                        .padding(.top, 8).padding(.leading, 4)
                    }
                }
                .padding(.top, 30)
            }

            // Below Today the feed is lazy (final review P2): cards out of sight are neither built nor laid out on each
            // frame of a resize. To process's cards are direct children with their ids, so the keyboard's scroll finds
            // one that has not been built yet. The spacing is the section's 12 pt, as padding.
            if !holdingInitialLoad {
            MaybeLazyVStack(lazy: !staticRendering) {
                if let tasks = model.tasks, tasks.showsInBrief {     // Task apps: Todoist / Things due today or overdue
                    BriefTasksSection(model: tasks, calendar: model.calendar)
                }

                // Track (W): a card only once a check-in has arrived with no reply; three days on, it folds.
                if let followUps = model.followUps, !followUps.briefCards.isEmpty || !followUps.folded.isEmpty {
                    BriefFollowUps(center: followUps)
                        .padding(.top, 30)
                }

                if c.showsToProcess || !pb.toProcess.isEmpty {
                    ClearableHeader(model: model, section: .mail) {
                        SectionHeader(icon: .mail, title: config.section(.briefToProcess).title, subtitle: config.section(.briefToProcess).subtitle, tint: p.mail,
                                      link: c.mailMore > 0 ? "\(c.mailMore) more in Mail" : "Mail",
                                      onLink: { model.navigate(.mailTab) })
                    }
                    .padding(.top, 30)
                    ForEach(c.mail) { m in
                        BriefMailPost(model: model, item: m, agentLine: pb.mailReports[m.id] ?? pb.resultChips["mail:\(m.id)"].map { "Result from \($0.agentName): \($0.title)" })
                            .padding(.top, 12)
                            .id(BriefCard.mail(m).id)
                            .transition(.opacity)
                    }
                    if let personal = model.personal {
                        ForEach(pb.toProcess.prefix(PersonalBrief.cap)) { e in
                            PersonalEntryRow(entry: e, now: now, calendar: model.calendar, model: personal)
                                .padding(.top, 12)
                        }
                    }
                    if c.todo > 0 {
                        StillToDoLine(count: c.todo) { model.navigate(.mailTab) }
                            .padding(.top, 12)
                    }
                    BriefHeldLine(model: model, now: now, top: 12)
                } else if !model.isAllClear {
                    BriefHeldLine(model: model, now: now, top: 30)     // nothing to process, but mail was held back
                }

                if !model.messagesWaiting.isEmpty {   // R3-C
                    BriefWaitingSection(waiting: model.messagesWaiting, now: now, open: { if let u = $0.openURL { model.navigate(.appURL(u)) } },
                                        more: { model.openOutThere() })
                }

                // Owner, 2 December 2026: no empty sections. Your agents shows with something to say, Out there once it has
                // feeds; Send to agent is on ⇧⌘K and the command menu. Nothing set up: one quiet line to Settings.
                let extras = model.extras
                let favourites = model.favourites.shows
                if extras.showsAgents || extras.showsWorld || favourites {
                    VStack(alignment: .leading, spacing: 10) {
                        if let agents = model.agents, extras.agentItems {
                            BriefAgentsPanel(agents: agents, title: config.section(.briefAgents).title) { model.navigate(.agentsTab) }
                        }
                        if let personal = model.personal, extras.personalPosts {
                            BriefPersonalPanel(model: personal, brief: pb, title: config.section(.briefAgents).title, showHeader: !extras.agentItems,
                                               now: now, selectedID: model.selectedID, onSelect: { model.select($0) },
                                               openAgent: { model.openPersonalAgent(named: $0) }) {
                                model.navigate(.agentsTab)
                            }
                            .padding(.top, extras.agentItems ? 6 : 0)
                        }
                        if let dispatch = model.dispatch, extras.sentRequests {
                            // Requests sent to an agent: "Hermes · working on ‘…’", then the answer's short line.
                            BriefSentRequests(model: dispatch, title: config.section(.briefAgents).title,
                                              showHeader: !extras.agentItems && !extras.personalPosts, onBrief: model.handoverKeys) {
                                model.navigate(.agentsTab)
                            }
                                .padding(.top, extras.agentItems || extras.personalPosts ? 6 : 0)
                        }
                        if favourites {
                            // From your favourites (BriefFavourites.swift): below the agents, above From your feeds,
                            // which leaves out what it covers.
                            BriefFavouritesSection(model: model, now: now)
                                .padding(.top, extras.showsAgents ? 24 : 0)
                        }
                        if !model.feedPicks.isEmpty {
                            // From your feeds (BriefFeeds.swift): the items themselves, with their reasons.
                            BriefFeedsSection(model: model, picks: model.feedPicks, now: now)
                                .padding(.top, favourites ? 24 : extras.showsAgents ? 6 : 0)
                        } else if extras.showsWorld, let note = model.worldNote {
                            Button { model.openOutThere() } label: {
                                QuietSectionLine(symbol: "globe", title: config.section(.briefWorld).title, note: note, tint: p.world)
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .help("Open Feeds")
                            .padding(.top, favourites ? 24 : extras.showsAgents ? 6 : 0)
                        }
                    }
                    .padding(.top, 30)
                }
                if extras.showsSetupHint {
                    BriefSetupLine(open: model.openSettings).padding(.top, 30)
                }
                if model.isAllClear {          // nothing left: one warm line instead of blank space (BriefAllClear.swift)
                    BriefAllClearView(line: model.allClearLine(at: now))
                        .padding(.top, 24)
                        .transition(.opacity)
                    BriefHeldLine(model: model, now: now, top: 12, centred: true)     // "nothing needs you; 7 were held back"
                }

                HStack(spacing: 12) {
                    WaveMark(bars: p.faint, slash: p.voice, cut: false).frame(width: 26, height: 26)
                    Text(BriefText.closing(heldMail: c.heldMail, heldReminders: c.heldReminders, worthReading: c.worthReading))
                        .font(.system(size: 14)).foregroundStyle(p.dim)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 0)
                }
                .padding(.vertical, 18).padding(.horizontal, 4)
                .overlay(alignment: .top) { Rectangle().fill(p.line).frame(height: 1) }
                .padding(.top, 36)
            }
            }
        }
        .frame(maxWidth: 760)
        .padding(.horizontal, 28)
        .padding(.bottom, 60)
        .frame(maxWidth: .infinity, alignment: .top)
    }
}

/// The greeting, the date with the time after it ("Friday 4 December · 11:42"), and one small weather chip on the right
/// (owner, 4 December 2026: the top bar's other chips live in the side panel). When the chip does not fit beside the
/// greeting it sits under the date; the greeting is never cut. Click the chip for the rest of the day.
struct BriefHero: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var model: BriefModel
    var now: Date

    var body: some View {
        let weather = BriefHeroWeather.display(model.settings, now: now, calendar: model.calendar)
        VStack(alignment: .leading, spacing: 0) {
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .bottom, spacing: 16) {
                    title.fixedSize()
                    Spacer(minLength: 16)
                    if let weather { BriefWeatherChip(model: model, display: weather, now: now) }
                }
                VStack(alignment: .leading, spacing: 12) {
                    title
                    if let weather { BriefWeatherChip(model: model, display: weather, now: now) }
                }
            }
            if let line = model.settings.movedLine {
                SideMovedLine(text: line, show: { model.showMovedSections() }, close: { model.sideMoveDone() })
                    .padding(.top, 12)
            }
        }
        .padding(EdgeInsets(top: 34, leading: 2, bottom: 8, trailing: 2))
    }

    var title: some View {
        let calendar = model.calendar
        let greeting = model.greeting(at: now)
        let date = BriefText.dateLine(now, calendar: calendar)
        return VStack(alignment: .leading, spacing: 0) {
            Text(model.greetingTitle(at: now))
                .font(.system(size: 28, weight: .semibold)).foregroundStyle(p.ink)
                .kerning(-0.28)
                .lineLimit(1)
                .contentTransition(.opacity)
            HStack(spacing: 8) {
                Text(date)
                    .font(.system(size: 15).monospacedDigit()).foregroundStyle(p.dim)
                    .lineLimit(1)
                if !staticRendering {
                    Button { model.refreshNow() } label: {
                        if model.isRefreshing {
                            HStack(spacing: 6) {
                                WorkingDots(tint: p.voice, size: 4)
                                Text("Refreshing…").font(.system(size: 12.5)).foregroundStyle(p.faint)
                            }
                            .frame(height: 22)
                            .transition(.opacity)
                        } else {
                            Image(systemName: "arrow.clockwise")
                                .font(.system(size: 11.5, weight: .medium))
                                .foregroundStyle(p.faint)
                                .frame(width: 22, height: 22)
                                .contentShape(Rectangle())
                                .transition(.opacity)
                        }
                    }
                    .buttonStyle(.plain)
                    .disabled(model.isRefreshing)
                    .animation(.easeOut(duration: 0.15), value: model.isRefreshing)
                    .help(model.isRefreshing ? "Refreshing the Brief" : "Refresh the Brief now")
                    .accessibilityLabel(Text(model.isRefreshing ? "Refreshing the Brief" : "Refresh the Brief"))
                    // Calm / Balanced / Show more for the Brief's panels (Components/ListModeMenus.swift).
                    CalmnessMenu(value: model.calmness, key: FeedCalmness.briefKey, tint: p.voice, set: { model.setCalmness($0) })
                }
            }
            .padding(.top, 6)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(greeting + ". " + date))
        .accessibilityAddTraits(.isHeader)
    }
}

/// The Brief's one chip: the first weather chip, with a destination's reading on a travel day or a discreet
/// upcoming change note (e.g. "Rain from 15:00", "Clearing around 16:00", "Sun from 14:00") from today's hourly forecast.
enum BriefHeroWeather {
    static func display(_ settings: BriefSettings, now: Date, calendar: Calendar) -> ChipDisplay? {
        guard let spec = BriefChipPlacement.briefWeather(settings.chips),
              var d = ChipDisplays.display(spec, settings: settings, now: now, calendar: calendar) else { return nil }
        if d.state == .ready || d.state == .stale {
            if let trip = TripWeatherNote.note(days: settings.days, now: now, calendar: calendar) {
                d.value.secondary = trip.text
                d.value.help += "\n" + trip.help
            } else if let weather = settings.weather,
                      let change = Self.changeNote(weather: weather, now: now) {
                d.value.secondary = change
            }
        }
        return d
    }

    /// Concise, discreet upcoming weather transition from today's hourly forecast (next 8 hours).
    static func changeNote(weather: BriefWeather, now: Date) -> String? {
        enum Kind { case wet, snow, clear, cloudy }
        func kind(_ code: Int) -> Kind {
            switch code {
            case 51...67, 80...82, 95...99: .wet
            case 71...77, 85, 86: .snow
            case 0, 1: .clear
            default: .cloudy
            }
        }
        let upcoming = weather.hours.filter { $0.time > now && $0.time.timeIntervalSince(now) <= 8 * 3600 }
            .sorted { $0.time < $1.time }
        guard !upcoming.isEmpty else { return nil }
        let current = kind(weather.code ?? 0)
        func clock(_ h: WeatherHour) -> String { String(format: "%02d:00", h.hour) }

        switch current {
        case .wet, .snow:
            if let dry = upcoming.first(where: { kind($0.code) != .wet && kind($0.code) != .snow }) {
                return dry.time.timeIntervalSince(now) <= 5400 ? "Clearing soon" : "Clearing around \(clock(dry))"
            }
            return current == .snow ? "Snow through the day" : "Rain through the day"
        case .clear, .cloudy:
            if let wet = upcoming.first(where: { kind($0.code) == .wet || kind($0.code) == .snow }) {
                let word = kind(wet.code) == .snow ? "Snow" : "Rain"
                return wet.time.timeIntervalSince(now) <= 5400 ? "\(word) soon" : "\(word) from \(clock(wet))"
            }
            if current == .cloudy, let sun = upcoming.first(where: { kind($0.code) == .clear && $0.isDay }) {
                return sun.time.timeIntervalSince(now) <= 5400 ? "Sun soon" : "Sun from \(clock(sun))"
            }
            return nil
        }
    }
}

/// The weather chip: the face and popover the top bar's chips had; right-click edits or removes it.
struct BriefWeatherChip: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var model: BriefModel
    var display: ChipDisplay
    var now: Date
    @State private var open = false
    @State private var editing = false

    var body: some View {
        let face = ChipFace(label: display.label, value: display.value, state: display.state, main: false,
                            style: ChipStyles.style(display, now: now), strip: false)
        Group {
            if staticRendering { face } else {
                Button { editing = false; open = true } label: { face }
                    .buttonStyle(.plain)
                    .popover(isPresented: $open, arrowEdge: .bottom) {
                        ChipPopover(model: model, display: display, now: now, editing: $editing) { open = false }
                            .environment(\.apPalette, p)
                    }
                    .contextMenu {
                        if model.settings.fromFile {
                            Button("Reveal counterphase.toml") { model.chipActions?.revealConfig() }
                        } else {
                            Button("Edit…") { editing = true; open = true }
                            Divider()
                            Button("Remove") { model.editChips { BriefChipList.remove(display.id, from: &$0) } }
                        }
                    }
            }
        }
        .help(display.help)
    }
}

/// Told once, where the chips were: "Your clocks and rates are in the side panel now. Show ×".
struct SideMovedLine: View {
    @Environment(\.apPalette) private var p
    var text: String
    var show: () -> Void
    var close: () -> Void

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: "sidebar.right").font(.system(size: 11, weight: .medium)).foregroundStyle(p.voice)
            Text(text).font(.system(size: 12.5)).foregroundStyle(p.dim).lineLimit(1).truncationMode(.tail)
            Button("Show", action: show).buttonStyle(.plain)
                .font(.system(size: 12.5, weight: .semibold)).foregroundStyle(p.voice).fixedSize()
                .apHelp("Open the side panel on them")
            Button(action: close) {
                Image(systemName: "xmark").font(.system(size: 8.5, weight: .bold)).foregroundStyle(p.faint).frame(width: 18, height: 18)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .apHelp("Got it")
            .accessibilityLabel(Text("Dismiss"))
            Spacer(minLength: 0)
        }
    }
}
