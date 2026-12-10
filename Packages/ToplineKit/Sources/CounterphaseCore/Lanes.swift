// Triage lanes, rules revision 2 (2 December 2026; docs/briefs/counterphase-triage-actions-live-handoff.md §1).
//
// Revision 1 is the Python prototype's: one Boolean, "matters", pinned by the golden files. Revision 2 sorts every inbox
// mail into one of three lanes and says why and how sure it is:
//   - Needs you: a person or a duty waiting on the reader. Only this lane counts as mattering.
//   - Worth reading: newsletters and writers the reader opens. Budgeted on screen, never counted as needing you.
//   - Held: everything else, one click away.
// Four changes against revision 1:
//   1. Favourite writers go to Worth reading, never Needs you (reading interest is not a claim on attention).
//   2. A strong bulk gate: mail with list headers never reaches Needs you on model output alone. Escapes: a pin, an
//      explicit mark, a thread the reader wrote in, a relayed person, a sign-in code, and the school/club family rule.
//   3. List mail is a newsletter or a promotion from its headers, before the subject keywords ("update", "report").
//   4. Feedback is symmetric: one thumbs-down holds the next issue at once, as one thumbs-up lifts it.

import Foundation

/// Which rules decide. `prototype` reproduces tools/nc bit for bit (the golden tests); `lanes` is what the app runs.
/// Bump `current` whenever a change moves decisions away from the prototype's, so stored decisions are redone.
public enum RulesRevision: Int, Codable, Sendable, Comparable, CaseIterable {
    case prototype = 1
    case lanes = 2

    public static let current: RulesRevision = .lanes
    public static func < (a: Self, b: Self) -> Bool { a.rawValue < b.rawValue }
}

public enum Lane: String, Codable, Sendable, CaseIterable {
    case needsYou = "needs_you", worthReading = "worth_reading", held

    /// Held lowest, Needs you highest.
    public var rank: Int {
        switch self {
        case .held: 0
        case .worthReading: 1
        case .needsYou: 2
        }
    }
}

/// High: an explicit mark or a header rule. Medium: the model and the history agree. Low: the model alone, or the model
/// and the headers disagree.
public enum TriageConfidence: String, Codable, Sendable, Comparable {
    case low, medium, high
    static let order: [Self] = [.low, .medium, .high]
    public static func < (a: Self, b: Self) -> Bool { order.firstIndex(of: a)! < order.firstIndex(of: b)! }
}

public struct LaneDecision: Sendable, Hashable {
    public var lane: Lane
    /// One plain reason line ("Newsletter you usually open"); empty for plain held-back mail.
    public var why: String
    public var confidence: TriageConfidence
    /// The facts behind the decision, shown on hover when unsure. Plain words, no mail content.
    public var evidence: [String]

    public init(_ lane: Lane, _ why: String, _ confidence: TriageConfidence, evidence: [String] = []) {
        self.lane = lane; self.why = why; self.confidence = confidence; self.evidence = evidence
    }

    public var matters: Bool { lane == .needsYou }
}

// MARK: - The bulk gate

/// What the headers say about bulk mail. `strong` is any of: a List-Id; a List-Unsubscribe through a bulk-mail
/// service, or a one-click List-Unsubscribe-Post; Precedence bulk or list; a sender the reader files under Newsletters.
public struct BulkVerdict: Codable, Sendable, Hashable {
    public var strong: Bool
    /// Plain facts, in a fixed order ("Sent to a mailing list (List-Id)").
    public var facts: [String]
    /// The normalised List-Id ("writer.example.org"), or "".
    public var listId: String

    public init(strong: Bool, facts: [String], listId: String = "") {
        self.strong = strong; self.facts = facts; self.listId = listId
    }

    public static let none = BulkVerdict(strong: false, facts: [])

    /// The line the models see before the email ("Bulk: yes (mailing list) · …"), or "" when nothing marks it as bulk.
    public var promptLine: String {
        guard strong else { return "" }
        return "Bulk: yes (mailing list) · " + facts.joined(separator: " · ")
            + ". Sent to many readers at once; nobody is waiting on this reader personally unless the text says so."
    }

    /// The key list-wide feedback is stored under: account and normalised List-Id ("list:acct|writer.example.org").
    /// Nil without a List-Id; the caller falls back to the sender key.
    public static func listKey(account: String?, listId: String) -> String? {
        listId.isEmpty ? nil : "list:" + (account ?? "") + "|" + listId
    }
}

extension Categoriser {
    /// `"Writer Name" <writer.example.org>` → `writer.example.org`; a bare id is lower-cased and trimmed.
    public static func normaliseListId(_ raw: String?) -> String {
        var s = (raw ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if let open = s.lastIndex(of: "<"), let close = s[open...].firstIndex(of: ">"), s.index(after: open) < close {
            s = String(s[s.index(after: open)..<close])
        }
        return s.trimmingCharacters(in: CharacterSet(charactersIn: "\"' ").union(.whitespaces)).lowercased()
    }

    public static func isESPDomain(_ host: String) -> Bool {
        let h = host.lowercased()
        return !h.isEmpty && espDomains.contains { h.contains($0) }
    }

    /// The strong bulk gate (pure). A relayed person keeps only Precedence as evidence, as the pipeline's signals do.
    public static func bulkVerdict(_ m: CategoriserInput, filedNewsletter: Bool = false, relay: Bool = false) -> BulkVerdict {
        var facts: [String] = []
        let listId = normaliseListId(m.listId)
        let precedence = ["bulk", "list", "junk"].contains((m.precedence ?? "").lowercased())
        if !relay {
            if !listId.isEmpty { facts.append("Sent to a mailing list (List-Id \(listId))") }
            if (m.listUnsubPost ?? 0) != 0 { facts.append("One-click unsubscribe (List-Unsubscribe-Post)") }
            if m.listUnsub != 0 {
                let espLink = isESPDomain(m.listUnsubHost ?? "")
                let espSender = isESPDomain(domain(m.returnPath ?? "")) || isESPDomain(domain(m.fromAddr ?? "")) || m.esp != 0
                if espLink || espSender { facts.append("Unsubscribe link through a bulk-mail service") }
            }
        }
        if precedence { facts.append("Marked as bulk mail (Precedence)") }
        if filedNewsletter && !relay { facts.append("You file this sender under Newsletters") }
        return BulkVerdict(strong: !facts.isEmpty, facts: facts, listId: relay ? "" : listId)
    }

    /// Strong promotional patterns for revision 2: requires genuine commercial phrasing rather than bare words like
    /// "off", "save", "deal", "offer", "exclusive" or plain percentages ("99% pure oxygen") that appear in articles.
    static let promoStrong = PyRegex(
        #"(\d{1,2}\s*%\s*(off|discount|cashback|rabais|remise|r[ée]duction|descuento|rabatt|sconto|sparen)\b|"#
        + #"\b(save|up to|get|enjoy|extra|take)\s+\d{1,2}\s*%|"#
        + #"\bsave\s+(\$|£|€|chf\s*)\d+|"#
        + #"(\$|£|€|chf\s*)\d+\s*(off|discount)\b|"#
        + #"\b(flash sale|big sale|winter sale|summer sale|spring sale|autumn sale|clearance|black friday|cyber monday|"#
        + #"free shipping|free delivery|promo code|discount code|coupon|voucher|gift guide|shop now|buy now|"#
        + #"new arrivals|just dropped|limited[- ]time offer|special offer|subscription offer|ends (today|tonight|soon)|last chance to (save|shop|buy)|"#
        + #"half off|money off|"#
        + #"soldes|vente priv[ée]e|rabais|code promo|bon d\'achat|derni[èe]re chance|offre sp[ée]ciale|au lieu de\s+\d|"#
        + #"rebajas|cup[óo]n|descuento|[úu]ltima oportunidad|"#
        + #"gutschein|rabatt|sonderangebot|sonderpreis|nur heute|statt\s+\d|"#
        + #"saldi|sconto|buono sconto)\b)"#, ignoreCase: true)

    /// Two-signal local promotion floor: requires BOTH a dedicated promotional sender address (e.g. `promo@`,
    /// including unwrapped Apple Hide My Email relays) AND strong commercial phrasing in subject/snippet, while
    /// never firing on replies, security codes, receipts/deliveries, or pure editorial newsletter hosts.
    public static func isStrongLocalPromotion(_ m: CategoriserInput, isReply: Bool = false, security: Bool = false) -> Bool {
        guard !isReply, !security else { return false }
        let subj = m.subject ?? ""
        if Self.security.matches(subj) { return false }
        if (delivery.matches(subj) || receipt.matches(subj)) && !promoStrong.matches(subj) { return false }
        let effective = effectiveAddress(m.fromAddr)
        let rp = domain(m.returnPath ?? "").lowercased()
        let fd = domain(effective).lowercased()
        let uh = (m.listUnsubHost ?? "").lowercased()
        if editorialHosts.contains(where: { rp.contains($0) || fd.contains($0) || uh.contains($0) }) { return false }
        let text = subj + " " + (m.snippet ?? "").pyPrefix(160)
        return isCommercialAddress(m.fromAddr) && promoStrong.matches(text)
    }

    /// Publishing & essay newsletter platforms: a stray promotional word in an article snippet shouldn't flip them to shopping.
    static let editorialHosts = ["substack.com", "beehiiv.com", "ghost.io", "buttondown.email", "buttondown.com",
                                 "patreon.com", "medium.com", "revue.email", "substackcdn.com"]

    /// Revision 2's categories. Mail without strong bulk evidence keeps revision 1's. Strong bulk is decided from the
    /// headers first: a sign-in code stays a notification; transactional mail that is not list mail stays a receipt
    /// or delivery (the trackers read them); a no-reply or auto-submitted sender is a notification; everything else
    /// is a promotion or a newsletter. The subject keywords "update", "report", "policy" no longer make list mail a
    /// notification.
    public static func categorise(_ m: CategoriserInput, _ ev: [String], newsletterSender: Bool = false,
                                  verdict: BulkVerdict) -> (MailCategory, Bool) {
        guard verdict.strong else {
            let (cat, sec) = categorise(m, ev, newsletterSender: newsletterSender)
            if !sec && isStrongLocalPromotion(m, security: sec) { return (.promotion, false) }
            return (cat, sec)
        }
        let subj = m.subject ?? ""
        if security.matches(subj) { return (.notification, true) }
        let addr = m.fromAddr ?? ""
        if verdict.listId.isEmpty {
            if delivery.matches(subj) || (carriers.contains { addr.pyContains($0) } && !promoStrong.matches(subj)) { return (.delivery, false) }
            if receipt.matches(subj) && !promoStrong.matches(subj) { return (.receipt, false) }
        }
        if ev.contains("no-reply") || ev.contains("auto-submitted") { return (.notification, false) }
        let rp = domain(m.returnPath ?? "").lowercased()
        let fd = domain(effectiveAddress(addr)).lowercased()
        let uh = (m.listUnsubHost ?? "").lowercased()
        let editorial = editorialHosts.contains { rp.contains($0) || fd.contains($0) || uh.contains($0) }
        if editorial { return (.newsletter, false) }
        let text = subj + " " + (m.snippet ?? "").pyPrefix(160)
        if isCommercialAddress(addr) && promoStrong.matches(text) { return (.promotion, false) }
        let sender = (m.fromName ?? "") + " " + addr
        if !newsletterSender && !newsletter.matches(sender + " " + subj) && promoStrong.matches(text) { return (.promotion, false) }
        return (.newsletter, false)
    }
}

// MARK: - The lanes

extension MattersRules {
    /// The why line on a note you sent yourself.
    public static let noteToSelf = "A note to yourself"

    /// Revision 2's decision. `nudge` is the sender's taught weight, `listNudge` the list's ("Future issues from this
    /// list"); a list's own weight wins over the sender's. `bulk` is the strong bulk verdict.
    public static func decideLane(detail: MattersDetail, category: String, bucket: String?, tags s: SummaryTags?, isFavourite: Bool,
                                  override: Override? = nil, nudge: Double = 0, listNudge: Double = 0, pinned: Bool = false,
                                  bulk: BulkVerdict = .none) -> LaneDecision {
        let x = detail.x ?? [:]
        let facts = bulk.facts
        if pinned { return LaneDecision(.needsYou, "Pinned", .high) }
        if override == .important { return LaneDecision(.needsYou, "You marked this as mattering", .high) }
        if override == .notImportant { return LaneDecision(.held, "You marked this as not mattering", .high) }
        if detail.junk == true { return LaneDecision(.held, "In Junk", .high) }
        let fromList = listNudge != 0
        let n = fromList ? listNudge : nudge
        // Symmetric: one mark either way moves the next mail at once.
        if n < 0 { return LaneDecision(.held, fromList ? "You said this list can wait" : "You said this sender can wait", .high) }
        // A note to yourself (4 December 2026): never held back by default, and not lifted to Needs you by the model either
        // (notes are full of to-do words); a pin, a Show rule or an earlier thumbs-up on the sender does that.
        if (x["note_self"] ?? 0) != 0 {
            return n > 0 ? LaneDecision(.needsYou, "You said this sender matters", .high) : LaneDecision(.worthReading, noteToSelf, .high)
        }

        let topics = (s?.topics ?? []).prefix(3).joined(separator: ", ")
        let modelAsks = s.map { $0.needs != "none" && !noisySenders.contains($0.senderType) && !$0.commercial } ?? false
        let threadMine = (x["thread_mine"] ?? 0) != 0
        let security = (x["security"] ?? 0) != 0
        let strongPromo = (x["strong_promo"] ?? 0) != 0

        // Promotion gate: standalone commercial pitches are held back even when from a favourite or writer,
        // unless a hard escape applies (pinned, explicit override, a thread you wrote in, security code,
        // family/school action, or the AI says it asks you to reply/act).
        let isFamilyAction = s.map { familySenders[$0.senderType] != nil && (familyLife.contains($0.relevance) || $0.needs != "none") } ?? false
        let isConfirmedPromo: Bool = {
            guard !threadMine, !security, !isFamilyAction else { return false }
            if let s {
                // Full-body AI summary is authoritative: commercial == true and no action/reply requested.
                return s.commercial && s.needs == "none"
            }
            // Pre-summary local floor: only override favourites/writers when two independent local signals agree.
            return strongPromo
        }()
        if isConfirmedPromo {
            let promoEvidence = facts + (s != nil
                ? ["The model read this as a standalone commercial offer"]
                : ["Sent from a promotional address with commercial offer phrasing"])
            return LaneDecision(.held, "Promotion", s != nil ? .medium : .high, evidence: promoEvidence)
        }

        if bulk.strong && !security {
            if threadMine { return LaneDecision(.needsYou, "A conversation you took part in", .medium, evidence: facts) }
            if let s, let who = familySenders[s.senderType], familyLife.contains(s.relevance) || s.needs != "none" {
                // The school/club rule: an ESP-sent school mail asking a parent to act still needs you.
                let sure: TriageConfidence = familyLife.contains(s.relevance) && s.needs != "none" ? .medium : .low
                return LaneDecision(.needsYou, "Family · " + who, sure, evidence: facts + ["The model read it as from a \(who)"])
            }
            // The headers decide; the model can only lower how sure we are.
            let disagree = modelAsks ? ["The model thought it asks you to \(s!.needs == "reply" ? "reply" : "act")"] : []
            let sure: TriageConfidence = disagree.isEmpty ? .high : .low
            if n > 0 {
                return LaneDecision(.worthReading, fromList ? "You said this list is worth reading" : "You said this sender is worth reading",
                                    .high, evidence: facts)
            }
            if isFavourite {
                return LaneDecision(.worthReading, "Newsletter you usually open" + (topics.isEmpty ? "" : " · " + topics),
                                    disagree.isEmpty ? .medium : .low, evidence: facts + disagree)
            }
            if bucket == "important" && (x["reply_rate"] ?? 0) >= 0.25 {
                return LaneDecision(.worthReading, "A list you often reply to", .medium, evidence: facts)
            }
            let what = category == "promotion" ? "Promotion" : category == "notification" ? "Automated notice" : "Newsletter"
            return LaneDecision(.held, what, sure, evidence: facts + disagree)
        }

        if n > 0 { return LaneDecision(.needsYou, fromList ? "You said this list matters" : "You said this sender matters", .high) }
        let bulkKind = category == "newsletter" || category == "promotion"
        // The model agrees with history or the headers when the pipeline also rates it, or a person wrote it.
        let backed = bucket == "important" || threadMine || (x["personal"] ?? 0) != 0
        if let s {
            let st = s.senderType, rel = s.relevance
            if modelAsks && !bulkKind {
                let lead = s.needs == "reply" ? "Waiting for your reply" : "Asks you to act"
                return LaneDecision(.needsYou, lead + (s.action.isEmpty ? "" : " · " + s.action), backed ? .medium : .low,
                                    evidence: backed ? [] : ["Only the model says it needs you", historyReason(x)])
            }
            if let who = familySenders[st], familyLife.contains(rel) { return LaneDecision(.needsYou, "Family · " + who, .medium) }
            if isFavourite {
                return LaneDecision(.worthReading, "You read this writer" + (topics.isEmpty ? "" : " · " + topics), .medium)
            }
            if let l = life[rel], !noisySenders.contains(st), !s.commercial, category != "promotion" {
                return LaneDecision(.needsYou, l, backed ? .medium : .low, evidence: backed ? [] : ["Only the model says it is about \(l.lowercased())"])
            }
            if s.commercial && st == "shop" && bucket != "important" { return LaneDecision(.held, "Promotion", .medium) }
        } else if isFavourite {
            return LaneDecision(.worthReading, "You read this writer", .medium)
        }
        if bucket == "important" { return LaneDecision(.needsYou, historyReason(x), .medium) }
        if bucket == "unsorted" && ((s?.senderType == "person") || (s == nil && (x["personal"] ?? 0) != 0)) {
            return LaneDecision(.needsYou, "Written to you by a person", (x["personal"] ?? 0) != 0 ? .medium : .low,
                                evidence: ["Only the model says a person wrote it"])
        }
        return LaneDecision(.held, "", bucket == "cancelled" || bulkKind ? .medium : .low)
    }
}
