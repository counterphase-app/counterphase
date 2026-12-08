// Drag-and-drop sorting between Feeds' priority sections (Favourites, For you, More, Held back).
// Pure validation and rule-target mapping live in `FeedDragSort` (tested without views). Drops reuse `FeedbackCenter`
// (no second rule system), re-rank immediately with animation, and offer Undo on the toast and ⌘Z.
//
// Search results (`.results`) and time-based Earlier (`.earlier`) are NOT drop targets and reject drops.

import SwiftUI
import UniformTypeIdentifiers
import CounterphaseCore

// MARK: - Pure policy and mapping

public enum FeedDragSort {
    /// Sections that represent priority/sorting tiers and accept drops.
    /// `.earlier` (time/seen) and `.results` (search) are rejected.
    public static func isDropTarget(_ section: FeedSection) -> Bool {
        switch section {
        case .favourites, .forYou, .more, .held: true
        case .earlier, .results: false
        }
    }

    /// The visible section `item` currently sits in (`.earlier` renders under `.more`).
    public static func currentSection(of item: SocialItem, favourites: FeedFavourites, now: Date, learning: FeedLearning = .none) -> FeedSection {
        let s = FeedRanking.section(item, favourites: favourites, now: now, learning: learning)
        return s == .earlier ? .more : s
    }

    /// Whether `item` can be moved to `target` (target must be a valid sorting section different from its current one).
    public static func canDrop(_ item: SocialItem, onto target: FeedSection, favourites: FeedFavourites, now: Date,
                               learning: FeedLearning = .none) -> Bool {
        guard isDropTarget(target) else { return false }
        return currentSection(of: item, favourites: favourites, now: now, learning: learning) != target
    }

    /// Whether dropping `items` onto `target` is valid (at least one item would move).
    public static func canDrop(_ items: [SocialItem], onto target: FeedSection, favourites: FeedFavourites, now: Date,
                               learning: FeedLearning = .none) -> Bool {
        guard isDropTarget(target) else { return false }
        return items.contains { canDrop($0, onto: target, favourites: favourites, now: now, learning: learning) }
    }

    /// The sortable section a feed row acts as a drop target for, or nil for non-sortable rows (e.g. search results).
    public static func dropSection(for row: FeedRow) -> FeedSection? {
        switch row.kind {
        case .section(let section, _):
            return isDropTarget(section) ? section : nil
        case .group:
            return .more
        case .item(_, let ctx):
            if ctx.section == .earlier { return .more }
            return isDropTarget(ctx.section) ? ctx.section : nil
        case .more(let key, _, _):
            if key == "held" { return .held }
            if key == "tier:favourites" { return .favourites }
            if key == "tier:forYou" { return .forYou }
            return nil
        case .run(let key, _, _):
            if key.hasPrefix("run:favourites:") { return .favourites }
            if key.hasPrefix("run:forYou:") { return .forYou }
            return nil
        case .busy:
            return .forYou
        case .empty:
            return nil
        }
    }

    /// Menu / VoiceOver move targets available for `item`.
    public static func moveTargets(for item: SocialItem, favourites: FeedFavourites, now: Date,
                                   learning: FeedLearning = .none) -> [FeedSection] {
        let all: [FeedSection] = [.favourites, .forYou, .more, .held]
        return all.filter { canDrop(item, onto: $0, favourites: favourites, now: now, learning: learning) }
    }

    /// What rule to teach when moving `item` to `section`:
    /// - `.favourites`: More on the source (same rule as starring, putting future items from this source in Favourites).
    /// - `.forYou`: More on the item's topic when it has one, else this item (lifts to For you without starring the source).
    /// - `.more`: Less on the source (or item), unstarred so it sits in More rather than For you / Favourites / Held back.
    /// - `.held`: Never on the source (or item), holding future items from it back.
    public struct Plan: Equatable, Sendable {
        public var effect: RuleEffect
        public var targets: [RuleTarget]
        public var legacy: String?
        public var unstar: Bool
        public var sentence: String
    }

    public static func plan(for item: SocialItem, to section: FeedSection) -> Plan? {
        guard isDropTarget(section) else { return nil }
        let subject = item.ruleSubject()
        let source = item.starTarget(.source)
            ?? subject.targets.first(where: { $0.kind == .source })
            ?? item.starTarget(.author)
        let topic = subject.targets.first(where: { $0.kind == .topic })
        let fallbackItem = subject.item.map { [$0] } ?? Array(subject.targets.prefix(1))

        switch section {
        case .favourites:
            let targets = source.map { [$0] } ?? fallbackItem
            guard !targets.isEmpty else { return nil }
            let name = targets[0].label
            return Plan(effect: .more, targets: targets, legacy: "star", unstar: false,
                        sentence: "Future items from \(name) go to Favourites.")
        case .forYou:
            let targets = topic.map { [$0] } ?? fallbackItem
            guard !targets.isEmpty else { return nil }
            let sentence = topic.map { "Future items about \($0.label) go to For you." } ?? "Shown in For you."
            return Plan(effect: .more, targets: targets, legacy: nil, unstar: true, sentence: sentence)
        case .more:
            let targets = source.map { [$0] } ?? fallbackItem
            guard !targets.isEmpty else { return nil }
            let name = targets[0].label
            return Plan(effect: .less, targets: targets, legacy: nil, unstar: true,
                        sentence: "Future items from \(name) go to More.")
        case .held:
            let targets = source.map { [$0] } ?? fallbackItem
            guard !targets.isEmpty else { return nil }
            let name = targets[0].label
            return Plan(effect: .never, targets: targets, legacy: nil, unstar: true,
                        sentence: "Future items from \(name) will be held back.")
        case .earlier, .results:
            return nil
        }
    }
}

// MARK: - SocialModel drag-sort actions

/// Undo record for a Feeds drag-sort move.
struct FeedDragUndo: Equatable {
    var batches: [String]
    var removedStoredFavourites: [String]
    var addedStoredFavourites: [String]
    var addedKeptNew: [Int64]
}

extension SocialModel {
    /// Moves feed items `ids` into a sortable section (`.favourites`, `.forYou`, `.more`, or `.held`),
    /// updating teaching rules through `FeedbackCenter` and re-ranking at once. Returns true if moved.
    @discardableResult
    public func moveFeed(ids: [Int64], to section: FeedSection) -> Bool {
        guard FeedDragSort.isDropTarget(section) else { return false }
        let at = now()
        var seen = Set<Int64>()
        let uniqueIDs = ids.filter { seen.insert($0).inserted }
        let moving = uniqueIDs.compactMap { id in items.first { $0.id == id } }
            .filter { FeedDragSort.canDrop($0, onto: section, favourites: favourites, now: at, learning: learning) }
        guard !moving.isEmpty else { return false }

        var batches: [String] = []
        var removedStored: [String] = []
        var addedStored: [String] = []
        var addedKeptNew: [Int64] = []
        var sentence = ""

        // Keep freshly seen items visible in Favourites/For you for this session so the move is immediate.
        if section == .favourites || section == .forYou {
            for item in moving where item.seen && at.timeIntervalSince(item.published) < FeedRanking.newWindow {
                if insertKeptNew(item.id) { addedKeptNew.append(item.id) }
            }
        }

        if let taught {
            for item in moving {
                guard let plan = FeedDragSort.plan(for: item, to: section) else { continue }
                let subject = item.ruleSubject()
                let retireIDs = conflictingFeedRules(for: item, plan: plan, in: taught.rules)
                if plan.unstar {
                    removedStored += removeStoredFavourites(matching: item)
                }
                if let receipt = taught.teachFeedMove(effect: plan.effect, targets: plan.targets, retiring: retireIDs,
                                                      subject: subject, legacy: plan.legacy, sentence: plan.sentence) {
                    batches.append(receipt.batch)
                    if sentence.isEmpty { sentence = receipt.sentence }
                }
            }
            guard !batches.isEmpty else { return false }
            // Keep SocialModel synchronized even in standalone tests where ShellModel didn't wire `taught.changed`.
            setRules(taught.rules)
        } else {
            // Fixture fallback without FeedbackCenter.
            for item in moving {
                guard let plan = FeedDragSort.plan(for: item, to: section) else { continue }
                if section == .favourites {
                    let name = item.sourceTitle.isEmpty ? item.creator : item.sourceTitle
                    if !favourites.contains(item) {
                        favourites.set(name, true)
                        addedStored.append(name)
                        setFavourite?(name, name, true)
                    }
                } else if plan.unstar {
                    for name in [item.sourceTitle, item.creator] where !name.isEmpty {
                        if favourites.matches.contains(FeedFavourites.fold(name)) {
                            favourites.set(name, false)
                            removedStored.append(name)
                            setFavourite?(name, name, false)
                        }
                    }
                }
                if sentence.isEmpty { sentence = plan.sentence }
            }
            rebuild()
        }

        if moving.count > 1 {
            sentence = "Moved \(moving.count) items to \(section.title)."
        }

        // Unfold the target section if it was folded so the user sees where their item landed.
        if isFolded(section) { setFold([section], false) }

        recordDragUndo(FeedDragUndo(batches: batches, removedStoredFavourites: removedStored,
                                    addedStoredFavourites: addedStored, addedKeptNew: addedKeptNew))
        presentDragNotice(sentence, canUndo: true)
        return true
    }

    @discardableResult
    public func moveFeed(_ item: SocialItem, to section: FeedSection) -> Bool {
        moveFeed(ids: [item.id], to: section)
    }

    public func canAcceptFeedDrop(ids: [Int64], onto section: FeedSection) -> Bool {
        guard FeedDragSort.isDropTarget(section) else { return false }
        let matched = ids.compactMap { id in items.first { $0.id == id } }
        return FeedDragSort.canDrop(matched, onto: section, favourites: favourites, now: now(), learning: learning)
    }

    /// Finds active Feeds rules on this item (or its source/author) that would override or conflict with `plan`.
    private func conflictingFeedRules(for item: SocialItem, plan: FeedDragSort.Plan, in allRules: [KnowledgeRecord]) -> [String] {
        let nowStamp = Timestamp(now().timeIntervalSince1970)
        let subject = item.ruleSubject()
        var retire: [String] = []
        let sourceFold = FeedFavourites.fold(item.sourceTitle)
        let authorFold = FeedFavourites.fold(item.creator)
        for r in allRules where r.inForce(at: nowStamp) && r.destination == .feeds {
            // If moving out of Favourites, retire any star rule for this item's source or author.
            if plan.unstar, r.effect == .more, r.targets.count == 1, [.source, .author].contains(r.targets[0].kind) {
                let lbl = FeedFavourites.fold(r.targets[0].label)
                if (!sourceFold.isEmpty && lbl == sourceFold) || (!authorFold.isEmpty && lbl == authorFold) {
                    retire.append(r.id)
                    continue
                }
            }
            // Retire any existing matching rule on this subject whose effect contradicts the target.
            if subject.matches(all: r.targets), r.effect != plan.effect {
                retire.append(r.id)
            }
        }
        return retire
    }
}

// MARK: - SwiftUI drag and drop modifiers

/// Attaches native drag initiation to a Feed item row (skipped in static rendering and search results).
struct FeedDragSource: ViewModifier {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var item: SocialItem?
    var section: FeedSection?

    func body(content: Content) -> some View {
        if !staticRendering, let item, section != .results {
            let payload = DragSortPayload.feed([item.id])
            content.draggable(DragSortCoordinator.startDrag(payload)) {
                DragLiftPreview(title: item.sourceName, subtitle: item.title, tint: p.world)
            }
        } else {
            content
        }
    }
}

/// Isolated per-row / per-header / per-group drop target for Feed sections. Hover state lives strictly in
/// `@State private var targeted`, so hovering across rows never rebuilds `FeedListPane` or sibling `FeedRowView`s.
struct FeedSectionDropTarget: ViewModifier {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @State private var targeted = false
    var section: FeedSection?
    var isHeader: Bool
    var model: SocialModel

    private func tint(for section: FeedSection) -> Color {
        if let hue = section.hue { return hue.color(p) }
        return section == .forYou ? p.voice : p.world
    }

    func body(content: Content) -> some View {
        if !staticRendering, let section, FeedDragSort.isDropTarget(section) {
            content
                .contentShape(Rectangle())
                .modifier(DropTargetHighlight(active: targeted, tint: tint(for: section),
                                              radius: isHeader ? 8 : 10,
                                              badge: "Move to \(section.title)"))
                .onDrop(of: [.utf8PlainText, .plainText], delegate: FeedSectionDropDelegate(section: section, model: model, targeted: $targeted))
        } else {
            content
        }
    }
}

/// Testable drop-target logic shared by `FeedSectionDropDelegate` across headers, group headers, rows and dock pills.
@MainActor
struct FeedSectionDropLogic {
    var section: FeedSection
    var model: SocialModel
    var coordinator: DragSortCoordinator

    init(section: FeedSection, model: SocialModel, coordinator: DragSortCoordinator = .shared) {
        self.section = section
        self.model = model
        self.coordinator = coordinator
    }

    func activeFeedIDs() -> [Int64]? {
        guard case .feed(let ids) = coordinator.activePayload() else { return nil }
        return ids
    }

    func canAcceptActiveDrag() -> Bool {
        guard let ids = activeFeedIDs() else { return false }
        return model.canAcceptFeedDrop(ids: ids, onto: section)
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
        guard let ids = activeFeedIDs() else { return false }
        return withAnimation(.easeOut(duration: 0.2)) { model.moveFeed(ids: ids, to: section) }
    }
}

private struct FeedSectionDropDelegate: DropDelegate {
    var section: FeedSection
    var model: SocialModel
    @Binding var targeted: Bool

    private var logic: FeedSectionDropLogic { FeedSectionDropLogic(section: section, model: model) }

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
        if logic.activeFeedIDs() != nil {
            return logic.performActiveDrop()
        }
        defer { logic.coordinator.end() }
        guard let provider = info.itemProviders(for: [.utf8PlainText, .plainText]).first else { return false }
        let targetSection = section, model = model
        _ = provider.loadObject(ofClass: NSString.self) { object, _ in
            guard let raw = object as? NSString,
                  case .feed(let ids) = DragSortPayload.decode(raw as String) else { return }
            Task { @MainActor in
                _ = withAnimation(.easeOut(duration: 0.2)) { model.moveFeed(ids: ids, to: targetSection) }
            }
        }
        return true
    }
}

/// Floating drop dock shown ONLY while dragging a Feed item, so empty or folded sections (like Favourites or Held back)
/// are always reachable. Isolated observer: zero rebuilds of `FeedListPane` or rows.
struct FeedDragDropDock: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var model: SocialModel
    private let dock = DragSortDockState.shared

    var body: some View {
        if !staticRendering, case .feed(let ids) = dock.active {
            let targets: [FeedSection] = [.favourites, .forYou, .more, .held].filter {
                model.canAcceptFeedDrop(ids: ids, onto: $0)
            }
            if !targets.isEmpty {
                HStack(spacing: 8) {
                    Text("Move to").font(.system(size: 11.5, weight: .medium)).foregroundStyle(p.dim)
                    ForEach(targets, id: \.self) { section in
                        FeedDockPill(section: section, model: model)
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

private struct FeedDockPill: View {
    @Environment(\.apPalette) private var p
    @State private var targeted = false
    var section: FeedSection
    var model: SocialModel

    private var tint: Color {
        if let hue = section.hue { return hue.color(p) }
        return section == .forYou ? p.voice : p.world
    }

    var body: some View {
        HStack(spacing: 5) {
            Image(systemName: section.symbol).font(.system(size: 10.5, weight: .semibold))
            Text(section.title).font(.system(size: 12, weight: .semibold))
        }
        .foregroundStyle(targeted ? .white : tint)
        .padding(.horizontal, 10).padding(.vertical, 5)
        .background(Capsule().fill(targeted ? tint : tint.opacity(p.isDark ? 0.18 : 0.12)))
        .overlay(Capsule().strokeBorder(tint.opacity(targeted ? 1 : 0.4), lineWidth: 1))
        .scaleEffect(targeted ? 1.05 : 1)
        .animation(.easeOut(duration: 0.12), value: targeted)
        .contentShape(Capsule())
        .onDrop(of: [.utf8PlainText, .plainText], delegate: FeedSectionDropDelegate(section: section, model: model, targeted: $targeted))
    }
}

/// "Move to…" submenu for Feed item context menus (keyboard / accessibility equivalent of drag-and-drop).
struct FeedMoveMenu: View {
    var item: SocialItem
    var model: SocialModel

    var body: some View {
        let targets = FeedDragSort.moveTargets(for: item, favourites: model.favourites, now: model.now(), learning: model.learning)
        if !targets.isEmpty {
            Menu {
                ForEach(targets, id: \.self) { section in
                    Button {
                        withAnimation(.easeOut(duration: 0.2)) { _ = model.moveFeed(item, to: section) }
                    } label: {
                        Label(section.title, systemImage: section.symbol)
                    }
                }
            } label: {
                Label("Move to…", systemImage: "arrow.up.arrow.down")
            }
        }
    }
}

/// VoiceOver accessibility actions matching drag-and-drop moves between Feed sections.
struct FeedMoveAccessibilityActions: ViewModifier {
    var item: SocialItem?
    var model: SocialModel

    func body(content: Content) -> some View {
        if let item {
            let targets = FeedDragSort.moveTargets(for: item, favourites: model.favourites, now: model.now(), learning: model.learning)
            content
                .modifier(FeedOptionalMoveAction(label: "Move to Favourites", enabled: targets.contains(.favourites)) {
                    _ = model.moveFeed(item, to: .favourites)
                })
                .modifier(FeedOptionalMoveAction(label: "Move to For you", enabled: targets.contains(.forYou)) {
                    _ = model.moveFeed(item, to: .forYou)
                })
                .modifier(FeedOptionalMoveAction(label: "Move to More", enabled: targets.contains(.more)) {
                    _ = model.moveFeed(item, to: .more)
                })
                .modifier(FeedOptionalMoveAction(label: "Move to Held back", enabled: targets.contains(.held)) {
                    _ = model.moveFeed(item, to: .held)
                })
        } else {
            content
        }
    }
}

private struct FeedOptionalMoveAction: ViewModifier {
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
