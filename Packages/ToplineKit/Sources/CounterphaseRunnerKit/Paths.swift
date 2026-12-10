// The user account and the path helpers every check shares. The home folder always comes from the password database
// (`getpwuid(getuid())`), never from `$HOME`, which a launchd-started service may not have or may have wrong.

import Darwin
import Foundation

/// The signed-in user, read from the password database.
public struct UserAccount: Sendable, Equatable {
    public var uid: uid_t
    public var name: String
    /// Canonical home folder (realpath of `pw_dir`).
    public var home: String
    public var shell: String

    public init(uid: uid_t, name: String, home: String, shell: String) {
        self.uid = uid
        self.name = name
        self.home = home
        self.shell = shell
    }

    /// The current user, or nil if the password database has no entry (never expected).
    public static func current() -> UserAccount? {
        let uid = getuid()
        guard let entry = getpwuid(uid), let dir = entry.pointee.pw_dir, let name = entry.pointee.pw_name else { return nil }
        let rawHome = String(cString: dir)
        let shell = entry.pointee.pw_shell.map { String(cString: $0) } ?? "/bin/zsh"
        return UserAccount(uid: uid, name: String(cString: name), home: PathTools.realPath(rawHome) ?? rawHome, shell: shell)
    }
}

public enum PathTools {
    static func string(_ buffer: [CChar]) -> String {
        String(decoding: buffer.prefix { $0 != 0 }.map { UInt8(bitPattern: $0) }, as: UTF8.self)
    }

    /// `realpath(3)`, or nil when the path does not exist.
    public static func realPath(_ path: String) -> String? {
        guard let resolved = realpath(path, nil) else { return nil }
        defer { free(resolved) }
        return String(cString: resolved)
    }

    /// The kernel's own path for an open descriptor (`F_GETPATH`).
    public static func path(of fd: Int32) -> String? {
        var buffer = [CChar](repeating: 0, count: Int(MAXPATHLEN))
        guard fcntl(fd, F_GETPATH, &buffer) == 0 else { return nil }
        return PathTools.string(buffer)
    }

    /// True when `path` is `root` or inside it. Case-insensitive, because the default APFS volume is.
    public static func isInside(_ path: String, _ root: String) -> Bool {
        let p = path.lowercased(), r = root.lowercased()
        if p == r { return true }
        let prefix = r.hasSuffix("/") ? r : r + "/"
        return p.hasPrefix(prefix)
    }

    /// Folders the sandboxed app can write: nothing may run from them, and no run may happen in them.
    public static func appWritableRoots(home: String) -> [String] {
        [home + "/.counterphase", home + "/Documents/Counterphase", home + "/Library/Containers", home + "/Library/Group Containers"]
    }

    /// Temporary folders, as given and as resolved (`/tmp` is `/private/tmp`).
    public static func temporaryRoots() -> [String] {
        var roots = ["/tmp", "/private/tmp", "/var/tmp", "/private/var/tmp", "/var/folders", "/private/var/folders"]
        let temp = NSTemporaryDirectory()
        roots.append(temp)
        if let resolved = realPath(temp) { roots.append(resolved) }
        if let user = userTemporaryDirectory() {
            roots.append(user)
            if let resolved = realPath(user) { roots.append(resolved) }
        }
        return roots
    }

    /// `confstr(_CS_DARWIN_USER_TEMP_DIR)`: the per-user temporary folder, independent of `$TMPDIR`.
    public static func userTemporaryDirectory() -> String? {
        var buffer = [CChar](repeating: 0, count: Int(MAXPATHLEN))
        guard confstr(_CS_DARWIN_USER_TEMP_DIR, &buffer, buffer.count) > 0 else { return nil }
        return PathTools.string(buffer)
    }
}
