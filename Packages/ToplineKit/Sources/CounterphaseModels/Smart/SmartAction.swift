// R2-B §2: smart actions. One violet smart pill per card, inside the callout (it is Counterphase's suggestion), and
// everything else in the `…` overflow. All detectors are local; nothing here runs an action, opens a link or calls
// out: the UI does that on a click, with first-use consent per destination and a content-free write-log entry.

import Foundation

public struct SmartAction: Sendable, Hashable, Identifiable {
    public enum Kind: Sendable, Hashable {
        /// Copies a sign-in code. The code is kept in memory only.
        case copyCode(String)
        /// Opens a link in the browser (a case, a parcel, an article, a site root).
        case openLink(URL)
        case copyLink(URL)
        /// Translates on this Mac with Apple's Translation framework; the value is the detected language code.
        case translate(String)
        /// Opens focus reading mode (R2-C), or the reader until it exists.
        case read
        case saveMarkdown
        case listen
        /// Hands the message's calendar part to Calendar.
        case addToCalendar
        /// A reminder for the ISO date.
        case remindMe(String)
        /// R4: opens the Summary panel (deep summary).
        case summarise
        /// R4: opens the hand-over sheet.
        case handOver
    }

    public var kind: Kind
    /// "View case", "Copy 482913", "Read" …
    public var title: String
    /// Where the action goes when it leaves Counterphase: a web domain, "Calendar", "Reminders", "a folder you choose".
    /// Nil for actions that stay on this Mac (copy, listen, translate).
    public var destination: String?
    /// A click-tracking link that could not be unwrapped.
    public var tracked: Bool

    public init(_ kind: Kind, title: String, destination: String? = nil, tracked: Bool = false) {
        self.kind = kind; self.title = title; self.destination = destination; self.tracked = tracked
    }

    public var id: String { title + (destination ?? "") }

    /// True when the action shows `↗ domain`: it opens a web page.
    public var callsOut: Bool { if case .openLink = kind { true } else { false } }

    /// The domain a pill shows for a page it opens: the registrable domain ("enact.co.uk" for "tracker.enact.co.uk"),
    /// never a path or a token. Nil when the title already names it ("Open enact.co.uk") or nothing leaves the Mac.
    public var pillDomain: String? {
        guard callsOut, let d = destination?.lowercased(), !d.isEmpty else { return nil }
        let domain = RegistrableDomain.of(host: d) ?? d
        return title.lowercased().contains(domain) ? nil : domain
    }

    /// The key for first-use consent: one per destination.
    public var consentKey: String? {
        switch kind {
        case .openLink: destination.map { "web:" + $0 }
        case .addToCalendar: "calendar"
        case .remindMe: "reminders"
        case .saveMarkdown: "markdown-folder"
        default: nil
        }
    }

    /// The write-log action name. Content-free: never a URL path, a code or text.
    public var logName: String {
        switch kind {
        case .copyCode: "smart:copy-code"
        case .openLink: "smart:open-link"
        case .copyLink: "smart:copy-link"
        case .translate: "smart:translate"
        case .read: "smart:read"
        case .saveMarkdown: "smart:save-markdown"
        case .listen: "smart:listen"
        case .addToCalendar: "smart:add-to-calendar"
        case .remindMe: "smart:remind-me"
        case .summarise: "smart:summarise"
        case .handOver: "smart:hand-over"
        }
    }
}

/// The smart pill and the overflow for one mail.
public struct SmartActions: Sendable, Hashable {
    public var primary: SmartAction?
    public var overflow: [SmartAction]
    public init(primary: SmartAction? = nil, overflow: [SmartAction] = []) { self.primary = primary; self.overflow = overflow }
    public static let none = SmartActions()
    public var isEmpty: Bool { primary == nil && overflow.isEmpty }
}

/// What the detectors know about one mail.
public struct SmartContext: Sendable {
    public var subject: String
    public var text: String
    public var sent: Int
    public var now: Int
    /// The categoriser's group: receipt, delivery, notification, newsletter, promotion, other.
    public var category: String
    /// List-Id or List-Unsubscribe present.
    public var isList: Bool
    public var attachments: [String]
    /// The message carries a text/calendar part or an .ics file.
    public var hasCalendar: Bool
    public var links: LinkSet
    public var summary: MailSummary?
    /// The detected language when it is not one of the reader's favourites; nil otherwise.
    public var foreignLanguage: String?

    public init(subject: String, text: String, sent: Int, now: Int, category: String = "other", isList: Bool = false,
                attachments: [String] = [], hasCalendar: Bool = false, links: LinkSet = .empty, summary: MailSummary? = nil,
                foreignLanguage: String? = nil) {
        self.subject = subject; self.text = text; self.sent = sent; self.now = now; self.category = category; self.isList = isList
        self.attachments = attachments; self.hasCalendar = hasCalendar; self.links = links; self.summary = summary
        self.foreignLanguage = foreignLanguage
    }

    public var isNewsletter: Bool {
        let s = summary.flatMap { $0.refused ? nil : $0 }
        return category == "newsletter" || s?.senderType == "writer" || (isList && category != "promotion" && category != "receipt")
    }
    public var hasICS: Bool { hasCalendar || attachments.contains { $0.lowercased().hasSuffix(".ics") } }
}

/// Everything the rules found, for the why line, the trust line and the pill.
public struct SmartFindings: Sendable, Hashable {
    public var code: SignInCode?
    public var pointer: PlatformPointer?
    public var actions: SmartActions
}

public enum SmartActionRules {
    /// Order: a fresh sign-in code → the AI's behind-link pick (or the pre-AI platform pointer floor) → a calendar
    /// invitation → a newsletter → a deadline → a tracking link on a delivery → a translation.
    public static func findings(_ c: SmartContext) -> SmartFindings {
        let code = SignInCodes.detect(subject: c.subject, text: c.text, sent: c.sent)
        let s = c.summary.flatMap { $0.refused ? nil : $0 }
        let rawPointer = PlatformPointers.detect(subject: c.subject, text: c.text, links: c.links)
        // Once the AI summary exists and says content is in the mail (or attachment), don't let the short-body regex override it.
        let pointer = (s == nil || s?.contentLocation == "behind_link") ? rawPointer : nil
        var candidates: [(SmartAction, [SmartAction])] = []

        if let code, code.isFresh(now: c.now) {
            candidates.append((SmartAction(.copyCode(code.code), title: "Copy " + code.code), []))
        }
        if let s {
            if s.contentLocation == "behind_link" {
                if let i = s.linkIndex, c.links.candidates.indices.contains(i) {
                    let link = c.links.candidates[i]
                    let kind = PlatformPointers.kind(subject: c.subject, text: c.text, link: link)
                    let title = kind == .generic ? PlatformPointers.anchorLabel(link.anchor) : PlatformPointer(kind: kind, link: link).label
                    var more = [SmartAction(.copyLink(link.url), title: "Copy link")]
                    if let pointer, pointer.link.url == link.url, let t = pointer.tracked {
                        more.append(SmartAction(.openLink(t.url), title: "Open tracked link", destination: t.host, tracked: true))
                    }
                    candidates.append((SmartAction(.openLink(link.url), title: title, destination: link.host), more))
                } else if let pointer {
                    var more = [SmartAction(.copyLink(pointer.link.url), title: "Copy link")]
                    if let t = pointer.tracked {
                        more.append(SmartAction(.openLink(t.url), title: "Open tracked link", destination: t.host, tracked: true))
                    }
                    candidates.append((SmartAction(.openLink(pointer.link.url), title: pointer.label, destination: pointer.link.host), more))
                } else if let link = senderLink(c) {
                    // The model says the content is behind a link but gave no usable index (or the rules' short-body test failed
                    // on a long marketing footer): the sender's own link, picked in code. A first-party tracker is still the
                    // sender, so it is offered and labelled as tracked rather than hidden.
                    let kind = PlatformPointers.kind(subject: c.subject, text: c.text, link: link)
                    let title = kind == .generic ? "Open link" : PlatformPointer(kind: kind, link: link).label
                    candidates.append((SmartAction(.openLink(link.url), title: title, destination: link.host, tracked: link.tracked),
                                       [SmartAction(.copyLink(link.url), title: "Copy link")]))
                }
            }
        } else if let pointer {
            var more = [SmartAction(.copyLink(pointer.link.url), title: "Copy link")]
            if let t = pointer.tracked {
                more.append(SmartAction(.openLink(t.url), title: "Open tracked link", destination: t.host, tracked: true))
            }
            candidates.append((SmartAction(.openLink(pointer.link.url), title: pointer.label, destination: pointer.link.host), more))
        }
        if c.hasICS {
            candidates.append((SmartAction(.addToCalendar, title: "Add to Calendar", destination: "Calendar"), []))
        }
        if c.isNewsletter {
            var more = [SmartAction(.summarise, title: "Summarise"),
                        SmartAction(.saveMarkdown, title: "Save as Markdown", destination: "a folder you choose"),
                        SmartAction(.listen, title: "Listen"),
                        SmartAction(.handOver, title: "Hand to agent…")]
            if let article = articleLink(c) {
                more.append(SmartAction(.openLink(article.url), title: "Open article", destination: article.host))
            }
            candidates.append((SmartAction(.read, title: "Read"), more))
        }
        if let s, let d = s.deadline, !d.isEmpty {
            candidates.append((SmartAction(.remindMe(d), title: "Remind me", destination: "Reminders"), []))
        }
        if c.category == "delivery", let track = c.links.candidates.first(where: { $0.verb == "track" }) {
            candidates.append((SmartAction(.openLink(track.url), title: "Track", destination: track.host),
                               [SmartAction(.copyLink(track.url), title: "Copy link")]))
        }
        if let lang = c.foreignLanguage {
            candidates.append((SmartAction(.translate(lang), title: "Translate"), []))
        }

        guard let (first, firstMore) = candidates.first else { return SmartFindings(code: code, pointer: pointer, actions: .none) }
        var overflow = firstMore
        func target(_ a: SmartAction) -> URL? { if case .openLink(let u) = a.kind { u } else { nil } }
        for (other, _) in candidates.dropFirst() where !overflow.contains(other) && other != first {
            // The rest go to the overflow, without a second way to open the same page.
            if let u = target(other), u == target(first) || overflow.contains(where: { target($0) == u }) { continue }
            overflow.append(other)
        }
        return SmartFindings(code: code, pointer: pointer, actions: SmartActions(primary: first, overflow: overflow))
    }

    /// The sender's own link for a behind-link mail: the earliest link in the body on the sender's domain (a
    /// first-party tracker included; the pill then says so), else nil. Never a third-party link. Footers come last in
    /// a mail, so the earliest link is the one the text points at.
    static func senderLink(_ c: SmartContext) -> LinkCandidate? {
        let sender = c.links.siteRoot.flatMap { LinkExtractor.displayHost($0) }.flatMap { RegistrableDomain.of(host: $0) }
        return (c.links.candidates + c.links.tracked)
            .filter { ($0.matchesSender || ($0.tracked && $0.domain == sender)) && $0.verb != "read" }
            .min { $0.position < $1.position }
    }

    /// The newsletter's article: the model's pick when it gave one, else the first non-tracked candidate with a
    /// "read"/"view" verb, else none.
    static func articleLink(_ c: SmartContext) -> LinkCandidate? {
        if let i = c.summary?.linkIndex, c.links.candidates.indices.contains(i) { return c.links.candidates[i] }
        return c.links.candidates.first { $0.verb == "read" || $0.verb == "view" }
    }
}
