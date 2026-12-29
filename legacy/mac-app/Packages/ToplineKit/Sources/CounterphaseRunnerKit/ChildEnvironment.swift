// The child's environment, built from nothing (invariant 5). Nothing is inherited wholesale: HOME, USER, LOGNAME and
// SHELL come from the password database, PATH from the filtered login-shell PATH, TMPDIR from confstr, and only a few
// locale variables are copied after a shape check. Loader, interpreter and config-redirect variables never pass.

import Foundation

public enum ChildEnvironment {
    /// Never passed, whatever their value.
    public static let deniedNames: Set<String> = [
        "NODE_OPTIONS", "BUN_OPTIONS", "BASH_ENV", "ENV", "ZDOTDIR", "CLAUDE_CONFIG_DIR", "CODEX_HOME",
        "PYTHONSTARTUP", "PYTHONPATH", "PERL5OPT", "RUBYOPT", "LD_PRELOAD", "LD_LIBRARY_PATH", "IFS", "PROMPT_COMMAND",
    ]
    public static let deniedPrefixes: [String] = ["DYLD_", "GIT_", "LD_", "NODE_", "BUN_", "npm_config_", "CLAUDE_", "CODEX_", "ANTHROPIC_", "OPENAI_"]

    /// Locale variables copied from the runner's own environment when well formed.
    static let localeNames = ["LANG", "LC_ALL", "LC_CTYPE", "__CF_USER_TEXT_ENCODING"]

    public static func isDenied(_ name: String) -> Bool {
        deniedNames.contains(name) || deniedPrefixes.contains { name.hasPrefix($0) }
    }

    /// The complete environment for a CLI run.
    /// - Parameters:
    ///   - account: from `UserAccount.current()`.
    ///   - path: login-shell PATH entries; filtered here.
    ///   - inherited: the runner's own environment; only well-formed locale variables are read from it.
    ///   - temporaryDirectory: the per-user temporary folder.
    public static func build(account: UserAccount, path: [String], inherited: [String: String], temporaryDirectory: String?) -> [String: String] {
        var env: [String: String] = [
            "HOME": account.home,
            "USER": account.name,
            "LOGNAME": account.name,
            "SHELL": account.shell,
            "PATH": sanitisedPath(path, home: account.home).joined(separator: ":"),
            "TERM": "dumb",
            "NO_COLOR": "1",
        ]
        if let temporaryDirectory, temporaryDirectory.hasPrefix("/"), !TextSafety.hasControlCharacters(temporaryDirectory) {
            env["TMPDIR"] = temporaryDirectory
        }
        for name in localeNames {
            if let value = inherited[name], isWellFormedLocale(value) { env[name] = value }
        }
        // Belt and braces: nothing above can be denied, but a later edit might add one.
        return env.filter { !isDenied($0.key) }
    }

    /// Absolute, existing, outside app-writable and temporary roots, de-duplicated, then the system folders.
    public static func sanitisedPath(_ entries: [String], home: String) -> [String] {
        let forbidden = PathTools.appWritableRoots(home: home) + PathTools.temporaryRoots()
        var seen = Set<String>()
        var result: [String] = []
        for entry in entries + ["/usr/bin", "/bin", "/usr/sbin", "/sbin"] {
            guard entry.hasPrefix("/"), !entry.contains(":"), !TextSafety.hasControlCharacters(entry), let real = PathTools.realPath(entry) else { continue }
            guard !forbidden.contains(where: { PathTools.isInside(real, $0) || PathTools.isInside(entry, $0) }) else { continue }
            guard seen.insert(entry).inserted else { continue }
            result.append(entry)
            if result.count == 32 { break }
        }
        return result
    }

    static func isWellFormedLocale(_ value: String) -> Bool {
        guard (1...32).contains(value.utf8.count) else { return false }
        return value.utf8.allSatisfy { b in
            (b >= 0x30 && b <= 0x39) || (b >= 0x41 && b <= 0x5A) || (b >= 0x61 && b <= 0x7A) || b == UInt8(ascii: "_") || b == UInt8(ascii: ".")
                || b == UInt8(ascii: "-") || b == UInt8(ascii: "@") || b == UInt8(ascii: ":")
        }
    }
}
