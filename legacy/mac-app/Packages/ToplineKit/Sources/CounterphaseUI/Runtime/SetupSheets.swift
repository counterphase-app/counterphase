// The app's window on live data: onboarding on first launch, then the shell; Settings in its own scene. (The plain
// account and model sheets that stood here until M9 are replaced by onboarding and Settings.)

import SwiftUI
import CounterphaseConfig
import CounterphaseMail
import CounterphaseModels
import CounterphaseStore
import ToplineSecrets
import ToplineSources

/// The app on live data: onboarding until it is done, then the shell, a sync on launch and on every return to the app.
public struct CounterphaseLiveView: View {
    @Bindable var runtime: CounterphaseRuntime
    @State private var onboarding: OnboardingFlow?
    @Environment(\.openSettings) private var openSettings

    public init(runtime: CounterphaseRuntime) { self.runtime = runtime }

    public var body: some View {
        Group {
            if runtime.needsOnboarding {
                if let onboarding {
                    OnboardingView(flow: onboarding)
                } else {
                    Color.clear.frame(minWidth: OnboardingView.minimumSize.width, minHeight: OnboardingView.minimumSize.height)
                        .onAppear { onboarding = OnboardingFlow(services: .live(runtime: runtime)) }   // one flow per run
                }
            } else {
                CounterphaseRootView(model: runtime.shell)
                    .id(runtime.config.values.textScale)   // APType reads the scale when views are built
                    .task { await runtime.start() }      // activation, wake and network: the runtime's MailScheduler
                    .onboardingReplay(runtime: runtime)  // developer only: Help → Replay Onboarding…
            }
        }
        .counterphaseTheme()
        .environment(\.apDarkStyle, runtime.appearance.darkStyle)
        .environment(\.apConfig, runtime.config.values)
        .environment(runtime.config)
        .onAppear { runtime.openSettings = { openSettings() } }
        .reportProblemSheet($runtime.reporting)              // Help → Report a Problem… (Support/ReportProblemSheet.swift)
        .onChange(of: runtime.needsOnboarding) { _, now in if now { onboarding = nil } }
    }
}

/// The Settings scene's content: one model per window, read fresh from the store each time it opens.
public struct CounterphaseSettingsScene: View {
    var runtime: CounterphaseRuntime
    @State private var model: SettingsModel?

    public init(runtime: CounterphaseRuntime) { self.runtime = runtime }

    public var body: some View {
        Group {
            if let model { CounterphaseSettingsView(model: model) } else { Color.clear }
        }
        .counterphaseTheme()
        .environment(\.apDarkStyle, runtime.appearance.darkStyle)
        .environment(\.apConfig, runtime.config.values)
        .environment(runtime.config)
        // Records the window, so sheets and panels opened from Settings attach to it (Components/WindowAnchor.swift).
        .background(SettingsWindowReader())
        .onAppear {
            let addAgent = runtime.addAgentRequested
            runtime.addAgentRequested = false
            model = Self.opened(model, pane: runtime.settingsPane, addAgent: addAgent, remember: { [weak runtime] in runtime?.settingsPane = $0 }) {
                SettingsModel(services: .live(runtime: runtime), staged: true)
            }
        }
        .onChange(of: runtime.settingsPane) { _, pane in if model?.pane != pane { model?.pane = pane } }
        // Settings was already open when the Agents page asked for "Add an agent…".
        .onChange(of: runtime.addAgentRequested) { _, asked in
            guard asked, let model else { return }
            runtime.addAgentRequested = false
            model.pane = .agents
            model.startAddingAgent()
        }
    }

    /// The model when the window (re)appears: the same one if there is one, read fresh from the store, on the pane the
    /// runtime remembers. The reader's own pane choices go back to the runtime, so a reappearance (after a picker, a
    /// sign-in or closing and reopening) does not jump back to the pane Settings was first opened on (3 December 2026).
    /// - Parameter addAgent: the Agents page asked for "Add an agent…": the set-up sheet opens with the window.
    static func opened(_ existing: SettingsModel?, pane: SettingsPane, addAgent: Bool = false,
                       remember: @escaping @MainActor (SettingsPane) -> Void, make: () -> SettingsModel) -> SettingsModel {
        // A new model has just read the store; only one that existed reads it again (it used to be read twice).
        let m: SettingsModel
        if let existing { existing.reload(staged: true); m = existing } else { m = make() }
        m.paneChanged = nil
        m.pane = pane
        m.paneChanged = remember
        if addAgent { m.startAddingAgent() }
        return m
    }
}

extension SettingsServices {
    public static func live(runtime: CounterphaseRuntime) -> SettingsServices {
        let keychain = KeychainStore.counterphase
        let credentials = KeychainMailCredentials(keychain: keychain)
        var services = SettingsServices(
            store: runtime.store, secrets: keychain, wiper: keychain, connection: MailConnectionTester(),
            storedPassword: { try? credentials.password(for: $0) },
            saveAccount: { [weak runtime] a, password in try runtime?.addAccount(a, password: password) },
            removeAccount: { [weak runtime] id in try runtime?.removeAccount(id, credentials: credentials) },
            modelsChanged: { [weak runtime] in runtime?.modelsChanged() },
            preferencesChanged: { [weak runtime] in runtime?.loadPreferences() },
            profileChanged: { [weak runtime] in runtime?.profileChanged() },
            afterWipe: { [weak runtime] in runtime?.afterWipe() },
            models: { try? GLiNERModelStore.applicationSupport() },
            installGLiNER: { progress in try await GLiNERModelStore.applicationSupport().install(progress: progress) },
            detector: LocalServerDetector(), appleAvailable: { AppleFoundationProvider.systemModel() != nil },
            readPrototype: { try PrototypeImport.read(folder: $0) })
            .withOutThere(runtime: runtime)
            .withWipeFiles(.live())
        services.grokAvailabilityChanged = { [weak runtime] in
            runtime?.refreshGrokAvailability()
        }
        services.beforeWipe = { [weak runtime] in await runtime?.prepareForWipe() }
        services.storageCleared = { [weak runtime] kinds in runtime?.storageCleared(kinds) }
        return services
    }

    func withWipeFiles(_ files: WipeFiles) -> SettingsServices {
        var s = self
        s.wipeFiles = files
        return s
    }

    /// R2-D: Agents and Out there changes reach the runtime; Compare uses the runtime's session.
    func withOutThere(runtime: CounterphaseRuntime) -> SettingsServices {
        var s = self
        s.sourcesChanged = { [weak runtime] in runtime?.sourcesChanged($0) }
        s.dispatch = runtime.shell.dispatch
        s.agentDetection = .live
        s.agentsChanged = { [weak runtime] in runtime?.agentsChanged() }
        s.checkT3ReplyKey = { grant, key in await T3ReplyClient.granted(grant).check(token: key) }
        s.handover = runtime.shell.knowledge
        s.push = runtime.shell.agents.push
        s.agentEmail = runtime.shell.agents.email
        s.taskApps = runtime.shell.tasks
        s.readwise = runtime.shell.readwise
        s.taught = runtime.shell.taught
        s.noticed = runtime.taughtNoticing()
        s.learning = runtime.learningCounts()
        s.quickAdd = runtime.shell.upcoming.quickAdd
        s.compare = runtime.compare
        s.onDevice = runtime.onDevice
        s.telegram = runtime.telegram   // R3-C
        s.grokHTTP = runtime.grokHTTP
        s.config = { [weak runtime] in runtime?.config.values ?? .defaults }
        s.mailMaintenance = runtime.mailMaintenance
        s.reportProblem = { [weak runtime] in runtime?.makeReportProblem() }
        s.signInOutlook = { account in
            try await OutlookSignInLive.signIn(account, preferSettings: true)
        }
        s.mastodonWebAuth = SocialSignInLive.webAuth
        s.storage = .live
        s.updates = runtime.updates
        s.updatesOffReason = runtime.updatesOffReason
        return s
    }
}

/// Shared Microsoft OAuth sign-in flow for Settings and Onboarding.
/// Passes `login_hint` + `select_account` so Microsoft never silently reuses a different cached account,
/// and retries the post-auth IMAP check briefly to ride out Exchange Online's brand-new-token propagation delay.
@MainActor
enum OutlookSignInLive {
    static func signIn(_ account: MailAccount, preferSettings: Bool) async throws -> ConnectionTestResult {
        guard let client = KeychainMailCredentials.oauth(account) else { throw MailWriteError.unknownAccount }
        let params: [String: String] = account.username.isEmpty
            ? ["prompt": "select_account"]
            : ["login_hint": account.username, "prompt": "select_account"]
        try await client.signIn(using: OAuthBrowser.authorizer(presentationAnchor: {
            WindowAnchor.current(preferSettings: preferSettings) ?? NSWindow()
        }), scopes: client.configuration.scopes, parameters: params)
        guard let login = try await KeychainMailCredentials().login(for: account) else { throw MailWriteError.missingPassword }
        let tester = MailConnectionTester()
        var result = await tester.test(account, login: login)
        // Try again only for what may pass by itself (the new token propagating, a dropped connection); a refusal that
        // will not change, or a cancelled sign-in, ends here. Cancelling while waiting throws CancellationError.
        for delay in [Duration.milliseconds(1500), .milliseconds(2500)] where !result.ok && result.transient {
            try await Task.sleep(for: delay)
            result = await tester.test(account, login: login)
        }
        return result
    }
}

/// The system's browser sheet for "Sign in with Mastodon": the same ASWebAuthenticationSession Outlook's sign-in uses,
/// over the Settings window when it is open (sign-in starts there), else the onboarding window. It shares Safari's cookies, so a reader already signed in to their server only approves.
enum SocialSignInLive {
    static let webAuth: MastodonWebAuth = { authorize, _ in
        let browser = OAuthBrowser.authorizer(presentationAnchor: { WindowAnchor.current(preferSettings: true) ?? NSWindow() })
        return try await browser(URL(string: MastodonOAuth.redirectURI)!) { _ in authorize }.callback
    }
}

/// Shown when the store could not be opened: the reason, nothing else.
public struct CounterphaseStartupFailure: View {
    let reason: String
    public init(reason: String) { self.reason = reason }
    public var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Counterphase could not open its data").font(.headline)
            Text(reason).foregroundStyle(.secondary)
        }
        .padding(32)
        .frame(minWidth: 600, minHeight: 300)
    }
}
