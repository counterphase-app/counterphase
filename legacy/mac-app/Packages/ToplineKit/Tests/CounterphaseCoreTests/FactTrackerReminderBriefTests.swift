import Foundation
import Testing
@testable import CounterphaseCore

@Suite struct FactCheckGoldenTests {
    struct File: Decodable {
        struct HayOut: Decodable {
            let t: String; let ints: [Int]; let decs: [[Int]]; let times: [[Int]]; let months: [Int]; let days: [Int]; let words: [String]
        }
        struct Unv: Decodable { let text: String; let bad: [String] }
        struct Keep: Decodable { let text: String; let kept: String; let dropped: [String] }
        struct HayCase: Decodable {
            let texts: [String]; let year: Int; let allowed: [String]; let hay: HayOut; let unverified: [Unv]; let keep: [Keep]
        }
        struct Sent: Decodable { let `in`: String; let out: [String] }
        struct Fold: Decodable { let `in`: String; let out: String }
        struct Cal: Decodable { let low: String; let weekday: Int; let year: Int; let ok: Bool }
        let words: [String]
        let hays: [HayCase]
        let sentences: [Sent]
        let fold: [Fold]
        let calendar_ok: [Cal]
    }

    @Test func hayIndexMatchesPython() throws {
        let f = try Golden.load("facts", as: File.self)
        for c in f.hays {
            let h = FactCheck.Hay(c.texts, year: c.year)
            #expect(h.t.pyEquals(c.hay.t))
            #expect(h.ints == Set(c.hay.ints.map(String.init)), "\(c.texts)")
            #expect(h.decs == Set(c.hay.decs.map { "\($0[0]).\($0[1])" }), "\(c.texts)")
            #expect(Set(c.hay.times.map { "\($0[0]):\($0[1])" }) == Set((0..<100).flatMap { hh in (0..<100).compactMap { mm in h.hasTime(hh, mm) ? "\(hh):\(mm)" : nil } }))
            #expect(h.months == Set(c.hay.months) && h.days == Set(c.hay.days), "\(c.texts)")
            #expect(h.words == Set(c.hay.words))
        }
    }

    @Test func unverifiedAndKeptSentencesMatchPython() throws {
        let f = try Golden.load("facts", as: File.self)
        let words = Set(f.words)
        for c in f.hays {
            let h = FactCheck.Hay(c.texts, year: c.year)
            for u in c.unverified {
                #expect(FactCheck.unverified(u.text, h, allowed: c.allowed, commonWords: words) == u.bad, "\(u.text)")
            }
            for k in c.keep {
                let (kept, dropped) = FactCheck.keepVerified(k.text, h, allowed: c.allowed, commonWords: words)
                #expect(kept.pyEquals(k.kept) && dropped == k.dropped, "\(k.text)")
            }
        }
        for s in f.sentences { #expect(FactCheck.sentences(s.in) == s.out, "\(s.in)") }
        for s in f.fold { #expect(FactCheck.fold(s.in).pyEquals(s.out), "\(s.in)") }
        for c in f.calendar_ok { #expect(FactCheck.calendarOK(c.low, weekday: c.weekday, year: c.year) == c.ok, "\(c.low)") }
    }

    @Test func withoutADictionaryNamesAreNotChecked() {
        let h = FactCheck.Hay(["Hello"], year: 2026)
        #expect(FactCheck.unverified("Zorblax is invited.", h).isEmpty)
        #expect(FactCheck.unverified("Zorblax is invited.", h, commonWords: ["is", "invited"]) == ["Zorblax"])
    }
}

@Suite struct TrackersGoldenTests {
    struct File: Decodable {
        struct P: Decodable { let m: TrackerMail; let text: String; let expected: Tracker? }
        struct C: Decodable {
            struct M: Decodable { let from_name: String; let from_addr: String }
            let m: M; let text: String; let carrier: String
        }
        struct Collect: Decodable { let rows: [TrackerMail]; let expected: [Tracker] }
        let now: Int
        let tz: String
        let parse: [P]
        let carrier: [C]
        let collect: Collect
    }

    @Test func parseCarrierAndCollectMatchPython() throws {
        let f = try Golden.load("trackers", as: File.self)
        let tz = TimeZone(identifier: f.tz)!
        for p in f.parse {
            #expect(Trackers.observe(p.m, text: p.text, timeZone: tz) == p.expected, "\(p.m.subject ?? "")")
        }
        for c in f.carrier {
            #expect(Trackers.carrier(fromName: c.m.from_name, fromAddr: c.m.from_addr, text: c.text) == c.carrier, "\(c.text)")
        }
        // The prototype's rules (`observe`); the side panel's accuracy rules on top are tested in TrackerRulesTests.
        let collected = Trackers.collect(f.collect.rows, now: f.now, timeZone: tz) { Trackers.observe($0, text: $1, timeZone: $2) }
        #expect(collected.map(\.parity) == f.collect.expected)
        #expect(!f.collect.expected.isEmpty)
    }
}

@Suite struct ReminderViewGoldenTests {
    struct File: Decodable {
        struct Why: Decodable {
            struct Pair: Decodable {
                let rank: Int, why: String
                init(from d: Decoder) throws { var c = try d.unkeyedContainer(); rank = try c.decode(Int.self); why = try c.decode(String.self) }
            }
            let due: Int?; let created: Int?; let priority: String?; let expected: Pair?
        }
        let now: Int
        let tz: String
        let raw: [RawReminder]
        let snoozed: [String: Int]
        let expected: [ReminderItem]
        let why: [Why]
    }

    @Test func viewMatchesPython() throws {
        let f = try Golden.load("reminders", as: File.self)
        let tz = TimeZone(identifier: f.tz)!
        let v = ReminderView.view(f.raw, snoozed: f.snoozed, now: f.now, timeZone: tz)
        #expect(v.map(\.id) == f.expected.map(\.id))
        for (a, b) in zip(v, f.expected) { #expect(a == b, "\(a.id)") }
        for w in f.why {
            let got = ReminderView.why(due: w.due, created: w.created, priority: w.priority, now: f.now, timeZone: tz)
            #expect(got?.0 == w.expected?.rank && got?.1 == w.expected?.why)
        }
    }
}

@Suite struct BriefPicksGoldenTests {
    struct File: Decodable {
        struct PM: Decodable { let items: [MailItem]; let cap: Int; let chosen: [Int64]; let more: Int; let todo: Int; let recent: Int; let held: Int }
        struct PR: Decodable { let items: [ReminderItem]; let cap: Int; let chosen: [String]; let more: Int }
        struct Ev: Decodable { let raw: JSONValue; let cap: Int; let expected: [BriefPicks.Event] }
        struct Ag: Decodable {
            struct Out: Decodable { let items: [BriefPicks.Agent]; let more: Int }
            let rows: [BriefPicks.AgentRow]; let cap: Int; let expected: Out
        }
        let now: Int
        let pick_mail: [PM]
        let pick_reminders: [PR]
        let events: [Ev]
        let agents: [Ag]
    }

    @Test func picksEventsAndAgentsMatchPython() throws {
        let f = try Golden.load("brief", as: File.self)
        for p in f.pick_mail {
            let r = BriefPicks.pickMail(p.items, cap: p.cap)
            #expect(r.chosen.map(\.id) == p.chosen && r.more == p.more && r.todo == p.todo && r.recent == p.recent)
            #expect(BriefPicks.heldMail(p.items) == p.held)
        }
        for p in f.pick_reminders {
            let (c, more) = BriefPicks.pickReminders(p.items, cap: p.cap, now: f.now)
            #expect(c.map(\.id) == p.chosen && more == p.more)
        }
        for e in f.events { #expect(BriefPicks.events(e.raw, now: f.now, cap: e.cap, timeZone: Golden.zurich) == e.expected) }
        for a in f.agents {
            let r = BriefPicks.agents(a.rows, now: f.now, cap: a.cap, timeZone: Golden.zurich)
            #expect(r.items == a.expected.items && r.more == a.expected.more)
        }
    }
}
