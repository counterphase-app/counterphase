// Favourite a sender from Mail (8 December 2026): the star adds, removes and undoes a favourite person (name and
// address), merges with an existing entry by address or by name, updates the Brief's From your favourites and the star
// in the same tick, works from `*`, and never adds anyone by itself. Every name and address is invented.

import Foundation
import Testing
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseUI

@MainActor @Suite struct FavouriteSendersTests {
    static func mail(_ id: Int64, from: String, addr: String, subject: String = "Notes from the week", hoursAgo: Double = 1) -> MailItem {
        MailItem(id: id, mid: "<fav-\(id)@example.net>", from: from, addr: addr, subject: subject,
                 ts: Timestamp(MailFixtures.now.timeIntervalSince1970 - hoursAgo * 3600), unread: true, matters: false,
                 summary: "Argues small rooms work better with fewer doors.", summarised: true, tier: .held, lane: .worthReading)
    }

    static let ines = mail(9101, from: "Ines Duarte", addr: "Ines@Example.org")

    /// A shell with an empty favourites table, the Brief reading favourites from it, and one new mail from Ines.
    static func shell() throws -> (ShellModel, FavouritePeopleStore) {
        let store = FavouritePeopleStore(try CounterphaseSchema.open())
        let shell = ShellModel.fixtures(tab: .mail)
        shell.favouriteSenders.attach(store)
        shell.brief.favourites.debounce = .zero
        shell.brief.favourites.services.people = { (try? store.all()) ?? [] }
        shell.brief.update(BriefInputs(mail: [ines], reminders: [], calendar: .events([])))
        return (shell, store)
    }

    @Test func theStarAddsRemovesAndUndoes() throws {
        let (shell, store) = try Self.shell()
        var resorts = 0
        shell.favouritesChanged = { resorts += 1 }
        #expect(try store.all().isEmpty, "nobody is a favourite by itself")
        #expect(!shell.favouriteSenders.isFavourite(Self.ines))

        shell.toggleFavourite(Self.ines)
        let added = try #require(try store.all().first)
        #expect(added.name == "Ines Duarte" && added.address == "ines@example.org" && added.prioritise)
        #expect(shell.favouriteSenders.isFavourite(Self.ines), "the star fills in the same tick")
        #expect(shell.mail.bulkNotice?.text == "Added Ines Duarte to favourites" && shell.mail.bulkNotice?.canUndo == true)
        #expect(resorts == 1, "Mail sorts again")

        // Undo (the toast or Z) takes it back.
        shell.mail.undo()
        #expect(try store.all().isEmpty)
        #expect(!shell.favouriteSenders.isFavourite(Self.ines))
        #expect(shell.mail.bulkNotice?.text == "Ines Duarte is no longer a favourite")

        // Add again, then remove; Undo brings the same person back.
        shell.toggleFavourite(Self.ines)
        shell.toggleFavourite(Self.ines)
        #expect(try store.all().isEmpty)
        #expect(shell.mail.bulkNotice?.text == "Removed Ines Duarte from favourites")
        shell.mail.undo()
        #expect(try store.all().map(\.address) == ["ines@example.org"])
        #expect(shell.favouriteSenders.isFavourite(Self.ines))
    }

    @Test func mergesWithAnExistingEntryByAddressOrName() throws {
        let (shell, store) = try Self.shell()
        // Someone kept for Share… only (not prioritised), with aliases and a note.
        try store.save(FavouritePerson(name: "Ines", aliases: ["Inês"], address: "ines@example.org", note: "writes Small Rooms",
                                       prioritise: false), now: 1)
        shell.favouriteSenders.reload()      // as Settings does (profileChanged)
        #expect(!shell.favouriteSenders.isFavourite(Self.ines))
        shell.toggleFavourite(Self.ines)
        let merged = try store.all()
        #expect(merged.count == 1)
        #expect(merged[0].prioritise && merged[0].name == "Ines" && merged[0].note == "writes Small Rooms" && merged[0].aliases == ["Inês"])
        shell.mail.undo()
        #expect(try store.all().first?.prioritise == false, "Undo puts the entry back as it was")

        // A writer saved by name only gets this address.
        let tomas = Self.mail(9102, from: "Tomás Vega", addr: "tomas@example.com")
        try store.save(FavouritePerson(name: "Tomas Vega", address: ""), now: 1)
        shell.favouriteSenders.reload()
        #expect(shell.favouriteSenders.isFavourite(tomas), "matched by name while it has no address")
        shell.toggleFavourite(tomas)       // already a favourite: removed
        #expect(try !store.all().contains { $0.name == "Tomas Vega" })
        shell.mail.undo()
        shell.toggleFavourite(Self.mail(9103, from: "Nadia Okafor", addr: "nadia@example.com"))
        #expect(try store.all().count == 3)
    }

    @Test func theBriefSectionUpdatesInTheSameTick() throws {
        let (shell, _) = try Self.shell()
        #expect(!shell.brief.favourites.groups.contains { $0.items.contains { $0.mailID == 9101 } })
        shell.toggleFavourite(Self.ines)
        let group = try #require(shell.brief.favourites.groups.first { $0.items.contains { $0.mailID == 9101 } })
        #expect(group.name == "Ines Duarte")
        shell.mail.undo()
        #expect(!shell.brief.favourites.groups.contains { $0.items.contains { $0.mailID == 9101 } }, "and leaves on Undo")

        // From the Brief: the card's star, then Z there.
        shell.tab = .brief
        shell.toggleFavourite(Self.ines)
        #expect(shell.brief.status == "Added Ines Duarte to favourites · Z to undo")
        #expect(shell.brief.handle(.char("z")))
        #expect(!shell.favouriteSenders.isFavourite(Self.ines))
        #expect(!shell.brief.favourites.groups.contains { $0.items.contains { $0.mailID == 9101 } })
    }

    @Test func starKeyAndMenuWords() throws {
        let (shell, store) = try Self.shell()
        shell.mail.openFromElsewhere(Self.ines)
        #expect(shell.mail.handle(.char("*")))
        #expect(try store.all().count == 1)
        let action = shell.favouriteSenderAction
        #expect(action.menuPill(Self.ines).title == "Remove from favourites")
        #expect(action.pill(Self.ines, tint: .orange).symbol == "star.fill")
        #expect(shell.mail.handle(.char("*")))
        #expect(try store.all().isEmpty)
        #expect(action.menuPill(Self.ines).title == "Add to favourites")
        #expect(action.pill(Self.ines, tint: .orange).symbol == "star")
        // No address, or the owner's own mail: no star.
        var mine = Self.ines
        mine.mine = true
        #expect(!action.canStar(mine))
        #expect(!action.canStar(Self.mail(9104, from: "Someone", addr: "")))
    }
}
