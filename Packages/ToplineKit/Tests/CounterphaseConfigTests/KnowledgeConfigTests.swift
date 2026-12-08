// R4: [knowledge] and [[handover.presets]] in counterphase.toml.

import Foundation
import Testing
@testable import CounterphaseConfig

@Suite struct KnowledgeConfigTests {
    @Test func defaultsWithoutAFile() {
        let v = ConfigValidator.evaluate("schema = 1").snapshot!.values
        #expect(v.knowledge == .defaults)
        #expect(v.handoverPresets.isEmpty)
        #expect(HandoverPresetSpec.effective(file: v.handoverPresets).map(\.name) == HandoverPresetSpec.builtIn.map(\.name))
    }

    @Test func knowledgeKeysParse() throws {
        let e = ConfigValidator.evaluate("""
            [knowledge]
            auto_save_senders = ["news@example.org", "example.net", "https://writer.example.org/feed"]
            filename_pattern = "{date} {source} - {title}"
            front_matter = ["title", "url", "tags"]
            tags = ["reading", "inbox"]
            """)
        let k = try #require(e.snapshot).values.knowledge
        #expect(k.autoSaveSenders.count == 3)
        #expect(k.filenamePattern == "{date} {source} - {title}")
        #expect(k.frontMatter == ["title", "url", "tags"])
        #expect(k.tags == ["reading", "inbox"])
        #expect(e.snapshot!.isSet("knowledge.tags"))
    }

    @Test func knowledgeErrors() {
        let badField = ConfigValidator.evaluate("[knowledge]\nfront_matter = [\"title\", \"secret\"]")
        #expect(badField.snapshot == nil && badField.errors.first?.message.contains("is not one of title") == true)
        let badPattern = ConfigValidator.evaluate("[knowledge]\nfilename_pattern = \"{when} notes\"")
        #expect(badPattern.errors.first?.message.contains("{when} is not a placeholder") == true)
        let noTitle = ConfigValidator.evaluate("[knowledge]\nfilename_pattern = \"{author}\"")
        #expect(noTitle.errors.first?.message.contains("needs {title} or {date}") == true)
        let path = ConfigValidator.evaluate("[knowledge]\nfilename_pattern = \"../{title}\"")
        #expect(path.snapshot == nil)
        let folder = ConfigValidator.evaluate("[knowledge]\nfolder = \"/Users/someone/vault\"")
        #expect(folder.errors.first?.message.contains("unknown key") == true, "the folder is chosen in the app only")
        let language = ConfigValidator.evaluate("[you]\nlanguages = [\"English\"]")
        #expect(language.errors.first?.message.contains("language code") == true, "other lists keep their message")
    }

    @Test func handoverPresetsParseAndMerge() throws {
        let e = ConfigValidator.evaluate("""
            [[handover.presets]]
            name = "Research this"
            agent = "codex"
            include = ["metadata", "summary", "note"]
            prompt = '''
            Check the claims.
            List sources.
            '''

            [[handover.presets]]
            name = "Plan my week"
            prompt = "Turn this into a plan."
            """)
        let presets = try #require(e.snapshot).values.handoverPresets
        #expect(presets.map(\.name) == ["Research this", "Plan my week"])
        #expect(presets[0].agent == .codex && presets[0].include == [.metadata, .summary, .note])
        #expect(presets[0].prompt == "Check the claims.\nList sources.")
        let merged = HandoverPresetSpec.effective(file: presets).map(\.name)
        #expect(merged.prefix(2) == ["Research this", "Plan my week"])
        #expect(merged.filter { $0 == "Research this" }.count == 1, "a file preset replaces the built-in of that name")
        #expect(merged.contains("Make a task"))
    }

    @Test func handoverErrors() {
        #expect(ConfigValidator.evaluate("[[handover.presets]]\nname = \"x\"").errors.first?.message.contains("needs a prompt") == true)
        #expect(ConfigValidator.evaluate("[[handover.presets]]\nname = \"x\"\nprompt = \"y\"\nagent = \"codx\"")
            .errors.first?.message.contains("Did you mean \"codex\"") == true)
        #expect(ConfigValidator.evaluate("[[handover.presets]]\nname = \"x\"\nprompt = \"y\"\ninclude = [\"everything\"]").snapshot == nil)
        #expect(ConfigValidator.evaluate("[handover]\nprests = []").errors.first?.message.contains("Did you mean 'presets'") == true)
        let dup = ConfigValidator.evaluate("[[handover.presets]]\nname = \"A\"\nprompt = \"y\"\n[[handover.presets]]\nname = \"a\"\nprompt = \"z\"")
        #expect(dup.errors.first?.message.contains("already listed") == true)
    }

    @Test func generatedFilesDescribeKnowledgeAndHandover() throws {
        let defaults = ConfigGenerator.defaultsTOML(palettes: [:])
        #expect(defaults.contains("[knowledge]") && defaults.contains("filename_pattern") && defaults.contains("# [[handover.presets]]"))
        let schema = try JSONSerialization.jsonObject(with: Data(ConfigGenerator.schemaJSON().utf8)) as! [String: Any]
        let props = schema["properties"] as! [String: Any]
        #expect(props["knowledge"] != nil && props["handover"] != nil)
        let agents = ConfigGenerator.agentsMarkdown()
        #expect(agents.contains("`knowledge.auto_save_senders`") && agents.contains("[[handover.presets]]"))
        // The live defaults still load back to the built-in values.
        let live = ConfigValidator.evaluate(ConfigGenerator.defaultsTOML(palettes: [:], commented: false))
        #expect(live.snapshot?.values.knowledge == .defaults)
    }
}
