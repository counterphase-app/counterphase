// Drag-and-drop sorting between sections across Mail, Feeds, the Brief and Agenda/Calendar:
// moving an item updates its section and teaching rule at once; Undo restores both; invalid and time-only drop targets
// are rejected; hovering drop targets during a drag does not rebuild the list.
// Synthetic fixtures only, with no real personal data.

import Testing
import SwiftUI
import AppKit
import Foundation
@testable import CounterphaseUI
@testable import CounterphaseCore
import CounterphaseStore

private let baseNow = Date(timeIntervalSince1970: 1_800_000_000)
private let baseStamp = Timestamp(baseNow.timeIntervalSince1970)

private func syntheticMail(_ id: Int64, from: String, addr: String, subject: String,
                           lane: Lane, tier: Tier? = nil, category: MailCategory = .other,
                           bulk: Bool = false, unread: Bool = true, inbox: Bool = true,
                           later: Timestamp? = nil, why: String = "", minutesAgo: Int = 30) -> MailItem {
    let resolvedTier = tier ?? (lane == .needsYou ? .new : .held)
    return MailItem(id: id, mid: "syn-\(id)@example.org", account: "acct", from: from, addr: addr,
                    subject: subject, ts: baseStamp - minutesAgo * 60, unread: unread, inbox: inbox,
                    category: category, kind: bulk ? .content : .people, matters: lane == .needsYou,
                    why: why, later: later, tier: resolvedTier, lane: lane, bulk: bulk)
}

private func syntheticFeed(_ id: Int64, feedID: Int64, source: String, creator: String,
                           title: String, topic: String = "", hoursAgo: Double = 3,
                           seen: Bool = false, overBudget: Bool = false, commercial: Bool = false,
                           relevance: Int? = nil) -> SocialItem {
    var item = SocialItem(id: id, feedID: feedID, creator: creator, title: title,
                          link: URL(string: "https://feed.example.org/\(id)"),
                          published: baseNow.addingTimeInterval(-hoursAgo * 3600),
                          text: "Synthetic body \(id).", kind: .blog, seen: seen, gist: "",
                          commercial: commercial)
    item.overBudget = overBudget
    item.sourceTitle = source
    item.relevanceTopic = topic
    item.relevance = relevance
    return item
}

@MainActor
private func makeCenter() throws -> FeedbackCenter {
    let store = try CounterphaseStore.inMemory()
    let center = FeedbackCenter(store: KnowledgeStore(store.db))
    center.now = { baseNow }
    center.barSeconds = 600
    return center
}

@MainActor
private func makeMailModel(_ items: [MailItem], center: FeedbackCenter) -> MailViewModel {
    let clock = MailClock(now: baseNow)
    let m = MailViewModel(items: items, actions: PreviewMailActions(), clock: clock)
    m.wallClock = { baseNow }
    m.taught = center
    center.onUndoBatches = { [weak m] batches in m?.clearDragSortOverlay(for: batches) }
    return m
}

@MainActor @Suite(.serialized) struct DragSortTests {
    // MARK: - Payload encoding

    @Test func dragPayloadRoundTripsAndRejectsUnrelatedPayloads() {
        #expect(DragSortPayload.decode(DragSortPayload.mail([42]).encoded) == .mail([42]))
        #expect(DragSortPayload.decode(DragSortPayload.mail([10, 20, 30]).encoded) == .mail([10, 20, 30]))
        #expect(DragSortPayload.decode(DragSortPayload.feed([1, 2]).encoded) == .feed([1, 2]))
        #expect(DragSortPayload.decode(DragSortPayload.briefMail(7).encoded) == .briefMail(7))
        #expect(DragSortPayload.decode("sidebar:mail") == nil)
        #expect(DragSortPayload.decode("mail-sort:") == nil)
        #expect(DragSortPayload.decode("mail-sort:abc") == nil)
        #expect(DragSortPayload.decode("feed-sort:1,bad") == nil)
    }

    // MARK: - Mail drag-and-drop & teaching

    @Test func mailHeldBackToWorthReadingAndBackAgainUpdatesSectionAndRule() throws {
        let center = try makeCenter()
        let newsletter = syntheticMail(1, from: "Field Notes", addr: "issue@fieldnotes.example.org",
                                       subject: "Issue 42", lane: .held, category: .newsletter, bulk: true)
        let futureIssue = syntheticMail(2, from: "Field Notes", addr: "issue@fieldnotes.example.org",
                                        subject: "Issue 43", lane: .held, category: .newsletter, bulk: true, minutesAgo: 10)
        let model = makeMailModel([newsletter], center: center)
        #expect(model.items[0].lane == .held)
        #expect(!model.rows.contains { $0.id == "h:reading" })

        // 1. Drag from Held back → Worth reading.
        #expect(model.moveMail(newsletter, to: .reading))
        #expect(model.items[0].lane == .worthReading)
        #expect(model.items[0].isWorthReading)
        #expect(model.rows.contains { $0.id == "h:reading" }, "Worth reading section appears at once")
        #expect(model.bulkNotice?.canUndo == true)
        #expect(model.bulkNotice?.text.contains("Worth reading") == true)
        #expect(center.rules.count == 1)
        let showRule = try #require(center.rules.first)
        #expect(showRule.destination == .mail && showRule.effect == .more && showRule.rule?.place == .worthReading)

        // Future issue from the same newsletter sorts into Worth reading under the saved rule.
        let futureWinner = try #require(RuleResolver.winner(futureIssue.ruleSubject(), rules: center.rules, now: baseStamp))
        #expect(RuleResolver.lane(futureWinner, from: .held, bulk: true) == .worthReading)

        // 2. Drag back from Worth reading → Held back.
        #expect(model.moveMail(model.items[0], to: .held))
        #expect(model.items[0].lane == .held)
        #expect(!model.items[0].isWorthReading)
        #expect(!model.rows.contains { $0.id == "h:reading" })
        #expect(center.rules.count == 1, "replaces prior Show rule on same target")
        let holdRule = try #require(center.rules.first)
        #expect(holdRule.effect == .never)
        let holdWinner = try #require(RuleResolver.winner(futureIssue.ruleSubject(), rules: center.rules, now: baseStamp))
        #expect(RuleResolver.lane(holdWinner, from: .worthReading, bulk: true) == .held)
    }

    @Test func mailMattersNowToWorthReadingUsesExactRuleAndUndoRestoresBoth() throws {
        let center = try makeCenter()
        let item = syntheticMail(10, from: "Ada Reyes", addr: "ada@reyes.example.org",
                                 subject: "Quarterly notes", lane: .needsYou, tier: .new)
        let model = makeMailModel([item], center: center)
        model.open(item)      // Even an open (frozen-tier) mail must move when explicitly dragged.

        #expect(model.moveMail(item, to: .reading))
        #expect(model.items[0].lane == .worthReading)
        #expect(model.items[0].isWorthReading)
        #expect(model.rows.contains { $0.id == "h:reading" })

        let rule = try #require(center.rules.first)
        #expect(rule.effect == .more && rule.rule?.place == .worthReading && rule.isExact)
        let winner = try #require(RuleResolver.winner(item.ruleSubject(), rules: center.rules, now: baseStamp))
        #expect(RuleResolver.lane(winner, from: .needsYou, bulk: false) == .worthReading,
                "explicit move down from Matters now lowers future mail to Worth reading")

        // Undo via ⌘Z restores both the section and the rule.
        model.undoFeedback()
        #expect(model.items[0].lane == .needsYou)
        #expect(model.items[0].tier == .new)
        #expect(!model.rows.contains { $0.id == "h:reading" })
        #expect(center.rules.isEmpty)
    }

    @Test func mailDirectFeedbackCenterUndoAlsoRestoresSection() throws {
        let center = try makeCenter()
        let newsletter = syntheticMail(11, from: "Harbour Dispatch", addr: "news@harbour.example.org",
                                       subject: "Morning edition", lane: .held, category: .newsletter, bulk: true)
        let model = makeMailModel([newsletter], center: center)
        #expect(model.moveMail(newsletter, to: .new))
        #expect(model.items[0].lane == .needsYou && model.items[0].tier == .new)
        #expect(center.rules.count == 1 && center.rules[0].rule?.place == .mattersNow)

        // Undoing directly on FeedbackCenter clears both the rule and the optimistic overlay.
        center.undo()
        #expect(center.rules.isEmpty)
        #expect(model.items[0].lane == .held)
    }

    @Test func mailHoldBackOnPersonDefaultsToJustThisOneLikeExistingTeach() throws {
        let center = try makeCenter()
        let personMail = syntheticMail(12, from: "Rowan Vale", addr: "rowan@vale.example.org",
                                       subject: "Dinner Friday?", lane: .needsYou, tier: .new)
        let model = makeMailModel([personMail], center: center)

        #expect(model.moveMail(personMail, to: .held))
        #expect(model.items[0].lane == .held)
        let rule = try #require(center.rules.first)
        #expect(rule.effect == .never && rule.targets.map(\.kind) == [.item],
                "holding back a person's mail defaults to just this mail, matching MailTeach.defaultTargets")
        #expect(model.bulkNotice?.text == "This mail is held back.")
    }

    @Test func mailMultiSelectDragMovesAllAndUndoRestoresAll() throws {
        let center = try makeCenter()
        let a = syntheticMail(21, from: "News One", addr: "one@news.example.org", subject: "Edition A",
                              lane: .held, category: .newsletter, bulk: true)
        let b = syntheticMail(22, from: "News Two", addr: "two@news.example.org", subject: "Edition B",
                              lane: .held, category: .newsletter, bulk: true)
        let model = makeMailModel([a, b], center: center)

        #expect(model.moveMail(ids: [21, 22], to: .reading))
        #expect(model.items.allSatisfy { $0.lane == .worthReading })
        #expect(center.rules.count == 2)
        #expect(model.bulkNotice?.text == "Moved 2 mails to Worth reading.")

        model.undoBulk()
        #expect(model.items.allSatisfy { $0.lane == .held })
        #expect(center.rules.isEmpty)
    }

    @Test func mailRejectsInvalidAndTimeBasedDropTargets() throws {
        let center = try makeCenter()
        let held = syntheticMail(30, from: "Updates", addr: "u@updates.example.org", subject: "Weekly",
                                 lane: .held, category: .newsletter, bulk: true)
        let snoozed = syntheticMail(31, from: "Ada", addr: "ada@example.org", subject: "Later",
                                    lane: .held, later: baseStamp + 3600)
        let junk = syntheticMail(32, from: "Spam", addr: "s@spam.example.org", subject: "Offer",
                                 lane: .held, why: "In Junk")
        let model = makeMailModel([held, snoozed, junk], center: center)

        // Time/seen-based `.recent` ("Still relevant") is never a drop target.
        #expect(!MailDragSort.isDropTarget(.recent))
        #expect(!model.moveMail(held, to: .recent))
        // Dropping onto same lane is rejected.
        #expect(!model.moveMail(held, to: .held))
        // Snoozed and Junk mail cannot be dragged/moved.
        #expect(!model.moveMail(snoozed, to: .reading))
        #expect(!model.moveMail(junk, to: .reading))
        #expect(center.rules.isEmpty)

        // Time-based / non-sortable Mail rows expose no drop target section.
        let recentHead = MailRow(id: "h:recent", kind: .head(.recent, empty: nil))
        let earlierGroup = MailRow(id: "g:earlier", kind: .group(MailGroup(cat: "earlier", label: "Earlier", items: [held],
                                                                           peek: "", showsCount: true, hue: .grey, open: false)))
        let olderGroup = MailRow(id: "g:older", kind: .group(MailGroup(cat: "older", label: "Older than a week", items: [held],
                                                                       peek: "", showsCount: true, hue: .grey, open: false)))
        let laterGroup = MailRow(id: "g:later", kind: .group(MailGroup(cat: "later", label: "Later", items: [snoozed],
                                                                       peek: "", showsCount: true, hue: .violet, open: false)))
        let todoGroup = MailRow(id: "g:todo", kind: .group(MailGroup(cat: "todo", label: "Still to do", items: [held],
                                                                     peek: "", showsCount: true, hue: .amber, open: false)))
        #expect(MailDragSort.dropSection(for: recentHead) == nil)
        #expect(MailDragSort.dropSection(for: earlierGroup) == nil)
        #expect(MailDragSort.dropSection(for: olderGroup) == nil)
        #expect(MailDragSort.dropSection(for: laterGroup) == nil)
        #expect(MailDragSort.dropSection(for: todoGroup) == nil)
    }

    @Test func mailDropFromWorthReadingOntoGroupedHeldBackHeaderGroupHeaderAndRow() throws {
        defer { DragSortCoordinator.shared.end() }
        let center = try makeCenter()
        let worthReading = syntheticMail(100, from: "Field Dispatch", addr: "digest@field.example.org",
                                         subject: "Weekend issue", lane: .worthReading, tier: .held,
                                         category: .newsletter, bulk: true, minutesAgo: 15)
        let receiptA = syntheticMail(101, from: "Corner Bookshop", addr: "orders@bookshop.example.org",
                                     subject: "Receipt #101", lane: .held, tier: .held,
                                     category: .receipt, bulk: true, minutesAgo: 25)
        let receiptB = syntheticMail(102, from: "Stationery Co", addr: "billing@stationery.example.org",
                                     subject: "Receipt #102", lane: .held, tier: .held,
                                     category: .receipt, bulk: true, minutesAgo: 35)
        let model = makeMailModel([worthReading, receiptA, receiptB], center: center)
        model.toggleGroup("receipt")      // Expand "Receipts · 2" so both the group header and rows under it are visible.

        let heldHeader = try #require(model.rows.first { $0.id == "h:rest" })
        let receiptsHeader = try #require(model.rows.first { $0.id == "g:receipt" })
        let receiptRowA = try #require(model.rows.first { $0.id == "i:receipt:101" })
        let receiptRowB = try #require(model.rows.first { $0.id == "i:receipt:102" })

        #expect(receiptsHeader.group?.items.count == 2)
        #expect(MailDragSort.dropSection(for: heldHeader) == .held)
        #expect(MailDragSort.dropSection(for: receiptsHeader) == .held)
        #expect(MailDragSort.dropSection(for: receiptRowA) == .held)
        #expect(MailDragSort.dropSection(for: receiptRowB) == .held)

        // Dropping the Worth reading mail onto (1) Held back section header, (2) "Receipts · 2" group header,
        // and (3) a row inside Receipts must highlight, accept and land the drop every time.
        for targetRow in [heldHeader, receiptsHeader, receiptRowA] {
            let section = try #require(MailDragSort.dropSection(for: targetRow))
            let encoded = DragSortCoordinator.startDrag(.mail([worthReading.id]))
            #expect(encoded == "mail-sort:100")
            #expect(DragSortCoordinator.shared.current == .mail([worthReading.id]))

            let logic = MailSectionDropLogic(section: section, model: model)
            #expect(logic.validate(hasPlainText: true), "row \(targetRow.id) must validate Worth reading drag")
            #expect(logic.handleEntered(), "row \(targetRow.id) must highlight on drag enter")
            let updated = logic.handleUpdated()
            #expect(updated.targeted && updated.operation == .move, "row \(targetRow.id) must propose .move")

            #expect(logic.performActiveDrop(), "drop onto \(targetRow.id) must land")
            #expect(DragSortCoordinator.shared.current == nil)
            #expect(model.items.first { $0.id == 100 }?.lane == .held)
            #expect(!model.rows.contains { $0.id == "h:reading" })
            #expect(center.rules.count == 1 && center.rules[0].effect == .never)

            // Restore for the next target check.
            model.undoBulk()
            #expect(model.items.first { $0.id == 100 }?.lane == .worthReading)
            #expect(center.rules.isEmpty)
        }
    }

    @Test func mailGroupedHeldBackRowContainingWorthReadingOverflowStillTargetsHeldBack() throws {
        defer { DragSortCoordinator.shared.end() }
        let center = try makeCenter()
        // Same sender: the newer issue sits in Worth reading; the second overflows Worth reading's 1-per-sender budget
        // and renders inside Held back's Newsletters group, while keeping lane == .worthReading.
        let shown = syntheticMail(110, from: "Weekly Craft", addr: "ed@craft.example.org",
                                  subject: "Issue 10", lane: .worthReading, tier: .held,
                                  category: .newsletter, bulk: true, minutesAgo: 10)
        let overflow = syntheticMail(111, from: "Weekly Craft", addr: "ed@craft.example.org",
                                     subject: "Issue 9", lane: .worthReading, tier: .held,
                                     category: .newsletter, bulk: true, minutesAgo: 40)
        // Replied Worth reading mail also renders under Held back while keeping lane == .worthReading.
        var repliedWR = syntheticMail(112, from: "Receipt Bot", addr: "r@receipts.example.org",
                                      subject: "Order #44", lane: .worthReading, tier: .held,
                                      category: .receipt, bulk: true, minutesAgo: 50)
        repliedWR.replied = true
        let model = makeMailModel([shown, overflow, repliedWR], center: center)
        model.toggleGroup("newsletter")
        model.toggleGroup("receipt")

        let overflowRow = try #require(model.rows.first { $0.id == "i:newsletter:111" })
        let repliedRow = try #require(model.rows.first { $0.id == "i:receipt:112" })
        #expect(MailDragSort.dropSection(for: overflowRow) == .held)
        #expect(MailDragSort.dropSection(for: repliedRow) == .held)

        // Also check the fallback path when a MailRow is built without `section` populated.
        let manualOverflow = MailRow(id: "i:newsletter:111", kind: .compact(overflow, why: false, solo: false, attachment: .last))
        let manualReplied = MailRow(id: "i:receipt:112", kind: .compact(repliedWR, why: false, solo: false, attachment: .last))
        #expect(MailDragSort.dropSection(for: manualOverflow) == .held)
        #expect(MailDragSort.dropSection(for: manualReplied) == .held)

        // Dragging the shown Worth reading mail onto the overflow row inside Held back lands in Held back.
        _ = DragSortCoordinator.startDrag(.mail([shown.id]))
        let logic = MailSectionDropLogic(section: try #require(MailDragSort.dropSection(for: overflowRow)), model: model)
        #expect(logic.handleUpdated() == (true, .move))
        #expect(logic.performActiveDrop())
        #expect(model.items.first { $0.id == 110 }?.lane == .held)
    }

    @Test func mailAllSortableSectionsAcceptDropsAcrossHeadersGroupsAndRows() throws {
        defer { DragSortCoordinator.shared.end() }
        let center = try makeCenter()
        // 4 distinct Matters now items → 3 cards + "1 more new" group; plus an earlier-tier thread reply under card 1.
        let n1 = syntheticMail(201, from: "Ada", addr: "ada@example.org", subject: "Launch plan", lane: .needsYou, tier: .new, minutesAgo: 5)
        let n1Old = syntheticMail(202, from: "Ada", addr: "ada@example.org", subject: "Launch plan", lane: .needsYou, tier: .recent, minutesAgo: 600)
        let n2 = syntheticMail(203, from: "Ben", addr: "ben@example.org", subject: "Design check", lane: .needsYou, tier: .new, minutesAgo: 10)
        let n3 = syntheticMail(204, from: "Cam", addr: "cam@example.org", subject: "Budget", lane: .needsYou, tier: .new, minutesAgo: 15)
        let n4 = syntheticMail(205, from: "Dan", addr: "dan@example.org", subject: "Schedule", lane: .needsYou, tier: .new, minutesAgo: 20)
        let n4Old = syntheticMail(206, from: "Dan", addr: "dan@example.org", subject: "Schedule", lane: .needsYou, tier: .recent, minutesAgo: 700)
        let wr = syntheticMail(207, from: "Field Notes", addr: "fn@example.org", subject: "Digest", lane: .worthReading, tier: .held, category: .newsletter, bulk: true, minutesAgo: 25)
        let held = syntheticMail(208, from: "Shop", addr: "shop@example.org", subject: "Parcel", lane: .held, tier: .held, category: .delivery, bulk: true, minutesAgo: 30)
        let older = syntheticMail(209, from: "Old News", addr: "old@example.org", subject: "Archive", lane: .held, tier: .heldOld, category: .newsletter, bulk: true, minutesAgo: 15_000)

        let expanded: Set<String> = [MailFeed.threadKey(201), "newmore", "delivery", "older"]
        let rows = MailFeed.build(items: [n1, n1Old, n2, n3, n4, n4Old, wr, held, older], expanded: expanded,
                                  conversations: [201: "c1", 202: "c1", 205: "c4", 206: "c4"])

        // Matters now: header, cards, expanded thread child (even with .recent tier), newmore group header & rows.
        #expect(MailDragSort.dropSection(for: try #require(rows.first { $0.id == "h:new" })) == .new)
        #expect(MailDragSort.dropSection(for: try #require(rows.first { $0.id == "i:201" })) == .new)
        #expect(MailDragSort.dropSection(for: try #require(rows.first { $0.id == "i:x201:202" })) == .new)
        #expect(MailDragSort.dropSection(for: try #require(rows.first { $0.id == "g:newmore" })) == .new)
        #expect(MailDragSort.dropSection(for: try #require(rows.first { $0.id == "i:newmore:205" })) == .new)
        #expect(MailDragSort.dropSection(for: try #require(rows.first { $0.id == "i:newmore:206" })) == .new)

        // Worth reading: header & row.
        #expect(MailDragSort.dropSection(for: try #require(rows.first { $0.id == "h:reading" })) == .reading)
        #expect(MailDragSort.dropSection(for: try #require(rows.first { $0.id == "i:207" })) == .reading)

        // Held back: header, group header & row; time-aged Older than a week stays nil.
        #expect(MailDragSort.dropSection(for: try #require(rows.first { $0.id == "h:rest" })) == .held)
        #expect(MailDragSort.dropSection(for: try #require(rows.first { $0.id == "g:delivery" })) == .held)
        #expect(MailDragSort.dropSection(for: try #require(rows.first { $0.id == "i:delivery:208" })) == .held)
        #expect(MailDragSort.dropSection(for: try #require(rows.first { $0.id == "g:older" })) == nil)
        #expect(MailDragSort.dropSection(for: try #require(rows.first { $0.id == "i:older:209" })) == nil)

        // Dragging Held back mail onto a Worth reading row and onto a Matters now `newmore` group header lands cleanly.
        let model = makeMailModel([n1, n2, n3, n4, wr, held], center: center)
        _ = DragSortCoordinator.startDrag(.mail([held.id]))
        let ontoWR = MailSectionDropLogic(section: .reading, model: model)
        #expect(ontoWR.handleUpdated() == (true, .move))
        #expect(ontoWR.performActiveDrop())
        #expect(model.items.first { $0.id == held.id }?.lane == .worthReading)

        _ = DragSortCoordinator.startDrag(.mail([held.id]))
        let ontoNew = MailSectionDropLogic(section: .new, model: model)
        #expect(ontoNew.handleUpdated() == (true, .move))
        #expect(ontoNew.performActiveDrop())
        #expect(model.items.first { $0.id == held.id }?.lane == .needsYou)
    }

    @Test func dragDropPasteboardFallbackLandsWhenCoordinatorCurrentIsNilAndRejectsUnrelatedText() throws {
        let savedReader = DragSortCoordinator.shared.dragPasteboardReader
        defer {
            DragSortCoordinator.shared.dragPasteboardReader = savedReader
            DragSortCoordinator.shared.end()
        }
        DragSortCoordinator.shared.end()

        let center = try makeCenter()
        let wr = syntheticMail(300, from: "Essays", addr: "e@essays.example.org", subject: "Issue 7",
                               lane: .worthReading, tier: .held, category: .newsletter, bulk: true)
        let mail = makeMailModel([wr], center: center)

        // Simulate AppKit drag pasteboard holding our payload while coordinator.current is nil.
        DragSortCoordinator.shared.dragPasteboardReader = { DragSortPayload.mail([300]).encoded }
        #expect(DragSortCoordinator.shared.current == nil)
        let mailLogic = MailSectionDropLogic(section: .held, model: mail)
        #expect(mailLogic.validate(hasPlainText: true))
        #expect(mailLogic.handleEntered())
        #expect(mailLogic.handleUpdated() == (true, .move))
        #expect(mailLogic.performActiveDrop())
        #expect(mail.items[0].lane == .held)

        // Feed fallback when coordinator.current is nil.
        let feedItem = syntheticFeed(301, feedID: 1, source: "Harbour Notes", creator: "Samira Lin", title: "Ferry update")
        let social = SocialModel(items: [feedItem], feeds: 1, now: { baseNow })
        social.taught = center
        DragSortCoordinator.shared.dragPasteboardReader = { DragSortPayload.feed([301]).encoded }
        let feedLogic = FeedSectionDropLogic(section: .held, model: social)
        #expect(feedLogic.validate(hasPlainText: true))
        #expect(feedLogic.handleUpdated() == (true, .move))
        #expect(feedLogic.performActiveDrop())
        #expect(social.rows.first { $0.item?.id == 301 }?.context?.section == .held)

        // Brief fallback when coordinator.current is nil.
        let briefMail = syntheticMail(302, from: "Alerts", addr: "a@alerts.example.org", subject: "Notice",
                                      lane: .needsYou, tier: .new, category: .notification)
        let brief = BriefModel(inputs: BriefInputs(mail: [briefMail]), mailActions: PreviewMailActions(), now: { baseNow })
        brief.taught = center
        DragSortCoordinator.shared.dragPasteboardReader = { DragSortPayload.briefMail(302).encoded }
        let briefLogic = BriefMailDropLogic(section: .heldBack, model: brief)
        #expect(briefLogic.validate(hasPlainText: true))
        #expect(briefLogic.handleUpdated() == (true, .move))
        #expect(briefLogic.performActiveDrop())
        #expect(brief.content.mail.isEmpty)

        // Unrelated text (e.g. sidebar tab drag or external plain text) is rejected on all three surfaces.
        DragSortCoordinator.shared.dragPasteboardReader = { "sidebar:mail" }
        #expect(!mailLogic.validate(hasPlainText: true))
        #expect(mailLogic.handleUpdated() == (false, .cancel))
        #expect(!feedLogic.validate(hasPlainText: true))
        #expect(feedLogic.handleUpdated() == (false, .cancel))
        #expect(!briefLogic.validate(hasPlainText: true))
        #expect(briefLogic.handleUpdated() == (false, .cancel))
    }

    @Test func mailFeedRowRenderingDoesNotPrematurelyStartDrag() throws {
        defer { DragSortCoordinator.shared.end() }
        DragSortCoordinator.shared.end()

        let center = try makeCenter()
        let wr = syntheticMail(400, from: "Essays", addr: "e@essays.example.org", subject: "Issue 8",
                               lane: .worthReading, tier: .held, category: .newsletter, bulk: true)
        let receipt = syntheticMail(401, from: "Bookshop", addr: "r@bookshop.example.org", subject: "Receipt",
                                    lane: .held, tier: .held, category: .receipt, bulk: true)
        let model = makeMailModel([wr, receipt], center: center)
        model.toggleGroup("receipt")

        let host = NSHostingView(rootView: VStack(spacing: 4) {
            ForEach(model.rows) { row in
                MailFeedRowView(model: model, row: row, selected: false, peeked: false, narrow: false,
                                compactCards: false, clock: model.clock, summarising: false, insight: nil,
                                relatedOpen: false, heldCount: 1, bulkConfirm: nil, prompt: nil, overflowShown: false)
            }
        }.frame(width: 520, height: 600))
        host.frame = CGRect(x: 0, y: 0, width: 520, height: 600)
        for _ in 0..<3 {
            RunLoop.main.run(until: Date().addingTimeInterval(0.005))
            host.layoutSubtreeIfNeeded()
        }

        #expect(DragSortCoordinator.shared.current == nil, "rendering draggable rows must not trigger startDrag")
        #expect(DragSortDockState.shared.active == nil)
    }

    @Test func feedGroupedMoreAndHeldBackTargetsAndBriefTargetsAcceptDrops() throws {
        defer { DragSortCoordinator.shared.end() }
        let center = try makeCenter()
        let fav = syntheticFeed(501, feedID: 1, source: "Fav Blog", creator: "Ava", title: "Fav post")
        let moreA = syntheticFeed(502, feedID: 2, source: "Harbour Notes", creator: "Sam", title: "Ferry 1")
        let moreB = syntheticFeed(503, feedID: 2, source: "Harbour Notes", creator: "Sam", title: "Ferry 2")
        let held = syntheticFeed(504, feedID: 3, source: "Daily Deals", creator: "Deals", title: "Promo", overBudget: true)
        let social = SocialModel(items: [fav, moreA, moreB, held], feeds: 3, now: { baseNow })
        social.taught = center
        center.changed = { [weak social] dests in if dests.contains(.feeds) { social?.setRules(center.rules) } }
        #expect(social.moveFeed(fav, to: .favourites))
        social.setFold([.held], false)
        if let moreGroup = social.rows.first(where: { if case .group = $0.kind { true } else { false } }),
           case .group(let g) = moreGroup.kind {
            social.toggle(g.key)
        }

        let moreGroupRow = try #require(social.rows.first { if case .group = $0.kind { true } else { false } })
        let moreItemRow = try #require(social.rows.first { $0.item?.id == 502 })
        let heldHeaderRow = try #require(social.rows.first { $0.id == "h:held" })
        let heldItemRow = try #require(social.rows.first { $0.item?.id == 504 })

        #expect(FeedDragSort.dropSection(for: moreGroupRow) == .more)
        #expect(FeedDragSort.dropSection(for: moreItemRow) == .more)
        #expect(FeedDragSort.dropSection(for: heldHeaderRow) == .held)
        #expect(FeedDragSort.dropSection(for: heldItemRow) == .held)

        // Drop a Favourites item onto More's group header.
        _ = DragSortCoordinator.startDrag(.feed([fav.id]))
        let ontoMoreGroup = FeedSectionDropLogic(section: try #require(FeedDragSort.dropSection(for: moreGroupRow)), model: social)
        #expect(ontoMoreGroup.handleUpdated() == (true, .move))
        #expect(ontoMoreGroup.performActiveDrop())
        #expect(!social.favourites.contains(fav))

        // Drop a More item onto a Held back row.
        _ = DragSortCoordinator.startDrag(.feed([moreA.id]))
        let ontoHeldRow = FeedSectionDropLogic(section: try #require(FeedDragSort.dropSection(for: heldItemRow)), model: social)
        #expect(ontoHeldRow.handleUpdated() == (true, .move))
        #expect(ontoHeldRow.performActiveDrop())
        #expect(social.rows.first { $0.item?.id == moreA.id }?.context?.section == .held)
    }

    // MARK: - Feeds drag-and-drop & teaching

    @Test func feedDragBetweenAllPrioritySectionsUpdatesRulesAndUndoRestores() throws {
        let center = try makeCenter()
        let heldItem = syntheticFeed(1, feedID: 1, source: "Daily Gadget", creator: "Daily Gadget",
                                     title: "Over-budget review", topic: "Hardware", overBudget: true)
        let moreItem = syntheticFeed(2, feedID: 2, source: "Harbour Notes", creator: "Samira Lin",
                                     title: "Harbour ferry timetable", topic: "Transit")
        let social = SocialModel(items: [heldItem, moreItem], feeds: 2, now: { baseNow })
        social.taught = center
        center.changed = { [weak social] dests in if dests.contains(.feeds) { social?.setRules(center.rules) } }
        center.onUndoBatches = { [weak social] batches in social?.clearDragSortUndo(for: batches) }

        #expect(FeedDragSort.currentSection(of: heldItem, favourites: social.favourites, now: baseNow) == .held)
        #expect(FeedDragSort.currentSection(of: moreItem, favourites: social.favourites, now: baseNow) == .more)

        // 1. Held back → For you (lifts via More on topic without starring the source).
        #expect(social.moveFeed(heldItem, to: .forYou))
        #expect(social.rows.contains { $0.id == "h:forYou" })
        #expect(social.rows.first { $0.item?.id == 1 }?.context?.section == .forYou)
        #expect(!social.favourites.contains(heldItem))
        #expect(center.rules.count == 1 && center.rules[0].destination == .feeds && center.rules[0].effect == .more)

        // Undo restores Held back and removes rule.
        social.undoLast()
        #expect(center.rules.isEmpty)
        #expect(social.rows.first { $0.item?.id == 1 }?.context?.section != .forYou)

        // 2. More → Favourites (stars source via More rule).
        #expect(social.moveFeed(moreItem, to: .favourites))
        #expect(social.favourites.contains(moreItem))
        #expect(social.rows.contains { $0.id == "h:favourites" })
        #expect(social.rows.first { $0.item?.id == 2 }?.context?.section == .favourites)
        #expect(center.rules.count == 1 && center.rules[0].effect == .more)

        // 3. Favourites → More (unstars and teaches Less on source).
        #expect(social.moveFeed(moreItem, to: .more))
        #expect(!social.favourites.contains(moreItem))
        #expect(center.rules.count == 1 && center.rules[0].effect == .less)
        let markedMore = social.taughtMarks(social.items).first { $0.id == 2 }!
        #expect(FeedDragSort.currentSection(of: markedMore, favourites: social.favourites, now: baseNow) == .more)

        // Undo brings Harbour Notes back to Favourites!
        social.undoLast()
        #expect(social.favourites.contains(moreItem))
        #expect(social.rows.first { $0.item?.id == 2 }?.context?.section == .favourites)

        // 4. Favourites → Held back (unstars and teaches Never on source).
        #expect(social.moveFeed(moreItem, to: .held))
        #expect(!social.favourites.contains(moreItem))
        #expect(center.rules.count == 1 && center.rules[0].effect == .never)
        #expect(social.rows.first { $0.item?.id == 2 }?.context?.section == .held)
    }

    @Test func feedRejectsSearchResultsEarlierAndSameSectionDrops() throws {
        let center = try makeCenter()
        let item = syntheticFeed(5, feedID: 5, source: "Quiet Blog", creator: "Nora Park", title: "Notes on tea")
        let social = SocialModel(items: [item], feeds: 1, now: { baseNow })
        social.taught = center

        #expect(!FeedDragSort.isDropTarget(.results))
        #expect(!FeedDragSort.isDropTarget(.earlier))
        #expect(!social.moveFeed(item, to: .results))
        #expect(!social.moveFeed(item, to: .earlier))
        #expect(!social.moveFeed(item, to: .more), "already in More")
        #expect(center.rules.isEmpty)

        let resultsHead = FeedRow(id: "h:results", kind: .section(.results, ids: [5]))
        let resultItem = FeedRow(id: "i:5", kind: .item(item, FeedItemContext(section: .results, reason: nil, hue: .blue,
                                                                              favouriteSource: false, favouriteAuthor: false)))
        let emptyRow = FeedRow(id: "empty:all", kind: .empty("Nothing"))
        #expect(FeedDragSort.dropSection(for: resultsHead) == nil)
        #expect(FeedDragSort.dropSection(for: resultItem) == nil)
        #expect(FeedDragSort.dropSection(for: emptyRow) == nil)
    }

    // MARK: - Brief & Agenda/Calendar

    @Test func briefMailCardMovesToHeldBackAndWorthReadingAndUndoRestoresInSyncWithMail() throws {
        let center = try makeCenter()
        let mailItem = syntheticMail(40, from: "Alert Service", addr: "alerts@service.example.org",
                                     subject: "Status report", lane: .needsYou, tier: .new, category: .notification)
        let mail = makeMailModel([mailItem], center: center)
        let brief = BriefModel(inputs: BriefInputs(mail: [mailItem]), mailActions: PreviewMailActions(), now: { baseNow })
        brief.share(mail.overlay)
        brief.taught = center
        brief.moveMailHandler = { [weak mail] item, section in mail?.moveMail(item, to: section) ?? false }
        brief.undoMailMove = { [weak mail] in mail?.undoBulk() }
        brief.mailStatusReader = { [weak mail] in mail?.status ?? "" }

        #expect(brief.content.mail.map(\.id) == [40])
        #expect(brief.moveMailCard(mailItem, to: .heldBack))
        #expect(brief.content.mail.isEmpty, "card leaves To process at once")
        #expect(mail.items[0].lane == .held, "Mail tab agrees in the same tick")
        #expect(center.rules.count == 1 && center.rules[0].effect == .never)

        // Undo from Brief restores both Brief, Mail and the rule.
        brief.undo()
        #expect(brief.content.mail.map(\.id) == [40])
        #expect(mail.items[0].lane == .needsYou)
        #expect(center.rules.isEmpty)

        // Moving to Worth reading also leaves To process and lands in Worth reading.
        #expect(brief.moveMailCard(mailItem, to: .worthReading))
        #expect(brief.content.mail.isEmpty)
        #expect(mail.items[0].lane == .worthReading)
        #expect(center.rules.count == 1 && center.rules[0].rule?.place == .worthReading && center.rules[0].isExact)
    }

    @Test func briefAndAgendaRejectTimeBasedAndMediaTypeDrops() throws {
        let mailItem = syntheticMail(41, from: "Ada", addr: "ada@example.org", subject: "Hello", lane: .needsYou, tier: .new)
        let brief = BriefModel(inputs: BriefInputs(mail: [mailItem]), mailActions: PreviewMailActions(), now: { baseNow })

        // Brief: agenda days, media-type feed groups, agents, and same-lane To process reject drops.
        #expect(!BriefDragSort.isDropTarget(.todayAgenda(dayOffset: 0)))
        #expect(!BriefDragSort.isDropTarget(.todayAgenda(dayOffset: 1)))
        #expect(!BriefDragSort.isDropTarget(.toProcess))
        #expect(!BriefDragSort.isDropTarget(.agents))
        for use in FeedUse.allCases {
            #expect(!BriefDragSort.isDropTarget(.feedUse(use)))
            #expect(!brief.moveMailCard(mailItem, to: .feedUse(use)))
        }
        #expect(!brief.moveMailCard(mailItem, to: .todayAgenda(dayOffset: 0)))
        #expect(!brief.moveMailCard(mailItem, to: .toProcess))
        #expect(brief.content.mail.map(\.id) == [41])

        // Agenda / Upcoming & Calendar: every section is time- or completion-based, so none accepts drops.
        #expect(!AgendaDragSort.isDropTarget(.day(offset: 0)))
        #expect(!AgendaDragSort.isDropTarget(.day(offset: 1)))
        #expect(!AgendaDragSort.isDropTarget(.day(offset: 5)))
        #expect(!AgendaDragSort.isDropTarget(.laterTile(.week(start: 7, end: 14))))
        #expect(!AgendaDragSort.isDropTarget(.laterTile(.month(start: 30, end: 60))))
        #expect(!AgendaDragSort.isDropTarget(.stillDue))
        #expect(!AgendaDragSort.isDropTarget(.anyTime(dayOffset: 0)))
        #expect(!AgendaDragSort.isDropTarget(.completed))
    }

    // MARK: - Performance: hover targeting never rebuilds the list (respects aDragStepLaysTheListOutWithoutRebuildingIt)

    @MainActor
    private final class HoverCounter {
        var listBodies = 0
        var rowBodies: [Int: Int] = [:]
    }

    /// Mirrors `MailSectionDropTarget` / `FeedSectionDropTarget`: each row owns its own isolated hover target model,
    /// while the parent list never observes hover state.
    @MainActor @Observable
    final class RowTargetCell {
        var targeted = false
    }

    private struct IsolatedDropRow: View, Equatable {
        let index: Int
        let counter: HoverCounter
        let cell: RowTargetCell

        nonisolated static func == (a: IsolatedDropRow, b: IsolatedDropRow) -> Bool {
            a.index == b.index && a.counter === b.counter && a.cell === b.cell
        }

        var body: some View {
            let _ = { counter.rowBodies[index, default: 0] += 1 }()
            Text("Row \(index)")
                .frame(height: 24)
                .modifier(IsolatedHighlight(cell: cell))
        }
    }

    private struct IsolatedHighlight: ViewModifier {
        var cell: RowTargetCell
        func body(content: Content) -> some View {
            content.overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(cell.targeted ? Color.accentColor : .clear, lineWidth: 2))
        }
    }

    private struct IsolatedDropList: View {
        let cells: [RowTargetCell]
        let counter: HoverCounter

        var body: some View {
            let _ = { counter.listBodies += 1 }()
            VStack(spacing: 2) {
                ForEach(Array(cells.enumerated()), id: \.offset) { n, cell in
                    IsolatedDropRow(index: n, counter: counter, cell: cell).equatable()
                }
            }
        }
    }

    @Test func hoveringAcrossDropTargetsDoesNotRebuildTheListOrSiblingRows() {
        let counter = HoverCounter()
        let cells = (0..<40).map { _ in RowTargetCell() }
        let host = NSHostingView(rootView: IsolatedDropList(cells: cells, counter: counter).frame(width: 400, height: 1000))
        host.frame = CGRect(x: 0, y: 0, width: 400, height: 1000)
        func settle() {
            RunLoop.main.run(until: Date().addingTimeInterval(0.005))
            host.layoutSubtreeIfNeeded()
        }
        for _ in 0..<4 { settle() }

        let startList = counter.listBodies
        let startSibling = counter.rowBodies[39, default: 0]

        // Simulate dragging smoothly across 20 drop targets plus coordinator start/end.
        DragSortCoordinator.shared.begin(.mail([1]))
        for step in 0..<20 {
            if step > 0 { cells[step - 1].targeted = false }
            cells[step].targeted = true
            settle()
        }
        cells[19].targeted = false
        DragSortCoordinator.shared.end()
        settle()

        #expect(counter.listBodies - startList == 0, "hovering drop targets must never rebuild the list body")
        #expect(counter.rowBodies[39, default: 0] - startSibling == 0, "untouched sibling rows must not rebuild on hover")
    }
}
