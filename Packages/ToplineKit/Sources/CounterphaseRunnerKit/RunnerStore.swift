// The runner's own directory (invariant 8): ~/Library/Application Support/dev.mpuricelli.counterphase.runner (or
// …runner-Debug), mode 0700, owned by the user and never a symlink. The sandboxed app cannot write there. It holds
// approved-folders.json, ledger.json and runs/<id>/resume.command. Nothing lives under ~/.counterphase or
// ~/Documents/Counterphase, which the app can write.

import Darwin
import Foundation

public struct RunnerStore: Sendable {
    public let directory: String
    public static let maxFileBytes = 4 * 1024 * 1024

    /// The store directory name for a build configuration.
    public static func directoryName(debug: Bool) -> String {
        debug ? "dev.mpuricelli.counterphase.runner-Debug" : "dev.mpuricelli.counterphase.runner"
    }

    /// The default location for `account`.
    public static func defaultDirectory(account: UserAccount, debug: Bool) -> String {
        account.home + "/Library/Application Support/" + directoryName(debug: debug)
    }

    /// Create (or check) the directory: 0700, a real directory, owned by the current user.
    public static func prepare(at directory: String) throws(RunProblem) -> RunnerStore {
        try makePrivateDirectory(directory)
        return RunnerStore(directory: directory)
    }

    static func makePrivateDirectory(_ path: String) throws(RunProblem) {
        if mkdir(path, 0o700) != 0, errno != EEXIST { throw .storeFailed }
        var info = stat()
        guard lstat(path, &info) == 0, (info.st_mode & S_IFMT) == S_IFDIR, info.st_uid == getuid() else { throw .storeFailed }
        if info.st_mode & 0o777 != 0o700, chmod(path, 0o700) != 0 { throw .storeFailed }
    }

    public func path(_ name: String) -> String { directory + "/" + name }

    /// Read a small regular file; nil when missing.
    public func read(_ name: String) throws(RunProblem) -> Data? {
        let fd = open(path(name), O_RDONLY | O_NOFOLLOW | O_CLOEXEC)
        if fd < 0 {
            if errno == ENOENT { return nil }
            throw .storeFailed
        }
        defer { close(fd) }
        var info = stat()
        guard fstat(fd, &info) == 0, (info.st_mode & S_IFMT) == S_IFREG, info.st_uid == getuid(), info.st_size <= Self.maxFileBytes else { throw .storeFailed }
        var data = Data(count: Int(info.st_size))
        let count = data.withUnsafeMutableBytes { Darwin.read(fd, $0.baseAddress, $0.count) }
        guard count == Int(info.st_size) else { throw .storeFailed }
        return data
    }

    /// Write atomically: a new 0600 temporary file (O_EXCL, O_NOFOLLOW) in the same directory, fsync, rename.
    public func write(_ name: String, _ data: Data) throws(RunProblem) {
        guard data.count <= Self.maxFileBytes else { throw .storeFailed }
        let temporary = path(".\(name).\(UUID().uuidString).tmp")
        let fd = open(temporary, O_CREAT | O_EXCL | O_WRONLY | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard fd >= 0 else { throw .storeFailed }
        let written = data.withUnsafeBytes { Darwin.write(fd, $0.baseAddress, $0.count) }
        let synced = fsync(fd) == 0
        close(fd)
        guard written == data.count, synced, rename(temporary, path(name)) == 0 else {
            unlink(temporary)
            throw .storeFailed
        }
    }

    /// A private sub-directory (`runs/<id>`), created 0700.
    public func privateSubdirectory(_ components: [String]) throws(RunProblem) -> String {
        var current = directory
        for component in components {
            guard !component.isEmpty, !component.contains("/"), component != ".", component != ".." else { throw .storeFailed }
            current += "/" + component
            try Self.makePrivateDirectory(current)
        }
        return current
    }
}

extension RunnerStore {
    static func encoder() -> JSONEncoder {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        encoder.dateEncodingStrategy = .iso8601
        return encoder
    }

    static func decoder() -> JSONDecoder {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return decoder
    }

    func load<T: Decodable>(_ type: T.Type, from name: String) throws(RunProblem) -> T? {
        guard let data: Data = try read(name) else { return nil }
        do { return try Self.decoder().decode(T.self, from: data) } catch { throw .storeFailed }
    }

    func save<T: Encodable>(_ value: T, to name: String) throws(RunProblem) {
        let data: Data
        do { data = try Self.encoder().encode(value) } catch { throw .storeFailed }
        try write(name, data)
    }
}
