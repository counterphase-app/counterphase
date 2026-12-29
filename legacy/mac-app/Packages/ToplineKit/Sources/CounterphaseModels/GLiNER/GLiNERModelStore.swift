// Where the GLiNER weights live: downloaded at setup into Application Support (inside the sandbox container), pinned to
// one Hugging Face revision and checked file by file against SHA-256. Weights are never bundled or committed.

import CounterphaseCore
import CryptoKit
import Foundation

public struct GLiNERModelSpec: Sendable, Hashable {
    public struct File: Sendable, Hashable {
        public var name: String
        public var sha256: String
        public var size: Int
    }

    public var repository: String
    public var revision: String
    public var files: [File]

    /// souuzaa/GLiNER2.5-Decide-4bit, the conversion the prototype evaluated (tools/nc/eval/gliner_run.py), 350 MB.
    public static let decide4bit = GLiNERModelSpec(
        repository: "souuzaa/GLiNER2.5-Decide-4bit",
        revision: "6023a32c2e696529decacfcaeb683b62bc535bdf",
        files: [
            File(name: "config.json", sha256: "216030044bb8f5ae3ffeda85fc3dee54501322108ec2425ce00faf63d4c5d793", size: 1454),
            File(name: "tokenizer.json", sha256: "3ad87d9ffe669147063e70850927dd2da90249e2acc5c8527f1eb65df467bcc8", size: 8_333_952),
            File(name: "model.safetensors", sha256: "52fb2f493fbd584537a8247ab3184053ebab4129e3d322d4e85868bbe8f0f0a4", size: 350_433_655),
        ])

    /// Short form stored as `model_revision` on every classification row.
    public var revisionTag: String { "\(repository)@\(revision.prefix(8))" }

    public func url(for file: File) -> URL {
        URL(string: "https://huggingface.co/\(repository)/resolve/\(revision)/\(file.name)")!
    }

    public var totalBytes: Int { files.reduce(0) { $0 + $1.size } }
}

/// Fetches one file to a local path. The app uses `URLSessionModelDownloader`; tests pass a fake.
public protocol ModelFileDownloading: Sendable {
    func download(_ url: URL, to destination: URL) async throws
}

/// Downloads through an ephemeral session: no cookies, no cache, nothing stored about the request. Hugging Face
/// redirects `resolve/` to its storage host, so redirects are followed; the SHA-256 check is what makes a file trusted.
public struct URLSessionModelDownloader: ModelFileDownloading {
    let session: URLSession
    public init(session: URLSession = Self.ephemeral) { self.session = session }

    public static let ephemeral: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.httpCookieStorage = nil
        c.httpShouldSetCookies = false
        c.urlCache = nil
        c.urlCredentialStorage = nil
        return URLSession(configuration: c)
    }()

    public func download(_ url: URL, to destination: URL) async throws {
        let (temporary, response) = try await session.download(from: url)
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            throw GLiNERError.download("HTTP \((response as? HTTPURLResponse)?.statusCode ?? 0) for \(url.lastPathComponent)")
        }
        try? FileManager.default.removeItem(at: destination)
        try FileManager.default.moveItem(at: temporary, to: destination)
    }
}

public struct GLiNERModelStore: Sendable {
    public var root: URL
    public var spec: GLiNERModelSpec
    /// The app's version: the files are hashed again once per version, so a file changed on disk is caught.
    public var appVersion: String

    public init(root: URL, spec: GLiNERModelSpec = .decide4bit, appVersion: String = GLiNERModelStore.currentAppVersion) {
        self.root = root
        self.spec = spec
        self.appVersion = appVersion
    }

    public static var currentAppVersion: String {
        let info = Bundle.main.infoDictionary
        return "\(info?["CFBundleShortVersionString"] as? String ?? "0") (\(info?["CFBundleVersion"] as? String ?? "0"))"
    }

    /// `verified.json` beside the weights: the revision and each file's SHA-256 as checked, and the app version that
    /// checked them.
    public struct Marker: Codable, Sendable, Hashable {
        public var revision: String
        public var sha256: [String: String]
        public var appVersion: String
        public var verifiedAt: Date
    }

    public var markerURL: URL { directory.appending(path: "verified.json") }

    public func marker() -> Marker? {
        guard let data = try? Data(contentsOf: markerURL) else { return nil }
        let d = JSONDecoder()
        d.dateDecodingStrategy = .iso8601
        return try? d.decode(Marker.self, from: data)
    }

    func writeMarker(_ hashes: [String: String], now: Date = Date()) throws {
        let e = JSONEncoder()
        e.dateEncodingStrategy = .iso8601
        e.outputFormatting = [.sortedKeys, .prettyPrinted]
        let m = Marker(revision: spec.revision, sha256: hashes, appVersion: appVersion, verifiedAt: now)
        try e.encode(m).write(to: markerURL, options: .atomic)
    }

    /// The marker agrees with the spec: same revision, every file's hash as pinned.
    func markerMatchesSpec(_ m: Marker) -> Bool {
        m.revision == spec.revision && spec.files.allSatisfy { m.sha256[$0.name] == $0.sha256 }
    }

    /// `Application Support/Counterphase/Models`. In the sandboxed app this resolves inside the container.
    public static func applicationSupport(spec: GLiNERModelSpec = .decide4bit) throws -> GLiNERModelStore {
        let base = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        return GLiNERModelStore(root: Brand.supportFolder(in: base).appending(path: "Models", directoryHint: .isDirectory), spec: spec)
    }

    public var directory: URL {
        root.appending(path: spec.repository.replacingOccurrences(of: "/", with: "--"), directoryHint: .isDirectory)
            .appending(path: spec.revision, directoryHint: .isDirectory)
    }

    /// Every file present at its expected size, with a verified marker for this revision. Files are hashed when
    /// installed, and again once per app version (or once for an install made before the marker existed); a file
    /// that no longer matches is not loaded.
    public var isInstalled: Bool {
        guard sizesMatch else { return false }
        if let m = marker(), markerMatchesSpec(m), m.appVersion == appVersion { return true }
        // A failed check is remembered for this run, so a bad file is not hashed again on every classification.
        let key = directory.path + "|" + appVersion
        if FailedChecks.shared.contains(key) { return false }
        let ok = (try? verify()) == true
        if !ok { FailedChecks.shared.insert(key) }
        return ok
    }

    /// What is known without hashing: installed (this build's marker agrees), missing (a file is absent, the wrong
    /// size or failed its check this run), or a check is due (sizes match, the marker is absent or from another build).
    public enum Readiness: Sendable, Equatable { case installed, missing, needsCheck }

    public var readiness: Readiness {
        guard sizesMatch else { return .missing }
        if let m = marker(), markerMatchesSpec(m), m.appVersion == appVersion { return .installed }
        return FailedChecks.shared.contains(directory.path + "|" + appVersion) ? .missing : .needsCheck
    }

    /// `isInstalled` off the caller's thread (final review: a stale marker meant hashing about 359 MB on the main
    /// actor when Settings opened). Callers at the same time share one check; after it the marker answers at once.
    public func checkInstalled() async -> Bool {
        if readiness != .needsCheck { return readiness == .installed }
        return await InstallChecks.shared.run(directory.path + "|" + appVersion) { [self] in isInstalled }
    }

    var sizesMatch: Bool {
        spec.files.allSatisfy { file in
            let attributes = try? FileManager.default.attributesOfItem(atPath: directory.appending(path: file.name).path)
            return (attributes?[.size] as? NSNumber)?.intValue == file.size
        }
    }

    /// Hashes every file; writes the marker when all match and returns true. Nothing is deleted here.
    @discardableResult
    public func verify() throws -> Bool {
        var hashes: [String: String] = [:]
        for file in spec.files {
            let h = try Self.sha256(of: directory.appending(path: file.name))
            guard h == file.sha256 else { try? FileManager.default.removeItem(at: markerURL); return false }
            hashes[file.name] = h
        }
        try writeMarker(hashes)
        return true
    }

    /// Downloads what is missing, verifies each file's SHA-256, then moves it into place. A failed check deletes
    /// the download and throws; nothing half-written is ever loaded.
    public func install(using downloader: any ModelFileDownloading = URLSessionModelDownloader(),
                        progress: (@Sendable (Double) -> Void)? = nil) async throws {
        let fm = FileManager.default
        try fm.createDirectory(at: directory, withIntermediateDirectories: true)
        try? fm.removeItem(at: markerURL)
        FailedChecks.shared.remove(directory.path + "|" + appVersion)
        var done = 0
        var hashes: [String: String] = [:]
        for file in spec.files {
            let target = directory.appending(path: file.name)
            if let size = (try? fm.attributesOfItem(atPath: target.path))?[.size] as? NSNumber, size.intValue == file.size,
               (try? Self.sha256(of: target)) == file.sha256 {
                hashes[file.name] = file.sha256
                done += file.size
                progress?(Double(done) / Double(spec.totalBytes))
                continue
            }
            let partial = directory.appending(path: file.name + ".partial")
            try? fm.removeItem(at: partial)
            try await downloader.download(spec.url(for: file), to: partial)
            guard try Self.sha256(of: partial) == file.sha256 else {
                try? fm.removeItem(at: partial)
                throw GLiNERError.checksumMismatch(file: file.name)
            }
            try? fm.removeItem(at: target)
            try fm.moveItem(at: partial, to: target)
            hashes[file.name] = file.sha256
            done += file.size
            progress?(Double(done) / Double(spec.totalBytes))
        }
        try writeMarker(hashes)
    }

    public func remove() throws {
        if FileManager.default.fileExists(atPath: directory.path) { try FileManager.default.removeItem(at: directory) }
    }

    static func sha256(of url: URL) throws -> String {
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        var hasher = SHA256()
        while let chunk = try handle.read(upToCount: 4 << 20), !chunk.isEmpty { hasher.update(data: chunk) }
        return hasher.finalize().map { String(format: "%02x", $0) }.joined()
    }
}

/// Directories whose files failed their hash check in this run (cleared by a new install).
/// One hash at a time per folder and build, whoever asks.
actor InstallChecks {
    static let shared = InstallChecks()
    private var running: [String: Task<Bool, Never>] = [:]

    func run(_ key: String, _ check: @escaping @Sendable () -> Bool) async -> Bool {
        if let task = running[key] { return await task.value }
        let task = Task.detached(priority: .utility) { check() }
        running[key] = task
        let ok = await task.value
        running[key] = nil
        return ok
    }
}

final class FailedChecks: @unchecked Sendable {
    static let shared = FailedChecks()
    private let lock = NSLock()
    private var keys: Set<String> = []
    func contains(_ k: String) -> Bool { lock.withLock { keys.contains(k) } }
    func insert(_ k: String) { lock.withLock { _ = keys.insert(k) } }
    func remove(_ k: String) { lock.withLock { _ = keys.remove(k) } }
}
