// Reply drafting and Send, the pure parts: candidates, gaps, the greeting and closing, who gets choices, the cache key,
// the composer's key routing (the ⌘↩ guard) and what Send requires. Synthetic data only.

import Foundation
import Testing
@testable import CounterphaseCore

@Suite struct ReplyCandidateTests {
    @Test func cleanKeepsShortLabelsAndPlainBodies() throws {
        let c = try #require(ReplyCandidates.clean(label: " Thursday works. ", stance: "ACCEPT",
                                                   body: "Hi Sam,\n\nThursday works for me.\n\nBest regards,"))
        #expect(c.label == "Thursday works" && c.stance == .accept)
        #expect(c.body == "Thursday works for me.", "the greeting and closing are stripped: they are applied on this Mac")
    }

    @Test func cleanRefusesLongLabelsLongBodiesLinksAndAddresses() {
        #expect(ReplyCandidates.clean(label: "Yes I can definitely do that", stance: "accept", body: "Yes.") == nil)
        #expect(ReplyCandidates.clean(label: "Yes", stance: "accept", body: "One. Two. Three. Four.") == nil)
        #expect(ReplyCandidates.clean(label: "Yes", stance: "accept", body: String(repeating: "a", count: 400)) == nil)
        #expect(ReplyCandidates.clean(label: "Yes", stance: "accept", body: "See https://example.com first.") == nil)
        #expect(ReplyCandidates.clean(label: "Yes", stance: "accept", body: "Write to someone@example.com.") == nil)
        #expect(ReplyCandidates.clean(label: "example.com", stance: "accept", body: "Fine.") == nil)
        #expect(ReplyCandidates.clean(label: "", stance: "accept", body: "Fine.") == nil)
    }

    @Test func unknownStanceIsNeutralAndDecodesSafely() throws {
        #expect(ReplyCandidates.clean(label: "Maybe", stance: "perhaps", body: "Maybe.")?.stance == .neutral)
        let json = Data(#"{"label":"Maybe","stance":"sideways","body":"Maybe."}"#.utf8)
        #expect(try JSONDecoder().decode(ReplyCandidate.self, from: json).stance == .neutral)
    }

    @Test func cappedDeduplicatesByLabel() {
        let a = ReplyCandidate(label: "Yes", stance: .accept, body: "Yes.")
        let b = ReplyCandidate(label: "yes", stance: .accept, body: "Yes, fine.")
        let c = ReplyCandidate(label: "No", stance: .decline, body: "No.")
        let d = ReplyCandidate(label: "Ask", stance: .ask, body: "Which day?")
        #expect(ReplyCandidates.capped([a, b, c, d]) == [a, c])
    }

    @Test func sensitiveMailLosesSpeculativeAcceptance() {
        let yes = ReplyCandidate(label: "Pay it", stance: .accept, body: "I'll pay it.")
        let ask = ReplyCandidate(label: "Ask first", stance: .ask, body: "What is it for?")
        #expect(ReplyCandidates.withoutSpeculativeAcceptance([yes, ask], sensitive: true) == [ask])
        #expect(ReplyCandidates.withoutSpeculativeAcceptance([yes, ask], sensitive: false) == [yes, ask])
        #expect(ReplyEligibility.sensitive(senderType: nil, relevance: nil, text: "Please settle the invoice"))
        #expect(ReplyEligibility.sensitive(senderType: "money", relevance: nil, text: "Hello"))
        #expect(!ReplyEligibility.sensitive(senderType: "person", relevance: "personal", text: "Dinner on Saturday?"))
    }
}

@Suite struct ReplyGapTests {
    @Test func gapsAreFoundNamedAndHinted() {
        let text = "Thursday works. Shall we say [time] at [place]?"
        #expect(ReplyGaps.labels(in: text) == ["[time]", "[place]"])
        #expect(ReplyGaps.count(in: text) == 2)
        #expect(ReplyGaps.hint("[time]") == "Fill time")
        #expect(ReplyGaps.count(in: "No gaps [\n] here") == 0, "a bracket pair across a line is not a gap")
    }

    @Test func tabWalksTheGapsAndWraps() throws {
        let text = "At [time] on [date]."
        let first = try #require(ReplyGaps.next(after: 0, in: text))
        #expect((text as NSString).substring(with: first) == "[time]")
        let second = try #require(ReplyGaps.next(after: NSMaxRange(first), in: text))
        #expect((text as NSString).substring(with: second) == "[date]")
        let wrapped = try #require(ReplyGaps.next(after: NSMaxRange(second), in: text))
        #expect(wrapped == first)
        let back = try #require(ReplyGaps.previous(before: second.location, in: text))
        #expect(back == first)
    }

    @Test func unsupportedDetailsBecomeGapsOrTheCandidateIsDropped() {
        #expect(ReplyGaps.kind(of: "19:30") == "[time]")
        #expect(ReplyGaps.kind(of: "£40.00") == "[amount]")
        #expect(ReplyGaps.kind(of: "Friday") == "[day]")
        #expect(ReplyGaps.kind(of: "Robin") == "[name]")
        #expect(ReplyGaps.replacing(["19:30"], in: "See you at 19:30.") == "See you at [time].")
        #expect(ReplyGaps.replacing(["20:00"], in: "See you then.") == nil)
    }
}

@Suite struct ReplyFrameTests {
    @Test func defaultFrameWrapsTheBody() {
        let frame = ReplyFrame()
        #expect(frame.apply(body: "Thursday works.", firstName: "Sam") == "Hi Sam,\n\nThursday works.\n\nBest regards,")
        #expect(frame.apply(body: "Thursday works.", firstName: nil) == "Hi,\n\nThursday works.\n\nBest regards,")
        #expect(frame.apply(body: " Thursday works. ", firstName: "Sam", omit: true) == "Thursday works.")
    }

    @Test func customFrameAndRevisionChangeTheCacheKey() {
        let mine = ReplyFrame(greeting: "Hello {first}!", closing: "Cheers,")
        #expect(mine.apply(body: "Yes.", firstName: "Lee") == "Hello Lee!\n\nYes.\n\nCheers,")
        #expect(mine.revision != ReplyFrame().revision)
        #expect(ReplyFrame().localised(to: "fr").greeting == "Bonjour {first},")
        #expect(mine.localised(to: "fr") == mine, "a frame the reader set is never translated")
    }

    @Test func firstNamesOnlyForPeople() {
        #expect(ReplyFrame.firstName("Sam Lee") == "Sam")
        #expect(ReplyFrame.firstName("Lee, Sam") == "Sam")
        #expect(ReplyFrame.firstName("noreply@example.com") == nil)
        #expect(ReplyFrame.firstName("J") == nil)
    }

    @Test func sameDayExchangeOmitsTheFrame() {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(identifier: "UTC")!
        let now = Date(timeIntervalSince1970: 1_796_220_000)
        #expect(ReplyFrame.omits(previousMessage: now.addingTimeInterval(-3600), now: now, calendar: cal))
        #expect(!ReplyFrame.omits(previousMessage: now.addingTimeInterval(-86_400 * 2), now: now, calendar: cal))
        #expect(!ReplyFrame.omits(previousMessage: nil, now: now, calendar: cal))
    }

    @Test func stripRemovesAModelsGreetingAndClosing() {
        #expect(ReplyFrame.strip("Good morning Sam,\n\nYes, that works.\n\nKind regards,") == "Yes, that works.")
        #expect(ReplyFrame.strip("Bonjour Claire,\nOui, jeudi me va.\nCordialement,") == "Oui, jeudi me va.")
        #expect(ReplyFrame.strip("Thanks") == "Thanks", "a one-word reply is not stripped to nothing")
    }
}

@Suite struct ReplyEligibilityTests {
    @Test func onlyPeopleGetCandidates() {
        #expect(ReplyEligibility.wantsCandidates(kind: .people, category: .other, isService: false, isList: false))
        #expect(!ReplyEligibility.wantsCandidates(kind: .people, category: .other, isService: true, isList: false))
        #expect(!ReplyEligibility.wantsCandidates(kind: .people, category: .other, isService: false, isList: true))
        #expect(!ReplyEligibility.wantsCandidates(kind: .content, category: .other, isService: false, isList: false))
    }

    @Test func questionsGetChoicesNotesGetThanksAutomatedGetNothing() {
        let person = { (ask: String?, text: String) in
            ReplyEligibility.offer(kind: .people, category: .other, isService: false, isList: false, ask: ask, text: text)
        }
        #expect(person("reply", "Dinner?") == .choices)
        #expect(person(nil, "Let me know which day works") == .choices, "a request without a question mark still counts")
        #expect(person("none", "Lovely to see you yesterday.") == .quickNote)
        #expect(person("none", "> Are you free?\nGreat, see you.") == .quickNote, "quoted questions do not count")
        #expect(ReplyEligibility.offer(kind: .people, category: .other, isService: true, isList: false, ask: "reply", text: "?") == .none)
        #expect(QuickReplies.templates.map(\.label) == ["Thanks", "Got it"])
    }
}

@Suite struct ReplyCacheKeyTests {
    func key(recipients: [String] = ["a@example.com"], intent: String = "choice:Thursday", latest: String = "m1@example.com",
             style: String = ReplyFrame().revision) -> ReplyCacheKey {
        ReplyCacheKey(account: "acct", latestMessage: latest, recipients: recipients, intent: intent, promptVersion: "v3/m",
                      model: "v3/m", styleRevision: style)
    }

    @Test func sameInputsHitDifferentOnesMiss() {
        #expect(key(recipients: ["B@example.com", "a@example.com"]) == key(recipients: ["a@example.com", "b@example.com"]))
        #expect(key(intent: " Choice:Thursday ") == key())
        #expect(key(latest: "m2@example.com") != key(), "a new message invalidates")
        #expect(key(recipients: ["a@example.com", "c@example.com"]) != key(), "Reply all invalidates")
        #expect(key(intent: "choice:Friday") != key())
        #expect(key(style: ReplyFrame(greeting: "Hey {first},").revision) != key(), "a new greeting invalidates")
    }
}

@Suite struct ComposeKeyRoutingTests {
    @Test func tabAcceptsTheGhostOrWalksGaps() {
        #expect(ComposeKeys.route(.tab, ComposeKeyState(bodyEmpty: true, hasGhost: true)) == .acceptGhost)
        #expect(ComposeKeys.route(.tab, ComposeKeyState(bodyEmpty: false, hasGaps: true)) == .nextGap)
        #expect(ComposeKeys.route(.shiftTab, ComposeKeyState(bodyEmpty: false, hasGaps: true)) == .previousGap)
        #expect(ComposeKeys.route(.tab, ComposeKeyState(bodyEmpty: false)) == .pass, "a plain Tab is the editor's")
    }

    @Test func rightArrowAcceptsOnlyOnAnEmptyBody() {
        #expect(ComposeKeys.route(.right, ComposeKeyState(bodyEmpty: true, hasGhost: true)) == .acceptGhost)
        #expect(ComposeKeys.route(.right, ComposeKeyState(bodyEmpty: false, hasGhost: true)) == .pass)
        #expect(ComposeKeys.route(.right, ComposeKeyState(bodyEmpty: true)) == .pass)
    }

    @Test func commandReturnOnAGhostOnlyAccepts() {
        let seen = ComposeKeyState(bodyEmpty: true, hasGhost: true, ghostFullyVisible: true, canSend: true)
        #expect(ComposeKeys.route(.commandReturn, seen) == .acceptGhost, "⌘↩ on a proposal never sends it")
        var unseen = seen
        unseen.ghostFullyVisible = false
        if case .explain = ComposeKeys.route(.commandReturn, unseen) {} else { Issue.record("unseen text must not be accepted") }
        #expect(ComposeKeys.route(.commandReturn, ComposeKeyState(bodyEmpty: false, canSend: true)) == .send)
        #expect(ComposeKeys.route(.commandReturn, ComposeKeyState(bodyEmpty: false, canSend: false)) == .save)
        if case .explain = ComposeKeys.route(.commandReturn, ComposeKeyState(bodyEmpty: true, canSend: true)) {} else {
            Issue.record("an empty body neither sends nor saves")
        }
    }

    @Test func commandShiftReturnGuardsGhostAndRoutesSendAndArchive() {
        let seen = ComposeKeyState(bodyEmpty: true, hasGhost: true, ghostFullyVisible: true, canSend: true, canArchive: true)
        #expect(ComposeKeys.route(.commandShiftReturn, seen) == .acceptGhost, "⇧⌘↩ on a proposal never sends it")
        var unseen = seen
        unseen.ghostFullyVisible = false
        if case .explain = ComposeKeys.route(.commandShiftReturn, unseen) {} else { Issue.record("unseen text must not be accepted") }
        #expect(ComposeKeys.route(.commandShiftReturn, ComposeKeyState(bodyEmpty: false, canSend: true, canArchive: true)) == .sendAndArchive)
        if case .explain = ComposeKeys.route(.commandShiftReturn, ComposeKeyState(bodyEmpty: false, canSend: true, canArchive: false)) {} else {
            Issue.record("cannot archive mail already out of the inbox")
        }
        if case .explain = ComposeKeys.route(.commandShiftReturn, ComposeKeyState(bodyEmpty: false, canSend: false, canArchive: true)) {} else {
            Issue.record("cannot send and archive without a send route")
        }
        if case .explain = ComposeKeys.route(.commandShiftReturn, ComposeKeyState(bodyEmpty: true, canSend: true, canArchive: true)) {} else {
            Issue.record("an empty body cannot send and archive")
        }
    }

    @Test func digitsPickChoicesOnlyWhileTheBodyIsEmpty() {
        #expect(ComposeKeys.route(.digit(2), ComposeKeyState(bodyEmpty: true, choices: 3)) == .pickChoice(2))
        #expect(ComposeKeys.route(.digit(4), ComposeKeyState(bodyEmpty: true, choices: 3)) == .pass)
        #expect(ComposeKeys.route(.digit(1), ComposeKeyState(bodyEmpty: false, choices: 3)) == .pass, "once there is text, 1 types 1")
    }

    @Test func escapeCommandJAndCommandS() {
        #expect(ComposeKeys.route(.escape, ComposeKeyState(bodyEmpty: true, hasGhost: true)) == .dismissGhost)
        #expect(ComposeKeys.route(.escape, ComposeKeyState(bodyEmpty: false)) == .cancel)
        #expect(ComposeKeys.route(.commandJ, ComposeKeyState(bodyEmpty: false)) == .writeItOut)
        #expect(ComposeKeys.route(.commandS, ComposeKeyState(bodyEmpty: false, canSend: true)) == .save)
    }
}

@Suite struct SendReadinessTests {
    @Test func sendNeedsRecipientsABodyAndNoGaps() {
        #expect(SendReadiness.check(to: ["sam@example.com"], cc: [], bcc: [], body: "Thursday works.") == nil)
        #expect(SendReadiness.check(to: [], cc: [], bcc: [], body: "Hi") == .noRecipients)
        #expect(SendReadiness.check(to: ["sam@example"], cc: [], bcc: [], body: "Hi") == .invalidAddress("sam@example"))
        #expect(SendReadiness.check(to: ["sam@example.com"], cc: ["x <y>"], bcc: [], body: "Hi") == .invalidAddress("x <y>"))
        #expect(SendReadiness.check(to: ["sam@example.com"], cc: [], bcc: [], body: "  \n ") == .emptyBody)
        #expect(SendReadiness.check(to: ["sam@example.com"], cc: [], bcc: [], body: "At [time].") == .gaps(["[time]"]))
        #expect(SendReadiness.check(to: ["sam@example.com"], cc: [], bcc: [], body: "Hi", canRoute: false) == .noRoute)
        #expect(SendBlocker.gaps(["[time]"]).message == "Fill [time] first")
    }

    @Test func undoDelayChoices() {
        #expect(UndoSendDelay.choices == [0, 3, 5, 10, 20, 30] && UndoSendDelay.defaultSeconds == 5)
        #expect(UndoSendDelay.clamp(20) == 20 && UndoSendDelay.clamp(0) == 0 && UndoSendDelay.clamp(7) == 5 && UndoSendDelay.clamp(-1) == 5)
        #expect(UndoSendDelay.label(0) == "Send immediately" && UndoSendDelay.label(3) == "3 seconds")
        #expect(UndoSendDelay.seconds(fromLabel: "Send immediately") == 0 && UndoSendDelay.seconds(fromLabel: "10 seconds") == 10)
    }
}
