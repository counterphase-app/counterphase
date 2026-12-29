// R3-D Settings → Out there, laid out as Sources: a grid of cards (icon, name, how many are followed, status), each
// opening its own section. Explanations sit behind ⓘ on hover; short titles; pills never wrap. Files can be dropped
// on a card: OPML on Feeds, a following CSV on Mastodon, Takeout's subscriptions.csv on YouTube.

import SwiftUI
import AppKit
import UniformTypeIdentifiers
import CounterphaseConfig
import CounterphaseCore

extension OutThereSection {
    var hue: ChipHue {
        switch self {
        case .feeds: .amber
        case .podcasts: .violet
        case .mastodon: .violet
        case .bluesky: .blue
        case .youtube: .coral
        case .topics: .teal
        case .grok: .violet
        case .hackernews: .amber
        case .telegramChannels, .telegramMessages: .blue
        case .newsletters: .green
        }
    }

    /// Files a card accepts when dropped on it.
    var dropHint: String? {
        switch self {
        case .feeds, .podcasts: "Drop an OPML file here"
        case .mastodon: "Drop your following CSV here"
        case .youtube: "Drop subscriptions.csv here"
        default: nil
        }
    }
}

/// A heading with its explanation on hover.
struct InfoHeading: View {
    var text: String
    var info: String
    var tint: Color?
    init(_ text: String, info: String, tint: Color? = nil) { self.text = text; self.info = info; self.tint = tint }
    var body: some View {
        HStack(spacing: 6) {
            GuidedHeading(text, tint: tint)
            InfoHover(text: info)
            Spacer(minLength: 0)
        }
    }
}

// MARK: - The pane

struct OutThereSourcesPane: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel
    var tint: Color

    var body: some View {
        GuidedTitle(symbol: "globe", title: "Feeds & Podcasts",
                    subtitle: "Feeds, podcasts, social sources, and X via Grok. Nothing is fetched from a site until you allow it.", tint: tint).settingAnchor("pane.social")
        OutTherePendingCard(model: model)
        if let s = model.outThere.section {
            HStack(spacing: 8) {
                Button { model.openSection(nil) } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "chevron.left").font(.system(size: 11, weight: .semibold))
                        Text("All sources")
                    }
                    .font(.system(size: 13, weight: .medium)).foregroundStyle(tint).fixedSize()
                }
                .buttonStyle(.plain)
                .keyboardShortcut(.escape, modifiers: [])
                Spacer(minLength: 0)
            }
            OutThereSectionView(model: model, section: s, tint: tint)
        } else {
            SourcesGrid(model: model, tint: tint).settingAnchor("social.sources")
            FeedListSettingsCard(model: model, tint: tint)      // Settings/RetentionSettings.swift
            OutThereMutesCard(model: model, tint: tint).settingAnchor("social.mutes")
            SummaryExclusionsCard(model: model, tint: tint).settingAnchor("social.summaries")     // Social/FeedSummaryExclusions.swift
            if !model.allowedHosts.isEmpty {
                DisclosureGroup("Sites allowed (\(model.allowedHosts.count))", isExpanded: model.revealBinding("social.sitesAllowed")) {
                    GuidedCard {
                        GuidedNote("Counterphase fetches only from these sites. Removing every feed of a site stops its fetches.")
                        Text(model.allowedHosts.joined(separator: " · ")).font(.system(size: 12.5)).foregroundStyle(p.dim)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(.top, 6)
                }
                .font(.system(size: 13, weight: .semibold)).foregroundStyle(p.dim)
                .settingAnchor("social.sitesAllowed")
            }
        }
    }
}

struct SourcesGrid: View {
    @Bindable var model: SettingsModel
    var tint: Color

    var body: some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 178), spacing: 10)], alignment: .leading, spacing: 10) {
            ForEach(OutThereSection.visible) { s in
                SourceCard(section: s, status: model.cardStatus(s), open: { model.openSection(s) }, dropped: { url in drop(url, on: s) })
            }
        }
    }

    func drop(_ url: URL, on s: OutThereSection) {
        guard let data = try? Data(contentsOf: url) else { return }
        let name = url.lastPathComponent
        if s == .podcasts {
            model.openSection(.podcasts)
            model.previewOPML(data, name: name, in: .podcasts)
        } else if s == .feeds || url.pathExtension.lowercased() == "opml" || url.pathExtension.lowercased() == "xml" {
            model.openSection(.feeds)
            model.previewOPML(data, name: name)
        } else {
            model.openSection(s)
            model.previewCSV(data, name: name)
        }
    }
}

struct SourceCard: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var section: OutThereSection
    var status: SourceCardStatus
    var open: () -> Void
    var dropped: (URL) -> Void
    @State private var hover = false
    @State private var targeted = false

    var body: some View {
        let hue = section.hue.color(p)
        let card = Button(action: open) {
            VStack(alignment: .leading, spacing: 10) {
                HStack(alignment: .top) {
                    Image(systemName: section.symbol)
                        .font(.system(size: 15, weight: .semibold)).foregroundStyle(hue)
                        .frame(width: 32, height: 32)
                        .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(hue.opacity(p.isDark ? 0.20 : 0.14)))
                    Spacer(minLength: 4)
                    if status.count > 0 {
                        Text("\(status.count)").font(.system(size: 18, weight: .semibold)).foregroundStyle(p.ink).monospacedDigit()
                    }
                }
                Text(section.title).font(.system(size: 14, weight: .semibold)).foregroundStyle(p.ink).lineLimit(1)
                HStack(spacing: 5) {
                    Circle().fill(dot).frame(width: 6, height: 6)
                    Text(targeted ? (section.dropHint ?? status.text) : status.text)
                        .font(.system(size: 12)).foregroundStyle(p.dim).lineLimit(1)
                }
            }
            .padding(12)
            .frame(maxWidth: .infinity, minHeight: 104, alignment: .topLeading)
            .background(RoundedRectangle(cornerRadius: APRadius.group, style: .continuous).fill(hover || targeted ? p.card2 : p.card))
            .overlay(RoundedRectangle(cornerRadius: APRadius.group, style: .continuous)
                .strokeBorder(targeted ? hue : p.line, lineWidth: targeted ? 2 : 1))
            .contentShape(RoundedRectangle(cornerRadius: APRadius.group, style: .continuous))
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .help(section.help + (section.dropHint.map { " \($0)." } ?? ""))
        .accessibilityLabel(Text("\(section.title), \(status.count > 0 ? "\(status.count) followed, " : "")\(status.text)"))
        if section.dropHint != nil && !staticRendering {
            card.dropDestination(for: URL.self) { urls, _ in
                guard let u = urls.first else { return false }
                dropped(u)
                return true
            } isTargeted: { targeted = $0 }
        } else {
            card
        }
    }

    var dot: Color {
        switch status.tone {
        case .off: p.faint
        case .ok: ChipHue.green.color(p)
        case .waiting: ConsentBox.warm
        case .problem: p.overdue
        }
    }
}

// MARK: - Sections

struct OutThereSectionView: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel
    var section: OutThereSection
    var tint: Color

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: section.symbol).font(.system(size: 15, weight: .semibold)).foregroundStyle(section.hue.color(p))
            Text(section.title).font(.system(size: 19, weight: .semibold)).foregroundStyle(p.ink)
            InfoHover(text: section.help)
            Spacer(minLength: 0)
        }
        if let i = model.outThere.pendingImport, i.section == section, !i.isSocialFollowing {
            SourceImportCard(model: model, tint: tint)   // Mastodon and Bluesky lists open "Choose who to follow" instead
        }
        if let source = section.provenance {
            SourceTermsCard(store: model.store, source: source) { model.services.sourcesChanged(.feeds()) }
        }
        switch section {
        case .feeds: FeedsSection(model: model, tint: tint)
        case .podcasts: PodcastsSection(model: model, tint: tint)
        case .mastodon, .bluesky: SocialProfileSection(model: model, section: section, tint: tint)
        case .youtube: SocialProfileSection(model: model, section: section, tint: tint)
        case .topics: TopicsSection(model: model, tint: tint)
        case .grok: GrokResearchSection(model: model, tint: tint)
        case .hackernews: HackerNewsSection(model: model, tint: tint)
        case .telegramChannels: TelegramChannelsSettingsCard(model: model, tint: tint)
        case .telegramMessages:
            if let telegram = model.services.telegram {
                TelegramSettingsCard(connection: telegram, tint: tint)
            } else {
                GuidedCard { GuidedNote("Telegram messages need Telegram's own library, which this build does not include yet.") }
            }
        case .newsletters: OutThereNewslettersCard(model: model, tint: tint)
        }
        if let problem = model.outThere.problem { GuidedNote(problem, color: p.overdue) }
        if section != .telegramMessages && section != .grok {
            OutThereFeedsCard(model: model, tint: tint, feeds: model.feeds(in: section), heading: "Following")
        }
    }
}

/// The add field, its disclosure, and a hint line: shared by every section that adds by address.
struct AddSourceRow: View {
    @Environment(\.apPalette) private var p
    var label: String
    var placeholder: String
    @Binding var text: String
    var button: String
    var tint: Color
    var enabled: Bool
    var busy: Bool = false
    var disclosure: String?
    @Binding var ticked: Bool
    var hint: String?
    /// On hover over the field (what typing in it sends, if anything).
    var help: String? = nil
    var add: () -> Void

    var body: some View {
        HStack(alignment: .bottom, spacing: 10) {
            GuidedField(label: label, placeholder: placeholder, text: $text)
                .onSubmit { if enabled && !busy { add() } }
                .help(help ?? "")
            if busy {
                ProgressView().controlSize(.small).frame(width: 60)
            } else {
                PillButton(button, primary: tint, action: add).disabled(!enabled)
            }
        }
        if let disclosure, !text.trimmingCharacters(in: .whitespaces).isEmpty {
            ConsentBox(statement: disclosure, detail: "Shown under Privacy and data. Remove it to stop.", ticked: $ticked)
        }
        if let hint { GuidedNote(hint) }
    }
}

// MARK: Feeds

/// Videos: played in the reader (YouTube's privacy-enhanced player, only after Play) or opened in the browser.
struct FeedVideoSettingCard: View {
    @AppStorage(FeedVideoSetting.key) private var playsHere = true
    var tint: Color

    var body: some View {
        GuidedCard {
            InfoHeading("Videos", info: "Videos in Feeds and your Reading list. In Counterphase, a video plays in the reader only after you press Play, in YouTube's privacy-enhanced player (www.youtube-nocookie.com), and nothing is kept afterwards. In the browser, Play opens the video on YouTube.", tint: tint)
            GuidedSwitchRow("Play videos in Counterphase",
                            note: playsHere ? "Plays in the reader after you press Play." : "Off: Play opens the video on YouTube in your browser.",
                            on: $playsHere)
            if playsHere {
                Divider()
                YouTubeBackgroundModePicker(tint: tint)
            }
        }
    }
}

/// When leaving a playing YouTube video: floating mini video player, audio-only sidebar bar, or stop playing.
struct YouTubeBackgroundModePicker: View {
    @Environment(\.apPalette) private var p
    @AppStorage(FeedVideoSetting.backgroundModeKey) private var raw = YouTubeBackgroundMode.miniPlayer.rawValue
    var tint: Color

    private var mode: YouTubeBackgroundMode { YouTubeBackgroundMode(rawValue: raw) ?? .miniPlayer }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("When switching tabs or items").font(.system(size: 13, weight: .medium)).foregroundStyle(p.text)
            ChipPicker(
                options: YouTubeBackgroundMode.allCases.map { ($0, $0.title) },
                selection: Binding(get: { mode }, set: { raw = $0.rawValue }),
                tint: tint
            )
            GuidedNote(mode.note)
        }
    }
}

/// Settings → Feeds & Podcasts → YouTube: in-app playback and background mode when switching tabs or items.
struct YouTubePlaybackSettingCard: View {
    @AppStorage(FeedVideoSetting.key) private var playsHere = true
    var tint: Color

    var body: some View {
        GuidedCard {
            InfoHeading("YouTube playback", info: "When videos play in Counterphase, YouTube's privacy-enhanced player (www.youtube-nocookie.com) stays alive without reloading if you switch tabs or pick another feed item, or stops immediately if you prefer. Closing the mini-player frees it completely.", tint: tint)
            GuidedSwitchRow("Play videos in Counterphase",
                            note: playsHere ? "Plays in the reader after you press Play." : "Off: Play opens the video on YouTube in your browser.",
                            on: $playsHere)
            if playsHere {
                Divider()
                YouTubeBackgroundModePicker(tint: tint)
            }
        }
    }
}

/// Podcasts (0.1.1): the speed a new show starts at, what happens when an episode ends, opt-in local transcription, and the privacy line on hover.
struct PodcastSettingCard: View {
    @Environment(\.apPalette) private var p
    @AppStorage(PodcastSettings.speedKey) private var speed = PodcastRules.defaultSpeed
    @AppStorage(PodcastAfterEpisode.key) private var after = PodcastAfterEpisode.stop.rawValue
    @AppStorage(PodcastSettings.localTranscriptionKey) private var localTranscription = true
    var tint: Color

    static let privacy = "Episodes stream from each show's own server, as in any podcast app: it sees your IP address. Counterphase sends no cookies, names itself only as Counterphase, downloads nothing to keep, and keeps where you are in each episode on this Mac. Chapters and feed transcripts are fetched only when you open or request them. On-device transcription runs locally on this Mac only when you click 'Transcribe on this Mac' and deletes the temporary audio file immediately when done."

    var body: some View {
        GuidedCard {
            InfoHeading("Podcasts", info: Self.privacy, tint: tint)
            HStack(spacing: 10) {
                Text("Start new shows at").font(.system(size: 13)).foregroundStyle(p.text)
                Picker("Speed", selection: Binding(get: { PodcastRules.clampSpeed(speed) }, set: { speed = $0 })) {
                    ForEach(PodcastRules.speeds, id: \.self) { Text(PodcastRules.speedText($0)).tag($0) }
                }
                .labelsHidden().fixedSize()
                .help("Each show then keeps the speed you choose for it in the player ([ and ] on an episode page).")
                Spacer(minLength: 0)
            }
            Text("When an episode ends").font(.system(size: 13)).foregroundStyle(p.text)
            Picker("When an episode ends", selection: $after) {
                ForEach(PodcastAfterEpisode.allCases, id: \.rawValue) { Text($0.title).tag($0.rawValue) }
            }
            .pickerStyle(.radioGroup)
            .labelsHidden()
            Divider()
            GuidedSwitchRow("Offer 'Transcribe on this Mac' on episode pages", on: $localTranscription)
                .settingAnchor("social.transcribe")
            Text("Runs locally on this Mac only when you click the button (never automatically in the background). Uses CPU and battery while transcribing; temporary audio is deleted as soon as it finishes.")
                .font(.system(size: 12)).foregroundStyle(p.dim).fixedSize(horizontal: false, vertical: true)
        }
    }
}

/// For you (model-ranked feeds, 3 December 2026): how it is chosen in one line, and a way to forget what was learned.
/// Shared Calm / Balanced / Show more filtering strictness card for Settings → Mail and Settings → Feeds & Podcasts.
struct CalmnessSettingCard: View {
    @Environment(\.apPalette) private var p
    var title: String
    var key: String
    var isMail: Bool
    var tint: Color
    /// The same stored value the Mail, Feeds and Brief header menus switch, so both always agree.
    @AppStorage private var raw: String

    init(title: String, key: String, isMail: Bool, tint: Color) {
        self.title = title; self.key = key; self.isMail = isMail; self.tint = tint
        _raw = AppStorage(wrappedValue: FeedCalmness.balanced.rawValue, key)
    }

    private var choice: FeedCalmness { FeedCalmness(rawValue: raw) ?? .balanced }

    var body: some View {
        GuidedCard {
            VStack(alignment: .leading, spacing: 8) {
                Text(title).font(.system(size: 14, weight: .semibold)).foregroundStyle(p.ink)
                ChipPicker(
                    options: FeedCalmness.allCases.map { ($0, $0.label) },
                    selection: Binding(get: { choice }, set: { raw = $0.rawValue }),
                    tint: tint
                )
                GuidedNote(choice.description(forKey: key))
            }
        }
    }
}

/// Settings → Feeds & Podcasts: one line to show or hide "Trending in your feed" (0.1.2); the Trending menu hides it too.
struct TrendingSettingCard: View {
    @Environment(\.apPalette) private var p
    var tint: Color
    @AppStorage(FeedTrendingSettings.key) private var showTrending = true

    var body: some View {
        GuidedCard {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 3) {
                    Text("Show Trending in your feed").font(.system(size: 14, weight: .semibold)).foregroundStyle(p.ink)
                    GuidedNote("Topics several of your sources started writing about in the last day, at the top of Feeds.")
                }
                Spacer()
                GuidedSwitch("Show Trending in your feed", on: $showTrending)
            }
        }
    }
}

struct FeedForYouCard: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel
    var tint: Color
    @State private var confirming = false
    @AppStorage(FeedLearningSettings.exploreKey) private var explores = true
    @AppStorage(FeedLearningSettings.mailKey) private var learnsFromMail = true

    static let line = "For you is picked by your assistant model from what you follow (Settings → Learning & You and what Counterphase knows) and from how you read here: time spent reading, saving, sharing, starring and thumbs count for, archiving unopened (more when done at once), muting, skipping and leaving within seconds count against, fading over about a month. A source that posts a lot is not counted against for that: Counterphase picks the few posts you read from it and folds the rest."

    var body: some View {
        GuidedCard {
            InfoHeading("For you", info: "Each new item is rated 0 to 3 for you, with a short reason, by the model under Settings → AI & Usage (Assistant model), at most 24 a refresh. Without a model, items that mention what you follow are picked. What you do with items stays on this Mac. " + BusySourceCopy.privacy, tint: tint)
            Text(Self.line).font(.system(size: 13)).foregroundStyle(p.text).fixedSize(horizontal: false, vertical: true)
            GuidedSwitchRow("Show something new now and then", on: $explores)
                .settingAnchor("social.explore")
                .help("At most one item in ten comes from a source or topic you have not read much yet, marked New to you, so Counterphase can learn what else you like. Less like this keeps it away.")
                .onChange(of: explores) { _, _ in model.services.sourcesChanged(.feeds()) }
            GuidedSwitchRow("Learn from newsletters in Mail", on: $learnsFromMail)
                .settingAnchor("social.learnFromMail")
                .help("Newsletters you read, save or archive unopened in Mail count for For you at half the weight. Only the sender's name is kept on this Mac, never the subject, text or address. Mail from people never counts.")
            HStack(spacing: 8) {
                if confirming {
                    Text("Forget every signal and score?").font(.system(size: 13, weight: .medium)).foregroundStyle(p.ink)
                    PillButton("Reset", primary: p.overdue) { reset() }
                    PillButton("Cancel") { confirming = false }
                } else {
                    PillButton("Reset what Counterphase has learnt") { confirming = true }
                        .help("Forgets what you opened, read, saved, starred, thumbed or skipped in Feeds and what newsletters in Mail taught it, and asks the model again")
                }
                Spacer(minLength: 0)
            }
        }
    }

    private func reset() {
        confirming = false
        do {
            try FeedStore(model.store.db).resetLearning()
            model.notice = "Feeds has forgotten what it learnt. For you starts again from what you follow."
            model.services.sourcesChanged(.feeds())
        } catch {
            model.notice = "That could not be reset."
        }
    }
}

/// The Add field shared by Feeds and Podcasts: a feed or site address, and (when it reads as a show's name or a
/// podcast app's link) the podcast finder's results.
struct FeedAddField: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel
    var tint: Color
    var label: String
    var placeholder: String

    var body: some View {
        AddSourceRow(label: label, placeholder: placeholder, text: $model.feedDraft,
                     button: "Add", tint: tint, enabled: model.feedCandidate != nil && model.feedMissing == nil,
                     busy: model.outThere.lookup == .checking, disclosure: model.feedDisclosure, ticked: $model.feedConsentTicked,
                     hint: hint, help: PodcastDirectory.privacyLine + " " + PodcastDirectory.pageLine) { Task { await model.findFeed() } }
        if model.feedCandidate != nil { lookupView }
        if PodcastFinder.handles(model.feedDraft) {
            PodcastFinderResults(finder: model.podcastFinder, tint: tint)
            if let problem = model.outThere.problem { GuidedNote(problem, color: p.overdue) }
        }
    }

    var hint: String? {
        guard !model.feedDraft.isEmpty else { return nil }
        if let c = model.feedCandidate {
            return c.kind == .blog ? "Counterphase checks \(c.url.host(percentEncoded: false) ?? "the site") for its feed." : "Will read \(c.url.absoluteString)"
        }
        return model.feedMissing
    }

    @ViewBuilder var lookupView: some View {
        switch model.outThere.lookup {
        case .idle, .checking: EmptyView()
        case .failed(let why):
            HStack(spacing: 10) {
                GuidedNote(why, color: p.overdue)
                Spacer(minLength: 8)
                PillButton("Add anyway") { model.addFeedAnyway() }
            }
        case .choose(let found):
            VStack(alignment: .leading, spacing: 6) {
                Text(found.count == 1 ? "This site has a feed" : "This site has \(found.count) feeds")
                    .font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink)
                ForEach(found) { f in
                    HStack(spacing: 8) {
                        CategoryChip(f.format, hue: .grey)
                        Text(f.title.isEmpty ? f.url.absoluteString : f.title).font(.system(size: 13)).foregroundStyle(p.text).lineLimit(1)
                        Spacer(minLength: 6)
                        Text(f.host).font(.system(size: 12)).foregroundStyle(p.faint).lineLimit(1)
                        PillButton(model.outThere.discoveredPick == f ? "Chosen" : "Choose", primary: model.outThere.discoveredPick == f ? tint : nil, compact: true) {
                            model.pickDiscovered(f)
                        }
                    }
                    .help(f.url.absoluteString)
                }
                if let pick = model.outThere.discoveredPick, let d = model.disclosure(for: pick.host) {
                    ConsentBox(statement: d, detail: "This feed lives on another site than the page.", ticked: $model.outThere.discoveredTicked)
                    PillButton("Add", primary: tint) { model.addDiscovered() }.disabled(!model.outThere.discoveredTicked)
                }
            }
            .padding(12)
            .background(RoundedRectangle(cornerRadius: 12).fill(p.card2))
        }
    }

}

/// Import OPML…: an open panel, then the shared preview (in Podcasts, the preview opens there).
enum OPMLFiles {
    @MainActor static func choose(model: SettingsModel, in section: OutThereSection = .feeds) {
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [UTType(filenameExtension: "opml") ?? .xml, .xml]
        panel.allowsMultipleSelection = false
        panel.prompt = "Preview"
        panel.message = "Choose an OPML file. You will see what it adds before anything is saved or fetched."
        FilePanels.present(panel) { url in
            guard let url, let data = try? Data(contentsOf: url) else { return }
            model.previewOPML(data, name: url.lastPathComponent, in: section)
        }
    }
}

// MARK: Podcasts

/// Settings → Feeds & Podcasts → Podcasts: find a show, import shows from another app (or an OPML file), and how
/// episodes play. The shows followed are listed under Following.
struct PodcastsSection: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel
    var tint: Color

    var body: some View {
        GuidedCard(tint: model.feedDisclosure != nil ? ConsentBox.warm : nil) {
            InfoHeading("Find a podcast", info: "Type a show's name, or paste a link from a podcast app or a show's feed. " + PodcastDirectory.privacyLine, tint: tint)
            FeedAddField(model: model, tint: tint, label: "Show", placeholder: "A show's name, or a link from a podcast app")
        }
        .settingAnchor("social.findPodcast")
        GuidedCard {
            InfoHeading("Bring your shows over", info: "From Apple Podcasts, Overcast, Castro, Pocket Casts, Tripod, Spotify or another app, step by step. Or choose an OPML file, the list format most podcast apps export. Everything is previewed first; nothing is added or fetched until you confirm.", tint: tint)
            HStack(spacing: 8) {
                PillButton("Import podcasts…", primary: tint, help: "Bring your shows over from Apple Podcasts, Overcast, Castro, Pocket Casts, Tripod, Spotify or another app") { model.openPodcastImport() }
                PillButton("Import OPML…") { OPMLFiles.choose(model: model, in: .podcasts) }
                Spacer(minLength: 0)
            }
            if let problem = model.opmlProblem { GuidedNote(problem, color: p.overdue) }
        }
        .settingAnchor("social.importPodcasts")
        .sheet(item: $model.podcastImport) { PodcastImportSheet(model: $0, tint: tint) }
        PodcastSettingCard(tint: tint).settingAnchor("social.podcasts")
    }
}

struct FeedsSection: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel
    var tint: Color

    var body: some View {
        GuidedCard(tint: model.feedDisclosure != nil ? ConsentBox.warm : nil) {
            InfoHeading("Add a feed or website", info: "Paste a feed, or any site's address: Counterphase reads the page once (after you allow the site) to find the feeds it advertises. YouTube, Mastodon, Bluesky and Hacker News addresses work here too. Podcasts have their own card.", tint: tint)
            FeedAddField(model: model, tint: tint, label: "Address", placeholder: "writer.example.org or a feed address")
        }
        .settingAnchor("social.addFeed")
        GuidedCard {
            InfoHeading("Import and export", info: "OPML is the list format every feed reader exports (Feedly, Inoreader, NetNewsWire, Reeder…). An import is previewed first; nothing is added or fetched until you confirm. Exports leave out addresses that carry a password or key.", tint: tint)
            HStack(spacing: 8) {
                PillButton("Import OPML…") { OPMLFiles.choose(model: model) }
                PillButton("Export OPML…") { exportOPML() }.disabled(model.feeds.isEmpty)
                PillButton("Copy as TOML") { model.copyTOML() }.disabled(model.feeds.isEmpty)
                    .help("The list as [[feeds]] entries to paste into counterphase.toml.")
                Spacer(minLength: 0)
            }
            if let problem = model.opmlProblem { GuidedNote(problem, color: p.overdue) }
        }
        .settingAnchor("social.opml")
        FeedVideoSettingCard(tint: tint).settingAnchor("social.videos")
        CalmnessSettingCard(title: "How much Feeds shows up front", key: FeedCalmness.feedsKey, isMail: false, tint: tint).settingAnchor("social.calmness")
        TrendingSettingCard(tint: tint).settingAnchor("social.trending")
        FeedForYouCard(model: model, tint: tint).settingAnchor("social.forYou")
    }

    func exportOPML() {
        let panel = NSSavePanel()
        panel.allowedContentTypes = [UTType(filenameExtension: "opml") ?? .xml]
        panel.nameFieldStringValue = "Counterphase feeds.opml"
        FilePanels.present(panel) { url in
            guard let url else { return }
            do { try model.opmlExport.write(to: url, atomically: true, encoding: .utf8) } catch {}
        }
    }
}

// MARK: Mastodon, Bluesky, YouTube

struct SocialProfileSection: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel
    var section: OutThereSection
    var tint: Color

    var body: some View {
        let host = model.profileHost(section)
        if section == .mastodon {
            let social = model.social
            GuidedCard {
                InfoHeading("Your account", info: importInfo, tint: tint)
                MastodonSignInBlock(social: social, tint: tint,
                                    signIn: { Task { await model.signInMastodon() } },
                                    readAgain: { Task { await model.readMastodonAgain() } },
                                    publicFollows: { Task { await model.publicMastodon() } },
                                    signOut: { Task { await model.signOutMastodon() } },
                                    useFile: chooseCSV,
                                    allowReplies: { Task { await model.allowMastodonReplies() } })
            }
            .followingPicker(model: model, section: .mastodon, tint: tint)
            addProfileCard(host: host)
        } else if section == .bluesky {
            GuidedCard {
                InfoHeading("Your account", info: importInfo, tint: tint)
                BlueskyHandleBlock(social: model.social, tint: tint,
                                   lookUp: { Task { await model.lookUpBluesky() } },
                                   signIn: { Task { await model.signInBluesky() } },
                                   readAgain: { Task { await model.readBlueskyAgain() } },
                                   signOut: { Task { await model.signOutBluesky() } })
            }
            .followingPicker(model: model, section: .bluesky, tint: tint)
            addProfileCard(host: host)
        } else {
            addProfileCard(host: host)
            YouTubePlaybackSettingCard(tint: tint)
                .settingAnchor("social.youtubeBackground")
            GuidedCard {
                InfoHeading("Import your subscriptions", info: "From takeout.google.com choose only YouTube and YouTube Music, then “All YouTube data included” → only subscriptions. The download holds subscriptions.csv. You can also drop it on the YouTube card.", tint: tint)
                HStack(spacing: 8) {
                    PillButton("Import subscriptions.csv…", primary: tint) { chooseCSV() }
                    Spacer(minLength: 0)
                }
            }
            .settingAnchor("social.youtubeImport")
        }
    }

    @ViewBuilder
    private func addProfileCard(host: String?) -> some View {
        GuidedCard(tint: model.disclosure(for: host) != nil && !model.outThere.profileDraft.isEmpty ? ConsentBox.warm : nil) {
            InfoHeading(addTitle, info: addInfo, tint: tint)
            AddSourceRow(label: fieldLabel, placeholder: placeholder, text: $model.outThere.profileDraft, button: "Add", tint: tint,
                         enabled: host != nil, busy: model.outThere.busy && model.outThere.pendingImport == nil,
                         disclosure: model.disclosure(for: host), ticked: $model.outThere.profileTicked,
                         hint: model.profileHint(section)) { Task { await model.addProfile(section) } }
        }
    }

    var addTitle: String { section == .youtube ? "Add a channel" : "Follow a specific profile" }
    var fieldLabel: String { section == .youtube ? "Channel" : "Profile" }
    var placeholder: String {
        switch section {
        case .mastodon: "@name@mastodon.example"
        case .bluesky: "@name.bsky.social"
        default: "youtube.com/channel/UC… or the channel ID"
        }
    }
    var addInfo: String {
        switch section {
        case .mastodon: "Public posts, as the profile's own RSS feed (server/@name.rss). Boosts and replies are left out by Mastodon."
        case .bluesky: "Public posts, as Bluesky's profile feed (bsky.app/profile/name/rss)."
        default: "New videos, as YouTube's own channel feed. Best: paste the channel's address (youtube.com/channel/UC…) or its ID, which needs no lookup. An @handle also works, but Counterphase then reads the channel's page once to find the ID: an unofficial lookup, not a YouTube API."
        }
    }
    var importInfo: String {
        section == .bluesky
            ? "Bluesky's follows are public, so your handle is enough: Counterphase reads the list from Bluesky's AppView, page by page, without signing in. You pick which to add. Sign in with an app password only if you want to reply to posts from the reader."
            : "Sign in on your own server to read who you follow, even when the list is private. Counterphase asks to read your account, posts and follows; replying is a separate permission you can allow later. The sign-in stays in your Keychain. Or read the public list without signing in, or import the CSV Mastodon exports."
    }

    func chooseCSV() {
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [.commaSeparatedText, .plainText]
        panel.allowsMultipleSelection = false
        panel.prompt = "Preview"
        FilePanels.present(panel) { url in
            guard let url, let data = try? Data(contentsOf: url) else { return }
            model.previewCSV(data, name: url.lastPathComponent)
        }
    }
}

// MARK: Topics and alerts

struct TopicsSection: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel
    var tint: Color

    var body: some View {
        let host = model.outThere.topicProvider.host
        GuidedCard(tint: model.disclosure(for: host) != nil && !model.outThere.topicDraft.isEmpty ? ConsentBox.warm : nil) {
            InfoHeading("Follow a topic", info: "A news search as a feed, in digest mode: the same story from several outlets is shown once. Quotes, OR and site: work as on the search page. Language and region: \(model.newsLocale.description), from your languages in Settings → Mail and this Mac's region.", tint: tint)
            HStack(spacing: 8) {
                Text("Search with").font(.system(size: 13)).foregroundStyle(p.dim).fixedSize()
                ChipPicker(options: TopicProvider.allCases.map { ($0, $0.title) }, selection: $model.outThere.topicProvider, tint: tint)
                Spacer(minLength: 0)
            }
            AddSourceRow(label: "Topic", placeholder: "heat pumps OR \"district heating\"", text: $model.outThere.topicDraft, button: "Follow",
                         tint: tint, enabled: model.topicURL != nil, disclosure: model.disclosure(for: host), ticked: $model.outThere.topicTicked,
                         hint: nil) { model.followTopic() }
        }
        .settingAnchor("social.topic")
        GuidedCard(tint: model.disclosure(for: "www.google.com") != nil && !model.outThere.alertDraft.isEmpty ? ConsentBox.warm : nil) {
            InfoHeading("Paste a Google Alerts feed", info: TopicFeed.alertsHelp, tint: tint)
            AddSourceRow(label: "Alert feed", placeholder: "https://www.google.com/alerts/feeds/…", text: $model.outThere.alertDraft, button: "Add",
                         tint: tint, enabled: TopicFeed.googleAlert(model.outThere.alertDraft) != nil,
                         disclosure: model.disclosure(for: "www.google.com"), ticked: $model.outThere.alertTicked, hint: nil) { model.addAlert() }
        }
        .settingAnchor("social.alerts")
    }
}

// MARK: Hacker News

struct HackerNewsSection: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel
    var tint: Color

    var body: some View {
        GuidedCard(tint: !model.followsHackerNews && model.disclosure(for: HackerNews.host) != nil ? ConsentBox.warm : nil) {
            InfoHeading("Front page", info: "Stories from the official Hacker News API with at least \(FeedDefaults.minPoints) points. Change the threshold with min_points under its [[feeds]] entry in counterphase.toml.", tint: tint)
            if model.followsHackerNews {
                GuidedNote("Following the front page.")
            } else {
                if let d = model.disclosure(for: HackerNews.host) {
                    ConsentBox(statement: d, detail: nil, ticked: $model.outThere.profileTicked)
                }
                HStack(spacing: 8) {
                    PillButton("Follow stories with \(FeedDefaults.minPoints)+ points", primary: tint) { model.followHackerNews() }
                        .disabled(model.disclosure(for: HackerNews.host) != nil && !model.outThere.profileTicked)
                    Spacer(minLength: 0)
                }
            }
        }
        .settingAnchor("social.hackerNews")
    }
}

// MARK: - Import preview with batch consent

struct SourceImportCard: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel
    var tint: Color

    var body: some View {
        if let i = model.outThere.pendingImport {
            let hosts = i.newHosts(allowed: model.allowedHosts)
            GuidedCard(tint: tint) {
                HStack(spacing: 8) {
                    GuidedHeading(i.heading, tint: tint)
                    InfoHover(text: "Nothing is added or fetched until you confirm. Feeds from sites you do not tick wait under Waiting for your OK.")
                    Spacer(minLength: 8)
                    QuietButton(title: "All") { model.updateImport { $0.setAll(true) } }
                    QuietButton(title: "None") { model.updateImport { $0.setAll(false) } }
                }
                Text(i.summary).font(.system(size: 12.5)).foregroundStyle(p.dim)
                SourceImportList(i: i, tint: tint) { model.updateImport($0) }
                if !i.already.isEmpty {
                    Text("Already followed: " + i.already.prefix(6).joined(separator: ", ") + (i.already.count > 6 ? " and \(i.already.count - 6) more" : ""))
                        .font(.system(size: 12)).foregroundStyle(p.faint).lineLimit(2)
                }
                ForEach(Array(i.invalid.prefix(4).enumerated()), id: \.offset) { _, bad in
                    Text("Skipped \(bad.text): \(bad.reason)").font(.system(size: 12)).foregroundStyle(p.overdue).lineLimit(1)
                }
                if !hosts.isEmpty { HostConsentList(hosts: hosts, ticked: Binding(get: { i.hostsTicked }, set: { v in model.updateImport { $0.hostsTicked = v } })) }
                HStack(spacing: 8) {
                    PillButton(confirmTitle(i, hosts: hosts), primary: p.world) { model.confirmImport() }.disabled(i.chosen.isEmpty)
                    PillButton("Cancel") { model.cancelImport() }
                    Spacer(minLength: 0)
                }
            }
        }
    }

    func confirmTitle(_ i: SourceImport, hosts: [String]) -> String {
        let n = i.chosen.count
        return "Add \(n) \(n == 1 ? "feed" : "feeds")"
    }
}

/// One consent for many new sites: tick the ones to allow; the rest wait with nothing fetched.
struct HostConsentList: View {
    @Environment(\.apPalette) private var p
    var hosts: [String]
    @Binding var ticked: Set<String>

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                Text(hosts.count == 1 ? "Allow fetching from 1 new site" : "Allow fetching from \(hosts.count) new sites")
                    .font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink)
                InfoHover(text: "Counterphase fetches each ticked site's feeds about every half hour. Only the feed addresses are requested; nothing about you or your mail is sent. Shown under Privacy and data.")
                Spacer(minLength: 8)
                QuietButton(title: "All") { ticked = Set(hosts) }
                QuietButton(title: "None") { ticked = [] }
            }
            if hosts.count > 24 {
                ScrollView { grid }.frame(height: 220)
            } else {
                grid
            }
        }
        .padding(12)
        .background(RoundedRectangle(cornerRadius: APRadius.group, style: .continuous).fill(ConsentBox.warm.opacity(0.10)))
        .overlay(RoundedRectangle(cornerRadius: APRadius.group, style: .continuous).strokeBorder(ConsentBox.warm.opacity(0.45), lineWidth: 1))
    }

    var grid: some View {
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 210), spacing: 6, alignment: .leading)], alignment: .leading, spacing: 4) {
                ForEach(hosts, id: \.self) { h in
                    Button { if ticked.contains(h) { ticked.remove(h) } else { ticked.insert(h) } } label: {
                        HStack(spacing: 7) {
                            CheckMark(on: ticked.contains(h), tint: ConsentBox.warm)
                            Text(h).font(.system(size: 12.5)).foregroundStyle(p.text).lineLimit(1).truncationMode(.middle)
                            Spacer(minLength: 0)
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .help(FeedStore.disclosure(host: h))
                }
            }
    }
}
