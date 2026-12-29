// R4: the shell's Knowledge coordinator. It holds the open Summary panel (DeepSummaryModel) and the hand-over sheet
// (HandoverDraft). Services (store, model, folders) come from the runtime; the platform (clipboard, panels, opening
// apps) from AppKit, replaced in tests. Nothing here runs without a click or key, except "Save automatically", which
// the user switched on per sender and which saves once, after the deep summary exists.

import Foundation
import Observation
import CounterphaseConfig
import CounterphaseCore
import CounterphaseDispatch
import CounterphaseModels
import CounterphaseStore
#if os(macOS)
import AppKit
import UniformTypeIdentifiers
#endif

/// What the Knowledge layer needs from the app. The runtime gives the store-backed one; fixtures and tests use
/// `MemoryKnowledgeServices`.
@MainActor
public protocol KnowledgeServices: AnyObject {
    /// The summary model's name, or nil when no summary model is set up (the panel says so).
    var summaryModelName: String? { get }
    func cachedSummary(_ key: String) -> DeepSummaryResult?
    /// The article text and its header, read when the panel opens (the body may still be loading: nil).
    func input(for subject: KnowledgeSubject) async -> DeepSummaryInput?
    func summarise(_ input: DeepSummaryInput, force: Bool,
                   progress: @escaping @Sendable (DeepSummaryProgress) -> Void) async throws -> DeepSummaryResult?
    /// Fills what the row did not know (a feed's title and address).
    func enrich(_ subject: KnowledgeSubject) -> KnowledgeSubject
    func note(_ key: String) -> String
    func saveNote(_ key: String, _ text: String)
    func highlights(_ key: String) -> [String]
    /// The text an agent may get (mail body, article, reminder notes).
    func body(for subject: KnowledgeSubject) async -> String?
    /// What a hand-over passes beside the details: the item's text (`body`, or what the item carries itself: a
    /// reminder's notes, the end of an agent's log) and, for a mail, the earlier messages of its thread.
    func handoverContext(for subject: KnowledgeSubject) async -> HandoverContext
    /// A mail's own attached files (images, PDFs, documents) that may go with a hand-over, decoded from the stored
    /// message (`MailMIME.extractAttachments`). Empty for other items and for a mail whose body is not kept.
    func attachments(for subject: KnowledgeSubject) async -> [AgentAttachment]
    var settings: KnowledgeSettings { get set }
    /// `[knowledge]` from counterphase.toml (or the defaults).
    var values: KnowledgeValues { get }
    /// `[[handover.presets]]` merged with the built-in presets.
    var presets: [HandoverPresetSpec] { get }
    func wasSaved(_ key: String) -> Bool
    /// The file name of the item's last saved note (from the saves recorded per item), so saving again updates it.
    func savedFile(_ key: String) -> String?
    func recordSave(_ key: String, file: String, auto: Bool)
    /// The trail: what a hand-over did (`HandoverStatus` raw value), the link that opened, a personal agent's send row.
    func recordHandover(_ subject: KnowledgeSubject, agent: String, file: String?, status: String, via: String?, ref: String?)
    func lastHandover(_ key: String) -> HandoverRecord?
    func recentHandovers() -> [HandoverRecord]
    /// Anything was ever handed over (Hand to agent then shows without an agent app; HandoverAvailability.swift).
    func everHandedOver() -> Bool
    /// A content-free write-log line ("knowledge:save", "handover:codex").
    func log(_ action: String, ok: Bool)
}

/// Clipboard, panels and opening other apps. Tests record instead.
@MainActor
public struct KnowledgePlatform {
    public var copy: (String) -> Void
    /// A folder picked by the user, or nil.
    public var chooseFolder: (_ message: String, _ suggested: URL?) -> URL?
    /// A save panel; nil when cancelled.
    public var chooseSaveURL: (_ name: String) -> URL?
    public var open: (URL) -> Bool
    public var openApp: (_ bundleID: String) -> Bool
    public var reveal: (URL) -> Void
    /// Whether an app is installed (for the open button).
    public var hasApp: (_ bundleID: String) -> Bool
    /// The app that opens a link's scheme (`NSWorkspace.urlForApplication(toOpen:)`), or nil.
    public var handler: (URL) -> URL?
    /// The sheet "Where Counterphase keeps files"; nil when cancelled. Awaited, never a nested modal loop.
    public var setUpFolders: @MainActor (_ reason: String) async -> FolderSetupChoice?
    /// A save panel opened in `directory`, named `name`, that makes a folder; nil when cancelled.
    public var createFolder: (_ directory: URL, _ name: String) -> URL?
    /// Puts the app's icon on a folder Counterphase made. A failure is cosmetic.
    public var setIcon: (URL) -> Void
    /// A security-scoped bookmark for a folder; nil outside the sandbox's reach (tests).
    public var bookmark: (URL) -> Data?
    /// The apps on this Mac carrying any of these bundle ids, and those installed under these names in Applications
    /// (ChatGPT is told apart from Codex by its name, never by an id alone).
    public var apps: (_ bundleIDs: [String], _ names: [String]) -> [URL] = { _, _ in [] }
    /// An app's display name ("ChatGPT"), read from its bundle; the file name when it has none.
    public var appName: (URL) -> String = { $0.deletingPathExtension().lastPathComponent }
    /// Opens the app at this location.
    public var openAppAt: (URL) -> Bool = { _ in false }
    /// Evidence of a command-line agent without an app (Claude Code's `~/.claude/projects`); false in tests.
    public var cliAgent: (HandoverTarget) -> Bool = { _ in false }

    public init(copy: @escaping (String) -> Void, chooseFolder: @escaping (String, URL?) -> URL?, chooseSaveURL: @escaping (String) -> URL?,
                open: @escaping (URL) -> Bool, openApp: @escaping (String) -> Bool, reveal: @escaping (URL) -> Void,
                hasApp: @escaping (String) -> Bool, handler: @escaping (URL) -> URL? = { _ in nil },
                setUpFolders: @escaping @MainActor (String) async -> FolderSetupChoice? = { _ in nil },
                createFolder: @escaping (URL, String) -> URL? = { _, _ in nil }, setIcon: @escaping (URL) -> Void = { _ in },
                bookmark: @escaping (URL) -> Data? = { try? ExportFolder.bookmark(for: $0) }) {
        self.copy = copy; self.chooseFolder = chooseFolder; self.chooseSaveURL = chooseSaveURL; self.open = open; self.openApp = openApp
        self.reveal = reveal; self.hasApp = hasApp; self.handler = handler; self.setUpFolders = setUpFolders
        self.createFolder = createFolder; self.setIcon = setIcon; self.bookmark = bookmark
    }

    public static var live: KnowledgePlatform {
        #if os(macOS)
        KnowledgePlatform(
            copy: { s in NSPasteboard.general.clearContents(); NSPasteboard.general.setString(s, forType: .string) },
            chooseFolder: { message, suggested in
                let panel = NSOpenPanel()
                panel.canChooseDirectories = true
                panel.canChooseFiles = false
                panel.canCreateDirectories = true
                panel.allowsMultipleSelection = false
                panel.prompt = "Use this folder"
                panel.message = message
                if let suggested { panel.directoryURL = suggested }
                return FilePanels.runModal(panel)   // focus goes back to Settings or the reader's window
            },
            chooseSaveURL: { name in
                let panel = NSSavePanel()
                panel.nameFieldStringValue = name
                panel.allowedContentTypes = [UTType(filenameExtension: "md") ?? .plainText]
                panel.canCreateDirectories = true
                return FilePanels.runModal(panel)   // focus goes back to Settings or the reader's window
            },
            open: { SafeOpen.open($0, provenance: .appBuilt) },
            openApp: { id in
                guard let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: id) else { return false }
                NSWorkspace.shared.openApplication(at: url, configuration: NSWorkspace.OpenConfiguration())
                return true
            },
            reveal: { NSWorkspace.shared.activateFileViewerSelecting([$0]) },
            hasApp: { NSWorkspace.shared.urlForApplication(withBundleIdentifier: $0) != nil },
            handler: { NSWorkspace.shared.urlForApplication(toOpen: $0) },
            setUpFolders: { await FolderSetupWindow.choose(reason: $0) },
            createFolder: { directory, name in
                let panel = NSSavePanel()
                panel.directoryURL = directory
                panel.nameFieldStringValue = name
                panel.canCreateDirectories = true
                panel.prompt = "Create"
                panel.message = "Counterphase makes this folder, with Knowledge, Hand-overs and Highlights inside."
                return FilePanels.runModal(panel)   // focus goes back to Settings or the reader's window
            },
            setIcon: { url in _ = NSWorkspace.shared.setIcon(NSApp.applicationIconImage, forFile: url.path, options: []) })
        .withLiveApps()
        #else
        KnowledgePlatform(copy: { _ in }, chooseFolder: { _, _ in nil }, chooseSaveURL: { _ in nil }, open: { _ in false },
                          openApp: { _ in false }, reveal: { _ in }, hasApp: { _ in false })
        #endif
    }

    #if os(macOS)
    /// The live app lookups: Launch Services by bundle id, then the Applications folders by name.
    func withLiveApps() -> KnowledgePlatform {
        var p = self
        p.apps = { ids, names in
            var seen = Set<String>(), out: [URL] = []
            let fm = FileManager.default
            let folders = [URL(fileURLWithPath: "/Applications"), fm.homeDirectoryForCurrentUser.appending(path: "Applications")]
            let found = ids.flatMap { NSWorkspace.shared.urlsForApplications(withBundleIdentifier: $0) }
                + names.flatMap { n in folders.map { $0.appending(path: n + ".app") } }.filter { fm.fileExists(atPath: $0.path) }
            for url in found where seen.insert(url.standardizedFileURL.path).inserted { out.append(url) }
            return out
        }
        p.appName = { url in
            let info = Bundle(url: url)?.infoDictionary
            return (info?["CFBundleDisplayName"] as? String) ?? (info?["CFBundleName"] as? String) ?? url.deletingPathExtension().lastPathComponent
        }
        p.openAppAt = { url in
            NSWorkspace.shared.openApplication(at: url, configuration: NSWorkspace.OpenConfiguration())
            return true
        }
        // The sandbox may ask whether a path exists anywhere (AgentConnections.swift): Claude Code's sessions folder.
        p.cliAgent = { t in
            guard t == .claudeCode else { return false }
            let sessions = DefaultFolders.realHome().appending(path: ".claude/projects", directoryHint: .isDirectory)
            return FileManager.default.fileExists(atPath: sessions.path)
        }
        return p
    }
    #endif

    /// Does nothing; for previews and tests that do not care.
    public static var inert: KnowledgePlatform {
        KnowledgePlatform(copy: { _ in }, chooseFolder: { _, _ in nil }, chooseSaveURL: { _ in nil }, open: { _ in false },
                          openApp: { _ in false }, reveal: { _ in }, hasApp: { _ in false })
    }
}

// MARK: - Coordinator

@MainActor @Observable
public final class KnowledgeCenter {
    /// The open Summary panel.
    public var panel: DeepSummaryModel?
    /// The open hand-over sheet.
    public var handover: HandoverDraft?
    /// Last hand-overs, for the Agents tab ("Handed over · Claude Code · 14:05").
    public private(set) var recent: [HandoverRecord] = []

    @ObservationIgnored public var services: any KnowledgeServices = MemoryKnowledgeServices() {
        didSet { refreshRecent(); refreshAvailability() }
    }
    /// Where a hand-over's files are staged for a local coding agent (~/.counterphase/attachments); tests use a
    /// temporary folder.
    @ObservationIgnored public var staging: AgentAttachmentStaging = .live
    @ObservationIgnored public var platform: KnowledgePlatform = .live {
        didSet { refreshAvailability() }
    }
    /// Whether Hand to agent shows, and which agent apps are here. Cached: refreshed at launch, when the app becomes
    /// active, after a hand-over and when Settings changes; views only read it.
    public private(set) var availability = HandoverAvailability.none
    /// Set by the runtime: a personal agent is connected to Send to agent, or something was sent through it before.
    @ObservationIgnored public var agentSignals: (@MainActor () -> (connected: Bool, sent: Bool))? {
        didSet { refreshAvailability() }
    }
    /// Set by the runtime: an assistant without an API (a ChatGPT dot) is set up, so ChatGPT is offered as a target.
    @ObservationIgnored public var pasteAgents: (@MainActor () -> Bool)? {
        didSet { refreshAvailability() }
    }
    @ObservationIgnored public var writer: any KnowledgeFileWriting = DiskFileWriter()
    @ObservationIgnored public var now: () -> Date = { Date() }
    /// The real home folder (tests use a fake one).
    @ObservationIgnored public var home: URL = DefaultFolders.realHome()
    @ObservationIgnored public var resolveBookmark: DefaultFolders.Resolver = ExportFolder.resolve
    /// Records a content-free security audit row, such as a held-back hand-over (the runtime sets it).
    @ObservationIgnored public var recordSecurityAudit: @Sendable (SecurityAuditEntry) -> Void = { _ in }
    /// An item was summarised or handed over (Feeds learns from it: model-ranked feeds, 3 December 2026).
    @ObservationIgnored public var used: (@MainActor (KnowledgeSubject, FeedSignalKind) -> Void)?

    /// The folders, through the services' settings.
    public var folders: KnowledgeFolders {
        let services = services
        return KnowledgeFolders(load: { services.settings }, save: { services.settings = $0 }, platform: platform, writer: writer,
                                home: home, resolve: resolveBookmark)
    }

    public init() {}

    /// Hand to agent shows (pill, menus, Focus toolbar, ⇧A, Send to Agent…).
    public var showsHandOver: Bool { availability.shows }

    /// Looks again: the agent apps on this Mac (Launch Services, by bundle id and link), the Hand-overs folder, past
    /// hand-overs and the opt-in setting. Cheap, but never per row: call it on launch, activation and changes.
    public func refreshAvailability() {
        var settings = services.settings
        let signals = agentSignals?() ?? (connected: false, sent: false)
        // One-time migration for existing installs that already used hand-over or saved hand-over settings.
        if !settings.handoverOptInMigrated, (services.everHandedOver() || settings.hasSavedHandoverSettings) {
            settings.handoverEnabled = true
            settings.handoverWarningSeen = true
            settings.handoverOptInMigrated = true
            services.settings = settings
        }
        let next = HandoverAvailability(installed: HandoverAvailability.detect(hasApp: platform.hasApp, handler: platform.handler, cli: platform.cliAgent),
                                        hasFolder: settings.handoverFolder != nil || !settings.handoverFolderPath.isEmpty,
                                        usedBefore: signals.sent || services.everHandedOver(), personalAgents: signals.connected,
                                        pasteAgent: pasteAgents?() ?? false, enabled: settings.handoverEnabled)
        if next != availability { availability = next }
    }

    /// Whether the user has already seen and accepted the Hand to agent safety warning.
    public var handoverWarningSeen: Bool { services.settings.handoverWarningSeen }

    /// Settings → Agents → Hand to agent toggle (and onboarding Turn on).
    public func setHandoverEnabled(_ enabled: Bool) {
        var s = services.settings
        s.handoverEnabled = enabled
        if enabled { s.handoverWarningSeen = true }
        s.handoverOptInMigrated = true
        services.settings = s
        refreshAvailability()
    }

    /// Legacy wrapper over `setHandoverEnabled(_:)`.
    public func setHandoverVisibility(_ v: HandoverVisibility) {
        setHandoverEnabled(v == .on)
    }

    // MARK: Summary panel

    /// Opens the Summary panel for an item (or keeps it when it is already that item's) and starts the summary.
    public func summarise(_ subject: KnowledgeSubject) {
        guard subject.canSummarise, subject.aiBlocked == nil else { return }
        if let panel, panel.subject.key == subject.key { panel.start(); return }
        let enriched = services.enrich(subject)
        // Provenance decides: a Telegram item is not sent to a model unless the reader allowed it.
        guard enriched.aiBlocked == nil else { return }
        panel?.close()
        let model = DeepSummaryModel(subject: enriched, center: self)
        panel = model
        model.start()
        used?(subject, .summarised)
    }

    /// Save to knowledge (Marc, 3 December 2026): the item itself, its whole text, with your note, highlights and a
    /// summary only when one was already made. Summarise is the other path: the panel, then its own save. Nothing opens;
    /// the answer is a short line ("Saved to Obsidian › Notes").
    @discardableResult
    public func saveItem(_ subject: KnowledgeSubject) async -> String {
        let model: DeepSummaryModel
        if let panel, panel.subject.key == subject.key { model = panel } else { model = DeepSummaryModel(subject: services.enrich(subject), center: self) }
        var text = await services.body(for: subject)
        if text?.isEmpty ?? true { text = await services.input(for: subject)?.text }
        guard let text, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            return "There is no text to save yet. Open it once its text has loaded."
        }
        model.article = text
        defer { model.article = nil }
        let ok = await model.saveToKnowledge()
        return ok ? (model.status ?? "Saved to your Knowledge folder.") : (model.status ?? "Not saved.")
    }

    /// S: opens the panel, or closes it when it is open on this item.
    public func toggleSummary(_ subject: KnowledgeSubject) {
        if panel?.subject.key == subject.key { closeSummary() } else { summarise(subject) }
    }

    public func closeSummary() {
        panel?.close()
        panel = nil
    }

    // MARK: Hand-over

    /// Opens the hand-over sheet with what is known about the item.
    public func handOver(_ subject: KnowledgeSubject) {
        let subject = services.enrich(subject)
        guard subject.aiBlocked == nil else { return }
        var item = handoverItem(subject)
        item.selection = selection?(subject)
        used?(subject, .handedOver)
        // The app hands items over in place: a composer in the item's own slot (Agents/Dispatch/HandoverSlotViews.swift).
        // Where no surface can host one (an agent thread, a Reading list row), the sheet opens instead.
        if let openComposer, openComposer(item) { return }
        let draft = HandoverDraft(item: item, center: self)
        handover = draft
        Task { [weak draft, weak self] in
            guard let self, let draft else { return }
            draft.item = await filled(draft.item)
        }
    }

    public func closeHandover() { handover = nil }

    /// Set by the shell: the text selected in the open reader for this item, if any (it goes as the "Selection" part).
    @ObservationIgnored public var selection: (@MainActor (KnowledgeSubject) -> String?)?

    /// Set by the shell: the paired email agents the sheet offers (`AgentSendModel.emailTargets`).
    @ObservationIgnored public var emailAgents: @MainActor () -> [AgentEmailRecipient] = { [] }
    /// Set by the shell: hands the sheet's exact payload (and a mail's files) to an email agent through the Agents
    /// page's outbox (`AgentSendModel.deliver`). The sheet already asked for any confirm.
    @ObservationIgnored public var handToEmail: (@MainActor (HandoverItem, HandoverIncludes, HandoverPayload, String, [AgentAttachment]) async -> SendOutcome)?

    /// Set by the runtime: ⇧A and Hand to agent open the composer in the item's slot. False when no surface on screen
    /// can host it; the sheet is used then.
    @ObservationIgnored public var openComposer: (@MainActor (HandoverItem) -> Bool)?

    /// The text an agent may get for an item (mail body, article, reminder notes), loaded on demand.
    public func body(for subject: KnowledgeSubject) async -> String? { await services.body(for: subject) }

    /// What a hand-over passes beside the details: the item's text and, for a mail, its earlier messages.
    public func handoverContext(for subject: KnowledgeSubject) async -> HandoverContext { await services.handoverContext(for: subject) }

    /// `item` with its text and thread read from the store (what it already carries stays when the store has none).
    public func filled(_ item: HandoverItem) async -> HandoverItem {
        let context = await services.handoverContext(for: item.subject)
        var out = item
        if let body = context.body { out.body = body }
        out.subject.details = context.merged(into: out.subject.details)
        out.thread = context.thread
        out.threadOlder = context.threadOlder
        return out
    }

    /// What is known about an item for a hand-over, before its text is read: the cached summary, your note and highlights.
    public func handoverItem(_ subject: KnowledgeSubject) -> HandoverItem {
        let summary = panel?.subject.key == subject.key ? panel?.summary : services.cachedSummary(subject.key)?.summary
        let note = panel?.subject.key == subject.key ? panel?.note ?? "" : services.note(subject.key)
        return HandoverItem(subject: subject, body: subject.text.isEmpty ? nil : subject.text, summary: summary,
                            highlights: services.highlights(subject.readingKey), note: note)
    }

    public func refreshRecent() { recent = services.recentHandovers() }

    /// The item's chip: "Handed to Claude Code · 14:05", "Copied for Codex · 14:05"; nil when it never reached one.
    public func handedOverLine(_ key: String, calendar: Calendar = .current) -> String? {
        guard let r = recent.first(where: { $0.item == key }) ?? services.lastHandover(key) else { return nil }
        let status = Self.status(r)
        guard status != .failed else { return nil }
        return (status == .copied ? "Copied for " : "Handed to ") + agentName(r) + " · " + Self.time(r, now: now(), calendar: calendar)
    }

    /// "14:05" today, else "1 Dec, 14:05".
    static func time(_ r: HandoverRecord, now: Date, calendar: Calendar) -> String {
        let date = Date(timeIntervalSince1970: TimeInterval(r.ts))
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.timeZone = calendar.timeZone
        f.dateFormat = calendar.isDate(date, inSameDayAs: now) ? "HH:mm" : "d MMM, HH:mm"
        return f.string(from: date)
    }

    /// Where it went: a coding target's name, or a personal agent's connection name.
    public func agentName(_ r: HandoverRecord) -> String {
        if let t = HandoverTarget(rawValue: r.agent) { return t == .other ? "Agent folder" : t.label }
        if r.agent.hasPrefix("dispatch:") { let id = String(r.agent.dropFirst(9)); return agentNames(id) ?? id }
        if r.agent.hasPrefix(HandoverSlotEmailSend.trailPrefix) { return String(r.agent.dropFirst(HandoverSlotEmailSend.trailPrefix.count)) }
        return r.agent
    }

    /// Personal agents' names by connection id (the runtime sets it).
    @ObservationIgnored public var agentNames: (String) -> String? = { _ in nil }

    /// What a record says now: a personal agent's live send state, else what the hand-over did.
    public static func status(_ r: HandoverRecord) -> HandoverStatus {
        if let d = r.dispatchStatus {
            switch d {
            case "queued": return .queued
            case "held": return .held
            case "failed": return .failed
            case "check": return .check
            default:
                switch r.runStatus {
                case "completed"?: return .done
                case "failed"?, "interrupted"?: return .failed
                case "cancelled"?: return .stopped
                default: return .sent
                }
            }
        }
        return HandoverStatus(rawValue: r.status) ?? .saved
    }

    /// Senders switched to "Save automatically" in the app.
    public func setAutoSave(_ on: Bool, for subject: KnowledgeSubject) {
        let key = subject.autoSaveKey
        guard !key.isEmpty else { return }
        var s = services.settings
        s.autoSaveSenders.removeAll { $0.caseInsensitiveCompare(key) == .orderedSame }
        if on { s.autoSaveSenders.append(key) }
        services.settings = s
    }
}

// MARK: - Summary panel

@MainActor @Observable
public final class DeepSummaryModel: Identifiable {
    public enum Phase: Equatable {
        case idle
        case working(DeepSummaryProgress)
        case ready
        /// Plain words for the reader ("The model did not answer. Try again.").
        case failed(String)
        /// No summary model, or no text to work from.
        case unavailable(String)
    }

    public let subject: KnowledgeSubject
    public private(set) var phase: Phase = .idle
    public private(set) var summary: DeepSummary?
    /// The model that wrote the summary shown.
    public private(set) var model: String?
    public private(set) var cached = false
    /// One plain line about what the summary was made from ("Only the link was available."), or nil.
    public private(set) var textNote: String?
    public var note: String { didSet { if note != oldValue { noteChanged() } } }
    public private(set) var highlights: [String]
    /// One line about the last export or save.
    public var status: String?
    /// The last file written (a saved note or an export), for Show in Finder.
    public private(set) var lastSaved: URL?
    public private(set) var obsidianLink: URL?
    /// The item's note in the Knowledge folder, written now or in an earlier session; saving again updates it.
    public private(set) var savedNote: URL?
    /// What the last Save did, for the button's "Saved ✓" / "Updated ✓".
    public enum SaveOutcome: Equatable, Sendable { case saved, updated }
    public private(set) var saveOutcome: SaveOutcome?
    /// The note's text as last written, so the button can tell whether there is anything new to save.
    @ObservationIgnored private var savedText: String?
    /// A save in flight (the setup sheet may be open): a second press waits rather than racing it.
    public private(set) var isSaving = false

    @ObservationIgnored weak var center: KnowledgeCenter?
    @ObservationIgnored private var task: Task<Void, Never>?
    @ObservationIgnored private var noteTask: Task<Void, Never>?
    @ObservationIgnored var noteDelay: Duration = .milliseconds(500)

    public nonisolated var id: String { subject.key }

    init(subject: KnowledgeSubject, center: KnowledgeCenter) {
        self.subject = subject
        self.center = center
        let services = center.services
        note = services.note(subject.key)
        highlights = services.highlights(subject.readingKey)
        if let c = services.cachedSummary(subject.key) {
            summary = c.summary; model = c.model; cached = true; textNote = c.note
            phase = c.summary.refused ? .failed("The model declined to summarise this. Try another model in Settings → AI & Usage.") : .ready
        }
        restoreSaved()
    }

    /// Saved in an earlier session: "Saved earlier to Obsidian › notes" and an Update button, when the note is still there.
    private func restoreSaved() {
        guard let center, let name = services.savedFile(subject.key) else { return }
        let folders = center.folders
        guard let url = folders.existing(name, role: .knowledge) else { return }
        savedNote = url
        lastSaved = url
        show(folders.place(of: url))
        status = "Saved earlier to " + (savedFolder ?? url.deletingLastPathComponent().lastPathComponent)
    }

    private func show(_ place: KnowledgeFolder.Place) {
        savedFolder = place.folder
        obsidianLink = place.obsidian
    }

    var services: any KnowledgeServices { center?.services ?? MemoryKnowledgeServices() }

    /// Generates when there is nothing yet from the current model.
    public func start() {
        highlights = services.highlights(subject.readingKey)
        if case .working = phase { return }
        if summary != nil, model == services.summaryModelName || services.summaryModelName == nil { return }
        generate()
    }

    public var isWorking: Bool { if case .working = phase { true } else { false } }

    /// Makes the summary (again with `force`). Progress shows as it goes; the result is cached by the engine.
    public func generate(force: Bool = false) {
        guard !isWorking else { return }
        guard services.summaryModelName != nil else {
            if summary == nil { phase = .unavailable("Set up an assistant model in Settings → AI & Usage to summarise.") }
            return
        }
        phase = .working(DeepSummaryProgress(done: 0, total: 1, label: "Getting the text"))
        let services = services, subject = subject
        let report: @Sendable (DeepSummaryProgress) -> Void = { [weak self] p in
            Task { @MainActor in if self?.isWorking == true { self?.phase = .working(p) } }
        }
        task = Task { [weak self] in
            guard let input = await services.input(for: subject) else {
                self?.phase = .unavailable("There is no text to summarise yet. Open the item once its text has loaded.")
                return
            }
            do {
                let result = try await services.summarise(input, force: force, progress: report)
                guard let self, !Task.isCancelled else { return }
                guard let result else { self.phase = .unavailable("There is no text to summarise."); return }
                self.summary = result.summary
                self.model = result.model
                self.cached = result.cached
                self.textNote = result.note
                if result.summary.refused {
                    self.phase = .failed("The model declined to summarise this. Try another model in Settings → AI & Usage.")
                } else if result.summary.isEmpty {
                    self.phase = .failed("Nothing in the answer could be checked against the text. Try Regenerate.")
                } else {
                    self.phase = .ready
                    self.autoSaveIfWanted()
                }
            } catch is CancellationError {
                self?.phase = self?.summary == nil ? .idle : .ready
            } catch {
                self?.phase = .failed("The assistant model did not answer. Check it in Settings → AI & Usage, then try again.")
            }
        }
    }

    public func cancel() {
        task?.cancel()
        task = nil
        phase = summary == nil ? .idle : .ready
    }

    func close() {
        task?.cancel()
        flushNote()
    }

    // MARK: Note

    private func noteChanged() {
        noteTask?.cancel()
        let delay = noteDelay
        noteTask = Task { [weak self] in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled else { return }
            self?.flushNote()
        }
    }

    public func flushNote() {
        noteTask?.cancel()
        noteTask = nil
        services.saveNote(subject.key, note)
    }

    // MARK: Export

    /// The item's text, when this save is the item itself (Save to knowledge) rather than the Summary panel's.
    @ObservationIgnored var article: String?

    public var knowledgeNote: KnowledgeNote {
        KnowledgeNote(subject: subject, summary: summary, model: model, note: note, highlights: highlights, article: article)
    }

    public func markdown(frontMatter: Bool) -> String {
        KnowledgeMarkdown.render(knowledgeNote, values: services.values, frontMatter: frontMatter)
    }

    public func copyMarkdown() {
        center?.platform.copy(markdown(frontMatter: false))
        status = "Copied as Markdown."
        services.log("knowledge:copy", ok: true)
    }

    public func saveAs() {
        guard let center else { return }
        let name = KnowledgeMarkdown.fileName(subject, pattern: services.values.filenamePattern)
        guard let url = center.platform.chooseSaveURL(name) else { return }
        do {
            try center.writer.write(Data(markdown(frontMatter: true).utf8), to: url)
            lastSaved = url
            savedFolder = center.folders.display(url.deletingLastPathComponent())
            obsidianLink = nil
            status = "Exported to " + (savedFolder ?? url.lastPathComponent)
            services.log("knowledge:save-as", ok: true)
        } catch {
            // A save panel already asked about replacing; write over in that case only.
            if (try? PrivateFile.replace(Data(markdown(frontMatter: true).utf8), at: url)) != nil {
                lastSaved = url
                savedFolder = center.folders.display(url.deletingLastPathComponent())
                obsidianLink = nil
                status = "Exported to " + (savedFolder ?? url.lastPathComponent)
                services.log("knowledge:save-as", ok: true)
            } else {
                status = "Could not save there."
                services.log("knowledge:save-as", ok: false)
            }
        }
    }

    /// "Documents/Counterphase/Knowledge", or nil before the folders are set up.
    public var folderName: String? { center?.folders.display(.knowledge) }

    /// The folder the last save went to, for "Saved to … · Open".
    public private(set) var savedFolder: String?

    /// Save to knowledge base: the item's note in the Knowledge folder (the setup sheet the first time). Saving again
    /// brings the same note up to date; a new file only when there was none or it was deleted.
    @discardableResult
    public func saveToKnowledge() async -> Bool {
        guard let center, !isSaving else { return false }
        isSaving = true
        defer { isSaving = false }
        flushNote()
        let name = KnowledgeMarkdown.fileName(subject, pattern: services.values.filenamePattern)
        let text = markdown(frontMatter: true)
        let written = await center.folders.save(text, existing: services.savedFile(subject.key), named: name, role: .knowledge, ask: true,
                                                reason: "Choose where notes are saved before the first one.")
        return saved(written, text: text, auto: false)
    }

    /// The automatic save: never asks, so it needs no waiting.
    @discardableResult
    func saveAutomatically() -> Bool {
        guard let center else { return false }
        flushNote()
        let name = KnowledgeMarkdown.fileName(subject, pattern: services.values.filenamePattern)
        let text = markdown(frontMatter: true)
        return saved(center.folders.save(text, existing: services.savedFile(subject.key), named: name, role: .knowledge), text: text, auto: true)
    }

    private func saved(_ written: Result<KnowledgeFolders.Saved, FolderProblem>, text: String, auto: Bool) -> Bool {
        guard let center else { return false }
        let action = auto ? "knowledge:auto-save" : "knowledge:save"
        let folders = center.folders
        switch written {
        case .success(let result):
            let url = result.url
            let changed = savedText != text
            lastSaved = url
            savedNote = url
            folderProblem = nil
            show(folders.place(of: url))
            let place = savedFolder ?? url.deletingLastPathComponent().lastPathComponent
            if !result.replaced {
                saveOutcome = .saved
            } else if changed || saveOutcome == nil {
                saveOutcome = .updated
            }
            savedText = text
            if auto { status = "Saved automatically to " + place }
            else { status = (saveOutcome == .updated ? "Updated in " : "Saved to ") + place }
            services.recordSave(subject.key, file: url.lastPathComponent, auto: auto)
            services.log(action, ok: true)
            return true
        case .failure(let problem):
            if !auto || problem != .noFolder {
                status = "Not saved: " + problem.phrase(.knowledge, home: center.home) + "."
                folderProblem = problem
                saveOutcome = nil
            }
            if problem != .noFolder { services.log(action, ok: false) }
            return false
        }
    }

    /// Nothing new since the last save: the button reads "Saved ✓" or "Updated ✓".
    public var saveIsCurrent: Bool { saveOutcome != nil && savedText == markdown(frontMatter: true) }

    /// The Save button's title: "Save to knowledge base", "Saving…", "Saved ✓", "Updated ✓", or "Update note" once
    /// the summary or your note changed after a save.
    public var saveTitle: String {
        if isSaving { return "Saving…" }
        if saveIsCurrent { return saveOutcome == .updated ? "Updated ✓" : "Saved ✓" }
        return savedNote != nil ? "Update note" : "Save to knowledge base"
    }

    /// The last save's folder problem, for its Reconnect button.
    public private(set) var folderProblem: FolderProblem?

    /// Reconnect folder… / Choose folder…, then save again.
    public func fixFolder() async {
        guard let center, let problem = folderProblem else { return }
        let ok = problem == .noFolder ? await center.folders.setUp(reason: "Choose where notes are saved.") : await center.folders.reconnect(.knowledge)
        guard ok else { return }
        folderProblem = nil
        await saveToKnowledge()
    }

    public func openInObsidian() {
        guard let obsidianLink else { return }
        _ = center?.platform.open(obsidianLink)
    }

    /// Show in Finder: the saved note selected in its folder.
    public func revealSaved() {
        guard let lastSaved else { return }
        center?.platform.reveal(lastSaved)
    }

    // MARK: Save automatically

    /// Switched on in the app for this sender or feed.
    public var autoSave: Bool {
        get { services.settings.autoSaveSenders.contains { KnowledgeAutoSave.matches($0, subject: subject) } }
        set { center?.setAutoSave(newValue, for: subject) }
    }

    /// Listed in counterphase.toml, so the switch cannot turn it off.
    public var autoSaveFromFile: Bool { services.values.autoSaveSenders.contains { KnowledgeAutoSave.matches($0, subject: subject) } }

    func autoSaveIfWanted() {
        let s = services
        let hasFolder: Bool
        if case .ready? = center?.folders.state(.knowledge) { hasFolder = true } else { hasFolder = false }
        guard KnowledgeAutoSave.shouldSave(subject: subject, summary: summary, hasFolder: hasFolder, app: s.settings.autoSaveSenders,
                                           file: s.values.autoSaveSenders, alreadySaved: s.wasSaved(subject.key)) else { return }
        saveAutomatically()
    }

    public func handOver() { center?.handOver(subject) }

    /// Hand to agent shows here only where it shows everywhere (HandoverAvailability).
    public var showsHandOver: Bool { center?.showsHandOver ?? false }
}

extension KnowledgeSubject {
    static let placeholder = KnowledgeSubject(key: "", kind: .feed, title: "", date: Date(timeIntervalSince1970: 0))
}

// MARK: - Hand-over sheet

@MainActor @Observable
public final class HandoverDraft: Identifiable {
    public let id = UUID()
    public var item: HandoverItem {
        didSet {
            guard item != oldValue else { return }
            invalidate()
            safety = nil
            awaitingConfirm = false
            assessSafety()
        }
    }
    public var target: HandoverTarget {
        didSet {
            if target != oldValue {
                awaitingConfirm = false
                var s = services.settings
                s.lastAgent = target.rawValue
                services.settings = s
                mode = s.mode(for: target)
                invalidate()
            }
        }
    }
    public var prompt: String
    public var presetName: String?
    public var includes: HandoverIncludes { didSet { if includes != oldValue { invalidate() } } }
    public var mode: HandoverMode {
        didSet {
            if mode != oldValue {
                // An email agent's mode lives with this hand-over only; a coding agent's is remembered.
                if emailAgent == nil {
                    var s = services.settings
                    s.setMode(mode, for: target)
                    services.settings = s
                }
                invalidate()
            }
        }
    }
    /// Paired email agents (Muse, say), offered before the apps on this Mac.
    public let emailTargets: [AgentEmailRecipient]
    /// The email agent chosen instead of `target`; nil when an app, the folder or the clipboard is chosen.
    public var emailAgent: String? {
        didSet {
            guard emailAgent != oldValue else { return }
            awaitingConfirm = false
            invalidate()
        }
    }
    public let presets: [HandoverPresetSpec]
    /// The agent apps on this Mac, then the agent folder and the clipboard (HandoverAvailability.sheetTargets).
    public let targets: [HandoverTarget]
    public private(set) var result: HandoverReceipt?
    public let fence = UntrustedFence.handover()
    /// The local injection check of the item (HandoverGate); nil until the background read finishes.
    public private(set) var safety: HandoverSafetyDecision?
    /// A hand-over was held back because the item is flagged; the button reads "Send anyway".
    public private(set) var awaitingConfirm = false
    /// The mail's own files (images, PDFs, documents) that can go with it, read when the sheet opens.
    public private(set) var attachments: [AgentAttachment] = []
    /// The owner chose to send them (off by default: a file is the item's content, so it is an explicit opt-in).
    public var includeAttachments = false { didSet { if includeAttachments != oldValue { invalidate() } } }
    /// The folder the files are staged in for this sheet, fixed so the preview names the exact paths.
    public let attachmentBatch = UUID()

    @ObservationIgnored weak var center: KnowledgeCenter?
    @ObservationIgnored let opened: Date
    @ObservationIgnored private var fitCache: (reserve: Int, fit: HandoverFit)?
    @ObservationIgnored public private(set) var fitBuildCount = 0
    private var partsVersion = 0

    init(item: HandoverItem, center: KnowledgeCenter) {
        self.item = item
        self.center = center
        self.opened = center.now()
        let services = center.services
        presets = services.presets
        let installed = center.availability.installed
        let paste = center.availability.pasteAgent
        targets = HandoverAvailability.sheetTargets(installed: installed, paste: paste)
        emailTargets = center.emailAgents()
        // The last choice while it is offered, else the first agent app here, else the agent folder.
        let initialTarget = HandoverAvailability.defaultTarget(remembered: HandoverTarget(rawValue: services.settings.lastAgent), installed: installed,
                                                               paste: paste)
        target = initialTarget
        mode = services.settings.mode(for: initialTarget)
        includes = .defaults(for: item.subject.kind)
        prompt = ""
        if let first = presets.first { apply(first) }
        assessSafety()
        loadAttachments()
    }

    private func assessSafety() {
        let item = item
        Task { [weak self] in
            let a = await HandoverGate.assessAsync(item)
            guard let self, self.item == item, self.safety == nil else { return }
            self.safety = HandoverSafetyDecision(assessment: a)
        }
    }

    /// Reads the mail's files; the toggle shows once they are known.
    func loadAttachments() {
        guard item.subject.kind == .mail else { return }
        let subject = item.subject
        let services = services
        Task { [weak self] in
            let files = await services.attachments(for: subject)
            guard let self, self.item.subject.key == subject.key else { return }
            self.attachments = files
        }
    }

    /// The chosen email agent, while it is still offered.
    public var emailRecipient: AgentEmailRecipient? { emailAgent.flatMap { id in emailTargets.first { $0.agent == id } } }

    /// Where it goes, as the gate and the send see it.
    public var sendTarget: SendTarget { emailAgent.map { .email($0) } ?? .coding(target) }

    /// The chosen agent's name ("Muse", "Claude Code").
    public var targetLabel: String { emailRecipient?.name ?? target.label }

    public var limits: HandoverLimits { .of(sendTarget) }

    /// The chosen agent takes files: an email agent as real attachments, a coding agent on this Mac as staged copies.
    public var takesAttachments: Bool { emailAgent != nil || target.readsLocalFiles }

    /// The files go with this hand-over: chosen, and the agent takes files.
    public var attachmentsGo: Bool { includeAttachments && !attachments.isEmpty && takesAttachments }

    /// The lines naming the files, added under the request: the names attached to the email, or the staged paths.
    var attachmentNote: String {
        guard attachmentsGo else { return "" }
        if emailAgent != nil { return AgentAttachmentStaging.emailNote(attachments, fromItem: true) }
        let staging = center?.staging ?? .live
        return AgentAttachmentStaging.promptNote(staging.plan(attachments, batch: attachmentBatch), list: attachments, fromItem: true)
    }

    /// The request as it goes: the owner's words and, when files go, where they are.
    var request: String { AgentAttachmentStaging.prompt(prompt, with: attachmentNote) }

    private func ensureSafety() -> HandoverSafetyDecision {
        if let safety { return safety }
        let d = HandoverGate.decision(item)
        safety = d
        return d
    }

    /// The item is flagged: the sheet shows the calm warning.
    public var flagged: Bool { safety?.assessment.isFlagged == true }

    var services: any KnowledgeServices { center?.services ?? MemoryKnowledgeServices() }

    private func invalidate() {
        fitCache = nil
        partsVersion += 1
    }

    public func apply(_ preset: HandoverPresetSpec) {
        presetName = preset.name
        prompt = preset.prompt
        // A preset's agent only when it is offered here.
        if let a = preset.agent, targets.contains(HandoverTarget(a)) { target = HandoverTarget(a); emailAgent = nil }
        includes = preset.include.map(HandoverIncludes.init) ?? .defaults(for: item.subject.kind)
    }

    private var promptBytes: Int {
        let p = request.trimmingCharacters(in: .whitespacesAndNewlines)
        return p.isEmpty ? 0 : p.utf8.count + 2
    }

    private func fitted() -> HandoverFit {
        _ = partsVersion
        let need = promptBytes
        if let c = fitCache {
            if !c.fit.trim.leftOut, c.fit.bytes + need <= c.fit.cap { return c.fit }
            if c.fit.trim.leftOut, need <= c.reserve, need > c.reserve - 4_096 || c.reserve == 0 { return c.fit }
        }
        let limits = limits
        let label = targetLabel
        func make(_ reserve: Int) -> HandoverFit {
            fitBuildCount += 1
            return HandoverBudget.fit(item, includes: includes, prompt: "", targetLabel: label, mode: mode,
                                      now: opened, limits: limits, reserve: reserve, fence: fence)
        }
        var fit = make(0)
        var reserve = 0
        if fit.trim.leftOut || fit.bytes + need > fit.cap {
            reserve = ((need + 2_047) / 2_048) * 2_048
            fit = make(reserve)
        }
        fitCache = (reserve, fit)
        return fit
    }

    /// Exactly what will be passed: assembled in O(1) from the cached suffix, identical byte-for-byte to delivery.
    public var packet: String { HandoverPacket.assemble(prompt: request, suffix: fitted().suffix) }

    /// The packet's UTF-8 byte count, cached arithmetically on keystrokes.
    public var bytes: Int { fitted().bytes + promptBytes }

    public var fit: HandoverFit { fitted() }

    /// The single destination payload shared verbatim between preview and delivery.
    public var payload: HandoverPayload {
        let f = fitted()
        let text = request
        let full = HandoverPacket.assemble(prompt: text, suffix: f.suffix)
        let exactFit = HandoverFit(packet: full, suffix: f.suffix, fence: fence, bytes: full.utf8.count,
                                   fullBytes: f.fullBytes + promptBytes, trim: f.trim, cap: f.cap, fits: full.utf8.count <= f.cap)
        return HandoverPayload(prompt: text.trimmingCharacters(in: .whitespacesAndNewlines), packet: full, fit: exactFit,
                               mode: mode, fence: fence, created: opened)
    }

    /// Earlier messages that will leave in this packet, oldest first.
    public var includedThreadTurns: [HandoverThreadTurn] {
        guard includes.thread else { return [] }
        let turns = item.thread.sorted { $0.date < $1.date }.filter { !$0.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        let dropped = min(max(fitted().trim.threadDropped, 0), turns.count)
        return Array(turns.dropFirst(dropped))
    }

    public var hasBody: Bool { !(item.body ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    public var hasSummary: Bool { item.summary.map { !$0.isEmpty && !$0.refused } ?? false }
    /// The short gist stands in under Summary until there is a deep summary.
    public var hasGist: Bool { !item.subject.gist.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    /// Hand over and open (⌘↩): delivers the exact previewed payload; `result` says exactly what happened.
    public func handOver() async {
        guard let center else { return }
        // A flagged item does not go in one click or to the agent folder: the first press is held and logged, the
        // second ("Send anyway") is the reader's explicit confirm.
        let decision = ensureSafety()
        let sendTarget = sendTarget
        if !awaitingConfirm, !HandoverGate.allows(decision, target: sendTarget) {
            if let entry = HandoverGate.auditEntry(decision, target: sendTarget, now: center.now()) {
                center.recordSecurityAudit(entry)
            }
            awaitingConfirm = true
            return
        }
        let built = payload
        if let r = emailRecipient {
            // An email agent: the exact payload as the email's body, a mail's files as real attachments, through the
            // Agents page's outbox and its undo pause.
            guard let send = center.handToEmail else {
                result = HandoverReceipt(status: .failed, lines: [.problem("Nothing was handed over: Mail isn't ready yet. Try again in a moment.")])
                return
            }
            let outcome = await send(item, includes, built, r.agent, attachmentsGo ? attachments : [])
            result = Self.emailReceipt(outcome, name: r.name)
            return
        }
        if attachmentsGo {
            // The files first, where the packet says they are; nothing is handed over without them.
            do {
                try center.staging.stage(attachments, batch: attachmentBatch, now: center.now())
            } catch {
                center.staging.discard(batch: attachmentBatch)
                let message = (error as? AgentAttachmentProblem)?.message ?? "Could not save the attachments for \(target.label)."
                result = HandoverReceipt(status: .failed, lines: [.problem("Nothing was handed over: " + message)])
                return
            }
        }
        result = await center.deliver(item, includes: includes, prompt: built.prompt, target: target, mode: built.mode, payload: built)
        // Not handed over (or cancelled): the staged copies go now. Fixing the folder hands over again and stages them anew.
        if attachmentsGo, Task.isCancelled || result?.status == .failed { center.staging.discard(batch: attachmentBatch) }
    }

    /// What a hand-over to an email agent did, as the sheet's receipt shows it. Never "done" when it did not go.
    static func emailReceipt(_ outcome: SendOutcome, name: String) -> HandoverReceipt {
        guard outcome.kind != .failed else {
            return HandoverReceipt(status: .failed, lines: [.problem("Nothing was handed over: " + outcome.message)])
        }
        return HandoverReceipt(status: .opened, lines: [.opened("Emailing \(name) from your account"),
                                                        .next("Undo it on \(name)'s page in Agents during Mail's undo pause"),
                                                        .next("\(name) answers when it checks its mail")])
    }

    /// The primary button's title.
    public var actionLabel: String {
        if awaitingConfirm { return HandoverGate.confirmLabel }
        return emailAgent != nil ? "Send" : target.actionLabel(hasItem: true)
    }

    public var canOpenAgain: Bool { result.map { center?.canOpenAgain($0) ?? false } ?? false }

    public func openAgain() {
        guard let result else { return }
        center?.openAgain(result)
    }

    /// Reconnect folder… / Choose folder…, then hand over again.
    public func fixFolder() async {
        guard let center, let problem = result?.failure, await center.fixFolder(problem) else { return }
        result = nil
        awaitingConfirm = true   // already handed over once; the folder came back
        await handOver()
    }

    public func revealFile() {
        guard let file = result?.file else { return }
        center?.platform.reveal(file)
    }
}

// MARK: - In memory

@MainActor
public final class MemoryKnowledgeServices: KnowledgeServices {
    public var summaryModelName: String?
    public var summaries: [String: DeepSummaryResult] = [:]
    public var inputs: [String: DeepSummaryInput] = [:]
    public var make: ((DeepSummaryInput) async throws -> DeepSummary?)?
    public var notes: [String: String] = [:]
    public var highlightRows: [String: [String]] = [:]
    public var bodies: [String: String] = [:]
    /// Earlier messages of a mail's thread, by item key.
    public var threads: [String: [HandoverThreadTurn]] = [:]
    /// A mail's attached files, by item key.
    public var files: [String: [AgentAttachment]] = [:]
    public var settings = KnowledgeSettings()
    public var values = KnowledgeValues.defaults
    public var filePresets: [HandoverPresetSpec] = []
    public var saves: [(key: String, file: String, auto: Bool)] = []
    public var handovers: [HandoverRecord] = []
    public var logLines: [(String, Bool)] = []
    public var now: () -> Date = { Date() }

    public init() {}

    public func cachedSummary(_ key: String) -> DeepSummaryResult? { summaries[key] }
    public func attachments(for subject: KnowledgeSubject) async -> [AgentAttachment] { files[subject.key] ?? [] }
    public func input(for subject: KnowledgeSubject) async -> DeepSummaryInput? { inputs[subject.key] }
    public func summarise(_ input: DeepSummaryInput, force: Bool,
                          progress: @escaping @Sendable (DeepSummaryProgress) -> Void) async throws -> DeepSummaryResult? {
        if !force, let have = summaries[input.item], have.model == summaryModelName { return DeepSummaryResult(summary: have.summary, model: have.model, cached: true) }
        guard let make, let s = try await make(input) else { return nil }
        let r = DeepSummaryResult(summary: s, model: summaryModelName ?? "test", cached: false)
        summaries[input.item] = r
        return r
    }
    public func enrich(_ subject: KnowledgeSubject) -> KnowledgeSubject { subject }
    public func note(_ key: String) -> String { notes[key] ?? "" }
    public func saveNote(_ key: String, _ text: String) { notes[key] = text }
    public func highlights(_ key: String) -> [String] { highlightRows[key] ?? [] }
    public func body(for subject: KnowledgeSubject) async -> String? { bodies[subject.key] }
    public func handoverContext(for subject: KnowledgeSubject) async -> HandoverContext {
        HandoverContext(body: bodies[subject.key] ?? (subject.text.isEmpty ? nil : subject.text),
                        thread: (threads[subject.key] ?? []).sorted { $0.date < $1.date })
    }
    public var presets: [HandoverPresetSpec] { HandoverPresetSpec.effective(file: filePresets) }
    public func wasSaved(_ key: String) -> Bool { saves.contains { $0.key == key } }
    public func savedFile(_ key: String) -> String? { saves.last { $0.key == key }?.file }
    public func recordSave(_ key: String, file: String, auto: Bool) { saves.append((key, file, auto)) }
    public func everHandedOver() -> Bool { !handovers.isEmpty }
    public func recordHandover(_ subject: KnowledgeSubject, agent: String, file: String?, status: String, via: String?, ref: String?) {
        handovers.insert(HandoverRecord(id: Int64(handovers.count + 1), item: subject.key, title: subject.title, agent: agent,
                                        ts: Int(now().timeIntervalSince1970), file: file, status: status, via: via, ref: ref), at: 0)
    }
    public func lastHandover(_ key: String) -> HandoverRecord? { handovers.first { $0.item == key } }
    public func recentHandovers() -> [HandoverRecord] { handovers }
    public func log(_ action: String, ok: Bool) { logLines.append((action, ok)) }
}
