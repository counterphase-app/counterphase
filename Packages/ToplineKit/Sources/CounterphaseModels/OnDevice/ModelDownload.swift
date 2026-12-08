// Downloads a pinned set of model files into Application Support (inside the sandbox container), resumably. Each file
// lands as `<name>.partial` first: a pause or a dropped connection keeps what arrived, and the next start asks the
// server for the rest with an HTTP Range request. A file is moved into place only when its size and SHA-256 match the
// pin. Before anything is fetched, the free space on the volume is checked against what is still to come.
//
// The transport is a protocol so the tests run the whole manager on a fake: no model is ever downloaded in a test.

import CryptoKit
import Foundation

/// A model as a pinned list of files at one Hugging Face revision.
public struct ModelDownloadSpec: Sendable, Hashable {
    public struct File: Sendable, Hashable {
        public var name: String
        public var sha256: String
        public var size: Int64
        public init(name: String, sha256: String, size: Int64) { self.name = name; self.sha256 = sha256; self.size = size }
    }

    public var repository: String
    public var revision: String
    public var files: [File]

    public init(repository: String, revision: String, files: [File]) {
        self.repository = repository
        self.revision = revision
        self.files = files
    }

    public var totalBytes: Int64 { files.reduce(0) { $0 + $1.size } }

    public func url(for file: File) -> URL {
        URL(string: "https://huggingface.co/\(repository)/resolve/\(revision)/\(file.name)")!
    }

    /// `<root>/<owner>--<name>/<revision>`, as the GLiNER weights are kept.
    public func directory(in root: URL) -> URL {
        root.appending(path: repository.replacingOccurrences(of: "/", with: "--"), directoryHint: .isDirectory)
            .appending(path: revision, directoryHint: .isDirectory)
    }
}

public enum ModelDownloadError: Error, Equatable, Sendable {
    /// The volume has `free` bytes; the download needs `needed` (what is left, plus a margin).
    case notEnoughSpace(needed: Int64, free: Int64)
    case http(status: Int, file: String)
    case sizeMismatch(file: String)
    case checksumMismatch(file: String)
    case network(String)
    /// The disk filled up while the files were arriving. `needed`: what is still to come plus the margin, 0 when unknown.
    case diskFull(needed: Int64)
    /// A file could not be written for another reason (the folder is read-only, the disk failed).
    case cannotWrite

    /// In plain words, for a card.
    public var message: String {
        switch self {
        case .notEnoughSpace(let needed, let free):
            "This Mac needs \(ByteSize.text(needed)) free for the download and has \(ByteSize.text(free)). Free some space and try again."
        case .http(let status, _): "The download server answered \(status). Try again later."
        case .sizeMismatch, .checksumMismatch: "A downloaded file did not match its check, so it was not kept. Try again."
        case .network: "The download stopped. Check the connection; it picks up where it left off."
        case .diskFull(let needed):
            "This Mac ran out of space during the download. Free \(needed > 0 ? "about " + ByteSize.text(needed) : "some space") and try again; it picks up where it left off."
        case .cannotWrite: "The download could not be saved on this Mac. Try again."
        }
    }

    /// The disk is full (ENOSPC), or the account's quota is used up (EDQUOT), anywhere in the error's chain.
    public static func isOutOfSpace(_ error: any Error) -> Bool {
        var next: NSError? = error as NSError
        for _ in 0..<5 {
            guard let e = next else { return false }
            if e.domain == NSCocoaErrorDomain && e.code == NSFileWriteOutOfSpaceError { return true }
            if e.domain == NSPOSIXErrorDomain && (e.code == Int(ENOSPC) || e.code == Int(EDQUOT)) { return true }
            next = e.userInfo[NSUnderlyingErrorKey] as? NSError
        }
        return false
    }

    /// A failed write to disk, as the error the card shows: a full disk says so; neither is tried again.
    static func writeFailure(_ error: any Error) -> ModelDownloadError {
        isOutOfSpace(error) ? .diskFull(needed: 0) : .cannotWrite
    }
}

/// Byte counts as people read them: "350 MB", "2.3 GB" (decimal units, as Finder shows them).
public enum ByteSize {
    public static func text(_ bytes: Int64) -> String {
        let gb = Double(bytes) / 1_000_000_000
        if gb >= 1 { return String(format: gb >= 10 ? "%.0f GB" : "%.1f GB", gb) }
        let mb = Double(bytes) / 1_000_000
        return mb >= 1 ? String(format: "%.0f MB", mb) : "\(max(1, bytes / 1000)) KB"
    }
}

/// Fetches the bytes of `url` from `offset` and appends them to `destination` (created when missing). `progress` gets
/// the file's size on disk as it grows. If the server ignores the range and sends the whole file, the transport
/// starts the file again from zero.
public protocol ModelTransport: Sendable {
    func fetch(_ url: URL, offset: Int64, appendingTo destination: URL,
               progress: @escaping @Sendable (Int64) -> Void) async throws
}

/// Installs one `ModelDownloadSpec` into a directory. Cancelling the task that runs `install` is a pause: the
/// `.partial` files stay and the next `install` resumes them. `discardPartials()` is a cancel.
public struct ModelDownloader: Sendable {
    public var spec: ModelDownloadSpec
    public var directory: URL
    public var transport: any ModelTransport
    /// Free bytes on the volume holding `directory`; nil when it cannot be read (the check is then skipped).
    public var freeSpace: @Sendable (URL) -> Int64?
    /// Kept free beyond the download itself, so the Mac is never filled to the brim.
    public var margin: Int64
    /// Tries per file after a network failure, each resuming where the last stopped.
    public var attempts: Int
    public var backoff: Duration

    public init(spec: ModelDownloadSpec, directory: URL, transport: any ModelTransport = URLSessionModelTransport(),
                freeSpace: @escaping @Sendable (URL) -> Int64? = ModelDownloader.volumeFreeSpace,
                margin: Int64 = 500_000_000, attempts: Int = 4, backoff: Duration = .seconds(2)) {
        self.spec = spec
        self.directory = directory
        self.transport = transport
        self.freeSpace = freeSpace
        self.margin = margin
        self.attempts = attempts
        self.backoff = backoff
    }

    public static let volumeFreeSpace: @Sendable (URL) -> Int64? = { url in
        var probe = url
        while !FileManager.default.fileExists(atPath: probe.path) && probe.pathComponents.count > 1 { probe.deleteLastPathComponent() }
        let values = try? probe.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey])
        return values?.volumeAvailableCapacityForImportantUsage
    }

    public var markerURL: URL { directory.appending(path: "verified.json") }
    func target(_ file: ModelDownloadSpec.File) -> URL { directory.appending(path: file.name) }
    func partial(_ file: ModelDownloadSpec.File) -> URL { directory.appending(path: file.name + ".partial") }

    static func size(of url: URL) -> Int64? {
        ((try? FileManager.default.attributesOfItem(atPath: url.path))?[.size] as? NSNumber)?.int64Value
    }

    /// Every file in place at its pinned size, and the marker written after the hashes matched.
    public var isInstalled: Bool {
        guard let data = try? Data(contentsOf: markerURL),
              let marker = try? JSONDecoder().decode([String: String].self, from: data),
              marker["revision"] == spec.revision else { return false }
        return spec.files.allSatisfy { marker[$0.name] == $0.sha256 && Self.size(of: target($0)) == $0.size }
    }

    /// Bytes already on disk towards the download: finished files plus partial ones.
    public var bytesOnDisk: Int64 {
        spec.files.reduce(0) { sum, f in
            if Self.size(of: target(f)) == f.size { return sum + f.size }
            return sum + min(Self.size(of: partial(f)) ?? 0, f.size)
        }
    }

    public var bytesRemaining: Int64 { max(0, spec.totalBytes - bytesOnDisk) }

    /// Downloads what is missing, then checks and moves each file into place. `progress(done, total)` counts bytes.
    /// A disk that fills on the way (while a file arrives, is moved into place, or the marker is written) is reported
    /// as `.diskFull` with what is still needed, at once: trying again cannot help until space is freed.
    public func install(progress: @escaping @Sendable (Int64, Int64) -> Void = { _, _ in }) async throws {
        do {
            try await fetchAll(progress: progress)
        } catch let error as ModelDownloadError {
            if case .diskFull = error { throw ModelDownloadError.diskFull(needed: bytesRemaining + margin) }
            throw error
        } catch is CancellationError {
            throw CancellationError()
        } catch let error where ModelDownloadError.isOutOfSpace(error) {
            throw ModelDownloadError.diskFull(needed: bytesRemaining + margin)
        }
    }

    private func fetchAll(progress: @escaping @Sendable (Int64, Int64) -> Void) async throws {
        let fm = FileManager.default
        try fm.createDirectory(at: directory, withIntermediateDirectories: true)
        try? fm.removeItem(at: markerURL)
        let remaining = bytesRemaining
        if remaining > 0, let free = freeSpace(directory), free < remaining + margin {
            throw ModelDownloadError.notEnoughSpace(needed: remaining + margin, free: free)
        }
        let total = spec.totalBytes
        var finished: Int64 = 0
        var hashes: [String: String] = ["revision": spec.revision]
        for file in spec.files {
            try Task.checkCancellation()
            let target = target(file), partial = partial(file)
            // Already in place (from an earlier run, or this one before a pause).
            if Self.size(of: target) == file.size, (try? Self.sha256(of: target)) == file.sha256 {
                finished += file.size
                hashes[file.name] = file.sha256
                progress(finished, total)
                continue
            }
            if let have = Self.size(of: partial), have > file.size { try? fm.removeItem(at: partial) }
            let base = finished
            var attempt = 0
            while (Self.size(of: partial) ?? 0) < file.size {
                try Task.checkCancellation()
                do {
                    try await transport.fetch(spec.url(for: file), offset: Self.size(of: partial) ?? 0, appendingTo: partial) { onDisk in
                        progress(base + min(onDisk, file.size), total)
                    }
                    if (Self.size(of: partial) ?? 0) < file.size { throw ModelDownloadError.network("stopped early") }
                } catch let error as ModelDownloadError where error.isRetryable {
                    attempt += 1
                    if attempt >= attempts { throw error }
                    try await Task.sleep(for: backoff * attempt)
                } catch is CancellationError {
                    throw CancellationError()
                } catch let error as URLError where error.code == .cancelled {
                    throw CancellationError()
                } catch let error as URLError {
                    attempt += 1
                    if attempt >= attempts { throw ModelDownloadError.network(error.localizedDescription) }
                    try await Task.sleep(for: backoff * attempt)
                }
            }
            guard Self.size(of: partial) == file.size else {
                try? fm.removeItem(at: partial)
                throw ModelDownloadError.sizeMismatch(file: file.name)
            }
            guard try Self.sha256(of: partial) == file.sha256 else {
                try? fm.removeItem(at: partial)
                throw ModelDownloadError.checksumMismatch(file: file.name)
            }
            try? fm.removeItem(at: target)
            try fm.moveItem(at: partial, to: target)
            finished += file.size
            hashes[file.name] = file.sha256
            progress(finished, total)
        }
        try JSONEncoder().encode(hashes).write(to: markerURL, options: .atomic)
    }

    /// A cancel: forgets what arrived of unfinished files. Finished, checked files stay.
    public func discardPartials() {
        for file in spec.files { try? FileManager.default.removeItem(at: partial(file)) }
    }

    /// Remove model: the whole revision folder.
    public func remove() throws {
        if FileManager.default.fileExists(atPath: directory.path) { try FileManager.default.removeItem(at: directory) }
    }

    static func sha256(of url: URL) throws -> String {
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        var hasher = SHA256()
        while let chunk = try handle.read(upToCount: 8 << 20), !chunk.isEmpty { hasher.update(data: chunk) }
        return hasher.finalize().map { String(format: "%02x", $0) }.joined()
    }
}

extension ModelDownloadError {
    /// A dropped connection or a server hiccup is tried again; a full disk or a bad file is not.
    var isRetryable: Bool {
        switch self {
        case .network: true
        case .http(let status, _): status >= 500 || status == 408 || status == 429
        case .notEnoughSpace, .sizeMismatch, .checksumMismatch, .diskFull, .cannotWrite: false
        }
    }
}

/// The real transport: an ephemeral session (no cookies, cache or stored credentials), one data task per request,
/// written to disk as it arrives so a 2 GB file never sits in memory. Hugging Face redirects `resolve/` to its storage
/// host, which honours Range; the SHA-256 check is what makes a file trusted.
public struct URLSessionModelTransport: ModelTransport {
    public init() {}

    public func fetch(_ url: URL, offset: Int64, appendingTo destination: URL,
                      progress: @escaping @Sendable (Int64) -> Void) async throws {
        if !FileManager.default.fileExists(atPath: destination.path) {
            FileManager.default.createFile(atPath: destination.path, contents: nil)
        }
        let handle = try FileHandle(forWritingTo: destination)
        try handle.seekToEnd()
        var request = URLRequest(url: url)
        request.timeoutInterval = 60
        if offset > 0 { request.setValue("bytes=\(offset)-", forHTTPHeaderField: "Range") }
        let sink = StreamingSink(handle: handle, offset: offset, name: url.lastPathComponent, progress: progress)
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.urlCache = nil
        config.urlCredentialStorage = nil
        config.timeoutIntervalForResource = 60 * 60 * 6
        let session = URLSession(configuration: config, delegate: sink, delegateQueue: nil)
        defer { session.finishTasksAndInvalidate() }
        let task = session.dataTask(with: request)
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, any Error>) in
                sink.begin(c)
                task.resume()
            }
        } onCancel: {
            task.cancel()
        }
    }
}

/// Writes a data task's bytes to a file as they arrive and resumes the waiting fetch exactly once.
final class StreamingSink: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    private let lock = NSLock()
    private let handle: FileHandle
    private let offset: Int64
    private let name: String
    private let progress: @Sendable (Int64) -> Void
    private var written: Int64
    private var continuation: CheckedContinuation<Void, any Error>?
    private var failure: (any Error)?

    init(handle: FileHandle, offset: Int64, name: String, progress: @escaping @Sendable (Int64) -> Void) {
        self.handle = handle
        self.offset = offset
        self.name = name
        self.progress = progress
        self.written = offset
    }

    func begin(_ c: CheckedContinuation<Void, any Error>) { lock.withLock { continuation = c } }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping @Sendable (URLSession.ResponseDisposition) -> Void) {
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        lock.lock()
        defer { lock.unlock() }
        switch status {
        case 206:
            completionHandler(.allow)
        case 200:
            // The whole file, from the start: drop what was there.
            if offset > 0 {
                try? handle.truncate(atOffset: 0)
                written = 0
            }
            completionHandler(.allow)
        default:
            failure = ModelDownloadError.http(status: status, file: name)
            completionHandler(.cancel)
        }
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        let now: Int64? = lock.withLock {
            guard failure == nil else { return nil }
            do { try handle.write(contentsOf: data) } catch {
                // A full disk is not a network fault: say so, and stop asking the server for more.
                failure = ModelDownloadError.writeFailure(error)
                dataTask.cancel()
                return nil
            }
            written += Int64(data.count)
            return written
        }
        if let now { progress(now) }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: (any Error)?) {
        let (c, result): (CheckedContinuation<Void, any Error>?, (any Error)?) = lock.withLock {
            defer { continuation = nil }
            try? handle.close()
            return (continuation, failure ?? error)
        }
        if let result { c?.resume(throwing: result) } else { c?.resume() }
    }
}
