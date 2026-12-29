// The Tracking side panel (docs/briefs/counterphase-side-panel.md, v1): groups, ETA phrases, local marks with Undo
// kept in `tracker_state`, the model as referee and the item-name guard, the empty state and the keys. Synthetic mail.

import Testing
import Foundation
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseUI

/// Synthetic tracker mail around MailFixtures.now (Tue 1 Dec 2026, 10:30 London).
enum TrackingFixtures {
    static var now: Timestamp { Timestamp(MailFixtures.now.timeIntervalSince1970) }
    static let hour = 3600, day = 86_400
    static var london: Calendar { MailFixtures.clock.calendar }

    static func m(_ id: Int64, _ from: String, _ addr: String, _ subject: String, _ snippet: String, ago: Int, category: String = "delivery",
                  link: String? = nil, markup: ParcelMarkup? = nil) -> TrackerMail {
        TrackerMail(id: id, fromName: from, fromAddr: addr, subject: subject, snippet: snippet, ts: now - ago, category: category,
                    trackLink: link, markup: markup)
    }

    static var mail: [TrackerMail] {
        [
            m(1, "Parcel Express", "hello@parcelexpress.example.com", "Order PX-55120 confirmed", "Thank you for your order PX-55120.",
              ago: 3 * day, category: "receipt"),
            m(2, "Parcel Express", "hello@parcelexpress.example.com", "Order PX-55120 is out for delivery",
              "Your parcel is with DPD and arriving today between 12:00 and 14:00.", ago: 2 * hour,
              markup: ParcelMarkup(item: "Blue wool jumper", orderNumber: "PX-55120")),
            m(3, "Home Goods", "orders@homegoods.example.com", "Order HG-20417 has shipped",
              "Your Garden hose is on its way. Estimated delivery tomorrow.", ago: 3 * hour,
              link: "https://homegoods.example.com/track/HG-20417"),
            m(4, "Corner Bookshop", "news@cornerbookshop.example.com", "Order CB-48213 dispatched",
              "Royal Mail has your parcel. Estimated delivery Friday 4 December.", ago: day),
            m(5, "Lamp Studio", "hello@lampstudio.example.com", "Order dispatched: LS-7781",
              "Your parcel left our warehouse with DPD. Estimated delivery 28 November.", ago: 4 * day),
            m(6, "Tea Rooms", "shop@tearooms.example.com", "Thank you for your order TR-1102", "We will email you when it ships.",
              ago: 5 * hour, category: "receipt"),
            m(7, "Garden Centre", "orders@gardencentre.example.com", "Order GC-3301 delivered",
              "Royal Mail delivered your parcel this morning.", ago: day + 2 * hour),
            m(8, "Outdoor Kit", "returns@outdoorkit.example.com", "Your return label", "Print your return label for order OK-99812.",
              ago: 6 * hour, category: "receipt"),
            // unsure: Shipped with no second signal
            m(9, "Print Shop", "orders@printshop.example.com", "Order PS-4410 has shipped", "It is on its way to you.", ago: 4 * hour),
            m(10, "Plant Club", "club@plantclub.example.com", "Order PC-1200 has shipped", "It is on its way to you.", ago: 5 * hour),
        ]
    }

    static var trackers: [Tracker] { Trackers.collect(mail, now: now, timeZone: london.timeZone) }

    @MainActor static func model(store: TrackerStateStore? = nil, trackers: [Tracker] = trackers) -> TrackingModel {
        let m = TrackingModel(store: store, calendar: london, now: { MailFixtures.now })
        m.source = { trackers }
        return m
    }

    /// The fixture shell with these trackers in the Brief.
    @MainActor static func shell(_ mail: [TrackerMail] = mail) -> ShellModel {
        let s = ShellModel.fixtures()
        var inputs = BriefFixtures.inputs
        inputs.trackerMail = mail
        s.brief.update(inputs)
        return s
    }
}

/// A classifier that answers the tracker question from a table and counts its calls.
final class FakeTrackerClassifier: Classifier, @unchecked Sendable {
    let id = ClassifierID("fake/v1")
    let isLocal = true
    let answers: [Int64: String]
    private let lock = NSLock()
    private var _calls: [Int64] = []
    var calls: [Int64] { lock.withLock { _calls } }
    init(_ answers: [Int64: String]) { self.answers = answers }

    func classify(_ input: ClassifierInput, _ questions: QuestionSet) async throws -> Classification {
        lock.withLock { _calls.append(input.id) }
        guard let labels = questions.questions["tracker"], let pick = answers[input.id] else {
            return Classification(classifier: id, questionSet: questions.version, modelRevision: "1", answers: [:],
                                  abstained: ["tracker": "no answer"], latencyMs: 1)
        }
        return Classification(classifier: id, questionSet: questions.version, modelRevision: "1",
                              answers: ["tracker": Dictionary(uniqueKeysWithValues: labels.map { ($0, $0 == pick ? 1.0 : 0.0) })], latencyMs: 1)
    }
}

final class NameCalls: @unchecked Sendable {
    private let lock = NSLock()
    private var ids: [Int64] = []
    func add(_ id: Int64) { lock.withLock { ids.append(id) } }
    var all: [Int64] { lock.withLock { ids } }
}

@MainActor @Suite struct TrackingPanelTests {
    let cal = TrackingFixtures.london

    func card(_ m: TrackingModel, _ msg: Int64) -> TrackingCard? { m.cards.first { $0.tracker.msgId == msg } }

    @Test func groupsAndEtaPhrases() throws {
        let m = TrackingFixtures.model()
        #expect(m.groups.map(\.group) == [.arriving, .onTheWay, .delivered, .returns])
        let arriving = try #require(m.groups.first { $0.group == .arriving }).cards
        #expect(arriving.map(\.tracker.msgId) == [5, 2, 3], "late first, then the soonest")
        #expect(try #require(m.groups.first { $0.group == .onTheWay }).cards.map(\.tracker.msgId) == [4, 6])
        func phrase(_ id: Int64) -> String? { TrackingModel.etaPhrase(card(m, id)!, now: MailFixtures.now, calendar: cal) }
        #expect(phrase(5) == "Was due Sat")
        #expect(phrase(2) == "Arrives today")
        #expect(phrase(3) == "Arrives tomorrow")
        #expect(phrase(4) == "Fri 4 Dec")
        #expect(phrase(6) == nil, "no date stated, none shown")
        #expect(phrase(7) == nil && card(m, 7)!.delivered)
        #expect(card(m, 5)!.late && !card(m, 2)!.late)
        var old = card(m, 5)!
        old.tracker.eta = "2026-11-20"
        #expect(TrackingModel.etaPhrase(old, now: MailFixtures.now, calendar: cal) == "Was due 20 Nov")

        // titles, subtitles (carrier deduped), the order on hover, the timeline's dates
        let a = card(m, 2)!
        #expect(a.title == "Blue wool jumper" && a.subtitle == "Parcel Express · DPD" && a.initial == "P")
        #expect(TrackingModel.cardHelp(a) == "Order PX-55120 · Opens the mail (↩)")
        let stages = TrackingModel.stages(a, calendar: cal)
        #expect(stages.map(\.name) == ["Ordered", "Shipped", "Out for delivery", "Delivered"])
        #expect(stages.map(\.reached) == [true, true, true, false])
        #expect(stages[0].help == "Ordered · Sat 28 Nov" && stages[2].help == "Out for delivery · Tue 1 Dec" && stages[3].help == "Delivered · not yet")
        #expect(card(m, 3)!.title == "Home Goods" && card(m, 3)!.subtitle == "Shipped" && card(m, 3)!.tracker.trackURL != nil)
        #expect(card(m, 8)!.group == .returns && card(m, 8)!.tracker.status == "Return in progress")
        #expect(m.tabLabel == "3 arriving")
    }

    @Test func unsureTrackersStayOutWithAIOff() {
        let m = TrackingFixtures.model()
        #expect(m.referee == nil && m.checking == 0)
        #expect(!m.cards.contains { [9, 10].contains($0.tracker.msgId) })
    }

    @Test func refereeWithAFakeClassifierAndTheItemNameGuard() async throws {
        let store = TrackerStateStore(try CounterphaseStore.inMemory().db)
        let fake = FakeTrackerClassifier([9: "parcel", 10: "bill"])
        let names = NameCalls()
        let m = TrackingFixtures.model(store: store)
        m.referee = .using(fake, name: { mail in
            names.add(mail.id)
            return mail.id == 3 ? "Garden hose" : "Golden teapot"      // the second is not in its mail
        })
        #expect(m.checking == 2 && !m.cards.contains { $0.tracker.msgId == 9 })
        await m.consult(TrackingFixtures.mail)
        #expect(Set(fake.calls) == [9, 10])
        #expect(m.checking == 0)
        #expect(m.cards.contains { $0.tracker.msgId == 9 } && !m.cards.contains { $0.tracker.msgId == 10 })
        let key9 = try #require(TrackingFixtures.trackers.first { $0.msgId == 9 }).key
        #expect(try store.state(TrackerStateStore.Namespace.verdict(key9)) == "parcel")
        // names: checked against the mail; an unchecked answer is cached empty so it is not asked again
        #expect(card(m, 3)?.title == "Garden hose")
        #expect(card(m, 4)?.title == "Corner Bookshop")
        #expect(!names.all.contains(2), "the markup already named it")
        let asked = names.all.count
        await m.consult(TrackingFixtures.mail)
        #expect(fake.calls.count == 2 && names.all.count == asked, "one call per tracker key")
        // cached answers survive a relaunch with AI off
        let again = TrackingFixtures.model(store: store)
        #expect(again.cards.contains { $0.tracker.msgId == 9 } && card(again, 3)?.title == "Garden hose")
    }

    @Test func receivedAndHideWithUndoPersisted() throws {
        let db = try CounterphaseStore.inMemory().db
        let store = TrackerStateStore(db)
        let m = TrackingFixtures.model(store: store)
        let home = try #require(card(m, 3)).tracker

        m.markReceived(home)
        #expect(card(m, 3)!.group == .delivered && card(m, 3)!.received && card(m, 3)!.subtitle == "Marked received")
        #expect(TrackingModel.etaPhrase(card(m, 3)!, now: MailFixtures.now, calendar: cal) == nil)
        #expect(try store.state(home.key) == "received" && m.undo?.label == "Marked received")
        #expect(card(TrackingFixtures.model(store: store), 3)!.received, "kept in tracker_state")
        m.undoLast()
        #expect(!card(m, 3)!.received && card(m, 3)!.group == .arriving && m.undo == nil)
        #expect(try store.state(home.key) == nil && !card(TrackingFixtures.model(store: store), 3)!.received)

        m.hide(home)
        #expect(card(m, 3) == nil && m.undo?.label == "Removed" && card(TrackingFixtures.model(store: store), 3) == nil)
        m.markReceived(card(m, 4)!.tracker)
        m.undoLast()                                        // undoes the latest only
        #expect(card(m, 3) == nil && !card(m, 4)!.received)

        // Undo of a hide that replaced a received mark puts the mark back
        let m2 = TrackingFixtures.model(store: store)
        let books = card(m2, 4)!.tracker
        m2.markReceived(books)
        m2.hide(books)
        m2.undoLast()
        #expect(card(m2, 4)!.received)
        #expect(try store.state(books.key) == "received")
    }

    @Test func notADeliveryTeachesTheSender() throws {
        let store = TrackerStateStore(try CounterphaseStore.inMemory().db)
        let m = TrackingFixtures.model(store: store)
        let lamp = card(m, 5)!.tracker
        m.notADelivery(lamp)
        #expect(card(m, 5) == nil && m.undo?.label == "Not a delivery: lampstudio.example.com")
        #expect(m.cards.count == TrackingFixtures.model().cards.count - 1, "only that sender")
        #expect(try store.state(TrackerStateStore.Namespace.sender(lamp.sender!)) == "not_delivery")
        m.undoLast()
        #expect(card(m, 5) != nil)
    }

    @Test func emptyStateTabAndToggle() {
        let empty = TrackingFixtures.model(trackers: [])
        #expect(empty.isEmpty && empty.tabLabel == nil && empty.groups.isEmpty && empty.checking == 0)

        let s = TrackingFixtures.shell([])
        #expect(s.tracking.isEmpty && s.showsSidePanel, "the panel opens on its warm empty state")
        s.handle(.char("]"))
        #expect(!s.showsSidePanel && !s.showsEdgeTab, "no tab when there is nothing to show")
        s.handle(.char("]"))
        #expect(s.showsSidePanel)
    }

    @Test func keyboardFocusMovesAndOpens() {
        let s = TrackingFixtures.shell()
        s.handle(.char("]"))
        #expect(!s.showsSidePanel && s.showsEdgeTab)
        s.handle(.char("}"))                                // ⇧]
        #expect(s.showsSidePanel && s.tracking.focused)
        let order = s.tracking.navigable.map(\.tracker.msgId)
        #expect(order == [5, 2, 3, 4, 6, 8], "Delivered stays collapsed and out of the walk")
        #expect(s.tracking.selection == s.tracking.navigable[0].id)
        #expect(s.keyHints.map(\.0) == ["↑↓", "↩", "esc"])
        s.handle(.down); s.handle(.down)
        #expect(s.tracking.selection == s.tracking.navigable[2].id)
        s.handle(.up)
        #expect(s.tracking.selection == s.tracking.navigable[1].id)
        s.handle(.char("2"))                                // shell keys still work
        #expect(s.tab == .mail)
        s.select(.brief)
        s.handle(.char("}"))
        s.handle(.escape)
        #expect(!s.tracking.focused)
        s.handle(.char("}"))
        s.handle(.enter)
        #expect(s.tab == .mail && !s.tracking.focused, "↩ opens the tracker's mail")
    }

    @Test func narrowWindowFoldsToTheTab() {
        let s = TrackingFixtures.shell()
        s.narrow = true
        #expect(!s.showsSidePanel && s.showsEdgeTab)
        s.handle(.char("]"))
        #expect(s.showsSidePanel && s.peek && s.sideOpen)
        s.handle(.char("]"))
        #expect(!s.showsSidePanel)
    }
}
