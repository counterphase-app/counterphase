// S8 tests (5 December 2026): legacy personal-agent drop folder uses bounded enumeration and no-follow regular-file
// reading (PushInboxEngine.readBounded), rejecting symlinks and oversized files. Synthetic data only.

import CounterphaseCore
import CounterphaseStore
import Foundation
import Testing
@testable import CounterphaseUI

@Suite struct PersonalAgentIngestSafeReadTests {
    static let now = Date(timeIntervalSince1970: 1_780_000_000)

    static func validPostJSON(id: String) -> Data {
        let iso = AgentPostDates.iso(now.addingTimeInterval(-60))
        let obj: [String: Any] = ["schema": "counterphase.post/1", "agent": "scout", "id": id, "kind": "brief",
                                  "title": "Synthetic update", "ts": iso]
        return try! JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys])
    }

    @Test func refusesSymlinksAndOversizedFilesWhileImportingValidRegularFiles() throws {
        let fm = FileManager.default
        let dir = fm.temporaryDirectory.appendingPathComponent("counterphase-s8-\(UUID().uuidString)", isDirectory: true)
        defer { try? fm.removeItem(at: dir) }
        let postsDir = dir.appendingPathComponent("posts", isDirectory: true)
        let agentDir = postsDir.appendingPathComponent("scout", isDirectory: true)
        let outsideDir = dir.appendingPathComponent("outside", isDirectory: true)
        try fm.createDirectory(at: agentDir, withIntermediateDirectories: true)
        try fm.createDirectory(at: outsideDir, withIntermediateDirectories: true)

        // Regular valid post
        let validURL = agentDir.appendingPathComponent("01-valid.json")
        try Self.validPostJSON(id: "post-valid").write(to: validURL)

        // Symlink to a valid JSON file outside the drop folder — must be refused without following.
        let secretTarget = outsideDir.appendingPathComponent("secret.json")
        try Self.validPostJSON(id: "post-secret").write(to: secretTarget)
        let symlinkURL = agentDir.appendingPathComponent("02-link.json")
        try fm.createSymbolicLink(at: symlinkURL, withDestinationURL: secretTarget)

        // Oversized regular file (> 64 KB) — must be refused.
        let hugeURL = agentDir.appendingPathComponent("03-huge.json")
        try Data(repeating: 0x20, count: AgentPostLimits.maxBytes + 512).write(to: hugeURL)

        // Symlinked agent folder — must be skipped entirely.
        let linkedAgent = postsDir.appendingPathComponent("evil", isDirectory: false)
        try fm.createSymbolicLink(at: linkedAgent, withDestinationURL: outsideDir)

        let store = try CounterphaseStore.inMemory()
        let agent = PersonalAgent(id: "scout", name: "Scout", unsignedAllowed: true, created: Self.now)
        try store.savePersonalAgent(agent)

        let report = PersonalAgentIngest.scan(root: postsDir, store: store, agents: [agent], key: { _ in nil },
                                              now: Self.now, calendar: Calendar(identifier: .gregorian))
        #expect(report.ok)
        #expect(report.accepted == 1, "only the valid regular file should be accepted")
        #expect(report.rejected == 2, "symlink and oversized file must be rejected")
        #expect(report.pending.isEmpty, "symlinked agent directory must be ignored")
        #expect(try store.agentPost(agent: "scout", id: "post-valid")?.status == .accepted)
        #expect(try store.agentPost(agent: "scout", id: "post-secret") == nil, "symlink target must never be read")
        #expect(try store.agentPost(agent: "scout", id: "file:02-link.json")?.status == .rejected)
        #expect(try store.agentPost(agent: "scout", id: "file:03-huge.json")?.status == .rejected)
    }

    @Test func postFilesCapsEnumeration() throws {
        let fm = FileManager.default
        let dir = fm.temporaryDirectory.appendingPathComponent("counterphase-s8-cap-\(UUID().uuidString)", isDirectory: true)
        defer { try? fm.removeItem(at: dir) }
        try fm.createDirectory(at: dir, withIntermediateDirectories: true)
        for i in 0..<25 {
            try Data("{}".utf8).write(to: dir.appendingPathComponent(String(format: "%02d.json", i)))
        }
        let limited = PersonalAgentIngest.postFiles(dir, limit: 5, maxListed: 10)
        #expect(limited.count == 5)
    }
}
