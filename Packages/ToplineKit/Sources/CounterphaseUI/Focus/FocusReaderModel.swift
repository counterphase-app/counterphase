// Focus reading (R2-C): one newsletter or article, full window, nothing else. The presenter opens and closes the
// session; the session holds the extracted text, the reader's preferences, the timer, the ambient sound and the
// highlights. Esc or × leaves; leaving fades the sound out and stops the clock.

import Foundation
import Observation
import CounterphaseCore
import CounterphaseMail
import CounterphaseStore

/// How the reader looks and sounds; remembered between sessions.
public struct FocusPreferences: Codable, Sendable, Equatable {
    public static let key = "focus.preferences"
    public static let sizes: ClosedRange<Double> = 14...26

    public var fontSize: Double = 19
    public var serif = true
    /// 0 counts up; otherwise a session of this many minutes.
    public var sessionMinutes = 0
    public var ambient: AmbientKind = .off
    public var volume: Double = 0.5

    public init() {}

    public var timerMode: FocusTimer.Mode { sessionMinutes > 0 ? .session(minutes: sessionMinutes) : .countUp }
}

/// Where focus reading keeps its highlights, preferences and export folder.
@MainActor
public protocol FocusStoring: AnyObject {
    func highlights(mid: String) -> [Highlight]
    func addHighlight(mid: String, start: Int, length: Int, text: String, now: Date) -> Highlight?
    func removeHighlight(id: Int64)
    func preferences() -> FocusPreferences
    func savePreferences(_ p: FocusPreferences)
    func exportFolderBookmark() -> Data?
    func saveExportFolderBookmark(_ data: Data?)
    /// The file an item's highlights were last saved to automatically, so the next save updates it.
    func autoHighlightsFile(mid: String) -> String?
    func recordAutoHighlights(mid: String, file: String, now: Date)
    /// What the highlighted item is (title, source, kind), for the Highlights list.
    func saveHighlightItem(_ record: HighlightItemRecord, now: Date)
}

/// The app's store.
@MainActor
public final class StoreFocusServices: FocusStoring {
    static let folderKey = "focus.exportFolder"
    let store: CounterphaseStore
    public init(store: CounterphaseStore) { self.store = store }

    public func highlights(mid: String) -> [Highlight] { (try? store.highlights(mid: mid)) ?? [] }
    public func addHighlight(mid: String, start: Int, length: Int, text: String, now: Date) -> Highlight? {
        try? store.addHighlight(mid: mid, start: start, length: length, text: text, now: Int(now.timeIntervalSince1970))
    }
    public func removeHighlight(id: Int64) { try? store.removeHighlight(id: id) }
    public func preferences() -> FocusPreferences { store.preference(FocusPreferences.key, default: FocusPreferences()) }
    public func savePreferences(_ p: FocusPreferences) { try? store.setSetting(FocusPreferences.key, json: p) }
    public func exportFolderBookmark() -> Data? { (try? store.setting(Self.folderKey)).flatMap { Data(base64Encoded: $0) } }
    public func saveExportFolderBookmark(_ data: Data?) { try? store.setSetting(Self.folderKey, data?.base64EncodedString()) }
    public func autoHighlightsFile(mid: String) -> String? { (try? store.autoHighlightsFile(item: mid)) ?? nil }
    public func recordAutoHighlights(mid: String, file: String, now: Date) {
        try? store.recordAutoHighlights(item: mid, file: file, now: Int(now.timeIntervalSince1970))
    }
    public func saveHighlightItem(_ record: HighlightItemRecord, now: Date) {
        try? store.saveHighlightItem(record, now: Int(now.timeIntervalSince1970))
    }
}

/// In memory, for fixtures and tests.
@MainActor
public final class MemoryFocusServices: FocusStoring {
    public var rows: [Highlight] = []
    public var prefs = FocusPreferences()
    public var folder: Data?
    private var nextID: Int64 = 1
    public init() {}

    public func highlights(mid: String) -> [Highlight] { rows.filter { $0.mid == mid }.sorted { ($0.start, $0.id) < ($1.start, $1.id) } }
    public func addHighlight(mid: String, start: Int, length: Int, text: String, now: Date) -> Highlight? {
        let h = Highlight(id: nextID, mid: mid, start: start, length: length, text: text, created: Int(now.timeIntervalSince1970))
        nextID += 1
        rows.append(h)
        return h
    }
    public func removeHighlight(id: Int64) { rows.removeAll { $0.id == id } }
    public func preferences() -> FocusPreferences { prefs }
    public func savePreferences(_ p: FocusPreferences) { prefs = p }
    public func exportFolderBookmark() -> Data? { folder }
    public func saveExportFolderBookmark(_ data: Data?) { folder = data }
    public var autoFiles: [String: String] = [:]
    public func autoHighlightsFile(mid: String) -> String? { autoFiles[mid] }
    public func recordAutoHighlights(mid: String, file: String, now: Date) { autoFiles[mid] = file }
    public var items: [String: HighlightItemRecord] = [:]
    public func saveHighlightItem(_ record: HighlightItemRecord, now: Date) { items[record.key] = record }
}

// MARK: - Session

@MainActor @Observable
public final class FocusReaderModel {
    public let item: MailItem
    let highlightKey: String
    public private(set) var document = ReaderDocument(blocks: [])
    public private(set) var loaded = false
    public private(set) var highlights: [Highlight] = []
    public var preferences: FocusPreferences {
        didSet {
            guard preferences != oldValue else { return }
            if preferences.ambient != oldValue.ambient { ownsSound = true; keptSound = nil }
            var saved = preferences
            if let kept = keptSound { saved.ambient = kept.kind; saved.volume = kept.volume }
            services.savePreferences(saved)
            if preferences.sessionMinutes != oldValue.sessionMinutes { timer.setMode(preferences.timerMode) }
            if preferences.ambient != oldValue.ambient { player.play(preferences.ambient, volume: preferences.volume) }
            else if preferences.volume != oldValue.volume { player.setVolume(preferences.volume) }
        }
    }
    public private(set) var timer: FocusTimer
    /// The clock the view shows; advanced by `tick`.
    public private(set) var now: Date
    /// How far down the text the reader has scrolled, 0…1.
    public var progress: Double = 0
    /// The selected range in the reader text (UTF-16), empty when nothing is selected.
    public var selection = NSRange(location: 0, length: 0)
    public var drawerOpen = false
    /// A highlight the text view should scroll to.
    public var reveal: NSRange?
    /// One line about the last export.
    public var exportStatus: String?
    /// "Documents/Counterphase/Highlights": where the last save went, for "Saved to … · Open".
    public private(set) var savedFolder: String?
    public private(set) var lastSaved: URL?
    /// A folder problem from the last save, for its Reconnect folder… button.
    public private(set) var folderProblem: FolderProblem?
    /// The shell's folders (Knowledge, Highlights); nil in fixtures, where export asks for a folder as before.
    @ObservationIgnored var folders: (@MainActor () -> KnowledgeFolders?)?
    /// Called after a highlight is added or removed.
    @ObservationIgnored var changed: (@MainActor () -> Void)?
    /// Remote images may be fetched for this reading: from the start when Settings → Mail → Remote images loads them
    /// for this mail (the default), otherwise once the reader clicks Load images (for this reading only). Fetching
    /// tells the sender the mail was opened; it goes through the shared image store (no cookies, no referrer).
    public private(set) var imagesAllowed = false
    /// An image shown large over the text.
    public var lightbox: ReaderImage?

    @ObservationIgnored let services: any FocusStoring
    @ObservationIgnored let player: any AmbientPlaying
    /// What the item is (title, source, kind, link): the note's front matter and folder, and the Highlights list's row.
    /// The presenter fills it from the feed or mail; `HighlightExport.Source.of(_:)` otherwise.
    @ObservationIgnored public var source: HighlightExport.Source
    /// The sound was started by this reading (or changed here), so leaving fades it out. A sound already playing when
    /// the reader opened (the Brief's Sound widget, the same engine) carries on afterwards.
    @ObservationIgnored private(set) var ownsSound = true
    /// The reader's own remembered sound while it shows one already playing; saved in its place so the Brief's sound
    /// does not become the reader's default.
    @ObservationIgnored private var keptSound: (kind: AmbientKind, volume: Double)?
    @ObservationIgnored private var lastHTML: String?
    /// Reads the message's blocks from the raw message (attached and remote images included); preferred over the
    /// sanitised document once it answers.
    @ObservationIgnored var documentSource: (@MainActor () async -> ReaderDocument?)?
    @ObservationIgnored private var fromSource = false
    @ObservationIgnored var chooseFolder: @MainActor () -> URL? = {
        #if os(macOS)
        ExportFolder.choose()
        #else
        nil
        #endif
    }

    public init(item: MailItem, html: String? = nil, services: any FocusStoring, player: any AmbientPlaying, now: Date = Date(),
                source: (@MainActor () async -> ReaderDocument?)? = nil, imagesAllowed: Bool = false, highlightKey: String? = nil) {
        self.item = item
        self.highlightKey = highlightKey ?? item.mid
        self.source = .of(item)
        self.imagesAllowed = imagesAllowed
        self.documentSource = source
        self.services = services
        self.player = player
        self.now = now
        var prefs = services.preferences()
        let playing = player.nowPlaying
        if playing != .off {
            keptSound = (prefs.ambient, prefs.volume)
            prefs.ambient = playing
            prefs.volume = player.nowVolume
            ownsSound = false
        }
        self.preferences = prefs
        self.timer = FocusTimer(mode: prefs.timerMode)
        highlights = services.highlights(mid: self.highlightKey)
        load(html: html)
        refreshFromSource()
        if playing == .off, prefs.ambient != .off { player.play(prefs.ambient, volume: prefs.volume) }
    }

    // MARK: Text

    /// Extracts the readable text once the body is here (it may arrive after the reader opens).
    public func load(html: String?) {
        guard !fromSource else { return }
        guard let html, !html.isEmpty, html != lastHTML else {
            if !loaded, html == nil, !item.snippet.isEmpty, document.isEmpty {
                document = ReaderExtract.extract(plain: item.snippet)
            }
            return
        }
        lastHTML = html
        document = ReaderExtract.extract(html: html)
        if document.isEmpty, !item.snippet.isEmpty { document = ReaderExtract.extract(plain: item.snippet) }
        loaded = true
        highlights = highlights.compactMap(relocate)
        refreshFromSource()
    }

    /// The blocks from the raw message, when the source has them (the body may still be on its way).
    public func load(document doc: ReaderDocument) {
        guard !doc.isEmpty else { return }
        fromSource = true
        if doc != document {
            document = doc
            highlights = highlights.compactMap(relocate)
        }
        loaded = true
    }

    private func refreshFromSource() {
        guard !fromSource, let source = documentSource else { return }
        Task { @MainActor [weak self] in
            guard let doc = await source() else { return }
            self?.load(document: doc)
        }
    }

    // MARK: Images

    /// Lets remote images load for this reading only.
    public func allowImages() { imagesAllowed = true }

    public var hasBlockedImages: Bool { !imagesAllowed && document.hasRemoteImages }

    public var words: Int { document.wordCount }
    public var readingTime: String { ReadingTime.label(words: words) }
    public var minutesLeft: Int { ReadingTime.minutesLeft(words: words, fraction: progress) }

    /// A stored highlight at its offsets, or found again by its text if the extracted text has shifted.
    private func relocate(_ h: Highlight) -> Highlight? {
        let text = document.text as NSString
        if NSMaxRange(h.range) <= text.length, text.substring(with: h.range) == h.text { return h }
        let found = text.range(of: h.text)
        guard found.location != NSNotFound else { return h }   // kept in the drawer and export even if not found
        var moved = h
        moved.start = found.location
        moved.length = found.length
        return moved
    }

    // MARK: Highlights

    public var canHighlight: Bool { selection.length > 0 && !selectedText.isEmpty }

    var selectedText: String {
        let text = document.text as NSString
        guard selection.location != NSNotFound, NSMaxRange(selection) <= text.length else { return "" }
        return text.substring(with: selection).replacingOccurrences(of: "\u{FFFC}", with: "").trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// Saves the selected text as a highlight; overlapping highlights are merged into one.
    public func highlightSelection() {
        guard canHighlight else { return }
        let text = document.text as NSString
        var range = Self.snapped(trimmed(selection, in: text), in: text)
        guard range.length > 0 else { return }
        var merged: Set<Int64> = []
        for h in highlights where NSIntersectionRange(h.range, range).length > 0 || NSMaxRange(h.range) == range.location
            || NSMaxRange(range) == h.start {
            range = NSUnionRange(range, h.range)
            services.removeHighlight(id: h.id)
            merged.insert(h.id)
        }
        highlights.removeAll { merged.contains($0.id) }
        if let h = services.addHighlight(mid: self.highlightKey, start: range.location, length: range.length,
                                         text: text.substring(with: range), now: now) {
            highlights.append(h)
            highlights.sort { $0.start < $1.start }
            var record = source.record
            record.key = highlightKey          // the highlights' own key, whatever the description said
            services.saveHighlightItem(record, now: now)
        }
        selection = NSRange(location: NSMaxRange(range), length: 0)
        autoSave()
        changed?()
    }

    public func removeHighlight(_ h: Highlight) {
        services.removeHighlight(id: h.id)
        highlights.removeAll { $0.id == h.id }
        autoSave()
        changed?()
    }

    /// The highlight under a text offset, if any.
    public func highlight(at offset: Int) -> Highlight? {
        highlights.first { NSLocationInRange(offset, $0.range) }
    }

    /// A selection that starts or ends inside a word takes the whole word: a highlight never keeps half of one.
    static func snapped(_ r: NSRange, in text: NSString) -> NSRange {
        guard r.length > 0 else { return r }
        func isWord(_ i: Int) -> Bool {
            guard i >= 0, i < text.length else { return false }
            let c = text.character(at: i)
            if c == 0x27 || c == 0x2019 { return isLetter(i - 1) && isLetter(i + 1) }   // it's, don’t
            return isLetter(i)
        }
        func isLetter(_ i: Int) -> Bool {
            guard i >= 0, i < text.length else { return false }
            let c = text.character(at: i)
            // A surrogate half is part of a letter outside the basic plane (or an emoji); never split one.
            guard let u = UnicodeScalar(c) else { return UTF16.isLeadSurrogate(c) || UTF16.isTrailSurrogate(c) }
            return CharacterSet.alphanumerics.contains(u)
        }
        var start = r.location, end = NSMaxRange(r)
        if isWord(start) { while isWord(start - 1) { start -= 1 } }
        if isWord(end - 1) { while isWord(end) { end += 1 } }
        return NSRange(location: start, length: end - start)
    }

    private func trimmed(_ r: NSRange, in text: NSString) -> NSRange {
        var start = r.location, end = NSMaxRange(r)
        let skip = CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: "\u{FFFC}"))
        while start < end, let u = UnicodeScalar(text.character(at: start)), skip.contains(u) { start += 1 }
        while end > start, let u = UnicodeScalar(text.character(at: end - 1)), skip.contains(u) { end -= 1 }
        return NSRange(location: start, length: end - start)
    }

    // MARK: Export

    public var markdown: String {
        let first = highlights.map(\.created).min().map { Date(timeIntervalSince1970: TimeInterval($0)) }
        return HighlightExport.markdown(source, highlights: highlights.map(\.text), exported: now, firstHighlighted: first)
    }

    /// "Title 2026-12-01.md", dated by the item, not the day it was saved.
    var noteName: String { HighlightExport.fileName(title: source.title, date: source.date) }

    public var exportFolderName: String? {
        services.exportFolderBookmark().flatMap(ExportFolder.resolve)?.url.lastPathComponent
    }

    /// Writes the highlights note to the chosen folder, asking for one the first time (or when `choose` is set).
    public func export(choose: Bool = false) {
        guard !highlights.isEmpty else { exportStatus = "Highlight something first."; return }
        var folder = choose ? nil : services.exportFolderBookmark().flatMap(ExportFolder.resolve)
        if let refreshed = folder?.refreshed { services.saveExportFolderBookmark(refreshed) }
        if folder == nil {
            guard let url = chooseFolder() else { return }
            if let data = try? ExportFolder.bookmark(for: url) { services.saveExportFolderBookmark(data) }
            folder = (url, nil)
        }
        guard let dir = folder?.url else { return }
        let name = noteName
        do {
            let url = try ExportFolder.withAccess(dir) { try HighlightExport.write(markdown, named: name, in: $0) }
            exportStatus = "Saved “\(url.lastPathComponent)” in \(dir.lastPathComponent)."
        } catch {
            exportStatus = "Could not save to \(dir.lastPathComponent). Choose another folder."
        }
    }

    /// Highlights save themselves (Marc, 2 December 2026): with no other setting, each change updates one note per
    /// item in the Highlights folder. Never asks; without a ready folder the drawer offers to set one up.
    /// Organised (Marc, 3 December 2026): the note goes in a folder per source, "Highlights/<Source>/<Title> <date>.md";
    /// a note saved before that, flat in Highlights/, keeps being updated where it is.
    func autoSave() {
        guard let folders = folders?(), !highlights.isEmpty else { return }
        let state = folders.state(.highlights)
        guard DefaultFolders.autoSavesHighlights(folders.settings, state: state) else { return }
        switch folders.saveHighlights(markdown, existing: services.autoHighlightsFile(mid: self.highlightKey),
                                      relative: HighlightExport.relativePath(source), itemID: HighlightExport.itemID(highlightKey)) {
        case .success(let note):
            services.recordAutoHighlights(mid: self.highlightKey, file: note.relative, now: now)
            saved(note.url, folders, prefix: "Saved to ")
        case .failure(let p):
            folderProblem = p
            exportStatus = "Highlights not saved: " + p.phrase(.highlights) + "."
        }
    }

    /// Whether highlights save themselves into a ready folder; false means the drawer offers set-up.
    public var autoSaving: Bool {
        guard let folders = folders?() else { return false }
        return DefaultFolders.autoSavesHighlights(folders.settings, state: folders.state(.highlights))
    }

    /// The Highlights folder, or nil before the folders are set up.
    public var highlightsFolder: String? { folders?()?.display(.highlights) }

    /// Save to knowledge base: a new note in the Knowledge folder (the setup sheet the first time).
    public func saveToKnowledge() async {
        guard !highlights.isEmpty else { exportStatus = "Highlight something first."; return }
        guard let folders = folders?() else { export(); return }
        switch await folders.write(markdown, named: noteName, role: .knowledge, ask: true, reason: "Choose where notes are saved before the first one.") {
        case .success(let url): saved(url, folders, prefix: "Saved to ")
        case .failure(let p):
            folderProblem = p
            exportStatus = "Not saved: " + p.phrase(.knowledge) + "."
        }
    }

    /// Export to Markdown: anywhere, through a save panel.
    public func exportMarkdown() {
        guard !highlights.isEmpty else { exportStatus = "Highlight something first."; return }
        guard let folders = folders?() else { export(choose: true); return }
        guard let url = folders.platform.chooseSaveURL(noteName) else { return }
        do {
            try folders.writer.write(Data(markdown.utf8), to: url)
        } catch {
            // The save panel already asked about replacing.
            guard (try? folders.writer.replace(Data(markdown.utf8), at: url)) != nil else {
                exportStatus = "Could not export there."
                return
            }
        }
        saved(url, folders, prefix: "Exported to ")
    }

    private func saved(_ url: URL, _ folders: KnowledgeFolders, prefix: String) {
        lastSaved = url
        folderProblem = nil
        savedFolder = folders.display(url.deletingLastPathComponent())
        exportStatus = prefix + (savedFolder ?? url.lastPathComponent)
    }

    /// "Open": the saved note in Finder.
    public func revealSaved() {
        guard let lastSaved, let folders = folders?() else { return }
        folders.platform.reveal(lastSaved)
    }

    /// Set up folders… / Reconnect folder…, then save again.
    public func fixFolder() async {
        guard let folders = folders?() else { return }
        let ok: Bool
        switch folderProblem {
        case .noFolder?, nil: ok = await folders.setUp(reason: "Choose where highlights are saved.")
        case .some: ok = await folders.reconnect(.highlights)
        }
        guard ok else { return }
        folderProblem = nil
        autoSave()
    }

    // MARK: Timer and sound

    public func toggleTimer() { timer.toggle(at: Date()); now = Date() }
    public func resetTimer() { timer.reset(); now = Date() }

    /// Called once a second while the reader is open. A finished session chimes once.
    public func tick(_ date: Date = Date()) {
        now = date
        if timer.tick(at: date) { player.chime() }
    }

    /// Leaving: the sound fades out (unless it was already playing when the reader opened) and the clock stops.
    func leave() {
        timer.pause(at: Date())
        if ownsSound { player.stop() }
    }

    // MARK: Keys

    /// Keys while focus reading: H highlights, T starts or pauses the timer, D shows the highlights,
    /// + and − change the size. Everything else is swallowed so the mail behind does not act.
    func handle(_ key: ShellKey) -> Bool {
        switch key {
        case .char("h"), .char("H"): highlightSelection()
        case .char("t"), .char("T"): toggleTimer()
        case .char("d"), .char("D"): drawerOpen.toggle()
        case .char("+"), .char("="): preferences.fontSize = min(FocusPreferences.sizes.upperBound, preferences.fontSize + 1)
        case .char("-"): preferences.fontSize = max(FocusPreferences.sizes.lowerBound, preferences.fontSize - 1)
        default: break
        }
        return true
    }
}

// MARK: - Presenter

/// Opens and closes focus reading over the whole window.
@MainActor @Observable
public final class FocusPresenter {
    public private(set) var session: FocusReaderModel?
    @ObservationIgnored public var services: any FocusStoring
    @ObservationIgnored public var player: any AmbientPlaying
    /// The shell's Knowledge coordinator: folders for saving highlights.
    @ObservationIgnored public weak var knowledge: KnowledgeCenter?

    public init(services: any FocusStoring = MemoryFocusServices(), player: (any AmbientPlaying)? = nil) {
        self.services = services
        self.player = player ?? AmbientPlayer()
    }

    public var isOpen: Bool { session != nil }

    /// Reads a message's blocks from its raw message (the runtime sets it; fixtures leave it nil).
    @ObservationIgnored public var documentLoader: (@MainActor (Int64) async -> ReaderDocument?)?
    /// Whether a mail's remote images load when it opens (Settings → Mail → Remote images); fixtures ask first.
    @ObservationIgnored public var loadsImages: @MainActor (MailItem) -> Bool = { _ in false }
    /// What an item is (its feed's name and kind, its link); the runtime reads the store. Nil: from the item alone.
    @ObservationIgnored public var describe: (@MainActor (MailItem, String) -> HighlightExport.Source?)?
    /// Highlights changed (the Highlights list reloads when it next shows).
    @ObservationIgnored public var highlightsChanged: (@MainActor () -> Void)?

    public func open(_ item: MailItem, html: String?, highlightKey: String? = nil) {
        let key = highlightKey ?? item.mid
        if session?.item.id == item.id, session?.highlightKey == key { session?.load(html: html); return }
        session?.leave()
        var source: (@MainActor () async -> ReaderDocument?)?
        if let loader = documentLoader {
            let id = item.id
            source = { await loader(id) }
        }
        // Non-email articles (RSS / Reading list, no sender address) always display their editorial images in Focus.
        let model = FocusReaderModel(item: item, html: html, services: services, player: player, source: source,
                                     imagesAllowed: loadsImages(item) || item.addr.isEmpty, highlightKey: key)
        model.folders = { [weak self] in self?.knowledge?.folders }
        if let described = describe?(item, key) { model.source = described }
        model.source.key = key
        model.changed = { [weak self] in self?.highlightsChanged?() }
        session = model
    }

    public func close() {
        session?.leave()
        session = nil
    }

    func handle(_ key: ShellKey) -> Bool {
        guard let session else { return false }
        if key == .escape {
            if session.lightbox != nil { session.lightbox = nil } else { close() }
            return true
        }
        return session.handle(key)
    }
}
