// Teaching Mail with Show and Hold back (4 December 2026): notes to yourself are never held back by default, the
// default chip and place per verb and sender, every sentence the bar says, the Show lane (never held, no over-lift),
// rows and why lines, and when a Reading list rule may move mail. Synthetic names and example.* addresses only.

import Foundation
import Testing
@testable import CounterphaseCore

private let me = "reader@home.example.net"
private let alias = "reader@work.example.com"

private func msg(_ id: Int64, from: String = me, to: String = me, cc: String = "", subject: String = "Remember the boiler",
                 inReplyTo: String = "", listId: String = "", unsub: Bool = false, auto: String = "", precedence: String = "",
                 roles: Set<String> = ["inbox"]) -> PipelineMessage {
    PipelineMessage(id: id, mid: "n\(id)@example.org", account: "acct", ts: 1_796_000_000 - Int(id) * 60, fromName: "Reader",
                    fromAddr: from, toAddrs: to, ccAddrs: cc, subject: subject, inReplyTo: inReplyTo, listUnsub: unsub ? 1 : 0,
                    listId: listId, precedence: precedence, autoSubmitted: auto, roles: roles)
}

@Suite struct NoteToSelfTests {
    let mine: Set<String> = [me, alias]

    @Test func aPlainNoteToYourselfIsANote() {
        #expect(Pipeline.isNoteToSelf(msg(1), me: mine))
        #expect(Pipeline.isNoteToSelf(msg(2, from: alias, to: me, cc: alias), me: mine), "between your own addresses")
        #expect(Pipeline.isNoteToSelf(msg(3, from: "Reader@Home.Example.NET"), me: mine), "addresses compare without case")
    }

    @Test func automatedListGroupAndReplyMailIsNot() {
        #expect(!Pipeline.isNoteToSelf(msg(1, auto: "auto-generated"), me: mine), "Auto-Submitted: a script's report")
        #expect(!Pipeline.isNoteToSelf(msg(2, listId: "<notes.example.org>"), me: mine), "a list")
        #expect(!Pipeline.isNoteToSelf(msg(3, unsub: true), me: mine), "List-Unsubscribe")
        #expect(!Pipeline.isNoteToSelf(msg(4, precedence: "bulk"), me: mine), "Precedence: bulk")
        #expect(!Pipeline.isNoteToSelf(msg(5, to: me + " ada@writer.example.org"), me: mine), "group mail")
        #expect(!Pipeline.isNoteToSelf(msg(6, cc: "jo.friend@example.com"), me: mine), "someone else in Cc")
        #expect(!Pipeline.isNoteToSelf(msg(7, inReplyTo: "x@example.org"), me: mine), "a reply")
        #expect(!Pipeline.isNoteToSelf(msg(8, subject: "Re: the boiler"), me: mine), "a reply by its subject")
        #expect(!Pipeline.isNoteToSelf(msg(9, to: ""), me: mine), "no recipients")
        #expect(!Pipeline.isNoteToSelf(msg(10, from: "ada@writer.example.org"), me: mine), "not from you")
        #expect(!Pipeline.isNoteToSelf(msg(11, from: alias), me: mine, agents: [alias]), "an address a personal agent writes from")
    }

    @Test func aSentOnlyCopyIsNeverInbound() {
        let run = Pipeline.run([msg(1, roles: ["sent"]), msg(2, roles: ["sent"]), msg(3)], now: 1_796_000_000, owner: [me])
        #expect(run.inbound.map(\.id) == [3], "Sent copies are not inbound mail")
        #expect(run.features[3]!.0.contains { $0.key == "note_self" })
    }

    @Test func revisionTwoKeepsNotesOutOfNotificationsAndWeighsYourAddressAtNothing() {
        let run = Pipeline.run([msg(1), msg(2, auto: "auto-generated")], now: 1_796_000_000, owner: [me])
        let (note, noteCtx) = run.features[1]!
        #expect(noteCtx.category == .other, "a note is not a notification")
        #expect(note.contains { $0.key == "note_self" } && !note.contains { $0.key == "from_self" })
        #expect(run.features[2]!.1.category == .notification, "a script's report from your address stays a notification")
        // The prototype's rules are unchanged (golden files).
        let old = Pipeline.run([msg(1)], now: 1_796_000_000, rules: .prototype, owner: [me])
        #expect(old.features[1]!.1.category == .notification && old.features[1]!.0.contains { $0.key == "from_self" })
    }

    @Test func theTableSendsANoteToWorthReadingAndTheReportToHeldBack() {
        let t = LaneExamples.Table()
        let items = t.box.items(rules: .lanes)
        let note = items[t.note]!
        #expect(note.lane == .worthReading && note.why == "A note to yourself" && note.confidence == .high)
        #expect(note.noteToSelf && note.category == .other)
        #expect(items[t.script]!.lane == .held && items[t.script]!.category == .notification && !items[t.script]!.noteToSelf)
    }

    @Test func fromYouCoversEveryOneOfYourAddresses() {
        let a = KnownMail(id: 1, itemKey: "n1", sender: me, senderName: "Reader", noteToSelfFlag: true)
        let b = KnownMail(id: 2, itemKey: "n2", sender: alias, senderName: "Reader", noteToSelfFlag: true)
        let sa = RuleSubject.mail(a), sb = RuleSubject.mail(b)
        let chip = try! #require(sa.sourceChip)
        #expect(chip.key == RuleSubject.selfKey && MailTeach.chip(chip) == "From you" && MailTeach.chipHelp(chip) == "Every note you send yourself")
        let rule = KnowledgeRecord.taught(.taught(.more, destination: .mail, targets: [chip], now: 1, place: .worthReading), now: 1)
        #expect(RuleResolver.winner(sb, rules: [rule], now: 2) != nil, "a rule on From you matches a second address")
        #expect(MailTeach.sentence(.show, [chip], place: .worthReading) == "Notes to yourself will show in Worth reading.")
        #expect(MailTeach.sentence(.holdBack, [chip]) == "Notes to yourself will be held back.")
    }
}

extension KnownMail {
    init(id: Int64, itemKey: String, sender: String, senderName: String, noteToSelfFlag: Bool) {
        self.init(id: id, itemKey: itemKey, sender: sender, senderName: senderName)
        noteToSelf = noteToSelfFlag
    }
}

// MARK: - Show and Hold back

private func person() -> RuleSubject {
    RuleSubject.mail(KnownMail(id: 1, itemKey: "p1", sender: "ada@reyes.example.org", senderName: "Ada Reyes", subject: "Lunch?"))
}

private func list() -> RuleSubject {
    RuleSubject.mail(KnownMail(id: 2, itemKey: "l2", sender: "issue@fieldnotes.example.org", senderName: "Field Notes",
                               listId: "fieldnotes.example.org", bulk: true, category: .newsletter, subject: "Issue 12"),
                     sourceName: "Field Notes")
}

private func automated() -> RuleSubject {
    RuleSubject.mail(KnownMail(id: 3, itemKey: "a3", sender: "noreply@parcel.example.com", senderName: "Parcel Service",
                               category: .notification, subject: "Your parcel is on its way"))
}

private func note() -> RuleSubject {
    RuleSubject.mail(KnownMail(id: 4, itemKey: "n4", sender: me, senderName: "Reader", noteToSelfFlag: true))
}

@Suite struct MailTeachTests {
    @Test func defaultChipPerVerbAndSender() {
        let p = person(), l = list(), a = automated(), n = note()
        #expect(MailTeach.defaultTargets(.show, p).map(\.kind) == [.sender], "Show on anyone: the sender")
        #expect(MailTeach.defaultTargets(.show, l).map(\.kind) == [.source], "Show on a list: the list")
        #expect(MailTeach.defaultTargets(.show, n).first?.key == RuleSubject.selfKey, "Show on a note: From you")
        #expect(MailTeach.defaultTargets(.holdBack, p).map(\.kind) == [.item], "Hold back on a person: just this one")
        #expect(MailTeach.defaultTargets(.holdBack, l).map(\.kind) == [.source], "Hold back on a list: the list")
        #expect(MailTeach.defaultTargets(.holdBack, a).map(\.kind) == [.sender], "Hold back on automated mail: the sender")
        #expect(MailTeach.defaultTargets(.holdBack, n).map(\.kind) == [.item], "Hold back on a note: just this one")
    }

    @Test func defaultPlace() {
        #expect(MailTeach.defaultPlace(person()) == .mattersNow)
        #expect(MailTeach.defaultPlace(list()) == .worthReading)
        #expect(MailTeach.defaultPlace(automated()) == .worthReading)
        #expect(MailTeach.defaultPlace(note()) == .worthReading)
    }

    @Test func chipsReadAsAnswers() {
        let l = list(), a = automated(), p = person()
        #expect(l.chips.map(MailTeach.chip) == ["Just this one", "From Field Notes", "All newsletters"])
        #expect(a.chips.map(MailTeach.chip) == ["Just this one", "From Parcel Service", "All notifications"])
        #expect(p.chips.map(MailTeach.chip) == ["Just this one", "From Ada Reyes"])
        #expect(MailTeach.chipHelp(a.chips[2]) == "Every mail Counterphase sorts as a notification")
        #expect(MailTeach.chipHelp(l.chips[1]) == "Every issue of this list")
        #expect(MailTeach.chipHelp(RuleTarget(.author, key: "rowan vale", label: "Rowan Vale")) == "Anything they wrote, from any sender")
    }

    @Test func everySentence() {
        let item = person().item!, sender = person().sourceChip!, source = list().sourceChip!, kind = automated().chips[2]
        let pSender = automated().sourceChip!
        // Show, in each place.
        #expect(MailTeach.sentence(.show, [item], place: .worthReading) == "This mail now shows in Worth reading.")
        #expect(MailTeach.sentence(.show, [item], place: .mattersNow) == "This mail now shows in Matters now.")
        #expect(MailTeach.sentence(.show, [sender], place: .worthReading) == "Mail from Ada Reyes will show in Worth reading.")
        #expect(MailTeach.sentence(.show, [sender], place: .mattersNow) == "Mail from Ada Reyes will show in Matters now.")
        #expect(MailTeach.sentence(.show, [source], place: .worthReading) == "Field Notes will show in Worth reading.")
        #expect(MailTeach.sentence(.show, [kind], place: .worthReading) == "All notifications will show in Worth reading.")
        // The Reading list.
        #expect(MailTeach.sentence(.show, [source], place: .readingList) == "Field Notes will go to your Reading list, summarised.")
        #expect(MailTeach.sentence(.show, [item], place: .readingList) == "This mail goes to your Reading list, summarised.")
        #expect(MailTeach.sentence(.show, [kind], place: .readingList) == "All notifications will go to your Reading list, summarised.")
        // Hold back.
        #expect(MailTeach.sentence(.holdBack, [item]) == "This mail is held back.")
        #expect(MailTeach.sentence(.holdBack, [sender]) == "Mail from Ada Reyes will be held back.")
        #expect(MailTeach.sentence(.holdBack, [source]) == "Field Notes will be held back.")
        #expect(MailTeach.sentence(.holdBack, [kind]) == "All notifications will be held back.")
        #expect(MailTeach.askKind(kind) == "Hold back all notifications?")
        // Two chips.
        #expect(MailTeach.sentence(.holdBack, [kind, pSender]) == "Notifications from Parcel Service will be held back.")
        // A condition.
        #expect(MailTeach.sentence(.show, [source], place: .worthReading, condition: .mentions(list: "My project"), fallback: .held)
                == "Field Notes will show in Worth reading only when it mentions ‘My project’. Otherwise it is held back.")
        // No Mail sentence says Never, More of or hidden.
        for verb in MailVerb.allCases {
            for place in MailPlace.allCases {
                for ts in [[item], [sender], [source], [kind], [kind, pSender]] {
                    let s = MailTeach.sentence(verb, ts, place: place)
                    #expect(!s.contains("Never") && !s.contains("More of") && !s.contains("hidden"), "\(s)")
                }
            }
        }
    }

    @Test func showNeverHoldsBackAndNeverOverLifts() {
        let s = list()
        let source = s.sourceChip!
        let show = KnowledgeRecord.taught(.taught(.more, destination: .mail, targets: [source], now: 1, place: .worthReading), now: 1)
        let w = RuleResolver.winner(s, rules: [show], now: 2)!
        #expect(RuleResolver.lane(w, from: .held, bulk: true) == .worthReading)
        #expect(RuleResolver.lane(w, from: .worthReading, bulk: true) == .worthReading)
        #expect(RuleResolver.lane(w, from: .needsYou, bulk: true) == .needsYou, "mail placed higher stays there")
        #expect(!RuleResolver.decidesOutright(w), "the classifier still runs, so higher mail can stay higher")
        let top = KnowledgeRecord.taught(.taught(.more, destination: .mail, targets: [source], now: 1, place: .mattersNow), now: 1)
        #expect(RuleResolver.lane(RuleResolver.winner(s, rules: [top], now: 2)!, from: .worthReading, bulk: true) == .needsYou)
        // A More rule made before keeps moving mail one lane up.
        let old = KnowledgeRecord.taught(.taught(.more, destination: .mail, targets: [person().sourceChip!], now: 1), now: 1)
        let ow = RuleResolver.winner(person(), rules: [old], now: 2)!
        #expect(RuleResolver.lane(ow, from: .worthReading, bulk: false) == .needsYou)
        // Hold back is always held.
        let hold = KnowledgeRecord.taught(.taught(.never, destination: .mail, targets: [source], now: 1), now: 1)
        #expect(RuleResolver.lane(RuleResolver.winner(s, rules: [hold], now: 2)!, from: .needsYou, bulk: true) == .held)
        #expect(hold.rule?.place == nil, "Hold back has no place")
    }

    @Test func rowsWhyLinesAndNotices() {
        let source = list().sourceChip!, sender = person().sourceChip!, kind = automated().chips[2]
        let show = KnowledgeRecord.taught(.taught(.more, destination: .mail, targets: [sender], now: 1, place: .worthReading), now: 1)
        let reading = KnowledgeRecord.taught(.taught(.more, destination: .mail, targets: [source], now: 1, place: .readingList), now: 1)
        let hold = KnowledgeRecord.taught(.taught(.never, destination: .mail, targets: [kind], now: 1), now: 1)
        #expect(RuleCopy.row(show) == "Show · From Ada Reyes · in Worth reading")
        #expect(RuleCopy.row(reading) == "Reading list · From Field Notes")
        #expect(RuleCopy.row(hold) == "Hold back · All notifications")
        #expect(RuleCopy.why(show) == "You said: show mail from Ada Reyes")
        #expect(RuleCopy.why(hold) == "You said: hold back notifications")
        #expect(RuleCopy.why(reading) == "You said: send Field Notes to your Reading list")
        #expect(show.says == "Mail from Ada Reyes will show in Worth reading.")
        #expect(RuleCopy.receipt(.never, [kind], in: .mail) == "All notifications will be held back.")
        // Old rules keep their meaning and read without Never or More.
        let oldLess = KnowledgeRecord.taught(.taught(.less, destination: .mail, targets: [sender], now: 1), now: 1)
        #expect(RuleCopy.row(oldLess) == "Lower mail from Ada Reyes by one place")
        #expect(RuleCopy.line(oldLess) == "Mail from Ada Reyes will show one place lower.")
        #expect(RuleCopy.why(oldLess) == "You said: lower mail from Ada Reyes by one place")
        let oldMore = KnowledgeRecord.taught(.taught(.more, destination: .mail, targets: [sender], now: 1), now: 1)
        #expect(RuleCopy.row(oldMore) == "Show · From Ada Reyes")
        for r in [show, reading, hold, oldLess, oldMore] {
            for s in [RuleCopy.row(r), RuleCopy.why(r), RuleCopy.line(r), RuleCopy.short(r)] {
                #expect(!s.contains("Never") && !s.contains("More of") && !s.contains("hidden"), "\(s)")
            }
        }
        // Feeds keep their words.
        let feed = KnowledgeRecord.taught(.taught(.less, destination: .feeds, targets: [RuleTarget(.source, key: "feed:1", label: "Field Notes")],
                                                  now: 1), now: 1)
        #expect(RuleCopy.row(feed) == "Less · Feed · Field Notes")
    }

    @Test func whatYouveTaughtRowsAndTheEffectFilter() {
        let source = list().sourceChip!, sender = person().sourceChip!, kind = automated().chips[2]
        let showList = KnowledgeRecord.taught(.taught(.more, destination: .mail, targets: [source], now: 1, place: .worthReading), now: 1)
        let reading = KnowledgeRecord.taught(.taught(.more, destination: .mail, targets: [source], now: 1, place: .readingList), now: 1)
        let hold = KnowledgeRecord.taught(.taught(.never, destination: .mail, targets: [kind], now: 1), now: 1)
        let oldLess = KnowledgeRecord.taught(.taught(.less, destination: .mail, targets: [sender], now: 1), now: 1)
        let oldLessKind = KnowledgeRecord.taught(.taught(.less, destination: .mail, targets: [kind], now: 1), now: 1)
        let feedMore = KnowledgeRecord.taught(.taught(.more, destination: .feeds, targets: [RuleTarget(.source, key: "feed:1", label: "Field Notes")],
                                                      now: 1), now: 1)
        #expect(RuleCopy.row(showList) == "Show · From Field Notes · in Worth reading")
        #expect(RuleCopy.row(hold) == "Hold back · All notifications")
        #expect(RuleCopy.row(reading) == "Reading list · From Field Notes")
        #expect(RuleCopy.row(oldLess) == "Lower mail from Ada Reyes by one place", "an old Less keeps its meaning and says it")
        #expect(RuleCopy.row(oldLessKind) == "Lower all notifications by one place")
        #expect(MailTeach.symbol(showList) == "eye" && MailTeach.symbol(hold) == "eye.slash")
        #expect(MailTeach.symbol(reading) == "bookmark" && MailTeach.symbol(oldLess) == "arrow.down")
        // The filter speaks Mail's words for Mail and ranking words elsewhere.
        #expect(TaughtEffect.options(for: .mail).map(\.title) == ["Show", "Hold back", "Reading list"])
        #expect(TaughtEffect.options(for: .feeds).map(\.title) == ["More", "Less", "Never"])
        #expect(TaughtEffect.options(for: nil).count == 6)
        let all = [showList, reading, hold, oldLess, feedMore]
        #expect(all.filter(TaughtEffect.show.matches) == [showList], "Show leaves the Reading list rule to its own word")
        #expect(all.filter(TaughtEffect.readingList.matches) == [reading])
        #expect(all.filter(TaughtEffect.holdBack.matches) == [hold])
        #expect(all.filter(TaughtEffect.more.matches) == [feedMore], "More is for Feeds, the Brief and Agents")
        #expect(all.filter(TaughtEffect.less.matches).isEmpty && all.filter(TaughtEffect.never.matches).isEmpty)
    }

    @Test func aReadingListRuleNeverTakesAPersonsMailByDefault() {
        let p = person(), l = list(), kind = RuleTarget(.area, key: "other", label: "Other")
        let onList = KnowledgeRecord.taught(.taught(.more, destination: .mail, targets: [l.sourceChip!], now: 1, place: .readingList), now: 1)
        #expect(MailTeach.readingListTakes(onList, l))
        let broad = KnowledgeRecord.taught(.taught(.more, destination: .mail, targets: [kind], now: 1, place: .readingList), now: 1)
        #expect(!MailTeach.readingListTakes(broad, p), "a broad rule passes a person's mail by")
        let named = KnowledgeRecord.taught(.taught(.more, destination: .mail, targets: [p.sourceChip!], now: 1, place: .readingList), now: 1)
        #expect(MailTeach.readingListTakes(named, p), "unless the rule names that person")
        let shown = KnowledgeRecord.taught(.taught(.more, destination: .mail, targets: [l.sourceChip!], now: 1, place: .worthReading), now: 1)
        #expect(!MailTeach.readingListTakes(shown, l), "only Reading list rules move mail")
    }
}
