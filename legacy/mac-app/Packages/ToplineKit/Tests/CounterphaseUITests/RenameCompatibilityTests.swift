// Antiphase → Counterphase, phase 1 (2 December 2026): the old names that must stay readable.
// docs/rename-counterphase.md lists them.

import Foundation
import Testing
import CounterphaseConfig
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseUI

private let now = Date(timeIntervalSince1970: 1_796_205_600)   // 2 December 2026, 10:00 UTC
private let key = String(repeating: "cd", count: 32)
private let utc: Calendar = {
    var c = Calendar(identifier: .gregorian)
    c.timeZone = TimeZone(identifier: "UTC")!
    return c
}()

private func tempDir(_ name: String) throws -> URL {
    let url = FileManager.default.temporaryDirectory.appending(path: "rename-\(name)-\(UUID().uuidString)", directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    return url
}

private func bytes(_ obj: [String: Any]) -> Data { try! JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys]) }

private func post(_ id: String, schema: String) -> [String: Any] {
    ["schema": schema, "agent": "hermes", "id": id, "kind": "brief", "title": "Two messages need a reply",
     "ts": AgentPostDates.iso(now.addingTimeInterval(-600))]
}

@Suite struct PostFormatAliasTests {
    @Test func theOldFormatIdIsAcceptedAndReadAsTheNewOne() throws {
        #expect(AgentPost.schemaID == "counterphase.post/1")
        guard case .success(let p) = AgentPostValidator.validate(bytes(post("p1", schema: "antiphase.post/1"))) else {
            Issue.record("antiphase.post/1 was rejected"); return
        }
        #expect(p.schema == AgentPost.schemaID)
        guard case .success(let q) = AgentPostValidator.validate(bytes(post("p2", schema: "counterphase.post/1"))) else {
            Issue.record("counterphase.post/1 was rejected"); return
        }
        #expect(q.schema == AgentPost.schemaID)
    }

    @Test func otherFormatIdsAreStillRejected() {
        for schema in ["counterphase.post/2", "antiphase.post/2", "topline.post/1", ""] {
            guard case .failure(let r) = AgentPostValidator.validate(bytes(post("p", schema: schema))) else {
                Issue.record("\(schema) was accepted"); continue
            }
            #expect(r.reason == "schema is not counterphase.post/1")
        }
    }

    @Test func aSignedOldFormatPostIsImported() throws {
        let root = try tempDir("posts")
        defer { try? FileManager.default.removeItem(at: root) }
        let store = try CounterphaseStore.inMemory()
        try store.savePersonalAgent(PersonalAgent(id: "hermes", name: "Hermes", created: now))
        let obj = post("old-1", schema: "antiphase.post/1")
        var signed = obj
        signed["sig"] = try AgentPostSignature.sign(bytes(obj), keyHex: key)   // signed over the old id, as an old agent would
        let dir = root.appending(path: "hermes", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        try JSONSerialization.data(withJSONObject: signed, options: [.prettyPrinted]).write(to: dir.appending(path: "old-1.json"))

        let report = PersonalAgentIngest.scan(root: root, store: store, key: { _ in key }, now: now, calendar: utc)
        #expect(report.accepted == 1 && report.rejected == 0)
        #expect(try store.agentPost(agent: "hermes", id: "old-1")?.status == .accepted)
    }

    @Test func receiptsUseTheNewStatusId() {
        #expect(PersonalAgentReceipts.statusSchema == "counterphase.status/1")
    }
}

@Suite struct ConfigPathFallbackTests {
    @Test func anOldConfigFileBecomesTheNewOne() throws {
        let dir = try tempDir("config")
        defer { try? FileManager.default.removeItem(at: dir) }
        let old = "#:schema ./antiphase.schema.json\nschema = 1\n[brief.caps]\nmail = 4\n"
        try old.write(to: dir.appendingPathComponent("antiphase.toml"), atomically: true, encoding: .utf8)
        try "{}".write(to: dir.appendingPathComponent("antiphase.schema.json"), atomically: true, encoding: .utf8)

        let c = ConfigController(folder: dir, palettes: APPalette.configDefaults()) { _ in }
        let state = c.start()
        c.stop()

        #expect(ConfigFiles.config == "counterphase.toml")
        #expect(state.snapshot.values.cap("mail") == 4)   // the old file's settings are in use
        let migrated = try String(contentsOf: dir.appendingPathComponent("counterphase.toml"), encoding: .utf8)
        #expect(migrated == "#:schema ./counterphase.schema.json\nschema = 1\n[brief.caps]\nmail = 4\n")
        let fm = FileManager.default
        #expect(!fm.fileExists(atPath: dir.appendingPathComponent("antiphase.toml").path))
        #expect(!fm.fileExists(atPath: dir.appendingPathComponent("antiphase.schema.json").path))
        #expect(fm.fileExists(atPath: dir.appendingPathComponent("counterphase.schema.json").path))
    }

    @Test func whenBothExistTheNewFileWinsAndNothingIsTouched() throws {
        let dir = try tempDir("config-both")
        defer { try? FileManager.default.removeItem(at: dir) }
        try "[brief.caps]\nmail = 2\n".write(to: dir.appendingPathComponent("antiphase.toml"), atomically: true, encoding: .utf8)
        try "[brief.caps]\nmail = 6\n".write(to: dir.appendingPathComponent("counterphase.toml"), atomically: true, encoding: .utf8)

        #expect(!ConfigController.migrateLegacyConfig(in: dir))
        let c = ConfigController(folder: dir, palettes: APPalette.configDefaults()) { _ in }
        #expect(c.start().snapshot.values.cap("mail") == 6)
        c.stop()
        #expect(try String(contentsOf: dir.appendingPathComponent("antiphase.toml"), encoding: .utf8) == "[brief.caps]\nmail = 2\n")
    }

    @Test func theSuggestedFolderFallsBackToTheOldOne() throws {
        let home = try tempDir("home")
        defer { try? FileManager.default.removeItem(at: home) }
        let fm = FileManager.default
        #expect(ConfigCenter.suggestedFolder(home: home).lastPathComponent == "counterphase")
        try fm.createDirectory(at: home.appendingPathComponent(".config/antiphase"), withIntermediateDirectories: true)
        #expect(ConfigCenter.suggestedFolder(home: home).lastPathComponent == "antiphase")
        try fm.createDirectory(at: home.appendingPathComponent(".config/counterphase"), withIntermediateDirectories: true)
        #expect(ConfigCenter.suggestedFolder(home: home).lastPathComponent == "counterphase")
    }
}

@Suite struct SupportFolderMoveTests {
    @Test func theOldFolderMovesIntoPlaceWithTheStoreRenamed() throws {
        let base = try tempDir("support")
        defer { try? FileManager.default.removeItem(at: base) }
        let fm = FileManager.default
        let old = base.appending(path: "Antiphase", directoryHint: .isDirectory)
        try fm.createDirectory(at: old.appending(path: "Models"), withIntermediateDirectories: true)
        for name in ["antiphase.sqlite", "antiphase.sqlite-wal", "Models/weights.bin"] {
            try Data(name.utf8).write(to: old.appending(path: name))
        }

        let folder = Brand.supportFolder(in: base)
        #expect(folder.lastPathComponent == "Counterphase")
        #expect(!fm.fileExists(atPath: old.path))
        #expect(try Data(contentsOf: folder.appending(path: "counterphase.sqlite")) == Data("antiphase.sqlite".utf8))
        #expect(try Data(contentsOf: folder.appending(path: "counterphase.sqlite-wal")) == Data("antiphase.sqlite-wal".utf8))
        #expect(fm.fileExists(atPath: folder.appending(path: "Models/weights.bin").path))
        #expect(!fm.fileExists(atPath: folder.appending(path: "antiphase.sqlite").path))
    }

    @Test func anExistingNewFolderIsNeverMergedWithTheOldOne() throws {
        let base = try tempDir("support-both")
        defer { try? FileManager.default.removeItem(at: base) }
        let fm = FileManager.default
        for name in ["Antiphase", "Counterphase"] {
            try fm.createDirectory(at: base.appending(path: name), withIntermediateDirectories: true)
        }
        try Data("old".utf8).write(to: base.appending(path: "Antiphase/antiphase.sqlite"))
        let folder = Brand.supportFolder(in: base)
        #expect(fm.fileExists(atPath: base.appending(path: "Antiphase/antiphase.sqlite").path))
        #expect(!fm.fileExists(atPath: folder.appending(path: "counterphase.sqlite").path))
    }
}

@Suite struct PreferenceKeyFallbackTests {
    @Test func theChipHintStaysDoneUnderTheOldKey() throws {
        let suite = "counterphase.tests.nudge.\(UUID().uuidString)"
        defer { UserDefaults().removePersistentDomain(forName: suite) }
        let nudge = DefaultsChipNudge(suite: suite)
        #expect(!nudge.done)
        UserDefaults(suiteName: suite)!.set(true, forKey: "antiphase.brief.chipNudgeDone")
        #expect(nudge.done)
    }

    @Test func aReplyKeptUnderTheOldKeyComesBackAndMovesToTheNewKey() throws {
        let suite = "counterphase.tests.autosave.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let entry = ReplyAutosaveEntry(text: "Kept words", to: ["sender@example.test"], cc: [], bcc: [], subject: "Re: Friday",
                                       mode: .reply, session: nil)
        defaults.set(try JSONEncoder().encode(["7": entry]), forKey: "antiphase.replyAutosave.v1")

        let store = DefaultsReplyAutosave(defaults: defaults)
        #expect(store.load(7) == entry)
        store.save(entry, for: 8)
        #expect(defaults.data(forKey: "antiphase.replyAutosave.v1") == nil)
        #expect(defaults.data(forKey: "counterphase.replyAutosave.v1") != nil)
        #expect(store.load(7) == entry && store.load(8) == entry)
    }
}
