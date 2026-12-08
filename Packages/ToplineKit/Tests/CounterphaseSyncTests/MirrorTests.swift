// SyncMirror (plan §2.4): survives a relaunch and an interrupted write, and keeps out of backups. Invented data only.

import Testing
import Foundation
@testable import CounterphaseSync

func temporaryFolder(_ name: String) -> URL {
    FileManager.default.temporaryDirectory.appendingPathComponent("cp-\(name)-\(UUID().uuidString)", isDirectory: true)
}

@Suite struct MirrorTests {
    @Test func everythingSurvivesARelaunch() async throws {
        let root = temporaryFolder("mirror")
        defer { try? FileManager.default.removeItem(at: root) }
        let ring = SyncKeyring.generate()
        let brief = try Sealer.seal(sampleBrief(), with: ring, at: t0)
        let a = try Sealer.seal(intent(.archive), with: ring, at: t0)
        let odd = try Sealer.seal(ReadingText(id: "a/b c.d", text: "x"), with: ring, at: t0)
        let first = SyncMirror(root: root)
        try await first.write(MirrorEntry(envelope: brief, systemFields: Data([1, 2, 3]), serverModified: t0))
        try await first.write(MirrorEntry(envelope: a, unsent: true))
        try await first.write(MirrorEntry(envelope: odd))

        let second = SyncMirror(root: root)      // a relaunch
        #expect(try await second.entry(.briefSnapshot, id: "current") == MirrorEntry(envelope: brief, systemFields: Data([1, 2, 3]), serverModified: t0))
        #expect(try await second.entry(.actionIntent, id: a.recordID)?.unsent == true)
        #expect(try await second.entry(.readingText, id: "a/b c.d")?.envelope == odd)
        #expect(try await second.all().count == 3)
        #expect(await second.damaged == 0)
        #expect(try await second.newestServerTime(of: [.briefSnapshot]) == t0)
    }

    @Test func anInterruptedWriteLeavesTheOldRecord() async throws {
        let root = temporaryFolder("mirror")
        defer { try? FileManager.default.removeItem(at: root) }
        let ring = SyncKeyring.generate()
        let old = try Sealer.seal(sampleBrief(greeting: "Old"), with: ring, at: t0)
        let mirror = SyncMirror(root: root)
        try await mirror.write(MirrorEntry(envelope: old))
        // A crash mid-write leaves a half-written temporary file beside the record; the record itself is untouched.
        let dir = root.appendingPathComponent("brief")
        let half = try Sealer.encoder().encode(MirrorEntry(envelope: try Sealer.seal(sampleBrief(greeting: "New"), with: ring)))
        try half.prefix(half.count / 2).write(to: dir.appendingPathComponent("current.json" + AtomicFile.marker + "crashed"))

        let after = SyncMirror(root: root)
        let entry = try #require(try await after.entry(.briefSnapshot, id: "current"))
        #expect(try Sealer.open(entry.envelope, as: BriefSnapshot.self, with: ring).greeting == "Old")
        #expect(await after.damaged == 0)
        let left = try FileManager.default.contentsOfDirectory(atPath: dir.path)
        #expect(left == ["current.json"])        // the temporary file was cleared
    }

    @Test func aDamagedFileIsRemovedAndCounted() async throws {
        let root = temporaryFolder("mirror")
        defer { try? FileManager.default.removeItem(at: root) }
        let ring = SyncKeyring.generate()
        let mirror = SyncMirror(root: root)
        try await mirror.write(MirrorEntry(envelope: try Sealer.seal(sampleBrief(), with: ring)))
        try Data("{\"half".utf8).write(to: root.appendingPathComponent("brief/broken.json"))
        let after = SyncMirror(root: root)
        #expect(try await after.list(.briefSnapshot).count == 1)
        #expect(await after.damaged == 1)
    }

    @Test func aFailedWriteChangesNothing() async throws {
        let root = temporaryFolder("mirror")
        defer { try? FileManager.default.removeItem(at: root) }
        let ring = SyncKeyring.generate()
        let mirror = SyncMirror(root: root)
        let old = try Sealer.seal(sampleBrief(greeting: "Old"), with: ring, at: t0)
        try await mirror.write(MirrorEntry(envelope: old))
        await mirror.failWrites(1)
        await #expect(throws: (any Error).self) {
            try await mirror.write(MirrorEntry(envelope: try Sealer.seal(sampleBrief(greeting: "New"), with: ring, at: t0)))
        }
        #expect(try await SyncMirror(root: root).entry(.briefSnapshot, id: "current")?.envelope == old)
        #expect(try await mirror.entry(.briefSnapshot, id: "current")?.envelope == old)
    }

    @Test func theMirrorStaysOutOfBackupsAndErasesCleanly() async throws {
        let root = temporaryFolder("mirror")
        defer { try? FileManager.default.removeItem(at: root) }
        let mirror = SyncMirror(root: root)
        try await mirror.write(MirrorEntry(envelope: try Sealer.seal(sampleBrief(), with: SyncKeyring.generate())))
        #expect(try root.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup == true)
        try await mirror.removeAll()
        #expect(!FileManager.default.fileExists(atPath: root.path))
        #expect(try await mirror.all().isEmpty)
    }
}
