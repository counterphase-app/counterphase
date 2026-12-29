// The owner's changes come first (7 December 2026: a send to Muse failed "another change is still running" while the
// background filing pass held the writer). Against the scripted fake server, with the filing pass held open by a gate:
// the owner's send waits its turn and goes after it, background work yields to a waiting owner's change, and a change
// that holds the writer past the bounded wait is refused before anything is sent. Synthetic data only.

import CounterphaseCore
import CounterphaseStore
import Foundation
import Testing
@testable import CounterphaseMail

/// Holds the first connection open until `open()`; later ones pass at once.
actor ConnectionGate {
    private var held = false
    private var opened = false
    private var waiter: CheckedContinuation<Void, Never>?

    func pass() async {
        guard !opened, !held else { return }
        held = true
        await withCheckedContinuation { waiter = $0 }
    }

    var holding: Bool { waiter != nil }

    func open() {
        opened = true
        waiter?.resume()
        waiter = nil
    }
}

@Suite struct WriterOwnerFirstTests {
    struct Rig {
        let f: MailboxWriterTests.Fixture
        let writer: MailboxWriter
        let submitter = StubSubmitter()
        let gate = ConnectionGate()

        init() async throws {
            f = try await MailboxWriterTests.Fixture(seed: AgentMailFolderWriterTests.seed)
            let server = f.server, gate = gate
            writer = MailboxWriter(store: f.store, credentials: FakeCredentials(passwords: [f.account.id: "synthetic-app-password"]),
                                   clock: { SendTests.now }, timeZone: TimeZone(secondsFromGMT: 0)!, pause: { _ in },
                                   submitter: submitter) { _ in
                await gate.pass()
                return await server.connection()
            }
        }

        /// Starts filing the agent's update and returns once it holds the writer (its connection is held at the gate).
        func fileHeld() async throws -> Task<AgentFiling, any Error> {
            let id = try f.id("agent1@agents.example")
            let loc = try #require(try f.store.location(msgID: id, account: f.account.id, folder: "INBOX")?.key)
            let writer = writer
            let task = Task { try await writer.fileAgentMail(msgID: id, at: loc) }
            try await WriterOwnerFirstTests.until { await gate.holding }
            return task
        }
    }

    static let message = NewMessageRequest(to: ["muse@agents.example"], subject: "[Counterphase] What's the time in New York?",
                                           plain: "What's the time in New York?")

    static func until(_ condition: () async -> Bool) async throws {
        for _ in 0..<2_000 {
            if await condition() { return }
            try await Task.sleep(for: .milliseconds(2))
        }
        Issue.record("timed out")
    }

    @Test func aSendDuringFilingWaitsItsTurnAndGoesNeverBusy() async throws {
        let r = try await Rig()
        let filing = try await r.fileHeld()
        let writer = r.writer, account = r.f.account.id
        let send = Task { try await writer.sendNew(accountID: account, request: Self.message, session: "muse-1") }
        try await Self.until { await writer.ownerWaiting }
        #expect(await r.submitter.envelopes.isEmpty, "nothing goes while the filing change runs")

        await r.gate.open()
        #expect(try await filing.value == .filed, "the change already running finishes")
        let receipt = try await send.value
        #expect(receipt.sentCopy == .appended)
        #expect(await r.submitter.envelopes.count == 1)
        #expect(await r.f.server.messages("Sent Messages").values.contains { $0.mail.messageID == receipt.mid },
                "the Sent copy is part of the same change")
        #expect(await r.writer.sendState(session: "muse-1") == .sent)
    }

    @Test func backgroundFilingYieldsToAWaitingOwnerChange() async throws {
        let r = try await Rig()
        let filing = try await r.fileHeld()
        let writer = r.writer
        let id = try r.f.id("m2@example.test")
        let archive = Task { try await writer.archive(msgID: id) }
        try await Self.until { await writer.ownerWaiting }

        // The next filing copy is refused at once while the owner waits: it never queues ahead of the owner.
        let sent = try #require(try r.f.store.location(msgID: try r.f.id("send3@example.test"), account: r.f.account.id,
                                                       folder: "Sent Messages")?.key)
        await #expect(throws: MailWriteError.busy) {
            try await writer.fileAgentMail(msgID: try r.f.id("send3@example.test"), at: sent)
        }

        await r.gate.open()
        _ = try await filing.value
        _ = try await archive.value
        #expect(await r.f.server.messages("Archive").values.contains { $0.mail.messageID == "m2@example.test" }, "the owner's archive went")
        // With the writer free again, filing carries on.
        #expect(try await writer.fileAgentMail(msgID: try r.f.id("send3@example.test"), at: sent) == .filed)
    }

    @Test func aChangeHeldTooLongRefusesTheSendBeforeAnythingGoes() async throws {
        let r = try await Rig()
        await r.writer.setOwnerWait(.milliseconds(60))
        let filing = try await r.fileHeld()
        await #expect(throws: MailWriteError.busy) {
            try await r.writer.sendNew(accountID: r.f.account.id, request: Self.message, session: "muse-2")
        }
        #expect(await r.submitter.envelopes.isEmpty)
        #expect(await r.writer.sendState(session: "muse-2") == nil, "no journal entry: the same session can try again")
        #expect(!(await r.writer.ownerWaiting))

        await r.gate.open()
        _ = try await filing.value
        // Trying the same session again once the writer is free sends it, once.
        _ = try await r.writer.sendNew(accountID: r.f.account.id, request: Self.message, session: "muse-2")
        #expect(await r.submitter.envelopes.count == 1)
    }

    @Test func ownerChangesQueueInOrder() async throws {
        let r = try await Rig()
        let filing = try await r.fileHeld()
        let writer = r.writer
        let first = Task { try await writer.setFlag(.flagged, on: true, msgID: try r.f.id("m2@example.test")) }
        try await Self.until { await writer.ownerWaiting }
        let second = Task { try await writer.setFlag(.seen, on: true, msgID: try r.f.id("m2@example.test")) }
        try await Task.sleep(for: .milliseconds(20))
        await r.gate.open()
        _ = try await filing.value
        _ = try await first.value
        _ = try await second.value
        let flags = await r.f.server.messages("INBOX").values.first { $0.mail.messageID == "m2@example.test" }?.flags ?? []
        #expect(flags.contains("\\Flagged") && flags.contains("\\Seen"), "both of the owner's changes ran; neither was refused")
    }
}
