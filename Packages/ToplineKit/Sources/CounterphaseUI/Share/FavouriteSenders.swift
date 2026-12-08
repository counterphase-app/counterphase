// Favourite a sender from Mail (8 December 2026, Marc expected a star like Feeds'): the star in the reader's sender
// line, the card and row hover actions, the Brief's mail cards, `…` and the context menu ("Add to favourites" /
// "Remove from favourites") and `*`. It adds or removes a `FavouritePerson` (name and address), merging with an entry
// that already has the address, or with one that has the same name and no address. Undo puts things back as they were.
// Never automatic: only the owner's click or key adds one.
//
// What a favourite does, as the hover text says (and nothing more): their new mail and posts show in the Brief's
// From your favourites, and Mail does not hold their mail back (a prioritised favourite person's mail lands in Worth
// reading at least: `MattersRules.decideLane`). It does not lift mail into Matters now by itself.

import SwiftUI
import Observation
import CounterphaseCore
import CounterphaseStore

@MainActor @Observable
public final class FavouriteSenders {
    /// Every favourite person, as stored (Settings → You → Favourite people).
    public private(set) var people: [FavouritePerson] = []
    @ObservationIgnored var store: FavouritePeopleStore?
    @ObservationIgnored public var now: () -> Date = Date.init

    public init(store: FavouritePeopleStore? = nil) {
        self.store = store
        reload()
    }

    /// The runtime attaches the store once it is open.
    public func attach(_ store: FavouritePeopleStore) {
        self.store = store
        reload()
    }

    public func reload() {
        let list = (try? store?.all()) ?? []
        if list != people { people = list }
    }

    /// One change, so Undo can put it back exactly.
    public enum Change: Equatable, Sendable {
        case added(FavouritePerson)
        /// An existing entry was switched on or given this address: `before` as it was.
        case updated(before: FavouritePerson, after: FavouritePerson)
        case removed(FavouritePerson)

        public var person: FavouritePerson {
            switch self {
            case .added(let p), .removed(let p): p
            case .updated(_, let after): after
            }
        }
        public var isOn: Bool { if case .removed = self { false } else { true } }
    }

    // MARK: Reading

    static func address(_ m: MailItem) -> String { m.addr.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }

    /// The entry this sender is: by address first, else an entry without an address whose name or alias is the sender's name.
    public func person(for m: MailItem) -> FavouritePerson? {
        let addr = Self.address(m)
        if !addr.isEmpty, let p = people.first(where: { $0.address.lowercased() == addr }) { return p }
        let name = m.from.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty, name.lowercased() != addr else { return nil }
        let folded = NameMatch.fold(name)
        return people.first { p in
            p.address.isEmpty && ([p.name] + p.aliases).contains { NameMatch.fold($0) == folded }
        }
    }

    /// A favourite now: an entry that is prioritised (the switch in Settings is what makes someone a favourite).
    public func isFavourite(_ m: MailItem) -> Bool { person(for: m)?.prioritise == true }

    /// Whether this mail can be starred: it has a sender address and is not the owner's own.
    public func canStar(_ m: MailItem) -> Bool { !Self.address(m).isEmpty && ShareAddress.isAddress(Self.address(m)) && !m.mine }

    // MARK: Changing

    /// Adds or removes the sender. Nil when nothing could be saved (no address, the store refused).
    @discardableResult
    public func toggle(_ m: MailItem) -> Change? {
        guard let store, canStar(m) else { return nil }
        reload()        // decide on the table as it is now (Settings or the share sheet may have changed it)
        let stamp = Timestamp(now().timeIntervalSince1970)
        do {
            if let p = person(for: m) {
                if p.prioritise {
                    try store.delete(id: p.id)
                    reload()
                    return .removed(p)
                }
                var on = p
                on.prioritise = true
                if on.address.isEmpty { on.address = Self.address(m) }
                let saved = try store.save(on, now: stamp)
                reload()
                return .updated(before: p, after: saved)
            }
            let saved = try store.save(FavouritePerson(name: Self.displayName(m), address: Self.address(m)), now: stamp)
            reload()
            return .added(saved)
        } catch {
            reload()
            return nil
        }
    }

    /// Takes a change back. Returns the line to show.
    @discardableResult
    public func undo(_ change: Change) -> String {
        guard let store else { return "Could not undo that" }
        let stamp = Timestamp(now().timeIntervalSince1970)
        switch change {
        case .added(let p):
            try? store.delete(id: p.id)
        case .updated(let before, _):
            _ = try? store.save(before, now: stamp)
        case .removed(let p):
            var again = p
            again.id = 0
            _ = try? store.save(again, now: stamp)
        }
        reload()
        return change.isOn ? "\(change.person.name) is no longer a favourite" : "\(change.person.name) is a favourite again"
    }

    /// The sender's name as Mail shows it, without quotes; the address when there is no name.
    static func displayName(_ m: MailItem) -> String {
        let name = m.from.trimmingCharacters(in: CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: "\"'")))
        return name.isEmpty ? address(m) : name
    }

    // MARK: Words

    public static let addTitle = "Add to favourites"
    public static let removeTitle = "Remove from favourites"
    public static let key = "*"
    /// What a favourite does, said only as far as it is true (see the file comment).
    public static let addHelp = "Add to favourites (*): their new mail and posts show in From your favourites on the Brief, and Mail won't hold their mail back"
    public static let onHelp = "A favourite (*): their new mail and posts show in From your favourites on the Brief. Click to remove"

    public static func line(_ change: Change) -> String {
        change.isOn ? "Added \(change.person.name) to favourites" : "Removed \(change.person.name) from favourites"
    }
}

// MARK: - The action rows and readers use

/// The star and the menu item. The shell provides it; nil in previews without a shell (no star shows).
public struct FavouriteSenderAction: Sendable {
    let senders: FavouriteSenders
    let toggleMail: @MainActor @Sendable (MailItem) -> Void

    public init(senders: FavouriteSenders, toggle: @escaping @MainActor @Sendable (MailItem) -> Void) {
        self.senders = senders; self.toggleMail = toggle
    }

    @MainActor public func isFavourite(_ m: MailItem) -> Bool { senders.isFavourite(m) }
    @MainActor public func canStar(_ m: MailItem) -> Bool { senders.canStar(m) }
    @MainActor public func toggle(_ m: MailItem) { toggleMail(m) }

    /// The hover-action pill: the star, filled amber when a favourite.
    @MainActor public func pill(_ m: MailItem, tint: Color) -> PillSpec {
        let on = isFavourite(m)
        return PillSpec(on ? FavouriteSenders.removeTitle : FavouriteSenders.addTitle, symbol: on ? "star.fill" : "star",
                        primary: on ? tint : nil, help: on ? FavouriteSenders.onHelp : FavouriteSenders.addHelp) { toggle(m) }
    }

    /// The `…` entry.
    @MainActor public func menuPill(_ m: MailItem) -> PillSpec {
        let on = isFavourite(m)
        return PillSpec(on ? FavouriteSenders.removeTitle : FavouriteSenders.addTitle, symbol: on ? "star.slash" : "star",
                        help: on ? FavouriteSenders.onHelp : FavouriteSenders.addHelp, group: .counterphase) { toggle(m) }
    }
}

private struct FavouriteSenderKey: EnvironmentKey { static let defaultValue: FavouriteSenderAction? = nil }

extension EnvironmentValues {
    public var favouriteSender: FavouriteSenderAction? {
        get { self[FavouriteSenderKey.self] }
        set { self[FavouriteSenderKey.self] = newValue }
    }
}

/// The star as a toggle (the reader's sender line) or as a quiet marker (cards and rows: only when a favourite).
struct FavouriteStar: View {
    @Environment(\.apPalette) private var p
    @Environment(\.favouriteSender) private var favourites
    @State private var hover = false
    var item: MailItem
    var toggle = false

    var body: some View {
        if let favourites, favourites.canStar(item) {
            let on = favourites.isFavourite(item)
            if toggle {
                Button { favourites.toggle(item) } label: {
                    Image(systemName: on ? "star.fill" : "star")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(on ? ChipHue.amber.color(p) : (hover ? p.dim : p.faint))
                        .frame(width: 18, height: 18)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .onHover { hover = $0 }
                .apHelp(on ? FavouriteSenders.onHelp : FavouriteSenders.addHelp)
                .accessibilityLabel(Text(on ? FavouriteSenders.removeTitle : FavouriteSenders.addTitle))
            } else if on {
                Image(systemName: "star.fill")
                    .font(.system(size: 9, weight: .semibold))
                    .foregroundStyle(ChipHue.amber.color(p))
                    .help("A favourite")
                    .accessibilityLabel(Text("A favourite"))
            }
        }
    }
}

/// "Add to favourites" / "Remove from favourites" in a mail's right-click menu.
struct FavouriteSenderMenuItem: View {
    @Environment(\.favouriteSender) private var favourites
    var item: MailItem

    var body: some View {
        if let favourites, favourites.canStar(item) {
            Button(favourites.isFavourite(item) ? FavouriteSenders.removeTitle : FavouriteSenders.addTitle) { favourites.toggle(item) }
        }
    }
}

// MARK: - Shell

extension ShellModel {
    /// The star, `*` and the menus, from Mail, the reader or the Brief. The store changes now, so the star, the row's
    /// marker and the Brief's From your favourites change in the same tick; Mail sorts again (`favouritesChanged`).
    /// Undo: the toast or Z, from any tab.
    public func toggleFavourite(_ m: MailItem) {
        guard let change = favouriteSenders.toggle(m) else {
            mail.status = favouriteSenders.canStar(m) ? "Favourites could not be changed" : "This mail has no sender address to add"
            return
        }
        favouriteSendersChanged()
        let senders = favouriteSenders
        mail.noteFavourite(FavouriteSenders.line(change)) { [weak self] in
            let line = senders.undo(change)
            self?.favouriteSendersChanged()
            return line
        }
        if tab == .brief { brief.noteFavouriteChange(FavouriteSenders.line(change)) }
    }

    /// Favourites changed here or elsewhere (Settings, the share sheet): the Brief regroups at once, Mail re-sorts.
    func favouriteSendersChanged() {
        brief.favourites.forgetSettings()
        brief.repickFeeds()
        favouritesChanged?()
    }

    var favouriteSenderAction: FavouriteSenderAction {
        FavouriteSenderAction(senders: favouriteSenders) { [weak self] m in self?.toggleFavourite(m) }
    }

    func wireFavouriteSenders() {
        mail.toggleFavourite = { [weak self] m in self?.toggleFavourite(m) }
        brief.toggleFavourite = { [weak self] m in self?.toggleFavourite(m) }
        brief.undoFavourite = { [weak self] in self?.mail.undoFavourite() }
    }
}

extension BriefModel {
    /// A star on the Brief: Z here takes it back.
    func noteFavouriteChange(_ line: String) {
        lastUndoable = .favourite
        status = line + " · Z to undo"
    }
}
