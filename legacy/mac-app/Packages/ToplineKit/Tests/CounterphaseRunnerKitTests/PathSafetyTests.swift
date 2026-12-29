// The child environment (invariant 5), the binary resolver (invariant 6) and folder verification (invariant 7).

import Darwin
import Foundation
import Testing
@testable import CounterphaseRunnerKit

@Suite struct ChildEnvironmentTests {
    @Test func buildsFromScratchAndStripsEverythingDangerous() throws {
        let home = try makeHome()
        let hostile: [String: String] = [
            "HOME": "/tmp/elsewhere", "USER": "someone-else", "PATH": "/tmp/evil",
            "DYLD_INSERT_LIBRARIES": "/tmp/x.dylib", "DYLD_LIBRARY_PATH": "/tmp", "DYLD_FRAMEWORK_PATH": "/tmp",
            "NODE_OPTIONS": "--require /tmp/x.js", "BUN_OPTIONS": "--preload /tmp/x", "BASH_ENV": "/tmp/x.sh", "ENV": "/tmp/x.sh",
            "ZDOTDIR": "/tmp", "GIT_DIR": "/tmp", "GIT_CONFIG_GLOBAL": "/tmp/gitconfig", "GIT_SSH_COMMAND": "evil",
            "CLAUDE_CONFIG_DIR": "/tmp/claude", "CODEX_HOME": "/tmp/codex", "LD_PRELOAD": "/tmp/x.so", "PYTHONPATH": "/tmp",
            "ANTHROPIC_BASE_URL": "http://example.invalid", "OPENAI_BASE_URL": "http://example.invalid",
            "LANG": "en_GB.UTF-8", "LC_ALL": "bad value; rm -rf", "__CF_USER_TEXT_ENCODING": "0x1F5:0x0:0x2",
        ]
        let env = ChildEnvironment.build(account: account(home: home), path: ["/tmp", "/opt/example/bin", "/usr/local/bin", "relative/bin"],
                                         inherited: hostile, temporaryDirectory: "/var/folders/xx/T/")
        #expect(env["HOME"] == home)
        #expect(env["USER"] == "example" && env["LOGNAME"] == "example")
        #expect(env["SHELL"] == "/bin/sh")
        #expect(env["TERM"] == "dumb" && env["NO_COLOR"] == "1")
        #expect(env["LANG"] == "en_GB.UTF-8")
        #expect(env["LC_ALL"] == nil)
        #expect(env["__CF_USER_TEXT_ENCODING"] == "0x1F5:0x0:0x2")
        #expect(env["TMPDIR"] == "/var/folders/xx/T/")
        for key in env.keys {
            #expect(!ChildEnvironment.isDenied(key), "\(key) passed")
            #expect(!key.hasPrefix("DYLD_") && !key.hasPrefix("GIT_"))
        }
        for key in ["NODE_OPTIONS", "BUN_OPTIONS", "BASH_ENV", "ENV", "ZDOTDIR", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "LD_PRELOAD"] {
            #expect(env[key] == nil)
        }
        let path = try #require(env["PATH"]).split(separator: ":").map(String.init)
        #expect(!path.contains("/tmp") && !path.contains("relative/bin"))
        #expect(path.contains("/usr/bin") && path.contains("/bin"))
        #expect(Set(env.keys).isSubset(of: ["HOME", "USER", "LOGNAME", "SHELL", "PATH", "TERM", "NO_COLOR", "TMPDIR", "LANG", "LC_ALL", "LC_CTYPE", "__CF_USER_TEXT_ENCODING"]))
    }

    @Test func pathDropsAppWritableRoots() throws {
        let home = try makeHome()
        for root in [home + "/.counterphase/bin", home + "/Documents/Counterphase/bin", home + "/Library/Containers/x/bin"] { try makeDirectory(root) }
        let path = ChildEnvironment.sanitisedPath([home + "/.counterphase/bin", home + "/Documents/Counterphase/bin", home + "/Library/Containers/x/bin", "/usr/bin"], home: home)
        #expect(path == ["/usr/bin", "/bin", "/usr/sbin", "/sbin"])
    }

    @Test func homeComesFromThePasswordDatabase() throws {
        let current = try #require(UserAccount.current())
        #expect(current.uid == getuid())
        #expect(current.home.hasPrefix("/"))
        #expect(PathTools.realPath(current.home) == current.home)
    }
}

@Suite struct BinaryResolverTests {
    @Test func refusesBinariesInAppWritableAndTemporaryFolders() throws {
        let home = try makeHome()
        let who = account(home: home)
        for directory in [home + "/.counterphase/bin", home + "/Documents/Counterphase/bin", home + "/Library/Containers/dev.mpuricelli.counterphase/Data"] {
            try makeDirectory(directory)
            let script = try writeScript(directory, "claude", "exit 0")
            #expect(BinaryResolver.check(script, account: who) == .failure(.cliUnsafe), "\(directory)")
            #expect(BinaryResolver.resolve("claude", searchPath: [directory], account: who) == .failure(.cliUnsafe))
        }
        let temporary = NSTemporaryDirectory() + "runnerkit-bin-\(UUID().uuidString)"
        try makeDirectory(temporary)
        #expect(BinaryResolver.check(try writeScript(temporary, "codex", "exit 0"), account: who) == .failure(.cliUnsafe))
        #expect(BinaryResolver.check("/tmp", account: who) == .failure(.cliUnsafe))
    }

    @Test func symlinkIntoAnAppWritableRootIsRefused() throws {
        let home = try makeHome()
        let who = account(home: home)
        let planted = home + "/.counterphase/bin"
        try makeDirectory(planted)
        let script = try writeScript(planted, "claude", "exit 0")
        let bin = try makeBinDirectory()
        defer { try? FileManager.default.removeItem(atPath: bin) }
        try FileManager.default.createSymbolicLink(atPath: bin + "/claude", withDestinationPath: script)
        #expect(BinaryResolver.resolve("claude", searchPath: [bin], account: who) == .failure(.cliUnsafe))
    }

    @Test func skipsAPlantedBinaryForTheNextSafeOne() throws {
        let home = try makeHome()
        let temporary = NSTemporaryDirectory() + "runnerkit-bin-\(UUID().uuidString)"
        try makeDirectory(temporary)
        try writeScript(temporary, "ls", "exit 0")
        let resolved = try BinaryResolver.resolve("ls", searchPath: [temporary, "/bin"], account: account(home: home)).get()
        #expect(resolved.path == "/bin/ls")
    }

    @Test func acceptsAUserOwnedBinaryAndRefusesWritableOnes() throws {
        let home = try makeHome()
        let who = account(home: home)
        let bin = try makeBinDirectory()
        defer { try? FileManager.default.removeItem(atPath: bin) }
        let script = try writeScript(bin, "claude", "exit 0")
        let resolved = try BinaryResolver.resolve("claude", searchPath: [bin], account: who).get()
        #expect(resolved.path == PathTools.realPath(script))
        chmod(script, 0o775)
        #expect(BinaryResolver.check(script, account: who) == .failure(.cliUnsafe))
        chmod(script, 0o755)
        chmod(bin, 0o777)
        #expect(BinaryResolver.check(script, account: who) == .failure(.cliUnsafe))
        chmod(bin, 0o755)
        #expect(BinaryResolver.resolve("missing-cli", searchPath: [bin], account: who) == .failure(.cliMissing))
        #expect(BinaryResolver.resolve("../claude", searchPath: [bin], account: who) == .failure(.cliMissing))
    }

    @Test func parsesTheLoginShellPath() {
        let output = "Last login: …\nsome banner\n\(LoginShellPath.marker)/Users/example/.local/bin:/opt/homebrew/bin:relative:/usr/bin\n"
        #expect(LoginShellPath.parse(output) == ["/Users/example/.local/bin", "/opt/homebrew/bin", "/usr/bin"])
        #expect(LoginShellPath.parse("no marker") == [])
    }
}

@Suite struct FolderPolicyTests {
    @Test func acceptsAProjectFolderInsideHome() throws {
        let home = try makeHome()
        try makeDirectory(home + "/Developer/sample-site")
        let folder = try FolderPolicy.verify(home + "/Developer/./sample-site/../sample-site", home: home).get()
        #expect(folder.path == home + "/Developer/sample-site")
        var info = stat()
        #expect(stat(folder.path, &info) == 0 && UInt64(info.st_ino) == folder.inode)
    }

    @Test func refusesRootHomeLibraryDotFoldersAndAppRoots() throws {
        let home = try makeHome()
        let refused = [home + "/Library/Mail", home + "/.ssh", home + "/.counterphase/runs", home + "/.claude",
                       home + "/Documents/Counterphase/Agents", home + "/Library"]
        for path in refused { try makeDirectory(path) }
        #expect(FolderPolicy.verify("/", home: home) == .failure(.folderRefused))
        #expect(FolderPolicy.verify(home, home: home) == .failure(.folderRefused))
        #expect(FolderPolicy.verify(home + "/", home: home) == .failure(.folderRefused))
        #expect(FolderPolicy.verify("/usr/bin", home: home) == .failure(.folderRefused))
        #expect(FolderPolicy.verify(NSTemporaryDirectory(), home: home) == .failure(.folderRefused))
        for path in refused { #expect(FolderPolicy.verify(path, home: home) == .failure(.folderRefused), "\(path)") }
        // Same folders reached by a different case.
        #expect(FolderPolicy.verify(home + "/library/mail", home: home) == .failure(.folderRefused))
        #expect(FolderPolicy.verify(home + "/documents/counterphase/agents", home: home) == .failure(.folderRefused))
    }

    @Test func refusesBadText() throws {
        let home = try makeHome()
        #expect(FolderPolicy.verify("Developer/site", home: home) == .failure(.badFolder))
        #expect(FolderPolicy.verify(home + "/Developer/a\u{0}b", home: home) == .failure(.badFolder))
        #expect(FolderPolicy.verify(home + "/Developer/a\nb", home: home) == .failure(.badFolder))
        #expect(FolderPolicy.verify(home + "/Developer/\u{202E}gpj", home: home) == .failure(.badFolder))
        #expect(FolderPolicy.verify(home + "/does-not-exist", home: home) == .failure(.badFolder))
        try "x".write(toFile: home + "/file.txt", atomically: true, encoding: .utf8)
        #expect(FolderPolicy.verify(home + "/file.txt", home: home) == .failure(.badFolder))
    }

    @Test func symlinkEscapesAreRefused() throws {
        let home = try makeHome()
        let outside = try makeHome("outside")
        try makeDirectory(home + "/Developer")
        try makeDirectory(home + "/.ssh")
        try FileManager.default.createSymbolicLink(atPath: home + "/Developer/escape", withDestinationPath: outside)
        try FileManager.default.createSymbolicLink(atPath: home + "/Developer/keys", withDestinationPath: home + "/.ssh")
        try FileManager.default.createSymbolicLink(atPath: home + "/Developer/root", withDestinationPath: "/")
        #expect(FolderPolicy.verify(home + "/Developer/escape", home: home) == .failure(.folderRefused))
        #expect(FolderPolicy.verify(home + "/Developer/keys", home: home) == .failure(.folderRefused))
        #expect(FolderPolicy.verify(home + "/Developer/root", home: home) == .failure(.folderRefused))
    }

    @Test func spawnTimeCheckCatchesAReplacedFolder() throws {
        let home = try makeHome()
        let path = home + "/Developer/sample-site"
        try makeDirectory(path)
        let folder = try FolderPolicy.verify(path, home: home).get()
        let fd = try FolderPolicy.openVerified(folder).get()
        close(fd)
        // Same path, different directory (dev/ino mismatch).
        try FileManager.default.moveItem(atPath: path, toPath: home + "/Developer/moved")
        try makeDirectory(path)
        #expect(FolderPolicy.openVerified(folder) == .failure(.folderChanged))
        // Same path, now a symlink to the original directory: O_NOFOLLOW refuses it.
        try FileManager.default.removeItem(atPath: path)
        try FileManager.default.createSymbolicLink(atPath: path, withDestinationPath: home + "/Developer/moved")
        #expect(FolderPolicy.openVerified(folder) == .failure(.folderChanged))
        // Gone.
        try FileManager.default.removeItem(atPath: path)
        #expect(FolderPolicy.openVerified(folder) == .failure(.folderChanged))
        // A forged record with the right inode but a different path.
        let moved = try FolderPolicy.verify(home + "/Developer/moved", home: home).get()
        #expect(FolderPolicy.openVerified(VerifiedFolder(path: moved.path, device: moved.device, inode: moved.inode &+ 1)) == .failure(.folderChanged))
        #expect(try FolderPolicy.openVerified(moved).get() >= 0)
    }
}
