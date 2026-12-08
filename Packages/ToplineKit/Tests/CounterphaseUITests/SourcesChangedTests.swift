// Sources changed (3 December 2026): every Settings and onboarding change to what the Brief reads posts one signal; the
// new source is fetched at once, the Brief rebuilt once per burst, a removed source leaves, and activation refreshes only
// when stale. Fakes and synthetic data only: invented feeds on example.org, in-memory stores, no network or Keychain.

import Testing
import Foundation
import CounterphaseCore
import CounterphaseStore
import CounterphaseDispatch
@testable import CounterphaseMail
@testable import CounterphaseUI

// MARK: - The coordinator alone

@MainActor final class SyncProbe {
    var fetched: [SourceKind] = []
    var rebuilt: [Set<SourceKind>] = []
    var clock = Date(timeIntervalSince1970: 1_780_000_000)
    /// Held open while a test watches the "Adding …" line.
    var gate: CheckedContinuation<Void, Never>?
    var holdFetch = false
    var addingDuringRebuild: [[String]] = []

    func sync(debounce: Duration = .milliseconds(60)) -> SourceSync {
        let s = SourceSync(now: { [unowned self] in self.clock })
        s.debounce = debounce
        s.fetch = { [unowned self] kind in
            self.fetched.append(kind)
            if self.holdFetch { await withCheckedContinuation { self.gate = $0 } }
        }
        s.rebuild = { [unowned self, unowned s] kinds in
            self.rebuilt.append(kinds)
            self.addingDuringRebuild.append(s.adding)
        }
        return s
    }

    func release() { gate?.resume(); gate = nil }
}

@MainActor @Suite struct SourceSyncTests {
    @Test func aBurstOfChangesIsOneDebouncedRebuild() async {
        let probe = SyncProbe()
        let s = probe.sync()
        for _ in 0..<12 { s.post(.feeds(adding: "12 feeds")) }
        s.post(.agents())
        s.post(.feeds())
        #expect(s.revision == 14, "every change bumps the revision")
        await s.settled()
        #expect(probe.rebuilt.count == 1, "one rebuild for the whole burst")
        #expect(probe.rebuilt.first == [.feeds, .agents])
        #expect(probe.fetched.filter { $0 == .feeds }.count <= 2, "fetches of one kind merge: the first, then at most one more")
        #expect(probe.fetched.contains(.agents))
        #expect(s.adding.isEmpty)
    }

    @Test func theNewSourceIsFetchedAtOnceAndNamedUntilItLands() async throws {
        let probe = SyncProbe()
        probe.holdFetch = true
        let s = probe.sync(debounce: .milliseconds(20))
        s.post(.feeds(adding: "Fernwood Notes"))
        // Fetching starts straight away, before any debounce.
        while probe.gate == nil { await Task.yield() }
        #expect(probe.fetched == [.feeds])
        #expect(s.adding == ["Fernwood Notes"])
        #expect(BriefText.adding(s.adding) == "Adding Fernwood Notes…")
        // The debounced rebuild runs while the fetch is still out (a removal would show here); the name stays.
        while probe.rebuilt.isEmpty { try await Task.sleep(for: .milliseconds(5)) }
        #expect(probe.rebuilt.count == 1 && s.adding == ["Fernwood Notes"])
        probe.release()
        await s.settled()
        #expect(probe.rebuilt.count == 2, "the fetched posts get their own rebuild")
        #expect(probe.addingDuringRebuild.last == ["Fernwood Notes"], "the line goes only after the rebuild that shows the posts")
        #expect(s.adding.isEmpty)
    }

    @Test func activationRefreshesOnlyWhenStale() async {
        let probe = SyncProbe()
        let s = probe.sync(debounce: .milliseconds(10))
        s.staleAfter = 5 * 60
        s.markRefreshed()                                  // launch read everything
        #expect(!s.refreshIfStale(), "an activation right after launch reads nothing")
        probe.clock += 4 * 60
        #expect(!s.refreshIfStale(), "four minutes later: still fresh")
        await s.settled()
        #expect(probe.fetched.isEmpty && probe.rebuilt.isEmpty)

        probe.clock += 2 * 60
        #expect(s.refreshIfStale(), "six minutes: stale")
        await s.settled()
        #expect(Set(probe.fetched) == SourceKind.periodic, "everything the Brief reads, except mail (its own scheduler)")
        #expect(probe.rebuilt.count == 1)
        #expect(!s.refreshIfStale(), "and fresh again")
    }

    @Test func addingLineReadsNaturally() {
        #expect(BriefText.adding([]) == nil)
        #expect(BriefText.adding(["Calendar", "12 feeds"]) == "Adding Calendar and 12 feeds…")
        #expect(BriefText.adding(["Calendar", "Reminders", "Codex", "Hacker News"]) == "Adding Calendar, Reminders and 2 more…")
        #expect(SourceChange.feedsName(1, single: "Fernwood Notes") == "Fernwood Notes")
        #expect(SourceChange.feedsName(40, single: "x") == "40 feeds")
        #expect(SourceChange.feedsName(0, single: "x") == nil)
        #expect(SourceChange.feeds(adding: "  ").adding == nil)
    }
}

// MARK: - Every mutation posts it

@MainActor @Suite struct SourcesSignalPathTests {
    static let opml = Data("""
        <opml version="2.0"><head><title>Invented list</title></head><body>
          <outline text="Fernwood Notes" type="rss" xmlUrl="https://fernwood.example.org/feed.xml"/>
          <outline text="Quiet Paths" type="rss" xmlUrl="https://quietpaths.example.org/rss"/>
        </body></opml>
        """.utf8)

    @Test func settingsFeedsSitesTopicsAndImports() throws {
        let h = try SettingsHarness()
        let m = h.model
        m.reload()

        m.feedDraft = "https://fernwood.example.org/feed.xml"
        m.feedConsentTicked = true
        m.addFeed()
        #expect(h.changes.last == .feeds(adding: "fernwood.example.org"), "adding a feed")

        let id = try #require(m.feeds.first?.id)
        m.removeFeed(id)
        #expect(h.changes.last == .feeds(), "removing a feed")

        m.previewOPML(Self.opml)
        m.confirmOPML()
        #expect(h.changes.last?.kind == .feeds && h.changes.last?.adding == "2 feeds", "OPML import, one signal for the batch")

        let host = try #require(m.pendingHosts.first)
        m.allowHost(host)
        #expect(h.changes.last == .feeds(adding: host), "allowing a site")

        m.outThere.topicDraft = "heat pumps"
        m.outThere.topicTicked = true
        m.followTopic()
        #expect(h.changes.last == .feeds(adding: "“heat pumps”"), "a topic feed")

        m.outThere.alertDraft = "https://www.google.com/alerts/feeds/01234567890123456789/98765432109876543210"
        m.outThere.alertTicked = true
        m.addAlert()
        #expect(h.changes.last == .feeds(adding: "your Google Alert"), "an alert")

        m.setFeedMuted(id, true)
        m.muteDraft = "giveaway"
        m.addKeywordMute()
        #expect(h.changes.suffix(2).allSatisfy { $0.kind == .feeds }, "mutes change what the Brief picks")
        #expect(h.changes.allSatisfy { $0.kind == .feeds })
    }

    @Test func settingsAgentsPersonalAgentsAndMail() throws {
        let h = try SettingsHarness()
        try MailAccounts.save([MailAccount.iCloud(username: "reader@example.test", id: "icloud")], to: h.store)
        let m = h.model
        m.reload()

        m.grantCodex(GrantedPath(path: "/Users/example/.codex"))
        #expect(h.changes.last == .agents(adding: "Codex"), "an agent folder")
        m.removeCodex()
        #expect(h.changes.last == .agents(), "an agent folder removed")

        m.personal.newName = "Hermes"
        m.addPersonalAgent()
        #expect(h.changes.last == .personalAgents(adding: "Hermes"), "pairing a personal agent")
        m.revokePersonalAgent("hermes")
        #expect(h.changes.last == .personalAgents())

        m.setArchiveFolder("Archive/2026", account: "icloud")
        #expect(h.changes.last == .mail(), "an account's folders")
    }

    @Test func sendToAgentsAndTaskApps() throws {
        let store = try CounterphaseStore.inMemory()
        let secrets = MemorySecrets()
        let make: DispatchEngine.ConnectorFactory = { _ in throw ConnectorError.insecureEndpoint }
        let send = AgentSendModel(store: store, engine: DispatchEngine(store: store, make: make), secrets: secrets, make: make)
        var changes: [SourceChange] = []
        send.sourcesChanged = { changes.append($0) }
        send.form.name = "Hermes"
        send.form.url = "https://hermes.example.ts.net"
        send.form.token = "synthetic-token-1"
        send.saveConnection()
        #expect(changes == [.dispatch], "a Send to agents connection")
        send.removeConnection(try #require(send.connections.first?.id))
        #expect(changes == [.dispatch, .dispatch])

        let things = FakeTaskConnector(.things)
        let tasks = TaskAppsModel(store: store, secrets: secrets, thingsInstalled: { true }, factory: { _ in things })
        tasks.sourcesChanged = { changes.append($0) }
        tasks.connectThings()
        tasks.disconnect(.things)
        #expect(changes.suffix(2).map(\.kind) == [.taskApps, .taskApps], "a task app connected and disconnected")
    }

    @Test func onboardingSourcesPermissionsAndFolders() async throws {
        let h = try OnboardingHarness()
        let f = h.flow!
        await f.askReminders()
        await f.askCalendar()
        #expect(h.changes == [.reminders, .calendar], "Reminders and Calendar allowed")
    }

    @Test func onboardingDenialPostsNothing() async throws {
        let h = try OnboardingHarness(configure: { s in
            s.reminders = { _ in .denied }
            s.calendar = { _ in .denied }
        })
        await h.flow.askReminders()
        await h.flow.askCalendar()
        #expect(h.changes.isEmpty, "nothing new to read")
    }
}

// MARK: - On the runtime

private struct NoSync: MailSyncing {
    func syncAll() async -> [AccountSyncReport] { [] }
    func syncInbox(accounts: Set<String>?) async -> [AccountSyncReport] { [] }
}

@MainActor struct SourcesHarness {
    static let now = MailFixtures.now
    let store: CounterphaseStore
    let reminders: InMemoryReminderStore
    let events: InMemoryEventStore
    let log = RecordingFetcher.Log()
    let runtime: CounterphaseRuntime

    init(remindersPermission: EventKitPermission = .granted, calendarPermission: EventKitPermission = .granted) throws {
        let store = try CounterphaseStore.inMemory()
        let tz = MailFixtures.clock.calendar.timeZone, now = Self.now
        reminders = InMemoryReminderStore([ReminderRecord(id: "R-1", title: "Water the seedlings", list: "Home",
                                                          due: now.addingTimeInterval(-600))],
                                          permission: remindersPermission)
        events = InMemoryEventStore([EventRecord(id: "E-1", title: "Allotment committee", start: now.addingTimeInterval(3600),
                                                 end: now.addingTimeInterval(7200), calendar: "Home")],
                                    permission: calendarPermission)
        let deps = RuntimeDependencies(
            store: store, sync: NoSync(), mailActions: PreviewMailActions(),
            reminders: RemindersSource(store: reminders, snoozes: MemorySnoozes(), timeZone: tz, clock: { now }),
            events: EventsSource(store: events, timeZone: tz, clock: { now }),
            classifiers: { ClassifierSet(primary: ClassifierSet.rules($0), name: "rules") },
            summaries: { _ in nil }, now: { now }, calendar: MailFixtures.clock.calendar, interval: .seconds(3600))
        self.store = store
        runtime = CounterphaseRuntime(deps)
        runtime.feedFetcher = RecordingFetcher(log: log, responses: [Self.feed: FeedParserTests.rss])
        runtime.sources.debounce = .milliseconds(50)
    }

    static let feed = URL(string: "https://fernwood.example.org/feed.xml")!

    func started() async {
        await runtime.start()
        await runtime.waitUntilIdle()
    }
}

@MainActor @Suite struct SourcesRuntimeTests {
    @Test func aNewFeedIsFetchedAtOnceAndShowsInTheBrief() async throws {
        let h = try SourcesHarness()
        await h.started()
        #expect(h.runtime.shell.brief.worldNote == nil, "no feeds yet")
        #expect(h.log.all.isEmpty)

        // Settings → Feeds: the site allowed, the feed added, the signal posted.
        try FeedStore.allow("fernwood.example.org", in: h.store)
        let id = try FeedStore(h.store.db).add(SourcesHarness.feed, kind: .blog, now: SourcesHarness.now)
        h.runtime.sourcesChanged(.feeds(adding: "Fernwood Notes"))
        #expect(h.runtime.shell.brief.addingLine == "Adding Fernwood Notes…")
        await h.runtime.waitUntilIdle()

        #expect(h.log.all == [SourcesHarness.feed], "fetched straight away, not at the next 30-minute poll")
        #expect(h.runtime.shell.social.items.contains { $0.title.hasPrefix("Why my tomatoes") })
        #expect(h.runtime.shell.brief.worldNote != nil, "Out there shows in the Brief")
        #expect(h.runtime.shell.brief.addingLine == nil)

        // Another change does not fetch it again: it is not due for half an hour.
        h.runtime.sourcesChanged(.feeds())
        await h.runtime.waitUntilIdle()
        #expect(h.log.all.count == 1)

        // Removed: gone from the Brief at the next rebuild, with no fetch.
        try FeedStore(h.store.db).remove(id)
        h.runtime.sourcesChanged(.feeds())
        await h.runtime.waitUntilIdle()
        #expect(h.runtime.shell.social.items.isEmpty)
        #expect(h.runtime.shell.brief.worldNote == nil, "a removed source disappears from the Brief")
        #expect(h.log.all.count == 1)
        h.runtime.stop()
    }

    @Test func aBurstOfFeedsIsOneRebuildOnTheRuntime() async throws {
        let h = try SourcesHarness()
        await h.started()
        h.runtime.sources.debounce = .seconds(1)      // the app's window
        let before = h.runtime.sources.rebuilds
        try FeedStore.allow("fernwood.example.org", in: h.store)
        for n in 0..<8 {
            _ = try FeedStore(h.store.db).add(URL(string: "https://fernwood.example.org/feed\(n).xml")!, kind: .blog, now: SourcesHarness.now)
            h.runtime.sourcesChanged(.feeds(adding: "feed \(n)"))
        }
        await h.runtime.waitUntilIdle()
        // One rebuild for the burst. Only if the fetch outlasts the window (a loaded test machine) does the fetched
        // content get a second one; never one per add.
        #expect((1...2).contains(h.runtime.sources.rebuilds - before), "eight adds, one rebuild")
        #expect(Set(h.log.all).count == 8, "every new feed fetched once")
        #expect(h.log.all.count == 8)
        h.runtime.stop()
    }

    @Test func calendarAllowedLaterIsReadAtOnce() async throws {
        let h = try SourcesHarness()
        await h.started()
        #expect(h.runtime.shell.brief.inputs.calendar == .events([]), "the launch reload does not read Calendar")
        h.runtime.sourcesChanged(.calendar)
        await h.runtime.waitUntilIdle()
        guard case .events(let list) = h.runtime.shell.brief.inputs.calendar else { Issue.record("no events"); return }
        #expect(list.map(\.title) == ["Allotment committee"])
        h.runtime.stop()
    }

    @Test func remindersAllowedLaterReachTheBriefAndAreFollowed() async throws {
        let h = try SourcesHarness(remindersPermission: .notDetermined)
        await h.started()
        await h.runtime.shell.reminders.start()       // the shell's first read asks; here the fake grants on request
        await h.runtime.waitUntilIdle()
        #expect(h.runtime.shell.brief.inputs.reminders.map(\.title) == ["Water the seedlings"],
                "a read of Reminders reaches the Brief without waiting for its two-minute pick")
        h.runtime.sourcesChanged(.reminders)
        await h.runtime.waitUntilIdle()
        #expect(h.runtime.shell.brief.inputs.reminders.count == 1)
        h.runtime.stop()
    }

    @Test func removingAnAccountFolderRebuildsWithoutWaitingForTheNextPoll() async throws {
        let h = try SourcesHarness()
        try MailAccounts.save([MailAccount.iCloud(username: "reader@example.test", id: "icloud")], to: h.store)
        await h.started()
        let reloads = h.runtime.reloadCount
        h.runtime.sourcesChanged(.mail())
        await h.runtime.waitUntilIdle()
        #expect(h.runtime.reloadCount > reloads, "the folders' change is read from the store")
        #expect(h.runtime.reloadCount - reloads <= 2, "the sync's own rebuild and at most one more")
        h.runtime.stop()
    }
}
