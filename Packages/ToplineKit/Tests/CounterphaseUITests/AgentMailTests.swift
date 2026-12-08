// Remote agents send updates by email (docs/specs/counterphase-mail-updates-1.md): remote detection, the set-up text,
// Ed25519 verification against the spec's Python test vector (valid, wrong key, tampered, old, replay), trusted
// senders (provider check, own address), mail → update mapping, filed mail kept out of Mail's lists and the held cue,
// one sending address per agent, and the short line every agent update leads with. In-memory store, tokens in memory,
// no windows, no network. Every address, name and key here is invented.

import Testing
import Foundation
import CryptoKit
import CounterphaseAgentKit
import CounterphaseCore
import CounterphaseStore
import CounterphaseDispatch
@testable import CounterphaseMail
@testable import CounterphaseUI

/// The spec's test vector (docs/specs/counterphase-mail-updates-1.md), made with Python's cryptography package.
enum MailVector {
    static let seed = Data((1...32).map { UInt8($0) })
    static let publicKey = "ebVWLo/mVPlAeLES6KmLp5AfhTrmlb7X4OORC60ElmQ="
    static let fingerprint = "65b6 0673 d6ed 884b"
    static let payload = #"{"schema_version":1,"event_id":"evt-0001","created_at":"2026-12-04T09:30:00Z","status":"needs_me","title":"Approve the draft","summary":"The draft reply to Sam is ready. Approve it in Hermes.","run_id":"run-42"}"#
    static let signature = "OUSHInoQAoUZxXybM7Pa+NMwLfcpoLxWP5ERhGdWN5td7nLXJudVVqZQjEGOI4YoexLjZ8zP36RFSmk+8yaSBQ=="
    /// Half an hour after `created_at`.
    static let now = ISO8601DateFormatter().date(from: "2026-12-04T10:00:00Z")!

    static func body(_ payload: String = payload, signature: String = signature, crlf: Bool = false) -> String {
        let text = "Hermes has an update.\n\n```counterphase\n\(payload)\n```\ncounterphase-sig: ed25519:\(signature)\n"
        return crlf ? text.replacingOccurrences(of: "\n", with: "\r\n") : text
    }
}

private let owner = "ada@example.test"
private let hermesAddress = "hermes@example.test"

private func mail(_ id: Int64, subject: String = "[Counterphase] Approve the draft", sender: String = hermesAddress, text: String,
                  headers: String = "", own: Bool = false, mid: String = "") -> AgentMail {
    AgentMail(id: id, messageID: mid.isEmpty ? "<m\(id)@example.test>" : mid, subject: subject, sender: sender, text: text,
              headers: headers, fromOwnAddress: own)
}

private func harness(at t: Date = MailVector.now) throws -> PushHarness {
    var h = try PushHarness()
    h.clock = t
    return h
}

/// Hermes set up by email with the vector's key pinned.
private func pairedHermes(_ h: PushHarness, from: [String] = []) throws {
    try h.engine.pairEmail(agent: "hermes", name: "Hermes", address: owner, account: "acct", via: .runsAPI, senders: from)
    try h.engine.pinKey("hermes", publicKey: try #require(Data(base64Encoded: MailVector.publicKey)))
}

// MARK: - Transport

@Suite struct AgentMailTransportTests {
    @Test func theSpecVectorVerifies() throws {
        let derived = try Curve25519.Signing.PrivateKey(rawRepresentation: MailVector.seed).publicKey.rawRepresentation
        #expect(derived.base64EncodedString() == MailVector.publicKey, "the seed gives the spec's public key")
        #expect(AgentMailTransport.fingerprint(derived) == MailVector.fingerprint)
        let block = try #require(AgentMailTransport.block(in: MailVector.body()))
        #expect(block.payload == Data(MailVector.payload.utf8), "exactly the bytes between the fence lines")
        let sig = try #require(block.signature)
        #expect(AgentMailTransport.verify(block.payload, signature: sig, publicKey: derived))
        // Line endings from a CRLF mail are \n in the signed bytes.
        let crlf = try #require(AgentMailTransport.block(in: MailVector.body(crlf: true)))
        #expect(crlf.payload == Data(MailVector.payload.utf8))
    }

    @Test func aTamperedPayloadOrAnotherKeyFails() throws {
        let key = try #require(Data(base64Encoded: MailVector.publicKey))
        let sig = try #require(Data(base64Encoded: MailVector.signature))
        let tampered = MailVector.payload.replacingOccurrences(of: "Sam", with: "Sal")
        #expect(!AgentMailTransport.verify(Data(tampered.utf8), signature: sig, publicKey: key))
        // Re-serialised JSON (a space after a colon) is different bytes: never verified.
        let spaced = MailVector.payload.replacingOccurrences(of: "\"status\":", with: "\"status\": ")
        #expect(!AgentMailTransport.verify(Data(spaced.utf8), signature: sig, publicKey: key))
        let other = Curve25519.Signing.PrivateKey().publicKey.rawRepresentation
        #expect(!AgentMailTransport.verify(Data(MailVector.payload.utf8), signature: sig, publicKey: other))
    }

    @Test func signedEventsAreStrict() throws {
        guard case .success(let ev) = AgentMailTransport.signedEvent(Data(MailVector.payload.utf8)) else { Issue.record("vector refused"); return }
        #expect(ev.eventID == "evt-0001" && ev.status == .needsMe && ev.runID == "run-42")
        let unknown = MailVector.payload.replacingOccurrences(of: "\"run_id\"", with: "\"approve\":true,\"run_id\"")
        if case .success = AgentMailTransport.signedEvent(Data(unknown.utf8)) { Issue.record("an unknown field was accepted") }
        let v2 = MailVector.payload.replacingOccurrences(of: "\"schema_version\":1", with: "\"schema_version\":2")
        if case .success = AgentMailTransport.signedEvent(Data(v2.utf8)) { Issue.record("schema 2 was accepted") }
        let http = MailVector.payload.replacingOccurrences(of: "\"run_id\":\"run-42\"", with: "\"link\":\"http://example.test\"")
        if case .success = AgentMailTransport.signedEvent(Data(http.utf8)) { Issue.record("a plain http link was accepted") }
    }

    @Test func theTimeWindow() {
        let made = ISO8601DateFormatter().date(from: "2026-12-04T09:30:00Z")!
        #expect(AgentMailTransport.timeProblem(made, now: MailVector.now) == nil)
        #expect(AgentMailTransport.timeProblem(made, now: made.addingTimeInterval(73 * 3600)) != nil, "older than 72 hours")
        #expect(AgentMailTransport.timeProblem(made, now: made.addingTimeInterval(-3600)) != nil, "an hour in the future")
    }

    @Test func theKeyIsReadFromAReplyAndItsFingerprintChecked() throws {
        let reply = "Done.\n\(AgentMailSetup.keyLine) ed25519:\(MailVector.publicKey)\nfingerprint: 65b60673d6ed884b\n"
        let found = try #require(AgentMailTransport.publicKey(fromReply: reply))
        #expect(found.key.base64EncodedString() == MailVector.publicKey)
        #expect(AgentMailTransport.fingerprintAgrees(found.fingerprint, key: found.key))
        #expect(!AgentMailTransport.fingerprintAgrees("0000000000000000", key: found.key))
        #expect(AgentMailTransport.publicKey(fromReply: "No key here, sorry.") == nil)
    }

    @Test func theProvidersCheck() {
        let pass = "Authentication-Results: mx.example.test; dkim=pass header.d=example.test; dmarc=pass header.from=example.test"
        let dmarcOnly = "Authentication-Results: mx.example.test; dmarc=pass (p=REJECT)"
        let spfPass = "Authentication-Results: mx.example.test; spf=pass smtp.mailfrom=dots@example.test"
        let spfOther = "Authentication-Results: mx.example.test; spf=pass smtp.mailfrom=spoof@elsewhere.test"
        let fail = "Authentication-Results: mx.example.test; dkim=fail header.d=example.test; dmarc=fail header.from=example.test"
        let other = "Authentication-Results: mx.example.test; dkim=pass header.d=elsewhere.test"
        let spoofedSecond = fail + "\r\n" + pass
        if case .pass = AgentMailAuth.check(headers: pass, sender: "dots@example.test", ownAddress: false) {} else { Issue.record("aligned pass") }
        if case .fail = AgentMailAuth.check(headers: dmarcOnly, sender: "dots@example.test", ownAddress: false) {} else { Issue.record("bare dmarc=pass without header.from must fail") }
        if case .pass = AgentMailAuth.check(headers: spfPass, sender: "dots@example.test", ownAddress: false) {} else { Issue.record("aligned spf pass") }
        if case .fail = AgentMailAuth.check(headers: spfOther, sender: "dots@example.test", ownAddress: false) {} else { Issue.record("unaligned spf") }
        if case .fail = AgentMailAuth.check(headers: fail, sender: "dots@example.test", ownAddress: false) {} else { Issue.record("fail") }
        if case .fail = AgentMailAuth.check(headers: other, sender: "dots@example.test", ownAddress: false) {} else { Issue.record("unaligned") }
        if case .fail = AgentMailAuth.check(headers: spoofedSecond, sender: "dots@example.test", ownAddress: false) {} else { Issue.record("a DMARC failure in the provider's headers wins") }
        // Authserv-id must match the receiving account provider when known.
        let forgedAuthserv = "Authentication-Results: evil.attacker; dmarc=pass header.from=example.test"
        if case .fail(let why) = AgentMailAuth.check(headers: forgedAuthserv, sender: "dots@example.test", accountHost: "imap.mail.me.com") {
            #expect(why == AgentMailAuth.untrustedAuthservMessage)
        } else { Issue.record("mismatched authserv-id must fail") }
        let icloudPass = "Authentication-Results: p01-mail.icloud.com; dmarc=pass header.from=example.test"
        if case .pass = AgentMailAuth.check(headers: icloudPass, sender: "dots@example.test", accountHost: "imap.mail.me.com") {} else {
            Issue.record("matching iCloud authserv-id with aligned header.from should pass")
        }
        // iCloud writes one header per check, the logo (BIMI) check on top: the whole stamped run is read.
        let split = [
            "Return-Path: <dots@example.test>",
            "Authentication-Results: bimi.icloud.com; bimi=skipped reason=\"insufficient dmarc\"",
            "X-ARC-Info: policy=fail; arc=pass",
            "Authentication-Results: arc.icloud.com; arc=pass",
            "Authentication-Results: dmarc.icloud.com; dmarc=pass header.from=example.test",
            "Authentication-Results: dkim-verifier.icloud.com; dkim=pass header.d=example.test",
            "Received-SPF: pass (spf.icloud.com: domain of dots@example.test designates 192.0.2.1 as permitted sender)",
            "DKIM-Signature: v=1; a=rsa-sha256; d=example.test; s=s1;",
            "From: dots@example.test",
        ].joined(separator: "\r\n")
        if case .pass = AgentMailAuth.check(headers: split, sender: "dots@example.test", accountHost: "imap.mail.me.com") {} else {
            Issue.record("iCloud's split headers with an aligned pass should pass")
        }
        // A pass written below the sender's signature is the sender's own text, never the provider's.
        let planted = [
            "Authentication-Results: bimi.icloud.com; bimi=skipped",
            "DKIM-Signature: v=1; a=rsa-sha256; d=example.test; s=s1;",
            "Authentication-Results: mx.icloud.com; dmarc=pass header.from=example.test",
        ].joined(separator: "\r\n")
        if case .pass = AgentMailAuth.check(headers: planted, sender: "dots@example.test", accountHost: "imap.mail.me.com") {
            Issue.record("a pass below the DKIM signature must not count")
        }
        // Gmail seals what it receives with its own ARC set above its Authentication-Results: that seal is the
        // provider's, so the check is still read (beta review, 7 December 2026).
        let gmailLayout = [
            "Delivered-To: reader@example.test",
            "Received: by 2002:a05:6000:1:b0:1:1 with SMTP id x;",
            "ARC-Seal: i=1; a=rsa-sha256; t=1700000000; cv=none;",
            "        d=google.com; s=arc-20240605;",
            "ARC-Message-Signature: i=1; a=rsa-sha256; c=relaxed/relaxed; d=google.com; s=arc-20240605;",
            "ARC-Authentication-Results: i=1; mx.google.com; dkim=pass header.i=@example.test",
            "Return-Path: <dots@example.test>",
            "Received: from mail.example.test (mail.example.test. [192.0.2.1]) by mx.google.com;",
            "Received-SPF: pass (google.com: domain of dots@example.test designates 192.0.2.1 as permitted sender)",
            "Authentication-Results: mx.google.com;",
            "       dkim=pass header.i=@example.test header.s=s1;",
            "       spf=pass smtp.mailfrom=dots@example.test;",
            "       dmarc=pass (p=REJECT) header.from=example.test",
            "DKIM-Signature: v=1; a=rsa-sha256; d=example.test; s=s1;",
            "From: dots@example.test",
        ].joined(separator: "\r\n")
        if case .pass = AgentMailAuth.check(headers: gmailLayout, sender: "dots@example.test", accountHost: "imap.gmail.com") {} else {
            Issue.record("Gmail's own ARC seal above its check must not hide the check")
        }
        // An ARC seal by anyone else still ends the provider's run.
        let foreignSeal = [
            "ARC-Seal: i=1; a=rsa-sha256; cv=none; d=relay.attacker.example; s=s1;",
            "Authentication-Results: mx.google.com; dmarc=pass header.from=example.test",
        ].joined(separator: "\r\n")
        if case .pass = AgentMailAuth.check(headers: foreignSeal, sender: "dots@example.test", accountHost: "imap.gmail.com") {
            Issue.record("a check below another server's ARC seal must not count")
        }
        // The run stops at a header from another server.
        let foreignMiddle = [
            "Authentication-Results: bimi.icloud.com; bimi=skipped",
            "Authentication-Results: relay.attacker.example; dmarc=pass header.from=example.test",
            "Authentication-Results: dkim-verifier.icloud.com; dkim=pass header.d=example.test",
        ].joined(separator: "\r\n")
        if case .pass = AgentMailAuth.check(headers: foreignMiddle, sender: "dots@example.test", accountHost: "imap.mail.me.com") {
            Issue.record("headers after another server's must not count")
        }
        let dmarcFailSpfPass = "Authentication-Results: mx.google.com; dmarc=fail header.from=example.test; spf=pass smtp.mailfrom=dots@example.test"
        if case .fail = AgentMailAuth.check(headers: dmarcFailSpfPass, sender: "dots@example.test", accountHost: "imap.gmail.com") {} else {
            Issue.record("dmarc=fail must not be bypassed by spf=pass")
        }
        if case .fail(let why) = AgentMailAuth.check(headers: "", sender: owner, ownAddress: true) {
            #expect(why == "Its email had no sender check from your mail provider.")
        } else { Issue.record("missing header must fail even for own address") }
        if case .fail(let why) = AgentMailAuth.check(headers: "", sender: "dots@example.test", ownAddress: false) {
            #expect(why == "Its email had no sender check from your mail provider.")
        } else { Issue.record("no header") }
    }

    @Test func parsesPlainQuotedHTMLAndExtendedJSONReplies() throws {
        // Plain JSON with optional detail, question and options.
        let plain = #"{"status":"needs_me","title":"Train choice","summary":"Two fast trains leave tomorrow.","detail":"08:10 arrives 10:20; 09:40 arrives 11:50.","question":"Which one should I book?","options":["08:10","09:40"]}"#
        let ev = try #require(AgentMailTransport.unsignedEvent(in: plain))
        #expect(ev.status == .needsMe && ev.title == "Train choice")
        #expect(ev.detail == "08:10 arrives 10:20; 09:40 arrives 11:50.")
        #expect(ev.question == "Which one should I book?")
        #expect(ev.options == ["08:10", "09:40"])
        #expect(ev.readableText.contains("Two fast trains leave tomorrow.")
                && ev.readableText.contains("08:10 arrives 10:20")
                && ev.readableText.contains("Which one should I book?"))

        // JSON inside a quoted reply ("> {…}").
        let quoted = """
        > {
        >   "status": "done",
        >   "summary": "It's 3:05pm in New York (EST)."
        > }
        """
        let fromQuoted = try #require(AgentMailTransport.unsignedEvent(in: quoted))
        #expect(fromQuoted.status == .done && fromQuoted.summary == "It's 3:05pm in New York (EST).")

        // JSON inside HTML with entities and curly quotes.
        let html = "<div><p>{&quot;status&quot;:&quot;done&quot;,&quot;summary&quot;:&quot;It&#39;s 3:05pm in New York (EST).&quot;}</p></div>"
        let fromHTML = try #require(AgentMailTransport.unsignedEvent(in: html))
        #expect(fromHTML.status == .done && fromHTML.summary == "It's 3:05pm in New York (EST).")

        // Signed payload accepts optional detail, question and options.
        let signed = #"{"schema_version":1,"event_id":"evt-0002","created_at":"2026-12-04T09:30:00Z","status":"needs_me","title":"Pick a slot","summary":"Two slots open.","detail":"Tuesday or Thursday.","question":"Which day?","options":["Tuesday","Thursday"]}"#
        guard case .success(let sev) = AgentMailTransport.signedEvent(Data(signed.utf8)) else {
            Issue.record("signed event with detail/question/options should succeed"); return
        }
        #expect(sev.detail == "Tuesday or Thursday." && sev.question == "Which day?" && sev.options == ["Tuesday", "Thursday"])

        // Plain-text reply (no JSON) and subject cleaning.
        let plainReply = try #require(AgentMailBody.plainEvent(from: "It is 3:05pm in New York right now."))
        #expect(plainReply.status == .done && plainReply.summary == "It is 3:05pm in New York right now.")
        #expect(AgentMailTransport.cleanSubject("Re: [Counterphase] Time in New York") == "Time in New York")
        #expect(AgentMailTransport.cleanSubject("[Counterphase] Re: Dentist booking") == "Dentist booking")
    }
}

// MARK: - Remote agents and the set-up text

@Suite struct AgentMailSetupTests {
    /// Beta test, 5 December 2026: resolving this Mac's own name (ProcessInfo.hostName, Host.current()) uses multicast
    /// DNS, which stalls the main thread and makes macOS ask for local network access on a fresh install.
    @Test func thisMacsNamesNeverTouchTheNetwork() throws {
        let names = AgentRemote.localNames(["Studio-Mac.local", "Studio-Mac"])
        #expect(names == ["localhost", "::1", "[::1]", "studio-mac", "studio-mac.local"])
        let sources = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "Sources")
        let files = try #require(FileManager.default.enumerator(at: sources, includingPropertiesForKeys: nil))
        var offenders: [String] = []
        for case let url as URL in files where url.pathExtension == "swift" {
            let text = try String(contentsOf: url, encoding: .utf8)
            if text.contains("processInfo.hostName") || text.contains("Host.current()") { offenders.append(url.lastPathComponent) }
        }
        #expect(offenders.isEmpty, "\(offenders)")
    }

    @Test func remoteDetection() throws {
        let names: Set<String> = ["studio-mac", "studio-mac.local", "localhost", "::1"]
        #expect(AgentRemote.isThisMac(URL(string: "http://127.0.0.1:8642")!, localNames: names))
        #expect(AgentRemote.isThisMac(URL(string: "http://[::1]:8642")!, localNames: names))
        #expect(AgentRemote.isThisMac(URL(string: "http://studio-mac.local:8642")!, localNames: names))
        #expect(!AgentRemote.isThisMac(URL(string: "https://hermes.example.ts.net")!, localNames: names))
        let remote = DispatchConnection(id: "hermes", name: "Hermes", baseURL: URL(string: "https://hermes.example.ts.net")!, created: MailVector.now)
        #expect(AgentRemote.isRemote(dispatch: [remote], known: .hermes, onThisMac: true, localNames: names))
        #expect(AgentRemote.isRemote(dispatch: [], known: .hermes, onThisMac: false, localNames: names), "no address, no folder here")
        #expect(!AgentRemote.isRemote(dispatch: [], known: .claudeCode, onThisMac: false, localNames: names), "a coding agent is on this Mac")
    }

    @Test func theSignedRequestHasNoSecretAndFitsTheRunsAPI() {
        let text = AgentMailSetup.request(name: "Hermes", address: owner, hermes: true, from: hermesAddress)
        #expect(text.count <= DispatchLimits.promptCharacters, "\(text.count)")
        // As Hermes really gets it, with its plus-address for mail it sends for the owner: the Runs API cuts at the
        // limit, which would lose the key lines at the end.
        let full = AgentMailSetup.request(name: "Hermes", address: "alex+counterphase@example.test", hermes: true, from: hermesAddress,
                                          correspondence: (agentID: "hermes", plusAddress: "alex+hermes@example.test"))
        #expect(full.count <= DispatchLimits.promptCharacters, "\(full.count)")
        #expect(text.hasPrefix(AgentMailSetup.title))
        #expect(text.contains("~/.hermes/skills/counterphase-updates/SKILL.md") && text.contains("himalaya"))
        #expect(text.contains("Send from \(hermesAddress)"))
        #expect(!text.contains("/Users/") && !text.contains("Library/"), "no path on this Mac")
        for secret in ["PRIVATE KEY-----", "token", "hmac", "password"] { #expect(!text.lowercased().contains(secret.lowercased())) }
        let other = AgentMailSetup.request(name: "Ops bot", address: owner, hermes: false)
        #expect(!other.contains("Send from") && !other.contains("hermes") && other.count <= DispatchLimits.promptCharacters)
    }

    @Test func aDotsRequestHasNoKey() {
        let text = AgentMailSetup.senderRequest(name: "ChatGPT dots", address: owner, from: "dots@example.test")
        #expect(text.contains("needs_me") && text.contains("[Counterphase]") && text.contains("Send from dots@example.test"))
        #expect(!text.contains("ed25519") && !text.contains("counterphase-sig") && !text.lowercased().contains("token"))
    }

    @Test func plusAddressing() {
        #expect(AgentMailSetup.address("ada@example.test", plusAddressing: true) == "ada+counterphase@example.test")
        #expect(AgentMailSetup.address("ada@example.test", plusAddressing: false) == "ada@example.test")
        #expect(AgentMailSetup.address("ada+x@example.test", plusAddressing: true) == "ada+x@example.test")
    }
}

// MARK: - Receiving

@Suite struct AgentMailReceiveTests {
    @Test func aSignedUpdateCompletesThePairingAndNeedsYou() throws {
        let h = try harness()
        try pairedHermes(h)
        let report = h.engine.receive(mail: [mail(10, text: MailVector.body())])
        #expect(report.accepted == 1 && report.filed == [10] && report.refused.isEmpty)
        #expect(PushRegistry.load(from: h.store).agents["hermes"]?.state == .allowed, "the pinned key completes the pairing")
        let row = try #require(PushStatusBook.load(from: h.store).rows.values.first { $0.owner == "hermes" })
        #expect(row.state == .needsYou && row.request == "evt-0001" && row.line == "Approve the draft")
        #expect(report.drain.posts.map(\.key) == ["hermes:evt-0001"], "the line-writer is asked for its short line")
        let pairing = try #require(EmailPairingBook.load(from: h.store).pairings["hermes"])
        #expect(pairing.lastUpdate == MailVector.now && pairing.senders == [hermesAddress], "its sending address is learned")
    }

    @Test func aReplayIsFiledButNotShownAgain() throws {
        let h = try harness()
        try pairedHermes(h)
        h.engine.receive(mail: [mail(10, text: MailVector.body())])
        let again = h.engine.receive(mail: [mail(11, text: MailVector.body())])
        #expect(again.accepted == 0 && again.duplicates == 1 && again.filed.contains(11))
        #expect(PushStatusBook.load(from: h.store).rows.count == 1)
    }

    @Test func aWrongKeyTamperedOrOldUpdateStaysOrdinaryMail() throws {
        let h = try harness()
        try h.engine.pairEmail(agent: "hermes", name: "Hermes", address: owner, account: nil, via: .copied)
        try h.engine.pinKey("hermes", publicKey: Curve25519.Signing.PrivateKey().publicKey.rawRepresentation)
        let wrong = h.engine.receive(mail: [mail(10, text: MailVector.body())])
        #expect(wrong.filed.isEmpty && wrong.refused.contains { $0.contains("signature does not match") })

        let h2 = try harness()
        try pairedHermes(h2)
        let tampered = h2.engine.receive(mail: [mail(12, text: MailVector.body(MailVector.payload.replacingOccurrences(of: "Sam", with: "Sal")))])
        #expect(tampered.filed.isEmpty && tampered.accepted == 0)

        let h3 = try harness(at: MailVector.now.addingTimeInterval(4 * 86_400))
        try pairedHermes(h3)
        let old = h3.engine.receive(mail: [mail(13, text: MailVector.body())])
        #expect(old.filed.isEmpty && old.accepted == 0 && !old.refused.isEmpty)
        #expect(EmailPairingBook.load(from: h3.store).pairings["hermes"]?.problem != nil, "a quiet note on its row")
    }

    @Test func unsignedMailAndOtherSubjectsAreLeftAlone() throws {
        let h = try harness()
        try pairedHermes(h, from: [hermesAddress])
        let unsigned = h.engine.receive(mail: [
            mail(20, text: #"{"status":"done","summary":"Backups finished"}"#),
            mail(21, subject: "Lunch on Friday?", text: MailVector.body()),
        ])
        #expect(unsigned.filed.isEmpty && unsigned.accepted == 0)
        #expect(EmailPairingBook.load(from: h.store).pairings["hermes"]?.problem == "unsigned")
    }

    @Test func aTrustedSenderNeedsAPassingProviderCheckAndAllow() throws {
        let h = try harness()
        try h.engine.pairEmail(agent: "dots", name: "ChatGPT dots", address: owner, account: nil, via: .copied, trust: .sender,
                               senders: ["dots@example.test"])
        let pass = "Authentication-Results: mx.example.test; dkim=pass header.d=example.test; dmarc=pass header.from=example.test"
        let fail = pass.replacingOccurrences(of: "=pass", with: "=fail")
        let body = #"{"status":"done","summary":"The packing list for Lisbon is in your notes."}"#
        let refused = h.engine.receive(mail: [mail(30, subject: "[Counterphase] Packing list ready", sender: "dots@example.test", text: body, headers: fail)])
        #expect(refused.filed.isEmpty && refused.accepted == 0)
        let ok = h.engine.receive(mail: [mail(31, subject: "[Counterphase] Packing list ready", sender: "dots@example.test", text: body, headers: pass)])
        #expect(ok.accepted == 1 && ok.trustedBySender == 1 && ok.filed.isEmpty, "unsigned notice stays visible until pairing approval")
        #expect(PushRegistry.load(from: h.store).agents["dots"]?.state == .pending, "its first update asks to allow it")
        let allowed = h.engine.allow("dots")
        #expect(allowed.imported == 1)
        let post = try #require(h.posts("dots").first?.post)
        #expect(post.title == "Packing list ready", "titled by its subject, never its summary")
        // After approval, subsequent unsigned notices are filed.
        let after = h.engine.receive(mail: [mail(32, subject: "[Counterphase] Packing list v2", sender: "dots@example.test", text: body, headers: pass)])
        #expect(after.accepted == 1 && after.filed == [32])
    }

    @Test func anUpdateFromTheOwnersOwnAddressIsAnAgentUpdate() throws {
        // Hermes sends from the owner's own address through Himalaya: a signed update is accepted.
        let h = try harness()
        try pairedHermes(h, from: [owner])
        let report = h.engine.receive(mail: [mail(40, sender: owner, text: MailVector.body(), own: true)])
        #expect(report.accepted == 1 && report.filed == [40])
        // An unsigned dot from the owner's own address without Authentication-Results is rejected and stays ordinary mail.
        let h2 = try harness()
        try h2.engine.pairEmail(agent: "dots", name: "ChatGPT dots", address: owner, account: nil, via: .copied, trust: .sender, senders: [owner])
        let missing = h2.engine.receive(mail: [mail(41, subject: "[Counterphase] Choose a date", sender: owner,
                                                     text: #"{"status":"needs_me","summary":"Pick a date for the vet"}"#, own: true)])
        #expect(missing.accepted == 0 && missing.filed.isEmpty && EmailPairingBook.load(from: h2.store).filed.isEmpty)
        #expect(EmailPairingBook.load(from: h2.store).pairings["dots"]?.problem == "Its email had no sender check from your mail provider.")
        // With a passing aligned provider check, it is accepted and held pending approval (stays visible until allowed).
        let spfPass = "Authentication-Results: mx.example.test; spf=pass smtp.mailfrom=\(owner)"
        let ok = h2.engine.receive(mail: [mail(42, subject: "[Counterphase] Choose a date", sender: owner,
                                               text: #"{"status":"needs_me","summary":"Pick a date for the vet"}"#, headers: spfPass, own: true)])
        #expect(ok.accepted == 1 && ok.filed.isEmpty, "unsigned notice is not filed before pairing approval")
    }

    @MainActor @Test func filedMailLeavesMailsListsAndTheHeldCue() throws {
        // The notes-to-self collision: from the owner's own address, in a lane that would show it.
        var items = MailFixtures.items
        let selfNote = MailItem(id: 900, mid: "<u900@example.test>", account: "iCloud", from: "Ada", addr: owner,
                                subject: "[Counterphase] Approve the draft", ts: Timestamp(MailFixtures.now.timeIntervalSince1970) - 60,
                                matters: true, why: "Note to self", summarised: false, tier: .new)
        let held = MailItem(id: 901, mid: "<u901@example.test>", account: "iCloud", from: "Ada", addr: owner,
                            subject: "[Counterphase] Backups finished", ts: Timestamp(MailFixtures.now.timeIntervalSince1970) - 120,
                            category: .notification, summarised: false, tier: .held)
        items += [selfNote, held]
        let m = MailViewModel(items: items, actions: PreviewMailActions(), clock: MailFixtures.clock, body: { MailFixtures.body($0) })
        #expect(m.listable(selfNote))
        m.hiddenIDs = [900, 901]
        #expect(!m.listable(selfNote) && !m.listable(held))
        #expect(!m.rows.contains { $0.id == "i:900" || $0.id == "i:901" })
        #expect(!m.heldCue.cue.ids.contains(901))
    }

    @Test func theOwnersUndoIsPutBack() throws {
        let store = try CounterphaseStore.inMemory()
        let mine = String(decoding: try JSONEncoder().encode(UndoToken.later(msgID: 5, until: 100, previous: nil)), as: UTF8.self)
        let ours = String(decoding: try JSONEncoder().encode(UndoToken.later(msgID: 900, until: 100, previous: nil)), as: UTF8.self)
        try store.setUndoToken(mine, now: 1)
        try store.setUndoToken(ours, now: 2)
        AgentMailFiling.restoreUndo(store, before: mine, ours: [900], now: 3)
        #expect(try store.undoToken() == mine)
    }

    @Test func aFailedStateCommitRollsBackFilingAndReplaySoMailIsNotArchived() throws {
        let h = try harness()
        try pairedHermes(h)
        // Simulate a failure while persisting the update's status row inside the atomic commit.
        try h.store.db.write { db in
            try db.execute(sql: """
                CREATE TRIGGER fail_status_write BEFORE INSERT ON setting
                WHEN NEW.key = 'agents.push.status'
                BEGIN SELECT RAISE(ABORT, 'simulated status write failure'); END;
                """)
        }
        let failed = h.engine.receive(mail: [mail(50, text: MailVector.body())])
        #expect(failed.drain.failure != nil)
        #expect(failed.filed.isEmpty && failed.accepted == 0)
        let bookAfterFail = EmailPairingBook.load(from: h.store)
        #expect(bookAfterFail.filed.isEmpty, "email must not be marked filed when state commit fails")
        #expect(bookAfterFail.seen.isEmpty, "replay guard must not record an uncommitted update")
        #expect(PushStatusBook.load(from: h.store).rows.isEmpty)

        // Once storage succeeds again, the next pass commits state, replay and filing together.
        try h.store.db.write { db in try db.execute(sql: "DROP TRIGGER fail_status_write") }
        let ok = h.engine.receive(mail: [mail(50, text: MailVector.body())])
        #expect(ok.drain.failure == nil && ok.accepted == 1 && ok.filed == [50])
        #expect(EmailPairingBook.load(from: h.store).filed["50"] != nil)
        #expect(!PushStatusBook.load(from: h.store).rows.isEmpty)
    }
}

// MARK: - Mapping and sending addresses

@Suite struct AgentMailMappingTests {
    private func envelope(_ status: AgentMailStatusWord, title: String? = nil, subject: String = "[Counterphase] Flight moved") -> AgentEnvelope {
        let pairing = EmailPairing(agent: "dots", name: "ChatGPT dots", address: owner, via: .copied, trust: .sender, requested: MailVector.now)
        let ev = AgentMailEvent(status: status, title: title, summary: "Your 9:40 flight now leaves at 11:05. The gate is not set yet.")
        return AgentMailNotice.envelope(ev, as: pairing, mail: mail(1, subject: subject, text: ""), now: MailVector.now)
    }

    @Test func statusWordsMapToKinds() {
        #expect(envelope(.needsMe).post?.kind == .needsInput)
        #expect(envelope(.done).post?.kind == .done)
        #expect(envelope(.fyi).post?.kind == .update)
        #expect(envelope(.fyi).post?.title == "Flight moved")
        #expect(envelope(.fyi, title: "Gate change").post?.title == "Gate change")
        // No title, no subject: a plain line, never the summary.
        let bare = envelope(.needsMe, subject: "[Counterphase]")
        #expect(bare.post?.title == "ChatGPT dots is waiting for your answer")
        #expect(bare.id.hasPrefix("mid-"), "known by its Message-ID")
    }

    @Test func sharedOrMainAddressesWarnQuietly() {
        var hermes = EmailPairing(agent: "hermes", name: "Hermes", address: owner, via: .runsAPI, senders: [hermesAddress], requested: MailVector.now)
        hermes.fingerprint = MailVector.fingerprint
        let dots = EmailPairing(agent: "dots", name: "ChatGPT dots", address: owner, via: .copied, trust: .sender,
                                senders: [hermesAddress], requested: MailVector.now)
        let all = ["hermes": hermes, "dots": dots]
        let soft = AgentMailSenders.warning(for: "hermes", in: all, main: [owner])
        #expect(soft?.line.contains("Signed, so Counterphase can still tell it apart") == true)
        let hard = AgentMailSenders.warning(for: "dots", in: all, main: [owner])
        #expect(hard?.line == "ChatGPT dots and Hermes send from the same address. Updates may be filed under the wrong agent.")
        let alone = ["dots": EmailPairing(agent: "dots", name: "ChatGPT dots", address: owner, via: .copied, trust: .sender,
                                          senders: [owner], requested: MailVector.now)]
        #expect(AgentMailSenders.warning(for: "dots", in: alone, main: [owner])?.line == "Sends from your main address.")
        let own = ["hermes": hermes]
        #expect(AgentMailSenders.warning(for: "hermes", in: own, main: [owner]) == nil, "its own address: no warning")
    }

    @Test func theSendingAddressOrdersTheKeysAndNamesTheSender() throws {
        // Two signed agents share nothing but the owner's inbox: each update goes to the key that signed it.
        let h = try harness()
        try pairedHermes(h, from: [hermesAddress])
        try h.engine.pairEmail(agent: "ops", name: "Ops bot", address: owner, account: nil, via: .copied, senders: ["ops@example.test"])
        try h.engine.pinKey("ops", publicKey: Curve25519.Signing.PrivateKey().publicKey.rawRepresentation)
        let report = h.engine.receive(mail: [mail(50, sender: "ops@example.test", text: MailVector.body())])
        #expect(report.accepted == 1)
        #expect(PushStatusBook.load(from: h.store).rows.values.first?.owner == "hermes", "the key decides, not the address")
    }
}

// MARK: - Short lines

@Suite struct AgentUpdateLineTests {
    @Test func linesAreShort() {
        let long = "Please could you approve the draft reply to the landlord about the boiler repair before Friday at noon."
        let line = AgentUpdateLine.short(long)
        #expect(line.split(separator: " ").count <= AgentUpdateLine.maxWords && !line.hasSuffix("…"), "ends on a whole word")
        #expect(AgentUpdateLine.short("Choose a date for the vet.") == "Choose a date for the vet")
        #expect(AgentUpdateLine.short("Line one\nline two with the body") == "Line one")
    }

    @Test func theFallbackIsTheTitleNeverTheBody() {
        #expect(AgentUpdateLine.fallback(title: "Flight booked.", kind: "done", agent: "Hermes") == "Flight booked")
        #expect(AgentUpdateLine.fallback(title: "", kind: "needs_input", agent: "Hermes") == "Hermes is waiting for your answer")
        #expect(AgentUpdateLine.fallback(title: "  ", kind: "reply", agent: "Hermes") == "Hermes replied")
        // The model's answer is capped the same way; an empty one keeps the fallback.
        let j = AgentPushPrompt.parse(#"{"title":"Approve the draft reply to the landlord about the boiler before Friday please now","show":"needs_you","why":"asks"}"#,
                                      fallbackTitle: "x")
        #expect((j?.title.split(separator: " ").count ?? 99) <= AgentUpdateLine.maxWords)
        #expect(AgentPushPrompt.parse(#"{"title":"","show":"done","why":""}"#, fallbackTitle: "Flight booked")?.title == "Flight booked")
    }

    @Test func theModelsLineLeadsAndRawTextNeverReachesTheBriefCard() throws {
        let h = try harness()
        try pairedHermes(h)
        h.engine.receive(mail: [mail(10, text: MailVector.body())])
        let book = PushStatusBook.load(from: h.store)
        // No model yet: the agent's own title, trimmed; its words only in the Agents tab.
        let before = try #require(book.statuses(lines: [:]).first)
        #expect(before.title == "Approve the draft" && before.lineKey == "hermes:evt-0001")
        #expect(NeedsYouCard.boxText(before, cardLine: before.detail, inBrief: true) == nil, "the summary never fills the Brief card")
        #expect(NeedsYouCard.boxText(before, cardLine: before.detail, inBrief: false) == before.question)
        // The model's line.
        let j = AgentPushJudgement(title: "Approve the draft reply to Sam", signal: .needsYou, why: "asks for approval")
        h.engine.record(j, for: "hermes:evt-0001")
        let after = try #require(PushStatusBook.load(from: h.store).statuses(lines: PushJudgements.load(from: h.store).byPost).first)
        #expect(after.title == "Approve the draft reply to Sam" && after.briefLine == after.title)
        #expect(NeedsYouCard.boxText(after, cardLine: after.detail, inBrief: true) == nil)
    }

    @Test func aPushedPostsLinkedItemCarriesTheShortLine() throws {
        var h = try PushHarness()
        h.clock = MailFixtures.now
        let raw = "Finished the quarterly garden report with every bed, every sowing date and the frost risk for each week"
        h.helper("post", "--agent", "garden-bot", "--title", raw, "--kind", "done", "--link", "https://example.org/report")
        h.engine.drain()
        h.engine.allow("garden-bot")
        func titles(_ pushed: PushJudgements) throws -> [String] {
            let b = PersonalAdmission.compute(agents: try h.store.personalAgents(), posts: h.posts("garden-bot"), items: [], series: [], mail: [:],
                                              pushed: pushed, now: MailFixtures.now, calendar: MailFixtures.clock.calendar)
            return (b.done + b.today + b.toProcess).map(\.title) + b.quiet.values.flatMap { $0.map(\.title) }
        }
        let fallback = try titles(PushJudgements.load(from: h.store))
        #expect(!fallback.isEmpty && !fallback.contains(raw), "never the raw title")
        #expect(fallback.allSatisfy { $0.split(separator: " ").count <= AgentUpdateLine.maxWords })
        let post = try #require(h.posts("garden-bot").first)
        h.engine.record(AgentPushJudgement(title: "Garden report finished", signal: .done, why: "finished"), for: "garden-bot:" + post.postID)
        #expect(try titles(PushJudgements.load(from: h.store)).contains("Garden report finished"))
    }

    @Test func pasteAgentsAddTheDotsTarget() {
        #expect(HandoverAvailability.sheetTargets(installed: [], paste: true).contains(.chatgpt))
        #expect(!HandoverAvailability.sheetTargets(installed: [], paste: false).contains(.chatgpt))
    }
}
