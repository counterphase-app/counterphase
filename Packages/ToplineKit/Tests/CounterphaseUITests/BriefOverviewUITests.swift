// The Brief's overview model and the Refresh button: hidden without a model or items, one debounced call per new
// fingerprint, the cache hit on an unchanged Brief or a relaunch, × hiding it for this fingerprint only, Refresh
// bringing it back and writing again, a failed call not retried until something changes, the writing state, and the
// Brief's input built from what it shows. Every name and text is invented.

import Foundation
import Testing
import CounterphaseCore
@testable import CounterphaseUI

private final class Writer: @unchecked Sendable {
    private let lock = NSLock()
    private var inputs: [BriefOverviewInput] = []
    var answer: String? = "Reply to Hannah before 16:00. Later, Owen's piece is worth a look."
    var gate: AsyncStream<Void>?
    func record(_ i: BriefOverviewInput) -> String? { lock.lock(); defer { lock.unlock() }; inputs.append(i); return answer }
    var all: [BriefOverviewInput] { lock.lock(); defer { lock.unlock() }; return inputs }
}

@MainActor
private func overviewModel(_ writer: Writer, cache: BriefOverviewCache = BriefOverviewCache(), saved: OverviewSaved? = nil,
                           route: Bool = true) -> BriefOverviewModel {
    let m = BriefOverviewModel()
    m.debounce = .zero
    m.now = { MailFixtures.now }
    m.services.loadCache = { cache }
    m.services.saveCache = { saved?.cache = $0 }
    if route {
        m.services.route = {
            BriefOverviewServices.Route(isLocal: false) { input in
                if let gate = writer.gate { for await _ in gate { break } }
                return writer.record(input)
            }
        }
    }
    return m
}

@MainActor private final class OverviewSaved { var cache: BriefOverviewCache? }

private func input(_ mail: [String] = ["Q4 slides"], day: String = "2026-12-01") -> BriefOverviewInput {
    BriefOverviewInput(day: "Tuesday 1 December 2026", dayKey: day,
                       mail: mail.enumerated().map { BriefOverviewEntry(key: "m:\($0.offset)|\($0.element)", title: $0.element, who: "Hannah Mercer") })
}

@Suite @MainActor struct BriefOverviewUITests {
    @Test func hiddenWithoutAModelOrItems() async {
        let w = Writer()
        let none = overviewModel(w, route: false)
        none.update(input())
        await none.settled()
        #expect(!none.shows && !none.hasModel && none.calls == 0)

        let empty = overviewModel(w)
        empty.update(BriefOverviewInput(day: "d", dayKey: "k"))
        await empty.settled()
        #expect(!empty.shows && empty.hasModel && !empty.hasItems && empty.calls == 0, "no empty box")
    }

    @Test func oneCallThenTheCacheAnswers() async {
        let w = Writer(), saved = OverviewSaved()
        let m = overviewModel(w, saved: saved)
        m.update(input())
        await m.settled()
        #expect(m.calls == 1 && m.shows && m.text == w.answer && m.textFingerprint == input().fingerprint)
        #expect(saved.cache?.text == w.answer && saved.cache?.fingerprint == input().fingerprint)
        m.update(input())
        await m.settled()
        #expect(m.calls == 1, "same fingerprint: no second call")

        // A relaunch with the stored cache shows it at once, with no call.
        let again = overviewModel(w, cache: saved.cache ?? BriefOverviewCache())
        again.update(input())
        #expect(again.shows && again.text == w.answer && !again.isWriting)
        await again.settled()
        #expect(again.calls == 0)

        // A new mail is a new fingerprint: one more call.
        m.update(input(["Q4 slides", "Invoice"]))
        await m.settled()
        #expect(m.calls == 2 && w.all.last?.mail.count == 2)
    }

    @Test func dismissHidesForThisFingerprintOnly() async {
        let w = Writer(), saved = OverviewSaved()
        let m = overviewModel(w, saved: saved)
        m.update(input())
        await m.settled()
        m.dismiss()
        #expect(!m.shows && saved.cache?.dismissed == input().fingerprint)
        m.update(input())
        await m.settled()
        #expect(!m.shows && m.calls == 1, "still hidden, no call")

        // After a relaunch it stays hidden for the same Brief.
        let relaunched = overviewModel(w, cache: saved.cache ?? BriefOverviewCache())
        relaunched.update(input())
        #expect(!relaunched.shows)

        // Something new: it comes back.
        w.answer = "Reply to Hannah, then pay the invoice."
        m.update(input(["Q4 slides", "Invoice"]))
        await m.settled()
        #expect(m.shows && m.calls == 2 && m.text == "Reply to Hannah, then pay the invoice.")
    }

    @Test func refreshUndismissesAndWritesAgainPastTheCache() async {
        let w = Writer(), saved = OverviewSaved()
        let m = overviewModel(w, saved: saved)
        m.update(input())
        await m.settled()
        m.dismiss()
        w.answer = "Fresh: nothing urgent needs you."
        m.refresh()
        await m.settled()
        #expect(m.shows && m.calls == 2 && m.text == "Fresh: nothing urgent needs you.")
        #expect(saved.cache?.dismissed == nil && saved.cache?.text == "Fresh: nothing urgent needs you.")
        m.update(input())
        await m.settled()
        #expect(m.calls == 2, "the forced call is spent: the cache answers again")
    }

    @Test func aFailedCallIsNotRetriedUntilSomethingChanges() async {
        let w = Writer()
        w.answer = nil
        let m = overviewModel(w)
        m.update(input())
        await m.settled()
        #expect(m.calls == 1 && !m.shows && !m.isWriting)
        m.update(input())
        await m.settled()
        #expect(m.calls == 1)
        w.answer = "Reply to Hannah."
        m.refresh()
        await m.settled()
        #expect(m.calls == 2 && m.shows)
    }

    @Test func writingShowsThenSettles() async throws {
        let w = Writer()
        let (stream, cont) = AsyncStream<Void>.makeStream()
        w.gate = stream
        let m = overviewModel(w)
        m.update(input())
        for _ in 0..<200 where !m.isWriting { try await Task.sleep(for: .milliseconds(5)) }
        #expect(m.isWriting && m.shows && m.text == nil, "the first one shows its dots")
        cont.yield()
        cont.finish()
        await m.settled()
        #expect(!m.isWriting && m.shows && m.text == w.answer)
    }

    @Test func rapidChangesCoalesceIntoOneCall() async {
        let w = Writer()
        let m = overviewModel(w)
        m.debounce = .milliseconds(80)
        m.update(input(["A"]))
        m.update(input(["A", "B"]))
        m.update(input(["A", "B", "C"]))
        await m.settled()
        #expect(m.calls == 1 && w.all.first?.mail.map(\.title) == ["A", "B", "C"])
    }

    // MARK: On the Brief

    @Test func briefInputComesFromWhatTheBriefShows() {
        let inputs = BriefInputs(mail: Array(MailFixtures.items.prefix(2)), reminders: Array(BriefFixtures.reminders.prefix(1)),
                                 calendar: .events(Array(BriefFixtures.events.prefix(2))))
        let brief = BriefFixtures.model(inputs: inputs)
        brief.apply(inputs)
        let i = brief.overviewInput()
        #expect(i.mail.map(\.title) == brief.content.mail.map(\.subject))
        #expect(i.agenda.contains { $0.key.hasPrefix("r:") } == !brief.content.reminders.isEmpty)
        #expect(i.dayKey == "2026-12-01" && i.day == "Tuesday 1 December 2026")
        #expect(!brief.overview.shows, "fixtures have no model: no card, so snapshots are unchanged")
    }

    @Test func refreshShowsItsStateThenWritesAFreshOverview() async {
        let w = Writer()
        let inputs = BriefInputs(mail: Array(MailFixtures.items.prefix(2)))
        let brief = BriefFixtures.model(inputs: inputs)
        brief.refreshMinimum = .milliseconds(30)
        brief.overview.debounce = .zero
        brief.overview.services.route = { BriefOverviewServices.Route(isLocal: false) { w.record($0) } }
        brief.apply(inputs)
        await brief.overview.settled()
        #expect(brief.overview.calls == 1 && brief.overview.shows)
        brief.overview.dismiss()

        brief.refreshNow()
        #expect(brief.isRefreshing)
        brief.refreshNow()      // a second click while it runs does nothing
        await brief.refreshing?.value
        await brief.overview.settled()
        #expect(!brief.isRefreshing)
        #expect(brief.overview.calls == 2 && brief.overview.shows, "Refresh brings it back, freshly written")
    }
}
