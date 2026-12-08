// Where Counterphase keeps files (docs/briefs/counterphase-triage-actions-live-handoff.md §5). One folder, by default
// ~/Documents/Counterphase, holds Knowledge/, Hand-overs/ and Highlights/. Each role may instead point at a folder the
// reader chose (an Obsidian vault for Knowledge, say); that choice wins. Folders are security-scoped bookmarks, never
// paths from a file.
//
// Creation (spike, 2 December 2026, macOS 27.2.1, a throwaway ad-hoc-signed sandboxed app): with the entitlement
// `com.apple.security.temporary-exception.files.home-relative-path.read-write` = ["/Documents/Counterphase/"], the app
// created ~/Documents/<folder>/Knowledge, wrote a file, made a security-scoped bookmark and set the folder icon in
// 0.01 s, with no privacy prompt; a write beside it in ~/Documents was refused. An unsandboxed control that listed
// ~/Documents was not asked either, so this Mac shows no Documents prompt for new apps. The entitlement route needs no
// panel and no prompt here, so it is first; if macOS refuses it (a Mac that does ask, and the reader said no), a save
// panel opened at the real ~/Documents creates the folder instead (a panel choice is consent, so no prompt).
// `NSHomeDirectory()` is the container; the real home comes from `getpwuid`.

import Foundation
import CounterphaseAgentKit

/// What a folder is for.
public enum FileRole: String, Sendable, Hashable, CaseIterable, Identifiable {
    case knowledge, handovers, highlights

    public var id: String { rawValue }

    /// The subfolder in the Counterphase folder.
    public var subfolder: String {
        switch self {
        case .knowledge: "Knowledge"
        case .handovers: "Hand-overs"
        case .highlights: "Highlights"
        }
    }

    public var title: String {
        switch self {
        case .knowledge: "Knowledge"
        case .handovers: "Hand-overs"
        case .highlights: "Highlights"
        }
    }

    /// The hover text in Settings → Knowledge.
    public var help: String {
        switch self {
        case .knowledge: "Summaries and notes saved as Markdown. An Obsidian vault works well."
        case .handovers: "One Markdown file per hand-over; the agent reads it from here."
        case .highlights: "Highlights from focus reading, one note per item."
        }
    }
}

/// A folder ready to write in: `url` is where files go, `scope` the security-scoped folder to open first.
public struct FolderAccess: Sendable, Hashable {
    public var url: URL
    public var scope: URL
    /// Inside the Counterphase folder (created on demand), rather than a folder the reader chose for this role.
    public var inRoot: Bool

    public init(url: URL, scope: URL, inRoot: Bool) { self.url = url; self.scope = scope; self.inRoot = inRoot }
}

public enum FolderState: Sendable, Hashable {
    case ready(FolderAccess)
    /// Chosen once, but its bookmark no longer resolves: reconnect it. The last known path is shown.
    case stale(lastPath: String)
    case unset
}

/// Why a file could not be written.
public enum FolderProblem: Error, Sendable, Hashable {
    /// No folder chosen (the setup sheet was cancelled).
    case noFolder
    /// The folder's bookmark no longer resolves (moved, deleted, renamed): reconnect it. Never replaced silently.
    case folderMissing(lastPath: String)
    /// The folder is there but the file could not be written.
    case cannotWrite(folder: String)

    /// "the hand-over folder is missing (last at Documents/Counterphase/Hand-overs)"
    public func phrase(_ role: FileRole, home: URL = DefaultFolders.realHome()) -> String {
        let name = role == .handovers ? "hand-over folder" : role == .highlights ? "highlights folder" : "knowledge folder"
        switch self {
        case .noFolder: return "no \(name) is set up yet"
        case .folderMissing(let last):
            return last.isEmpty ? "the \(name) is missing" : "the \(name) is missing (last at \(DefaultFolders.display(path: last, home: home)))"
        case .cannotWrite(let folder): return "could not write to \(folder)"
        }
    }

    /// The button that fixes it.
    public var action: String { self == .noFolder ? "Choose folder…" : "Reconnect folder…" }
}

/// The first-save sheet and the onboarding step.
public enum FolderSetupChoice: String, Sendable, Hashable, CaseIterable {
    /// ~/Documents/Counterphase with Knowledge/, Hand-overs/, Highlights/.
    case useDefault
    /// Another folder; the three subfolders go inside it.
    case chooseAnother
    /// A folder in an Obsidian vault, for Knowledge only; the rest uses the default folder.
    case obsidian
}

public enum DefaultFolders {
    public static let rootName = "Counterphase"

    /// The reader's real home. Inside the sandbox `NSHomeDirectory()` is the app's container.
    public static func realHome() -> URL {
        if let pw = getpwuid(getuid()), let dir = pw.pointee.pw_dir {
            return URL(fileURLWithPath: String(cString: dir), isDirectory: true)
        }
        return URL(fileURLWithPath: AgentHome.outsideContainer(NSHomeDirectory()), isDirectory: true)
    }

    public static func documents(home: URL = realHome()) -> URL { home.appendingPathComponent("Documents", isDirectory: true) }

    /// ~/Documents/Counterphase.
    public static func defaultRoot(home: URL = realHome()) -> URL { documents(home: home).appendingPathComponent(rootName, isDirectory: true) }

    /// "Documents/Counterphase/Highlights": the path from the home folder, or the full path outside it.
    public static func display(_ url: URL, home: URL = realHome()) -> String {
        let path = url.standardizedFileURL.path, h = home.standardizedFileURL.path
        if path == h { return "Home" }
        if path.hasPrefix(h + "/") { return String(path.dropFirst(h.count + 1)) }
        return path
    }

    public static func display(path: String, home: URL = realHome()) -> String {
        path.isEmpty ? "" : display(URL(fileURLWithPath: path, isDirectory: true), home: home)
    }

    public typealias Resolver = (Data) -> (url: URL, refreshed: Data?)?

    /// Where a role's files go. A folder chosen for the role wins over the Counterphase folder. A bookmark that no
    /// longer resolves is stale, never silently replaced. A path without a bookmark (tests, unsandboxed runs) is used
    /// as it is. The second value is the settings with refreshed bookmark data, when a bookmark was stale but resolved.
    public static func state(_ role: FileRole, in settings: KnowledgeSettings,
                             resolve: Resolver = ExportFolder.resolve) -> (FolderState, KnowledgeSettings?) {
        var s = settings
        var changed = false
        let explicit = settings.explicit(role)
        if let data = explicit.bookmark {
            guard let r = resolve(data) else { return (.stale(lastPath: explicit.path), nil) }
            if let fresh = r.refreshed { s.setExplicit(role, bookmark: fresh, path: r.url.path); changed = true }
            return (.ready(FolderAccess(url: r.url, scope: r.url, inRoot: false)), changed ? s : nil)
        }
        if !explicit.path.isEmpty {
            let u = URL(fileURLWithPath: explicit.path, isDirectory: true)
            return (.ready(FolderAccess(url: u, scope: u, inRoot: false)), nil)
        }
        if let data = settings.root {
            guard let r = resolve(data) else {
                let last = settings.rootPath.isEmpty ? "" : settings.rootPath + "/" + role.subfolder
                return (.stale(lastPath: last), nil)
            }
            if let fresh = r.refreshed { s.root = fresh; s.rootPath = r.url.path; changed = true }
            return (.ready(FolderAccess(url: r.url.appendingPathComponent(role.subfolder, isDirectory: true), scope: r.url, inRoot: true)),
                    changed ? s : nil)
        }
        if !settings.rootPath.isEmpty {
            let root = URL(fileURLWithPath: settings.rootPath, isDirectory: true)
            return (.ready(FolderAccess(url: root.appendingPathComponent(role.subfolder, isDirectory: true), scope: root, inRoot: true)), nil)
        }
        return (.unset, nil)
    }

    /// Highlights save themselves while the switch is on (the default) and their folder is ready; never by asking.
    public static func autoSavesHighlights(_ settings: KnowledgeSettings, state: FolderState) -> Bool {
        guard settings.autoSaveHighlights, case .ready = state else { return false }
        return true
    }
}

extension KnowledgeSettings {
    /// The folder chosen for one role (bookmark and path), if any.
    public func explicit(_ role: FileRole) -> (bookmark: Data?, path: String) {
        switch role {
        case .knowledge: (folder, folderPath)
        case .handovers: (handoverFolder, handoverFolderPath)
        case .highlights: (highlightsFolder, highlightsFolderPath)
        }
    }

    public mutating func setExplicit(_ role: FileRole, bookmark: Data?, path: String) {
        switch role {
        case .knowledge: folder = bookmark; folderPath = path; knowledgeInObsidian = false
        case .handovers: handoverFolder = bookmark; handoverFolderPath = path
        case .highlights: highlightsFolder = bookmark; highlightsFolderPath = path
        }
    }

    /// Nothing chosen yet: the first save or hand-over shows the setup sheet.
    public var needsSetup: Bool {
        root == nil && rootPath.isEmpty && FileRole.allCases.allSatisfy { explicit($0).bookmark == nil && explicit($0).path.isEmpty }
    }
}
