// Share (3 December 2026): favourite people (migration "share-1") and correspondents. Synthetic data only.

import CounterphaseCore
import GRDB
import Testing
@testable import CounterphaseStore

@Suite struct FavouritePeopleTests {
    @Test func migrationAddsTheTable() throws {
        let q = try CounterphaseSchema.open()
        let applied = try q.read { try CounterphaseSchema.migrator.appliedIdentifiers($0) }
        #expect(applied.contains("share-1"))
        let cols = try q.read { try $0.columns(in: "favourite_person").map(\.name) }
        #expect(cols == ["id", "name", "aliases", "address", "note", "prioritise", "created", "updated"])
    }

    @Test func addEditRemove() throws {
        let store = FavouritePeopleStore(try CounterphaseSchema.open())
        let sam = try store.save(FavouritePerson(name: " Sam Reader ", aliases: ["Sammy", "sammy"], address: "Sam@Example.test", note: "my brother"), now: 100)
        #expect(sam.id > 0 && sam.address == "sam@example.test" && sam.aliases == ["Sammy"])
        try store.save(FavouritePerson(name: "Alex Example", address: "alex@example.test"), now: 101)
        #expect(try store.all().map(\.name) == ["Alex Example", "Sam Reader"], "by name")
        #expect(try store.contains(address: "SAM@example.test"))

        var edited = sam
        edited.aliases = ["Sammy", "S"]
        edited.note = ""
        try store.save(edited, now: 102)
        let back = try #require(try store.all().first { $0.id == sam.id })
        #expect(back.aliases == ["Sammy", "S"] && back.note == "")

        #expect(throws: FavouritePeopleStore.Failure.duplicateAddress) {
            try store.save(FavouritePerson(name: "Other", address: "alex@example.test"), now: 103)
        }
        #expect(throws: FavouritePeopleStore.Failure.invalid) { try store.save(FavouritePerson(name: "", address: "x@example.test"), now: 103) }
        #expect(throws: FavouritePeopleStore.Failure.invalid) { try store.save(FavouritePerson(name: "X", address: "nope"), now: 103) }

        try store.delete(id: sam.id)
        #expect(try store.all().map(\.name) == ["Alex Example"])
    }

    @Test func correspondentsSkipListsAndNoReply() throws {
        let q = try CounterphaseSchema.open()
        try q.write { db in
            func msg(_ id: Int, _ name: String, _ addr: String, to: String = "", list: String? = nil, unsub: Int = 0) throws {
                try db.execute(sql: """
                    INSERT INTO message(id, mid, account, ts, from_name, from_addr, to_addrs, list_id, list_unsub, esp)
                    VALUES (?, ?, 'acct', ?, ?, ?, ?, ?, ?, 0)
                    """, arguments: [id, "m\(id)@example.test", 1000 + id, name, addr, to, list, unsub])
            }
            try msg(1, "Sam Reader", "sam@example.test")
            try msg(2, "Sam Reader", "sam@example.test")
            try msg(3, "Sam's Newsletter", "news@example.test", list: "news.example.test", unsub: 1)
            try msg(4, "Sam", "noreply@example.test")
            try msg(5, "Robin Owner", "me@example.test", to: "samuel.other@example.test")
            try db.execute(sql: "INSERT INTO location(msg_id, account, folder, role, uidvalidity, uid) VALUES (5, 'acct', 'Sent', 'sent', 1, 5)")
        }
        let people = try CorrespondentStore(q).people(matching: "sam")
        #expect(people.map(\.address) == ["sam@example.test", "samuel.other@example.test"])
        #expect(people.first?.name == "Sam Reader" && people.first?.count == 2)
    }

    @Test func favouriteAuthorsWithoutEmailAndPriorityFlag() throws {
        let q = try CounterphaseStore.inMemory().db
        let store = FavouritePeopleStore(q)
        let author1 = try store.save(FavouritePerson(name: "Rowan Vale", aliases: ["@rowan"], address: "", note: "Journalist"), now: 100)
        let author2 = try store.save(FavouritePerson(name: "Ada Writer", address: "", prioritise: true), now: 101)
        let muted = try store.save(FavouritePerson(name: "Quiet Friend", address: "quiet@example.test", prioritise: false), now: 102)

        #expect(author1.id > 0 && author2.id > 0 && muted.id > 0)
        let feedMatches = try store.priorityFeedMatches()
        #expect(feedMatches.contains("Rowan Vale") && feedMatches.contains("@rowan") && feedMatches.contains("Ada Writer"))
        #expect(!feedMatches.contains("Quiet Friend"))

        let mailCreators = try store.priorityCreators()
        #expect(mailCreators.contains { $0.match == "Rowan Vale" })
        #expect(!mailCreators.contains { $0.match == "quiet@example.test" })
    }
}
