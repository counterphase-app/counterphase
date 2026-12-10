// resume.command for "Open in terminal" (invariant 13). Three lines: a POSIX shebang, a `cd` into the verified folder
// and an `exec` of the CLI's own resume command by absolute path. Every value is single-quoted with `'\''` escaping,
// folder and binary paths with control characters are refused, and the session id must be UUID-shaped. The file is
// created with O_CREAT | O_EXCL | O_WRONLY | O_NOFOLLOW at 0700 in the runner's own 0700 directory.

import Darwin
import Foundation

public enum ResumeScript {
    public static let fileName = "resume.command"

    /// `'…'` with each `'` written as `'\''`.
    public static func shellQuote(_ value: String) -> String {
        "'" + value.replacingOccurrences(of: "'", with: "'\\''") + "'"
    }

    public static func contents(agent: RunAgent, binary: String, folder: String, session: String) throws(RunProblem) -> String {
        guard folder.hasPrefix("/"), !TextSafety.hasControlCharacters(folder) else { throw .badFolder }
        guard binary.hasPrefix("/"), !TextSafety.hasControlCharacters(binary) else { throw .cliUnsafe }
        guard TextSafety.isUUIDShaped(session) else { throw .badSession }
        let resume: String
        switch agent {
        case .claudeCode: resume = "--resume \(shellQuote(session.lowercased()))"
        case .codex: resume = "resume \(shellQuote(session.lowercased()))"
        case .antigravity: resume = "--resume \(shellQuote(session.lowercased()))"
        }
        return """
        #!/bin/sh
        cd -- \(shellQuote(folder)) || exit 1
        exec \(shellQuote(binary)) \(resume)

        """
    }

    /// Write the script into `directory` (a runner-owned 0700 folder). An earlier script there is removed first so
    /// the exclusive create always makes a fresh file. Returns the script's path.
    @discardableResult
    public static func write(agent: RunAgent, binary: String, folder: String, session: String, into directory: String) throws(RunProblem) -> String {
        let text = try contents(agent: agent, binary: binary, folder: folder, session: session)
        let path = directory + "/" + fileName
        if unlink(path) != 0, errno != ENOENT { throw .storeFailed }
        let fd = open(path, O_CREAT | O_EXCL | O_WRONLY | O_NOFOLLOW | O_CLOEXEC, 0o700)
        guard fd >= 0 else { throw .storeFailed }
        let bytes = Array(text.utf8)
        let written = bytes.withUnsafeBytes { Darwin.write(fd, $0.baseAddress, $0.count) }
        // The umask may have narrowed the mode; set it exactly.
        let modeSet = fchmod(fd, 0o700) == 0
        close(fd)
        guard written == bytes.count, modeSet else {
            unlink(path)
            throw .storeFailed
        }
        return path
    }
}
