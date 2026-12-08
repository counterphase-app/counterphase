// Drag-and-drop sorting on the Brief and explicit time-section guards for Agenda/Calendar.
//
// On the Brief:
// - Mail cards in "To process" can be dragged onto "Also held back" (or the floating dock's Worth reading / Held back
//   pills). Dropping reuses Mail's exact teaching mechanism (`FeedbackCenter` + `MailTeach` + shared `MailOverlay`),
//   so the card leaves "To process" at once with smooth animation and updates Mail in the same tick.
// - Time-based sections (Today's agenda days) and media-type groups (From your feeds: To watch / To read / To listen /
//   Posts) are NOT drop targets and reject drops.
//
// In Agenda / Upcoming and Calendar:
// - Every section (day columns, Later week/month tiles, Still due, Any time, Completed) is purely time- or completion-
//   based, so no drop targets are shown and drops are rejected (`AgendaDragSort`).

import SwiftUI
import UniformTypeIdentifiers
import CounterphaseCore

// MARK: - Brief drag-sort policy

public enum BriefDragSection: Equatable, Hashable, Sendable {
    /// Today's agenda days (calendar events + due reminders): purely time-based.
    case todayAgenda(dayOffset: Int)
    /// "To process" mail cards: needs-you mail already in the top lane.
    case toProcess
    /// "Worth reading" mail lane (reachable via dock/menu from To process).
    case worthReading
    /// "Also held back" line below To process: valid drop target for To process mail.
    case heldBack
    /// "From your feeds" grouped by media type (To watch / To read / To listen / Posts): not priority-sorted.
    case feedUse(FeedUse)
    /// Agents section: not a drag-sort target.
    case agents
}

public enum BriefDragSort {
    /// Only mail sorting destinations (Worth reading, Held back) accept drops from To process mail cards.
    /// Time-based agenda days, media-type feed groups, and same-lane To process are rejected.
    public static func isDropTarget(_ section: BriefDragSection) -> Bool {
        switch section {
        case .worthReading, .heldBack: true
        case .todayAgenda, .toProcess, .feedUse, .agents: false
        }
    }

    public static func targetMailSection(for section: BriefDragSection) -> MailSection? {
        switch section {
        case .worthReading: .reading
        case .heldBack: .held
        case .todayAgenda, .toProcess, .feedUse, .agents: nil
        }
    }

    public static func canDrop(_ item: MailItem, onto section: BriefDragSection) -> Bool {
        guard let target = targetMailSection(for: section) else { return false }
        return MailDragSort.teaching(for: item, to: target) != nil
    }
}

// MARK: - Agenda / Upcoming & Calendar guard (time-based sections reject drops)

public enum AgendaDragSection: Equatable, Hashable, Sendable {
    /// A day column on the Agenda runway (Today, Tomorrow, etc.).
    case day(offset: Int)
    /// A Later week or month tile.
    case laterTile(RunwaySlot)
    /// Overdue reminders and late parcels ("Still due").
    case stillDue
    /// All-day / undated-time rows within a day ("Any time").
    case anyTime(dayOffset: Int)
    /// Completed reminders section (Today / This week / Older).
    case completed
}

/// Every section in Agenda / Upcoming and Calendar is grouped by time or completion, never sorting priority.
/// No drop targets are shown and every drop is rejected.
public enum AgendaDragSort {
    public static func isDropTarget(_ section: AgendaDragSection) -> Bool {
        switch section {
        case .day, .laterTile, .stillDue, .anyTime, .completed:
            return false
        }
    }
}

// MARK: - BriefModel drag-sort actions

struct BriefDragUndo: Equatable {
    var batches: [String]
    var applied: [(Int64, MailChange)]
    var restored: [(Int64, [MailChange])]

    static func == (a: BriefDragUndo, b: BriefDragUndo) -> Bool {
        a.batches == b.batches
            && a.applied.count == b.applied.count && zip(a.applied, b.applied).allSatisfy { $0.0 == $1.0 && $0.1 == $1.1 }
            && a.restored.count == b.restored.count && zip(a.restored, b.restored).allSatisfy { $0.0 == $1.0 && $0.1 == $1.1 }
    }
}

extension BriefModel {
    /// Moves a mail card from the Brief's "To process" into Worth reading or Held back, reusing Mail's teaching
    /// mechanism and shared `MailOverlay`. Returns true when moved.
    @discardableResult
    public func moveMailCard(_ item: MailItem, to section: BriefDragSection) -> Bool {
        guard let target = BriefDragSort.targetMailSection(for: section),
              let plan = MailDragSort.teaching(for: item, to: target),
              let targetLane = MailDragSort.targetLane(for: target) else { return false }

        // When inside ShellModel, delegate directly to MailViewModel so Mail, Brief, the toast and FeedbackCenter
        // share one single undoable transaction.
        if let moveMailHandler {
            let moved = moveMailHandler(item, target)
            if moved {
                lastUndoable = .dragSort
                if let msg = mailStatusReader?() { status = msg }
            }
            return moved
        }

        // Standalone BriefModel (tests / single-view previews): save via FeedbackCenter and update Brief's overlay.
        let stamp = nowStamp
        var batches: [String] = []
        let noticeText: String
        let whyLine: String
        if let taught {
            let subject = taught.subject(for: item, in: .mail)
            guard let receipt = taught.teachMailMove(subjects: [subject], verb: plan.verb, place: plan.place, exact: plan.exact) else {
                return false
            }
            batches = [receipt.batch]
            noticeText = receipt.sentence
            whyLine = receipt.records.first.map(MailTeach.why)
                ?? (plan.verb == .holdBack ? "You said: hold back this mail" : "You said: show this mail")
        } else {
            let targets = MailTeach.defaultTargets(plan.verb, item.ruleSubject(.mail))
            noticeText = MailTeach.sentence(plan.verb, targets, place: plan.place)
            whyLine = plan.verb == .holdBack ? "You said: hold back this mail" : "You said: show this mail"
        }

        let change = MailChange.lane(targetLane, why: whyLine, now: stamp, opened: false)
        let previous = overlay.applyLaneChanges([(item.id, change)])
        lastBriefDragUndo = BriefDragUndo(batches: batches, applied: [(item.id, change)], restored: previous)
        lastUndoable = .dragSort
        status = noticeText + " · Z to undo"
        return true
    }

    /// Reverts the last Brief mail drag-sort move.
    public func undoBriefDragSort() {
        if let undoMailMove {
            undoMailMove()
            status = "Undone."
            return
        }
        guard let u = lastBriefDragUndo else { return }
        lastBriefDragUndo = nil
        overlay.revertLaneChanges(removing: u.applied, restoring: u.restored)
        if !u.batches.isEmpty { taught?.undo(batches: u.batches, destination: .mail) }
        status = "Undone."
    }

    /// Called when FeedbackCenter undid batches directly.
    public func clearDragSortOverlay(for batches: [String]) {
        guard let u = lastBriefDragUndo, !Set(u.batches).isDisjoint(with: batches) else { return }
        lastBriefDragUndo = nil
        overlay.revertLaneChanges(removing: u.applied, restoring: u.restored)
        status = "Undone."
    }

    public func canAcceptBriefMailDrop(id: Int64, onto section: BriefDragSection) -> Bool {
        guard let item = content.mail.first(where: { $0.id == id }) else { return false }
        return BriefDragSort.canDrop(item, onto: section)
    }
}

// MARK: - SwiftUI drag and drop modifiers for the Brief

/// Native drag initiation for a "To process" mail card on the Brief.
struct BriefMailDragSource: ViewModifier {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var item: MailItem

    func body(content: Content) -> some View {
        if !staticRendering, MailDragSort.canDrag(item) {
            let payload = DragSortPayload.briefMail(item.id)
            content.draggable(DragSortCoordinator.startDrag(payload)) {
                DragLiftPreview(title: item.from, subtitle: item.subject, tint: p.mail)
            }
        } else {
            content
        }
    }
}

/// Isolated drop target on `BriefHeldLine` ("Also held back") for mail cards dragged out of "To process".
struct BriefHeldDropTarget: ViewModifier {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @State private var targeted = false
    var model: BriefModel

    func body(content: Content) -> some View {
        if !staticRendering {
            content
                .contentShape(Rectangle())
                .modifier(DropTargetHighlight(active: targeted, tint: p.voice, radius: 10, badge: "Hold back"))
                .onDrop(of: [.utf8PlainText, .plainText], delegate: BriefMailDropDelegate(section: .heldBack, model: model, targeted: $targeted))
        } else {
            content
        }
    }
}

/// Testable drop-target logic shared by `BriefMailDropDelegate` on `BriefHeldLine` and dock pills.
@MainActor
struct BriefMailDropLogic {
    var section: BriefDragSection
    var model: BriefModel
    var coordinator: DragSortCoordinator

    init(section: BriefDragSection, model: BriefModel, coordinator: DragSortCoordinator = .shared) {
        self.section = section
        self.model = model
        self.coordinator = coordinator
    }

    func activeBriefMailID() -> Int64? {
        guard case .briefMail(let id) = coordinator.activePayload() else { return nil }
        return id
    }

    func canAcceptActiveDrag() -> Bool {
        guard let id = activeBriefMailID() else { return false }
        return model.canAcceptBriefMailDrop(id: id, onto: section)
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
        guard let id = activeBriefMailID(),
              let item = model.content.mail.first(where: { $0.id == id }) else { return false }
        return withAnimation(.easeOut(duration: 0.2)) { model.moveMailCard(item, to: section) }
    }
}

private struct BriefMailDropDelegate: DropDelegate {
    var section: BriefDragSection
    var model: BriefModel
    @Binding var targeted: Bool

    private var logic: BriefMailDropLogic { BriefMailDropLogic(section: section, model: model) }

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
        if logic.activeBriefMailID() != nil {
            return logic.performActiveDrop()
        }
        defer { logic.coordinator.end() }
        guard let provider = info.itemProviders(for: [.utf8PlainText, .plainText]).first else { return false }
        let targetSection = section, model = model
        _ = provider.loadObject(ofClass: NSString.self) { object, _ in
            guard let raw = object as? NSString,
                  case .briefMail(let id) = DragSortPayload.decode(raw as String) else { return }
            Task { @MainActor in
                guard let item = model.content.mail.first(where: { $0.id == id }) else { return }
                _ = withAnimation(.easeOut(duration: 0.2)) { model.moveMailCard(item, to: targetSection) }
            }
        }
        return true
    }
}

/// Floating drop dock shown ONLY while dragging a "To process" mail card on the Brief, offering Worth reading and
/// Held back even when `BriefHeldLine` is hidden or scrolled out of sight. Isolated observer: zero Brief rebuilds.
struct BriefMailDragDropDock: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var model: BriefModel
    private let dock = DragSortDockState.shared

    var body: some View {
        if !staticRendering, case .briefMail(let id) = dock.active {
            let targets: [BriefDragSection] = [.worthReading, .heldBack].filter {
                model.canAcceptBriefMailDrop(id: id, onto: $0)
            }
            if !targets.isEmpty {
                HStack(spacing: 8) {
                    Text("Move to").font(.system(size: 11.5, weight: .medium)).foregroundStyle(p.dim)
                    ForEach(targets, id: \.self) { section in
                        BriefDockPill(section: section, model: model)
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

private struct BriefDockPill: View {
    @Environment(\.apPalette) private var p
    @State private var targeted = false
    var section: BriefDragSection
    var model: BriefModel

    private var title: String { section == .worthReading ? "Worth reading" : "Held back" }
    private var symbol: String { section == .worthReading ? "book" : "eye.slash" }
    private var tint: Color { section == .worthReading ? p.world : p.voice }

    var body: some View {
        HStack(spacing: 5) {
            Image(systemName: symbol).font(.system(size: 10.5, weight: .semibold))
            Text(title).font(.system(size: 12, weight: .semibold))
        }
        .foregroundStyle(targeted ? .white : tint)
        .padding(.horizontal, 10).padding(.vertical, 5)
        .background(Capsule().fill(targeted ? tint : tint.opacity(p.isDark ? 0.18 : 0.12)))
        .overlay(Capsule().strokeBorder(tint.opacity(targeted ? 1 : 0.4), lineWidth: 1))
        .scaleEffect(targeted ? 1.05 : 1)
        .animation(.easeOut(duration: 0.12), value: targeted)
        .contentShape(Capsule())
        .onDrop(of: [.utf8PlainText, .plainText], delegate: BriefMailDropDelegate(section: section, model: model, targeted: $targeted))
    }
}

/// Context menu / accessibility equivalent on Brief mail cards.
struct BriefMailMoveMenu: View {
    var item: MailItem
    var model: BriefModel

    var body: some View {
        if BriefDragSort.canDrop(item, onto: .worthReading) || BriefDragSort.canDrop(item, onto: .heldBack) {
            Menu {
                if BriefDragSort.canDrop(item, onto: .worthReading) {
                    Button {
                        withAnimation(.easeOut(duration: 0.2)) { _ = model.moveMailCard(item, to: .worthReading) }
                    } label: {
                        Label("Worth reading", systemImage: "book")
                    }
                }
                if BriefDragSort.canDrop(item, onto: .heldBack) {
                    Button {
                        withAnimation(.easeOut(duration: 0.2)) { _ = model.moveMailCard(item, to: .heldBack) }
                    } label: {
                        Label("Held back", systemImage: "eye.slash")
                    }
                }
            } label: {
                Label("Move to…", systemImage: "arrow.up.arrow.down")
            }
        }
    }
}
