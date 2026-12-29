// The brain-dump gate, the bar's filter letting go, the no-model reading of a dump, and the working phrase (9 December
// 2026; docs/proposals/2026-12-09-omnibar-actions-and-whimsy-fable.md, slice 1). Pure rules, no clock, no model. Every
// name here is invented.

import Foundation
import Testing
@testable import CounterphaseCore

@Suite struct OmnibarDumpGateTests {
    @Test func severalEventsAndRemindersAtOnceAreADump() {
        let dumps = [
            "dentist Thursday at 3, lunch with Sam on Friday at 12:30 at the usual place, remind me to renew the parking permit",
            "remind me to call Ada before Monday and buy stamps tomorrow",
            "dentist Thursday at 3\nlunch with Sam Friday\nremind me to renew the parking permit",
            "- Book the car service\n- Call Acme Plumbing on Monday\n- Pay the window cleaner",
            "Lunch with Priya on Wednesday at 1pm. Then drinks with Sam on Friday at 6pm.",
            "remind me to water the plants tonight; dinner with Ada on Saturday at 7",
            "I need to call the bank tomorrow and also book a haircut for next week",
        ]
        for d in dumps {
            #expect(OmnibarDumpGate.read(d) == .agenda, "\(d)")
            #expect(Omnibar.dump(d) == .agenda, "\(d)")
        }
    }

    @Test func questionsSearchesAndSingleRequestsKeepTheirRoutes() {
        let notDumps = [
            "",
            "invoice",
            "what's on Thursday and Friday?",
            "what did Sam say about lunch on Friday, and is it still on",
            "summarise today's mail, then show me tomorrow's meetings",
            "remind me to call the plumber on Friday",
            "lunch with Mike on Wednesday at 12:30, at the usual place",
            "add an event for lunch on Tuesday at 1pm",
            "remind me to buy milk and eggs",
            "write an email to Sam about the invoice",
            "from:sam is:held after:2026-12-01, before:2026-12-09",
            "remind me to call Ada on Monday and Tuesday",
        ]
        for t in notDumps { #expect(OmnibarDumpGate.read(t) == nil, "\(t)") }
    }

    @Test func clausesSplitWhereOneItemEndsAndTheNextStarts() {
        #expect(OmnibarDumpGate.clauses("dentist Thursday at 3, lunch with Sam Friday and then call Ada") ==
                ["dentist Thursday at 3", "lunch with Sam Friday", "call Ada"])
        #expect(OmnibarDumpGate.clauses("1. Book flights\n2) Pay rent; renew passport") == ["Book flights", "Pay rent", "renew passport"])
        #expect(OmnibarDumpGate.clauses("lunch with Sam and Priya on Friday") == ["lunch with Sam and Priya on Friday"],
                "a plain \"and\" between names is not a new item")
    }

    @Test func theFilterLetsGoOnceTheWordsReadAsASentence() {
        // Short keyword lookups (1–4 words) filter at once, as the Search box did.
        for t in ["invoice", "class trip", "Acme Plumbing quote", "boiler service quote march"] {
            #expect(Omnibar.filters(t), "\(t)")
        }
        // Questions, action commands, a line break, more than four words, a request or a dump: the page keeps its normal list.
        #expect(!Omnibar.filters("invoice\n"))
        #expect(!Omnibar.filters("what does the invoice say?"), "question releases filter")
        #expect(!Omnibar.filters("who is Obama"), "question lead releases filter")
        #expect(!Omnibar.filters("archive this"), "action verb releases filter")
        #expect(!Omnibar.filters("save this for later"), "action verb releases filter")
        #expect(!Omnibar.filters("boiler service quote march april"), "five words release filter")
        #expect(!Omnibar.filters("remind me to call the plumber on Friday"))
        #expect(!Omnibar.filters("dentist Thursday at 3, lunch Friday"))
        // A search written with operators always filters, whatever its length.
        #expect(Omnibar.filters("from:acme in:archive quote boiler service invoice march april may june"))
        #expect(Omnibar.filters(""))
    }

    @Test func withoutAModelADumpIsReadOnThisMac() throws {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "Europe/London")!
        let now = Date(timeIntervalSince1970: 1_796_724_000)        // Tuesday 8 December 2026, 10:00 UTC
        let x = AgendaTextFallback.read("lunch with Sam on Friday at 12:30, remind me to renew the parking permit, dentist tomorrow at 3pm",
                                        now: now, calendar: c)
        #expect(x.events.map(\.date) == ["2026-12-11", "2026-12-09"])
        #expect(x.events.map(\.startTime) == ["12:30", "15:00"])
        #expect(x.events.allSatisfy { $0.timeZone == "Europe/London" })
        #expect(x.reminders.count == 1)
        #expect(x.reminders.first?.title.localizedCaseInsensitiveContains("parking permit") == true)
        #expect(x.reminders.first?.title.lowercased().hasPrefix("remind") == false)
    }

    @Test func fallbackMapsRoughTimesOfDayToDefaultTimes() {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "Europe/London")!
        let now = Date(timeIntervalSince1970: 1_796_724_000)        // Tuesday 8 December 2026, 10:00 UTC
        let x = AgendaTextFallback.read(
            "remind me to call Alex Thursday in the afternoon, remind me to send invoice Friday in the af, remind me to water plants tomorrow morning, remind me to buy milk tonight",
            now: now, calendar: c)
        #expect(x.reminders.count == 4)
        #expect(x.reminders.map(\.dueTime) == ["14:00", "14:00", "09:00", "18:00"])
        let custom = QuickAddSettings(afternoon: ClockTime(hour: 15, minute: 30)!)
        let y = AgendaTextFallback.read("remind me to call Alex Thursday in the afternoon, remind me to buy milk Friday", now: now, calendar: c, settings: custom)
        #expect(y.reminders.map(\.dueTime) == ["15:30", nil])
    }
}

@Suite struct ModelWorkingPhraseTests {
    typealias P = ModelWorkingPhrase

    @Test func thePoolsHoldTheCuratedWords() {
        for w in ["Warming up on your Mac", "Putting the kettle on", "Finding its glasses"] { #expect(P.waking.contains(w), "\(w)") }
        for w in ["Your Mac is having a think", "Working it out in-house"] { #expect(P.local.contains(w), "\(w)") }
        for w in ["Dialling in", "Waiting for it to pick up", "On hold, without the music", "Out for a second opinion",
                  "Asked politely, now waiting"] {
            #expect(P.cloud.contains(w), "\(w)")
        }
        // Local words never claim a call out, and hosted words never claim the Mac.
        #expect(Set(P.waking + P.local + [P.localLast]).isDisjoint(with: Set(P.cloud + [P.cloudLast])))
        #expect(!P.cloud.contains { $0.localizedCaseInsensitiveContains("mac") })
    }

    @Test func everyPhraseKeepsTheHouseRules() {
        for w in P.all {
            #expect(w.count <= P.maxLength, "\(w) is \(w.count) characters")
            #expect(!w.contains("!"), "\(w)")
            #expect(!w.unicodeScalars.contains { $0.properties.isEmojiPresentation }, "\(w)")
            for banned in ["magic", " ai", "ai ", "robot"] { #expect(!w.lowercased().contains(banned), "\(w)") }
        }
    }

    @Test func nothingShowsBefore400msThenTheCadenceIsFixed() {
        #expect(P.step(at: .zero) == nil)
        #expect(P.step(at: .milliseconds(399)) == nil, "a fast answer never flashes a phrase")
        #expect(P.step(at: .milliseconds(400)) == 0)
        #expect(P.step(at: .milliseconds(4999)) == 0)
        #expect(P.step(at: .seconds(5)) == 1)
        #expect(P.step(at: .seconds(10)) == 1)
        #expect(P.step(at: .seconds(11)) == 2)
        #expect(P.step(at: .seconds(17)) == 3)
        #expect(P.step(at: .seconds(23)) == 4)
        #expect(P.step(at: .seconds(600)) == 4, "it settles")
    }

    @Test func theViewWakesOnlyWhenTheWordsChange() {
        #expect(P.wake(after: .zero) == .milliseconds(400))
        #expect(P.wake(after: .milliseconds(400)) == .seconds(5))
        #expect(P.wake(after: .seconds(5)) == .seconds(11))
        #expect(P.wake(after: .seconds(11)) == .seconds(17))
        #expect(P.wake(after: .seconds(17)) == .seconds(23))
        #expect(P.wake(after: .seconds(23)) == nil, "the last word stays: no more wakes")
        // Walking the schedule: exactly five wakes for a call however long it runs.
        var t = Duration.zero, wakes = 0
        while let next = P.wake(after: t) { t = next; wakes += 1 }
        #expect(wakes == 5 && t == .seconds(23))
    }

    @Test func reduceMotionKeepsTheFirstPhrase() {
        #expect(P.step(at: .milliseconds(300), reduceMotion: true) == nil)
        #expect(P.step(at: .seconds(30), reduceMotion: true) == 0)
        #expect(P.wake(after: .zero, reduceMotion: true) == .milliseconds(400))
        #expect(P.wake(after: .milliseconds(400), reduceMotion: true) == nil)
        let first = P.shown(at: .seconds(1), place: .cloud, seed: 3)
        #expect(P.shown(at: .seconds(40), place: .cloud, seed: 3, reduceMotion: true) == first)
    }

    @Test func localAndCloudDrawFromTheirOwnPoolsAndSettle() {
        for seed in 0..<12 {
            for step in 0..<P.rotations {
                #expect(P.cloud.contains(P.line(.cloud, seed: seed, step: step)))
                #expect(P.local.contains(P.line(.local(cold: false), seed: seed, step: step)))
            }
            // A cold built-in model wakes first, then thinks.
            #expect(P.waking.contains(P.line(.local(cold: true), seed: seed, step: 0)))
            #expect(P.waking.contains(P.line(.local(cold: true), seed: seed, step: 1)))
            #expect(P.local.contains(P.line(.local(cold: true), seed: seed, step: 2)))
            #expect(P.line(.cloud, seed: seed, step: 4) == "Still on the line")
            #expect(P.line(.local(cold: true), seed: seed, step: 9) == "Still at it. Local takes a while")
        }
    }

    @Test func theSameSeedGivesTheSameWordsAndTheNextCallStartsElsewhere() {
        #expect(P.line(.cloud, seed: 0, step: 0) == "Dialling in")
        #expect(P.line(.cloud, seed: 0, step: 1) == "Waiting for it to pick up")
        #expect(P.line(.local(cold: true), seed: 0, step: 0) == "Warming up on your Mac")
        #expect(P.line(.local(cold: true), seed: 0, step: 1) == "Putting the kettle on")
        #expect(P.line(.local(cold: false), seed: 0, step: 0) == "Your Mac is having a think")
        #expect(P.line(.cloud, seed: 7, step: 2) == P.line(.cloud, seed: 7, step: 2))
        let a = P.seed(dayOfYear: 343, call: 1), b = P.seed(dayOfYear: 343, call: 2)
        #expect(P.line(.cloud, seed: a, step: 0) != P.line(.cloud, seed: b, step: 0))
        #expect(P.Place.local(cold: false).isLocal && !P.Place.cloud.isLocal)
    }

    @Test func theHoverStatesThePlainFact() {
        #expect(P.detail(local: true, provider: "this Mac", model: "built-in") == "Running locally on your Mac")
        #expect(P.detail(local: false, provider: "OpenAI", model: "gpt-5-mini") == "Using OpenAI · gpt-5-mini")
        #expect(P.detail(local: false, provider: "Anthropic", model: "") == "Using Anthropic")
        #expect(P.defaultOn && P.defaultsKey == "counterphase.workingPhrases")
    }
}
