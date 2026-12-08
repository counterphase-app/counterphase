// "What Counterphase knows", in Settings → You: every rule, list, interest and silence, searchable, each with its plain
// sentence, where it came from, when it was last confirmed and an example, with Edit, Pause and Delete, and its
// history with Undo. What was noticed rather than said (favourite writers Counterphase found, inferred records) looks
// different and offers "Make it a rule" or "Forget". Names and interests typed in the You fields show here read-only.

import SwiftUI
import CounterphaseCore
import CounterphaseStore

@MainActor @Observable
public final class KnownPageModel {
    public private(set) var records: [KnowledgeRecord] = []
    /// Interests from the You fields and favourite writers (read-only here).
    public private(set) var derived: [KnowledgeRecord] = []
    public private(set) var history: [String: [KnowledgeRevision]] = [:]
    public var search = ""
    public var notice = ""
    public private(set) var lastBatch: String?
    /// Your writing style: one card per language, learning on or stopped, Sent mail on or off (KnownStyle.swift).
    public internal(set) var styleCards: [KnowledgeRecord] = []
    public internal(set) var styleSettings = ReplyStyleSettings()
    public internal(set) var styleSamples: [String: Int] = [:]
    /// The assistant model runs on this Mac: Sent mail is learned from by default.
    public internal(set) var routeIsLocal = false
    @ObservationIgnored let store: CounterphaseStore
    @ObservationIgnored let now: () -> Date
    /// After a change: the screens are rebuilt (the runtime's reload, through Settings).
    @ObservationIgnored public var changed: @MainActor () -> Void = {}
    /// Switches a favourite writer off (Forget on a writer Counterphase noticed).
    @ObservationIgnored public var forgetWriter: @MainActor (String) -> Void = { _ in }

    public init(store: CounterphaseStore, now: @escaping () -> Date = Date.init) {
        self.store = store; self.now = now
        reload()
    }

    var knowledge: KnowledgeStore { KnowledgeStore(store.db) }
    var stamp: Timestamp { Timestamp(now().timeIntervalSince1970) }

    public func reload() {
        records = ((try? knowledge.records()) ?? []).filter { $0.state != .retired }.sorted { $0.created > $1.created }
        derived = RuntimeStore(store).derivedInterests()
        lastBatch = try? knowledge.lastUndoableBatch()
        reloadStyle()
    }

    /// The records the search matches (sentence, name, members, aliases), by kind.
    public func shown(_ kinds: Set<KnowledgeKind>) -> [KnowledgeRecord] {
        let q = KnowledgeText.words(search)
        return (records + derived).filter { r in
            guard kinds.contains(r.kind) else { return false }
            guard !q.isEmpty else { return true }
            let hay = KnowledgeText.words([r.says, r.name, r.scope.display] .joined(separator: " ")
                                          + " " + (r.list?.members.map(\.name).joined(separator: " ") ?? "")
                                          + " " + (r.interest?.aliases.joined(separator: " ") ?? ""))
            return q.allSatisfy { w in hay.contains { $0.hasPrefix(w) } }
        }
    }

    public func isInferred(_ r: KnowledgeRecord) -> Bool { r.origin.isInferred || r.confidence < 1 }
    public func isDerived(_ r: KnowledgeRecord) -> Bool { RuntimeStore.isDerived(r.id) }

    // MARK: Changes

    func done(_ batch: String?, _ line: String) {
        if let batch { lastBatch = batch }
        notice = line
        reload()
        changed()
    }

    public func togglePause(_ r: KnowledgeRecord) {
        let batch = try? knowledge.setState(r.id, r.state == .paused ? .active : .paused, now: stamp)
        done(batch ?? nil, r.state == .paused ? "Resumed." : "Paused. It no longer applies.")
    }

    public func delete(_ r: KnowledgeRecord) {
        let batch = try? knowledge.delete([r.id], now: stamp)
        done(batch, "Deleted. Undo brings it back.")
    }

    /// Saves an edit: the sentence, and for a list its members, for an interest its aliases, for a rule its effect and
    /// fallback.
    public func save(_ r: KnowledgeRecord, says: String, names: String, effect: Lane?, fallback: RuleFallback?) {
        var x = r
        let s = says.trimmingCharacters(in: .whitespacesAndNewlines)
        if !s.isEmpty { x.says = s }
        let list = names.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        if var l = x.list {
            let old = Dictionary(l.members.map { (KnowledgeText.fold($0.name), $0) }, uniquingKeysWith: { a, _ in a })
            l.members = list.map { old[KnowledgeText.fold($0)] ?? KnowledgeEntity(name: $0) }
            x.list = l
        }
        if var i = x.interest { i.aliases = list; x.interest = i }
        if var rule = x.rule {
            if let effect { rule.effect = effect }
            if let fallback { rule.fallback = fallback }
            x.rule = rule
        }
        x.confirmed = stamp
        guard x != r else { return }
        done(try? knowledge.save([x], now: stamp), "Saved.")
    }

    /// An inferred interest becomes one you told it: kept, never fading, edited here.
    public func makeRule(_ r: KnowledgeRecord) {
        if isDerived(r) {
            guard let i = r.interest else { return }
            let told = KnowledgeRecord(id: KnowledgeRecord.newID(.interest), kind: .interest, says: i.name + ": " + i.category.phrase + ".",
                                       origin: .told, created: stamp, interest: i)
            done(try? knowledge.save([told], now: stamp), "Kept as yours: " + i.name + ".")
        } else {
            var x = r
            x.origin = .told
            x.confidence = 1
            x.confirmed = stamp
            done(try? knowledge.save([x], now: stamp), "Kept as yours.")
        }
    }

    /// Forget something noticed: a favourite writer is switched off, an inferred record is retired.
    public func forget(_ r: KnowledgeRecord) {
        if r.id.hasPrefix("fav:") {
            forgetWriter(String(r.id.dropFirst(4)))
            notice = "Forgotten. Switch it back on under Favourite writers."
            reload()
            changed()
        } else if !isDerived(r) {
            done(try? knowledge.setState(r.id, .retired, now: stamp) ?? nil, "Forgotten. Undo brings it back.")
        }
    }

    public func loadHistory(_ id: String) { history[id] = (try? knowledge.history(id)) ?? [] }
    public func hideHistory(_ id: String) { history[id] = nil }

    public func undo(_ batch: String) {
        _ = try? knowledge.undo(batch: batch, now: stamp)
        for id in history.keys { loadHistory(id) }
        done(nil, "Undone.")
        lastBatch = try? knowledge.lastUndoableBatch()
    }

    public func undoLast() { if let b = lastBatch { undo(b) } }

    static let date: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.dateFormat = "d MMM yyyy"
        return f
    }()

    public static func day(_ ts: Timestamp?) -> String {
        guard let ts, ts > 0 else { return "" }
        return date.string(from: Date(timeIntervalSince1970: TimeInterval(ts)))
    }
}

// MARK: - The page

struct KnownPageSection: View {
    @Environment(\.apPalette) private var p
    @Environment(\.openSettingsPane) private var openSettingsPane
    @State private var model: KnownPageModel
    var tint: Color

    init(store: CounterphaseStore, tint: Color, changed: @escaping @MainActor () -> Void, forgetWriter: @escaping @MainActor (String) -> Void) {
        let m = KnownPageModel(store: store)
        m.changed = changed
        m.forgetWriter = forgetWriter
        _model = State(initialValue: m)
        self.tint = tint
    }

    var body: some View {
        GuidedCard {
            HStack(spacing: 8) {
                GuidedHeading("What Counterphase knows", tint: tint)
                InfoHover(text: "Rules, lists, interests and silences you taught, and what Counterphase noticed. Your rules always apply; noticed things only suggest.")
                Spacer()
                if model.lastBatch != nil {
                    PillButton("Undo last change", compact: true) { model.undoLast() }.fixedSize()
                }
            }
            GuidedField(placeholder: "Search", text: $model.search)
            KnownStyleSection(model: model, tint: tint)
            // Rules live in What you've taught (3 December 2026): one list for Mail, Feeds, the Brief and Agents.
            HStack(spacing: 8) {
                GuidedNote("Your More, Less and Never rules are in What Counterphase learnt.")
                if let openSettingsPane {
                    QuietButton(title: "Open", color: tint) { openSettingsPane(.taught) }
                        .apHelp("See every rule, where it applies and how often it decided something")
                }
            }
            group("Lists and interests", [.list, .interest], empty: "None yet.")
            group("Silences", [.silence], empty: "None. Silence a suggestion from its Why here.")
            let notes = model.shown([.fact, .guidance])
            if !notes.isEmpty { group("Facts and guidance", [.fact, .guidance], empty: "") }
            if !model.notice.isEmpty { GuidedNote(model.notice, color: tint) }
        }
        .onAppear { model.reload() }
    }

    @ViewBuilder private func group(_ title: String, _ kinds: Set<KnowledgeKind>, empty: String) -> some View {
        let list = model.shown(kinds)
        VStack(alignment: .leading, spacing: 8) {
            Text(title).font(.system(size: 12.5, weight: .semibold)).foregroundStyle(p.dim)
            if list.isEmpty {
                if !empty.isEmpty { GuidedNote(empty) }
            } else {
                ForEach(list) { r in KnownRow(record: r, model: model, tint: tint) }
            }
        }
    }
}

private struct KnownRow: View {
    @Environment(\.apPalette) private var p
    var record: KnowledgeRecord
    var model: KnownPageModel
    var tint: Color
    @State private var editing = false
    @State private var says = ""
    @State private var names = ""
    @State private var effect: Lane?
    @State private var fallback: RuleFallback?

    var body: some View {
        let inferred = model.isInferred(record)
        let derived = model.isDerived(record)
        let shape = RoundedRectangle(cornerRadius: 9, style: .continuous)
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(record.says).font(.system(size: 13.5, weight: inferred ? .regular : .semibold))
                    .italic(inferred).foregroundStyle(record.state == .paused ? p.faint : p.ink)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                if record.state == .paused { CategoryChip("paused", hue: .grey) }
                CategoryChip(inferred ? "noticed" : record.kind.title.lowercased(), hue: inferred ? .teal : .violet)
            }
            Text(meta(derived: derived)).font(.system(size: 11.5)).foregroundStyle(p.faint).lineLimit(2)
            if editing { editor } else { buttons(inferred: inferred, derived: derived) }
            if let revs = model.history[record.id] { historyView(revs) }
        }
        .padding(10)
        .background(shape.fill(inferred ? Color.clear : p.card2))
        .overlay(shape.strokeBorder(inferred ? p.line : Color.clear, style: StrokeStyle(lineWidth: 1, dash: inferred ? [4, 3] : [])))
    }

    private func meta(derived: Bool) -> String {
        var parts: [String] = [record.origin.label.prefix(1).uppercased() + record.origin.label.dropFirst()]
        if derived { parts.append(record.id.hasPrefix("fav:") ? "change under Favourite writers" : "change in the fields above") }
        if record.scope.kind != .all { parts.append("for " + record.scope.display) }
        if let c = record.confirmed, c > 0 { parts.append("confirmed " + KnownPageModel.day(c)) }
        if let e = record.examples.first, !e.subject.isEmpty { parts.append("e.g. ‘" + e.subject + "’") }
        if let l = record.list, !l.members.isEmpty, !record.says.contains(l.members[0].name) {
            parts.append(l.members.map(\.name).joined(separator: ", "))
        }
        return parts.joined(separator: " · ")
    }

    @ViewBuilder private func buttons(inferred: Bool, derived: Bool) -> some View {
        HStack(spacing: 6) {
            if inferred {
                PillButton("Make it a rule", primary: tint, compact: true) { model.makeRule(record) }.fixedSize()
                    .help("Keep it as something you told Counterphase; it then never fades")
                PillButton("Forget", compact: true) { model.forget(record) }.fixedSize()
            }
            if !derived {
                PillButton("Edit", compact: true) { startEdit() }.fixedSize()
                PillButton(record.state == .paused ? "Resume" : "Pause", compact: true) { model.togglePause(record) }.fixedSize()
                PillButton("Delete", compact: true) { model.delete(record) }.fixedSize()
                PillButton(model.history[record.id] == nil ? "History" : "Hide history", compact: true) {
                    if model.history[record.id] == nil { model.loadHistory(record.id) } else { model.hideHistory(record.id) }
                }
                .fixedSize()
            }
            Spacer(minLength: 0)
        }
    }

    private func startEdit() {
        says = record.says
        names = record.list?.members.map(\.name).joined(separator: ", ") ?? record.interest?.aliases.joined(separator: ", ") ?? ""
        effect = record.rule?.effect
        fallback = record.rule?.fallback
        editing = true
    }

    private var editor: some View {
        VStack(alignment: .leading, spacing: 8) {
            GuidedField(label: "Sentence", placeholder: "In one plain sentence", text: $says)
            if record.list != nil { GuidedField(label: "Members, separated by commas", placeholder: "Rowan Vale, Ada Reyes", text: $names) }
            if record.interest != nil { GuidedField(label: "Other spellings, separated by commas", placeholder: "R. Vale", text: $names) }
            if record.rule != nil {
                HStack(spacing: 6) {
                    ForEach([Lane.needsYou, .worthReading, .held], id: \.self) { l in
                        chip(TeachDraft.lanePhraseCapital(l), on: effect == l) { effect = l }
                    }
                    Text("·").foregroundStyle(p.faint)
                    chip("Otherwise hold back", on: fallback == .held) { fallback = .held }
                    chip("Otherwise as usual", on: fallback == .usual) { fallback = .usual }
                }
            }
            HStack(spacing: 6) {
                PillButton("Save", primary: tint, compact: true) {
                    model.save(record, says: says, names: names, effect: effect, fallback: fallback)
                    editing = false
                }
                .fixedSize()
                PillButton("Cancel", compact: true) { editing = false }.fixedSize()
            }
        }
    }

    private func chip(_ title: String, on: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title).font(.system(size: 11.5, weight: .medium)).lineLimit(1).fixedSize()
                .foregroundStyle(on ? p.ink : p.text)
                .padding(.horizontal, 8).padding(.vertical, 2)
                .background(Capsule().fill(on ? tint.opacity(0.18) : p.card))
                .overlay(Capsule().strokeBorder(on ? tint.opacity(0.5) : p.line))
        }
        .buttonStyle(.plain)
    }

    private func historyView(_ revs: [KnowledgeRevision]) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            ForEach(revs) { r in
                HStack(spacing: 8) {
                    Text(KnownPageModel.day(r.ts)).font(.system(size: 11.5)).foregroundStyle(p.faint).frame(width: 86, alignment: .leading)
                    Text(KnownRowText.action(r)).font(.system(size: 12)).foregroundStyle(p.text).lineLimit(1)
                    Spacer(minLength: 0)
                    if r.action != "undo" { QuietButton(title: "Undo") { model.undo(r.batch) }.font(.system(size: 12)) }
                }
            }
        }
        .padding(.top, 4)
    }
}

/// How a revision reads in a record's history.
enum KnownRowText {
    static func action(_ r: KnowledgeRevision) -> String {
        if r.action == "update", r.after?.kind == .style { return "You edited it" }
        return switch r.action {
        case "create": "Made"
        case "update": "Changed: " + (r.after?.says ?? "")
        case "pause": "Paused"
        case "resume": "Resumed"
        case "retire": "Retired"
        case "delete": "Deleted"
        case "confirm": "Confirmed"
        case "undo": "Undone"
        case "learn": "Learnt from your replies"
        default: r.action
        }
    }
}
