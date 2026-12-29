import CounterphaseCore

/// The group being read. Keep its placement and last readable rows as T3's bounded snapshot changes.
struct T3ActivityReading {
    let selectedID: String
    let inLatest: Bool
    let runningIndex: Int
    var parent: AgentStatus
    var helpers: [AgentStatus]

    var selected: AgentStatus { helpers.first { $0.id == selectedID } ?? parent }
}

extension AgentsModel {
    func selectActivity(_ status: AgentStatus, parent: AgentStatus, inLatest: Bool) {
        let group = activityHelpers(of: parent.id, inLatest: inLatest)
        let index = runningActivity(of: KnownAgent.t3Code.key).firstIndex { $0.id == parent.id } ?? 0
        selectedID = status.id
        guard parent.source == .t3 else { return }
        t3Reading = T3ActivityReading(selectedID: status.id, inLatest: inLatest, runningIndex: index, parent: parent, helpers: group)
    }

    func endT3Reading() {
        if t3Reading != nil { selectedID = nil }
    }

    func updateT3Reading() {
        guard var reading = t3Reading else { return }
        let items = allItems
        func updated(_ previous: AgentStatus, with next: AgentStatus) -> AgentStatus {
            var next = next
            // A thread can still be in the snapshot while its log is outside the reader's detail cap.
            if next.tail.isEmpty { next.tail = previous.tail }
            return next
        }
        if let parent = items.first(where: { $0.id == reading.parent.id }) {
            reading.parent = updated(reading.parent, with: parent)
        }
        let incoming = items.filter { $0.parentID == reading.parent.id }
        let byID = Dictionary(incoming.map { ($0.id, $0) }, uniquingKeysWith: { _, last in last })
        let known = Set(reading.helpers.map(\.id))
        reading.helpers = reading.helpers.compactMap { previous in
            if let next = byID[previous.id] { return updated(previous, with: next) }
            return previous.id == reading.selectedID ? previous : nil
        } + incoming.filter { !known.contains($0.id) }
        t3Reading = reading
    }

    func runningActivity(of key: String, in items: [AgentStatus]? = nil) -> [AgentStatus] {
        let t = now()
        var list = (items ?? visible).filter { belongs($0, to: key) && $0.parentID == nil && AgentTier.of($0, now: t) == .running }
            .sorted { $0.ts > $1.ts }
        guard let reading = t3Reading, belongs(reading.parent, to: key) else { return list }
        list.removeAll { $0.id == reading.parent.id }
        if !reading.inLatest {
            list.insert(decorate(effective(reading.parent)), at: min(reading.runningIndex, list.count))
        }
        return list
    }

    func latestCodingActivity(of key: String) -> AgentStatus? {
        if let reading = t3Reading, reading.inLatest, belongs(reading.parent, to: key) {
            return decorate(effective(reading.parent))
        }
        return finished(of: key).first
    }

    func activityHelpers(of id: String, inLatest: Bool) -> [AgentStatus] {
        guard let reading = t3Reading, reading.parent.id == id else { return helpers(of: id) }
        guard reading.inLatest == inLatest else { return [] }
        return reading.helpers.map(effective).map(decorate).filter { s in
            s.ts.timeIntervalSince1970 > (dismissed[s.dismissKey] ?? -.infinity)
        }
    }
}
