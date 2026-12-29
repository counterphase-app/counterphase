// The Reading list on the runtime (3 December 2026): the app's store, Settings → Feeds → Videos, and the occasional
// tidy on the assistant route ("Summaries and drafts"), read when each pass starts so a model changed in Settings
// applies at once. Kept apart from the shared runtime files so it merges cleanly.

import Foundation
import CounterphaseCore
import CounterphaseModels
import CounterphaseStore
import ToplineSecrets

extension CounterphaseRuntime {
    func configureReadingList() {
        let store = store, deps = deps
        let list = shell.readingList
        list.store = store
        list.now = deps.now
        // One Videos setting for Feeds and the Reading list (Settings → Feeds).
        list.videoOpening = { FeedVideoSetting.playsHere() ? .inApp : .browser }
        let model: @Sendable () -> ConfiguredModel? = { (try? deps.summaries(store)) ?? nil }
        let tidy: @MainActor ([ReadingTidyInput]) async -> ReadingTidyResult? = { inputs in
            guard let m = model() else { return nil }
            return await ReadingTidyEngine(model: m, database: store.db, now: deps.now).tidy(inputs)
        }
        list.tidyModel = tidy
        // A saved mail's body for the reader on the right, read from the store when Mail has not loaded it (kept while
        // the mail is saved, archived or not); remote pictures follow Settings → Mail as in the Mail reader.
        let data = data
        list.loadMailBody = { [weak self] id in
            guard let self else { return nil }
            if let html = self.bodies[id] { return html }
            let item = self.shell.mail.items.first { $0.id == id }
            let remote = item.map { self.remoteImagesLoad(for: $0) } ?? false
            let doc = try? await Task.detached { try data.bodyDocument(id, remoteImages: remote) }.value
            guard let doc = doc ?? nil else { return nil }
            self.bodies[id] = doc.html
            self.hiddenImages[id] = doc.hidden
            return doc.html
        }
        list.tidyAvailable = { model() != nil }
        // Readwise Reader (Settings → Accounts): Later comes in, Q saves and Done go out, when the reader switched it on.
        let readwise = ReadwiseSync.live(store: store, secrets: KeychainStore.counterphase, now: deps.now)
        readwise.listChanged = { [weak list] in list?.reload(); list?.changed?() }
        list.onSaved = { [weak readwise] in readwise?.saved($0) }
        list.onStatusChanged = { [weak readwise] in readwise?.statusChanged($0, to: $1) }
        shell.readwise = readwise
        Task { await readwise.syncIfDue() }
        list.reload()
        list.refreshTidyReady()
        Task { await list.tidyIfDue() }
    }
}
