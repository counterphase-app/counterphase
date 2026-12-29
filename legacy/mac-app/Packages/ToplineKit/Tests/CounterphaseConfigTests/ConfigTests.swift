import Foundation
import Testing
@testable import CounterphaseConfig
import CounterphaseCore

/// Invented palette defaults; the app supplies the real ones (tested in CounterphaseUITests).
let samplePalettes: PaletteDefaults = Dictionary(uniqueKeysWithValues: ConfigCatalogue.palettes.enumerated().map { n, p in
    (p, Dictionary(uniqueKeysWithValues: ConfigCatalogue.tokens.enumerated().map { k, t in (t, UInt32(0x101010 * (n + 1) + k)) }))
})

@Suite struct ConfigValidationTests {
    @Test func emptyFileEqualsTheBuiltInConfig() throws {
        for text in ["", "schema = 1\n", ConfigGenerator.starter, ConfigGenerator.defaultsTOML(palettes: samplePalettes)] {
            let ev = ConfigValidator.evaluate(text)
            #expect(ev.issues.isEmpty)
            #expect(ev.snapshot?.values == ConfigValues.defaults)
            #expect(ev.snapshot?.isCustom == false)
        }
        // The defaults are the code constants: golden parity holds when nothing is set.
        #expect(ConfigValues.defaults.freshness == FreshnessWindows.standard)
        #expect(FreshnessWindows.standard.new == Freshness.newWindow)
        #expect(FreshnessWindows.standard.recent == Freshness.recentWindow)
        #expect(ConfigValues.defaults.briefCaps == BriefPicks.caps)
    }

    @Test func defaultsWrittenLiveLoadBackToTheDefaults() {
        let ev = ConfigValidator.evaluate(ConfigGenerator.defaultsTOML(palettes: samplePalettes, commented: false))
        #expect(ev.errors.isEmpty, "\(ev.errors)")
        #expect(ev.snapshot?.values == ConfigValues.defaults)
        // Every catalogue key except Settings-backed choices and colours is written live.
        let live = ConfigCatalogue.settings.filter { !$0.followsSettings && $0.kind != .colour }.map(\.key)
        #expect(ev.snapshot?.setKeys == Set(live))
    }

    @Test func readsEveryV1aSection() throws {
        let ev = ConfigValidator.evaluate("""
            schema = 1
            [theme]
            appearance = "dark"
            dark_style = "graphite"
            text_scale = 1.1
            density = "compact"
            [theme.tokens.graphite]
            background = "#25282F"
            voice = "#bba4ff"
            [sections.mail_new]
            title = "Matters now"
            [brief.caps]
            mail = 5
            events = 1
            [freshness]
            new_hours = 24
            recent_days = 10
            [you]
            languages = ["en", "fr", "pt-BR"]
            interests = ["ceramics", "ceramics", "home finance"]
            writers = ["Example Writer", "newsletter@example.org"]
            """)
        #expect(ev.errors.isEmpty, "\(ev.errors)")
        let v = try #require(ev.snapshot).values
        #expect(v.appearance == "dark")
        #expect(v.darkStyle == "graphite")
        #expect(v.textScale == 1.1)
        #expect(v.density == .compact)
        #expect(v.tokens(for: "graphite") == ["background": 0x25282F, "voice": 0xBBA4FF])
        #expect(v.tokens(for: "light").isEmpty)
        #expect(v.section(.mailNew) == SectionText(title: "Matters now", subtitle: SectionID.mailNew.builtIn.subtitle))
        #expect(v.section(.briefToday) == SectionID.briefToday.builtIn)
        #expect(v.cap("mail") == 5 && v.cap("events") == 1 && v.cap("reminders") == 3)
        #expect(v.freshness == FreshnessWindows(new: 24 * 3600, recent: 10 * 86400, todo: 30 * 86400, overdue: 14 * 86400))
        #expect(v.languages == ["en", "fr", "pt-BR"])
        #expect(v.interests == ["ceramics", "home finance"])
        #expect(v.writers == ["Example Writer", "newsletter@example.org"])
        #expect(ev.snapshot?.isSet("theme.tokens.graphite.voice") == true)
        #expect(ev.snapshot?.isSet("theme.tokens.graphite.card") == false)
    }

    func errors(_ text: String) -> [ConfigIssue] { ConfigValidator.evaluate(text).errors }

    @Test func unknownKeysSuggestTheNearestName() throws {
        let e = errors("[theme]\napearance = \"dark\"\n")
        #expect(e.count == 1)
        #expect(e[0].key == "theme.apearance")
        #expect(e[0].message.contains("Did you mean 'appearance'?"))
        #expect(e[0].line == 2 && e[0].column == 1)

        let top = errors("[freshnes]\nnew_hours = 2\n")
        #expect(top.first?.message.contains("'freshness'") == true)

        let choice = errors("[theme]\ndark_style = \"grafite\"\n")
        #expect(choice.first?.message.contains("Did you mean \"graphite\"?") == true)
        #expect(choice.first?.column == 14)
    }

    @Test func typesRangesAndSchema() {
        #expect(errors("schema = 2").first?.message.contains("schema 1") == true)
        #expect(errors("[brief.caps]\nmail = \"3\"").first?.message.contains("expected an integer, found string") == true)
        #expect(errors("[brief.caps]\nmail = 11").first?.message.contains("outside 0–10") == true)
        #expect(errors("[theme]\ntext_scale = 3").first?.message.contains("outside") == true)
        #expect(errors("[theme]\ntext_scale = 1").isEmpty)   // an integer is a number
        #expect(errors("[theme.tokens.light]\nvoice = \"violet\"").first?.message.contains("#rrggbb") == true)
        #expect(errors("[theme.tokens.neon]\nvoice = \"#ffffff\"").first?.message.contains("unknown key") == true)
        #expect(errors("[sections.mail_new]\ntitle = \"\"").first?.message.contains("empty") == true)
        #expect(errors("[sections.mail_new]\ntitle = \"" + String(repeating: "x", count: 61) + "\"").count == 1)
        #expect(errors("[you]\nlanguages = [\"English\"]").first?.message.contains("language code") == true)
        #expect(errors("[you]\ninterests = [1]").first?.message.contains("string") == true)
        #expect(errors("theme = 1").first?.message.contains("expected a table") == true)
    }

    @Test func relationshipsAreChecked() {
        let e = errors("[freshness]\nnew_hours = 200\nrecent_days = 7\n")
        #expect(e.count == 1)
        #expect(e[0].key == "freshness.new_hours")
        #expect(e[0].line == 2)
        // Raising recent_days makes it valid.
        #expect(errors("[freshness]\nnew_hours = 200\nrecent_days = 9\n").isEmpty)
    }

    @Test func laterSectionsWarnAndRailsAreRejected() {
        let ev = ConfigValidator.evaluate("""
            [[rules]]
            name = "family"
            when = { sender_domain = ["example.family"] }
            then = "boost"
            [prompts.summary]
            instructions = '''
            Start with what changed.
            '''
            """)
        #expect(ev.ok)
        #expect(ev.warnings.map(\.key) == ["rules", "prompts"])
        #expect(ev.snapshot?.values == ConfigValues.defaults)

        let rails = errors("[secrets]\nopenai = \"x\"\n[send]\nauto = true\n")
        #expect(rails.count == 2)
        #expect(rails.allSatisfy { $0.message.hasPrefix("not configurable") })
    }

    @Test func syntaxErrorsBecomeIssuesWithPositions() {
        let ev = ConfigValidator.evaluate("schema = 1\n[theme]\ntext_scale = 1.\n")
        #expect(!ev.ok)
        #expect(ev.errors.first?.line == 3)
        #expect(ev.errors.first?.description.hasPrefix("counterphase.toml:3:") == true)
    }

    @Test func revisionIsStableAndContentBased() {
        #expect(ConfigValidator.revision(Data("a".utf8)) == ConfigValidator.revision(Data("a".utf8)))
        #expect(ConfigValidator.revision(Data("a".utf8)) != ConfigValidator.revision(Data("b".utf8)))
        #expect(ConfigValidator.revision(Data()).count == 16)
    }
}

@Suite struct ConfigGeneratorTests {
    @Test func outputIsStable() {
        #expect(ConfigGenerator.defaultsTOML(palettes: samplePalettes) == ConfigGenerator.defaultsTOML(palettes: samplePalettes))
        #expect(ConfigGenerator.schemaJSON() == ConfigGenerator.schemaJSON())
        #expect(ConfigGenerator.agentsMarkdown() == ConfigGenerator.agentsMarkdown())
    }

    @Test func defaultsListEveryKey() {
        let text = ConfigGenerator.defaultsTOML(palettes: samplePalettes)
        for spec in ConfigCatalogue.settings {
            #expect(text.contains("# " + spec.path.last! + " = "), "missing \(spec.key)")
        }
        #expect(text.contains("[theme.tokens.mocha]"))
        #expect(text.contains("# mail = 3"))
        #expect(text.contains("# new_hours = 48"))
        #expect(text.contains("# title = \"Matters now\""))
    }

    @Test func schemaDescribesTheTree() throws {
        let obj = try JSONSerialization.jsonObject(with: Data(ConfigGenerator.schemaJSON().utf8)) as! [String: Any]
        let props = obj["properties"] as! [String: Any]
        let theme = (props["theme"] as! [String: Any])["properties"] as! [String: Any]
        #expect((theme["appearance"] as! [String: Any])["enum"] as? [String] == ConfigCatalogue.appearances)
        let caps = (((props["brief"] as! [String: Any])["properties"] as! [String: Any])["caps"] as! [String: Any])["properties"] as! [String: Any]
        #expect((caps["mail"] as! [String: Any])["maximum"] as? Int == 10)
        #expect(obj["additionalProperties"] as? Bool == false)
    }

    @Test func agentsGuideNamesTheRails() {
        let md = ConfigGenerator.agentsMarkdown()
        #expect(md.contains("status.json"))
        #expect(md.contains("`freshness.new_hours`"))
        for (name, _) in ConfigCatalogue.notConfigurable { #expect(md.contains("`\(name)`")) }
    }

    @Test func statusIsJSONWithPositions() throws {
        let ev = ConfigValidator.evaluate("[theme]\ndensity = \"tight\"\n")
        let status = ConfigStatus(ok: ev.ok, revision: ev.revision, loadedRevision: "defaults",
                                  checkedAt: Date(timeIntervalSince1970: 0), errors: ev.errors, warnings: ev.warnings)
        let json = ConfigGenerator.statusJSON(status)
        let obj = try JSONSerialization.jsonObject(with: Data(json.utf8)) as! [String: Any]
        #expect(obj["ok"] as? Bool == false)
        #expect(obj["loaded_revision"] as? String == "defaults")
        #expect(obj["checked_at"] as? String == "1970-01-01T00:00:00Z")
        let err = (obj["errors"] as! [[String: Any]])[0]
        #expect(err["line"] as? Int == 2)
        #expect(err["column"] as? Int == 11)
        #expect(err["key"] as? String == "theme.density")
    }
}

@Suite(.serialized) struct ConfigFolderTests {
    func tempDir() throws -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("counterphase-config-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }

    final class Box<T: Sendable>: @unchecked Sendable {
        private let lock = NSLock()
        private var items: [T] = []
        func append(_ t: T) { lock.lock(); items.append(t); lock.unlock() }
        var all: [T] { lock.lock(); defer { lock.unlock() }; return items }
    }

    func wait(_ seconds: Double, until done: () -> Bool) async {
        let end = Date().addingTimeInterval(seconds)
        while !done() && Date() < end { try? await Task.sleep(for: .milliseconds(20)) }
    }

    @Test func startWritesStarterAndGeneratedFilesButNeverRewritesTheUsersFile() throws {
        let dir = try tempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let c = ConfigController(folder: dir, palettes: samplePalettes) { _ in }
        let state = c.start()
        c.stop()
        for name in [ConfigFiles.config] + ConfigFiles.generated {
            #expect(FileManager.default.fileExists(atPath: dir.appendingPathComponent(name).path), "\(name)")
        }
        let starter = try String(contentsOf: dir.appendingPathComponent(ConfigFiles.config), encoding: .utf8)
        #expect(starter == ConfigGenerator.starter)
        #expect(state.status.ok)
        #expect(state.snapshot.values == .defaults)

        // An existing file is left exactly as it is.
        let mine = "# mine\n[brief.caps]\nmail = 4\n"
        try mine.write(to: dir.appendingPathComponent(ConfigFiles.config), atomically: true, encoding: .utf8)
        let c2 = ConfigController(folder: dir, palettes: samplePalettes) { _ in }
        #expect(c2.start().snapshot.values.cap("mail") == 4)
        c2.stop()
        #expect(try String(contentsOf: dir.appendingPathComponent(ConfigFiles.config), encoding: .utf8) == mine)
    }

    @Test func aBadSaveKeepsTheLastGoodSnapshot() async throws {
        let dir = try tempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let file = dir.appendingPathComponent(ConfigFiles.config)
        try "[brief.caps]\nmail = 5\n".write(to: file, atomically: true, encoding: .utf8)
        let updates = Box<ConfigState>()
        let c = ConfigController(folder: dir, palettes: samplePalettes, debounce: 0.05) { updates.append($0) }
        let first = c.start()
        defer { c.stop() }
        #expect(first.snapshot.values.cap("mail") == 5)

        try "[brief.caps]\nmail = 50\n".write(to: file, atomically: true, encoding: .utf8)
        await wait(3) { !updates.all.isEmpty }
        let bad = try #require(updates.all.last)
        #expect(bad.status.ok == false)
        #expect(bad.snapshot.values.cap("mail") == 5)
        #expect(bad.status.loadedRevision == first.snapshot.revision)
        #expect(bad.status.errors.first?.line == 2)
        let status = try String(contentsOf: dir.appendingPathComponent(ConfigFiles.status), encoding: .utf8)
        #expect(status.contains("\"ok\" : false"))

        try "[brief.caps]\nmail = 2\n".write(to: file, atomically: true, encoding: .utf8)
        await wait(3) { updates.all.last?.status.ok == true }
        #expect(updates.all.last?.snapshot.values.cap("mail") == 2)
    }

    @Test func watcherDebouncesABurstOfSaves() async throws {
        let dir = try tempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let fired = Box<Date>()
        let queue = DispatchQueue(label: "test.watcher")
        let w = DirectoryWatcher(directory: dir, debounce: 0.3, queue: queue) { fired.append(Date()) }
        #expect(w.start())
        defer { w.stop() }
        let start = Date()
        for n in 0..<5 {
            try "x = \(n)\n".write(to: dir.appendingPathComponent("counterphase.toml"), atomically: true, encoding: .utf8)
            try await Task.sleep(for: .milliseconds(40))
        }
        await wait(3) { !fired.all.isEmpty }
        try await Task.sleep(for: .milliseconds(500))
        #expect(fired.all.count == 1)
        if let t = fired.all.first { #expect(t.timeIntervalSince(start) >= 0.3) }
    }

    @Test func ownStatusWritesDoNotLoop() async throws {
        let dir = try tempDir()
        defer { try? FileManager.default.removeItem(at: dir) }
        let updates = Box<ConfigState>()
        let c = ConfigController(folder: dir, palettes: samplePalettes, debounce: 0.05) { updates.append($0) }
        c.start()
        defer { c.stop() }
        try "schema = 3\n".write(to: dir.appendingPathComponent(ConfigFiles.config), atomically: true, encoding: .utf8)
        await wait(3) { !updates.all.isEmpty }
        try await Task.sleep(for: .milliseconds(600))
        #expect(updates.all.count == 1)
    }
}
