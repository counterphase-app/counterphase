// Finds a Parakeet TDT 0.6B v3 copy already on this Mac (8 December 2026), so an owner who has it from another app
// does not download it again. Looked for, in order:
// 1. Counterphase's own download (`Application Support/Counterphase/Models/…`, inside the container).
// 2. A folder the owner chose with "Use existing folder…" (a security-scoped bookmark).
// 3. FluidAudio's cache, both the one inside Counterphase's container and the owner's own
//    (`~/Library/Application Support/FluidAudio/Models/parakeet-tdt-0.6b-v3-coreml`), which apps built on FluidAudio
//    share when they are not sandboxed.
// 4. TypeWhisper's own models folder (`~/Library/Application Support/TypeWhisper`), searched a few levels deep.
// 5. The Hugging Face cache (`~/.cache/huggingface/hub/models--FluidInference--parakeet-tdt-0.6b-v3-coreml/snapshots/*`).
// The sandboxed app may read 3–5 through read-only entitlement exceptions for exactly those folders; when a folder
// cannot be read it is skipped quietly and "Use existing folder…" remains. A copy counts only when every compiled
// model and the vocabulary are there and no download is half done. Nothing is ever written outside Counterphase's own
// folder.

import Foundation

/// Where a usable copy was found.
public struct SpeechModelLocation: Sendable, Hashable, Identifiable {
    public enum Source: String, Sendable, Hashable, CaseIterable {
        case counterphase, chosenFolder, fluidAudio, typeWhisper, huggingFace

        public var title: String {
            switch self {
            case .counterphase: "Downloaded by Counterphase"
            case .chosenFolder: "Folder you chose"
            case .fluidAudio: "Found in FluidAudio's models"
            case .typeWhisper: "Found in TypeWhisper's models"
            case .huggingFace: "Found in the Hugging Face cache"
            }
        }
    }

    public var source: Source
    public var directory: URL
    /// Bytes on disk (symbolic links followed, as the Hugging Face cache uses them).
    public var bytes: Int64

    public var id: String { source.rawValue + ":" + directory.path }

    /// Whether removing it is Counterphase's to do. Other apps' copies are only ever forgotten, never deleted.
    public var isOwn: Bool { source == .counterphase }

    public init(source: Source, directory: URL, bytes: Int64) {
        self.source = source
        self.directory = directory
        self.bytes = bytes
    }
}

public struct SpeechModelDiscovery: Sendable {
    /// The owner's real home folder (not the container's), where other apps keep their models.
    public var home: URL
    /// Application Support as this process sees it: inside the container when sandboxed.
    public var appSupport: URL
    /// Counterphase's own download folder.
    public var ownDirectory: URL
    /// The folder the owner chose, if any (already resolved from its bookmark).
    public var chosenFolder: URL?

    public init(home: URL, appSupport: URL, ownDirectory: URL, chosenFolder: URL? = nil) {
        self.home = home
        self.appSupport = appSupport
        self.ownDirectory = ownDirectory
        self.chosenFolder = chosenFolder
    }

    /// The real places on this Mac.
    public static func system(chosenFolder: URL? = nil) -> SpeechModelDiscovery? {
        guard let appSupport = try? FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: false),
              let root = try? ParakeetModel.modelsRoot() else { return nil }
        return SpeechModelDiscovery(home: realHome(), appSupport: appSupport, ownDirectory: ParakeetModel.ownDirectory(in: root),
                                    chosenFolder: chosenFolder)
    }

    /// `NSHomeDirectory()` is the container's folder in a sandboxed app; the account's record has the real one.
    public static func realHome() -> URL {
        if let pw = getpwuid(getuid()), let dir = pw.pointee.pw_dir {
            return URL(fileURLWithPath: String(cString: dir), isDirectory: true)
        }
        return FileManager.default.homeDirectoryForCurrentUser
    }

    /// Every complete copy, best first, each folder once.
    public func find() -> [SpeechModelLocation] {
        var seen = Set<String>()
        var found: [SpeechModelLocation] = []
        for (source, dir) in candidates() {
            let key = dir.resolvingSymlinksInPath().standardizedFileURL.path
            guard !seen.contains(key), Self.isComplete(dir) else { continue }
            seen.insert(key)
            found.append(SpeechModelLocation(source: source, directory: dir, bytes: Self.size(of: dir)))
        }
        return found
    }

    /// The folders that might hold a copy, in order. Folders that are not there are left out.
    public func candidates() -> [(SpeechModelLocation.Source, URL)] {
        var list: [(SpeechModelLocation.Source, URL)] = [(.counterphase, ownDirectory)]
        if let chosenFolder {
            list.append((.chosenFolder, chosenFolder))
            // A parent folder chosen by mistake ("Models" rather than the model itself) still works.
            for child in Self.children(of: chosenFolder) where child.lastPathComponent == ParakeetModel.folderName {
                list.append((.chosenFolder, child))
            }
        }
        let fluid = "Library/Application Support/FluidAudio/Models/" + ParakeetModel.folderName
        list.append((.fluidAudio, appSupport.appending(path: "FluidAudio/Models/" + ParakeetModel.folderName, directoryHint: .isDirectory)))
        list.append((.fluidAudio, home.appending(path: fluid, directoryHint: .isDirectory)))
        let typeWhisper = home.appending(path: "Library/Application Support/TypeWhisper", directoryHint: .isDirectory)
        for dir in Self.search(typeWhisper, depth: 4) { list.append((.typeWhisper, dir)) }
        let hub = home.appending(path: ".cache/huggingface/hub/models--" + ParakeetModel.repository.replacingOccurrences(of: "/", with: "--"),
                                 directoryHint: .isDirectory)
        // The snapshot `refs/main` points at first, then any other.
        let snapshots = hub.appending(path: "snapshots", directoryHint: .isDirectory)
        let main = (try? String(contentsOf: hub.appending(path: "refs/main"), encoding: .utf8))?.trimmingCharacters(in: .whitespacesAndNewlines)
        let snaps = Self.children(of: snapshots).sorted { a, b in
            (a.lastPathComponent == main ? 0 : 1, a.lastPathComponent) < (b.lastPathComponent == main ? 0 : 1, b.lastPathComponent)
        }
        for snap in snaps { list.append((.huggingFace, snap)) }
        return list
    }

    // MARK: Checks

    /// Every compiled model (with its weights), a joint (either layout) and the vocabulary present, and nothing half
    /// downloaded.
    public static func isComplete(_ dir: URL) -> Bool {
        let fm = FileManager.default
        for entry in ParakeetModel.requiredEntries {
            let url = dir.appending(path: entry)
            var isDir: ObjCBool = false
            guard fm.fileExists(atPath: url.path, isDirectory: &isDir) else { return false }
            if entry.hasSuffix(".mlmodelc") {
                guard isDir.boolValue, isCompiledModel(url) else { return false }
            } else if isDir.boolValue || size(ofFile: url) == 0 {
                return false
            }
        }
        guard joint(in: dir) != nil else { return false }
        // FluidAudio and Counterphase both leave `.partial` files while a download is under way.
        if let walker = fm.enumerator(at: dir, includingPropertiesForKeys: nil) {
            for case let url as URL in walker where url.pathExtension == "partial" { return false }
        }
        return true
    }

    /// The joint to load: the v3 layout when there, else the earlier one.
    public static func joint(in dir: URL) -> String? {
        [ParakeetModel.jointV3, ParakeetModel.jointLegacy].first { isCompiledModel(dir.appending(path: $0)) }
    }

    static func isCompiledModel(_ url: URL) -> Bool {
        let fm = FileManager.default
        var isDir: ObjCBool = false
        return fm.fileExists(atPath: url.path, isDirectory: &isDir) && isDir.boolValue
            && fm.fileExists(atPath: url.appending(path: "coremldata.bin").path)
            && fm.fileExists(atPath: url.appending(path: "weights/weight.bin").path)
    }

    /// Bytes on disk, following the Hugging Face cache's links to its blobs.
    public static func size(of dir: URL) -> Int64 {
        guard let walker = FileManager.default.enumerator(at: dir, includingPropertiesForKeys: [.isRegularFileKey, .isSymbolicLinkKey]) else { return 0 }
        var total: Int64 = 0
        for case let url as URL in walker {
            let values = try? url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey])
            if values?.isSymbolicLink == true {
                let target = url.resolvingSymlinksInPath()
                var isDir: ObjCBool = false
                if FileManager.default.fileExists(atPath: target.path, isDirectory: &isDir), !isDir.boolValue { total += size(ofFile: target) }
            } else if values?.isRegularFile == true {
                total += size(ofFile: url)
            }
        }
        return total
    }

    static func size(ofFile url: URL) -> Int64 {
        ((try? FileManager.default.attributesOfItem(atPath: url.path))?[.size] as? NSNumber)?.int64Value ?? 0
    }

    static func children(of dir: URL) -> [URL] {
        ((try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.isDirectoryKey])) ?? [])
            .filter { (try? $0.resourceValues(forKeys: [.isDirectoryKey]))?.isDirectory == true }
            .sorted { $0.path < $1.path }
    }

    /// Folders under `root` (to `depth` levels) that hold a complete copy. Model folders themselves are not entered.
    static func search(_ root: URL, depth: Int) -> [URL] {
        guard depth > 0 else { return [] }
        var found: [URL] = []
        for child in children(of: root) where !child.lastPathComponent.hasSuffix(".mlmodelc") {
            if isComplete(child) { found.append(child) } else { found += search(child, depth: depth - 1) }
        }
        return found
    }
}
