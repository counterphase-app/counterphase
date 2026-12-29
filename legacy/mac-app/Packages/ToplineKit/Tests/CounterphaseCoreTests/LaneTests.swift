// Rules revision 2: the triage lanes, the strong bulk gate and its escapes, header-first categories, symmetric feedback
// and the counts-only replay. All mail is synthetic (example.* domains). The table is Fable's, from
// docs/briefs/counterphase-triage-actions-live-handoff.md §1.

import Foundation
import Testing
@testable import CounterphaseCore

@Suite struct LaneTableTests {
    static let table = LaneExamples.Table()

    @Test func theTableAsTheEvalPrintsIt() {
        let rows = LaneExamples.rows()
        #expect(rows.count == 10 && rows.allSatisfy(\.passes), "\(rows.filter { !$0.passes }.map(\.name))")
    }

    @Test func theTable() {
        let t = Self.table
        let items = t.box.items(rules: .lanes)
        func lane(_ id: Int64) -> Lane { items[id]!.lane }
        #expect(lane(t.substack) == .worthReading, "Substack writer, List-Id, often opened, \"reply and tell me\"")
        #expect(items[t.substack]!.why.hasPrefix("Newsletter you usually open"))
        #expect(lane(t.columnist) != .needsYou, "columnist with \"update\" and List-Unsubscribe-Post")
        #expect(items[t.columnist]!.category == .newsletter, "the headers decide before the subject's \"update\"")
        #expect(lane(t.health) == .held, "health newsletter")
        #expect(lane(t.writerReply) == .needsYou, "the same writer replying in the reader's thread")
        #expect(lane(t.school) == .needsYou, "school bulletin via an ESP asking for a form")
        #expect(lane(t.shop) == .held, "shop \"last chance\"")
        #expect(lane(t.person) == .needsYou, "a person on freemail asking a question")
        #expect(items[t.person]!.matters && !items[t.substack]!.matters && !items[t.columnist]!.matters)
    }

    /// The bug the owner reported, pinned: under the prototype's rules both newsletters claimed Matters now.
    @Test func theOldRulesPutNewslettersInMattersNow() {
        let t = Self.table
        let old = t.box.items(rules: .prototype)
        #expect(old[t.substack]!.matters, "favourite writer: \"You read this writer\"")
        #expect(old[t.columnist]!.category == .notification && old[t.columnist]!.matters, "\"update\" made it a notification")
    }

    @Test func oneThumbsDownOnAFavouriteHoldsTheNextIssue() {
        let t = Self.table
        let key = BulkVerdict.listKey(account: "acct", listId: "ada.writer.example.org")!
        let down = [TeachingEvent(kind: "teach_not", msgId: t.adaEarlier, sender: key)]
        let items = t.box.items(rules: .lanes, teaching: down)
        #expect(items[t.substack]!.lane == .held && items[t.substack]!.why == "You said this list can wait")
        #expect(items[t.substack]!.confidence == .high)
        // Undo puts it back.
        let undone = t.box.items(rules: .lanes, teaching: down + [TeachingEvent(kind: "teach_undo", msgId: t.adaEarlier, sender: key)])
        #expect(undone[t.substack]!.lane == .worthReading)
    }

    @Test func aThumbsUpOnBulkMeansWorthReadingNotNeedsYou() {
        let t = Self.table
        let key = BulkVerdict.listKey(account: "acct", listId: "weekly.health.example.net")!
        let up = [TeachingEvent(kind: "teach_imp", msgId: 999, sender: key)]
        let items = t.box.items(rules: .lanes, teaching: up)
        #expect(items[t.health]!.lane == .worthReading && items[t.health]!.why == "You said this list is worth reading")
    }

    @Test func modelAndHeadersDisagreeingIsNotSure() {
        let t = Self.table
        let columnist = t.box.items(rules: .lanes)[t.columnist]!
        #expect(columnist.confidence == .low)
        #expect(columnist.evidence.contains { $0.contains("List-Unsubscribe-Post") })
        #expect(columnist.evidence.contains { $0.hasPrefix("The model thought") })
        #expect(columnist.bulk)
    }

    /// The counts-only replay: the lanes take strong bulk out of Needs you and keep the replies.
    @Test func replayCountsOnly() {
        var box = Self.table.box
        // A reply within 48 hours to the person's mail, so recall has something to measure.
        let asked = box.add("sam@example.com", "Sam Friend", "Can you send the photos?", daysAgo: 5,
                            tags: SummaryTags(senderType: "person", relevance: "none", needs: "reply"))
        box.add(LaneExamples.Mailbox.me, "Reader", "Re: Can you send the photos?", daysAgo: 4.5, inReplyTo: "m\(asked)@example.org", sent: true,
                to: "sam@example.com")
        let r = LaneReplay.run(box.msgs, tags: box.tags, now: LaneExamples.Mailbox.now + 3 * LaneExamples.Mailbox.day, days: 90)
        #expect(r.new.needsYouStrongBulk < r.old.needsYouStrongBulk)
        #expect((r.new.strongBulkShare ?? 0) < (r.old.strongBulkShare ?? 0))
        #expect(r.new.replied48 == r.old.replied48 && r.new.replied48NeedsYou >= r.old.replied48NeedsYou, "recall does not fall")
        #expect(r.new.worthReading > 0 && r.old.worthReading == 0)
        // Numbers only: no subject, sender or list name reaches the text.
        for word in ["Ada", "garden", "Wellbeing", "Saturday", "photos", "example"] { #expect(!r.text.contains(word), "\(word)") }
        #expect(r.text.contains("| Needs you |"))
    }
}

@Suite struct LaneEscapeTests {
    static let listBulk = BulkVerdict(strong: true, facts: ["Sent to a mailing list (List-Id l.example.org)"], listId: "l.example.org")
    static let asks = SummaryTags(senderType: "person", relevance: "none", needs: "reply", action: "answer")

    func decide(_ detail: MattersDetail = MattersDetail(), category: String = "newsletter", bucket: String = "unsorted",
                tags: SummaryTags? = asks, favourite: Bool = false, override: Override? = nil, nudge: Double = 0, listNudge: Double = 0,
                pinned: Bool = false, bulk: BulkVerdict = listBulk) -> LaneDecision {
        MattersRules.decideLane(detail: detail, category: category, bucket: bucket, tags: tags, isFavourite: favourite, override: override,
                                nudge: nudge, listNudge: listNudge, pinned: pinned, bulk: bulk)
    }

    @Test func strongBulkNeverNeedsYouOnTheModelAlone() {
        let d = decide()
        #expect(d.lane == .held && d.confidence == .low)
        #expect(decide(bucket: "important").lane != .needsYou, "history alone does not lift a list into Needs you")
    }

    @Test func pinEscapes() { #expect(decide(pinned: true) == LaneDecision(.needsYou, "Pinned", .high)) }

    @Test func explicitOverrideEscapes() {
        #expect(decide(override: .important).lane == .needsYou)
        #expect(decide(tags: nil, bulk: .none).lane == .held)
        #expect(decide(override: .notImportant, bulk: .none).lane == .held)
    }

    @Test func aThreadTheReaderWroteInEscapes() {
        let d = decide(MattersDetail(x: ["thread_mine": 1]))
        #expect(d.lane == .needsYou && d.why == "A conversation you took part in")
    }

    @Test func aRelayedPersonEscapes() {
        // A platform relaying a person (Reply-To a person, no list headers) is not strong bulk; Precedence still is.
        let relayed = CategoriserInput(listUnsub: 1, listId: "<notify.example.org>", fromAddr: "no-reply@platform.example.org",
                                       listUnsubPost: 1)
        #expect(!Categoriser.bulkVerdict(relayed, relay: true).strong)
        #expect(Categoriser.bulkVerdict(relayed).strong)
        var bulkPrecedence = relayed
        bulkPrecedence.precedence = "bulk"
        #expect(Categoriser.bulkVerdict(bulkPrecedence, relay: true).strong)
        #expect(decide(category: "other", bulk: Categoriser.bulkVerdict(relayed, relay: true)).lane == .needsYou)
    }

    @Test func signInCodesEscape() {
        let code = decide(MattersDetail(x: ["security": 1]), category: "notification",
                          tags: SummaryTags(senderType: "app", relevance: "none", needs: "action"))
        // Not stopped by the gate; the ordinary rules decide (an app's code is not a request of the reader).
        #expect(code.why != "Automated notice" && code.lane == .held)
        let person = decide(MattersDetail(x: ["security": 1]), category: "notification")
        #expect(person.lane == .needsYou)
    }

    @Test func theSchoolAndClubRuleEscapes() {
        let school = decide(category: "newsletter", tags: SummaryTags(senderType: "school", relevance: "school", needs: "action"))
        #expect(school.lane == .needsYou && school.why == "Family · school" && school.confidence == .medium)
        let club = decide(tags: SummaryTags(senderType: "kids_activity", relevance: "none", needs: "action"))
        #expect(club.lane == .needsYou && club.confidence == .low, "needs only: still needs you, but not sure")
        let notAsked = decide(tags: SummaryTags(senderType: "shop", relevance: "school", needs: "none"))
        #expect(notAsked.lane == .held)
    }

    @Test func feedbackIsSymmetric() {
        #expect(decide(nudge: -1.5, bulk: .none).lane == .held, "one Does not holds a sender at once")
        #expect(decide(nudge: 1.5, bulk: .none).lane == .needsYou, "one Matters lifts a sender")
        #expect(decide(nudge: 1.5).lane == .worthReading, "on bulk mail a thumbs-up means Worth reading")
        #expect(decide(favourite: true, nudge: -1.5).lane == .held, "a thumbs-down beats being a favourite")
        #expect(decide(nudge: 1.5, listNudge: -1.5).lane == .held, "the list's own mark wins")
    }

    @Test func favouritesAreWorthReadingNeverNeedsYou() {
        #expect(decide(tags: nil, favourite: true).lane == .worthReading)
        #expect(decide(category: "other", tags: SummaryTags(senderType: "writer"), favourite: true, bulk: .none).lane == .worthReading)
        #expect(decide(tags: nil, favourite: true, bulk: .none).lane == .worthReading)
    }

    @Test func confidence() {
        #expect(decide(category: "other", bucket: "important", tags: Self.asks, bulk: .none).confidence == .medium,
                "the model and history agree")
        #expect(decide(category: "other", tags: Self.asks, bulk: .none).confidence == .low, "the model alone")
        #expect(decide(tags: nil).confidence == .high, "a header rule")
    }
}

@Suite struct BulkGateTests {
    @Test func listIdsAreNormalised() {
        #expect(Categoriser.normaliseListId("\"Ada Writer\" <Ada.Writer.Example.ORG>") == "ada.writer.example.org")
        #expect(Categoriser.normaliseListId("  plain.example.org ") == "plain.example.org")
        #expect(Categoriser.normaliseListId(nil) == "")
        #expect(BulkVerdict.listKey(account: "a", listId: "") == nil)
        #expect(BulkVerdict.listKey(account: "a", listId: "l.example.org") == "list:a|l.example.org")
    }

    @Test func whatCountsAsStrong() {
        func strong(_ m: CategoriserInput, filed: Bool = false) -> Bool { Categoriser.bulkVerdict(m, filedNewsletter: filed).strong }
        #expect(strong(CategoriserInput(listId: "<l.example.org>")))
        #expect(strong(CategoriserInput(listUnsub: 1, listUnsubPost: 1)))
        #expect(strong(CategoriserInput(listUnsub: 1, listUnsubHost: "click.mailchimp.example")))
        #expect(strong(CategoriserInput(listUnsub: 1, returnPath: "@amazonses.com")))
        #expect(strong(CategoriserInput(precedence: "list")))
        #expect(strong(CategoriserInput(fromAddr: "ada@writer.example.org"), filed: true))
        #expect(!strong(CategoriserInput(listUnsub: 1, fromAddr: "ada@writer.example.org")), "List-Unsubscribe alone is weak")
        #expect(!strong(CategoriserInput(esp: 1, fromAddr: "jo@firm.example.com")), "an ESP header alone is weak")
        #expect(!strong(CategoriserInput(fromAddr: "jo@example.com")))
    }

    @Test func thePromptLineSaysBulk() {
        let v = Categoriser.bulkVerdict(CategoriserInput(listUnsub: 1, listId: "<l.example.org>", listUnsubPost: 1))
        #expect(v.promptLine.hasPrefix("Bulk: yes (mailing list) · Sent to a mailing list (List-Id l.example.org) · One-click unsubscribe"))
        #expect(BulkVerdict.none.promptLine.isEmpty)
    }

    @Test func headerFirstCategories() {
        func category(_ m: CategoriserInput) -> MailCategory {
            let ev = Categoriser.bulkReasons(m)
            return Categoriser.categorise(m, ev, verdict: Categoriser.bulkVerdict(m)).0
        }
        let list = CategoriserInput(listUnsub: 1, listId: "<l.example.org>", fromName: "Carl Column", fromAddr: "carl@columns.example.com")
        var m = list
        m.subject = "Policy update and this week's report"
        #expect(category(m) == .newsletter)
        #expect(Categoriser.categorise(m, Categoriser.bulkReasons(m)).0 == .notification, "revision 1 read the keywords first")
        m.subject = "Last chance: 30% off"
        #expect(category(m) == .promotion)
        m.subject = "Your verification code"
        #expect(category(m) == .notification)
        // Transactional mail that is not list mail stays a delivery or receipt (the trackers read them).
        let parcel = CategoriserInput(listUnsub: 1, fromName: "Shop", fromAddr: "orders@shop.example.com", subject: "Your parcel has shipped",
                                      listUnsubPost: 1)
        #expect(category(parcel) == .delivery)
        // Without strong evidence, revision 1's answer stands.
        let person = CategoriserInput(fromName: "Jo Friend", fromAddr: "jo@example.com", subject: "Update on Saturday")
        #expect(category(person) == Categoriser.categorise(person, Categoriser.bulkReasons(person)).0)
    }

    @Test func theRulesRevisionIsBumped() {
        #expect(RulesRevision.current == .lanes && RulesRevision.current.rawValue == 2)
    }

    @Test func essaysWithPercentagesOrCommonWordsStayNewslettersNotShopping() {
        func category(_ m: CategoriserInput) -> MailCategory {
            let ev = Categoriser.bulkReasons(m)
            return Categoriser.categorise(m, ev, verdict: Categoriser.bulkVerdict(m)).0
        }
        let essay = CategoriserInput(
            listUnsub: 1,
            snippet: "Using 99% pure oxygen cut off hours of furnace time and offered huge savings in fuel.",
            fromName: "Tech Essayist",
            fromAddr: "email@essays.example.com",
            subject: "How Austria Revolutionized Steelmaking with Pure Oxygen",
            listUnsubPost: 1
        )
        #expect(category(essay) == .newsletter)

        let substack = CategoriserInput(
            listUnsub: 1,
            returnPath: "@substack.com",
            snippet: "A deep dive into how 20% off promotions reshaped margins.",
            fromName: "Writer",
            fromAddr: "column@example.org",
            subject: "The Black Friday trade deal that changed retail",
            listUnsubPost: 1
        )
        #expect(category(substack) == .newsletter)

        let actualPromo = CategoriserInput(
            listUnsub: 1,
            snippet: "Use promo code SAVE25 at checkout for free shipping.",
            fromName: "Store",
            fromAddr: "hello@store.example.com",
            subject: "Flash sale: 25% off everything",
            listUnsubPost: 1
        )
        #expect(category(actualPromo) == .promotion)

        // AI summary overrides a stale regex "promotion" guess when commercial == false and sender_type == "writer".
        let writerTags = SummaryTags(summary: "Explains steelmaking.", senderType: "writer", relevance: "none", needs: "none", commercial: false)
        #expect(MattersRules.resolvedKind(category: "promotion", tags: writerTags, isFavourite: false, bulk: true) == .content)
        #expect(MattersRules.resolvedKind(category: "notification", tags: writerTags, isFavourite: false, bulk: true) == .content)
        let shopTags = SummaryTags(summary: "Sale on jackets.", senderType: "shop", relevance: "none", needs: "none", commercial: true)
        #expect(MattersRules.resolvedKind(category: "promotion", tags: shopTags, isFavourite: false, bulk: true) == .shopping)
        // Non-commercial person mail isn't locked to .shopping by a stray "invoice"/"tracking" word.
        let personTags = SummaryTags(summary: "Friend asking about an invoice.", senderType: "person", relevance: "none", needs: "reply", commercial: false)
        #expect(MattersRules.resolvedKind(category: "receipt", tags: personTags, isFavourite: false, bulk: false) == .people)
        #expect(MattersRules.resolvedKind(category: "delivery", tags: personTags, isFavourite: false, bulk: false) == .people)
        // Genuine receipt/delivery from shop/service/money/app stays .shopping.
        for st in ["shop", "service", "money", "app"] {
            let tags = SummaryTags(summary: "Order receipt.", senderType: st, relevance: "none", needs: "none", commercial: false)
            #expect(MattersRules.resolvedKind(category: "receipt", tags: tags, isFavourite: false, bulk: false) == .shopping)
            #expect(MattersRules.resolvedKind(category: "delivery", tags: tags, isFavourite: false, bulk: false) == .shopping)
        }
        // effectiveCat in MattersRules.item(.lanes) reflects writer->newsletter and non-commercial person->other.
        let writerRow = MatterRow(id: 1, mid: "<w@e>", account: "a", fromName: "Ada", fromAddr: "@e.org",
                                  subject: "Weekly update", ts: 1000, snippet: "", category: "notification", bucket: "unsorted")
        let writerItem = MattersRules.item(writerRow, location: nil, detail: MattersDetail(bulkStrong: true), tags: writerTags,
                                           favourites: Favourites(), override: nil, nudges: [:], attachments: nil, later: nil,
                                           now: 1000, rules: .lanes)
        #expect(writerItem.category == .newsletter && writerItem.kind == .content)
        let personRow = MatterRow(id: 2, mid: "<p@e>", account: "a", fromName: "Sam", fromAddr: "sam@example.org",
                                  subject: "Can you check this invoice?", ts: 1000, snippet: "", category: "receipt", bucket: "unsorted")
        let personItem = MattersRules.item(personRow, location: nil, detail: MattersDetail(), tags: personTags,
                                           favourites: Favourites(), override: nil, nudges: [:], attachments: nil, later: nil,
                                           now: 1000, rules: .lanes)
        #expect(personItem.category == .other && personItem.kind == .people)
    }

    @Test func hideMyEmailUnwrappingAndCommercialAddresses() {
        let hme = "promo_at_mail_dailynews_example_ch_abc123def4_06b752c5@privaterelay.appleid.com"
        #expect(Categoriser.unwrapHideMyEmail(hme) == "promo@mail.dailynews.example.ch")
        #expect(Categoriser.isCommercialAddress(hme))

        let icloudRelay = "offers_at_shop_example_co_uk_tok1_tok2@icloud.com"
        #expect(Categoriser.unwrapHideMyEmail(icloudRelay) == "offers@shop.example.co.uk")
        #expect(Categoriser.isCommercialAddress(icloudRelay))

        let editorialRelay = "newsletter_at_dailynews_example_ch_abc123_def456@privaterelay.appleid.com"
        #expect(Categoriser.unwrapHideMyEmail(editorialRelay) == "newsletter@dailynews.example.ch")
        #expect(!Categoriser.isCommercialAddress(editorialRelay))

        // Ordinary `_at_` address without two trailing tokens is not mis-decoded.
        #expect(Categoriser.unwrapHideMyEmail("meet_me_at_the_shop@icloud.com") == nil)
        #expect(!Categoriser.isCommercialAddress("redaction@dailynews.example.ch"))
        #expect(!Categoriser.isCommercialAddress("billing@dailynews.example.ch"))
        #expect(!Categoriser.isCommercialAddress("promoter@dailynews.example.ch"))
    }

    @Test func standalonePromoFromFavouritePublisherIsHeldWhileNewsStaysWorthReading() {
        let favs = Favourites(creators: [Creator(match: "Daily Paper", name: "Daily Paper", source: "manual", on: true)])

        // 1. Real news edition from the favourite paper -> Worth reading, newsletter, content.
        let newsTags = SummaryTags(summary: "Morning news briefing on parliament vote.", senderType: "writer",
                                   relevance: "none", needs: "none", topics: ["politics"], commercial: false)
        let newsRow = MatterRow(id: 10, mid: "<news@e>", account: "a", fromName: "Daily Paper",
                                fromAddr: "newsletter_at_mail_dailypaper_ch_tok1_tok2@privaterelay.appleid.com",
                                subject: "L'actualité en bref | Parliament vote", ts: 2000,
                                snippet: "Top stories this morning. Sponsored by Example Watch.", category: "newsletter", bucket: "unsorted")
        let newsItem = MattersRules.item(newsRow, location: nil, detail: MattersDetail(bulkStrong: true), tags: newsTags,
                                         favourites: favs, override: nil, nudges: [:], attachments: nil, later: nil,
                                         now: 2000, rules: .lanes)
        #expect(newsItem.lane == .worthReading)
        #expect(newsItem.category == .newsletter && newsItem.kind == .content)

        // 2. Standalone subscription offer from the same favourite paper -> Held back as Promotion!
        let promoTags = SummaryTags(summary: "Daily Paper is offering a Family subscription for 399 with a 100 voucher.",
                                    senderType: "writer", relevance: "none", needs: "none",
                                    topics: ["subscription offer"], commercial: true)
        let promoRow = MatterRow(id: 11, mid: "<promo@e>", account: "a", fromName: "Daily Paper",
                                 fromAddr: "promo_at_mail_dailypaper_ch_tok1_tok2@privaterelay.appleid.com",
                                 subject: "Dernières heures: 4 accès + un bon d'achat de 100.–", ts: 2001,
                                 snippet: "Profitez de notre offre spéciale Family: 399.– au lieu de 449.–",
                                 category: "other", bucket: "unsorted")
        let promoItem = MattersRules.item(promoRow, location: nil, detail: MattersDetail(x: ["strong_promo": 1]), tags: promoTags,
                                          favourites: favs, override: nil, nudges: [:], attachments: nil, later: nil,
                                          now: 2001, rules: .lanes)
        #expect(promoItem.lane == .held && promoItem.why == "Promotion")
        #expect(promoItem.category == .promotion && promoItem.kind == .shopping)

        // 3. Pre-summary local floor: before AI runs, two-signal (promo@ + bon d'achat) already holds back a favourite.
        let preSummaryPromo = MattersRules.item(promoRow, location: nil, detail: MattersDetail(x: ["strong_promo": 1]), tags: nil,
                                                favourites: favs, override: nil, nudges: [:], attachments: nil, later: nil,
                                                now: 2001, rules: .lanes)
        #expect(preSummaryPromo.lane == .held && preSummaryPromo.why == "Promotion")

        // 4. Hard escapes still win: pinned, explicit override, replied thread, and billing/action requests!
        let pinnedPromo = MattersRules.decideLane(detail: MattersDetail(x: ["strong_promo": 1]), category: "promotion",
                                                  bucket: "unsorted", tags: promoTags, isFavourite: true, pinned: true)
        #expect(pinnedPromo.lane == .needsYou)

        let overriddenPromo = MattersRules.decideLane(detail: MattersDetail(x: ["strong_promo": 1]), category: "promotion",
                                                      bucket: "unsorted", tags: promoTags, isFavourite: true, override: .important)
        #expect(overriddenPromo.lane == .needsYou)

        let billingAction = SummaryTags(summary: "Your payment failed; update your card to keep access.", senderType: "service",
                                        relevance: "money", needs: "action", action: "update payment card", commercial: true)
        let billingDecision = MattersRules.decideLane(detail: MattersDetail(), category: "notification", bucket: "unsorted",
                                                      tags: billingAction, isFavourite: true, bulk: .none)
        #expect(billingDecision.lane != .held, "a billing action request must not be swallowed by the promotion gate")

        // 5. Article ABOUT sales from newsletter@ does NOT trip the two-signal local floor.
        let articleAboutSales = CategoriserInput(
            listUnsub: 1,
            snippet: "Why winter sales and 50% off vouchers are hurting Swiss retailers.",
            fromName: "Daily Paper",
            fromAddr: "newsletter_at_mail_dailypaper_ch_tok1_tok2@privaterelay.appleid.com",
            subject: "Soldes d'hiver : le casse-tête des commerçants",
            listUnsubPost: 1
        )
        #expect(!Categoriser.isStrongLocalPromotion(articleAboutSales))
    }
}
