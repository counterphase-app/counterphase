// Settings → Out there → Grok research (X + web): the xAI key and the OK naming xAI, research topics (query,
// accounts to include or leave out, web on/off, cadence, notable posts), Run now, and the cost guard rails with the
// running usage tally. The panel holds the logic so tests can drive it without views.

import Foundation
import CounterphaseCore
import CounterphaseModels
import CounterphaseStore

@MainActor @Observable
public final class GrokResearchPanel {
    public enum Accounts: String, Sendable, CaseIterable, Hashable {
        case any, only, leaveOut
        public var title: String {
            switch self {
            case .any: "Anyone"
            case .only: "Only these"
            case .leaveOut: "Leave out"
            }
        }
    }

    @ObservationIgnored let store: CounterphaseStore
    @ObservationIgnored let secrets: any SecretWriting
    @ObservationIgnored let http: any GrokHTTP
    @ObservationIgnored let now: @Sendable () -> Date
    @ObservationIgnored let file: @MainActor () -> GrokFileValues?
    @ObservationIgnored let changed: @MainActor () -> Void
    @ObservationIgnored let availabilityChanged: @MainActor () -> Void

    public private(set) var settings = GrokResearchSettings()
    public private(set) var state = GrokRunState()
    public private(set) var keySaved = false
    public var keyDraft = ""
    // The add form.
    public var query = ""
    public var label = ""
    public var accounts = Accounts.any
    public var handlesText = ""
    public var web = false
    public var cadence = GrokCadence.daily
    public var maxResults = GrokLimits.defaultMaxResults
    public private(set) var running: Set<String> = []
    public var notice: String?

    public init(store: CounterphaseStore, secrets: any SecretWriting, http: any GrokHTTP, now: @escaping @Sendable () -> Date,
                file: @escaping @MainActor () -> GrokFileValues?, availabilityChanged: @escaping @MainActor () -> Void = {},
                changed: @escaping @MainActor () -> Void) {
        self.store = store; self.secrets = secrets; self.http = http; self.now = now; self.file = file; self.changed = changed
        self.availabilityChanged = availabilityChanged
        reload()
    }

    public static let pricingURL = URL(string: "https://docs.x.ai/docs/models#models-and-pricing")!

    /// Favourite people's @handles (Settings → You → Favourite people, prioritised, aliases written as @handle).
    public var favouriteHandles: [String] = []
    public private(set) var refreshingFavourites = false

    public func reload() {
        settings = GrokStateBox.settings(store)
        state = GrokStateBox.state(store)
        keySaved = ((try? secrets.get(GrokResearchRunner.keychainAccount)) ?? nil).map { !$0.isEmpty } ?? false
        favouriteHandles = GrokFavouritesFeed.handles(store)
    }

    // MARK: Favourite people on X

    public var favourites: GrokFavouritesSettings { settings.favourites }

    /// Calls per refresh: one per 20 handles, at most five.
    public var favouriteBatches: Int { GrokFavourites.batches(favouriteHandles).count }

    public func setFavourites(enabled: Bool? = nil, intervalHours: Int? = nil, showAs: GrokFavouritesLayout? = nil,
                              leaveOutReplies: Bool? = nil) {
        let before = settings.favourites.showAs
        try? GrokStateBox.updateSettings(store) { s in
            if let enabled { s.favourites.enabled = enabled }
            if let h = intervalHours, GrokFavouritesSettings.intervals.contains(h) { s.favourites.intervalHours = h }
            if let showAs { s.favourites.showAs = showAs }
            if let leaveOutReplies { s.favourites.leaveOutReplies = leaveOutReplies }
        }
        // A new layout rewrites the feed from the latest refresh, with no new request to xAI.
        if let showAs, showAs != before {
            GrokResearchRunner(store: store, http: http, secrets: secrets, file: file()).relayoutFavourites(showAs, now: now())
        }
        reload()
        changed()
    }

    /// Refresh now: runs at once, whatever the schedule.
    public func refreshFavourites() async {
        guard !refreshingFavourites else { return }
        refreshingFavourites = true
        let runner = GrokResearchRunner(store: store, http: http, secrets: secrets, file: file())
        let outcome = await runner.refreshFavourites(now: now(), manual: true)
        refreshingFavourites = false
        reload()
        notice = outcome.message
        if outcome.ran { changed() }
    }

    /// "12 people · 1 call per refresh · last refreshed 2 h ago · 14 posts · $0.09", or why it is waiting.
    public var favouritesDetail: String {
        let n = favouriteHandles.count
        var parts = ["\(n) \(n == 1 ? "account" : "accounts")", "\(favouriteBatches) \(favouriteBatches == 1 ? "call" : "calls") per refresh"]
        if n > GrokFavourites.batchSize * GrokFavourites.maxBatches { parts.append("first \(GrokFavourites.batchSize * GrokFavourites.maxBatches) only") }
        if let f = state.favourites {
            if f.failures > 0, let st = f.status { parts.append(st) }
            else if let at = f.lastSuccessAt {
                parts.append("refreshed " + AgeText.short(at, now: now()) + " ago")
                if let st = f.status { parts.append(st) }
                if let c = f.lastUsage?.costUSD { parts.append(String(format: "$%.2f", c)) }
            }
        }
        return parts.joined(separator: " · ")
    }

    public var favouritesFailing: Bool { (state.favourites?.failures ?? 0) > 0 }

    /// "Every 6 hours · about $10 a month at your recent runs": the recent refreshes' average cost (else every Grok
    /// run's so far) at the chosen interval.
    public var favouritesScheduleLine: String {
        let total = state.tally.total.costUSD.flatMap { state.tally.runs > 0 ? $0 / Double(state.tally.runs) : nil }
        return GrokFavourites.scheduleLine(intervalHours: favourites.intervalHours, costPerRun: state.favourites?.costPerRun ?? total)
    }

    public var effective: GrokEffective { GrokEffective(settings, file: file()) }
    public var topicsFromFile: Bool { effective.topicsFromFile }

    // MARK: Key and consent

    public func saveKey() {
        let k = keyDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !k.isEmpty else { return }
        do {
            try secrets.set(k, for: GrokResearchRunner.keychainAccount)
            keyDraft = ""
            notice = "Key saved in the Keychain. Settings → AI & Usage uses the same xAI key."
        } catch {
            notice = "The key could not be saved in the Keychain."
        }
        reload()
        availabilityChanged()
    }

    public func removeKey() {
        try? secrets.delete(GrokResearchRunner.keychainAccount)
        notice = "Key removed. Nothing runs until you add one."
        reload()
        availabilityChanged()
    }

    /// Ticking the box records the OK from exactly `GrokConsent.statement`; unticking withdraws it at once.
    public var consentTicked: Bool {
        get { effective.hasConsent }
        set {
            try? GrokStateBox.updateSettings(store) { s in
                s.consent = newValue ? GrokConsent(acceptedStatement: GrokConsent.statement, at: now()) : nil
            }
            reload()
            changed()
        }
    }

    // MARK: Topics

    var handles: (handles: [String], invalid: [String]) { GrokHandles.list(handlesText) }

    public var draft: GrokTopicSpec {
        let h = accounts == .any ? [] : handles.handles
        let l = label.trimmingCharacters(in: .whitespaces)
        return GrokTopicSpec(query: query.trimmingCharacters(in: .whitespacesAndNewlines), label: l.isEmpty ? nil : l,
                             include: accounts == .only ? h : [], exclude: accounts == .leaveOut ? h : [],
                             web: web, cadence: cadence, maxResults: maxResults)
    }

    /// What stops the draft being added, in words, or nil.
    public var draftProblem: String? {
        if query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return nil }
        if accounts != .any, let bad = handles.invalid.first { return "\"\(bad)\" is not an X handle." }
        if accounts != .any, handles.handles.isEmpty { return "Name at least one account, or choose Anyone." }
        if let p = draft.problem { return p }
        if settings.topics.contains(where: { $0.id == draft.id }) { return "You already follow this topic." }
        if settings.topics.count >= GrokLimits.maxTopics { return "At most \(GrokLimits.maxTopics) topics." }
        return nil
    }

    public var canAdd: Bool { !topicsFromFile && !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && draftProblem == nil }

    public func addTopic() {
        guard canAdd else { notice = draftProblem; return }
        let t = draft
        saveTopics { $0.append(t) }
        query = ""; label = ""; handlesText = ""; accounts = .any; web = false; cadence = .daily; maxResults = GrokLimits.defaultMaxResults
        notice = "Added \(t.title). " + (t.cadence == .manual ? "Use Run now when you want it." : "It runs \(t.cadence.title.lowercased()) once you have a key and your OK.")
    }

    public func remove(_ id: String) { saveTopics { $0.removeAll { $0.id == id } } }

    public func setEnabled(_ id: String, _ on: Bool) { saveTopics { list in if let i = list.firstIndex(where: { $0.id == id }) { list[i].enabled = on } } }

    public func setCadence(_ id: String, _ c: GrokCadence) { saveTopics { list in if let i = list.firstIndex(where: { $0.id == id }) { list[i].cadence = c } } }

    private func saveTopics(_ change: (inout [GrokTopicSpec]) -> Void) {
        guard !topicsFromFile else { notice = "Topics are listed in counterphase.toml; edit them there."; return }
        do {
            try GrokStateBox.updateSettings(store) { s in change(&s.topics) }
            reload()
            try GrokResearchFeeds.sync(store, topics: effective.topics, now: now())
        } catch {
            notice = "That could not be saved."
        }
        changed()
    }

    // MARK: Limits

    public var fileSets: (model: Bool, dailyRuns: Bool, maxOutputTokens: Bool, maxTurns: Bool) {
        let f = file()
        return (f?.model != nil, f?.dailyRuns != nil, f?.maxOutputTokens != nil, f?.maxTurns != nil)
    }

    public func setLimits(model: String? = nil, dailyRuns: Int? = nil, maxOutputTokens: Int? = nil, maxTurns: Int? = nil) {
        try? GrokStateBox.updateSettings(store) { s in
            if let m = model?.trimmingCharacters(in: .whitespaces), m.range(of: GrokLimits.modelPattern, options: .regularExpression) != nil { s.model = m }
            if let d = dailyRuns { s.dailyRuns = min(max(d, GrokLimits.dailyRunsRange.lowerBound), GrokLimits.dailyRunsRange.upperBound) }
            if let o = maxOutputTokens { s.maxOutputTokens = min(max(o, GrokLimits.maxOutputTokensRange.lowerBound), GrokLimits.maxOutputTokensRange.upperBound) }
            if let t = maxTurns { s.maxTurns = min(max(t, GrokLimits.maxTurnsRange.lowerBound), GrokLimits.maxTurnsRange.upperBound) }
        }
        reload()
        availabilityChanged()
    }

    public func runsLeftToday() -> Int { state.tally.runsLeft(effective.dailyRuns, now: now()) }

    /// "Today: 2 of 6 runs · 14,200 tokens · 5 tool calls"
    public var todayLine: String {
        let t = now()
        return "Today: \(state.tally.runsUsed(now: t)) of \(effective.dailyRuns) runs · " + state.tally.todayUsage(now: t).line
    }

    public var totalLine: String? {
        guard let since = state.tally.since else { return nil }
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.dateFormat = "d MMM"
        let t = state.tally.total
        var out = "Since \(f.string(from: since)): \(state.tally.runs) \(state.tally.runs == 1 ? "run" : "runs") · " + t.line
        if t.xPostsFetched > 0 { out += " · \(t.xPostsFetched) X posts read" }
        return out
    }

    // MARK: Running

    public func runNow(_ id: String) async {
        guard !running.contains(id) else { return }
        running.insert(id)
        let runner = GrokResearchRunner(store: store, http: http, secrets: secrets, file: file())
        let outcome = await runner.run(id, now: now(), manual: true)
        running.remove(id)
        reload()
        notice = outcome.message
        if outcome.ran { changed() }
    }

    /// The topic's line under its title: cadence, accounts, web, posts, then its last outcome.
    public func detail(_ t: GrokTopicSpec) -> String {
        var parts = [t.cadence.title]
        if !t.include.isEmpty { parts.append("only " + t.include.prefix(3).map { "@" + $0 }.joined(separator: ", ") + (t.include.count > 3 ? "…" : "")) }
        if !t.exclude.isEmpty { parts.append("not " + t.exclude.prefix(3).map { "@" + $0 }.joined(separator: ", ") + (t.exclude.count > 3 ? "…" : "")) }
        parts.append(t.web ? "X and web" : "X only")
        parts.append("\(t.maxResults) posts")
        if let s = state.topics[t.id] {
            if s.failures > 0, let st = s.status { parts.append(st) }
            else if let at = s.lastSuccessAt { parts.append("last run " + AgeText.short(at, now: now()) + " ago" + (s.lastUsage.map { " · " + $0.line } ?? "")) }
        }
        if !t.enabled { parts.insert("Paused", at: 0) }
        return parts.joined(separator: " · ")
    }

    public func failing(_ t: GrokTopicSpec) -> Bool { (state.topics[t.id]?.failures ?? 0) > 0 }
}

#if os(macOS)
import SwiftUI

struct GrokResearchSection: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel
    var tint: Color
    @State private var panel: GrokResearchPanel?

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            if let panel {
                GrokKeyCard(panel: panel, tint: tint)
                GrokFavouritePeopleCard(panel: panel, tint: tint)
                XAvatarSettingCard(tint: tint)
                GrokAddTopicCard(panel: panel, tint: tint)
                GrokTopicsCard(panel: panel, tint: tint)
                GrokLimitsCard(panel: panel, tint: tint)
                if let n = panel.notice { GuidedNote(n) }
            } else {
                ProgressView().controlSize(.small)
            }
        }
        .onAppear {
            if panel == nil {
                let services = model.services
                panel = GrokResearchPanel(store: model.store, secrets: services.secrets, http: services.grokHTTP, now: services.now,
                                          file: { services.config().grok }, availabilityChanged: services.grokAvailabilityChanged, changed: { services.sourcesChanged(.feeds()) })
            } else {
                panel?.reload()
            }
        }
    }
}

struct GrokKeyCard: View {
    @Environment(\.apPalette) private var p
    @Bindable var panel: GrokResearchPanel
    var tint: Color

    var body: some View {
        GuidedCard(tint: panel.effective.hasConsent && panel.keySaved ? nil : ConsentBox.warm) {
            InfoHeading("X via Grok — xAI key and your OK", info: "Counterphase supports X only through xAI's Grok API, using your own key from console.x.ai. The key stays in your Keychain, is sent only to https://api.x.ai and is shared with xAI in Settings → AI & Usage.", tint: tint)
            GuidedNote("Counterphase supports X only through Grok. Paste your xAI API key from console.x.ai and tick the box below to follow X accounts or research topics.")
            HStack(alignment: .bottom, spacing: 10) {
                GuidedField(label: "xAI API key", placeholder: panel.keySaved ? "Saved; paste to replace" : "xai-…", text: $panel.keyDraft, secure: true)
                PillButton("Save", primary: tint) { panel.saveKey() }.disabled(panel.keyDraft.trimmingCharacters(in: .whitespaces).isEmpty)
                if panel.keySaved {
                    QuietButton(title: "Remove", color: p.overdue) { panel.removeKey() }
                }
            }
            ConsentBox(statement: GrokConsent.statement,
                       detail: "Nothing else: no mail, contacts or other items. Untick to stop all runs.",
                       ticked: $panel.consentTicked)
        }
        .settingAnchor("social.grokKey")
    }
}

struct GrokFavouritePeopleCard: View {
    @Environment(\.apPalette) private var p
    @Bindable var panel: GrokResearchPanel
    var tint: Color

    var body: some View {
        let handles = panel.favouriteHandles
        let f = panel.favourites
        GuidedCard {
            HStack(spacing: 8) {
                InfoHeading("Favourite people on X",
                            info: "Keeps a \u{201C}Favourite people on X\u{201D} feed with recent posts from your favourite people's X handles (Settings → Favourites), refreshed on the schedule below: one card per person, or every post as its own card. Each refresh asks Grok to search X for those accounts, 20 per call. Grok describes the posts in its own words, with replies and quotes shown in place; only posts xAI cites are kept. It is a search, not a full timeline, so some posts can be missed.",
                            tint: tint)
                Spacer(minLength: 0)
                GuidedSwitch("Favourite people on X", on: Binding(get: { f.enabled }, set: { panel.setFavourites(enabled: $0) }))
                    .help(f.enabled ? "On: refreshes on its own" : "Off: the feed is removed")
            }
            if handles.isEmpty {
                HStack(spacing: 6) {
                    GuidedNote("No X handles yet. Add one to a favourite person; the feed appears on its own.")
                    FavouritePeopleLink(title: "Open Favourites", color: tint)
                    Spacer(minLength: 0)
                }
            } else {
                let preview = handles.prefix(6).map { "@" + $0 }.joined(separator: ", ") + (handles.count > 6 ? " +\(handles.count - 6) more" : "")
                Text(preview).font(.system(size: 12.5)).foregroundStyle(p.text).lineLimit(1).truncationMode(.tail)
                    .help(handles.map { "@" + $0 }.joined(separator: ", "))
                if f.enabled {
                    HStack(spacing: 8) {
                        ChipPicker(options: GrokFavouritesSettings.intervals.map { ($0, GrokFavouritesSettings.title($0)) },
                                   selection: Binding(get: { f.intervalHours }, set: { panel.setFavourites(intervalHours: $0) }), tint: tint)
                        Spacer(minLength: 0)
                        if panel.refreshingFavourites {
                            ProgressView().controlSize(.small).frame(width: 80)
                        } else {
                            QuietButton(title: "Refresh now") { Task { await panel.refreshFavourites() } }
                                .help("Refreshes once now, whatever the schedule.")
                                .disabled(!panel.keySaved || !panel.effective.hasConsent)
                        }
                    }
                    Text(panel.favouritesScheduleLine).font(.system(size: 12)).foregroundStyle(p.dim)
                        .help("An estimate from what xAI charged for your recent refreshes. Quiet accounts are checked less often and refreshes wait while you are away, so it is usually less.")
                    HStack(spacing: 8) {
                        Text("Show as").font(.system(size: 12.5)).foregroundStyle(p.dim)
                        ChipPicker(options: GrokFavouritesLayout.allCases.map { ($0, $0.title) },
                                   selection: Binding(get: { f.showAs }, set: { panel.setFavourites(showAs: $0) }), tint: tint)
                            .help("One card per person with Grok's summary of what they said, or every post as its own card. Switching uses the last refresh; it costs nothing.")
                        Spacer(minLength: 0)
                    }
                    GuidedSwitchRow("Leave out replies", size: 12.5,
                                    on: Binding(get: { f.leaveOutReplies }, set: { panel.setFavourites(leaveOutReplies: $0) }))
                        .settingAnchor("social.grokReplies")
                        .help("Only their own posts, quotes and reposts: a quieter feed, and Grok reads fewer posts, so each refresh costs a little less. Takes effect from the next refresh.")
                    Text(panel.favouritesDetail).font(.system(size: 12)).foregroundStyle(panel.favouritesFailing ? p.overdue : p.faint)
                        .lineLimit(1).truncationMode(.tail).help(panel.favouritesDetail)
                }
            }
            HStack(spacing: 6) {
                Text("xAI bills each refresh: tokens plus $5 per 1,000 X posts read, roughly 5 to 20 cents per call.")
                    .font(.system(size: 11.5)).foregroundStyle(p.faint)
                Link("xAI pricing ↗", destination: GrokResearchPanel.pricingURL)
                    .font(.system(size: 11.5, weight: .medium)).foregroundStyle(tint)
            }
        }
        .settingAnchor("social.grokFavourites")
    }
}

struct GrokAddTopicCard: View {
    @Environment(\.apPalette) private var p
    @Bindable var panel: GrokResearchPanel
    var tint: Color

    var body: some View {
        GuidedCard {
            InfoHeading("Add a topic", info: "Write what you want to know about, as you would ask a person. Each run asks Grok to search X (and the web, if ticked) over the last two days and write a headline, a short summary, key points and the notable posts with links. You get one Feeds item per run.", tint: tint)
            if panel.topicsFromFile {
                GuidedNote("Topics are listed in counterphase.toml ([[grok.topics]]); edit them there.")
            } else {
                HStack(alignment: .bottom, spacing: 10) {
                    GuidedField(label: "Topic", placeholder: "What are people saying about heat pump grants?", text: $panel.query)
                    GuidedField(label: "Short name", placeholder: "optional", text: $panel.label, width: 150)
                }
                HStack(spacing: 8) {
                    Text("Accounts").font(.system(size: 12.5)).foregroundStyle(p.dim).fixedSize()
                        .help("xAI can search only some X accounts, or leave some out (up to 20), but not both.")
                    ChipPicker(options: GrokResearchPanel.Accounts.allCases.map { ($0, $0.title) }, selection: $panel.accounts, tint: tint)
                    Spacer(minLength: 0)
                }
                if panel.accounts != .any {
                    GuidedField(label: nil, placeholder: "@handle, @another", text: $panel.handlesText)
                }
                HStack(spacing: 8) {
                    Text("Runs").font(.system(size: 12.5)).foregroundStyle(p.dim).fixedSize()
                        .help("Daily and twice a day also run on Sync Now (⇧⌘R) when due. Manual runs only when you press Run now.")
                    ChipPicker(options: GrokCadence.allCases.map { ($0, $0.title) }, selection: $panel.cadence, tint: tint)
                    Spacer(minLength: 0)
                }
                HStack(spacing: 16) {
                    GuidedCheck(title: "Search the web too", detail: nil, tint: tint, on: $panel.web)
                        .help("Adds xAI's web search ($5 per 1,000 searches) to the X search.")
                        .fixedSize()
                    Stepper(value: $panel.maxResults, in: GrokLimits.maxResultsRange) {
                        Text("\(panel.maxResults) notable posts").font(.system(size: 13)).foregroundStyle(p.text).monospacedDigit().fixedSize()
                    }
                    .help("How many posts Grok picks out, each as a one-line gist with its link.")
                    .fixedSize()
                    Spacer(minLength: 0)
                    PillButton("Add", primary: tint) { panel.addTopic() }.disabled(!panel.canAdd)
                }
                if let why = panel.draftProblem { GuidedNote(why, color: p.overdue) }
            }
        }
        .settingAnchor("social.grokTopic")
    }
}

struct GrokTopicsCard: View {
    @Environment(\.apPalette) private var p
    @Bindable var panel: GrokResearchPanel
    var tint: Color

    var body: some View {
        let list = panel.effective.topics
        GuidedCard {
            HStack(spacing: 8) {
                GuidedHeading("Topics", tint: tint)
                if !list.isEmpty { Text("\(list.count)").font(.system(size: 12.5)).foregroundStyle(p.faint) }
                if panel.topicsFromFile { FileSetBadge() }
                Spacer(minLength: 0)
            }
            if list.isEmpty { GuidedNote("None yet.") }
            ForEach(list) { t in
                HStack(spacing: 10) {
                    CategoryChip(t.web ? "X + web" : "X", hue: .violet)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(t.title).font(.system(size: 13.5, weight: .semibold)).foregroundStyle(t.enabled ? p.ink : p.faint).lineLimit(1)
                            .help(t.query)
                        Text(panel.detail(t)).font(.system(size: 12)).foregroundStyle(panel.failing(t) ? p.overdue : p.faint)
                            .lineLimit(1).truncationMode(.tail)
                            .help(panel.detail(t))
                    }
                    Spacer(minLength: 0)
                    if panel.running.contains(t.id) {
                        ProgressView().controlSize(.small).frame(width: 60)
                    } else {
                        QuietButton(title: "Run now") { Task { await panel.runNow(t.id) } }
                            .help("Runs it once now. Counts towards today's runs; waits if xAI asked Counterphase to slow down.")
                            .disabled(!panel.keySaved || !panel.effective.hasConsent)
                    }
                    if !panel.topicsFromFile {
                        QuietButton(title: t.enabled ? "Pause" : "Resume") { panel.setEnabled(t.id, !t.enabled) }
                        QuietButton(title: "Remove") { panel.remove(t.id) }
                    }
                }
            }
        }
    }
}

struct GrokLimitsCard: View {
    @Environment(\.apPalette) private var p
    @Bindable var panel: GrokResearchPanel
    var tint: Color
    @State private var modelDraft = ""

    var body: some View {
        let e = panel.effective
        let f = panel.fileSets
        GuidedCard {
            HStack(spacing: 8) {
                InfoHeading("Cost and limits", info: "xAI bills your API key per token and per X / web search. Every run, including Run now, counts towards the daily runs cap. Max turns limits search rounds per run; max output caps response length.", tint: tint)
                Spacer(minLength: 0)
                Link("xAI pricing ↗", destination: GrokResearchPanel.pricingURL)
                    .font(.system(size: 12, weight: .medium)).foregroundStyle(tint)
            }
            Text(panel.todayLine).font(.system(size: 12.5)).foregroundStyle(p.text).lineLimit(1).monospacedDigit()
            if let total = panel.totalLine {
                Text(total).font(.system(size: 12)).foregroundStyle(p.dim).lineLimit(1).truncationMode(.tail).monospacedDigit().help(total)
            }
            HStack(spacing: 16) {
                limit("Runs a day", value: e.dailyRuns, range: GrokLimits.dailyRunsRange, step: 1, fromFile: f.dailyRuns) { panel.setLimits(dailyRuns: $0) }
                limit("Max turns", value: e.maxTurns, range: GrokLimits.maxTurnsRange, step: 1, fromFile: f.maxTurns) { panel.setLimits(maxTurns: $0) }
                limit("Max output", value: e.maxOutputTokens, range: GrokLimits.maxOutputTokensRange, step: 250, fromFile: f.maxOutputTokens) { panel.setLimits(maxOutputTokens: $0) }
                Spacer(minLength: 0)
            }
            HStack(alignment: .bottom, spacing: 10) {
                GuidedField(label: "Model", placeholder: e.model, text: $modelDraft, width: 200)
                PillButton("Use", primary: tint) { panel.setLimits(model: modelDraft); modelDraft = "" }
                    .disabled(f.model || modelDraft.trimmingCharacters(in: .whitespaces).isEmpty)
                Text(f.model ? "Set in counterphase.toml" : "Now: \(e.model)").font(.system(size: 12)).foregroundStyle(p.faint).fixedSize()
                Spacer(minLength: 0)
            }
        }
        .settingAnchor("social.grokLimits")
    }

    private func limit(_ title: String, value: Int, range: ClosedRange<Int>, step: Int, fromFile: Bool, set: @escaping (Int) -> Void) -> some View {
        HStack(spacing: 6) {
            Text(title).font(.system(size: 12.5)).foregroundStyle(p.dim).fixedSize()
            if fromFile {
                Text("\(value)").font(.system(size: 13, weight: .semibold)).foregroundStyle(p.ink).monospacedDigit()
                    .help("Set in counterphase.toml")
            } else {
                Stepper(value: Binding(get: { value }, set: set), in: range, step: step) {
                    Text("\(value)").font(.system(size: 13, weight: .semibold)).foregroundStyle(p.ink).monospacedDigit().fixedSize()
                }
                .fixedSize()
            }
        }
    }
}
#endif

/// Opt-in X profile pictures (Social/XAvatarCache.swift): off by default; turning it off deletes those kept.
struct XAvatarSettingCard: View {
    @AppStorage(XAvatarSettings.key) private var on = false
    var tint: Color

    var body: some View {
        GuidedCard {
            InfoHeading("Profile pictures", info: XAvatarSettings.privacy + " Only the @handle is sent; no cookies.", tint: tint)
            GuidedSwitchRow(XAvatarSettings.title, on: $on)
            GuidedNote(XAvatarSettings.privacy)
        }
        .settingAnchor("social.xAvatars")
        .onChange(of: on) { _, now in if !now { Task { await XAvatarCache.shared.clear() } } }
    }
}
