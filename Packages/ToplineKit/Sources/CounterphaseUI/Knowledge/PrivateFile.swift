// Every file Counterphase writes into a folder the user granted (knowledge notes, hand-over packets, personal-agent
// receipts) is written the same way: a private (0600) temporary file in the destination folder, written in full and
// closed, then published by rename. A new file is published with an exclusive rename (`renamex_np(RENAME_EXCL)`), so
// an existing file is never replaced and a reader never sees half a file; a receipt that is meant to be replaced uses
// an ordinary atomic rename. The temporary file is removed if anything fails.

import Foundation
#if canImport(Darwin)
import Darwin
#endif

public enum PrivateFile {
    /// Writes `data` as a new file at `url`. Throws `CocoaError(.fileWriteFileExists)` when a file is already there.
    public static func create(_ data: Data, at url: URL) throws {
        let temp = try writeTemporary(data, beside: url)
        defer { unlink(temp.path) }
        if renamex_np(temp.path, url.path, UInt32(RENAME_EXCL)) == 0 { return }
        let err = errno
        if err == EEXIST { throw CocoaError(.fileWriteFileExists, userInfo: [NSFilePathErrorKey: url.path]) }
        // A volume without exclusive rename (some network shares): a hard link is also exclusive.
        if err == ENOTSUP || err == EINVAL {
            if link(temp.path, url.path) == 0 { return }
            if errno == EEXIST { throw CocoaError(.fileWriteFileExists, userInfo: [NSFilePathErrorKey: url.path]) }
        }
        throw POSIXError(POSIXErrorCode(rawValue: err) ?? .EIO)
    }

    /// Writes `data` as a new file named like `url`, trying "name 2.ext", "name 3.ext"… when the name is taken.
    /// Returns the URL written.
    @discardableResult
    public static func publish(_ data: Data, preferred url: URL, attempts: Int = 200) throws -> URL {
        try publish(preferred: url, attempts: attempts) { try create(data, at: $0) }
    }

    /// The naming loop on its own, for writers that are not the disk (tests).
    static func publish(preferred url: URL, attempts: Int, exists: (URL) -> Bool = { _ in false },
                        write: (URL) throws -> Void) throws -> URL {
        let folder = url.deletingLastPathComponent()
        let name = url.lastPathComponent
        let base = (name as NSString).deletingPathExtension
        let ext = (name as NSString).pathExtension
        for n in 1...max(1, attempts) {
            let candidate = n == 1 ? url : folder.appendingPathComponent(ext.isEmpty ? "\(base) \(n)" : "\(base) \(n).\(ext)")
            if exists(candidate) { continue }
            do { try write(candidate); return candidate } catch let e as CocoaError where e.code == .fileWriteFileExists { continue }
        }
        throw CocoaError(.fileWriteFileExists, userInfo: [NSFilePathErrorKey: url.path])
    }

    /// Replaces `url` with `data` in one step (status files that are meant to be rewritten).
    public static func replace(_ data: Data, at url: URL) throws {
        let temp = try writeTemporary(data, beside: url)
        if rename(temp.path, url.path) != 0 {
            let err = errno
            unlink(temp.path)
            throw POSIXError(POSIXErrorCode(rawValue: err) ?? .EIO)
        }
    }

    /// A hidden 0600 file in `url`'s folder, created exclusively (never through a symlink), written in full, synced
    /// and closed.
    static func writeTemporary(_ data: Data, beside url: URL) throws -> URL {
        let temp = url.deletingLastPathComponent().appendingPathComponent(".\(url.lastPathComponent).\(UUID().uuidString).tmp")
        let fd = open(temp.path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard fd >= 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
        var ok = false
        defer {
            close(fd)
            if !ok { unlink(temp.path) }
        }
        try data.withUnsafeBytes { raw in
            var offset = 0
            while offset < raw.count {
                let n = write(fd, raw.baseAddress! + offset, raw.count - offset)
                if n < 0 {
                    if errno == EINTR { continue }
                    throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
                }
                offset += n
            }
        }
        guard fsync(fd) == 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
        ok = true
        return temp
    }
}
