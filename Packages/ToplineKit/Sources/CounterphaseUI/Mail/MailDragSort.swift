// Drag-and-drop sorting between Mail's sortable sections (Matters now, Worth reading, Held back).
// Pure validation and mapping live in `MailDragSort` (tested without views). Drops reuse `FeedbackCenter` and
// `MailTeach` (no second rule system), update the shared `MailOverlay` at once so Mail and the Brief animate
// immediately, and offer Undo on the toast and ⌘Z.
//
// Time/seen-based sections (Still relevant / Recent, Earlier, Older than a week, Later, Still to do) are NOT
// drop targets and reject drops cleanly.

import SwiftUI
import UniformTypeIdentifiers
import CounterphaseCore

// MARK: - Pure policy and mapping

public enum MailDragSort {
    /// Sections that represent sorting/priority lanes and accept drops.
    /// `.recent` ("Still relevant") is purely time/seen-based and rejects drops.
    public static func isDropTarget(_ section: MailSection) -> Bool {
        switch section {
        case .new, .reading, .held: true
        case .recent: false
        }
    }

    /// Which MailSection an item currently sits in.
    public static func currentSection(of item: MailItem) -> MailSection {
        if item.later != nil { return .held }
        if item.isWorthReading { return .reading }
        switch item.lane {
        case .needsYou: return item.tier == .new ? .new : .recent
        case .worthReading: return item.tier == .held ? .reading : .held
        case .held: return .held
        }
    }

    /// Inbox mail that is neither snoozed nor Junk can be dragged between sorting sections.
    public static func canDrag(_ item: MailItem) -> Bool {
        item.inbox && item.later == nil && item.why != "In Junk"
    }

    /// The lane a drop target section maps to, or nil for non-target sections.
    public static func targetLane(for section: MailSection) -> Lane? {
        switch section {
        case .new: .needsYou
        case .reading: .worthReading
        case .held: .held
        case .recent: nil
        }
    }

    /// The Mail teaching verb, place, and whether the rule must be exact (lowering Matters now → Worth reading).
    /// Returns nil when the move is invalid or a no-op (already in that lane).
    public static func teaching(for item: MailItem, to section: MailSection) -> (verb: MailVerb, place: MailPlace?, exact: Bool)? {
        guard canDrag(item), let target = targetLane(for: section) else { return nil }
        guard item.lane != target else { return nil }
        switch section {
        case .new:
            return (.show, .mattersNow, false)
        case .reading:
            return (.show, .worthReading, item.lane == .needsYou)
        case .held:
            return (.holdBack, nil, false)
        case .recent:
            return nil
        }
    }

    /// Whether dropping `items` onto `section` is valid (at least one item would move).
    public static func canDrop(_ items: [MailItem], onto section: MailSection) -> Bool {
        guard isDropTarget(section) else { return false }
        return items.contains { teaching(for: $0, to: section) != nil }
    }

    /// The sortable section a feed row acts as a drop target for, or nil for time-only / non-sortable rows.
    public static func dropSection(for row: MailRow) -> MailSection? {
        if let section = row.section {
            return isDropTarget(section) ? section : nil
        }
        switch row.kind {
        case .head(let section, _):
            return isDropTarget(section) ? section : nil
        case .group(let g):
            // Held back category groups (except "older" which is time-aged and "later" which is snoozed) target Held back.
            if MailFeed.heldKinds.contains(where: { $0.rawValue == g.cat }) { return .held }
            if g.cat == "newmore" { return .new }
            return nil
        case .card:
            return .new
        case .compact(let item, _, _, _):
            if row.id.hasPrefix("i:later:") || row.id.hasPrefix("i:older:") || row.id.hasPrefix("i:earlier:")
                || row.id.hasPrefix("i:recentmore:") || row.id.hasPrefix("i:todo:") {
                return nil
            }
            if row.id.hasPrefix("i:newmore:") { return .new }
            if MailFeed.heldKinds.contains(where: { row.id.hasPrefix("i:\($0.rawValue):") }) { return .held }
            if item.isWorthReading { return .reading }
            if item.lane == .held { return .held }
            if item.tier == .new { return .new }
            return nil
        }
    }

    /// Menu / VoiceOver move targets available for `item`.
    public static func moveTargets(for item: MailItem) -> [MailSection] {
        guard canDrag(item) else { return [] }
        return [.new, .reading, .held].filter { teaching(for: item, to: $0) != nil }
    }

    public static func sectionTitle(_ section: MailSection) -> String {
        switch section {
        case .new: "Matters now"
        case .recent: "Still relevant"
        case .reading: "Worth reading"
        case .held: "Held back"
        }
    }

    public static func sectionSymbol(_ section: MailSection) -> String {
        switch section {
        case .new: "sparkles"
        case .recent: "clock"
        case .reading: "book"
        case .held: "eye.slash"
        }
    }
}

// MARK: - MailViewModel actions

extension MailViewModel {
    /// Moves `ids` into a sortable Mail section (`.new`, `.reading`, or `.held`), recording the teaching rule in
    /// `FeedbackCenter` (reusing `MailTeach`) and updating the shared `MailOverlay` immediately. Returns true if moved.
    @discardableResult
    public func moveMail(ids: [Int64], to section: MailSection) -> Bool {
        guard MailDragSort.isDropTarget(section), let targetLane = MailDragSort.targetLane(for: section) else { return false }
        var seen = Set<Int64>()
        let uniqueIDs = ids.filter { seen.insert($0).inserted }
        let plans: [(item: MailItem, verb: MailVerb, place: MailPlace?, exact: Bool)] = uniqueIDs.compactMap { id in
            guard let item = items.first(where: { $0.id == id }),
                  let t = MailDragSort.teaching(for: item, to: section) else { return nil }
            return (item, t.verb, t.place, t.exact)
        }
        guard !plans.isEmpty else { return false }

        // Thaw moved items so even the currently open email moves to its new section immediately.
        for p in plans { clearFrozen(p.item.id) }

        let now = Timestamp(wallClock().timeIntervalSince1970)
        var batches: [String] = []
        var savedRules: [KnowledgeRecord] = []
        let noticeText: String
        let whyLine: String

        if let taught {
            let subjects = plans.map { taught.subject(for: $0.item) }
            let verb = plans[0].verb
            let place = plans[0].place
            let exact = plans.contains(where: \.exact)
            guard let receipt = taught.teachMailMove(subjects: subjects, verb: verb, place: place, exact: exact) else { return false }
            batches = [receipt.batch]
            savedRules = receipt.records
            noticeText = receipt.sentence
            whyLine = receipt.records.first.map(MailTeach.why)
                ?? (verb == .holdBack ? "You said: hold back this mail" : "You said: show this mail")
        } else {
            let verb = plans[0].verb
            let place = plans[0].place
            let targets = MailTeach.defaultTargets(verb, plans[0].item.ruleSubject())
            noticeText = plans.count == 1
                ? MailTeach.sentence(verb, targets, place: place)
                : "Moved \(plans.count) mails to \(MailDragSort.sectionTitle(section))."
            whyLine = verb == .holdBack ? "You said: hold back this mail" : "You said: show this mail"
        }

        // Apply the lane move immediately to dragged items and any other inbox mail covered by the new rule(s).
        var affectedIDs = plans.map(\.item.id)
        var affectedSet = Set(affectedIDs)
        if let taught, !savedRules.isEmpty {
            let stamp = taught.stampNow
            for it in items where !affectedSet.contains(it.id) && MailDragSort.canDrag(it) && !it.pinned {
                let s = taught.subject(for: it)
                if savedRules.contains(where: { $0.inForce(at: stamp) && s.matches(all: $0.targets) }) {
                    affectedSet.insert(it.id)
                    affectedIDs.append(it.id)
                    clearFrozen(it.id)
                }
            }
        }

        let updates: [(Int64, MailChange)] = affectedIDs.map { id in
            (id, MailChange.lane(targetLane, why: whyLine, now: now, opened: isOpenedHere(id)))
        }
        let previous = overlay.applyLaneChanges(updates)

        lastBulk = .dragSort(batches: batches, applied: updates, restored: previous)
        showBulk(noticeText, tone: .done, canUndo: true)
        return true
    }

    /// Convenience for moving a single mail item.
    @discardableResult
    public func moveMail(_ item: MailItem, to section: MailSection) -> Bool {
        moveMail(ids: [item.id], to: section)
    }

    /// Synchronous validation for drop hover: checks whether the currently dragged Mail payload can drop onto `section`.
    public func canAcceptMailDrop(ids: [Int64], onto section: MailSection) -> Bool {
        guard MailDragSort.isDropTarget(section) else { return false }
        let matched = ids.compactMap { id in items.first { $0.id == id } }
        return MailDragSort.canDrop(matched, onto: section)
    }
}

// MARK: - SwiftUI drag and drop modifiers

/// Attaches native drag initiation to a Mail row (skipped in static rendering and for non-draggable rows).
struct MailDragSource: ViewModifier {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var item: MailItem?

    func body(content: Content) -> some View {
        if !staticRendering, let item, MailDragSort.canDrag(item) {
            let payload = DragSortPayload.mail([item.id])
            content.draggable(DragSortCoordinator.startDrag(payload)) {
                DragLiftPreview(title: item.from, subtitle: item.subject, tint: p.mail)
            }
        } else {
            content
        }
    }
}

/// Isolated per-row / per-header / per-group drop target for Mail sections. Hover state stays strictly in
/// `@State private var targeted`, so hovering across rows never triggers a rebuild of `MailListPane` or sibling rows.
struct MailSectionDropTarget: ViewModifier {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @State private var targeted = false
    var section: MailSection?
    var isHeader: Bool
    var model: MailViewModel

    private func tint(for section: MailSection) -> Color {
        switch section {
        case .new: p.mail
        case .reading: p.world
        case .held: p.voice
        case .recent: p.dim
        }
    }

    func body(content: Content) -> some View {
        if !staticRendering, let section, MailDragSort.isDropTarget(section) {
            content
                .contentShape(Rectangle())
                .modifier(DropTargetHighlight(active: targeted, tint: tint(for: section),
                                              radius: isHeader ? 10 : APRadius.group,
                                              badge: "Move to \(MailDragSort.sectionTitle(section))"))
                .onDrop(of: [.utf8PlainText, .plainText], delegate: MailSectionDropDelegate(section: section, model: model, targeted: $targeted))
        } else {
            content
        }
    }
}

/// Testable drop-target logic shared by `MailSectionDropDelegate` across headers, group headers, rows and dock pills.
@MainActor
struct MailSectionDropLogic {
    var section: MailSection
    var model: MailViewModel
    var coordinator: DragSortCoordinator

    init(section: MailSection, model: MailViewModel, coordinator: DragSortCoordinator = .shared) {
        self.section = section
        self.model = model
        self.coordinator = coordinator
    }

    func activeMailIDs() -> [Int64]? {
        guard case .mail(let ids) = coordinator.activePayload() else { return nil }
        return ids
    }

    func canAcceptActiveDrag() -> Bool {
        guard let ids = activeMailIDs() else { return false }
        return model.canAcceptMailDrop(ids: ids, onto: section)
    }

    func validate(hasPlainText: Bool) -> Bool {
        guard hasPlainText else { return false }
        return canAcceptActiveDrag()
    }

    func handleEntered() -> Bool {
        coordinator.noteDropActivity()
        return canAcceptActiveDrag()
    }

    func handleUpdated() -> (targeted: Bool, operation: DropOperation) {
        coordinator.noteDropActivity()
        let valid = canAcceptActiveDrag()
        return (valid, valid ? .move : .cancel)
    }

    func performActiveDrop() -> Bool {
        defer { coordinator.end() }
        guard let ids = activeMailIDs() else { return false }
        return withAnimation(.easeOut(duration: 0.2)) { model.moveMail(ids: ids, to: section) }
    }
}

private struct MailSectionDropDelegate: DropDelegate {
    var section: MailSection
    var model: MailViewModel
    @Binding var targeted: Bool

    private var logic: MailSectionDropLogic { MailSectionDropLogic(section: section, model: model) }

    func validateDrop(info: DropInfo) -> Bool {
        logic.validate(hasPlainText: info.hasItemsConforming(to: [.utf8PlainText, .plainText]))
    }

    func dropEntered(info: DropInfo) {
        targeted = logic.handleEntered()
    }

    func dropUpdated(info: DropInfo) -> DropProposal? {
        let update = logic.handleUpdated()
        if targeted != update.targeted { targeted = update.targeted }
        return DropProposal(operation: update.operation)
    }

    func dropExited(info: DropInfo) {
        if targeted { targeted = false }
    }

    func performDrop(info: DropInfo) -> Bool {
        targeted = false
        let logic = self.logic
        // Fast path when the drag originated in this process (or via drag pasteboard): execute synchronously on MainActor.
        if logic.activeMailIDs() != nil {
            return logic.performActiveDrop()
        }
        defer { logic.coordinator.end() }
        guard let provider = info.itemProviders(for: [.utf8PlainText, .plainText]).first else { return false }
        let targetSection = section, model = model
        _ = provider.loadObject(ofClass: NSString.self) { object, _ in
            guard let raw = object as? NSString,
                  case .mail(let ids) = DragSortPayload.decode(raw as String) else { return }
            Task { @MainActor in
                _ = withAnimation(.easeOut(duration: 0.2)) { model.moveMail(ids: ids, to: targetSection) }
            }
        }
        return true
    }
}

/// Floating drop dock shown ONLY while dragging a Mail row, so empty or scrolled-off-screen sections (like an empty
/// Worth reading or Held back) are always reachable in one drop. Observes `DragSortDockState` in complete isolation
/// from `MailListPane`'s rows.
struct MailDragDropDock: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var model: MailViewModel
    private let dock = DragSortDockState.shared

    var body: some View {
        if !staticRendering, case .mail(let ids) = dock.active {
            let targets: [MailSection] = [.new, .reading, .held].filter { model.canAcceptMailDrop(ids: ids, onto: $0) }
            if !targets.isEmpty {
                HStack(spacing: 8) {
                    Text("Move to").font(.system(size: 11.5, weight: .medium)).foregroundStyle(p.dim)
                    ForEach(targets, id: \.self) { section in
                        MailDockPill(section: section, model: model)
                    }
                }
                .padding(.horizontal, 12).padding(.vertical, 8)
                .background(Capsule().fill(p.card))
                .overlay(Capsule().strokeBorder(p.line, lineWidth: 1))
                .apShadow(p)
                .padding(.bottom, 14)
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
    }
}

private struct MailDockPill: View {
    @Environment(\.apPalette) private var p
    @State private var targeted = false
    var section: MailSection
    var model: MailViewModel

    private var tint: Color {
        switch section {
        case .new: p.mail
        case .reading: p.world
        case .held: p.voice
        case .recent: p.dim
        }
    }

    var body: some View {
        HStack(spacing: 5) {
            Image(systemName: MailDragSort.sectionSymbol(section)).font(.system(size: 10.5, weight: .semibold))
            Text(MailDragSort.sectionTitle(section)).font(.system(size: 12, weight: .semibold))
        }
        .foregroundStyle(targeted ? .white : tint)
        .padding(.horizontal, 10).padding(.vertical, 5)
        .background(Capsule().fill(targeted ? tint : tint.opacity(p.isDark ? 0.18 : 0.12)))
        .overlay(Capsule().strokeBorder(tint.opacity(targeted ? 1 : 0.4), lineWidth: 1))
        .scaleEffect(targeted ? 1.05 : 1)
        .animation(.easeOut(duration: 0.12), value: targeted)
        .contentShape(Capsule())
        .onDrop(of: [.utf8PlainText, .plainText], delegate: MailSectionDropDelegate(section: section, model: model, targeted: $targeted))
    }
}

/// "Move to…" submenu for Mail row context menus (keyboard / accessibility equivalent of drag-and-drop).
struct MailMoveMenu: View {
    var item: MailItem
    var model: MailViewModel

    var body: some View {
        let targets = MailDragSort.moveTargets(for: item)
        if !targets.isEmpty {
            Menu {
                ForEach(targets, id: \.self) { section in
                    Button {
                        withAnimation(.easeOut(duration: 0.2)) { _ = model.moveMail(item, to: section) }
                    } label: {
                        Label(MailDragSort.sectionTitle(section), systemImage: MailDragSort.sectionSymbol(section))
                    }
                }
            } label: {
                Label("Move to…", systemImage: "arrow.up.arrow.down")
            }
        }
    }
}

/// VoiceOver accessibility actions matching drag-and-drop moves between Mail sections.
struct MailMoveAccessibilityActions: ViewModifier {
    var item: MailItem?
    var model: MailViewModel

    func body(content: Content) -> some View {
        if let item {
            let targets = MailDragSort.moveTargets(for: item)
            content
                .modifier(OptionalMoveAction(label: "Move to Matters now", enabled: targets.contains(.new)) {
                    _ = model.moveMail(item, to: .new)
                })
                .modifier(OptionalMoveAction(label: "Move to Worth reading", enabled: targets.contains(.reading)) {
                    _ = model.moveMail(item, to: .reading)
                })
                .modifier(OptionalMoveAction(label: "Move to Held back", enabled: targets.contains(.held)) {
                    _ = model.moveMail(item, to: .held)
                })
        } else {
            content
        }
    }
}

private struct OptionalMoveAction: ViewModifier {
    var label: String
    var enabled: Bool
    var action: () -> Void

    func body(content: Content) -> some View {
        if enabled {
            content.accessibilityAction(named: Text(label), action)
        } else {
            content
        }
    }
}
