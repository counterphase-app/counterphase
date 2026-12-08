// The Mac's side of the iPhone companion, phase 0 (docs/ios-companion.md, 4 December 2026). Behind Settings → Privacy
// and data → iPhone companion, which is off by default and only shown with a developer flag:
//     defaults write dev.mpuricelli.counterphase CounterphaseCompanionDebug -bool YES
// When it is on, each Brief compose publishes a sealed BriefSnapshot, and ActionIntents waiting in the transport are
// applied once through Mail's own actions (so Z / ⌘Z undo them as usual) and acknowledged. Phase 0 uses only the folder
// transport inside the app's container; the CloudKit transport waits on the owner (CounterphaseSyncCloudKit).
// Nothing here runs, and nothing is allocated, while the setting is off.

import Foundation
import Observation
import CounterphaseCore
import CounterphaseSync
import ToplineSecrets

// MARK: - Settings

public enum CompanionSettings {
    /// Shows the setting. Without it the companion stays off whatever `enabledKey` says.
    public static let debugFlagKey = "CounterphaseCompanionDebug"
    /// This Mac's choice; off by default. Kept per Mac (it names this Mac's own key and folder), not in the data folder.
    public static let enabledKey = "CounterphaseCompanionEnabled"
    /// A random id for this Mac in sync records, made once.
    public static let deviceIDKey = "CounterphaseCompanionDeviceID"
    /// Phase 0's applied-intent ledger (ActionLedger) in UserDefaults; moved into the execution journal file on first run.
    public static let ledgerKey = "CounterphaseCompanionLedger"
    /// The Keychain item holding this Mac's keyring (not synchronisable in phase 0).
    public static let keyringAccount = "companion.keyring"
    /// Settings → iPhone → Connection (`CompanionConnection`), per Mac; iCloud by default.
    public static let connectionKey = "CounterphaseCompanionConnection"
    /// What the status line calls the cloud path in phase 0: the developer folder stands in for iCloud until the owner's
    /// container exists, and the line says so rather than claim iCloud.
    public static let previewCloudName = "a folder on this Mac (preview; iCloud is not set up yet)"
    /// Posted when the setting changes; the runtime starts or stops the bridge.
    public static let changed = Notification.Name("CounterphaseCompanionChanged")

    public static func isVisible(_ d: UserDefaults = .standard) -> Bool { d.bool(forKey: debugFlagKey) }
    public static func isEnabled(_ d: UserDefaults = .standard) -> Bool { isVisible(d) && d.bool(forKey: enabledKey) }

    public static func setEnabled(_ on: Bool, _ d: UserDefaults = .standard) {
        d.set(on, forKey: enabledKey)
        NotificationCenter.default.post(name: changed, object: nil)
    }

    public static func connection(_ d: UserDefaults = .standard) -> CompanionConnection {
        d.string(forKey: connectionKey).flatMap(CompanionConnection.init(rawValue:)) ?? .default
    }

    public static func setConnection(_ c: CompanionConnection, _ d: UserDefaults = .standard) {
        d.set(c.rawValue, forKey: connectionKey)
        NotificationCenter.default.post(name: changed, object: nil)
    }

    public static func deviceID(_ d: UserDefaults = .standard) -> String {
        if let id = d.string(forKey: deviceIDKey), !id.isEmpty { return id }
        let id = UUID().uuidString
        d.set(id, forKey: deviceIDKey)
        return id
    }

    /// Phase 0's transport folder, inside the app's own container: Application Support/Counterphase/Companion.
    public static func folder() -> URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        return base.appendingPathComponent("Counterphase/Companion", isDirectory: true)
    }

    /// The execution journal (ExecutionJournal), beside the transport folder rather than in it: it is this Mac's own
    /// record, not something the phone reads.
    public static func journalURL() -> URL {
        folder().deletingLastPathComponent().appendingPathComponent("companion-journal.json")
    }

    /// The journal store, after moving phase 0's ledger into it once (applied ids become decided entries).
    public static func journalStore(owner: String, _ d: UserDefaults = .standard, url: URL = journalURL()) -> FileJournalStore {
        if !FileManager.default.fileExists(atPath: url.path), let data = d.data(forKey: ledgerKey) {
            let ledger = ActionLedger.decoded(data)
            if !ledger.applied.isEmpty,
               let bytes = try? ExecutionJournal.migrating(ledger, owner: owner).encoded() {
                try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
                try? AtomicFile.write(bytes, to: url)
            }
            d.removeObject(forKey: ledgerKey)
        }
        return FileJournalStore(url: url)
    }

    /// This Mac's keyring from the Keychain, made on first use. Never synchronised in phase 0; sharing it with the phone
    /// needs the owner's shared access group (docs/ios-companion.md).
    public static func keyring(_ keychain: KeychainStore = .counterphase) throws -> SyncKeyring {
        if let stored = try keychain.get(keyringAccount), let data = Data(base64Encoded: stored) {
            return try SyncKeyring.imported(data)
        }
        let ring = SyncKeyring.generate()
        try keychain.set(ring.exported().base64EncodedString(), for: keyringAccount)
        return ring
    }
}

// MARK: - Status

/// The plain line under Settings → iPhone ("Connected directly via Tailscale", "Using iCloud"). The bridge updates it after
/// each publish and drain; Settings reads it.
@MainActor @Observable
public final class CompanionStatus {
    public static let shared = CompanionStatus()
    public var line = "Off"
    public init() {}
}

// MARK: - The bridge

@MainActor
public final class CompanionBridge {
    public let transport: any SyncTransport
    public private(set) var ring: SyncKeyring
    public let device: DeviceInfo
    let processor: IntentProcessor
    let now: @MainActor () -> Date

    /// The last snapshot published, without its time, to skip a compose that changed nothing.
    private var lastPublished: BriefSnapshot?
    private var publishing: Task<Void, Never>?
    private var queued: BriefSnapshot?
    /// For Settings and tests.
    public private(set) var lastPublishedAt: Date?
    public private(set) var lastError: String?
    public private(set) var acks: [ActionAck] = []
    /// Publishes so far (tests: an unchanged compose writes nothing).
    public private(set) var publishCount = 0

    /// Drains when the transport reports a new intent (an `ObservableTransport`).
    private var watching: Task<Void, Never>?

    public init(transport: any SyncTransport, ring: SyncKeyring, device: DeviceInfo, handler: any IntentHandler,
                journal: any ExecutionJournalStore = MemoryJournalStore(),
                isPublisher: @escaping @Sendable () async -> Bool = { true },
                now: @escaping @MainActor () -> Date = { Date() }) {
        self.transport = transport
        self.ring = ring
        self.device = device
        self.now = now
        processor = IntentProcessor(transport: transport, handler: handler, device: device.id, store: journal, isPublisher: isPublisher)
    }

    /// Drains whenever an intent arrives, instead of only after a Brief compose.
    public func watch() {
        guard watching == nil, let observable = transport as? any ObservableTransport else { return }
        watching = Task { [weak self] in
            for await kinds in await observable.changes() where kinds.contains(.actionIntent) {
                guard let self else { return }
                await self.drain()
            }
        }
    }

    /// Stops watching; the runtime calls it when the setting goes off.
    public func stop() {
        watching?.cancel()
        watching = nil
    }

    /// Mail's store was read for the first time: intents that waited for it can run now.
    public func mailLoaded() {
        Task { await drain() }
    }

    /// A Brief was composed. Publishes it unless nothing in it changed, then applies any waiting intents. Composes that
    /// arrive while a publish runs fold into one more publish with the latest.
    public func composed(_ snapshot: BriefSnapshot) {
        var bare = snapshot
        bare.composed = .distantPast
        guard bare != lastPublished else { return }
        lastPublished = bare
        if publishing != nil { queued = snapshot; return }
        publishing = Task { [weak self] in await self?.run(snapshot) }
    }

    private func run(_ first: BriefSnapshot) async {
        var next: BriefSnapshot? = first
        while let s = next {
            do {
                if try await SnapshotRule.publish(s, to: transport, ring: ring, at: now()) {
                    publishCount += 1
                    lastPublishedAt = s.composed
                }
                lastError = nil
            } catch {
                lastError = "Could not publish the Brief: \(error)"
            }
            await drain()
            await refreshStatus()
            next = queued
            queued = nil
        }
        publishing = nil
    }

    /// Applies waiting intents once each. Called after each publish and when the app becomes active.
    public func drain() async {
        do {
            let report = try await processor.drain(ring: ring, now: now())
            acks.append(contentsOf: report.acks)
            if acks.count > 50 { acks.removeFirst(acks.count - 50) }
        } catch {
            lastError = "Could not read the phone's actions: \(error)"
        }
    }

    /// The status line from the transport: a composite says which path answered; anything else is the cloud path.
    public func refreshStatus() async {
        let line = if let composite = transport as? CompositeSyncTransport { await composite.status().line } else { "Using iCloud" }
        status.line = line
    }

    /// Where the status line goes (tests use their own).
    public var status = CompanionStatus.shared

    /// Waits for the publish in flight (tests).
    public func settle() async { await publishing?.value }

    /// A new key: the Brief is published again under it. The phone needs the new key before it can read (owner's
    /// key sharing, a later slice).
    public func rotateKey(save: (SyncKeyring) throws -> Void) rethrows {
        ring = ring.rotated()
        try save(ring)
        lastPublished = nil
    }
}
