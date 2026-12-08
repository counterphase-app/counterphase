// Backup models in Settings (docs/proposals/2026-12-07-backup-models.md): FallbackDraft's states and save, Settings →
// Models' dirty, missing and save with an on-device and a hosted assistant model, the privacy lines, Needs a hand, and
// the Backups section and the Usage status line drawn statically. Fake secrets, in-memory stores, synthetic keys only;
// no window, no network.

import Testing
import Foundation
import SwiftUI
import AppKit
import CounterphaseCore
@testable import CounterphaseModels
import CounterphaseStore
@testable import CounterphaseUI

private let backupNow = Date(timeIntervalSince1970: 1_780_000_000)
private let backupZone = TimeZone(identifier: "Europe/London")!
private let testKey = "test-backup-key-not-real"

/// A complete backup: OpenAI with a typed key and the box ticked.
private func completeDraft(_ kind: ModelRoute.Kind = .openAI) -> FallbackDraft {
    var d = FallbackDraft()
    d.choose(provider: kind)
    d.apiKey = testKey
    d.consentTicked = true
    return d
}

private func consent(_ route: ModelRoute, at date: Date = backupNow) throws -> CloudConsent {
    let endpoint = try #require(route.endpoint)
    return try #require(CloudConsent(provider: route.providerName, endpoint: endpoint,
                                     acceptedStatement: CloudConsent.statement(for: route.providerName), at: date))
}

private func backupAnswering(_ health: ModelHealth = ModelHealth(now: { backupNow }, notify: false)) -> ModelHealth {
    let route = ModelRoute.openAI().withKeySlot(ModelFallbackSetting.backupKeySlot)
    health.recordFailure(ModelHealth.MemberKey(role: .primary, route: .anthropic()), kind: .outOfUsage)
    health.recordSuccess(ModelHealth.MemberKey(role: .backup, route: route), name: "OpenAI")
    return health
}

/// One name for the file's suites, so `--filter BackupModelsTests` runs them all.
@Suite enum BackupModelsTests {
    // MARK: - The draft

    @Suite struct Draft {
        @Test func noneNeedsNothingAndSavesEmpty() throws {
            let d = FallbackDraft()
            #expect(d.provider == nil && d.backupRoute == nil && d.statement == nil)
            #expect(d.missing == nil && d.canSave)
            #expect(try d.setting(at: backupNow).isEmpty)
        }

        @Test func aBackupNeedsAModelAKeyAndTheTick() throws {
            var d = FallbackDraft()
            d.choose(provider: .openAI)
            #expect(d.model == SummaryDraft.defaultModel(.openAI), "a provider starts with its first model")
            #expect(d.missing == "Paste the backup's API key.")
            d.model = "  "
            #expect(d.missing == "Name the backup model.")
            #expect(throws: ModelChoiceError.incomplete("Name the backup model.")) { try d.setting(at: backupNow) }
            d.model = "gpt-6-luna"
            d.keySaved = true
            #expect(d.missing == "Tick the box to accept that items are sent to OpenAI.", "a key already in the Keychain counts")
            #expect(throws: ModelChoiceError.consentRequired("Tick the box to accept that items are sent to OpenAI.")) { try d.setting(at: backupNow) }
            d.keySaved = false
            d.apiKey = testKey
            #expect(d.missing == "Tick the box to accept that items are sent to OpenAI.")
            d.consentTicked = true
            #expect(d.missing == nil && d.canSave)
        }

        @Test func aCompleteBackupCarriesItsConsentAndKeySlot() throws {
            let d = completeDraft()
            #expect(d.statement == "Items are sent to OpenAI.")
            let s = try d.setting(at: backupNow)
            let backup = try #require(s.backup)
            #expect(backup.kind == .openAI && backup.model == "gpt-6-luna")
            #expect(backup.keySlot == ModelFallbackSetting.backupKeySlot)
            let c = try #require(s.backupConsent)
            #expect(c.provider == "OpenAI" && c.acceptedAt == backupNow)
            #expect(c.covers(try #require(backup.endpoint)))
            #expect(s.consentedBackup == backup)
        }

        @Test func theSameProviderAsThePrimaryUsesItsOwnKeyAccount() throws {
            let d = completeDraft(.anthropic)
            let backup = try #require(d.backupRoute)
            let primary = ModelRoute.anthropic()
            #expect(backup.keychainAccount != primary.keychainAccount)
            #expect(backup.keychainAccount == primary.keychainAccount + "#backup")
            #expect(d.canSave, "the same provider is allowed as the backup")
        }

        @Test func changingTheProviderClearsTheTickAndTheSavedKey() {
            var d = completeDraft()
            d.keySaved = true
            d.choose(provider: .openAI)
            #expect(d.consentTicked && d.keySaved, "the same provider changes nothing")
            d.choose(provider: .xai)
            #expect(!d.consentTicked && !d.keySaved)
            #expect(d.model == SummaryDraft.defaultModel(.xai))
            d.choose(provider: nil)
            #expect(d.backupRoute == nil && d.missing == nil)
        }

        @Test func loadsFromTheSavedSettingAskingAboutTheBackupAccount() throws {
            let route = ModelRoute.openAI()
            let saved = ModelFallbackSetting(backup: route, backupConsent: try consent(route), local: .appleOnDevice)
            var asked: [String] = []
            let d = FallbackDraft(saved) { r in asked.append(r.keychainAccount); return true }
            #expect(d.provider == .openAI && d.model == "gpt-6-luna" && d.consentTicked && d.keySaved && d.local == .appleOnDevice)
            #expect(asked == [route.withKeySlot("backup").keychainAccount])
            #expect(FallbackDraft(nil) == FallbackDraft())
        }

        @Test func saveWritesTheSettingAndTheKeyToTheBackupAccountOnly() throws {
            let store = try CounterphaseStore.inMemory()
            let secrets = MemorySecrets()
            var d = completeDraft()
            d.local = .builtIn
            try d.save(to: store, secrets: secrets, at: backupNow)
            let saved = try #require(ModelFallbackSetting.load(from: store))
            #expect(saved.backup?.kind == .openAI && saved.local == .builtIn && saved.backupConsent?.acceptedAt == backupNow)
            let backupAccount = try #require(saved.backup?.keychainAccount)
            #expect(backupAccount.hasSuffix("#backup"))
            #expect(secrets.all[backupAccount] == testKey)
            #expect(secrets.all[ModelRoute.openAI().keychainAccount] == nil, "the assistant model's key is never overwritten")
            #expect(secrets.all.count == 1)

            // No key typed: nothing is written to the Keychain; None removes the setting.
            var again = FallbackDraft(saved) { _ in true }
            again.local = nil
            try again.save(to: store, secrets: secrets, at: backupNow)
            #expect(secrets.all == [backupAccount: testKey])
            again.choose(provider: nil)
            try again.save(to: store, secrets: secrets, at: backupNow)
            #expect(ModelFallbackSetting.load(from: store) == nil)
        }
    }

    // MARK: - Settings → Models

    @MainActor @Suite struct Models {
        func model(_ h: SettingsHarness, health: ModelHealth = ModelHealth(now: { backupNow }, notify: false)) -> SettingsModel {
            var s = h.services
            s.modelHealth = health
            return SettingsModel(services: s)
        }

        func hostedPrimary(_ h: SettingsHarness) throws {
            let route = ModelRoute.anthropic()
            try ModelRouteSetting(route: route, consent: try consent(route)).save(to: h.store)
            try h.secrets.set("test-primary-key-not-real", for: route.keychainAccount)
        }

        @Test func anOnDevicePrimaryIgnoresTheBackups() throws {
            let h = try SettingsHarness()
            try ModelRouteSetting(route: .appleOnDevice).save(to: h.store)
            let kept = ModelFallbackSetting(local: .builtIn)
            try kept.save(to: h.store)
            let m = model(h)
            #expect(m.summary.place == .onThisMac && !m.backupsInUse)
            #expect(m.fallback.local == .builtIn, "the saved backups still load")
            m.fallback.choose(provider: .openAI)             // incomplete, but not in use
            m.fallback.local = nil
            #expect(!m.modelsDirty)
            #expect(m.modelsMissing == nil)
            m.saveModels()
            #expect(m.notice?.hasPrefix("Saved") == true)
            #expect(ModelFallbackSetting.load(from: h.store) == kept, "kept, not used and not changed")
            #expect(h.secrets.all.isEmpty)
        }

        @Test func aHostedPrimaryFoldsTheBackupsIntoDirtyMissingAndSave() throws {
            let h = try SettingsHarness()
            try hostedPrimary(h)
            let health = backupAnswering()
            let m = model(h, health: health)
            #expect(m.backupsInUse && !m.modelsDirty && m.modelsMissing == nil)
            #expect(m.fallbackStatus?.activeName == "OpenAI", "the live status is read on reload")

            m.fallback.choose(provider: .openAI)
            #expect(m.modelsDirty)
            #expect(m.modelsMissing == "Paste the backup's API key.")
            m.fallback.apiKey = testKey
            #expect(m.modelsMissing == "Tick the box to accept that items are sent to OpenAI.")
            m.saveModels()
            #expect(m.notice == "Tick the box to accept that items are sent to OpenAI.")
            #expect(ModelFallbackSetting.load(from: h.store) == nil, "nothing saved while the backups are incomplete")
            m.fallback.consentTicked = true
            m.fallback.local = .appleOnDevice
            #expect(m.modelsMissing == nil)
            m.saveModels()
            #expect(m.notice?.hasPrefix("Saved") == true)
            let saved = try #require(ModelFallbackSetting.load(from: h.store))
            #expect(saved.consentedBackup?.kind == .openAI && saved.local == .appleOnDevice)
            #expect(h.secrets.all[try #require(saved.backup?.keychainAccount)] == testKey)
            #expect(h.secrets.all[ModelRoute.anthropic().keychainAccount] == "test-primary-key-not-real")
            #expect(health.status == nil && m.fallbackStatus == nil, "saving forgets the cooldowns and the status")
            #expect(h.calls.contains("models"))
            #expect(!m.modelsDirty && m.fallback.keySaved && m.fallback.apiKey.isEmpty)
        }

        @Test func savingKeepsTheBackupConsentsFirstDate() throws {
            let h = try SettingsHarness()
            try hostedPrimary(h)
            let route = ModelRoute.openAI()
            let first = backupNow.addingTimeInterval(-86_400 * 30)
            try ModelFallbackSetting(backup: route, backupConsent: try consent(route, at: first)).save(to: h.store)
            try h.secrets.set(testKey, for: route.withKeySlot("backup").keychainAccount)
            let m = model(h)
            #expect(m.fallback.keySaved && m.fallback.consentTicked && !m.modelsDirty)
            m.fallback.local = .builtIn
            #expect(m.modelsDirty && m.modelsMissing == nil)
            m.saveModels()
            let saved = try #require(ModelFallbackSetting.load(from: h.store))
            #expect(saved.backupConsent?.acceptedAt == first)
            #expect(saved.local == .builtIn)
        }

        @Test func theStatusFollowsModelHealth() throws {
            let h = try SettingsHarness()
            try hostedPrimary(h)
            let health = ModelHealth(now: { backupNow }, notify: false)
            let m = model(h, health: health)
            #expect(m.fallbackStatus == nil)
            _ = backupAnswering(health)
            m.refreshFallbackStatus()
            #expect(m.fallbackStatus?.line(timeZone: backupZone) == "Using backup: OpenAI since 21:26 — primary out of usage")
        }
    }

    // MARK: - Privacy

    @Suite struct Privacy {
        func lines(primary: ModelRouteSetting?, fallback: ModelFallbackSetting?) -> [PrivacyLine] {
            PrivacyReport.lines(accounts: [], classifier: ClassifierSetting(), summaries: primary, brief: BriefPreferences(),
                                glinerInstalled: false, fallback: fallback)
        }

        func hosted() throws -> ModelRouteSetting {
            ModelRouteSetting(route: .anthropic(), consent: try consent(.anthropic()))
        }

        @Test func aConsentedBackupLeavesAndSaysWhen() throws {
            let route = ModelRoute.openAI()
            let out = lines(primary: try hosted(), fallback: ModelFallbackSetting(backup: route, backupConsent: try consent(route)))
            let line = try #require(out.first { $0.title == "Backup assistant · OpenAI" })
            #expect(line.kind == .leaves)
            #expect(line.detail.hasPrefix("Only when the assistant model is out of usage or not answering: the same items go to OpenAI (api.openai.com) instead."))
            #expect(line.detail.contains("You accepted this on"))
            let titles = out.map(\.title)
            #expect(titles.firstIndex(of: "Backup assistant · OpenAI") == titles.firstIndex(of: "Assistant model · Anthropic").map { $0 + 1 },
                    "under the assistant model")
        }

        @Test func anUnconsentedBackupIsLeftOut() throws {
            let out = lines(primary: try hosted(), fallback: ModelFallbackSetting(backup: .openAI()))
            #expect(!out.contains { $0.title.hasPrefix("Backup") })
        }

        @Test func aBackupOnThisMacStays() throws {
            let out = lines(primary: try hosted(), fallback: ModelFallbackSetting(local: .appleOnDevice))
            let line = try #require(out.first { $0.title == "Backup on this Mac · Apple Intelligence" })
            #expect(line.kind == .stays)
            #expect(line.detail == "When the cloud models are not answering, the assistant runs on this Mac. Nothing leaves it.")
        }

        @Test func aLocalPrimaryAddsNothing() throws {
            let route = ModelRoute.openAI()
            let fallback = ModelFallbackSetting(backup: route, backupConsent: try consent(route), local: .builtIn)
            #expect(!lines(primary: ModelRouteSetting(route: .appleOnDevice), fallback: fallback).contains { $0.title.hasPrefix("Backup") })
            #expect(!lines(primary: nil, fallback: fallback).contains { $0.title.hasPrefix("Backup") })
            #expect(lines(primary: ModelRouteSetting(route: .appleOnDevice), fallback: fallback)
                    == lines(primary: ModelRouteSetting(route: .appleOnDevice), fallback: nil))
        }
    }

    // MARK: - Needs a hand

    @Suite struct NeedsAHand {
        func inputs(_ change: (inout HealthInputs) -> Void = { _ in }) -> HealthInputs {
            var i = HealthInputs(now: backupNow)
            i.timeZone = backupZone
            i.assistant = "Anthropic"
            change(&i)
            return i
        }

        @Test func noCardWhileABackupAnswers() {
            let r = HealthReport.build(inputs {
                $0.fallback = ModelFallbackStatus(active: .backup, activeName: "OpenAI", since: backupNow, primaryReason: .outOfUsage)
            })
            #expect(r.issues.isEmpty && !r.needsHand)
            let local = HealthReport.build(inputs {
                $0.fallback = ModelFallbackStatus(active: .local, activeName: "Apple Intelligence", since: backupNow, primaryReason: .network)
            })
            #expect(local.issues.isEmpty)
        }

        @Test func oneQuietCardWhenEveryModelFails() throws {
            let r = HealthReport.build(inputs {
                $0.fallback = ModelFallbackStatus(active: .primary, activeName: "Anthropic", since: backupNow, primaryReason: .outage, allFailedSince: backupNow)
            })
            #expect(r.issues.map(\.id) == ["assistant.fallback"])
            let card = r.issues[0]
            #expect(card.kind == .degraded && card.symbol == "sparkles" && card.title == "No model is answering")
            #expect(card.why == "The assistant model and its backups all failed. Summaries resume when one answers.")
            #expect(card.actions.map(\.fix) == [.settings(.models)])
            #expect(card.evidence == "No model is answering since 21:26")
            #expect(!r.needsHand, "degraded, not needs you")
        }

        @Test func thePrimarysCardSaysTheBackupsFailedToo() {
            let r = HealthReport.build(inputs {
                $0.assistantFailure = .noCredit
                $0.summaryError = "http(402, \"credit\")"
                $0.fallback = ModelFallbackStatus(active: .primary, activeName: "Anthropic", since: backupNow, primaryReason: .outOfUsage, allFailedSince: backupNow)
            })
            #expect(r.issues.map(\.id) == ["assistant.credit"], "one cause, one card")
            #expect(r.issues[0].why.hasSuffix(" The backups did not answer either."))
        }

        @Test func offlineIsTheOneLineNotACard() {
            let r = HealthReport.build(inputs {
                $0.offline = true
                $0.fallback = ModelFallbackStatus(active: .primary, activeName: "Anthropic", since: backupNow, primaryReason: .network, allFailedSince: backupNow)
            })
            #expect(r.issues.isEmpty && r.offline)
        }

        @MainActor @Test func theShellPassesTheRuntimesStatusToThePanel() {
            let shell = ShellModel(mail: MailViewModel(items: [], actions: PreviewMailActions()))
            shell.extras.runtimeHealth.assistant = "Anthropic"
            #expect(shell.healthInputs().fallback == nil && shell.extras.report.issues.isEmpty)
            let failed = ModelFallbackStatus(active: .primary, activeName: "Anthropic", since: backupNow, allFailedSince: backupNow)
            shell.extras.runtimeHealth.fallback = failed
            #expect(shell.healthInputs().fallback == failed)
            #expect(shell.extras.report.issues.map(\.id) == ["assistant.fallback"])
        }
    }

    // MARK: - Drawing

    @MainActor @Suite struct Drawing {
        /// Draws `view` at a backupNow width, letting it take the height it needs, and returns that height.
        func render(_ view: some View, width: CGFloat = 640) throws -> Int {
            let framed = VStack(alignment: .leading, spacing: 12) { view }
                .frame(width: width, alignment: .leading)
                .counterphaseTheme()
                .environment(\.apStaticRendering, true)
            let renderer = ImageRenderer(content: framed)
            renderer.scale = 1
            let image = try #require(renderer.cgImage)
            #expect(image.width == Int(width))
            return image.height
        }

        func section(_ draft: FallbackDraft, hosted: Bool = true, apple: Bool = true, builtIn: BackupModelsLayout.BuiltIn = .ready,
                     status: ModelFallbackStatus? = nil) -> some View {
            BackupModelsView(draft: .constant(draft), primaryHosted: hosted, appleAvailable: apple, builtIn: builtIn, status: status, tint: .blue)
        }

        @Test func theLayoutInEachState() {
            let onDevice = BackupModelsLayout(draft: FallbackDraft(), primaryHosted: false, appleAvailable: true, builtIn: .ready, status: nil)
            #expect(!onDevice.primaryHosted && !onDevice.showsBackupFields && onDevice.statusLine == nil)

            let none = BackupModelsLayout(draft: FallbackDraft(), primaryHosted: true, appleAvailable: true, builtIn: .ready, status: nil)
            #expect(!none.showsBackupFields && none.localOptions == [nil, .appleOnDevice, .builtIn])

            let noApple = BackupModelsLayout(draft: FallbackDraft(), primaryHosted: true, appleAvailable: false, builtIn: .hidden, status: nil)
            #expect(noApple.localOptions == [nil], "Apple only when ready; the built-in model only where it runs")

            var picked = completeDraft()
            picked.local = .builtIn
            let notDownloaded = BackupModelsLayout(draft: picked, primaryHosted: true, appleAvailable: false, builtIn: .notDownloaded, status: nil)
            #expect(notDownloaded.showsBackupFields && notDownloaded.localOptions == [nil, .builtIn])
            #expect(notDownloaded.builtInNote == "Download it in the assistant model's on-device options first.")

            let status = ModelFallbackStatus(active: .local, activeName: "Apple Intelligence", since: backupNow, primaryReason: .outOfUsage)
            let using = BackupModelsLayout(draft: picked, primaryHosted: true, appleAvailable: true, builtIn: .ready, status: status, timeZone: backupZone)
            #expect(using.builtInNote == nil)
            #expect(using.statusLine == "Using Apple Intelligence on this Mac since 21:26 — primary out of usage")
        }

        @Test func theSectionDrawsInEachState() throws {
            let onDevice = try render(section(FallbackDraft(), hosted: false))
            let none = try render(section(FallbackDraft()))
            var openAI = FallbackDraft()
            openAI.choose(provider: .openAI)
            let backup = try render(section(openAI))
            let complete = try render(section(completeDraft()))
            var builtIn = completeDraft()
            builtIn.local = .builtIn
            let notDownloaded = try render(section(builtIn, builtIn: .notDownloaded))
            let status = ModelFallbackStatus(active: .backup, activeName: "OpenAI", since: backupNow, primaryReason: .rateLimited)
            let withStatus = try render(section(completeDraft(), status: status))
            let allFailed = try render(section(completeDraft(),
                                               status: ModelFallbackStatus(active: .primary, activeName: "Anthropic", since: backupNow, allFailedSince: backupNow)))

            #expect(onDevice < none, "an on-device assistant model shows one note")
            #expect(none < backup, "a chosen backup shows its model, key and box")
            #expect(complete == backup, "the same rows, complete or not")
            #expect(notDownloaded > complete, "the built-in model's note")
            #expect(withStatus > complete && allFailed == withStatus, "the quiet line, only with a status")
        }

        @Test func theUsagePaneShowsTheLineOnlyWithAStatus() throws {
            let h = try SettingsHarness()
            let health = ModelHealth(now: { backupNow }, notify: false)
            var s = h.services
            s.modelHealth = health
            let m = SettingsModel(services: s)
            let quiet = try render(UsagePane(model: m, tint: .blue))
            #expect(m.fallbackStatus == nil)
            _ = backupAnswering(health)
            m.refreshFallbackStatus()
            #expect(m.fallbackStatus != nil)
            let line = try render(UsagePane(model: m, tint: .blue))
            #expect(line > quiet)
        }
    }
}
