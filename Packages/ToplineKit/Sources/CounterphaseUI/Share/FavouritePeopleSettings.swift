// Settings → You → Favourite people (3 December 2026): the people "share to sam" finds first. Name, nicknames or
// other names, one address and an optional line about who they are (the note model may use it). Add, edit, remove.
// Kept in the store (`favourite_person`); not secret, so not in the Keychain.

import SwiftUI
import Observation
import CounterphaseCore
import CounterphaseStore

@MainActor @Observable
public final class FavouritePeopleModel {
    @ObservationIgnored let store: FavouritePeopleStore
    @ObservationIgnored let now: () -> Date
    @ObservationIgnored var onChange: () -> Void
    public private(set) var people: [FavouritePerson] = []
    /// The row being edited (id 0: a new one), or nil.
    public var editing: FavouritePerson?
    /// The editor's aliases as typed ("Sam, Sammy").
    public var aliasText = ""
    public private(set) var error: String?

    public init(store: FavouritePeopleStore, now: @escaping () -> Date = Date.init, onChange: @escaping () -> Void = {}) {
        self.store = store; self.now = now; self.onChange = onChange
        reload()
    }

    public func reload() { people = (try? store.all()) ?? [] }

    public func beginAdd() {
        editing = FavouritePerson(name: "", address: "")
        aliasText = ""
        error = nil
    }

    public func beginEdit(_ p: FavouritePerson) {
        editing = p
        aliasText = p.aliases.joined(separator: ", ")
        error = nil
    }

    public func cancel() { editing = nil; error = nil }

    @discardableResult
    public func save() -> Bool {
        guard var p = editing else { return false }
        p.aliases = aliasText.split(separator: ",").map { String($0) }
        do {
            try store.save(p, now: Timestamp(now().timeIntervalSince1970))
            editing = nil
            error = nil
            reload()
            onChange()
            return true
        } catch FavouritePeopleStore.Failure.duplicateAddress {
            error = "Another favourite already has this address."
        } catch {
            self.error = "Give a name (and a valid email address if you include one)."
        }
        return false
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
    var tint: Color

    init(store: CounterphaseStore, tint: Color, onChange: @escaping () -> Void = {}) {
        _model = State(initialValue: FavouritePeopleModel(store: FavouritePeopleStore(store.db), onChange: onChange))
        self.tint = tint
    }

    var body: some View {
        GuidedCard {
            HStack(spacing: 6) {
                GuidedHeading("Favourite people", tint: tint)
                InfoHover(text: "Friends, family, coworkers, authors and creators whose mail and feed posts are always prioritised. When you include an email address, Share… also finds them first.")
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
    }

    private func row(_ f: FavouritePerson) -> some View {
        HStack(spacing: 10) {
            GuidedSwitch(tint: tint, on: Binding(get: { f.prioritise }, set: { model.togglePrioritise(f, $0) }))
                .apHelp("Always prioritise their mail and feed posts")
            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: 6) {
                    Text(f.name).font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink)
                    if !f.aliases.isEmpty { Text(f.aliases.joined(separator: ", ")).font(.system(size: 12)).foregroundStyle(p.dim).lineLimit(1) }
                }
                if !f.address.isEmpty { Text(f.address).font(.system(size: 12)).foregroundStyle(p.faint).lineLimit(1) }
                if !f.note.isEmpty { Text(f.note).font(.system(size: 12)).foregroundStyle(p.dim).lineLimit(1) }
            }
            Spacer()
            QuietButton(title: "Edit") { model.beginEdit(f) }
            QuietButton(title: "Remove") { model.remove(f) }
        }
    }

    private var editor: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .bottom, spacing: 10) {
                GuidedField(label: "Name", placeholder: "Sam Reader", text: Binding(get: { model.editing?.name ?? "" }, set: { model.editing?.name = $0 }))
                GuidedField(label: "Nicknames, handles or other names", placeholder: "Sammy, @samreader", text: $model.aliasText)
            }
            HStack(alignment: .bottom, spacing: 10) {
                GuidedField(label: "Email address (optional)", placeholder: "sam@example.test",
                            text: Binding(get: { model.editing?.address ?? "" }, set: { model.editing?.address = $0 }))
                GuidedField(label: "About them (optional)", placeholder: "Coworker, favourite journalist…",
                            text: Binding(get: { model.editing?.note ?? "" }, set: { model.editing?.note = $0 }))
            }
            HStack(spacing: 8) {
                GuidedSwitch(tint: tint, on: Binding(get: { model.editing?.prioritise ?? true }, set: { model.editing?.prioritise = $0 }))
                Text("Always prioritise their mail and feed posts").font(.system(size: 12.5)).foregroundStyle(p.text)
            }
            HStack(spacing: 10) {
                PillButton("Save", primary: tint) { model.save() }
                QuietButton(title: "Cancel") { model.cancel() }
                if let e = model.error { Text(e).font(.system(size: 12)).foregroundStyle(p.overdue) }
                Spacer()
            }
        }
        .padding(10)
        .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(p.card2))
    }
}
