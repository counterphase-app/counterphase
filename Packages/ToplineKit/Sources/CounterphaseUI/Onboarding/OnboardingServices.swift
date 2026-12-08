// The app's onboarding services: the runtime's store and sources, the Keychain, the read-only connection test,
// "Sign in with Microsoft", the GLiNER download, the loopback server probe, Apple's on-device model check, the cloud
// key check, who the owner is, and the default folder for files.

import Foundation
import AppKit
import CounterphaseCore
import CounterphaseDispatch
import CounterphaseMail
import CounterphaseModels
import CounterphaseStore
import ToplineSecrets
import ToplineSources

extension OnboardingServices {
    public static func live(runtime: CounterphaseRuntime) -> OnboardingServices {
        let reminders = runtime.deps.reminders, events = runtime.deps.events, store = runtime.store
        var services = OnboardingServices(
            store: store,
            secrets: KeychainStore.counterphase,
            connection: MailConnectionTester(),
            saveAccount: { [weak runtime] account, password in try runtime?.addAccount(account, password: password) },
            glinerInstalled: { (try? GLiNERModelStore.applicationSupport().isInstalled) ?? false },
            installGLiNER: { progress in try await GLiNERModelStore.applicationSupport().install(progress: progress) },
            detector: LocalServerDetector(),
            appleAvailable: { AppleFoundationProvider.systemModel() != nil },
            reminders: { ask in ask ? await reminders.requestAccess() : await reminders.permission() },
            calendar: { ask in ask ? await events.requestAccess() : await events.permission() },
            modelsChanged: { [weak runtime] in runtime?.modelsChanged() },
            startPull: { [weak runtime] in await runtime?.start() },
            pullStatus: { [weak runtime] in
                PullStatus(running: runtime?.cycling ?? false, messages: (try? store.messageCount()) ?? 0, error: runtime?.lastError)
            },
            finish: { [weak runtime] in runtime?.finishOnboarding() })
        services.setUpFolders = { [weak runtime] choice in
            guard let folders = runtime?.shell.knowledge.folders else { return (false, "") }
            // Onboarding sets the default silently: never an open panel; if macOS refuses, the first save asks.
            let r = choice == .useDefault ? folders.useDefaultFolder(panel: false) : folders.apply(choice)
            return (r.ok, r.message)
        }
        services.currentFolders = { [weak runtime] in
            guard let folders = runtime?.shell.knowledge.folders else { return nil }
            return Self.folderChoice(folders.settings, defaultRoot: folders.defaultRoot.path)
        }
        services.testKey = { route, key in await CloudKeyCheck.test(route, key: key) }
        services.owner = { (try? RuntimeStore(store).ownerIdentity()) ?? .unknown }
        services.systemName = { NSFullUserName() }
        services.languages = { Locale.preferredLanguages }
        services.region = { Locale.current.region?.identifier ?? "" }
        services.sourcesChanged = { [weak runtime] in runtime?.sourcesChanged($0) }
        services.profileChanged = { [weak runtime] in runtime?.profileChanged() }
        services.handoverChanged = { [weak runtime] in runtime?.shell.knowledge.refreshAvailability() }
        services.firstLook = { [weak runtime] in FirstLook.make(from: runtime?.shell.mail.ownerItems ?? []) }
        services.signInOutlook = { account in
            guard let client = KeychainMailCredentials.oauth(account) else { throw MailWriteError.unknownAccount }
            try await client.signIn(using: OAuthBrowser.authorizer(presentationAnchor: { WindowAnchor.current() ?? NSWindow() }))
            guard let login = try await KeychainMailCredentials().login(for: account) else { throw MailWriteError.missingPassword }
            return await MailConnectionTester().test(account, login: login)
        }
        services.outlookOverride = { [weak runtime] in
            runtime?.config.values.outlookClientID ?? ((try? store.setting(SettingsModel.outlookClientIDKey)) ?? nil)
        }
        services.openSettings = { [weak runtime] in runtime?.showSettings(.general) }
        services.onDevice = runtime.onDevice
        return services
    }

    /// A replay over the running app: the same services, except that nothing is pulled and finishing only closes it.
    public static func replay(runtime: CounterphaseRuntime, close: @escaping @MainActor () -> Void) -> OnboardingServices {
        var services = live(runtime: runtime)
        services.startPull = {}
        services.finish = close
        return services
    }

    /// The saved folders as one of the step's three choices; nil when nothing is set up yet.
    static func folderChoice(_ settings: KnowledgeSettings, defaultRoot: String) -> FolderSetupChoice? {
        if settings.needsSetup { return nil }
        if settings.folder != nil || !settings.folderPath.isEmpty { return .obsidian }
        return settings.rootPath == defaultRoot || settings.rootPath.isEmpty ? .useDefault : .chooseAnother
    }
}

/// Checks a pasted API key by asking the provider for something that needs it and costs nothing: its model list (or,
/// at OpenRouter, the key's own record, since its model list is public). Only the key is sent, through the pinned
/// session every hosted request uses. Paths are from each provider's documentation; none has met a live endpoint here,
/// so a check that cannot finish never blocks: the reader can keep the key anyway.
public enum CloudKeyCheck {
    /// The request that checks `key` for `route`, or nil for a route that has no key to check.
    public static func request(for route: ModelRoute, key: String) -> URLRequest? {
        guard let base = route.endpoint else { return nil }
        var request: URLRequest
        switch route.kind {
        case .appleOnDevice, .builtIn:
            return nil
        case .anthropic:
            request = URLRequest(url: base.appending(path: "v1/models"))
            request.setValue(key, forHTTPHeaderField: "x-api-key")
            request.setValue("2023-06-01", forHTTPHeaderField: "anthropic-version")
        case .openRouter:
            request = URLRequest(url: base.appending(path: "key"))
            request.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization")
        case .openAI, .google, .xai, .openAICompatible:
            request = URLRequest(url: base.appending(path: "models"))
            request.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization")
        }
        request.httpMethod = "GET"
        request.timeoutInterval = 12
        return request
    }

    /// Nil when the status says the key works; otherwise what to tell the reader.
    public static func problem(status: Int, provider: String) -> String? {
        switch status {
        case 200..<300: nil
        case 401, 403: "\(provider) did not accept that key. Check that it was copied whole."
        case 429: "\(provider) is limiting requests just now. The key may still be fine."
        default: "The key could not be checked (\(provider) answered \(status))."
        }
    }

    public static func test(_ route: ModelRoute, key: String, session: URLSession? = nil) async -> String? {
        guard let request = request(for: route, key: key), let url = request.url else { return nil }
        do {
            let (_, response) = try await (session ?? ModelSessions.session(for: url)).data(for: request)
            guard let http = response as? HTTPURLResponse else { return "The key could not be checked." }
            return problem(status: http.statusCode, provider: route.providerName)
        } catch {
            return "The key could not be checked: \(route.providerName) did not answer. Are you online?"
        }
    }
}
