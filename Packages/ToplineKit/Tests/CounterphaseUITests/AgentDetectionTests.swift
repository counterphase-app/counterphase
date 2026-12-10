// Agent detection for Settings → Agents (it left onboarding on 3 December 2026): only the agents' own folders and
// app links are looked at, never an MCP configuration. Synthetic paths only.

import Testing
import Foundation
import CounterphaseAgentKit
@testable import CounterphaseUI

@MainActor @Suite struct AgentDetectionTests {
    @Test func detectionLooksOnlyAtFoldersAndAppLinksNeverAtMCPConfigs() {
        var probed: [String] = []
        let detection = AgentDetection(home: URL(fileURLWithPath: "/Users/example", isDirectory: true),
                                       exists: { probed.append($0); return $0 == "/Users/example/.claude" || $0 == "/Users/example/.hermes" },
                                       hasApp: { $0.absoluteString == "codex://new" })
        #expect(detection.detected() == [.claudeCode, .codex, .hermes], "the folder, or the app answering its link")
        #expect(!detection.installed(.claudeCode) && detection.installed(.codex))
        #expect(Set(probed) == ["/Users/example/.claude", "/Users/example/.codex", "/Users/example/.t3/userdata", "/Users/example/.hermes",
                                "/Users/example/.gemini/antigravity-cli"],
                "only the agents' own folders are asked about")
        for path in probed {
            #expect(!path.lowercased().contains("mcp") && !path.hasSuffix(".json") && !path.hasSuffix(".toml") && !path.contains("claude_desktop_config"))
        }
    }

    /// The sandboxed app asks only whether a folder exists (App Sandbox answers that for any path), under the home
    /// from the user record. When even the home does not answer, nothing is called found or missing on that evidence.
    @Test func whenTheFoldersCannotBeCheckedNothingIsCalledFoundOrElsewhere() {
        let home = URL(fileURLWithPath: "/Users/example", isDirectory: true)
        let blind = AgentDetection(home: home, exists: { _ in false }, hasApp: { $0.absoluteString == "codex://new" }, canSee: { false })
        #expect(blind.detected() == [.codex], "only what answered another way is called found")
        #expect(blind.unchecked() == [.claudeCode, .t3Code, .hermes, .antigravity])
        #expect(KnownAgent.allCases.allSatisfy(blind.isOnThisMac), "not seeing a folder is no reason to call an agent remote")

        let seeing = AgentDetection(home: home, exists: { $0 == "/Users/example/.claude" }, hasApp: { _ in false })
        #expect(seeing.detected() == [.claudeCode] && seeing.unchecked().isEmpty)
        #expect(seeing.isOnThisMac(.claudeCode) && !seeing.isOnThisMac(.hermes), "a folder that can be seen missing is missing")
    }

    /// Antigravity CLI is found by its own state folder: Gemini CLI's ~/.gemini alone is not Antigravity.
    @Test func antigravityIsFoundByItsOwnStateFolderNotGeminis() {
        let home = URL(fileURLWithPath: "/Users/example", isDirectory: true)
        let gemini = AgentDetection(home: home, exists: { $0 == "/Users/example/.gemini" }, hasApp: { _ in false })
        #expect(gemini.detected().isEmpty)
        let agy = AgentDetection(home: home, exists: { $0 == "/Users/example/.gemini/antigravity-cli" }, hasApp: { _ in false })
        #expect(agy.detected() == [.antigravity])
        #expect(KnownAgent.antigravity.title == "Antigravity CLI" && KnownAgent.antigravity.pushID == "antigravity")
        #expect(KnownAgent(key: KnownAgent.antigravity.key) == .antigravity)
    }

    @Test func theLiveCheckSeesTheRealHomeNotAContainer() {
        let live = AgentDetection.live
        #expect(live.canSee(), "the home folder answers")
        #expect(!live.home.path.contains("/Library/Containers/"))
        #expect(live.path(.claudeCode) == live.home.path + "/.claude" && live.path(.t3Code) == live.home.path + "/.t3/userdata")
    }

    @Test func aContainerIsNeverTakenForTheHome() {
        #expect(AgentHome.outsideContainer("/Users/example/Library/Containers/dev.example.app/Data") == "/Users/example")
        #expect(AgentHome.outsideContainer("/Users/example") == "/Users/example")
        #expect(AgentHome.outsideContainer("/Library/Containers/x/Data") == "/Library/Containers/x/Data", "nothing sensible to strip to")
    }
}
