// Live mail's scheduler (2 December 2026): the single owner of when mail is synced.
//
//   IDLE change   → about a second's coalescing → the inbox of those accounts (light sync)
//   every 15 min  → every folder of every account (full sync); also on activation, at most every 30 s
//   no IDLE       → the inbox of the accounts that cannot idle: 2 min active, 7 in the background, 15 in Low Power
//   wake, network → sessions reopened after a jittered wait, and one catch-up full sync
//
// It replaces the runtime's two-minute loop and the window's own refresh on activation, so nothing else times mail
// syncs. Sync Now and account changes still ask the runtime directly; the runtime tells the scheduler what ran.

import Foundation
import Network
import AppKit
import CounterphaseMail

/// What a cycle reads.
public enum SyncScope: Sendable, Hashable {
    /// Every folder of every account, then feeds, connections and the rest.
    case full
    /// The inbox of these accounts only, then mail sorting; nothing else.
    case inbox(Set<String>)

    /// Two requests that meet while a cycle runs become one: a full sync covers any inbox.
    func merged(with other: SyncScope) -> SyncScope {
        switch (self, other) {
        case (.inbox(let a), .inbox(let b)): .inbox(a.union(b))
        default: .full
        }
    }
}

@MainActor
final class MailScheduler {
    struct Timing: Sendable {
        var full = LiveMailTiming.fullSync
        var activePoll = LiveMailTiming.pollActive
        var coalesce = LiveMailTiming.coalesce
        var activationGap = LiveMailTiming.activationGap
        /// Wake and network changes arrive in bursts (a path update per interface): one catch-up after they settle.
        var catchUpDelay: Duration = .seconds(2)
    }

    private let timing: Timing
    private let live: (any MailLiveWatching)?
    private let run: @MainActor (SyncScope) -> Void
    private let clock = ContinuousClock()

    private(set) var accounts: Set<String> = []
    /// Accounts whose IDLE session is up; every other account is polled.
    private(set) var idling: Set<String> = []
    private(set) var active = true
    private(set) var lowPower = ProcessInfo.processInfo.isLowPowerModeEnabled
    private var lastFull: ContinuousClock.Instant?
    private var lastPoll: ContinuousClock.Instant?
    private var timer: Task<Void, Never>?
    private var catchUp: Task<Void, Never>?
    private var coalescer: ChangeCoalescer?
    private var observers: [(NotificationCenter, any NSObjectProtocol)] = []
    private var path: NWPathMonitor?
    private var lastPath: (status: NWPath.Status, interfaces: [String])?
    private var started = false
    /// The side panel's offline line: told when the path becomes unusable or usable again.
    var networkChanged: (@MainActor (Bool) -> Void)?

    init(timing: Timing = Timing(), live: (any MailLiveWatching)?, run: @escaping @MainActor (SyncScope) -> Void) {
        self.timing = timing
        self.live = live
        self.run = run
    }

    /// The accounts that are polled: those without a live session.
    var polled: Set<String> { accounts.subtracting(idling) }

    /// How often the polled accounts are read now; nil when every account idles.
    var pollInterval: Duration? {
        LiveMailTiming.pollInterval(needsPolling: !polled.isEmpty, active: active, lowPower: lowPower, activeInterval: timing.activePoll)
    }

    /// How often the full sync runs now: 15 min active, 30 min inactive, 60 min in Low Power Mode (P6).
    var fullSyncInterval: Duration {
        LiveMailTiming.fullSyncInterval(active: active, lowPower: lowPower, activeInterval: timing.full)
    }

    /// When the next full sync (and with it the feeds check) is due, as a date; the status bar's "next in 13 min".
    func nextFullSync(now: Date) -> Date {
        let due = (lastFull ?? clock.now).advanced(by: fullSyncInterval)
        return now.addingTimeInterval(Self.seconds(clock.now.duration(to: due)))
    }

    /// The next mail check of any kind: the full sync, or the poll of the accounts that cannot idle.
    func nextMailCheck(now: Date) -> Date {
        let full = nextFullSync(now: now)
        guard let poll = pollInterval else { return full }
        let due = (lastPoll ?? lastFull ?? clock.now).advanced(by: poll)
        return min(full, now.addingTimeInterval(Self.seconds(clock.now.duration(to: due))))
    }

    static func seconds(_ d: Duration) -> TimeInterval {
        TimeInterval(d.components.seconds) + TimeInterval(d.components.attoseconds) / 1e18
    }

    // MARK: Lifecycle

    /// Starts the timers and the live sessions. The first full sync is the runtime's own, right after the first paint.
    func start(accounts list: [MailAccount], observeSystem: Bool) {
        guard !started else { return }
        started = true
        accounts = Set(list.map(\.id))
        let coalescer = ChangeCoalescer(window: timing.coalesce) { [weak self] ids in
            await MainActor.run { self?.changed(ids) }
        }
        self.coalescer = coalescer
        startLive(list)
        if observeSystem { observe() }
        reschedule()
    }

    func stop() {
        started = false
        timer?.cancel(); timer = nil
        catchUp?.cancel(); catchUp = nil
        for (centre, token) in observers { centre.removeObserver(token) }
        observers = []
        path?.cancel(); path = nil
        let live = live, coalescer = coalescer
        Task { await live?.stop(); await coalescer?.cancel() }
        idling = []
    }

    /// Settings added, removed or edited an account: the live sessions follow.
    func accountsChanged(_ list: [MailAccount]) {
        guard started else { return }
        accounts = Set(list.map(\.id))
        idling.formIntersection(accounts)
        startLive(list)
        reschedule()
    }

    private func startLive(_ list: [MailAccount]) {
        guard let live else { return }
        Task { [weak self] in
            await live.start(list) { signal in
                await MainActor.run { self?.handle(signal) }
            }
        }
    }

    // MARK: Inputs

    /// The runtime ran a cycle of this scope (from here, Sync Now, an account change or the first launch).
    func ran(_ scope: SyncScope) {
        switch scope {
        case .full:
            lastFull = clock.now
            lastPoll = lastFull
        case .inbox(let ids):
            if !polled.isEmpty, polled.isSubset(of: ids) { lastPoll = clock.now }
        }
        reschedule()
    }

    /// The app came to the front: a full sync, unless one started in the last 30 seconds.
    func activated() {
        active = true
        if let last = lastFull, last.duration(to: clock.now) < timing.activationGap {
            reschedule()
        } else {
            run(.full)
        }
    }

    func resigned() {
        active = false
        reschedule()
    }

    func setLowPower(_ on: Bool) {
        guard on != lowPower else { return }
        lowPower = on
        reschedule()
    }

    /// The Mac woke or the network came back or changed: sessions reopen (with jitter), then one catch-up sync.
    func reconnect() {
        guard started else { return }
        let live = live
        Task { await live?.reconnect() }
        catchUp?.cancel()
        let delay = timing.catchUpDelay
        catchUp = Task { [weak self] in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled else { return }
            self?.run(.full)
        }
    }

    func handle(_ signal: IdleSignal) {
        switch signal {
        case .watching(let id):
            guard accounts.contains(id) else { return }
            idling.insert(id)
            reschedule()
        case .unsupported(let id), .lost(let id):
            guard idling.remove(id) != nil else { return }
            reschedule()
        case .changed(let id):
            guard accounts.contains(id), let coalescer else { return }
            Task { await coalescer.note(id) }
        }
    }

    /// The coalesced IDLE changes: one light sync of those inboxes.
    private func changed(_ ids: Set<String>) {
        guard started else { return }
        let ids = ids.intersection(accounts)
        guard !ids.isEmpty else { return }
        run(.inbox(ids))
    }

    // MARK: Timers

    /// One timer: whichever of the full sync and the poll is due first.
    private func reschedule() {
        timer?.cancel()
        guard started else { return }
        let now = clock.now
        let fullDue = (lastFull ?? now).advanced(by: fullSyncInterval)
        let pollDue = pollInterval.map { (lastPoll ?? lastFull ?? now).advanced(by: $0) }
        let due = min(fullDue, pollDue ?? fullDue)
        let wait = max(.zero, now.duration(to: due))
        timer = Task { [weak self] in
            try? await Task.sleep(for: wait)
            guard !Task.isCancelled else { return }
            self?.fire()
        }
    }

    private func fire() {
        let now = clock.now
        let fullDue = (lastFull ?? now).advanced(by: fullSyncInterval)
        if now >= fullDue {
            run(.full)
            return      // `ran(.full)` reschedules
        }
        if pollInterval != nil {
            lastPoll = now
            run(.inbox(polled))
        }
        reschedule()
    }

    // MARK: System

    private func observe() {
        let app = NotificationCenter.default
        let workspace = NSWorkspace.shared.notificationCenter
        func on(_ centre: NotificationCenter, _ name: Notification.Name, _ body: @escaping @MainActor (MailScheduler) -> Void) {
            let token = centre.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { if let self { body(self) } }
            }
            observers.append((centre, token))
        }
        on(app, NSApplication.didBecomeActiveNotification) { $0.activated() }
        on(app, NSApplication.didResignActiveNotification) { $0.resigned() }
        on(app, Notification.Name.NSProcessInfoPowerStateDidChange) { $0.setLowPower(ProcessInfo.processInfo.isLowPowerModeEnabled) }
        on(workspace, NSWorkspace.didWakeNotification) { $0.reconnect() }
        active = NSApplication.shared.isActive

        let monitor = NWPathMonitor()
        monitor.pathUpdateHandler = { [weak self] path in
            let status = path.status, interfaces = path.availableInterfaces.map(\.name)
            Task { @MainActor in self?.pathChanged(status: status, interfaces: interfaces) }
        }
        monitor.start(queue: DispatchQueue(label: "counterphase.mail.path"))
        path = monitor
    }

    /// A path that becomes usable, or moves to other interfaces, reconnects; the first report only sets the baseline.
    func pathChanged(status: NWPath.Status, interfaces: [String]) {
        defer { lastPath = (status, interfaces) }
        if lastPath?.status != status { networkChanged?(status != .satisfied) }
        guard let last = lastPath else { return }
        guard status == .satisfied else { return }
        if last.status != .satisfied || last.interfaces != interfaces { reconnect() }
    }
}
