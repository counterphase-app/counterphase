// Finding `claude` and `codex` (invariant 6). A launchd-started service has a bare PATH, so the runner asks the user's
// login shell for its PATH once, looks the CLI up there, resolves the real path and refuses anything the sandboxed app
// (or anyone else) could have planted: app-writable roots, temporary folders, files writable by group or others, or
// files owned by another user. The resolved path is what the grant dialog shows and what is spawned.

import Darwin
import Foundation

public struct ResolvedBinary: Codable, Sendable, Equatable {
    /// The real path (symlinks resolved).
    public var path: String
    public var device: UInt64
    public var inode: UInt64
}

public enum BinaryResolver {
    /// Look `name` up on `searchPath` and check the result.
    public static func resolve(_ name: String, searchPath: [String], account: UserAccount) -> Result<ResolvedBinary, RunProblem> {
        guard !name.isEmpty, !name.contains("/") else { return .failure(.cliMissing) }
        var sawUnsafe = false
        for directory in searchPath where directory.hasPrefix("/") {
            let candidate = (directory as NSString).appendingPathComponent(name)
            guard access(candidate, X_OK) == 0 else { continue }
            switch check(candidate, account: account) {
            case .success(let binary): return .success(binary)
            case .failure(.cliUnsafe): sawUnsafe = true
            case .failure: continue
            }
        }
        return .failure(sawUnsafe ? .cliUnsafe : .cliMissing)
    }

    /// Resolve and vet one candidate path.
    public static func check(_ candidate: String, account: UserAccount) -> Result<ResolvedBinary, RunProblem> {
        guard let real = PathTools.realPath(candidate) else { return .failure(.cliMissing) }
        let forbidden = PathTools.appWritableRoots(home: account.home) + PathTools.temporaryRoots()
        if forbidden.contains(where: { PathTools.isInside(real, $0) || PathTools.isInside(candidate, $0) }) { return .failure(.cliUnsafe) }
        var info = stat()
        guard stat(real, &info) == 0, (info.st_mode & S_IFMT) == S_IFREG else { return .failure(.cliMissing) }
        guard info.st_uid == account.uid || info.st_uid == 0 else { return .failure(.cliUnsafe) }
        guard info.st_mode & (S_IWGRP | S_IWOTH) == 0 else { return .failure(.cliUnsafe) }
        // The folder holding it must not be writable by others either (a swap of the file would pass every check).
        let parent = (real as NSString).deletingLastPathComponent
        var parentInfo = stat()
        guard stat(parent, &parentInfo) == 0, parentInfo.st_mode & S_IWOTH == 0 else { return .failure(.cliUnsafe) }
        return .success(ResolvedBinary(path: real, device: UInt64(bitPattern: Int64(info.st_dev)), inode: UInt64(info.st_ino)))
    }
}

/// The user's login-shell PATH.
public enum LoginShellPath {
    static let marker = "__COUNTERPHASE_RUNNER_PATH__="
    /// Where a CLI usually lives, tried after the login shell's PATH.
    public static func fallbackEntries(home: String) -> [String] {
        [home + "/.local/bin", "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"]
    }

    /// Runs the user's shell (if listed in /etc/shells) as a login, interactive shell with a minimal environment and
    /// reads its PATH. Five seconds at most; on any failure only the fallback entries are used.
    public static func read(account: UserAccount, timeout: TimeInterval = 5) -> [String] {
        let shell = allowedShells().contains(account.shell) ? account.shell : "/bin/zsh"
        let env = ["HOME": account.home, "USER": account.name, "LOGNAME": account.name, "SHELL": shell, "TERM": "dumb",
                   "PATH": "/usr/bin:/bin:/usr/sbin:/sbin"]
        let script = "printf '\\n\(marker)%s\\n' \"$PATH\""
        let output = (try? Spawner.capture(executable: shell, arguments: [(shell as NSString).lastPathComponent, "-l", "-i", "-c", script],
                                           environment: env, directory: account.home, timeout: timeout, limit: 64 * 1024)) ?? Data()
        return parse(String(decoding: output, as: UTF8.self)) + fallbackEntries(home: account.home)
    }

    /// The PATH after the marker line, split into absolute entries.
    public static func parse(_ output: String) -> [String] {
        guard let line = output.components(separatedBy: "\n").last(where: { $0.hasPrefix(marker) }) else { return [] }
        return line.dropFirst(marker.count).split(separator: ":").map(String.init).filter { $0.hasPrefix("/") && !TextSafety.hasControlCharacters($0) }
    }

    static func allowedShells() -> Set<String> {
        guard let text = try? String(contentsOfFile: "/etc/shells", encoding: .utf8) else { return ["/bin/zsh", "/bin/bash", "/bin/sh"] }
        return Set(text.split(separator: "\n").map { $0.trimmingCharacters(in: .whitespaces) }.filter { $0.hasPrefix("/") })
    }
}
