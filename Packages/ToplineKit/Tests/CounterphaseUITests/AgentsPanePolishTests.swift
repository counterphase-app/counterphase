// The Agents pane polish for 0.1.2 (docs/proposals/2026-12-09-agents-pane-redesign-fable.md, the parts that need no
// runner): two fixed sidebar sections, Personal and Coding, whose order never moves with state; drawn marks for ChatGPT,
// Hermes and Muse; rows, exchanges and conversations built once per change so switching agents rebuilds nothing; and
// one factual route line for an email agent. Synthetic names, addresses and exchanges only.

import Testing
import SwiftUI
import AppKit
import Foundation
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseUI

/// 9 December 2026, 12:00 UTC.
private let t0 = Date(timeIntervalSince1970: 1_796_817_600)
private func ago(_ minutes: Double) -> Date { t0.addingTimeInterval(-minutes * 60) }

private var utc: Calendar {
    var c = Calendar(identifier: .gregorian)
    c.timeZone = TimeZone(identifier: "UTC")!
    return c
}

/// A status from a coding agent or a personal one that writes to the drop folder.
private func status(_ id: String, _ source: AgentStatus.Source, _ agent: String, state: AgentStatus.State = .replied,
                    minutes: Double = 30) -> AgentStatus {
    AgentStatus(id: id, source: source, agent: agent, project: source == .drop ? "" : "garden-planner", line: "Tidy the planting list",
                state: state, ts: ago(minutes))
}

/// Six agents: Hermes (Runs API, through fixture exchanges), ChatGPT dots and Muse (drop-folder updates), Claude Code,
/// Codex and T3 Code (their readers).
@MainActor
private func sixAgents(exchanges: Int = 3) -> AgentsModel {
    let items = [
        status("claude:a", .claude, "Claude Code"),
        status("codex:a", .codex, "Codex", state: .running, minutes: 2),
        status("t3:a", .t3, "T3 Code"),
        status("drop:dots:1", .drop, "ChatGPT dots", minutes: 300),
        status("drop:muse:1", .drop, "Muse", minutes: 90),
    ]
    let m = AgentsModel(snapshot: AgentSnapshot(items: items, configured: true), now: { t0 }, calendar: utc)
    m.page.fixtureExchanges = (0..<exchanges).map { i in
        AgentExchange(id: "ex-\(i)", agent: "hermes", agentName: "Hermes", asked: ago(Double(i) * 7 + 5), prompt: "Question \(i)",
                      state: .answered, answered: ago(Double(i) * 7 + 4), reply: "Answer \(i).", line: "Answer \(i)")
    }
    m.page.fixtureViewed = Set(m.page.fixtureExchanges.map(\.id))
    return m
}

/// One parent, so `swift test --filter AgentsPanePolishTests` runs every part.
@Suite struct AgentsPanePolishTests {}

// MARK: - Personal and Coding

extension AgentsPanePolishTests {
    @MainActor @Suite struct Sections {
        @Test func personalFirstThenCodingEachInAFixedOrder() {
            let rows = sixAgents().agentRows
            #expect(rows.map(\.name) == ["Hermes", "ChatGPT dots", "Muse", "Claude Code", "Codex", "T3 Code"])
            #expect(rows.map(\.family) == [.personal, .personal, .personal, .coding, .coding, .coding])
            let sections = AgentsModel.sections(rows)
            #expect(sections.map(\.title) == ["Personal", "Coding"])
            #expect(sections.allSatisfy { $0.titled }, "both families: both labels show")
        }

        @Test func rowsHoldStillWhenAnAgentNeedsYouOrStartsWorking() {
            let m = sixAgents()
            let before = m.agentRows.map(\.key)
            m.setPushed([status("drop:muse:2", .drop, "Muse", state: .needsYou, minutes: 1),
                         status("t3:b", .t3, "T3 Code", state: .running, minutes: 1)])
            let after = m.agentRows
            #expect(after.map(\.key) == before, "attention is the word, the dot and the count, never a move")
            #expect(after.first { $0.name == "Muse" }?.state == .needsYou)
            let sections = AgentsModel.sections(after)
            #expect(sections.first { $0.family == .personal }?.count == "1 needs you")
            #expect(sections.first { $0.family == .coding }?.count == "2 working")
            #expect(sections.first { $0.family == .personal }?.countHelp == "Waiting for you: Muse.")
        }

        @Test func settingsOrderLeadsThenKnownAgentsThenNames() {
            func row(_ key: String, _ name: String, _ family: AgentFamily) -> AgentListRow {
                var r = AgentListRow(key: key, name: name, symbol: "", kind: family == .coding ? .coding : .updates, state: .ready, line: "", stateHelp: "")
                r.family = family
                return r
            }
            let rows = [row("codex", "Codex", .coding), row("zed", "Zed", .personal), row("hermes", "Hermes", .personal),
                        row("muse", "Muse", .personal), row("claudecode", "Claude Code", .coding)]
            let ordered = AgentsModel.stableOrder(rows, settings: ["muse", "codex"])
            #expect(ordered.map(\.key) == ["muse", "hermes", "zed", "codex", "claudecode"])
            #expect(AgentsModel.stableOrder(ordered.reversed(), settings: ["muse", "codex"]).map(\.key) == ordered.map(\.key),
                    "the input order never matters")
        }

        @Test func eachAgentKnowsItsFamily() {
            for known in [KnownAgent.t3Code, .claudeCode, .codex, .antigravity] {
                #expect(AgentFamily.of(key: known.key, kind: .updates) == .coding, "\(known.title)")
            }
            #expect(AgentFamily.of(key: KnownAgent.hermes.key, kind: .requests) == .personal)
            #expect(AgentFamily.of(key: "muse", kind: .updates) == .personal)
            #expect(AgentFamily.of(key: "chatgptdots", kind: .updates) == .personal)
            #expect(AgentFamily.of(key: "somecli", kind: .coding) == .coding)
        }

        @Test func oneFamilyNeedsNoLabelsAndAQuietSectionNoCount() {
            let m = AgentsModel(snapshot: AgentSnapshot(items: [status("claude:a", .claude, "Claude Code")], configured: true), now: { t0 })
            let sections = AgentsModel.sections(m.agentRows)
            #expect(sections.map(\.family) == [.coding])
            #expect(sections.first?.titled == false)
            #expect(sections.first?.count == nil)
            #expect(AgentsModel.sections([]).isEmpty)
        }

        @Test func downCrossesFromPersonalIntoCoding() {
            let m = sixAgents()
            m.selectAgent("muse")
            #expect(m.handlePage(.down, single: false))
            #expect(m.page.selectedAgent == KnownAgent.claudeCode.key)
            #expect(m.handlePage(.up, single: false))
            #expect(m.page.selectedAgent == "muse")
        }
    }
}

// MARK: - Brand marks

extension AgentsPanePolishTests {
    @MainActor @Suite struct BrandMarks {
        private let installed = URL(fileURLWithPath: "/Applications/Example Chat.app")

        @Test func chatGPTHermesAndMuseWearTheirMarks() {
            #expect(AgentBrand.of(key: "chatgptdots") == .chatGPT)
            #expect(AgentBrand.of(key: "chatgpt") == .chatGPT)
            #expect(AgentBrand.of(key: "dots", chatGPT: true) == .chatGPT, "a ChatGPT helper whatever it is called")
            #expect(AgentBrand.of(key: KnownAgent.hermes.key) == .hermes)
            #expect(AgentBrand.of(key: "muse") == .muse)
            for key in [KnownAgent.codex.key, KnownAgent.claudeCode.key, KnownAgent.t3Code.key, KnownAgent.antigravity.key, "museum", "errandbot"] {
                #expect(AgentBrand.of(key: key) == nil, "\(key)")
            }
        }

        @Test func theMarkComesAfterTheOwnersChoiceAndBeforeAnyApp() {
            let dots = AgentIconSpec(key: "chatgptdots", name: "ChatGPT dots", apps: [.chatGPT], reach: .email, brand: .chatGPT)
            let app: (AgentApp) -> URL? = { [installed] _ in installed }
            #expect(AgentIconResolver.resolve(dots, custom: nil, image: { _ in nil }, app: app, host: { _ in nil }) == .brand(.chatGPT),
                    "the drawn mark, never a look-up of whichever app answers to ChatGPT's id")
            #expect(AgentIconResolver.resolve(dots, custom: .emoji("🦉"), image: { _ in nil }, app: app, host: { _ in nil }) == .emoji("🦉"))
            let codex = AgentIconSpec(key: KnownAgent.codex.key, name: "Codex", apps: [.codex])
            #expect(AgentIconResolver.resolve(codex, custom: nil, image: { _ in nil }, app: app, host: { _ in nil }) == .app(installed),
                    "the coding agents keep their apps' icons")
        }

        @Test func everySpecBuilderCarriesTheMark() {
            let now = t0
            let hermes = AgentConnection(key: "hermes", name: "Hermes", known: .hermes)
            #expect(hermes.iconSpec.brand == .hermes)
            let dots = MailAssistant(id: "a1", kind: .chatgptDots, name: "Morning dots", senders: ["dots@example.test"], created: now)
            #expect(dots.iconSpec.brand == .chatGPT)
            #expect(AgentIconSpec.plain(key: "muse", name: "Muse", reach: .email).brand == .muse)
            let m = sixAgents()
            #expect(m.iconSpec(key: "muse", name: "Muse").brand == .muse)
            #expect(m.iconSpec(key: "hermes", name: "Hermes").brand == .hermes)
            #expect(m.iconSpec(key: "chatgptdots", name: "ChatGPT dots").brand == .chatGPT)
            #expect(m.iconSpec(key: KnownAgent.codex.key, name: "Codex").brand == nil)
            let icons = AgentIcons()
            icons.findApp = { _ in nil }
            #expect(icons.source(m.iconSpec(key: "muse", name: "Muse")) == .brand(.muse))
        }

        @Test func theMarksAreVectorPathsThatDrawInLightAndDark() throws {
            let rect = CGRect(x: 0, y: 0, width: 28, height: 28)
            for shape in [AnyShape(ChatGPTKnotShape()), AnyShape(HermesWingsShape()), AnyShape(HermesHeadShape()),
                          AnyShape(MuseWaveShape()), AnyShape(MuseStarShape())] {
                let bounds = shape.path(in: rect).boundingRect
                #expect(!bounds.isEmpty)
                #expect(rect.insetBy(dx: -4, dy: -4).contains(bounds), "inside its tile")
            }
            // The knot's centre stays open (no filled blob at 20–28 pt) and its links stay inside the mark.
            #expect(ChatGPTKnotShape.hole >= 0.09, "an open hexagon in the middle")
            #expect(ChatGPTKnotShape.reach <= 0.5, "every link inside its frame")
            for brand in AgentBrand.allCases {
                for palette in [APPalette.light, APPalette.dark] {
                    let renderer = ImageRenderer(content: AgentBrandMark(brand: brand, size: 28).environment(\.apPalette, palette))
                    renderer.scale = 2
                    #expect(renderer.cgImage != nil, "\(brand) draws")
                }
            }
        }
    }
}

// MARK: - Switching

extension AgentsPanePolishTests {
    @MainActor @Suite struct Switching {
        @Test func composerFilesAreKeptPerAgentAcrossSwitches() {
            let m = sixAgents()
            let muse = m.page.composerFiles(for: "muse")
            muse.add(AgentAttachment(filename: "plan.pdf", mimeType: "application/pdf", data: Data("%PDF-1.4\n".utf8)))
            #expect(m.page.composerFiles(for: "hermes").isEmpty, "another agent starts with its own, empty set")
            #expect(m.page.composerFiles(for: "muse") === muse && muse.items.map(\.filename) == ["plan.pdf"],
                    "coming back to Muse finds the same files")
            m.page.composerFiles["muse"] = nil
            #expect(m.page.composerFiles(for: "muse").isEmpty, "a sent set is gone for good")
        }

        @Test func readingTwiceBuildsOnceAndChangesNothing() {
            let m = sixAgents(exchanges: 200)
            let first = m.agentRows
            let builds = m.derived.builds
            let revision = m.derivedRevision
            for _ in 0..<20 {
                _ = m.agentRows
                _ = m.exchanges
                _ = m.exchanges(of: "hermes")
                _ = m.selectedRow
            }
            #expect(m.agentRows == first)
            #expect(m.derived.builds == builds, "every read after the first is a lookup")
            #expect(m.derivedRevision == revision, "a read never expires anything")
        }

        @Test func aHundredSwitchesRebuildNothingAndStayUnderAFrame() {
            let m = sixAgents(exchanges: 200)
            let keys = m.agentRows.map(\.key)
            #expect(keys.count == 6)
            // First visit to each agent: its conversation is built and kept.
            for k in keys { m.selectAgent(k); touch(m) }
            let builds = m.derived.builds
            let clock = ContinuousClock()
            var slowest = Duration.zero
            for i in 0..<100 {
                let start = clock.now
                m.selectAgent(keys[i % keys.count])
                touch(m)
                slowest = max(slowest, clock.now - start)
            }
            #expect(m.derived.builds == builds, "switching reads kept rows, exchanges and conversations")
            #expect(slowest < .milliseconds(16), "the model's part of a switch fits in one frame (slowest \(slowest))")
        }

        /// What one switch makes the pane read.
        private func touch(_ m: AgentsModel) {
            guard let row = m.selectedRow else { return }
            _ = m.agentRows
            _ = m.exchanges(of: row.key)
            _ = m.iconSpec(row)
            if m.isConversation(row.key) { _ = m.conversation(of: row.key).entries.count }
            _ = m.latest(of: row.key)
        }

        @Test func aChangeExpiresTheCacheOnceAndTheNextReadSeesIt() throws {
            let m = sixAgents()
            m.page.fixtureViewed = ["ex-1", "ex-2"]       // only the newest answer is unread
            #expect(try #require(m.agentRows.first { $0.key == "hermes" }).newAnswer)
            let revision = m.derivedRevision
            m.markSeen(requestID: "ex-0")
            #expect(m.derivedRevision != revision, "views that drew from the cache are told to draw again")
            #expect(try #require(m.agentRows.first { $0.key == "hermes" }).newAnswer == false)
            m.page.pendingDelete = "ex-1"
            #expect(m.exchange("ex-1") == nil, "a pending delete leaves the index at once")
            #expect(m.exchanges(of: "hermes").map(\.id) == ["ex-0", "ex-2"])
        }

        @Test func aKeptConversationIsBuiltOnceUntilItsInputsChange() {
            let m = sixAgents()
            #expect(m.isConversation("hermes"))
            let first = m.conversation(of: "hermes")
            let builds = m.derived.builds
            #expect(m.conversation(of: "hermes") == first)
            #expect(m.derived.builds == builds)
            m.page.archived[AgentArchive.key(request: "ex-0")] = t0.timeIntervalSince1970
            #expect(m.conversation(of: "hermes").clearedCount > first.clearedCount, "a clear shows at once")
        }

        @Test func aDraftSurvivesSwitchingAgents() {
            let m = sixAgents()
            m.page.composerDrafts["hermes"] = "Half a thought"
            m.selectAgent("muse")
            m.selectAgent("hermes")
            #expect(m.page.composerDrafts["hermes"] == "Half a thought")
        }
    }
}

// MARK: - The email route

extension AgentsPanePolishTests {
    @MainActor @Suite struct EmailRoute {
        @Test func oneLineOfFacts() {
            let route = AgentEmailRoute(from: "ada@example.org", agent: "Muse", to: "muse@agents.example", lastHeard: ago(7))
            #expect(route.route == "You ada@example.org → Muse muse@agents.example")
            #expect(route.line(now: t0, calendar: utc) == "You ada@example.org → Muse muse@agents.example · Last heard 11:53")
            var told = route
            told.cadenceMinutes = 30
            #expect(told.line(now: t0, calendar: utc) == "You ada@example.org → Muse muse@agents.example · Checks every 30 min · Last heard 11:53")
        }

        @Test func whatIsNotKnownIsLeftOut() {
            let route = AgentEmailRoute(from: nil, agent: "Muse", to: "muse@agents.example")
            #expect(route.line(now: t0, calendar: utc) == "You → Muse muse@agents.example")
            #expect(route.facts(now: t0, calendar: utc) == nil)
            let older = AgentEmailRoute(from: "ada@example.org", agent: "Muse", to: "muse@agents.example", lastHeard: t0.addingTimeInterval(-9 * 86_400))
            #expect(older.facts(now: t0, calendar: utc) == "Last heard 30 Nov")
        }

        @Test func cadenceInPlainWords() {
            #expect(AgentEmailRoute.cadence(30) == "Checks every 30 min")
            #expect(AgentEmailRoute.cadence(60) == "Checks every hour")
            #expect(AgentEmailRoute.cadence(120) == "Checks every 2 h")
            #expect(AgentEmailRoute.cadence(90) == "Checks every 90 min")
            #expect(AgentEmailRoute.cadence(1440) == "Checks once a day")
            #expect(AgentEmailRoute.cadence(0) == nil)
            #expect(AgentEmailRoute.cadence(2000) == nil)
        }

        @Test func noGenericApologyAnywhereOnTheLine() {
            let route = AgentEmailRoute(from: "ada@example.org", agent: "Muse", to: "muse@agents.example", lastHeard: ago(7))
            for text in [route.line(now: t0, calendar: utc), route.help(name: "Muse")] {
                #expect(!text.contains("Async by email"))
                #expect(!text.contains("couple of hours"))
                #expect(!text.contains("not live chat"))
            }
        }
    }
}
