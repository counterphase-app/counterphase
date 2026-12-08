// R2-B: link candidates, platform pointers, sign-in codes, summary schema v3 and the why line, smart actions.
// Every mail here is invented; domains are example.* or made-up names.

import Testing
import Foundation
import GRDB
import CounterphaseStore
@testable import CounterphaseModels

private let sender = "cases@harbourline.example.org"

private func html(_ body: String) -> String { "<html><body>\(body)</body></html>" }

// MARK: Link candidates

@Suite struct LinkCandidateTests {
    @Test func httpsOnlyAndNoPunycodeOrIPHosts() {
        let set = LinkExtractor.links(html: html("""
            <a href="http://harbourline.example.org/case">View case (http)</a>
            <a href="https://xn--hrbourline-r2a.example.co.uk/case">View case (punycode)</a>
            <a href="https://192.0.2.4/case">View case (IP)</a>
            <a href="https://user@harbourline.example.org/case">View case (user info)</a>
            <a href="https://portal.harbourline.example.org/case/77">View your case</a>
            """), text: nil, senderAddress: sender)
        #expect(set.candidates.map(\.host) == ["portal.harbourline.example.org"])
        #expect(LinkExtractor.safeURL("https://exаmple.com/") == nil, "a Cyrillic 'а' is not a plain host")
    }

    @Test func unsubscribePreferencesSocialImagesAndFooterAreDropped() {
        let set = LinkExtractor.links(html: html("""
            <p>Your statement is ready. <a href="https://bank.example.com/statements">View statement</a></p>
            <a href="https://bank.example.com/x"><img src="cid:logo"></a>
            <a href="https://www.facebook.com/examplebank">Follow us</a>
            <a href="https://bank.example.com/brochure.pdf.png">Brochure</a>
            <p>\(String(repeating: "Filler text. ", count: 60))</p>
            <p>You are receiving this because you have an account. <a href="https://bank.example.com/help">Help</a>
            <a href="https://bank.example.com/u?id=1">Unsubscribe</a> <a href="https://bank.example.com/prefs">Email preferences</a></p>
            """), text: nil, senderAddress: "notices@bank.example.com")
        #expect(set.candidates.map(\.anchor) == ["View statement"])
        #expect(set.dropped >= 5)
    }

    @Test func trackingRedirectsAreUnwrappedOnlyFromTheQueryString() {
        let inner = "https://shop.example.org/orders/12"
        let enc = inner.addingPercentEncoding(withAllowedCharacters: .alphanumerics)!
        let set = LinkExtractor.links(html: html("""
            <a href="https://click.mailer.example.net/ls/click?upn=\(String(repeating: "Zx9", count: 40))">Track your parcel</a>
            <a href="https://links.mailer.example.net/c?url=\(enc)">View order</a>
            """), text: nil, senderAddress: "orders@shop.example.org")
        let order = set.candidates.first { $0.anchor == "View order" }
        #expect(order?.url.absoluteString == inner && order?.unwrapped == true && order?.matchesSender == true)
        #expect(set.tracked.map(\.anchor) == ["Track your parcel"], "an opaque redirect stays tracked, for the overflow only")
        #expect(!set.candidates.contains { $0.tracked })
        #expect(set.siteRoot?.absoluteString == "https://example.org/")
    }

    @Test func theSendersRegistrableDomainRanksFirst() {
        let set = LinkExtractor.links(html: html("""
            <a href="https://partner.example.net/offer">See the offer</a>
            <a href="https://portal.harbourline.example.org/case/77">View your case</a>
            """), text: nil, senderAddress: sender)
        #expect(set.candidates.first?.host == "portal.harbourline.example.org")
        #expect(set.candidates.first?.matchesSender == true)
        #expect(RegistrableDomain.of(host: "portal.harbourline.co.uk") == "harbourline.co.uk")
        #expect(RegistrableDomain.of(address: "Team <team@mail.example.com>") == "example.com")
    }

    @Test func plainTextURLsUseTheWordsBeforeThem() {
        let set = LinkExtractor.links(html: nil, text: "Hello,\nView your case: https://portal.harbourline.example.org/c/9.\nThanks",
                                      senderAddress: sender)
        #expect(set.candidates.first?.anchor == "View your case")
        #expect(set.candidates.first?.url.absoluteString == "https://portal.harbourline.example.org/c/9")
    }

    @Test func freeMailSendersHaveNoSiteRoot() {
        #expect(LinkExtractor.links(html: nil, text: "hi", senderAddress: "@gmail.com").siteRoot == nil)
    }
}

// MARK: Platform pointers

@Suite struct PlatformPointerTests {
    static let caseHTML = html("""
        <p>Dear client,</p><p>Your remortgage case has a new update on the Harbourline portal.</p>
        <p><a href="https://portal.harbourline.example.org/case/77">View your case</a></p>
        """)
    static let caseText = "Dear client,\nYour remortgage case has a new update on the Harbourline portal.\nView your case\n\nKind regards\nHarbourline Conveyancing\nRegistered in England, number 000000. Authorised and regulated by an invented body."

    @Test func aShortMailWithOneVerbLinkIsAPointer() throws {
        let links = LinkExtractor.links(html: Self.caseHTML, text: Self.caseText, senderAddress: sender)
        let p = try #require(PlatformPointers.detect(subject: "Case update", text: Self.caseText, links: links))
        #expect(p.kind == .caseUpdate && p.label == "View case" && p.link.host == "portal.harbourline.example.org")
    }

    @Test func aLongMailOrAQuestionIsNotAPointer() {
        let links = LinkExtractor.links(html: Self.caseHTML, text: Self.caseText, senderAddress: sender)
        let long = "Dear client,\n" + String(repeating: "More detail about the case. ", count: 15) + "\nView your case\n\nKind regards"
        #expect(PlatformPointers.detect(subject: "Case update", text: long, links: links) == nil)
        // The signature and legal footer do not count towards the length.
        #expect(PlatformPointers.detect(subject: "Case update", text: Self.caseText + String(repeating: " Legal text.", count: 80),
                                        links: links) != nil)
        #expect(PlatformPointers.detect(subject: "Case update", text: "Could you send your payslips? View your case", links: links) == nil)
    }

    @Test func twoVerbLinksAreNotADominantLink() {
        let links = LinkExtractor.links(html: html("""
            <a href="https://a.harbourline.example.org/1">View your case</a> <a href="https://a.harbourline.example.org/2">Track documents</a>
            """), text: nil, senderAddress: sender)
        #expect(PlatformPointers.detect(subject: "Update", text: "There is an update.", links: links) == nil)
    }

    @Test func aTrackedPointerFallsBackToTheSiteRoot() throws {
        let links = LinkExtractor.links(html: html("""
            <a href="https://click.harbourline-mail.example.net/ls/click?upn=\(String(repeating: "Qq7", count: 40))">View your case</a>
            """), text: nil, senderAddress: sender)
        let p = try #require(PlatformPointers.detect(subject: "Case update", text: "Your case has a new update. View your case", links: links))
        #expect(p.link.url.absoluteString == "https://example.org/")
        #expect(p.label.hasPrefix("Open ") && p.tracked != nil)
    }

    @Test func parcelAndBookingKinds() throws {
        let parcel = LinkExtractor.links(html: html(#"<a href="https://shop.example.org/track/5">Track your parcel</a>"#), text: nil,
                                         senderAddress: "orders@shop.example.org")
        #expect(PlatformPointers.detect(subject: "Dispatched", text: "Your parcel is on its way.", links: parcel)?.label == "Track parcel")
        let booking = LinkExtractor.links(html: html(#"<a href="https://stay.example.org/b/5">Manage booking</a>"#), text: nil,
                                          senderAddress: "hello@stay.example.org")
        #expect(PlatformPointers.detect(subject: "Your booking", text: "Your booking is confirmed.", links: booking)?.label == "View booking")
    }
}

// MARK: Sign-in codes

@Suite struct SignInCodeTests {
    @Test func codesNearCodeWordsAreFound() {
        #expect(SignInCodes.detect(subject: "Your code", text: "Your sign-in code is 482913, valid for 10 minutes.", sent: 0)?.code == "482913")
        #expect(SignInCodes.detect(subject: "482 913 is your verification code", text: "", sent: 0)?.code == "482913")
        #expect(SignInCodes.detect(subject: "Login", text: "Use 7311 to log in.", sent: 0)?.code == "7311")
    }

    @Test func numbersThatAreNotCodesAreIgnored() {
        #expect(SignInCodes.detect(subject: "Receipt", text: "Order 55512 total £1234 paid.", sent: 0) == nil)
        #expect(SignInCodes.detect(subject: "Hello", text: "Your code of conduct for 2026 is attached.", sent: 0) == nil)
        #expect(SignInCodes.detect(subject: "Delivery", text: "Postcode 80331 confirmed.", sent: 0) == nil)
        #expect(SignInCodes.detect(subject: "Offer", text: "Use discount code 202612 today.", sent: 0) == nil)
        #expect(SignInCodes.detect(subject: "Re: Bike rack fitting", text: "Please confirm your booking, call us on 020 8293 6057.", sent: 0) == nil)
        #expect(SignInCodes.detect(subject: "Bike rack fitting", text: "Please confirm your booking, product code 6057.", sent: 0) == nil)
    }

    @Test func freshnessIsFifteenMinutes() {
        let c = SignInCode(code: "482913", sent: 1000)
        #expect(c.isFresh(now: 1060) && c.why(now: 1060) == "Sign-in you started 1 min ago")
        #expect(!c.isFresh(now: 1000 + 15 * 60))
    }

    @Test func codesNeverReachTheModel() {
        let input = SummaryInput(messageID: 1, fromName: "Example Bank", fromAddr: "no-reply@bank.example.com",
                                 subject: "Your verification code is 482913", ts: 1_796_117_400,
                                 text: "Your sign-in code is 482913, valid for 10 minutes. Do not share it.")
        let prompt = SummaryPrompt.user(input, timeZone: TimeZone(identifier: "UTC")!)
        #expect(!prompt.contains("482913"))
        #expect(prompt.contains("[code]"))
        #expect(SignInCodes.redact("Use 7311 to log in. Meeting at 2026.") == "Use [code] to log in. Meeting at 2026.")
    }
}

// MARK: Summary v3

@Suite struct SummaryV3Tests {
    @Test func aV2RowDecodesWithItsSummaryAsTheGist() throws {
        let v2 = #"{"summary":"Dinner on Saturday.","sender_type":"person","relevance":"family","needs":"reply","action":"Answer","topics":["dinner"],"commercial":false,"retried":false,"dropped":0,"fallback":false,"refused":false}"#
        let s = try JSONDecoder().decode(MailSummary.self, from: Data(v2.utf8))
        #expect(s.schema == 2 && s.gist == "Dinner on Saturday." && s.ask == "reply" && s.topic.isEmpty && s.linkIndex == nil)
        // Re-encoding a v2 row keeps the prototype's shape.
        let again = String(decoding: try JSONEncoder().encode(s), as: UTF8.self)
        #expect(!again.contains("gist"))
    }

    @Test func aV3AnswerParsesAndRoundTrips() throws {
        let json = #"{"who":"a conveyancer","sender_type":"service","gist":"Your remortgage case has a new update.","topic":"your remortgage","ask":"check","ask_text":"check the case","content_location":"behind_link","link_index":0,"deadline":"","relevance":"money","topics":["mortgage"],"commercial":false}"#
        let (s, _) = try SummaryOutput.parse(json)
        #expect(s.schema == 3 && s.senderType == "service" && s.topic == "your remortgage" && s.askText == "check the case")
        #expect(s.needs == "none" && s.summary == s.gist && s.contentLocation == "behind_link" && s.linkIndex == 0 && s.deadline == nil)
        let back = try JSONDecoder().decode(MailSummary.self, from: try JSONEncoder().encode(s))
        #expect(back == s)
    }

    @Test func badLabelsFallBack() throws {
        let json = #"{"gist":"x","sender_type":"alien","ask":"dance","content_location":"moon","link_index":-1,"deadline":"soon","relevance":"none","topics":[],"commercial":false}"#
        let (s, _) = try SummaryOutput.parse(json)
        #expect(s.senderType == "other" && s.ask == "none" && s.contentLocation == "in_mail" && s.linkIndex == nil && s.deadline == nil)
    }

    @Test func deadlinesMustBeNamedInTheMail() {
        let utc = TimeZone(identifier: "UTC")!
        let sent = 1_796_117_400   // Tuesday 1 December 2026
        #expect(SummaryOutput.deadlineSupported("2026-12-04", text: "Please send them by Friday.", sent: sent, timeZone: utc))
        #expect(SummaryOutput.deadlineSupported("2026-12-04", text: "Due on 4 December.", sent: sent, timeZone: utc))
        #expect(!SummaryOutput.deadlineSupported("2026-12-04", text: "Please send them soon.", sent: sent, timeZone: utc))
        #expect(!SummaryOutput.deadlineSupported("2019-12-04", text: "By the 4th.", sent: sent, timeZone: utc))
        // Multilingual weekdays and relative terms (FR/DE/ES/IT).
        #expect(SummaryOutput.deadlineSupported("2026-12-04", text: "Merci de répondre avant vendredi.", sent: sent, timeZone: utc))
        #expect(SummaryOutput.deadlineSupported("2026-12-02", text: "À envoyer demain matin.", sent: sent, timeZone: utc))
        #expect(SummaryOutput.deadlineSupported("2026-12-08", text: "On se voit la semaine prochaine.", sent: sent, timeZone: utc))
        #expect(SummaryOutput.deadlineSupported("2026-12-04", text: "Bitte bis Freitag bestätigen.", sent: sent, timeZone: utc))
        #expect(SummaryOutput.deadlineSupported("2026-12-02", text: "Antwort bis morgen.", sent: sent, timeZone: utc))
        #expect(SummaryOutput.deadlineSupported("2026-12-08", text: "Frist ist nächste Woche.", sent: sent, timeZone: utc))
        #expect(SummaryOutput.deadlineSupported("2026-12-02", text: "Por favor confirma mañana.", sent: sent, timeZone: utc))
        #expect(SummaryOutput.deadlineSupported("2026-12-02", text: "Rispondi entro domani.", sent: sent, timeZone: utc))
    }

    @Test func summariesAreKeyedByModelAndV2RowsStayReadable() throws {
        let db = try CounterphaseSchema.open()
        try db.write { db in
            for id in 1...3 { try db.execute(sql: "INSERT INTO message(id, mid, account, ts) VALUES (?, ?, 'test', 0)", arguments: [id, "m\(id)"]) }
        }
        let store = SummaryStore(db)
        try store.save(MailSummary(summary: "Old v2 text."), messageID: 1, version: "v2", model: "old", ms: 1, now: 1)
        try store.save(MailSummary(summary: "A says.", schema: 3), messageID: 2, model: "model-a", ms: 1, now: 2)
        try store.save(MailSummary(summary: "B says.", schema: 3), messageID: 2, model: "model-b", ms: 1, now: 3)
        #expect(try store.summary(messageID: 2, model: "model-a")?.gist == "A says.")
        #expect(try store.best(messageID: 2, model: "model-a")?.gist == "A says.", "switching back to a model is instant")
        #expect(try store.best(messageID: 2, model: "model-c")?.gist == "B says.", "another model's row shows meanwhile")
        #expect(try store.best(messageID: 1, model: "model-a")?.gist == "Old v2 text.")
        let all = try store.all(model: "model-a")
        #expect(all[1]?.schema == 2 && all[2]?.gist == "A says." && all[3] == nil)
        #expect(try store.done(model: "model-b") == [2])
    }
}

// MARK: Why line

@Suite struct WhyLineTests {
    let utc = TimeZone(identifier: "UTC")!
    let now = 1_796_117_400   // Tuesday 1 December 2026, 10:10 UTC

    func v3(topic: String, ask: String, askText: String, deadline: String? = nil) -> MailSummary {
        MailSummary(summary: "g", schema: 3, gist: "g", topic: topic, ask: ask, askText: askText, deadline: deadline)
    }

    @Test func aboutTopicAndAsk() {
        #expect(WhyLine.compose(core: "Asks you to act", summary: v3(topic: "your remortgage", ask: "check", askText: "check the case"),
                                history: [:], code: nil, now: now, timeZone: utc) == "About your remortgage · check the case")
        #expect(WhyLine.compose(core: "Waiting for your reply", summary: v3(topic: "your mortgage", ask: "reply", askText: "",
                                                                         deadline: "2026-12-04"),
                                history: ["reply_rate": 0.5], code: nil, now: now, timeZone: utc)
                == "About your mortgage · waiting for your reply · due Fri · you usually reply")
    }

    @Test func atMostOneHistorySuffix() {
        let why = WhyLine.compose(core: "", summary: v3(topic: "the school trip", ask: "none", askText: ""),
                                  history: ["thread_mine": 1, "reply_rate": 0.9, "wrote_before": 1], code: nil, now: now, timeZone: utc)
        #expect(why == "About the school trip · your conversation")
    }

    @Test func senderTypeAloneIsOmitted() {
        #expect(WhyLine.compose(core: WhyLine.senderTypeOnly, summary: nil, history: [:], code: nil, now: now) == "")
        #expect(WhyLine.compose(core: WhyLine.senderTypeOnly, summary: nil, history: ["wrote_before": 1], code: nil, now: now)
                == "You write to them")
    }

    @Test func theReadersOwnReasonsStand() {
        #expect(WhyLine.compose(core: "Pinned", summary: v3(topic: "x", ask: "reply", askText: ""), history: [:], code: nil, now: now) == "Pinned")
        #expect(WhyLine.compose(core: "Family · school", summary: nil, history: [:], code: nil, now: now) == "Family · school")
    }

    @Test func aFreshCodeSaysWhenTheSignInStarted() {
        #expect(WhyLine.compose(core: "", summary: nil, history: [:], code: SignInCode(code: "482913", sent: now - 60), now: now)
                == "Sign-in you started 1 min ago")
    }

    @Test func trustLines() {
        #expect(TrustLine.line(domain: "harbourline.co.uk", earlier: 3) == "Sender matches earlier mail from harbourline")
        #expect(TrustLine.line(domain: "harbourline.co.uk", earlier: 0) == "First mail from this domain: check before signing in")
        #expect(TrustLine.line(domain: "gmail.com", earlier: 0) == nil)
        #expect(TrustLine.applies(senderType: "money", subject: "Hello", text: "", pointer: nil))
        #expect(!TrustLine.applies(senderType: "writer", subject: "This week in gardening", text: "Tomatoes.", pointer: nil))
    }
}

// MARK: Smart actions

@Suite struct SmartActionChoiceTests {
    let now = 1_796_117_400

    @Test func aFreshCodeOffersCopy() {
        let f = SmartActionRules.findings(SmartContext(subject: "Your code", text: "Your sign-in code is 482913.", sent: now - 60, now: now))
        #expect(f.actions.primary?.kind == .copyCode("482913") && f.actions.primary?.title == "Copy 482913")
        let stale = SmartActionRules.findings(SmartContext(subject: "Your code", text: "Your sign-in code is 482913.", sent: now - 3600, now: now))
        #expect(stale.actions.primary == nil && stale.code != nil)
    }

    @Test func aPointerOffersViewCaseWithCopyLink() throws {
        let links = LinkExtractor.links(html: PlatformPointerTests.caseHTML, text: PlatformPointerTests.caseText, senderAddress: sender)
        let f = SmartActionRules.findings(SmartContext(subject: "Case update", text: PlatformPointerTests.caseText, sent: now, now: now,
                                                       category: "notification", links: links))
        let p = try #require(f.actions.primary)
        #expect(p.title == "View case" && p.destination == "portal.harbourline.example.org" && p.callsOut)
        #expect(p.consentKey == "web:portal.harbourline.example.org" && p.logName == "smart:open-link")
        #expect(f.actions.overflow.map(\.title) == ["Copy link"])
    }

    @Test func aNewsletterOffersReadThenSaveListenAndTheArticle() {
        let links = LinkExtractor.links(html: html(#"<p>This week: soil.</p><a href="https://garden.example.org/p/soil">Read online</a>"#),
                                        text: nil, senderAddress: "letters@garden.example.org")
        let f = SmartActionRules.findings(SmartContext(subject: "Soil", text: String(repeating: "Soil matters a great deal. ", count: 40),
                                                       sent: now, now: now, category: "newsletter", isList: true, links: links))
        #expect(f.actions.primary?.kind == .read)
        #expect(f.actions.overflow.map(\.title) == ["Summarise", "Save as Markdown", "Listen", "Hand to agent…", "Open article"])
        #expect(f.actions.overflow.last?.destination == "garden.example.org")
    }

    @Test func invitationsAndDeadlines() {
        let ics = SmartActionRules.findings(SmartContext(subject: "Invitation", text: "Parents' evening.", sent: now, now: now,
                                                         attachments: ["invite.ics"]))
        #expect(ics.actions.primary?.kind == .addToCalendar && ics.actions.primary?.destination == "Calendar")
        let due = SmartActionRules.findings(SmartContext(subject: "Payslips", text: "Please send them by Friday.", sent: now, now: now,
                                                         summary: MailSummary(summary: "g", schema: 3, deadline: "2026-12-04")))
        #expect(due.actions.primary?.kind == .remindMe("2026-12-04"))
    }

    @Test func foreignMailOffersTranslate() {
        let text = "Bonjour, nous vous écrivons pour confirmer le rendez-vous de jeudi prochain à la mairie. Merci de bien vouloir apporter vos documents d'identité et le formulaire signé."
        let lang = LanguageCheck.foreign(text, favourites: ["en"])
        #expect(lang?.hasPrefix("fr") == true)
        #expect(LanguageCheck.foreign(text, favourites: ["en", "fr"]) == nil)
        let f = SmartActionRules.findings(SmartContext(subject: "Rendez-vous", text: text, sent: now, now: now, foreignLanguage: lang))
        #expect(f.actions.primary?.title == "Translate" && f.actions.primary?.destination == nil)
    }

    @Test func theModelsBehindLinkPickIsUsedWhenNoRuleFires() {
        let links = LinkExtractor.links(html: html(#"<a href="https://club.example.org/notice/3">Open notice</a><a href="https://club.example.org/kit">See the kit list</a>"#),
                                        text: nil, senderAddress: "secretary@club.example.org")
        let s = MailSummary(summary: "g", schema: 3, contentLocation: "behind_link", linkIndex: 1)
        let f = SmartActionRules.findings(SmartContext(subject: "Notice", text: "A new notice is up.", sent: now, now: now, links: links, summary: s))
        #expect(f.actions.primary?.destination == "club.example.org")
        if case .openLink(let url) = f.actions.primary?.kind { #expect(url == links.candidates[1].url) } else { Issue.record("not a link") }
    }

    /// A long, footer-heavy case update whose only link is the sender's own click tracker, shown as a bare URL, and a
    /// summary that says "behind a link" without an index: View case on the sender's tracked link, never a charity link.
    @Test func aFirstPartyTrackerIsOfferedWhenTheModelSaysBehindLink() {
        let footer = (1...80).map { "word\($0)" }.joined(separator: " ")
        let body = #"<p>Your remortgage progress has been updated. Please click the link below.</p>"#
            + #"<a href="https://tracker.harbour.example.net/ABCDEF123">https://tracker.harbour.example.net/ABCDEF123</a>"#
            + "<p>\(footer)</p>" + #"<a href="https://charity.example.org/">Support our charity</a>"#
        let links = LinkExtractor.links(html: html(body), text: nil, senderAddress: "cases@harbour.example.net")
        let s = MailSummary(summary: "g", schema: 3, contentLocation: "behind_link", linkIndex: nil)
        let f = SmartActionRules.findings(SmartContext(subject: "Your remortgage transaction", text: "Your remortgage progress has been updated. " + footer,
                                                       sent: now, now: now, links: links, summary: s))
        #expect(f.actions.primary?.title == "View case")
        if case .openLink(let url) = f.actions.primary?.kind { #expect(url.host == "tracker.harbour.example.net") } else { Issue.record("not a link") }
    }

    @Test func nothingFiresOnAnOrdinaryNote() {
        let f = SmartActionRules.findings(SmartContext(subject: "Lunch?", text: "Shall we have lunch on Thursday? Sam", sent: now, now: now))
        #expect(f.actions.isEmpty)
    }

    @Test func summaryInMailSuppressesPlatformPointerAndWriterIsNewsletter() {
        let links = LinkExtractor.links(html: PlatformPointerTests.caseHTML, text: PlatformPointerTests.caseText, senderAddress: sender)
        let inMail = MailSummary(summary: "All details are in the email.", schema: 3, contentLocation: "in_mail")
        let f = SmartActionRules.findings(SmartContext(subject: "Case update", text: PlatformPointerTests.caseText, sent: now, now: now,
                                                       category: "notification", links: links, summary: inMail))
        #expect(f.pointer == nil && f.actions.isEmpty)

        let writer = MailSummary(summary: "Essay on soil.", senderType: "writer", schema: 3, contentLocation: "in_mail")
        let wf = SmartActionRules.findings(SmartContext(subject: "Soil", text: "Short intro.", sent: now, now: now,
                                                        category: "other", summary: writer))
        #expect(wf.actions.primary?.kind == .read)
    }
}

@Suite struct SmartActionDedupeTests {
    @Test func theModelsPickOfTheSameLinkIsNotRepeated() {
        let links = LinkExtractor.links(html: PlatformPointerTests.caseHTML, text: PlatformPointerTests.caseText, senderAddress: sender)
        let s = MailSummary(summary: "g", schema: 3, contentLocation: "behind_link", linkIndex: 0)
        let f = SmartActionRules.findings(SmartContext(subject: "Case update", text: PlatformPointerTests.caseText, sent: 0, now: 0,
                                                       links: links, summary: s))
        #expect(f.actions.primary?.title == "View case")
        #expect(f.actions.overflow.map(\.title) == ["Copy link"])
    }
}
