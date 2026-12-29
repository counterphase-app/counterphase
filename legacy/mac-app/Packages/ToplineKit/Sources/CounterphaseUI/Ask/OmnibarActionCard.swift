// The card a dump becomes (slice 2, 9 December 2026; docs/proposals/2026-12-09-omnibar-actions-and-whimsy-fable.md §2).
// It sits in the Ask answer slot every page already has, so no page gains a region and no sheet opens on its own.
//   - One mail command: the exact mail, ticked, under "Archive 4 newsletters from today", with Cancel and "Archive 4".
//   - A mixed dump: one row per kind ("2 events and 1 reminder · Review…", "Archive 3 mails · Archive 3",
//     "Email to Priya · Open draft"). Each row is its own decision; a finished row becomes its receipt with Undo.
// Every word on the card is Counterphase's, built from the verb, the count and the mail found on this Mac; the model's
// text never appears here except a draft's recipient name and subject, which the reader asked for.

import SwiftUI
import CounterphaseCore

// MARK: - Words

/// The card's words, pure so they are tested.
public enum OmnibarCardCopy {
    public static let heading = "From what you said"
    public static let reading = "Reading that…"
    public static let unavailable = "That is not available here."
    public static let nothingTicked = "Nothing ticked."
    public static let tooLateToUndo = tooLateToUndo(in: .mail)
    public static func tooLateToUndo(in place: OmnibarPlace) -> String {
        switch place {
        case .mail: "Something newer was done since; undo it from Mail."
        case .feeds: "Something newer was done since; undo it from Feeds."
        }
    }
    public static let draftOpened = "Opened in New message. Nothing is sent until you send it."
    public static let cancelHelp = "Leave it: nothing is changed (Esc closes the card)"
    public static let note = "Nothing happens until you click."
    public static let openMailFirst = "Open the mail first."
    public static let openFeedFirst = "Open the item first."
    public static let clarifyGaveUp = "Could not work that out. Say it again in one go."
    public static let clarifyChipHelp = "Answers the question. Nothing happens until you confirm."
    public static let localFallbackHint = "Could not read that as a request, so it was asked as a question. Say it more plainly, or choose a larger model in Settings → AI & Usage."
    public static let assistantModelHelp = "Only your words, the date and the names of your calendars and lists go to the model for this. Your mail and feeds are matched on this Mac, and nothing changes until you confirm."

    /// One honest expectation line under Settings → AI & Usage → Assistant model.
    public static func assistantModelNote(for draft: SummaryDraft) -> String {
        switch draft.place {
        case .notNow:
            return "Without a model, the bar understands set phrases such as “remind me to…” and “archive today's newsletters”, not shorthand."
        case .onThisMac where draft.local == .apple:
            return "With Apple Intelligence, the bar currently understands set phrases such as “remind me to…” and “archive today's newsletters”, not shorthand. Choose the built-in model or a hosted model for natural-language requests."
        case .onThisMac, .withAPIKey:
            return "The bar reads requests like “archive today's newsletters” with this model. A larger model follows shorthand and long, mixed requests better; the built-in one is private and does well with short, clear ones."
        }
    }

    /// "2 events and 1 reminder".
    public static func agendaCount(_ a: AgendaExtraction) -> String {
        let e = a.events.count, r = a.reminders.count
        let events = e == 0 ? nil : "\(e) \(e == 1 ? "event" : "events")"
        let reminders = r == 0 ? nil : "\(r) \(r == 1 ? "reminder" : "reminders")"
        return [events, reminders].compactMap { $0 }.joined(separator: " and ")
    }

    public static func reviewOpened(_ a: AgendaExtraction) -> String { "Opened \(agendaCount(a)) to review" }

    public static func savedLine(_ n: Int) -> String { n == 1 ? "Saved 1 mail to your Reading list" : "Saved \(n) mails to your Reading list" }
    public static func savedBackLine(_ n: Int) -> String { n == 1 ? "Back in Mail and off the Reading list" : "All \(n) back in Mail and off the Reading list" }
    public static func savedFeedLine(_ n: Int) -> String { n == 1 ? "Saved 1 item to your Reading list" : "Saved \(n) items to your Reading list" }
    public static func savedFeedBackLine(_ n: Int) -> String { n == 1 ? "Back in Feeds and off the Reading list" : "All \(n) back in Feeds and off the Reading list" }

    /// The Held back noun key for a batch: the one category they share, else "selected" ("messages").
    public static func bulkCategory(_ mails: [MailItem]) -> String {
        let cats = Set(mails.map(\.category))
        return cats.count == 1 ? cats.first!.rawValue : "selected"
    }

    /// "newsletters", "receipt", "mails".
    public static func noun(_ p: OmnibarMailProposal, count n: Int) -> String {
        if let c = p.filter.category, c != .other { return HeldBulk.noun(c.rawValue, count: n) }
        return n == 1 ? "mail" : "mails"
    }

    /// "videos", "podcast", "posts", "articles", "newsletters", "items".
    public static func feedNoun(_ p: OmnibarMailProposal, count n: Int) -> String {
        if let m = p.filter.media {
            switch m {
            case .video: return n == 1 ? "video" : "videos"
            case .podcast: return n == 1 ? "podcast" : "podcasts"
            case .post: return n == 1 ? "post" : "posts"
            case .article: return n == 1 ? "article" : "articles"
            }
        }
        if p.filter.category == .newsletter { return n == 1 ? "newsletter" : "newsletters" }
        return n == 1 ? "item" : "items"
    }

    /// The one sender every mail shares, as the mail says it.
    static func sender(_ mails: [MailItem]) -> String? {
        let names = Set(mails.map { $0.from.trimmingCharacters(in: .whitespaces) })
        guard names.count == 1, let n = names.first, !n.isEmpty else { return nil }
        return String(n.prefix(60))
    }

    /// The one source every feed item shares, as the feed says it.
    static func feedSource(_ items: [SocialItem]) -> String? {
        let names = Set(items.map {
            let s = $0.sourceTitle.trimmingCharacters(in: .whitespaces)
            return s.isEmpty ? $0.creator.trimmingCharacters(in: .whitespaces) : s
        })
        guard names.count == 1, let n = names.first, !n.isEmpty else { return nil }
        return String(n.prefix(60))
    }

    /// " from Acme Plumbing today", " from today", "".
    static func qualifier(_ p: OmnibarMailProposal, mails: [MailItem]) -> String {
        var s = ""
        if p.filter.from != nil || p.filter.domain != nil, let who = sender(mails) { s += " from \(who)" }
        if let w = p.filter.received {
            // After a sender, "from" is not said twice: "from Acme Plumbing today".
            s += " " + (s.isEmpty || w == .olderThanWeek ? w.phrase : String(w.phrase.dropFirst("from ".count)))
        }
        return s
    }

    /// " from North News today", " from today", "".
    static func feedQualifier(_ p: OmnibarMailProposal, items: [SocialItem]) -> String {
        var s = ""
        if p.filter.from != nil || p.filter.domain != nil, let who = feedSource(items) { s += " from \(who)" }
        if let w = p.filter.received {
            s += " " + (s.isEmpty || w == .olderThanWeek ? w.phrase : String(w.phrase.dropFirst("from ".count)))
        }
        return s
    }

    /// Echoes `phrase` only when every meaningful term of it appears in the words the reader typed.
    static func echoed(_ phrase: String?, in words: String) -> String? {
        guard let phrase else { return nil }
        let trimmed = phrase.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        let terms = OmnibarMailResolver.terms(trimmed)
        guard !terms.isEmpty else { return nil }
        let typed = Set(OmnibarMailResolver.tokens(words))
        guard terms.allSatisfy({ typed.contains($0) }) else { return nil }
        return String(trimmed.prefix(60))
    }

    /// "Nothing from North News in Mail or Feeds.", "No videos from Ada today in Feeds.",
    /// "No newsletters from today in your inbox.", "No mail like that in your inbox."
    public static func nothingMatched(_ p: OmnibarMailProposal, looked: [OmnibarPlace] = [.mail], words: String = "") -> String {
        let hasMail = looked.contains(.mail)
        let hasFeeds = looked.contains(.feeds)
        if p.filter.this {
            return (hasFeeds && !hasMail) ? "That item is not in Feeds." : "That mail is not in your inbox."
        }
        let wherePhrase: String
        if hasMail && hasFeeds {
            wherePhrase = "in Mail or Feeds"
        } else if hasFeeds {
            wherePhrase = "in Feeds"
        } else {
            wherePhrase = "in your inbox"
        }
        let whoVal = echoed(p.filter.from, in: words) ?? echoed(p.filter.domain, in: words)
        let who = whoVal.map { " from \($0)" } ?? ""
        let about = echoed(p.filter.about, in: words).map { " about \u{201C}\($0)\u{201D}" } ?? ""
        let when: String
        if let w = p.filter.received {
            when = " " + (!who.isEmpty && w != .olderThanWeek ? String(w.phrase.dropFirst("from ".count)) : w.phrase)
        } else {
            when = ""
        }
        let what: String
        if p.filter.media != nil {
            what = feedNoun(p, count: 2)
        } else if let c = p.filter.category, c != .other {
            what = HeldBulk.noun(c.rawValue, count: 2)
        } else if hasMail && hasFeeds {
            what = ""
        } else if hasFeeds {
            what = "items"
        } else {
            what = "mail"
        }
        if what.isEmpty {
            if who.isEmpty && about.isEmpty && when.isEmpty {
                return "Nothing like that \(wherePhrase)."
            }
            return "Nothing\(who)\(about)\(when) \(wherePhrase)."
        }
        if (what == "mail" || what == "items") && who.isEmpty && about.isEmpty && when.isEmpty {
            return "No \(what) like that \(wherePhrase)."
        }
        return "No \(what)\(who)\(about)\(when) \(wherePhrase)."
    }

    /// Note shown when a named place was empty and the proposal fell over to the other place:
    /// e.g. "Nothing from North News in your inbox. These are in Feeds."
    public static func foundElsewhere(_ p: OmnibarMailProposal, asked: OmnibarPlace, found: OmnibarPlace, words: String = "") -> String {
        let whereAsked = asked == .feeds ? "in Feeds" : "in your inbox"
        let whoVal = echoed(p.filter.from, in: words) ?? echoed(p.filter.domain, in: words)
        let miss: String
        if p.filter.media == nil && (p.filter.category == nil || p.filter.category == .other), let who = whoVal {
            miss = "Nothing from \(who) \(whereAsked)."
        } else {
            miss = nothingMatched(p, looked: [asked], words: words)
        }
        let whereFound = found == .feeds ? "in Feeds" : "in your inbox"
        return "\(miss) These are \(whereFound)."
    }

    /// The row's title.
    public static func title(_ row: OmnibarPlanModel.Row) -> String {
        switch row.kind {
        case .agenda(let a):
            return agendaCount(a)
        case .draft(let d):
            return d.to.isEmpty ? "New email" : "Email to \(d.to)"
        case .mail(let p):
            let mails = row.candidates.compactMap(\.mailItem)
            let n = mails.count
            let place = row.isFallback ? " in your inbox" : ""
            switch p.tool {
            case .archiveMail: return "Archive \(n) \(noun(p, count: n))\(place)\(qualifier(p, mails: mails))"
            case .saveReadingList: return "Save \(n) \(noun(p, count: n))\(place)\(qualifier(p, mails: mails)) to your Reading list"
            case .trackMail:
                if n > 1 { return "Which one to track?" }
                return "Track and archive the mail" + (sender(mails).map { " from \($0)" } ?? "")
            case .emailDraft, .agendaItems: return ""
            }
        case .feed(let p):
            let items = row.candidates.compactMap(\.feedItem)
            let n = items.count
            let nounStr = feedNoun(p, count: n)
            let qual = feedQualifier(p, items: items)
            switch p.tool {
            case .archiveMail:
                return "Archive \(n) \(nounStr) in Feeds\(qual)"
            case .saveReadingList:
                let inFeeds = (p.filter.media == nil || row.isFallback) ? " in Feeds" : ""
                return "Save \(n) \(nounStr)\(inFeeds)\(qual) to your Reading list"
            case .trackMail, .emailDraft, .agendaItems: return ""
            }
        }
    }

    /// The row's button: names the act and the number.
    public static func button(_ row: OmnibarPlanModel.Row) -> String {
        switch row.kind {
        case .agenda: return "Review…"
        case .draft: return "Open draft"
        case .mail(let p):
            let k = row.picked.count
            switch p.tool {
            case .archiveMail: return "Archive \(k)"
            case .trackMail: return "Track and archive"
            case .saveReadingList: return "Save \(k) to Reading list"
            case .emailDraft, .agendaItems: return ""
            }
        case .feed(let p):
            let k = row.pickedFeed.count
            switch p.tool {
            case .archiveMail: return "Archive \(k)"
            case .saveReadingList: return "Save \(k) to Reading list"
            case .trackMail, .emailDraft, .agendaItems: return ""
            }
        }
    }

    /// Hover on the button: what it does, and what it never does.
    public static func help(_ row: OmnibarPlanModel.Row) -> String {
        switch row.kind {
        case .agenda: return "Opens the review sheet. Nothing is added until you press Add there"
        case .draft: return "Opens New message with this draft. Nothing is sent until you send it"
        case .mail(let p):
            switch p.tool {
            case .archiveMail: return "Archives the ticked mail in your mailbox, as E does. Undo brings it back (Z)"
            case .trackMail: return "Tracks this conversation and archives it until the check-in day, as W does. Undo (Z)"
            case .saveReadingList: return "Saves the ticked mail to your Reading list; your mailbox is not changed. Undo (Z)"
            case .emailDraft, .agendaItems: return ""
            }
        case .feed(let p):
            switch p.tool {
            case .archiveMail: return "Archives the ticked items in Feeds, as E does. Undo brings them back (Z)"
            case .saveReadingList: return "Saves the ticked items to your Reading list and takes them out of Feeds. Undo (Z)"
            case .trackMail, .emailDraft, .agendaItems: return ""
            }
        }
    }

    /// "and 9 more" under the first rows; "Only the newest 100" when the match was capped.
    public static func more(_ row: OmnibarPlanModel.Row, shown: Int) -> String? {
        let hidden = row.candidates.count - shown
        var parts: [String] = []
        if hidden > 0 { parts.append("and \(hidden) more") }
        if row.total > row.candidates.count { parts.append("only the newest \(row.candidates.count)") }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    public static func symbol(_ row: OmnibarPlanModel.Row) -> String {
        switch row.kind {
        case .agenda: return "calendar"
        case .draft: return "square.and.pencil"
        case .mail(let p), .feed(let p):
            switch p.tool {
            case .archiveMail: return "archivebox"
            case .trackMail: return "binoculars"
            case .saveReadingList: return "bookmark"
            case .emailDraft, .agendaItems: return "envelope"
            }
        }
    }
}

// MARK: - The card

public struct OmnibarActionCard: View {
    @Environment(\.apPalette) private var p
    @Bindable var plan: OmnibarPlanModel
    var tint: Color
    var onClose: () -> Void

    public init(plan: OmnibarPlanModel, tint: Color, onClose: @escaping () -> Void) {
        self.plan = plan; self.tint = tint; self.onClose = onClose
    }

    public var body: some View {
        HStack(alignment: .top, spacing: 8) {
            VStack(alignment: .leading, spacing: 8) {
                if let heading = plan.heading {
                    Text(heading).font(APType.chip).foregroundStyle(p.dim)
                }
                ForEach(plan.rows.filter { $0.status != .dismissed }) { row in
                    rowView(row, single: plan.rows.count == 1)
                }
                ForEach(plan.notes, id: \.self) { note in
                    Text(note).font(APType.meta).foregroundStyle(p.dim).fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Button(action: onClose) {
                Image(systemName: "xmark")
                    .font(.system(size: 9.5, weight: .bold))
                    .foregroundStyle(p.faint)
                    .frame(width: 18, height: 18)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help("Close (Esc). Nothing still waiting is done")
            .accessibilityLabel(Text("Close"))
        }
        .padding(.vertical, 9).padding(.horizontal, 12)
        .background(RoundedRectangle(cornerRadius: APRadius.voice, style: .continuous).fill(p.voiceBackground))
        .overlay(RoundedRectangle(cornerRadius: APRadius.voice, style: .continuous).strokeBorder(p.voiceLine, lineWidth: 1))
        .transition(.opacity)
    }

    @ViewBuilder private func rowView(_ row: OmnibarPlanModel.Row, single: Bool) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Image(systemName: OmnibarCardCopy.symbol(row))
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(tint)
                    .frame(width: 16)
                VStack(alignment: .leading, spacing: 2) {
                    Text(OmnibarCardCopy.title(row))
                        .font(APType.row.weight(.medium))
                        .foregroundStyle(p.ink)
                        .lineLimit(1)
                    if case .draft(let d) = row.kind, !d.subject.isEmpty {
                        Text(d.subject).font(APType.meta).foregroundStyle(p.dim).lineLimit(1)
                    }
                }
                if row.hasCandidates, !single, row.isWaiting {
                    Button { plan.toggleExpanded(row.id) } label: {
                        Image(systemName: row.expanded ? "chevron.up" : "chevron.down")
                            .font(.system(size: 9.5, weight: .semibold)).foregroundStyle(p.dim)
                    }
                    .buttonStyle(.plain)
                    .help(row.expanded ? "Hide the items" : "Show the items")
                }
                Spacer(minLength: 8)
                trailing(row)
            }
            if row.hasCandidates, row.isWaiting, single || row.expanded {
                mailList(row)
            }
        }
    }

    @ViewBuilder private func trailing(_ row: OmnibarPlanModel.Row) -> some View {
        switch row.status {
        case .waiting:
            HStack(spacing: 6) {
                PillButton("Cancel", compact: true, help: OmnibarCardCopy.cancelHelp) { plan.dismiss(row.id) }
                let confirm = PillButton(OmnibarCardCopy.button(row), primary: tint, compact: true,
                                         help: OmnibarCardCopy.help(row) + " (⌘↩)") { plan.confirm(row.id) }
                    .disabled(row.hasCandidates && row.pickedCount == 0)
                if plan.nextWaiting?.id == row.id {
                    confirm.keyboardShortcut(.return, modifiers: .command)
                } else {
                    confirm
                }
            }
        case .running:
            WorkingDots(tint: tint)
        case .done(let line):
            HStack(spacing: 6) {
                Text(line).font(APType.meta).foregroundStyle(p.dim).lineLimit(1)
                if row.canUndo {
                    PillButton("Undo", compact: true, help: "Take it back (Z in the empty bar)") { plan.undo(row.id) }
                }
            }
        case .failed(let line), .undone(let line):
            Text(line).font(APType.meta).foregroundStyle(p.dim).lineLimit(1)
        case .dismissed:
            EmptyView()
        }
    }

    @ViewBuilder private func mailList(_ row: OmnibarPlanModel.Row) -> some View {
        let shown = row.expanded || row.candidates.count <= OmnibarPlanModel.shownMails ? row.candidates
            : Array(row.candidates.prefix(OmnibarPlanModel.shownMails))
        let list = VStack(alignment: .leading, spacing: 3) {
            ForEach(shown) { c in candidateRow(row, c) }
            if let more = OmnibarCardCopy.more(row, shown: shown.count) {
                Button { plan.toggleExpanded(row.id) } label: {
                    Text(more).font(APType.meta).foregroundStyle(tint)
                }
                .buttonStyle(.plain)
                .disabled(row.expanded)
            }
        }
        .padding(.leading, 24)
        if row.expanded, row.candidates.count > OmnibarPlanModel.shownMails {
            ScrollView { list }.frame(maxHeight: 220)
        } else {
            list
        }
    }

    private func candidateRow(_ row: OmnibarPlanModel.Row, _ c: OmnibarPlanModel.Candidate) -> some View {
        Button { plan.toggle(row: row.id, mail: c.id) } label: {
            HStack(spacing: 8) {
                Image(systemName: c.ticked && c.refusal == nil ? "checkmark.square.fill" : "square")
                    .font(.system(size: 11.5)).foregroundStyle(c.refusal == nil ? tint : p.faint)
                Text(c.who).font(APType.meta.weight(.medium)).foregroundStyle(p.ink).lineLimit(1).frame(maxWidth: 150, alignment: .leading)
                Text(c.refusal ?? c.what).font(APType.meta).foregroundStyle(p.dim).lineLimit(1)
                Spacer(minLength: 6)
                Text(Self.time(c.ts)).font(APType.time.monospacedDigit()).foregroundStyle(p.faint)
            }
            .opacity(c.refusal == nil ? 1 : 0.55)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(c.refusal != nil)
        .accessibilityLabel(Text("\(c.ticked ? "Ticked" : "Not ticked"): \(c.who), \(c.what)"))
    }

    static func time(_ ts: Timestamp) -> String {
        let d = Date(timeIntervalSince1970: TimeInterval(ts))
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.dateFormat = Calendar.current.isDateInToday(d) ? "HH:mm" : "d MMM"
        return f.string(from: d)
    }
}

// MARK: - Clarify card

/// One short clarifying question and up to three compact quick-reply chips (Omnibar v3).
/// Clicking a chip re-runs the router with the original words and this answer; nothing executes until a card row is confirmed.
public struct OmnibarClarifyCard: View {
    @Environment(\.apPalette) private var p
    var clarify: AskModel.PendingClarify
    var tint: Color
    var onPick: (String) -> Void
    var onClose: () -> Void

    public init(clarify: AskModel.PendingClarify, tint: Color, onPick: @escaping (String) -> Void, onClose: @escaping () -> Void) {
        self.clarify = clarify; self.tint = tint; self.onPick = onPick; self.onClose = onClose
    }

    public var body: some View {
        HStack(alignment: .top, spacing: 8) {
            VStack(alignment: .leading, spacing: 8) {
                Text(clarify.question)
                    .font(APType.row)
                    .foregroundStyle(p.ink)
                    .lineLimit(2)
                    .fixedSize(horizontal: false, vertical: true)
                if !clarify.options.isEmpty {
                    HStack(spacing: 6) {
                        ForEach(clarify.options, id: \.self) { option in
                            PillButton(option, compact: true, help: OmnibarCardCopy.clarifyChipHelp) {
                                onPick(option)
                            }
                        }
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Button(action: onClose) {
                Image(systemName: "xmark")
                    .font(.system(size: 9.5, weight: .bold))
                    .foregroundStyle(p.faint)
                    .frame(width: 18, height: 18)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help("Close (Esc). Nothing is changed")
            .accessibilityLabel(Text("Close"))
        }
        .padding(.vertical, 9).padding(.horizontal, 12)
        .background(RoundedRectangle(cornerRadius: APRadius.voice, style: .continuous).fill(p.voiceBackground))
        .overlay(RoundedRectangle(cornerRadius: APRadius.voice, style: .continuous).strokeBorder(p.voiceLine, lineWidth: 1))
        .transition(.opacity)
    }
}
