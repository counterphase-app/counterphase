// Agent questions screenshots at 1,320 pt, light and dark: a choice card ready to send, a free-text answer, an approval
// shown read-only, the Undo bar, and the sidebar count. Always checks rendering; writes PNGs only when
// COUNTERPHASE_SNAPSHOTS names a folder. Synthetic questions and invented names only.

import Testing
import SwiftUI
import AppKit
import CounterphaseCore
@testable import CounterphaseUI

@MainActor @Suite struct AgentQuestionsSnapshotTests {
    static let size = CGSize(width: 1320, height: 1500)

    func render(_ name: String, scheme: ColorScheme, _ view: some View) throws {
        let content = view.counterphaseTheme().environment(\.colorScheme, scheme).environment(\.apStaticRendering, true)
            .frame(width: Self.size.width, height: Self.size.height)
        let renderer = ImageRenderer(content: content)
        renderer.scale = 2
        let image = try #require(renderer.cgImage, "render \(name)")
        #expect(image.width == Int(Self.size.width * 2))
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_SNAPSHOTS"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("questions-\(name)-\(scheme == .dark ? "dark" : "light").png"))
    }

    static let choice = AgentRequest(id: "r-choice", kind: .question, questions: [
        AgentRequestQuestion(id: "frost", header: "Frost", text: "Which frost dates should the planting calendar use?", options: [
            .init(label: "Regional average", description: "Smoother, a week more cautious"),
            .init(label: "Nearest station", description: "Closer to the garden, noisier year to year"),
            .init(label: "Both, side by side")])])

    static let freeText = AgentRequest(id: "r-text", kind: .question, questions: [
        AgentRequestQuestion(id: "name", text: "What should the new raised bed be called in the plan?")])

    static let approval = AgentRequest(id: "r-approval", kind: .approval,
                                       approval: AgentApproval(kind: "command", prompt: "npm run seed -- --reset", reason: "Reload the sample beds",
                                                               folder: "~/Projects/garden-planner"))

    func status(_ id: String, title: String, _ request: AgentRequest, minutes: Double) -> AgentStatus {
        var s = AgentStatus(id: "t3:" + id, source: .t3, thread: id, agent: "T3 Code", project: "garden-planner", line: title,
                            state: .needsYou, ts: Date().addingTimeInterval(-minutes * 60))
        s.host = .t3Code
        s.requests = [request]
        s.request = request.id
        s.question = request.headline
        return s
    }

    func shell(_ requests: [(String, String, AgentRequest)]) -> ShellModel {
        let shell = ShellModel.fixtures(tab: .agents)
        let items = requests.enumerated().map { i, r in status(r.0, title: r.1, r.2, minutes: Double(2 + i * 3)) }
        shell.agents.show(AgentSnapshot(items: items, configured: true))
        shell.agents.t3Replier = FakeT3().replier
        shell.agents.selectAgent(KnownAgent.t3Code.key)
        return shell
    }

    @Test(arguments: [ColorScheme.light, .dark])
    func questions(_ scheme: ColorScheme) throws {
        let one = shell([("thread-a", "Planting calendar", Self.choice)])
        let q = Self.choice.questions[0]
        one.agents.choose("Nearest station", question: q, in: Self.choice)
        #expect(one.agents.canSend(one.agents.visible[0], Self.choice))
        try render("choice", scheme: scheme, ShellView(model: one))

        let text = shell([("thread-b", "Raised beds", Self.freeText)])
        text.agents.type("North bed", question: Self.freeText.questions[0], in: Self.freeText)
        try render("free-text", scheme: scheme, ShellView(model: text))

        let approval = shell([("thread-c", "Sample data", Self.approval)])
        #expect(approval.agents.replyRoute(approval.agents.visible[0], Self.approval) == nil)
        #expect(approval.agents.canOpen(approval.agents.visible[0]), "an approval always offers Open")
        try render("approval", scheme: scheme, ShellView(model: approval))

        let undo = shell([("thread-a", "Planting calendar", Self.choice)])
        undo.agents.choose("Nearest station", question: q, in: Self.choice)
        undo.agents.page.reply = PendingReply(requestID: Self.choice.id, statusID: "t3:thread-a", app: "T3 Code", phase: .waiting, serial: 1)
        try render("undo-bar", scheme: scheme, ShellView(model: undo))

        let three = shell([("thread-a", "Planting calendar", Self.choice), ("thread-b", "Raised beds", Self.freeText),
                           ("thread-c", "Sample data", Self.approval)])
        #expect(three.agents.sidebarCue.count >= 3)
        three.tab = .brief
        try render("sidebar-count", scheme: scheme, ShellView(model: three))
    }
}
