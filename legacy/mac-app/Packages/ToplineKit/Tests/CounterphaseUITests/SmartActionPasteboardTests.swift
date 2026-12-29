// S10 tests: copying a sign-in code marks the pasteboard transient + concealed and clears it after the delay only if
// the pasteboard changeCount still matches. Synthetic data only.

import CounterphaseCore
import CounterphaseModels
import CounterphaseStore
import Foundation
import Testing
@testable import CounterphaseUI

@MainActor private final class FakeSmartPasteboard: SmartPasteboard {
    private(set) var current: String?
    private(set) var lastConcealed = false
    private(set) var changeCount = 0
    private(set) var clearAttempts = 0
    private(set) var clearedCount = 0

    @discardableResult
    func copy(_ string: String, concealed: Bool) -> Int {
        changeCount += 1
        current = string
        lastConcealed = concealed
        return changeCount
    }

    func simulateExternalCopy(_ string: String) {
        changeCount += 1
        current = string
        lastConcealed = false
    }

    func clearIfUnchanged(expectedChangeCount: Int) {
        clearAttempts += 1
        guard changeCount == expectedChangeCount else { return }
        changeCount += 1
        current = nil
        clearedCount += 1
    }
}

@Suite @MainActor struct SmartActionPasteboardTests {
    private func makeRunner() throws -> (SmartActionRunner, FakeSmartPasteboard, MailItem) {
        let store = try CounterphaseStore.inMemory()
        let item = MailItem(id: 1, mid: "code@example.test", account: "personal", from: "Service",
                            addr: "noreply@example.test", subject: "Your code", ts: 1_000, inbox: true,
                            snippet: "Use 482910 to sign in.")
        let mail = MailViewModel(items: [item], actions: PreviewMailActions())
        let runner = SmartActionRunner(store: store, mail: mail)
        let pb = FakeSmartPasteboard()
        runner.pasteboard = pb
        runner.codeClearDelay = .milliseconds(10)
        return (runner, pb, item)
    }

    @Test func copyCodeMarksConcealedAndClearsWhenUnchanged() async throws {
        #if os(macOS)
        #expect(SystemSmartPasteboard.transientType.rawValue == "org.nspasteboard.TransientType")
        #expect(SystemSmartPasteboard.concealedType.rawValue == "org.nspasteboard.ConcealedType")
        #endif

        let (runner, pb, item) = try makeRunner()
        runner.run(SmartAction(.copyCode("482910"), title: "Copy 482910"), on: item)

        #expect(pb.current == "482910")
        #expect(pb.lastConcealed)

        await runner.codeClearTask?.value
        #expect(pb.clearAttempts == 1)
        #expect(pb.clearedCount == 1)
        #expect(pb.current == nil, "sign-in code clears automatically when pasteboard was not overwritten")
    }

    @Test func copyCodeDoesNotClearIfUserCopiedSomethingElse() async throws {
        let (runner, pb, item) = try makeRunner()
        runner.run(SmartAction(.copyCode("991122"), title: "Copy 991122"), on: item)
        #expect(pb.current == "991122")

        // User copies something else before the 60s timer fires.
        pb.simulateExternalCopy("unrelated notes")

        await runner.codeClearTask?.value
        #expect(pb.clearAttempts == 1)
        #expect(pb.clearedCount == 0)
        #expect(pb.current == "unrelated notes", "must not wipe newer pasteboard contents")
    }

    @Test func copyLinkIsNotConcealedAndDoesNotAutoClear() async throws {
        let (runner, pb, item) = try makeRunner()
        let url = try #require(URL(string: "https://example.test/article"))
        runner.run(SmartAction(.copyLink(url), title: "Copy link"), on: item)
        #expect(pb.current == url.absoluteString)
        #expect(!pb.lastConcealed)

        #expect(runner.codeClearTask == nil)
        #expect(pb.clearAttempts == 0)
        #expect(pb.current == url.absoluteString)
    }
}
