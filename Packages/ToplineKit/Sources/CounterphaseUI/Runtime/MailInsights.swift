// R2-B: what Counterphase adds to a mail beyond the matters rules: the gist, the composed why line, the sender chip
// (`service` for firm and platform mail), the trust line for money/legal/account mail and the smart actions. Built
// after MattersRules (whose decision and stored why are unchanged, so golden parity holds) and handed to the
// views as `MailViewModel.insights`.

import Foundation
import CounterphaseCore
import CounterphaseModels

/// The extras for one mail.
public struct MailInsight: Sendable, Hashable {
    /// The chip label when it differs from `MailPresentation.categoryLabel` on the rewritten item (the rules' own
    /// label, or "service").
    public var chip: String?
    /// The one-sentence gist (v3), or the v2 summary text.
    public var gist: String
    /// "Sender matches earlier mail from example" / "First mail from this domain: check before signing in".
    public var trust: String?
    public var actions: SmartActions
    /// in_mail | behind_link | attachment.
    public var contentLocation: String
    /// Reply drafting: what the composer offers before anything is typed.
    public var offer: ReplyOffer
    /// The answer choices: the summary's candidates for a person waiting on an answer, or the local Thanks / Got it.
    public var replies: [ReplyCandidate]
    /// The open question (the summary's ask text), shown in the instruction line when there are several asks.
    public var question: String
    /// Who wrote the latest message, for the greeting: the sign-off, the summary's checked `writer`, the From name or
    /// the address, in that order (`ReplyWriter.resolve`). Only for mail with reply choices.
    public var writer: ReplyWriter?

    public init(chip: String? = nil, gist: String = "", trust: String? = nil, actions: SmartActions = .none,
                contentLocation: String = "in_mail", offer: ReplyOffer = .none, replies: [ReplyCandidate] = [], question: String = "",
                writer: ReplyWriter? = nil) {
        self.chip = chip; self.gist = gist; self.trust = trust; self.actions = actions; self.contentLocation = contentLocation
        self.offer = offer; self.replies = replies; self.question = question; self.writer = writer
    }
}

/// Settings for smart actions, in the store's `setting` table (key `smart.actions`).
public struct SmartPreferences: Codable, Sendable, Hashable {
    public static let key = "smart.actions"
    /// Mail in another language offers Translate. English by default.
    public var favouriteLanguages: [String]
    /// Destinations the reader agreed to once ("web:example.co.uk", "calendar", "reminders", "markdown-folder").
    public var consented: [String]
    /// Security-scoped bookmark of the folder Save as Markdown writes to.
    public var markdownFolder: Data?

    public init(favouriteLanguages: [String] = ["en"], consented: [String] = [], markdownFolder: Data? = nil) {
        self.favouriteLanguages = favouriteLanguages; self.consented = consented; self.markdownFolder = markdownFolder
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        favouriteLanguages = try c.decodeIfPresent([String].self, forKey: .favouriteLanguages) ?? ["en"]
        consented = try c.decodeIfPresent([String].self, forKey: .consented) ?? []
        markdownFolder = try c.decodeIfPresent(Data.self, forKey: .markdownFolder)
    }
}

/// What the store knows of a mail's body for the detectors. Read from the stored message only; nothing is fetched.
public struct BodyFacts: Sendable {
    public var text: String
    public var html: String?
    public var isList: Bool
    public var hasCalendar: Bool
    /// Registrable domains earlier mail under the same sender name came from.
    public var knownDomains: Set<String>
    /// Earlier messages from the same registrable domain.
    public var earlierFromDomain: Int

    public init(text: String, html: String? = nil, isList: Bool = false, hasCalendar: Bool = false, knownDomains: Set<String> = [],
                earlierFromDomain: Int = 0) {
        self.text = text; self.html = html; self.isList = isList; self.hasCalendar = hasCalendar; self.knownDomains = knownDomains
        self.earlierFromDomain = earlierFromDomain
    }
}

public enum MailInsights {
    /// Rewrites one item the rules built and returns its insight.
    /// - Parameters:
    ///   - item: as MattersRules made it (its `why` is the rules' reason).
    ///   - classifierSender: the classifier's top `sender` label, if any.
    ///   - body: the stored body facts, when the mail warrants smart actions (it matters or was opened).
    public static func apply(_ item: inout MailItem, summary: MailSummary?, classifierSender: String?, history: [String: Double],
                             body: BodyFacts?, now: Timestamp, opened: Set<Int64> = [], preferences: SmartPreferences = SmartPreferences(),
                             timeZone: TimeZone = .current, owner: OwnerIdentity = .unknown) -> MailInsight {
        let s = summary.flatMap { $0.refused ? nil : $0 }
        let rulesChip = MailPresentation.categoryLabel(item)
        let senderType = s?.senderType ?? classifierSender
        var chip: String? = rulesChip
        if rulesChip == "person", isService(summarySender: s?.senderType, address: item.addr) {
            chip = "service"
        }

        var links = LinkSet.empty
        var findings: SmartFindings?
        if let body {
            links = LinkExtractor.links(html: body.html, text: body.text, senderAddress: item.addr, knownDomains: body.knownDomains)
            let ctx = SmartContext(subject: item.subject, text: body.text, sent: item.ts, now: now, category: item.category.rawValue,
                                   isList: body.isList, attachments: item.files, hasCalendar: body.hasCalendar, links: links, summary: s,
                                   foreignLanguage: LanguageCheck.foreign(body.text, favourites: preferences.favouriteLanguages))
            findings = SmartActionRules.findings(ctx)
        }
        let code = findings?.code

        // A stale sign-in code drops to Held back, whatever the rules said.
        if let code, !code.isFresh(now: now), item.matters, !item.pinned {
            item.matters = false
            item.lane = .held
            item.why = ""
            (item.tier, item.todo) = Freshness.mail(item, now: now, opened: opened)
            chip = rulesChip
        } else {
            item.why = WhyLine.compose(core: item.why, summary: s, history: history, code: code, now: now, timeZone: timeZone)
        }
        if let s, !s.gist.isEmpty, TagMappingShows.shows(s) { item.summary = s.gist }

        var trust: String?
        if let body, item.matters,
           TrustLine.applies(senderType: senderType, subject: item.subject, text: body.text, pointer: findings?.pointer) {
            trust = TrustLine.line(domain: RegistrableDomain.of(address: item.addr), earlier: body.earlierFromDomain)
        }
        let (offer, replies) = replyOffer(item, summary: s, body: body, owner: owner)
        let writer = offer == .none ? nil : ReplyWriter.resolve(text: body?.text ?? item.snippet, displayName: item.from, address: item.addr,
                                                                modelWriter: s?.writer, owner: owner)
        return MailInsight(chip: chip == MailPresentation.categoryLabel(item) ? nil : chip, gist: s?.gist ?? "", trust: trust,
                           actions: findings?.actions ?? .none, contentLocation: s?.contentLocation ?? "in_mail",
                           offer: offer, replies: replies, question: s?.ask == "reply" ? (s?.askText ?? "") : "", writer: writer)
    }

    /// Reply drafting: a person waiting for an answer gets the summary's candidates; a personal note that asks nothing
    /// gets the local Thanks / Got it; receipts, newsletters and automated mail get nothing.
    public static func replyOffer(_ item: MailItem, summary s: MailSummary?, body: BodyFacts?,
                                  owner: OwnerIdentity = .unknown) -> (ReplyOffer, [ReplyCandidate]) {
        guard item.inbox else { return (.none, []) }
        // Mail you sent yourself gets no reply choices (owner, 4 December 2026). An agent writing from its own address is
        // not you (agent addresses are left out of notes to self, and signed agent updates never reach this path).
        if item.noteToSelf || owner.addresses.contains(item.addr.lowercased()) { return (.none, []) }
        let service = isService(summarySender: s?.senderType, address: item.addr)
        let offer = ReplyEligibility.offer(kind: item.kind, category: item.category, isService: service, isList: body?.isList ?? false,
                                           ask: s?.ask, text: body?.text ?? item.snippet)
        switch offer {
        case .choices: return (offer, s?.replies ?? [])
        case .quickNote: return (offer, QuickReplies.templates)
        case .none: return (offer, [])
        }
    }

    static let automatedParts = ["noreply", "no-reply", "donotreply", "do-not-reply", "notification", "notifications", "alerts", "alert",
                                 "mailer", "system", "portal", "updates", "update", "service", "accounts", "account", "admin",
                                 "support", "info", "hello", "team", "news", "bounce", "automated", "cases", "case",
                                 "security", "verify", "verification", "auth", "billing", "orders", "receipts"]

    /// Firm or platform mail written by a system: the summary says so, or the summary does not say "person" and the
    /// address is an automated one (the classifier has no `service` label, so its "person" does not count here).
    public static func isService(summarySender: String?, address: String) -> Bool {
        if summarySender == "service" { return true }
        if summarySender == "person" { return false }
        let local = address.lowercased().split(separator: "@").first.map(String.init) ?? ""
        let parts = local.split(whereSeparator: { $0 == "." || $0 == "_" || $0 == "+" }).map(String.init)
        return parts.contains { automatedParts.contains($0) } || automatedParts.contains { $0.count > 6 && local.contains($0) }
    }
}

/// Mirrors `TagMapping.shows` for a summary already filtered of refusals.
enum TagMappingShows {
    static func shows(_ s: MailSummary) -> Bool { !s.refused && !s.fallback }
}
