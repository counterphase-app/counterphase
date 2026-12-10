// The runner-owned store, grants and ledger (invariants 4, 8), the grant dialog's text and rate limit (invariant 9),
// resume.command (invariant 13) and the code-signing requirements (invariant 2).

import Darwin
import Foundation
import Testing
@testable import CounterphaseRunnerKit

private func store(_ home: String) throws -> RunnerStore {
    try makeDirectory(home + "/Library/Application Support")
    return try RunnerStore.prepare(at: RunnerStore.defaultDirectory(account: account(home: home), debug: false))
}

private func mode(_ path: String) -> mode_t {
    var info = stat()
    _ = lstat(path, &info)
    return info.st_mode
}

@Suite struct RunnerStoreTests {
    @Test func liveInARunnerOwnedPrivateDirectory() throws {
        let home = try makeHome()
        let who = account(home: home)
        #expect(RunnerStore.defaultDirectory(account: who, debug: false) == home + "/Library/Application Support/dev.mpuricelli.counterphase.runner")
        #expect(RunnerStore.defaultDirectory(account: who, debug: true) == home + "/Library/Application Support/dev.mpuricelli.counterphase.runner-Debug")
        for debug in [false, true] {
            let directory = RunnerStore.defaultDirectory(account: who, debug: debug)
            #expect(!PathTools.isInside(directory, home + "/.counterphase"))
            #expect(!PathTools.isInside(directory, home + "/Documents/Counterphase"))
            #expect(!PathTools.isInside(directory, home + "/Library/Containers"))
        }
        let runner = try store(home)
        #expect(mode(runner.directory) & 0o777 == 0o700)
        // A loosened directory is tightened again.
        chmod(runner.directory, 0o755)
        _ = try RunnerStore.prepare(at: runner.directory)
        #expect(mode(runner.directory) & 0o777 == 0o700)
        let runs = try runner.privateSubdirectory(["runs", "abc"])
        #expect(mode(runs) & 0o777 == 0o700)
        #expect(throws: RunProblem.storeFailed) { try runner.privateSubdirectory(["..", "x"]) }
    }

    @Test func refusesASymlinkedStoreDirectory() throws {
        let home = try makeHome()
        let elsewhere = try makeHome("elsewhere")
        try makeDirectory(home + "/Library/Application Support")
        let path = RunnerStore.defaultDirectory(account: account(home: home), debug: false)
        try FileManager.default.createSymbolicLink(atPath: path, withDestinationPath: elsewhere)
        #expect(throws: RunProblem.storeFailed) { try RunnerStore.prepare(at: path) }
    }

    @Test func revokeAllClearsEveryAgentGrantForRemovedFolder() throws {
        let home = try makeHome()
        try makeDirectory(home + "/Developer/alpha")
        try makeDirectory(home + "/Developer/beta")
        let alpha = try FolderPolicy.verify(home + "/Developer/alpha", home: home).get()
        let beta = try FolderPolicy.verify(home + "/Developer/beta", home: home).get()
        let runner = try store(home)
        let grants = try ApprovedFolders(store: runner)
        try grants.grant(agent: .claudeCode, folder: alpha, level: .canEdit)
        try grants.grant(agent: .codex, folder: alpha, level: .lookOnly)
        try grants.grant(agent: .claudeCode, folder: beta, level: .canEdit)
        try grants.removeAll(path: alpha.path)
        #expect(grants.level(agent: .claudeCode, folder: alpha) == nil)
        #expect(grants.level(agent: .codex, folder: alpha) == nil)
        #expect(grants.level(agent: .claudeCode, folder: beta) == .canEdit)
        let reloaded = try ApprovedFolders(store: runner)
        #expect(reloaded.level(agent: .claudeCode, folder: alpha) == nil)
        #expect(reloaded.level(agent: .claudeCode, folder: beta) == .canEdit)
    }

    @Test func grantsPersistAndLookOnlyNeverAuthorisesEdits() throws {
        let home = try makeHome()
        try makeDirectory(home + "/Developer/sample-site")
        let folder = try FolderPolicy.verify(home + "/Developer/sample-site", home: home).get()
        let runner = try store(home)
        let grants = try ApprovedFolders(store: runner)
        #expect(grants.level(agent: .claudeCode, folder: folder) == nil)
        #expect(!grants.authorises(agent: .claudeCode, folder: folder, mode: .readOnly))
        try grants.grant(agent: .claudeCode, folder: folder, level: .lookOnly)

        let reloaded = try ApprovedFolders(store: runner)
        #expect(reloaded.level(agent: .claudeCode, folder: folder) == .lookOnly)
        #expect(reloaded.authorises(agent: .claudeCode, folder: folder, mode: .readOnly))
        #expect(reloaded.authorises(agent: .claudeCode, folder: folder, mode: .proposeOnly))
        #expect(!reloaded.authorises(agent: .claudeCode, folder: folder, mode: .full))
        // Per agent.
        #expect(!reloaded.authorises(agent: .codex, folder: folder, mode: .readOnly))
        // Per directory identity: same path, other inode, no grant.
        #expect(!reloaded.authorises(agent: .claudeCode, folder: VerifiedFolder(path: folder.path, device: folder.device, inode: folder.inode &+ 1), mode: .readOnly))

        try reloaded.grant(agent: .claudeCode, folder: folder, level: .canEdit)
        #expect(try ApprovedFolders(store: runner).authorises(agent: .claudeCode, folder: folder, mode: .full))
        #expect(try ApprovedFolders(store: runner).grants.count == 1)
        try reloaded.remove(agent: .claudeCode, path: folder.path)
        #expect(try ApprovedFolders(store: runner).grants.isEmpty)
        #expect(mode(runner.path(ApprovedFolders.fileName)) & 0o777 == 0o600)

        #expect(GrantLevel.lookOnly.authorises(.readOnly) && GrantLevel.lookOnly.authorises(.proposeOnly) && !GrantLevel.lookOnly.authorises(.full))
        #expect(RunMode.allCases.allSatisfy { GrantLevel.canEdit.authorises($0) })
    }

    @Test func ledgerHoldsTheOnlySessionIds() throws {
        let home = try makeHome()
        try makeDirectory(home + "/Developer/sample-site")
        let folder = try FolderPolicy.verify(home + "/Developer/sample-site", home: home).get()
        let runner = try store(home)
        let ledger = try RunLedger(store: runner)
        let first = UUID(), second = UUID()
        try ledger.record(LedgerEntry(run: first, agent: .codex, folder: folder, mode: .readOnly, binary: "/opt/example/codex", session: nil, started: Date()))
        #expect(throws: RunProblem.duplicateRun) {
            try ledger.record(LedgerEntry(run: first, agent: .codex, folder: folder, mode: .readOnly, binary: "/opt/example/codex", session: nil, started: Date()))
        }
        #expect(throws: RunProblem.noSession) { try ledger.resumeTarget(previous: first).get() }
        #expect(throws: RunProblem.badSession) { try ledger.setSession(first, "not-a-uuid; rm -rf ~") }
        try ledger.setSession(first, "0199A213-81C0-7800-8AA1-BBAB2A035A53")
        try ledger.finish(first, outcome: .done)
        let reloaded = try RunLedger(store: runner)
        let target = try reloaded.resumeTarget(previous: first).get()
        #expect(target.agent == .codex && target.folder == folder && target.session == "0199a213-81c0-7800-8aa1-bbab2a035a53")
        #expect(reloaded.entry(first)?.outcome == .done)
        #expect(throws: RunProblem.unknownRun) { try reloaded.resumeTarget(previous: second).get() }
    }
}

@Suite struct GrantDialogTests {
    private let folder = VerifiedFolder(path: "/Users/example/Developer/sample-site", device: 1, inode: 2)
    private let binary = ResolvedBinary(path: "/Users/example/.local/share/claude/versions/9.9.9", device: 1, inode: 3)

    @Test func showsOnlyVerifiedValuesAndDefaultsToDontAllow() {
        let text = GrantDialogText.make(agent: .claudeCode, folder: folder, binary: binary)
        #expect(text.defaultButton == "Don't allow")
        #expect(text.alternateButton == "Look only" && text.otherButton == "Can edit")
        #expect(text.header == "Let Claude Code work in this folder from Counterphase?")
        #expect(text.message.contains("Folder: /Users/example/Developer/sample-site"))
        #expect(text.message.contains("Program: /Users/example/.local/share/claude/versions/9.9.9"))
        #expect(GrantDialogText.make(agent: .codex, folder: folder, binary: binary).header.contains("Codex"))
    }

    @Test func isRateLimited() {
        var limiter = GrantRateLimiter()
        let start = Date(timeIntervalSince1970: 1_800_000_000)
        let other = VerifiedFolder(path: "/Users/example/Developer/other", device: 1, inode: 9)
        let shown1 = limiter.begin(agent: .claudeCode, folder: folder, now: start)
        #expect(shown1)
        // One at a time.
        let shown2 = limiter.begin(agent: .codex, folder: other, now: start.addingTimeInterval(30))
        #expect(!shown2)
        limiter.end(agent: .claudeCode, folder: folder, answer: .deny, now: start.addingTimeInterval(1))
        // Not straight after another dialog.
        let shown3 = limiter.begin(agent: .codex, folder: other, now: start.addingTimeInterval(5))
        #expect(!shown3)
        // A denied folder is not asked about again for ten minutes.
        let shown4 = limiter.begin(agent: .claudeCode, folder: folder, now: start.addingTimeInterval(60))
        #expect(!shown4)
        var now = start.addingTimeInterval(20)
        for _ in 0..<4 {
            let shown5 = limiter.begin(agent: .codex, folder: other, now: now)
            #expect(shown5)
            limiter.end(agent: .codex, folder: other, answer: .grant(.lookOnly), now: now)
            now = now.addingTimeInterval(15)
        }
        // Five in the window: the sixth waits.
        let shown6 = limiter.begin(agent: .codex, folder: other, now: now)
        #expect(!shown6)
        let shown7 = limiter.begin(agent: .claudeCode, folder: folder, now: start.addingTimeInterval(700))
        #expect(shown7)
    }
}

@Suite struct ResumeScriptTests {
    private let session = "3F2C1A9E-0000-4000-8000-000000000001"

    @Test func quotesEverything() throws {
        #expect(ResumeScript.shellQuote("it's") == "'it'\\''s'")
        #expect(ResumeScript.shellQuote("$(rm -rf ~)") == "'$(rm -rf ~)'")
        let text = try ResumeScript.contents(agent: .claudeCode, binary: "/Users/example/.local/bin/claude", folder: "/Users/example/Dev/it's $HOME `x`", session: session)
        #expect(text == """
        #!/bin/sh
        cd -- '/Users/example/Dev/it'\\''s $HOME `x`' || exit 1
        exec '/Users/example/.local/bin/claude' --resume '3f2c1a9e-0000-4000-8000-000000000001'

        """)
        let codex = try ResumeScript.contents(agent: .codex, binary: "/opt/example/bin/codex", folder: "/Users/example/Dev/site", session: session)
        #expect(codex.hasSuffix("exec '/opt/example/bin/codex' resume '3f2c1a9e-0000-4000-8000-000000000001'\n"))
    }

    @Test func refusesControlCharactersAndOddSessions() {
        #expect(throws: RunProblem.badFolder) { try ResumeScript.contents(agent: .claudeCode, binary: "/bin/echo", folder: "/Users/example/a\nrm -rf ~", session: session) }
        #expect(throws: RunProblem.badFolder) { try ResumeScript.contents(agent: .claudeCode, binary: "/bin/echo", folder: "/Users/example/a\u{1B}[2J", session: session) }
        #expect(throws: RunProblem.badFolder) { try ResumeScript.contents(agent: .claudeCode, binary: "/bin/echo", folder: "relative", session: session) }
        #expect(throws: RunProblem.cliUnsafe) { try ResumeScript.contents(agent: .claudeCode, binary: "/bin/ec\rho", folder: "/Users/example/a", session: session) }
        for bad in ["x", "'; rm -rf ~; '", session + " ", "--dangerously-skip-permissions", "3f2c1a9e_0000_4000_8000_000000000001"] {
            #expect(throws: RunProblem.badSession) { try ResumeScript.contents(agent: .codex, binary: "/bin/echo", folder: "/Users/example/a", session: bad) }
        }
    }

    @Test func writesAFreshPrivateExecutableThatRunsAsQuoted() throws {
        let home = try makeHome()
        let folder = home + "/Developer/it's a $(test)"
        try makeDirectory(folder)
        let directory = try store(home).privateSubdirectory(["runs", "one"])
        // A planted symlink at the script's name is replaced, never followed.
        let victim = home + "/victim.txt"
        try "keep".write(toFile: victim, atomically: true, encoding: .utf8)
        try FileManager.default.createSymbolicLink(atPath: directory + "/resume.command", withDestinationPath: victim)

        let path = try ResumeScript.write(agent: .claudeCode, binary: "/bin/echo", folder: folder, session: session, into: directory)
        #expect(path == directory + "/resume.command")
        #expect(mode(path) & S_IFMT == S_IFREG)
        #expect(mode(path) & 0o777 == 0o700)
        #expect(try String(contentsOfFile: victim, encoding: .utf8) == "keep")

        let output = try Spawner.capture(executable: "/bin/sh", arguments: ["sh", "-c", "\"$0\"; pwd -P", path], environment: ["PATH": "/usr/bin:/bin"],
                                         directory: nil, timeout: 10, limit: 4096)
        let lines = String(decoding: output, as: UTF8.self).split(separator: "\n").map(String.init)
        #expect(lines.first == "--resume 3f2c1a9e-0000-4000-8000-000000000001")
        // Written again: still a fresh file.
        _ = try ResumeScript.write(agent: .codex, binary: "/bin/echo", folder: folder, session: session, into: directory)
        #expect(try String(contentsOfFile: path, encoding: .utf8).contains("resume '3f2c1a9e"))
    }
}

@Suite struct SigningRequirementTests {
    @Test func requirementsCompileAndPinTeamAndIdentifier() {
        for configuration in [RunnerConfiguration.release, .debug] {
            #expect(configuration.requirementCompiles)
            #expect(configuration.codeSigningRequirement.contains("identifier \"dev.mpuricelli.counterphase\""))
            #expect(configuration.codeSigningRequirement.contains("certificate leaf[subject.OU] = \"J5JYPLBT6Z\""))
            #expect(configuration.codeSigningRequirement.contains("anchor apple generic"))
        }
        // Only Release demands Developer ID.
        #expect(RunnerConfiguration.release.codeSigningRequirement.contains("1.2.840.113635.100.6.1.13"))
        #expect(!RunnerConfiguration.debug.codeSigningRequirement.contains("1.2.840.113635.100.6.1.13"))
        #expect(RunnerStore.directoryName(debug: true) != RunnerStore.directoryName(debug: false))
    }
}
