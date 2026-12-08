// How Mail and Feeds reach the Reading list: one saved item built from a mail or a feed item (with the text kept, so
// it still reads once the feed drops it or the mail is archived), the save action rows and readers use, and where a
// saved item's body comes from (Mail's loaded copy, the feed's markup) and how it opens in Focus reading, by choice.

import SwiftUI
import CounterphaseCore
import CounterphaseStore

// MARK: - Building a saved item

public enum SavedDraft {
    /// Kept text is cut here: enough for any article, small enough for the row.
    public static let maxText = ReadingListCopy.maxSnapshotText

    /// A mail: a newsletter (or Worth reading) is a newsletter, anything else a mail. The body's text when it has
    /// arrived, else the snippet; the gist is the summary's first sentence.
    public static func mail(_ m: MailItem, html: String?, storedText: String? = nil) -> SavedItem {
        let body = fullText(storedText) ?? fullText(html.map(MessageBodyPolicy.plainText))
        let text = body ?? ReadableText.clean(m.snippet)
        let kind: SavedKind = m.category == .newsletter || m.lane == .worthReading ? .newsletter : .mail
        return SavedItem(ref: CounterphaseStore.mailReadingKey(m.id), kind: kind, title: m.subject.isEmpty ? "(no subject)" : m.subject,
                         source: m.from.isEmpty ? m.addr : m.from, mailID: m.id, text: String(text.prefix(maxText)),
                         published: Date(timeIntervalSince1970: TimeInterval(m.ts)), saved: Date(),
                         gist: ReadableText.clean(MailPresentation.gistLine(for: m)), minutes: body.flatMap(ReadingListCopy.readingMinutes))
    }

    fileprivate static func fullText(_ text: String?) -> String? {
        guard let text, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        return text
    }

    /// The kind a feed item is saved as: its feed's kind, or a video when the link is a video page.
    public static func kind(_ i: SocialItem) -> SavedKind {
        switch i.kind {
        case .video: return .video
        case .podcast: return .podcast
        case .post: return .post
        case .newsletter: return .newsletter
        case .blog, .hackernews, .topic: return VideoEmbed.isVideoPage(i.link) ? .video : .article
        }
    }

    public static func feed(_ i: SocialItem, favourite: Bool = false) -> SavedItem {
        let kind = kind(i)
        let text = ReadableText.clean(i.text).trimmingCharacters(in: .whitespacesAndNewlines)
        let minutes: Int? = if kind.isReading {
            ReadingListCopy.readingMinutes(text)
        } else {
            i.duration.flatMap { $0 > 0 ? max(1, ($0 + 30) / 60) : nil }
        }
        let image = i.image ?? (kind == .video ? FeedVideo.of(i)?.thumbnail : nil)
        return SavedItem(ref: KnowledgeSubject.feed(i).key, kind: kind, title: i.title.isEmpty ? i.creator : i.title,
                         source: i.sourceTitle.isEmpty ? i.creator : i.sourceTitle, url: i.link, feedID: i.feedID, feedItemID: i.id,
                         image: image, text: String(text.prefix(maxText)), published: i.published, saved: Date(), gist: ReadableText.clean(i.gist),
                         minutes: minutes, favourite: favourite,
                         lift: i.lift.map { max(1, $0.score) } ?? (i.interest == nil ? 0 : 1), episode: i.episode)
    }
}

extension KnowledgeSubject {
    /// A saved item for Summarise, Hand to agent and Save to knowledge: the live mail or feed item when it is still
    /// here, else one built from the saved row (its key unchanged, so notes and highlights follow it).
    public static func saved(_ s: SavedItem) -> KnowledgeSubject {
        if let mailID = s.mailID {
            return KnowledgeSubject(key: s.ref, kind: .mail, title: s.title, author: s.source,
                                    date: s.published ?? s.saved, mailID: mailID)
        }
        return KnowledgeSubject(key: s.ref, kind: .feed, title: s.title, author: s.source, url: s.url, date: s.published ?? s.saved)
    }
}

// MARK: - The save action

/// "Read later" / "Watch later" from a row or a reader, and whether the item is on the list now. The shell provides
/// it; nil in previews without a shell.
public struct ReadLaterAction: Sendable {
    let saveMail: @MainActor @Sendable (MailItem) -> Void
    let saveFeed: @MainActor @Sendable (SocialItem) -> Void
    /// On the list now, by knowledge key: `ReadingListModel.savedRefs`, so a view reading it redraws when it changes.
    let savedRef: @MainActor @Sendable (String) -> Bool
    let removeMail: @MainActor @Sendable (MailItem) -> Void
    let removeFeed: @MainActor @Sendable (SocialItem) -> Void

    public init(mail: @escaping @MainActor @Sendable (MailItem) -> Void, feed: @escaping @MainActor @Sendable (SocialItem) -> Void,
                isSaved: @escaping @MainActor @Sendable (String) -> Bool = { _ in false },
                removeMail: @escaping @MainActor @Sendable (MailItem) -> Void = { _ in },
                removeFeed: @escaping @MainActor @Sendable (SocialItem) -> Void = { _ in }) {
        saveMail = mail; saveFeed = feed; savedRef = isSaved; self.removeMail = removeMail; self.removeFeed = removeFeed
    }
    @MainActor public func callAsFunction(_ m: MailItem) { saveMail(m) }
    @MainActor public func callAsFunction(_ i: SocialItem) { saveFeed(i) }

    @MainActor public func isSaved(_ m: MailItem) -> Bool { savedRef(CounterphaseStore.mailReadingKey(m.id)) }
    @MainActor public func isSaved(_ i: SocialItem) -> Bool { savedRef(KnowledgeSubject.feed(i).key) }

    /// Saves it, or takes it off the list when it is already there: the pill's click.
    @MainActor public func toggle(_ m: MailItem) { if isSaved(m) { removeMail(m) } else { saveMail(m) } }
    @MainActor public func toggle(_ i: SocialItem) { if isSaved(i) { removeFeed(i) } else { saveFeed(i) } }

    /// The pill for a mail or a feed item, in its state now.
    @MainActor public func pill(_ m: MailItem, tint: Color) -> PillSpec {
        ReadLaterPill.spec(kind: .mail, saved: isSaved(m), tint: tint) { toggle(m) }
    }
    @MainActor public func pill(_ i: SocialItem, tint: Color) -> PillSpec {
        ReadLaterPill.spec(kind: SavedDraft.kind(i), saved: isSaved(i), tint: tint) { toggle(i) }
    }
}

private struct ReadLaterKey: EnvironmentKey { static let defaultValue: ReadLaterAction? = nil }

extension EnvironmentValues {
    public var readLater: ReadLaterAction? {
        get { self[ReadLaterKey.self] }
        set { self[ReadLaterKey.self] = newValue }
    }
}

extension ActionCommand {
    /// "Read later", "Watch later", "Listen later" (Q). Not Mail's Later (L), which snoozes. The bookmark is the
    /// Reading list tab's own symbol.
    public static func saveForLater(_ kind: SavedKind) -> ActionCommand {
        ActionCommand("readLater", kind.saveLabel, symbol: ReadingListCopy.symbol, key: ReadingListCopy.key,
                      help: "Save it to your Reading list for later. It leaves this list; Undo brings it back")
    }

    /// The same pill once the item is on the list: the filled bookmark, "In Reading list"; a click takes it out.
    /// No key: Q only ever saves.
    public static let inReadingList = ActionCommand("readLater", ReadingListCopy.inListTitle, symbol: ReadingListCopy.savedSymbol,
                                                    key: nil, help: "Click to take it out")
}

/// The Read later pill in both states. Pure, so titles, symbols and hover text are tested.
public enum ReadLaterPill {
    public static func command(kind: SavedKind, saved: Bool) -> ActionCommand {
        saved ? .inReadingList : .saveForLater(kind)
    }

    /// Saved: filled and tinted with the Reading list's colour (`tint`), so it reads as done at a glance.
    public static func spec(kind: SavedKind, saved: Bool, tint: Color, action: @escaping () -> Void) -> PillSpec {
        command(kind: kind, saved: saved).spec(primary: saved ? tint : nil, action: action)
    }
}

/// "Read later" as a context-menu item, or "Remove from Reading list" when the item is on the list.
struct ReadLaterMenuItem: View {
    @Environment(\.readLater) private var readLater
    var mail: MailItem?
    var feed: SocialItem?
    init(mail: MailItem) { self.mail = mail }
    init(feed: SocialItem) { self.feed = feed }
    var body: some View {
        if let readLater {
            if let mail { Button(Self.title(kind: .mail, saved: readLater.isSaved(mail))) { readLater.toggle(mail) } }
            if let feed { Button(Self.title(kind: SavedDraft.kind(feed), saved: readLater.isSaved(feed))) { readLater.toggle(feed) } }
        }
    }

    static func title(kind: SavedKind, saved: Bool) -> String { saved ? ReadingListCopy.removeTitle : kind.saveLabel }
}

/// What Undo says after a Read later took the item out of Mail or Feeds.
public enum ReadingAside {
    public static func backLine(_ outcome: SaveOutcome, in place: String) -> String {
        if case .already = outcome { return "Back in \(place)" }
        return "Back in \(place) and off the Reading list"
    }
}

// MARK: - Shell

extension ShellModel {
    /// Saves a mail for later, with its body's text when it has arrived. Since 3 December 2026 the mail then leaves
    /// Mail's list (hidden in Counterphase only; the mailbox is not touched) and the next one takes its place; Undo
    /// shows it again and takes the save back. The Reading list keeps its own copy of the text.
    func readingDraft(_ m: MailItem) -> SavedItem {
        let text = SavedDraft.fullText(try? readingList.store.bodyText(msgID: m.id))
        return SavedDraft.mail(m, html: text == nil ? mail.body(m) : nil, storedText: text)
    }

    public func saveForLater(_ m: MailItem) {
        let (text, outcome) = readingList.saveReporting(readingDraft(m))
        guard let outcome else { mail.status = text; return }
        let list = readingList
        mail.setAside(m, notice: text) {
            list.undoSave(outcome)
            return ReadingAside.backLine(outcome, in: "Mail")
        }
    }

    /// The same for a feed item: it leaves Feeds (stored as archived) without a "not for me" signal.
    public func saveForLater(_ i: SocialItem) {
        let draft = SavedDraft.feed(i, favourite: social.isFavourite(.source, i) || social.isFavourite(.author, i))
        let (text, outcome) = readingList.saveReporting(draft)
        guard let outcome else { social.saved(laterNotice: text); return }
        let list = readingList
        social.setAside(i, notice: text) {
            list.undoSave(outcome)
            return ReadingAside.backLine(outcome, in: "Feeds")
        }
    }

    /// Takes a mail off the Reading list from Mail (the pill or the menu); it stays in Mail.
    public func removeFromReadingList(_ m: MailItem) {
        if let text = readingList.remove(ref: CounterphaseStore.mailReadingKey(m.id)) { mail.status = text }
    }

    public func removeFromReadingList(_ i: SocialItem) {
        if let text = readingList.remove(ref: KnowledgeSubject.feed(i).key) { social.saved(laterNotice: text) }
    }

    var readLaterAction: ReadLaterAction {
        let list = readingList
        return ReadLaterAction(
            mail: { [weak self] m in
                self?.mail.noteNewsletter(.saved, m)
                self?.saveForLater(m)
            },
            feed: { [weak self] i in
                self?.social.note(.saved, i)
                self?.saveForLater(i)
            },
            isSaved: { list.isSaved(ref: $0) },
            removeMail: { [weak self] m in self?.removeFromReadingList(m) },
            removeFeed: { [weak self] i in self?.removeFromReadingList(i) }
        )
    }

    /// Focus reading for a saved item (F, the Focus pill). A mail opens from the store's copy whether or not it is still in the inbox
    /// (its body is kept while it is saved); its kept text stands in when the body never arrived. A feed item opens
    /// from its kept text, keyed as Feeds keys it, so highlights are shared. The tab stays the Reading list.
    func openSavedInFocus(_ s: SavedItem) {
        let ts = Int((s.published ?? s.saved).timeIntervalSince1970)
        if let id = s.mailID {
            var item = mail.items.first { $0.id == id }
                ?? MailItem(id: id, mid: s.ref, from: s.source, subject: s.title, ts: ts, inbox: false,
                            kind: .content, snippet: s.text)
            let kept = ReadableText.clean(s.text)
            if item.snippet.count < kept.count { item.snippet = kept }
            focus.open(item, html: mail.body(item), highlightKey: s.ref)
            return
        }
        let reading = MailItem(id: -(s.feedItemID ?? s.id), mid: s.ref, from: s.source, subject: s.title, ts: ts, inbox: false,
                               kind: .content, snippet: ReadableText.clean(s.text))
        focus.open(reading, html: nil)
    }

    /// Save to knowledge for a saved item: the article itself goes to the Knowledge folder (Summarise is the other path,
    /// which saves the summary and your note from its panel).
    func saveSavedToKnowledge(_ s: SavedItem) {
        let subject = KnowledgeSubject.saved(s)
        Task { [weak self] in
            guard let self else { return }
            let line = await self.knowledge.saveItem(subject)
            self.readingList.say(line)
        }
    }

    func wireReadingList() {
        readingList.openFocus = { [weak self] s in self?.openSavedInFocus(s) }
        readingList.saveToKnowledge = { [weak self] s in self?.saveSavedToKnowledge(s) }
        // The reader on the right: a saved mail's body when Mail has it loaded (the runtime reads it from the store
        // otherwise), a feed item's markup while the feed has it.
        readingList.mailBody = { [weak self] id in
            guard let self else { return nil }
            return self.mail.body(self.mail.items.first { $0.id == id } ?? MailItem(id: id, mid: "", from: "", subject: "", ts: 0))
        }
        readingList.feedArticleHTML = { [weak self] id in self?.social.articleHTML(id) }
        mail.saveForLater = { [weak self] m in self?.mail.noteNewsletter(.saved, m); self?.saveForLater(m) }   // a newsletter teaches Feeds
        social.saveForLater = { [weak self] i in self?.social.note(.saved, i); self?.saveForLater(i) }   // Feeds learns from it
        readingList.onLearningSignal = { [weak self] saved, kind in
            self?.recordReadingListSignal(saved, kind: kind)
        }
    }

    /// Teaches Feeds when an external link is saved to Reading list or any saved item is marked Done.
    /// Personal mail is skipped; newsletters respect Settings → Feeds → Learn from newsletters in Mail.
    func recordReadingListSignal(_ saved: SavedItem, kind: FeedSignalKind) {
        if let feedID = saved.feedItemID, let live = social.items.first(where: { $0.id == feedID }) {
            social.note(kind, live)
            return
        }
        if saved.mailID != nil {
            guard saved.kind == .newsletter, FeedLearningSettings.learnsFromMail() else { return }
        }
        let rawSource = saved.source.trimmingCharacters(in: .whitespacesAndNewlines)
        let source = rawSource.isEmpty ? (saved.url?.host(percentEncoded: false) ?? "") : rawSource
        guard !source.isEmpty else { return }
        let isMail = saved.mailID != nil
        let signal = FeedSignal(
            ts: Int(social.now().timeIntervalSince1970),
            itemID: saved.feedItemID ?? 0,
            source: source,
            topics: [],
            kind: kind,
            fromMail: isMail,
            title: isMail ? "" : saved.title
        )
        social.recordSignals?([signal])
    }
}
