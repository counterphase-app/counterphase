// R2-B screenshots: summary v3 call-outs, the service chip, the trust line and smart pills, built through the real
// detectors from invented mail. Writes PNGs only when COUNTERPHASE_SNAPSHOTS names a folder.

import Testing
import SwiftUI
import AppKit
import CounterphaseCore
import CounterphaseModels
@testable import CounterphaseUI

@MainActor @Suite struct R2BSnapshotTests {
    static let now = 1_796_117_400   // Tuesday 1 December 2026

    static func mail() -> (items: [MailItem], insights: [Int64: MailInsight]) {
        var items: [MailItem] = []
        var insights: [Int64: MailInsight] = [:]
        func add(_ it: MailItem, summary: MailSummary?, body: BodyFacts?, history: [String: Double] = [:]) {
            var it = it
            (it.tier, it.todo) = Freshness.mail(it, now: now)
            insights[it.id] = MailInsights.apply(&it, summary: summary, classifierSender: nil, history: history, body: body, now: now,
                                                 timeZone: TimeZone(identifier: "UTC")!)
            it.summarised = summary != nil
            items.append(it)
        }
        // 1. A platform pointer from a firm's case portal.
        add(MailItem(id: 1, from: "Harbourline Conveyancing", addr: "no-reply@harbourline.example.org",
                     subject: "Update on your remortgage transaction HL-000417", ts: now - 900, matters: true, why: "Written to you by a person"),
            summary: MailSummary(summary: "", senderType: "service", schema: 3, gist: "Your remortgage case has a new update on the portal.",
                                 topic: "your remortgage", ask: "check", askText: "check the case", contentLocation: "behind_link",
                                 linkIndex: 0),
            body: BodyFacts(text: "Dear client,\nYour remortgage case has a new update on the Harbourline portal.\nView your case\n\nKind regards",
                            html: "<p>Your remortgage case has a new update on the Harbourline portal.</p><a href=\"https://portal.harbourline.example.org/case/417\">View your case</a>",
                            earlierFromDomain: 6))
        // 2. A person waiting for a reply, with a deadline.
        add(MailItem(id: 2, from: "Patricia Lane", addr: "patricia@lanebrokers.example.com", subject: "Payslips", ts: now - 3600,
                     matters: true, why: "Waiting for your reply", needs: .reply),
            summary: MailSummary(summary: "", senderType: "person", schema: 3,
                                 gist: "Patricia needs your payslips by Friday to submit the application.", topic: "your mortgage",
                                 ask: "reply", askText: "waiting for your reply", deadline: "2026-12-04"),
            body: BodyFacts(text: "Hi, could you send me your last three payslips by Friday? Then I can submit the application. Patricia"),
            history: ["reply_rate": 0.6])
        // 3. A fresh sign-in code.
        add(MailItem(id: 3, from: "Example Bank", addr: "security@bank.example.com", subject: "Your sign-in code", ts: now - 60,
                     matters: true, why: "Looks like mail you act on"),
            summary: nil, body: BodyFacts(text: "Your sign-in code is 482913, valid for 10 minutes. Never share it."))
        // 4. A newsletter.
        add(MailItem(id: 4, from: "Garden Letters", addr: "letters@garden.example.org", subject: "Why soil comes first", ts: now - 7200,
                     category: .newsletter, kind: .content, matters: true, why: "You read this writer · gardening"),
            summary: MailSummary(summary: "", senderType: "writer", schema: 3, gist: "Healthy soil does more for your plants than any feed.",
                                 topic: "your garden", ask: "read"),
            body: BodyFacts(text: String(repeating: "Soil comes first in every garden. ", count: 30), isList: true))
        return (items, insights)
    }

    func write(_ image: CGImage, _ name: String) throws {
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_SNAPSHOTS"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name).png"))
    }

    @Test(arguments: [ColorScheme.light, .dark])
    func cards(_ scheme: ColorScheme) throws {
        let (items, insights) = Self.mail()
        #expect(insights[1]?.chip == "service" && insights[1]?.actions.primary?.title == "View case")
        #expect(insights[3]?.actions.primary?.title == "Copy 482913")
        #expect(items.first { $0.id == 2 }?.why == "About your mortgage · waiting for your reply · due Fri · you usually reply")
        let model = MailViewModel(items: items, actions: PreviewMailActions(),
                                  clock: MailClock(now: Date(timeIntervalSince1970: TimeInterval(Self.now)), calendar: Calendar(identifier: .gregorian)))
        model.insights = insights
        let view = VStack(spacing: 14) {
            ForEach(items) { it in
                MailCardView(item: it, selected: it.id == 1, narrow: false, clock: model.clock, act: { _ in }, later: {},
                             insight: insights[it.id], smart: SmartActionRow.accessory(it, model: model))
            }
        }
        .padding(24)
        .frame(width: 760)
        .background(scheme == .dark ? Color.black : Color(white: 0.96))
        .counterphaseTheme()
        .environment(\.colorScheme, scheme)
        .environment(\.apStaticRendering, true)
        let renderer = ImageRenderer(content: view)
        renderer.scale = 2
        let image = try #require(renderer.cgImage)
        try write(image, "r2b-cards-\(scheme == .dark ? "dark" : "light")")
    }

    @Test func overflow() throws {
        let (_, insights) = Self.mail()
        let actions = try #require(insights[4]?.actions)
        #expect(actions.primary?.title == "Read")
        let view = SmartOverflowList(actions: actions.overflow + (insights[1]?.actions.overflow ?? [])) { _ in }
            .padding(10)
            .background(Color.white)
            .counterphaseTheme()
            .environment(\.colorScheme, .light)
        let renderer = ImageRenderer(content: view)
        renderer.scale = 2
        try write(try #require(renderer.cgImage), "r2b-overflow-light")
    }
}
