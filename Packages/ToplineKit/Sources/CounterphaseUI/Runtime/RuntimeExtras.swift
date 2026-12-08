// The side panel's sections on the runtime (Side/ExtrasModel.swift): what only the runtime knows for Needs a hand
// (each account's run of failed syncs, the last summary request's typed failure, the network path, Calendar access),
// Spending's orders from order and receipt mail, Quick note's store and the sections' preferences. Everything is
// updated where the runtime already does the work (after a sync, a summary request, a reload); nothing polls.

import Foundation
import GRDB
import CounterphaseCore
import CounterphaseMail
import CounterphaseModels
import CounterphaseStore

/// The amount found in each order mail, so a reload reads only new mail's text. Bounded; cleared when full. It is the
/// quick copy of the store's `order_amount`, which is what survives a relaunch and the text being pruned.
final class OrderAmountCache: @unchecked Sendable {
    static let shared = OrderAmountCache()
    init() {}
    private struct Entry { var amount: OrderAmount?; var number: String? }
    private let lock = NSLock()
    private var entries: [Int64: Entry] = [:]
    func get(_ id: Int64) -> OrderAmount?? { lock.withLock { entries[id].map(\.amount) } }
    /// The order number the mail's text gave when it was read.
    func number(_ id: Int64) -> String? { lock.withLock { entries[id]?.number } }
    func put(_ id: Int64, _ a: OrderAmount?, number: String? = nil) {
        lock.withLock {
            if entries.count > 2000 { entries.removeAll() }
            entries[id] = Entry(amount: a, number: number)
        }
    }
    func clear() { lock.withLock { entries.removeAll() } }
}

extension RuntimeStore {
    /// Orders with a stated amount in delivery and receipt mail since `since`. Only mail that still has a live copy
    /// outside Trash counts: archived orders stay, deleted ones leave (as for the trackers, `trackerMail`).
    ///
    /// The amount is read from the mail's text once and kept in the store (`order_amount`), because the text is pruned
    /// after the mail leaves the inbox: an archived order must still count after `pruneBodies` and a relaunch. So each
    /// mail is looked up in the cache, then in the store, and only then is its text read. A reading is kept only once
    /// the text was there to read: mail that has just landed has no body yet, and its amount must still be found when
    /// the body arrives.
    func spendingOrders(since: Timestamp, cache: OrderAmountCache = .shared) throws -> [SpendingOrder] {
        let rows = try db.read { db in
            try Row.fetchAll(db, sql: """
                SELECT m.id, m.from_name, m.from_addr, m.subject, m.snippet, m.ts, d.detail, d.category
                FROM decision d JOIN message m ON m.id = d.msg_id
                WHERE d.category IN ('delivery', 'receipt') AND m.ts >= ?
                  AND EXISTS (
                      SELECT 1 FROM location l
                      WHERE l.msg_id = m.id AND l.gone_at IS NULL AND l.role <> 'trash'
                  )
                ORDER BY m.ts, m.id
                """, arguments: [since]).map { r in
                TrackerMail(id: r["id"], fromName: r["from_name"], fromAddr: r["from_addr"], subject: r["subject"], snippet: r["snippet"],
                            ts: r["ts"], junk: Self.detail(r["detail"]).junk, category: r["category"])
            }
        }
        let unknown = rows.filter { cache.get($0.id) == nil }.map(\.id)
        let kept = try store.orderAmounts(ids: unknown)
        for (id, reading) in kept { cache.put(id, reading.amount, number: reading.number) }
        let missing = unknown.filter { kept[$0] == nil }
        var texts: [Int64: String] = [:]
        if !missing.isEmpty {
            try db.read { db in
                for chunk in stride(from: 0, to: missing.count, by: 200).map({ Array(missing[$0..<min($0 + 200, missing.count)]) }) {
                    let marks = chunk.map { _ in "?" }.joined(separator: ",")
                    for r in try Row.fetchAll(db, sql: "SELECT msg_id, text FROM body WHERE msg_id IN (\(marks))", arguments: StatementArguments(chunk)) {
                        texts[r["msg_id"]] = r["text"]
                    }
                }
            }
        }
        let mail = rows.map { m in
            var m = m
            m.text = texts[m.id]
            return m
        }
        let byID = Dictionary(mail.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        var fresh: [StoredOrderAmount] = []
        let orders = OrderSpending.orders(mail, cache: { cache.get($0) }, number: { cache.number($0) }, store: { id, amount in
            let read = !(texts[id] ?? "").isEmpty
            guard amount != nil || read else { return }
            let number = byID[id].flatMap(OrderSpending.orderNumber)
            cache.put(id, amount, number: number)
            if read { fresh.append(StoredOrderAmount(msgID: id, amount: amount, number: number)) }
        })
        if !fresh.isEmpty { try? store.saveOrderAmounts(fresh) }
        return orders
    }
}

extension CounterphaseRuntime {
    /// At launch and when Settings saves: the sections' preferences, the notes, and the fixes only the runtime can run.
    func loadExtras() {
        let extras = shell.extras
        // Sections the record has not met get their first look once (ExtrasPreferences.meeting): what you had on the
        // Brief (the Pomodoro, the Sound widget, a growing bonsai) shows open; the rest shows folded; a bonsai you
        // turned down stays hidden. The old records are only read.
        // The glance sections (4 December 2026) meet the chips in force (counterphase.toml's, else Settings'): a section
        // with one of your chips shows open at the top; the rest wait in "Add a section…". Someone whose chips moved is
        // told once on the Brief (`SideMoveNotice`).
        let stored = store.preference(ExtrasPreferences.key, default: ExtrasPreferences())
        let chips = BriefChipResolution.chips(briefPreferences, file: config.values.briefChips)
        let legacy = ExtrasLegacy(focus: store.preference(FocusToolPreferences.key, default: FocusToolPreferences()),
                                  bonsai: store.preference(BonsaiPreferences.key, default: BonsaiPreferences()), chips: chips)
        let prefs = stored.meeting(legacy)
        if prefs != stored { try? store.setSetting(ExtrasPreferences.key, json: prefs) }
        if !stored.met.contains(.clocks), !legacy.glances.isEmpty, stored.met.contains(.needsAHand) {
            sideMove.markDue(at: deps.now())
            applyBriefSettings()
        }
        extras.load(prefs)
        extras.savePreferences = { [weak self] p in try? self?.store.setSetting(ExtrasPreferences.key, json: p) }
        // The left menu's order (Shell/SidebarOrder.swift): moves in the menu save at once; Settings saves and reloads.
        shell.loadSidebar(store.preference(SidebarPreferences.key, default: SidebarPreferences()))
        shell.saveSidebar = { [weak self] p in try? self?.store.setSetting(SidebarPreferences.key, json: p) }
        let auditStore = store
        let recordAudit: @Sendable (SecurityAuditEntry) -> Void = { entry in
            Task.detached(priority: .utility) {
                try? auditStore.appendSecurityAudit(entry)
            }
        }
        shell.recordSecurityAudit = recordAudit
        shell.knowledge.recordSecurityAudit = recordAudit
        SafeOpen.onAudit = recordAudit
        shell.retrySummaries = { [weak self] in self?.retrySummaries() }
        if shell.openSettings == nil { shell.openSettings = { [weak self] pane in self?.showSettings(pane) } }
        if !(extras.notesStore is StoreQuickNotes) { extras.useNotes(StoreQuickNotes(store: store)) }
        scheduler?.networkChanged = { [weak self] offline in self?.networkChanged(offline: offline) }
        watchModelHealth()
    }

    /// The assistant model's backups for Needs a hand: read now, then whenever `ModelHealth` says it changed (posted
    /// on any thread; read on the main queue). One observer for the runtime's life.
    func watchModelHealth() {
        noteModelHealth()
        guard modelHealthObserver == nil else { return }
        modelHealthObserver = NotificationCenter.default.addObserver(forName: ModelHealth.didChange, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.noteModelHealth() }
        }
    }

    func noteModelHealth() {
        let status = ModelHealth.shared.status
        if shell.extras.runtimeHealth.fallback != status { shell.extras.runtimeHealth.fallback = status }
    }

    /// Needs a hand's "Try again" on the assistant: forget the failure and ask for the summaries again.
    func retrySummaries() {
        modelsChanged()
    }

    /// The account names a card uses: "iCloud", "Gmail"; the address when two share a provider.
    static func accountName(_ a: MailAccount, among all: [MailAccount]) -> String {
        let provider: String = switch a.provider {
        case .icloud: "iCloud"
        case .gmail: "Gmail"
        case .outlook: "Outlook"
        case .other: a.host
        }
        return all.filter { $0.provider == a.provider }.count > 1 ? a.username : provider
    }

    /// After each sync: each account's run of failures (a good sync ends it), from the reports.
    func noteHealth(_ reports: [AccountSyncReport]) {
        let now = deps.now()
        let previous = Dictionary(shell.extras.runtimeHealth.mail.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        var rows: [MailAccountHealth] = []
        for a in accounts {
            var h = previous[a.id] ?? MailAccountHealth(id: a.id, name: "")
            h.name = Self.accountName(a, among: accounts)
            h.oauth = a.usesOAuth
            if let r = reports.first(where: { $0.account == a.id }) {
                let error = r.error ?? r.folders.first { $0.error != nil && $0.folder.uppercased() == "INBOX" }?.error
                if let error, MailFailure.classify(error) != .busy {
                    h.failures += 1
                    h.failingSince = h.failingSince ?? now
                    h.lastError = error
                } else if error == nil {
                    h.failures = 0
                    h.failingSince = nil
                    h.lastError = nil
                    h.lastSynced = now
                }
            }
            rows.append(h)
        }
        if shell.extras.runtimeHealth.mail != rows { shell.extras.runtimeHealth.mail = rows }
    }

    /// A summary request's outcome: nil after a good one.
    func noteSummaryOutcome(_ error: (any Error)?) {
        let failure = error.map(AssistantFailure.init)
        if shell.extras.runtimeHealth.assistantFailure != failure { shell.extras.runtimeHealth.assistantFailure = failure }
    }

    /// With the footer: the assistant's name and state, the last summary error, the feed count, Calendar access.
    func updateHealth() {
        var h = shell.extras.runtimeHealth
        if summariesName == "none" {
            h.assistant = nil
            h.assistantRouteProblem = nil
        } else if summariesName.hasPrefix("not available (") {
            h.assistant = "The assistant"
            // An on-device model still downloading, or Apple's being prepared, is not a problem to raise.
            h.assistantRouteProblem = shell.mail.assistantPreparing ? nil : String(summariesName.dropFirst(15).dropLast())
        } else {
            h.assistant = summariesName
            h.assistantRouteProblem = nil
        }
        h.summaryError = summaryError
        if summaryError == nil { h.assistantFailure = nil }
        let note = summaryNote(failure: h.assistantFailure)
        if shell.mail.summaryNote != note { shell.mail.summaryNote = note }
        h.feeds = ((try? FeedStore(store.db).feeds()) ?? []).count
        if h != shell.extras.runtimeHealth { shell.extras.runtimeHealth = h }
        let events = deps.events
        Task { [weak self] in
            let p = await events.permission()
            guard let self, self.shell.extras.runtimeHealth.calendar != p else { return }
            self.shell.extras.runtimeHealth.calendar = p
        }
    }

    /// Why an open mail without a summary will not get one now; nil while one can still arrive. The reader shows
    /// it where the summary goes, in place of "Summarising…" and its working dots (which used to run for ever with
    /// no model chosen, a refused key, no credit or a model server that is not running).
    func summaryNote(failure: AssistantFailure?) -> String? {
        if summariesName == "none" { return "No summary: no assistant model is chosen. Choose one in Settings → AI & Usage." }
        if summariesName.hasPrefix("not available (") {
            if shell.mail.assistantPreparing { return nil }      // the reader's own on-device lines (SummaryWait)
            return "No summary: the assistant model could not be started. Check Settings → AI & Usage."
        }
        guard let error = summaryError else { return nil }
        return (failure ?? AssistantFailure.classify(error)).noSummary(local: summariesName == "on this Mac")
    }

    /// The network path, from the scheduler's monitor: offline is one line, never a card per source.
    func networkChanged(offline: Bool) {
        if shell.extras.runtimeHealth.offline != offline { shell.extras.runtimeHealth.offline = offline }
    }

    /// After a reload, and after a single Archive or Delete: the orders behind Spending (cached per mail; text read
    /// only for new mail). The amounts are read and kept even while the section is hidden: the text they come from is
    /// pruned once the mail leaves the inbox, so a section shown later could not find them again.
    func refreshSpending() {
        let data = data
        let store = store
        let since = Timestamp(OrderSpending.since(now: deps.now(), calendar: deps.calendar).timeIntervalSince1970)
        track { [weak self] in
            let orders = (try? await Task.detached(operation: { try data.spendingOrders(since: since) }).value) ?? []
            let archived = (try? await Task.detached(operation: { try store.archivedOrderHints() }).value) ?? []
            guard let self else { return }
            LocalOrderHistory.shared.update(archived: archived)
            guard self.shell.extras.shows(.spending), self.shell.extras.orders != orders else { return }
            self.shell.extras.orders = orders
        }
    }
}
