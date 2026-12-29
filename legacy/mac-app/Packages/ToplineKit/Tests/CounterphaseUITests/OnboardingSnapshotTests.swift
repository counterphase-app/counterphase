// Renders every onboarding step (at the window's default size) and every Settings pane, light and dark, with ImageRenderer. Always checks that
// rendering works; writes PNGs only when COUNTERPHASE_SNAPSHOTS names a folder outside the repository.

import Testing
import SwiftUI
import AppKit
import CounterphaseCore
@testable import CounterphaseModels
import CounterphaseStore
@testable import CounterphaseMail
@testable import CounterphaseUI

@MainActor @Suite struct OnboardingSnapshotTests {
    func render(_ name: String, scheme: ColorScheme, size: CGSize, _ view: some View) throws {
        let content = view
            .counterphaseTheme()
            .environment(\.colorScheme, scheme)
            .environment(\.apStaticRendering, true)
            .frame(width: size.width, height: size.height)
        let renderer = ImageRenderer(content: content)
        renderer.scale = 2
        let image = try #require(renderer.cgImage, "render \(name)")
        #expect(image.width == Int(size.width * 2))
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_SNAPSHOTS"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name)-\(scheme == .dark ? "dark" : "light").png"))
    }

    /// Every step at the size the window opens at, then the states a step can be in (an added account, Outlook with and
    /// without a built-in client id, a cloud key, the pull before and after) and the replay's last step.
    @Test(arguments: [ColorScheme.light, .dark])
    func onboardingSteps(_ scheme: ColorScheme) async throws {
        let size = OnboardingView.defaultSize
        let h = try OnboardingHarness(servers: [18085: ["qwen3.5-9b-instruct"], 11434: ["llama3.1:8b"]], apple: true)
        h.owner = OwnerIdentity(names: ["Sam Reader"], addresses: ["sam@example.test"])
        let f = h.flow!
        func shot(_ name: String) throws { try render("onboarding-\(name)", scheme: scheme, size: size, OnboardingView(flow: f)) }

        try shot("1-welcome")
        await f.next()

        try shot("2-connect")
        f.form.provider = .outlook
        f.form.builtInClientID = "11111111-2222-3333-4444-555555555555"
        f.form.address = "reader@hotmail.example"
        try shot("2b-connect-outlook")
        f.form.builtInClientID = nil
        try shot("2c-connect-outlook-needs-setup")
        f.form = AccountForm()
        await h.addAccount()
        await f.setReminders(true)
        try shot("2d-connect-added")
        await f.next()

        try shot("3-interests")
        for t in ["Tech", "AI", "Science", "Design", "Climate"] { f.interests.toggle(InterestTopic.named(t)!) }
        f.interests.type("Formula 1, Swift, sourdough, local history,")
        f.interests.type("cycling")
        try shot("3b-interests-chosen")
        let many = f.interests
        f.interests = InterestsDraft(saved: InterestTopic.all.map(\.title) + ["Formula 1", "Swift", "sourdough", "local history"])
        try shot("3c-interests-full")
        f.interests = many
        await f.next()

        try shot("4-model")
        f.choose(.cloud)
        f.summary.apiKey = "sk-synthetic"
        f.summary.consentTicked = true
        await f.testKey()
        try shot("4b-model-cloud")
        f.choose(.onThisMac)
        await f.next()

        try shot("4c-agents-off")
        f.turnOnHandover()
        try shot("4d-agents-on")
        f.turnOffHandover()
        await f.next()

        h.pull = PullStatus(running: true, messages: 1_284)
        f.poll()
        try shot("5-ready-sorting")
        h.look = Self.look
        h.pull = PullStatus(running: false, messages: 2_310)
        f.poll()
        try shot("5b-ready")
    }

    static var look: FirstLook {
        var look = FirstLook()
        look.needsYou = 7; look.worthReading = 31; look.held = 2_272
        look.groups = [FirstLook.Group(category: .newsletter, count: 912), FirstLook.Group(category: .promotion, count: 640),
                       FirstLook.Group(category: .notification, count: 455), FirstLook.Group(category: .receipt, count: 180),
                       FirstLook.Group(category: .delivery, count: 85)]
        return look
    }

    @Test(arguments: [ColorScheme.light, .dark])
    func onboardingReplay(_ scheme: ColorScheme) async throws {
        let h = try OnboardingHarness(gliner: true, mode: .replay, store: OnboardingHarness.setUpStore(), folders: .useDefault)
        h.look = Self.look
        h.pull = PullStatus(running: false, messages: 2_310)
        let f = h.flow!
        try render("onboarding-replay-1-welcome", scheme: scheme, size: OnboardingView.defaultSize, OnboardingView(flow: f))
        await h.reach(.connect)
        try render("onboarding-replay-2-connect", scheme: scheme, size: OnboardingView.defaultSize, OnboardingView(flow: f))
        await h.addAccount("family@example.test", provider: .gmail)
        await h.reach(.interests)
        try render("onboarding-replay-3-interests", scheme: scheme, size: OnboardingView.defaultSize, OnboardingView(flow: f))
        await h.reach(.ready)
        try render("onboarding-replay-5-ready", scheme: scheme, size: OnboardingView.defaultSize, OnboardingView(flow: f))
    }

    /// A store with what each pane shows: two accounts, a hosted shadow, favourites, context, a write log and
    /// classification rows for Compare.
    static func populatedSettings() async throws -> SettingsHarness {
        let store = try CounterphaseStore.inMemory()
        var icloud = MailAccount.iCloud(username: "reader@example.test")
        icloud.folders[icloud.folders.firstIndex { $0.name == "Junk" }!].sync = false
        try MailAccounts.save([icloud, .gmail(username: "family@example.test")], to: store)
        let consent = CloudConsent(provider: "OpenAI", host: "api.openai.com", acceptedStatement: "Items are sent to OpenAI.",
                                   at: Date(timeIntervalSince1970: 1_779_000_000))!
        try ClassifierSetting(primary: .gliner, shadow: .openAIDecisions, consents: [consent]).save(to: store)
        try ModelRouteSetting(route: .local(URL(string: "http://127.0.0.1:18085/v1")!, model: "qwen3.5-9b-instruct")).save(to: store)
        try store.setSetting(BriefPreferences.key, json: BriefPreferences(
            clocks: [WorldClockPreference(name: "New York", timeZone: "America/New_York"), WorldClockPreference(name: "Tokyo", timeZone: "Asia/Tokyo")],
            weatherOn: true, weatherPlace: "Lisbon"))
        try ProfilePreferences.save(ReaderContext(about: ["Two children at Riverside School", "Works in retail analytics"],
                                                  names: ["Ana", "Ben"], interests: ["gardening", "local history"]), to: store)
        try FavouritePreferences.save(Favourites(creators: [
            Creator(match: "news@letters.example.test", name: "The Weekly Letter", source: "derived", on: true),
            Creator(match: "essays@example.test", name: "Long Essays", source: "manual", on: true),
            Creator(match: "promo@example.test", name: "Shop Digest", source: "taught", on: false),
        ]), to: store)
        for (i, action) in ["+Flagged", "move->Archive", "-Seen", "draft"].enumerated() {
            try store.appendWriteLog(WriteLogEntry(ts: 1_780_000_000 - Int(i) * 3_600, account: "icloud", folder: i == 3 ? "Drafts" : "INBOX",
                                                   uid: Int64(100 + i), action: action, result: i == 1 ? "verified" : "ok"))
        }
        var mail: [FetchedMessage] = []
        for i in 1...12 { mail.append(PrototypeImportTests.message("c\(i)@example.test", from: "s\(i)@example.test", uid: Int64(i))) }
        try store.record(mail, now: 1_780_000_000)
        let rows = ClassificationStore(store.db)
        for i in 1...12 {
            let id = try store.message(mid: "c\(i)@example.test")!.id
            if i % 3 == 0 { try store.appendFeedback(kind: "open", msgID: id, now: 1_780_000_000) }
            try await rows.save(CompareReportTests.row(id, "gliner2.5-decide-4bit/v1", needs: i % 4 == 0 ? "reply" : "none", ms: 60 + i).classification,
                                messageID: id, shadow: false)
            try await rows.save(CompareReportTests.row(id, "openAIDecisions/gpt-6-luna", needs: i % 3 == 0 ? "action" : "none", ms: 420 + i).classification,
                                messageID: id, shadow: true)
        }
        let h = try SettingsHarness(store: store, secrets: MemorySecrets(["imap:reader@example.test": "good-app-password"]))
        await h.model.detectServers()
        await h.model.loadCompare()
        return h
    }

    @Test(arguments: [ColorScheme.light, .dark])
    func settingsPanes(_ scheme: ColorScheme) async throws {
        let h = try await Self.populatedSettings()
        let m = h.model
        await m.readFolders("icloud")
        let heights: [SettingsPane: CGFloat] = [.accounts: 980, .models: 1900, .mail: 700, .brief: 760, .upcoming: 620, .appearance: 760, .agents: 800, .social: 760, .you: 1000, .privacy: 1000, .knowledge: 900, .tasks: 700, .usage: 1100, .storage: 1100]
        for pane in SettingsPane.allCases {
            m.pane = pane
            try render("settings-\(pane.rawValue)", scheme: scheme, size: CGSize(width: 900, height: heights[pane] ?? 900), CounterphaseSettingsView(model: m))
        }
        m.pane = .accounts
        m.addingAccount = true
        try render("settings-accounts-adding", scheme: scheme, size: CGSize(width: 900, height: 1300), CounterphaseSettingsView(model: m))
    }
}
