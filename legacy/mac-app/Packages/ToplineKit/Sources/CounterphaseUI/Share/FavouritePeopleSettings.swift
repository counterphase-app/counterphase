// Settings → You → Favourite people (3 December 2026): the people "share to sam" finds first. Name, nicknames or
// other names, one address and an optional line about who they are (the note model may use it). Add, edit, remove.
// Kept in the store (`favourite_person`); not secret, so not in the Keychain.
// The X field (9 December 2026): takes @name, name or a pasted x.com link, echoes the handle it understood, says why
// when it cannot be one, and offers Check on X ↗. Stored as an @ alias. A new or changed handle gets one first check
// through Grok (a week back) when X via Grok is set up; each handle's row shows how it is doing (`XHandleHealth`).

import SwiftUI
import Observation
import CounterphaseCore
import CounterphaseStore

/// What the X field understood: the handles, or why one cannot be a handle.
public struct XHandleField: Sendable, Hashable {
    public var handles: [String] = []
    public var problem: String?

    /// Reads one handle or several, separated by commas or spaces.
    public static func read(_ text: String) -> XHandleField {
        var out = XHandleField()
        for part in text.split(whereSeparator: { $0 == "," || $0.isWhitespace }).map(String.init) where !part.isEmpty {
            switch GrokHandles.parse(part) {
            case .empty: continue
            case .handle(let h):
                if !out.handles.contains(where: { $0.caseInsensitiveCompare(h) == .orderedSame }) { out.handles.append(h) }
            case .invalid(let why):
                if out.problem == nil { out.problem = why }
            }
        }
        return out
    }

    /// "X · @BetterCallMedhi", or nil when empty.
    public var echo: String? { handles.isEmpty ? nil : "X · " + handles.map { "@" + $0 }.joined(separator: ", ") }
}

/// A request from outside Settings for the Favourite people card: add someone (the `+` on Feeds' and the Brief's
/// Favourites headers) or edit the person with a handle (Edit on the never-seen line). Settings opens on the
/// Favourites pane and the card takes the request when it appears.
@MainActor @Observable
public final class FavouritesIntent {
    public enum Request: Equatable, Sendable { case add, edit(handle: String) }
    public static let shared = FavouritesIntent()
    public private(set) var pending: Request?
    public init() {}
    public func request(_ r: Request) { pending = r }
    func take() -> Request? { defer { pending = nil }; return pending }
}

@MainActor @Observable
public final class FavouritePeopleModel {
    @ObservationIgnored let store: FavouritePeopleStore
    @ObservationIgnored let now: () -> Date
    @ObservationIgnored var onChange: () -> Void
    /// One first check through Grok for a new or changed handle (nil: X via Grok is not wired, as in tests).
    @ObservationIgnored var checkHandle: (@MainActor (String) async -> GrokFavouritesOutcome)?
    /// Each handle's stored checks, or nil when Favourite people on X is not set up (no status is shown then).
    @ObservationIgnored var loadChecks: (@MainActor () -> [String: GrokPersonCheck]?)?
    /// "It's just quiet" on a handle.
    @ObservationIgnored var acknowledge: (@MainActor (String) -> Void)?
    public private(set) var people: [FavouritePerson] = []
    /// The row being edited (id 0: a new one), or nil.
    public var editing: FavouritePerson?
    /// The editor's other names as typed ("Sam, Sammy"): nicknames, not X handles.
    public var aliasText = ""
    /// The editor's X field as typed ("@samreader" or a pasted link).
    public var xText = ""
    public private(set) var error: String?
    /// Per lower-cased handle; nil when X via Grok is not set up.
    public private(set) var checks: [String: GrokPersonCheck]?
    /// Handles being checked for the first time.
    public private(set) var checking: Set<String> = []
    /// The first check's result in words, per lower-cased handle ("Found 3 posts", "Nothing in the last 7 days").
    public private(set) var checkNotes: [String: String] = [:]

    public init(store: FavouritePeopleStore, now: @escaping () -> Date = Date.init, onChange: @escaping () -> Void = {}) {
        self.store = store; self.now = now; self.onChange = onChange
        reload()
    }

    public func reload() {
        people = (try? store.all()) ?? []
        checks = loadChecks?()
    }

    /// What the X field understood.
    public var xField: XHandleField { XHandleField.read(xText) }

    public func beginAdd() {
        editing = FavouritePerson(name: "", address: "")
        aliasText = ""
        xText = ""
        error = nil
    }

    public func beginEdit(_ p: FavouritePerson) {
        editing = p
        let split = Self.split(p.aliases)
        aliasText = split.names.joined(separator: ", ")
        xText = split.handles.map { "@" + $0 }.joined(separator: ", ")
        error = nil
    }

    /// The person holding `handle` (case-insensitive), opened in the editor.
    @discardableResult
    public func beginEdit(handle: String) -> Bool {
        guard let p = people.first(where: { Self.handles(of: $0).contains { $0.caseInsensitiveCompare(handle) == .orderedSame } }) else { return false }
        beginEdit(p)
        return true
    }

    /// Aliases as X handles (written @name, or a pasted X link) and other names.
    static func split(_ aliases: [String]) -> (handles: [String], names: [String]) {
        var names: [String] = []
        for a in aliases.map({ $0.trimmingCharacters(in: .whitespacesAndNewlines) }) where !a.isEmpty {
            if (a.hasPrefix("@") || GrokHandles.isXLink(a)), GrokHandles.normalise(a) != nil { continue }
            names.append(a)
        }
        return (GrokFavouritesFeed.handles(aliases: aliases), names)
    }

    static func handles(of p: FavouritePerson) -> [String] { GrokFavouritesFeed.handles(aliases: p.aliases) }

    public func cancel() { editing = nil; error = nil }

    @discardableResult
    public func save() -> Bool {
        guard var p = editing else { return false }
        let x = xField
        if let why = x.problem { error = why; return false }
        let before = people.first(where: { $0.id == p.id && p.id != 0 }).map(Self.handles(of:)) ?? []
        let names = aliasText.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        p.aliases = names + x.handles.map { "@" + $0 }
        do {
            try store.save(p, now: Timestamp(now().timeIntervalSince1970))
            editing = nil
            error = nil
            reload()
            onChange()
            let added = x.handles.filter { h in !before.contains { $0.caseInsensitiveCompare(h) == .orderedSame } }
            if p.prioritise { for h in added { firstCheck(h) } }
            return true
        } catch FavouritePeopleStore.Failure.duplicateAddress {
            error = "Another favourite already has this address."
        } catch {
            self.error = "Give a name (and a valid email address if you include one)."
        }
        return false
    }

    /// One small Grok check for a new handle, a week back; its result shows on the person's row.
    func firstCheck(_ handle: String) {
        guard let check = checkHandle, checks != nil else { return }
        let key = handle.lowercased()
        guard checking.insert(key).inserted else { return }
        checkNotes[key] = nil
        Task { [weak self] in
            let outcome = await check(handle)
            guard let self else { return }
            self.checking.remove(key)
            self.checkNotes[key] = Self.note(outcome)
            self.reload()
        }
    }

    static func note(_ outcome: GrokFavouritesOutcome) -> String? {
        switch outcome {
        case .done(let n, _): return n == 0 ? "Nothing in the last 7 days" : "Found \(n) \(n == 1 ? "post" : "posts")"
        case .off, .noHandles, .needsConsent, .needsKey: return nil
        default: return "Not checked: " + outcome.message
        }
    }

    public func acknowledgeQuiet(_ handle: String) {
        acknowledge?(handle)
        reload()
    }

    public func remove(_ p: FavouritePerson) {
        try? store.delete(id: p.id)
        if editing?.id == p.id { editing = nil }
        reload()
        onChange()
    }

    public func togglePrioritise(_ p: FavouritePerson, _ on: Bool) {
        var updated = p
        updated.prioritise = on
        _ = try? store.save(updated, now: Timestamp(now().timeIntervalSince1970))
        reload()
        onChange()
    }
}

struct FavouritePeopleSection: View {
    @Environment(\.apPalette) private var p
    @State private var model: FavouritePeopleModel
    @State private var intent = FavouritesIntent.shared
    var tint: Color

    init(store: CounterphaseStore, tint: Color, onChange: @escaping () -> Void = {},
         checkHandle: (@MainActor (String) async -> GrokFavouritesOutcome)? = nil,
         loadChecks: (@MainActor () -> [String: GrokPersonCheck]?)? = nil,
         acknowledge: (@MainActor (String) -> Void)? = nil) {
        let m = FavouritePeopleModel(store: FavouritePeopleStore(store.db), onChange: onChange)
        m.checkHandle = checkHandle
        m.loadChecks = loadChecks
        m.acknowledge = acknowledge
        m.reload()
        _model = State(initialValue: m)
        self.tint = tint
    }

    var body: some View {
        GuidedCard {
            HStack(spacing: 6) {
                GuidedHeading("Favourite people", tint: tint)
                InfoHover(text: "Friends, family, coworkers, authors and creators whose mail and feed posts are always prioritised. When you include an email address, Share… also finds them first. An X handle brings their posts into Feeds through Grok.")
                Spacer()
                if model.editing == nil { PillButton("Add…", symbol: "plus", primary: tint) { model.beginAdd() } }
            }
            GuidedNote("Authors, creators, friends, family or coworkers whose mail and feed posts are always prioritised. Leave email blank for authors or creators you follow in Feeds.")
            if model.people.isEmpty, model.editing == nil {
                GuidedNote("None yet. Add people whose work or messages you never want to miss.")
            }
            ForEach(model.people) { person in
                if model.editing?.id == person.id { editor } else { row(person) }
            }
            if let e = model.editing, e.id == 0 { editor }
        }
        .settingAnchor("taught.favouritePeople")
        .onAppear { take() }
        .onChange(of: intent.pending) { take() }
    }

    /// A request from Feeds or the Brief: add someone, or edit the person with a handle.
    private func take() {
        switch intent.take() {
        case .add?: model.beginAdd()
        case .edit(let h)?: model.beginEdit(handle: h)
        case nil: break
        }
    }

    private func row(_ f: FavouritePerson) -> some View {
        let split = FavouritePeopleModel.split(f.aliases)
        return HStack(alignment: .top, spacing: 10) {
            GuidedSwitch("Always prioritise \(f.name)", on: Binding(get: { f.prioritise }, set: { model.togglePrioritise(f, $0) }))
                .apHelp("Always prioritise their mail and feed posts")
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(f.name).font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink)
                    if !split.names.isEmpty { Text(split.names.joined(separator: ", ")).font(.system(size: 12)).foregroundStyle(p.dim).lineLimit(1) }
                }
                if !f.address.isEmpty { Text(f.address).font(.system(size: 12)).foregroundStyle(p.faint).lineLimit(1) }
                if !f.note.isEmpty { Text(f.note).font(.system(size: 12)).foregroundStyle(p.dim).lineLimit(1) }
                ForEach(split.handles, id: \.self) { h in handleStatus(h, person: f) }
            }
            Spacer()
            QuietButton(title: "Edit") { model.beginEdit(f) }
            QuietButton(title: "Remove") { model.remove(f) }
        }
    }

    /// "@name · Last post 2 days ago"; never seen: an amber dot and Check on X ↗ · Edit · It's just quiet.
    @ViewBuilder private func handleStatus(_ h: String, person: FavouritePerson) -> some View {
        let key = h.lowercased()
        let amber = ChipHue.amber.color(p)
        let check = model.checks?[key]
        let health = XHandleHealth.of(check, now: Date())
        let hint = model.checks != nil && XHandleHealth.needsHint(check, now: Date())
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 6) {
                if hint { Circle().fill(amber).frame(width: 7, height: 7) }
                Text("X · @" + h).font(.system(size: 12, weight: .medium)).foregroundStyle(p.text)
                if model.checking.contains(key) {
                    ProgressView().controlSize(.mini)
                    Text("Checking…").font(.system(size: 12)).foregroundStyle(p.faint)
                } else if let note = model.checkNotes[key] {
                    Text(note).font(.system(size: 12)).foregroundStyle(p.faint)
                } else if model.checks != nil {
                    Text(health.title(now: Date())).font(.system(size: 12)).foregroundStyle(hint ? amber : p.faint)
                        .apHelp(hint ? "Grok has not found a post from @\(h) in \(XHandleHealth.neverSeenAfter) or more checks. It may be a typo, or the account may just be quiet. Grok is a search, so it can miss posts."
                                     : "What Grok found when it last checked @\(h).")
                }
            }
            if hint {
                HStack(spacing: 12) {
                    if let url = GrokHandles.profileURL(h) {
                        QuietButton(title: "Check on X ↗", color: amber) { SafeOpen.open(url) }
                    }
                    QuietButton(title: "Edit") { model.beginEdit(person) }
                    QuietButton(title: "It's just quiet") { model.acknowledgeQuiet(h) }
                }
            }
        }
    }

    private var editor: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .bottom, spacing: 10) {
                GuidedField(label: "Name", placeholder: "Sam Reader", text: Binding(get: { model.editing?.name ?? "" }, set: { model.editing?.name = $0 }))
                GuidedField(label: "Nicknames or other names", placeholder: "Sammy", text: $model.aliasText)
            }
            xField
            HStack(alignment: .bottom, spacing: 10) {
                GuidedField(label: "Email address (optional)", placeholder: "sam@example.test",
                            text: Binding(get: { model.editing?.address ?? "" }, set: { model.editing?.address = $0 }))
                GuidedField(label: "About them (optional)", placeholder: "Coworker, favourite journalist…",
                            text: Binding(get: { model.editing?.note ?? "" }, set: { model.editing?.note = $0 }))
            }
            HStack(spacing: 8) {
                GuidedSwitch("Always prioritise their mail and feed posts", on: Binding(get: { model.editing?.prioritise ?? true }, set: { model.editing?.prioritise = $0 }))
                Text("Always prioritise their mail and feed posts").font(.system(size: 12.5)).foregroundStyle(p.text)
            }
            HStack(spacing: 10) {
                PillButton("Save", primary: tint) { model.save() }
                    .disabled(model.xField.problem != nil)
                QuietButton(title: "Cancel") { model.cancel() }
                if let e = model.error { Text(e).font(.system(size: 12)).foregroundStyle(p.overdue) }
                Spacer()
            }
        }
        .padding(10)
        .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(p.card2))
    }

    /// The X field and the line under it: what was understood, or why it cannot be a handle, and Check on X ↗.
    private var xField: some View {
        let x = model.xField
        return VStack(alignment: .leading, spacing: 4) {
            GuidedField(label: "X account (optional)", placeholder: "Paste a profile link, or type @name", text: $model.xText)
            HStack(spacing: 8) {
                if let why = x.problem {
                    Image(systemName: "exclamationmark.circle").font(.system(size: 11)).foregroundStyle(p.overdue)
                    Text(why).font(.system(size: 12)).foregroundStyle(p.overdue)
                } else if let echo = x.echo {
                    Image(systemName: "checkmark.circle").font(.system(size: 11)).foregroundStyle(tint)
                    Text(echo).font(.system(size: 12, weight: .medium)).foregroundStyle(p.text)
                    if x.handles.count == 1, let url = GrokHandles.profileURL(x.handles[0]) {
                        QuietButton(title: "Check on X ↗", color: tint) { SafeOpen.open(url) }
                            .apHelp("Opens x.com/\(x.handles[0]) in your browser, so you can see the account is the right one. Counterphase sends nothing.")
                    }
                } else {
                    Text("Read through Grok for favourite people only; xAI bills each refresh.").font(.system(size: 12)).foregroundStyle(p.faint)
                }
            }
        }
    }
}
