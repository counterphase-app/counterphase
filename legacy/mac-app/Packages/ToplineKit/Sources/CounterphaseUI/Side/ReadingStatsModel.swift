import CounterphaseCore
import CounterphaseStore
import Foundation
import Observation
import OSLog

/// Identity stays in memory so advancing to another item counts as interaction, even within the same category.
struct ReadingTarget: Equatable {
    let area: ReadingArea
    let id: String
    var category: MailCategory? = nil
}

@MainActor @Observable
final class ReadingStatsModel {
    private let logger = Logger(subsystem: "dev.mpuricelli.counterphase", category: "ReadingStats")
    private static let checkpointInterval: TimeInterval = 30

    let store: CounterphaseStore?
    let calendar: Calendar
    private(set) var enabled: Bool

    @ObservationIgnored private var windowID: UUID?
    @ObservationIgnored private var target: ReadingTarget?
    @ObservationIgnored private var session = ReadingSession()
    @ObservationIgnored private var pending: [Bucket: TimeInterval] = [:]
    @ObservationIgnored private var checkpoint: Task<Void, Never>?
    @ObservationIgnored private var write: Task<Void, Never>?
    @ObservationIgnored private var lastInput: Date?

    private struct Bucket: Hashable {
        let day: String
        let area: ReadingArea
        let category: MailCategory?
    }

    init(store: CounterphaseStore?, calendar: Calendar = ReadingStats.localCalendar()) {
        self.store = store
        self.calendar = calendar
        enabled = store != nil
    }

    func view(_ next: ReadingTarget?, in window: UUID, at now: Date = Date()) {
        guard enabled else { return }
        // Every window shares the same shell. An old window can report losing focus after the new one gains it.
        if next == nil, windowID != window { return }
        guard next != target || windowID != window else { return }
        bank(session.end(at: now))
        windowID = next == nil ? nil : window
        target = next
        lastInput = nil
        if next == nil {
            checkpoint?.cancel()
            checkpoint = nil
            persist(at: now)
        } else {
            session.begin(at: now)
            scheduleCheckpoint(at: now)
        }
    }

    func noteActivity(in window: UUID, at now: Date = Date()) {
        guard enabled, windowID == window,
              lastInput.map({ now.timeIntervalSince($0) >= 0.25 }) ?? true else { return }
        lastInput = now
        bank(session.interact(at: now))
        scheduleCheckpoint(at: now)
    }

    func enable() { enabled = store != nil }

    func disable() {
        if let windowID { view(nil, in: windowID) }
        enabled = false
        pending.removeAll()
    }

    /// Storage wipe waits for the last queued batch before deleting the tables.
    func waitForWrites() async { await write?.value }

    private func scheduleCheckpoint(at now: Date) {
        guard checkpoint == nil, let deadline = session.idleDeadline else { return }
        let due = min(now.addingTimeInterval(Self.checkpointInterval), deadline)
        checkpoint = Task { [weak self] in
            try? await Task.sleep(for: .seconds(max(0, due.timeIntervalSince(now))), tolerance: .milliseconds(100))
            guard !Task.isCancelled else { return }
            self?.takeCheckpoint()
        }
    }

    private func takeCheckpoint() {
        checkpoint = nil
        let now = Date()
        bank(session.sample(at: now))
        persist(at: now)
        scheduleCheckpoint(at: now)
    }

    private func bank(_ interval: DateInterval?) {
        guard let target, let interval else { return }
        for part in ReadingStats.split(interval, calendar: calendar) {
            let bucket = Bucket(day: part.day, area: target.area, category: target.category)
            pending[bucket, default: 0] += part.seconds
        }
    }

    private func persist(at now: Date) {
        guard let store, !pending.isEmpty else { return }
        let today = ReadingStats.day(now, calendar: calendar)
        let wholeSeconds = pending.mapValues { Int($0) }.filter { $0.value > 0 }
        pending = pending.compactMapValues { seconds in
            let remainder = seconds - seconds.rounded(.down)
            return remainder > 0 ? remainder : nil
        }.filter { $0.key.day == today }

        guard !wholeSeconds.isEmpty else { return }
        let batch = wholeSeconds.map { bucket, seconds in
            ReadingStat(day: bucket.day, area: bucket.area, category: bucket.category?.rawValue ?? "", seconds: seconds)
        }
        let previous = write
        let logger = logger
        write = Task { [weak self] in
            await previous?.value
            do {
                try await Task.detached(priority: .utility) { try store.mergeReadingStats(batch) }.value
            } catch {
                logger.error("Could not save reading totals: \(error.localizedDescription, privacy: .private)")
                guard let self, self.enabled else { return }
                for (bucket, seconds) in wholeSeconds { self.pending[bucket, default: 0] += Double(seconds) }
            }
        }
    }
}
