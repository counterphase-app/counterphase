// Keeps the Brief's travel lines current. Runs when the settings change and after a Brief refresh (window focus, the
// two-minute loop), at most once a minute unless the events changed; the planner's ten-minute cache means most runs
// ask Apple Maps nothing. Never per render. Off: nothing runs and the lines go.

import Foundation
import CounterphaseCore
import CounterphaseStore

@MainActor
public final class TravelCoordinator {
    public private(set) var settings = TravelSettings.off
    private let estimator: (any TravelEstimator)?
    private let planner: TravelPlanner?
    private let locator: any TravelLocating
    private let store: CounterphaseStore
    private weak var brief: BriefModel?
    private let now: @MainActor () -> Date
    private var task: Task<Void, Never>?
    private var lastRun: Date?
    private var lastEvents: [TravelRequest] = []
    static let minimumGap: TimeInterval = 60

    /// The running pass, so tests can wait for it.
    public var pending: Task<Void, Never>? { task }

    public init(store: CounterphaseStore, brief: BriefModel, estimator: (any TravelEstimator)?, locator: any TravelLocating,
                now: @escaping @MainActor () -> Date) {
        self.store = store; self.brief = brief; self.estimator = estimator; self.locator = locator; self.now = now
        planner = estimator.map { TravelPlanner(estimator: $0) }
    }

    /// The settings in force changed (Settings → Brief, counterphase.toml, a wipe).
    public func apply(_ next: TravelSettings) {
        guard next != settings else { return }
        let old = settings
        settings = next
        guard next.enabled else {
            task?.cancel(); task = nil
            lastRun = nil
            if brief?.travel.isEmpty == false { brief?.travel = [:] }
            if let planner { Task { await planner.clear() } }
            return
        }
        if next.origin == .current, !old.enabled || old.origin != .current { locator.requestAccess() }
        run(force: true)
    }

    /// The Brief re-picked its cards.
    public func briefRefreshed() { run(force: false) }

    private func run(force: Bool) {
        guard settings.enabled, let planner, let estimator, let brief else { return }
        // "No Leave by for this" (a cue rule): no travel time and no Leave by for that event or series.
        let events: [TravelRequest] = brief.travelEvents().map { TravelRequest(eventID: $0.id, location: $0.location, start: $0.start) }
        let t = now()
        if !force, events == lastEvents, let last = lastRun, t.timeIntervalSince(last) < Self.minimumGap { return }
        lastRun = t
        lastEvents = events
        let stamp = Timestamp(t.timeIntervalSince1970)
        guard !TravelPlanner.eligible(events, now: stamp).isEmpty else {
            if !brief.travel.isEmpty { brief.travel = [:] }
            return
        }
        let settings = settings, store = store, locator = locator
        task?.cancel()
        task = Task { [weak self] in
            let origin: TravelPoint?
            switch settings.origin {
            case .current: origin = await locator.currentLocation()
            case .address(let address):
                if let fix = TravelHomeFix.load(address, from: store) {
                    origin = fix
                } else if let point = (try? await estimator.locate(address, near: nil)) ?? nil {
                    TravelHomeFix.save(TravelHomeFix(address: address, point: point), to: store)
                    origin = point
                } else {
                    origin = nil
                }
            }
            guard let origin, !Task.isCancelled else {
                if let self, self.settings == settings { self.brief?.travel = [:] }
                return
            }
            let plan = await planner.plan(events, modes: settings.modes, origin: origin, now: stamp)
            guard !Task.isCancelled, let self, self.settings == settings, let brief = self.brief else { return }
            if brief.travel != plan { brief.travel = plan }
        }
    }
}
