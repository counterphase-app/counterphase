// The folders, as everything that saves uses them: hand-overs, the Summary panel, focus highlights, Settings →
// Knowledge and the onboarding step. Resolution is `DefaultFolders.state`; this adds the side effects: making the
// Counterphase folder and its subfolders, the setup sheet on the first save, reconnecting a stale folder, writing.
// Nothing here replaces a missing folder with another place on its own.

import Foundation

@MainActor
public final class KnowledgeFolders {
    let load: () -> KnowledgeSettings
    let save: (KnowledgeSettings) -> Void
    let platform: KnowledgePlatform
    let writer: any KnowledgeFileWriting
    let home: URL
    let resolve: DefaultFolders.Resolver

    public init(load: @escaping () -> KnowledgeSettings, save: @escaping (KnowledgeSettings) -> Void, platform: KnowledgePlatform,
                writer: any KnowledgeFileWriting = DiskFileWriter(), home: URL = DefaultFolders.realHome(),
                resolve: @escaping DefaultFolders.Resolver = ExportFolder.resolve) {
        self.load = load; self.save = save; self.platform = platform; self.writer = writer; self.home = home; self.resolve = resolve
    }

    public var settings: KnowledgeSettings { load() }
    public var defaultRoot: URL { DefaultFolders.defaultRoot(home: home) }

    // MARK: Resolving

    /// Where a role's files go now. A bookmark that resolved stale-but-movable is refreshed and saved.
    public func state(_ role: FileRole) -> FolderState {
        let (state, refreshed) = DefaultFolders.state(role, in: load(), resolve: resolve)
        if let refreshed { save(refreshed) }
        return state
    }

    /// "Documents/Counterphase/Highlights", or nil when not set up.
    public func display(_ role: FileRole) -> String? {
        switch state(role) {
        case .ready(let a): DefaultFolders.display(a.url, home: home)
        case .stale(let last): last.isEmpty ? nil : DefaultFolders.display(path: last, home: home)
        case .unset: nil
        }
    }

    public func display(_ url: URL) -> String { DefaultFolders.display(url, home: home) }

    /// A folder ready to write in, never asking (`write(…ask:…)` asks). Inside the Counterphase folder the subfolder is
    /// made when missing. A stale folder is reported, never swapped.
    public func access(_ role: FileRole) -> Result<FolderAccess, FolderProblem> {
        switch state(role) {
        case .unset: return .failure(.noFolder)
        case .stale(let last): return .failure(.folderMissing(lastPath: last))
        case .ready(let a):
            guard a.inRoot, !writer.exists(a.url) else { return .success(a) }
            do {
                try ExportFolder.withAccess(a.scope) { _ in try writer.makeDirectory(a.url) }
                return .success(a)
            } catch {
                return .failure(writer.exists(a.scope) ? .cannotWrite(folder: display(a.scope)) : .folderMissing(lastPath: a.url.path))
            }
        }
    }

    /// Writes a new Markdown file in a role's folder, never over another ("… 2.md"). With `ask`, the setup sheet first
    /// when the folder is unset.
    public func write(_ text: String, named name: String, role: FileRole, ask: Bool, reason: String) async -> Result<URL, FolderProblem> {
        if ask, case .unset = state(role) { await setUp(reason: reason) }
        return write(text, named: name, role: role)
    }

    /// Writes a new Markdown file in a role's folder, never asking.
    public func write(_ text: String, named name: String, role: FileRole) -> Result<URL, FolderProblem> {
        switch access(role) {
        case .failure(let p): return .failure(p)
        case .success(let a):
            do {
                return .success(try ExportFolder.withAccess(a.scope) { _ in try KnowledgeFolder.write(text, named: name, in: a.url, writer: writer) })
            } catch {
                return .failure(.cannotWrite(folder: display(a.url)))
            }
        }
    }

    /// Writes over `existing` in a role's folder when it is still there (a file Counterphase wrote), else a new file.
    public func update(_ text: String, existing: String?, named name: String, role: FileRole) -> Result<URL, FolderProblem> {
        put(text, existing: existing, named: name, role: role).map(\.url)
    }

    /// A note written by `save`: where it went, and whether it replaced the item's earlier note.
    public struct Saved: Sendable, Hashable {
        public var url: URL
        /// True when the item's own earlier note was brought up to date; false for a new file (first save, or the
        /// earlier note was deleted or moved).
        public var replaced: Bool
    }

    /// Saves an item's note: over its earlier note (`existing`, the file name recorded for the item) when that is still
    /// in the folder, else as a new file. With `ask`, the setup sheet first when the folder is unset.
    public func save(_ text: String, existing: String?, named name: String, role: FileRole, ask: Bool, reason: String) async -> Result<Saved, FolderProblem> {
        if ask, case .unset = state(role) { await setUp(reason: reason) }
        return put(text, existing: existing, named: name, role: role)
    }

    /// Saves without asking (automatic saves).
    public func save(_ text: String, existing: String?, named name: String, role: FileRole) -> Result<Saved, FolderProblem> {
        put(text, existing: existing, named: name, role: role)
    }

    private func put(_ text: String, existing: String?, named name: String, role: FileRole) -> Result<Saved, FolderProblem> {
        switch access(role) {
        case .failure(let p): return .failure(p)
        case .success(let a):
            do {
                return .success(try ExportFolder.withAccess(a.scope) { _ in
                    if let existing, !existing.isEmpty, !existing.contains("/"), existing != ".", existing != "..",
                       writer.exists(a.url.appendingPathComponent(existing)) {
                        let url = a.url.appendingPathComponent(existing)
                        try writer.replace(Data(text.utf8), at: url)
                        return Saved(url: url, replaced: true)
                    }
                    return Saved(url: try KnowledgeFolder.write(text, named: name, in: a.url, writer: writer), replaced: false)
                })
            } catch {
                return .failure(.cannotWrite(folder: display(a.url)))
            }
        }
    }

    /// An item's automatic highlights note, saved without asking (organised highlights, 3 December 2026):
    /// - over the note recorded for the item (`existing`: "Source/Title 2026-12-01.md", or a bare name from before
    ///   organised folders, which stays where it is) while it is still there;
    /// - else at `relative` ("Source/Title 2026-12-01.md"), over a note already there only when it is this item's own
    ///   (its `counterphase_id` is `itemID`), so saving again never makes "… 2.md";
    /// - else a new name beside it. Nothing is ever moved or deleted.
    /// Returns where it went and its path relative to the Highlights folder, for the record.
    public func saveHighlights(_ text: String, existing: String?, relative: String, itemID: String) -> Result<(url: URL, relative: String), FolderProblem> {
        switch access(.highlights) {
        case .failure(let p): return .failure(p)
        case .success(let a):
            do {
                return .success(try ExportFolder.withAccess(a.scope) { _ in
                    let data = Data(text.utf8)
                    if let existing, let url = Self.contained(existing, in: a.url), writer.exists(url) {
                        try writer.replace(data, at: url)
                        return (url, existing)
                    }
                    let parts = relative.split(separator: "/").map(String.init)
                    let folder = parts.count == 2 ? parts[0] : ""
                    let dir = folder.isEmpty ? a.url : a.url.appendingPathComponent(folder, isDirectory: true)
                    guard let name = parts.last, Self.contained(relative, in: a.url) != nil else { throw CocoaError(.fileWriteInvalidFileName) }
                    if !folder.isEmpty { try writer.makeDirectory(dir) }
                    let target = dir.appendingPathComponent(name)
                    if writer.exists(target), let old = writer.read(target),
                       HighlightExport.itemID(in: String(decoding: old, as: UTF8.self)) == itemID {
                        try writer.replace(data, at: target)
                        return (target, relative)
                    }
                    let url = try KnowledgeFolder.write(text, named: name, in: dir, writer: writer)
                    return (url, folder.isEmpty ? url.lastPathComponent : folder + "/" + url.lastPathComponent)
                })
            } catch {
                return .failure(.cannotWrite(folder: display(a.url)))
            }
        }
    }

    /// A recorded relative path inside `folder`: one name, or one folder and a name; never absolute, empty, "." or "..".
    static func contained(_ relative: String, in folder: URL) -> URL? {
        guard !relative.hasPrefix("/") else { return nil }
        let parts = relative.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
        guard (1...2).contains(parts.count), parts.allSatisfy({ !$0.isEmpty && $0 != "." && $0 != ".." }) else { return nil }
        return parts.reduce(folder) { $0.appendingPathComponent($1) }
    }

    /// An item's highlights note by its recorded path ("Source/Title 2026-12-01.md" or a bare name), when it is still
    /// in the Highlights folder. Never asks.
    public func highlightsNote(_ relative: String?) -> URL? {
        guard let relative, case .ready(let a) = state(.highlights), let url = Self.contained(relative, in: a.url) else { return nil }
        return ExportFolder.withAccess(a.scope) { _ in writer.exists(url) } ? url : nil
    }

    /// The file `name` in a role's ready folder when it is there; nil otherwise. Never asks.
    public func existing(_ name: String?, role: FileRole) -> URL? {
        guard let name, !name.isEmpty, !name.contains("/"), name != ".", name != "..", case .ready(let a) = state(role) else { return nil }
        let url = a.url.appendingPathComponent(name)
        return ExportFolder.withAccess(a.scope) { _ in writer.exists(url) } ? url : nil
    }

    /// Where a saved note sits, as the panel says it: "Obsidian › notes" inside a vault (with its `obsidian://` link),
    /// else "Documents › Counterphase › Knowledge".
    public func place(of file: URL, role: FileRole = .knowledge) -> KnowledgeFolder.Place {
        let folder = file.deletingLastPathComponent()
        let s = load()
        let chosen = role == .knowledge && s.knowledgeInObsidian && !s.folderPath.isEmpty
            && URL(fileURLWithPath: s.folderPath).standardizedFileURL.path == folder.standardizedFileURL.path
        return KnowledgeFolder.place(of: file, display: display(folder), chosenAsObsidian: chosen, writer: writer)
    }

    // MARK: Setting up

    /// The sheet: "Where Counterphase keeps files". False when cancelled or nothing could be made.
    @discardableResult
    public func setUp(reason: String) async -> Bool {
        guard let choice = await platform.setUpFolders(reason) else { return false }
        return apply(choice).ok
    }

    public struct Outcome: Sendable, Hashable {
        public var ok: Bool
        public var message: String
    }

    /// Carries out a choice from the sheet or the onboarding step.
    @discardableResult
    public func apply(_ choice: FolderSetupChoice) -> Outcome {
        switch choice {
        case .useDefault:
            return useDefaultFolder()
        case .chooseAnother:
            guard let url = platform.chooseFolder("Choose a folder for Counterphase's files. Knowledge, Hand-overs and Highlights are made inside it.",
                                                  DefaultFolders.documents(home: home)) else {
                return Outcome(ok: false, message: "No folder chosen.")
            }
            guard makeTree(in: url) else { return Outcome(ok: false, message: "Could not make folders in \(display(url)).") }
            setRoot(url, created: false)
            return Outcome(ok: true, message: "Files go to \(display(url)).")
        case .obsidian:
            guard let url = platform.chooseFolder("Choose the folder in your Obsidian vault where notes should go, for example its Inbox. Counterphase only adds new notes there.",
                                                  DefaultFolders.documents(home: home)) else {
                return Outcome(ok: false, message: "No folder chosen.")
            }
            var s = load()
            s.setExplicit(.knowledge, bookmark: platform.bookmark(url), path: url.path)
            s.knowledgeInObsidian = true
            save(s)
            // Hand-overs and highlights still need a home: the default folder, made without a panel when macOS allows.
            let rest = load().root == nil && load().rootPath.isEmpty ? useDefaultFolder(panel: false) : Outcome(ok: true, message: "")
            let tail = rest.ok ? " Hand-overs and highlights go to \(display(load().rootPath.isEmpty ? defaultRoot : URL(fileURLWithPath: load().rootPath)))." : ""
            return Outcome(ok: true, message: "Notes go to \(display(url)).\(tail)")
        }
    }

    /// ~/Documents/Counterphase with its three subfolders. Made directly (the app's entitlement covers exactly this
    /// path); if macOS refuses, a save panel at the real Documents folder makes it. The app icon goes only on a folder
    /// Counterphase made.
    @discardableResult
    public func useDefaultFolder(panel: Bool = true) -> Outcome {
        let root = defaultRoot
        let existed = writer.exists(root)
        if makeTree(in: root, create: true) {
            setRoot(root, created: !existed || load().rootCreated)
            if !existed { platform.setIcon(root) }
            return Outcome(ok: true, message: "Files go to \(display(root)).")
        }
        guard panel, let url = platform.createFolder(DefaultFolders.documents(home: home), DefaultFolders.rootName) else {
            return Outcome(ok: false, message: "Could not make \(display(root)).")
        }
        let had = writer.exists(url)
        guard makeTree(in: url, create: true) else { return Outcome(ok: false, message: "Could not make folders in \(display(url)).") }
        setRoot(url, created: !had)
        if !had { platform.setIcon(url) }
        return Outcome(ok: true, message: "Files go to \(display(url)).")
    }

    /// Makes the folder (when `create`) and Knowledge/, Hand-overs/, Highlights/ inside it.
    func makeTree(in root: URL, create: Bool = false) -> Bool {
        do {
            try ExportFolder.withAccess(root) { _ in
                if create { try writer.makeDirectory(root) }
                for role in FileRole.allCases { try writer.makeDirectory(root.appendingPathComponent(role.subfolder, isDirectory: true)) }
            }
            return true
        } catch {
            return false
        }
    }

    func setRoot(_ url: URL, created: Bool) {
        var s = load()
        s.root = platform.bookmark(url)
        s.rootPath = url.path
        s.rootCreated = created
        save(s)
    }

    // MARK: Settings → Knowledge

    /// A folder of the reader's own for one role.
    @discardableResult
    public func change(_ role: FileRole) -> Bool {
        let message = role == .knowledge
            ? "Choose where notes and summaries go, for example your Obsidian vault's Inbox. Counterphase only adds new files there."
            : "Choose where \(role.title.lowercased()) go. Counterphase only adds files there."
        guard let url = platform.chooseFolder(message, DefaultFolders.documents(home: home)) else { return false }
        var s = load()
        s.setExplicit(role, bookmark: platform.bookmark(url), path: url.path)
        save(s)
        return true
    }

    /// Back to the role's subfolder in the Counterphase folder (made when there is none yet).
    @discardableResult
    public func useDefault(_ role: FileRole) -> Bool {
        var s = load()
        s.setExplicit(role, bookmark: nil, path: "")
        save(s)
        if s.root == nil && s.rootPath.isEmpty { return useDefaultFolder().ok }
        return true
    }

    /// A stale folder chosen again, inline: the role's own folder, or the Counterphase folder when that went missing.
    @discardableResult
    public func reconnect(_ role: FileRole) async -> Bool {
        let s = load()
        if s.explicit(role).bookmark != nil || !s.explicit(role).path.isEmpty {
            return change(role)
        }
        if s.root == nil && s.rootPath.isEmpty { return await setUp(reason: "Choose where Counterphase keeps files.") }
        let last = s.rootPath.isEmpty ? defaultRoot : URL(fileURLWithPath: s.rootPath, isDirectory: true)
        guard let url = platform.chooseFolder("Find the Counterphase folder again (it was at \(display(last))), or choose another.",
                                              last.deletingLastPathComponent()) else { return false }
        guard makeTree(in: url) else { return false }
        setRoot(url, created: s.rootCreated && url.standardizedFileURL == last.standardizedFileURL)
        return true
    }

    public func reveal(_ role: FileRole) {
        guard case .ready(let a) = state(role) else { return }
        platform.reveal(writer.exists(a.url) ? a.url : a.scope)
    }

    public func setAutoSaveHighlights(_ on: Bool) {
        var s = load()
        s.autoSaveHighlights = on
        save(s)
    }
}
