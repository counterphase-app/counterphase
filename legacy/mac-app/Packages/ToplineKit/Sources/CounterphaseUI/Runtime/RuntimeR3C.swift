// R3-C wiring on the runtime: Telegram channels fetched when due (their own pace and backoff),
// Telegram messages read when signed in, "waiting on you" handed to the Brief. Kept apart from CounterphaseRuntime.swift,
// which has three one-line hooks (the `telegram` property, `configureR3C()` and `refreshConnections()`).

import Foundation
import CounterphaseMail
import CounterphaseModels
import CounterphaseStore
import ToplineSecrets

extension CounterphaseRuntime {
    /// The app's Telegram connection: the Keychain through the app's secret store, the database in the container.
    static func liveTelegram(store: CounterphaseStore, now: @escaping @Sendable () -> Date) -> TelegramConnection {
        TelegramConnection(client: UnavailableTelegramClient(), secrets: KeychainStore.counterphase,
                           store: store, now: now)
    }

    func configureR3C() {
        let store = store, now = deps.now
        let telegram = self.telegram
        shell.social.messages = telegram
        shell.brief.openOutThere = { [weak self] in self?.select(.social) }
        telegram.waitingChanged = { [weak self] waiting in self?.shell.brief.messagesWaiting = waiting }
        telegram.summarise = { [weak self] digests in
            // Telegram's terms restrict AI use of its content: no gists unless the reader turned them on.
            guard SourcePolicy.load(from: store).telegramAI else { return [:] }
            guard let model = try? self?.deps.summaries(store) else { return [:] }
            return await TelegramGists.write(digests, store: store, model: model, now: now())
        }
        track { if telegram.hasCredentials { await telegram.connect() } }
    }

    /// Built-in connections due now, then Out there read again; Telegram messages when signed in.
    func refreshConnections() {
        track { [weak self] in await self?.fetchConnections() }
    }

    /// The same, awaitable; one pass at a time (a connection just added is due at once).
    func fetchConnections() async {
        await connectionsPass.run { [weak self] in await self?.connectionsOnce() }
    }

    private func connectionsOnce() async {
        let store = store, http = connectionHTTP, now = deps.now
        let telegram = self.telegram
        let activity = shell.activity
        activity.set(.social, "connections", ActivityText.fetchingPosts)
        let fetched = await Task.detached { await ConnectionRefresher(store: store, http: http).refresh(now: now()) }.value
        if fetched > 0 { await shell.social.refresh() }
        if telegram.isConnected { await telegram.refresh() }
        activity.set(.social, "connections", nil)
    }
}

/// One gist per busy group through the configured summary model, which carries its own consent (a cloud model is
/// built only with the reader's agreement). Runs on a scratch database; usage rows are copied back. Nothing is kept.
enum TelegramGists {
    static func write(_ digests: [TelegramDigest], store: CounterphaseStore, model: ConfiguredModel, now: Date, limit: Int = 6) async -> [Int64: String] {
        guard let scratch = try? ScratchSummaries.database() else { return [:] }
        let engine = CounterphaseModels.SummaryEngine(model: model, database: scratch, context: ProfilePreferences.load(from: store), now: { now })
        var out: [Int64: String] = [:]
        for d in digests.prefix(limit) where d.count >= 3 || d.mentionsYou {
            let text = d.recent.map { "\($0.senderName): \($0.text)" }.joined(separator: "\n")
            let input = SummaryInput(messageID: -d.chatID, fromName: d.title, fromAddr: "telegram", subject: d.line,
                                     ts: Int(d.latest.timeIntervalSince1970), text: String(text.suffix(4000)))
            if let s = try? await engine.summarise(input, priority: .recent), !s.fallback { out[d.chatID] = s.summary }
        }
        ScratchSummaries.copyUsage(from: scratch, to: store)
        return out
    }
}
