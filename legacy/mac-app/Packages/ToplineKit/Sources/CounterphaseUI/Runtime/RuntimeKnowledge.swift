// R4: the runtime's Knowledge services. The deep summary uses the same "Summaries and drafts" route as the gist
// (deps.summaries: a local server, Apple on-device, or a hosted model the user consented to; `ConfiguredModel`
// cannot be built otherwise). Article text comes from the reader's own extraction, so headings survive.

import Foundation
import AppKit
import GRDB
import CounterphaseConfig
import CounterphaseCore
import CounterphaseMail
import CounterphaseModels
import CounterphaseStore
import CounterphaseDispatch

@MainActor
final class StoreKnowledgeServices: KnowledgeServices {
    let store: CounterphaseStore
    let config: ConfigCenter
    let model: @MainActor () -> ConfiguredModel?
    let timeZone: TimeZone
    let now: @Sendable () -> Date
    /// Reads one event or reminder in full for its hand-over (Knowledge/HandoverCalendarContext.swift). Nil: what the
    /// row knows goes.
    var calendarDetails: (any CalendarDetails)?
    /// Link-only feed items read through to their article (Social/LinkedArticleReader.swift); tests pass their own.
    var articles: LinkedArticleReader = .shared

    init(store: CounterphaseStore, config: ConfigCenter, timeZone: TimeZone, now: @escaping @Sendable () -> Date,
         model: @escaping @MainActor () -> ConfiguredModel?) {
        self.store = store; self.config = config; self.timeZone = timeZone; self.now = now; self.model = model
    }

    var stamp: Timestamp { Timestamp(now().timeIntervalSince1970) }

    var summaryModelName: String? { model()?.route.model }

    /// Your guidance for deep summaries (Settings → Knowledge → Summaries); empty for the default.
    var summaryGuidance: String { Self.loadSettings(store).summaryGuidance }

    func cachedSummary(_ key: String) -> DeepSummaryResult? {
        if isPodcastEpisode(key) {
            let transcript = (try? store.episodeTranscript(ref: key)) ?? nil
            let variant = PodcastTranscriptPrompt.summaryVariant(for: transcript)
            let version = DeepSummaryPrompt.version(guidance: summaryGuidance, variant: variant)
            let summaries = DeepSummaryStore(store.db)
            let row = summaryModelName.flatMap { (try? summaries.row(item: key, model: $0, version: version)) ?? nil }
                ?? (try? summaries.row(item: key, version: version)) ?? nil
            return row.map {
                DeepSummaryResult(summary: $0.summary, model: $0.model, cached: true,
                                  note: PodcastTranscriptPrompt.summaryNote(for: transcript))
            }
        }
        // A link-only item: only a summary of its article (or of its listing, the page unreadable) stands; one made
        // from the stub before 7 December is never shown.
        let pointer = Self.feedIDs(key).flatMap { LinkedFeedItems.pointer(itemID: $0.item, store: store) }?.pointer
        let variants = pointer != nil ? [Self.linkedVariant, Self.linkOnlyVariant] : [""]
        let summaries = DeepSummaryStore(store.db)
        for v in variants {
            let version = DeepSummaryPrompt.version(guidance: summaryGuidance, variant: v)
            // `best` falls back to any version of the prompt family, which would bring the stub's summary back: a
            // link-only item reads its own variant only.
            let row = v.isEmpty ? (try? summaries.best(item: key, model: summaryModelName, version: version)) ?? nil
                : (summaryModelName.flatMap { (try? summaries.row(item: key, model: $0, version: version)) ?? nil }
                    ?? (try? summaries.row(item: key, version: version)) ?? nil)
            if let row {
                return DeepSummaryResult(summary: row.summary, model: row.model, cached: true,
                                         note: v == Self.linkOnlyVariant ? pointer.map(LinkedArticle.unreadNote) : nil)
            }
        }
        return nil
    }

    private func isPodcastEpisode(_ key: String) -> Bool {
        let found = try? store.db.read { db -> Bool in
            if let ids = Self.feedIDs(key),
               let ep = try String.fetchOne(db, sql: "SELECT episode FROM feed_item WHERE id = ? AND feed_id = ?",
                                            arguments: [ids.item, ids.feed]), !ep.isEmpty {
                return true
            }
            return try String.fetchOne(db, sql: "SELECT episode FROM saved_item WHERE ref = ?", arguments: [key])
                .map { !$0.isEmpty } ?? false
        }
        return found == true
    }

    static let linkedVariant = "linked"
    static let linkOnlyVariant = "link-only"

    /// "feed:<feed>:<item>" → the two ids.
    static func feedIDs(_ key: String) -> (feed: Int64, item: Int64)? {
        let parts = key.split(separator: ":")
        guard parts.count == 3, parts[0] == "feed", let f = Int64(parts[1]), let i = Int64(parts[2]) else { return nil }
        return (f, i)
    }

    /// Reader-mode text with "#" headings, so the summary can follow the article's own sections.
    nonisolated static func articleText(html: String?, plain: String?) -> String? {
        if let html, !html.isEmpty {
            let doc = ReaderExtract.extract(html: html)
            let text = doc.blocks.compactMap { b -> String? in
                switch b {
                case .heading(let level, let t): String(repeating: "#", count: min(max(level, 1), 6)) + " " + t
                case .paragraph(let t): t
                case .quote(let t): "> " + t
                case .listItem(let ordered, let index, let t): (ordered ? "\(index). " : "- ") + t
                case .caption: nil
                case .image, .rule: nil
                }
            }.joined(separator: "\n\n")
            if !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return text }
        }
        return plain.map(ReadableText.clean).flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 }
    }

    /// The editorial links a newsletter mail points to, for explicit Summarise to read through. Only for newsletters:
    /// the stored category says so, or the raw headers carry `List-Id:` / `List-Unsubscribe:`. Personal and
    /// transactional mail (one-click confirm, reset and RSVP links) is never read through. Off the main actor.
    nonisolated static func digestLinks(store: CounterphaseStore, mailID: Int64, plainText: String,
                                        subject: String) -> [DigestArticleLink] {
        guard let body = (try? store.body(msgID: mailID)) ?? nil else { return [] }
        let category = try? store.db.read {
            try String.fetchOne($0, sql: "SELECT category FROM decision WHERE msg_id = ?", arguments: [mailID])
        }
        guard category == MailCategory.newsletter.rawValue || isMailingList(raw: body.raw) else { return [] }
        let html = MailMIME.extract(body.raw).html
        return MailDigestLinks.topArticles(html: html, plainText: plainText, subject: subject, limit: 3)
            .filter { PublicHost.isPublic($0.url.host(percentEncoded: false) ?? "") }
    }

    /// Whether the header section of a raw RFC 822 message names a mailing list (`List-Id:` or `List-Unsubscribe:`).
    nonisolated static func isMailingList(raw: Data) -> Bool {
        let head = raw.prefix(64 * 1024)
        let end = head.firstRange(of: Data("\r\n\r\n".utf8))?.lowerBound
            ?? head.firstRange(of: Data("\n\n".utf8))?.lowerBound ?? head.endIndex
        let headers = String(decoding: head[head.startIndex..<end], as: UTF8.self).lowercased()
        return headers.split(whereSeparator: \.isNewline).contains { line in
            line.hasPrefix("list-id:") || line.hasPrefix("list-unsubscribe:")
        }
    }

    func input(for subject: KnowledgeSubject) async -> DeepSummaryInput? {
        if subject.kind == .feed, isPodcastEpisode(subject.key) {
            var notes = await body(for: subject, reader: true)
            if notes?.isEmpty ?? true { notes = await savedText(subject) }
            let epText = try? store.episodeText(ref: subject.key)
            let combined = PodcastTranscriptPrompt.summaryText(transcript: epText?.transcript,
                                                               notes: notes ?? "",
                                                               chapters: epText?.chapters ?? [])
            guard !combined.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
            return DeepSummaryInput(item: subject.key, title: subject.title, author: subject.author, publication: subject.publication,
                                    ts: Int(subject.date.timeIntervalSince1970), text: combined,
                                    variant: PodcastTranscriptPrompt.summaryVariant(for: epText?.transcript),
                                    note: PodcastTranscriptPrompt.summaryNote(for: epText?.transcript))
        }
        // A link-only feed item: the article read from its page (the panel's "Getting the text" stays up meanwhile).
        if subject.kind == .feed, let ids = Self.feedIDs(subject.key),
           let linked = await LinkedFeedItems.text(itemID: ids.item, store: store, reader: articles) {
            return DeepSummaryInput(item: subject.key, title: subject.title, author: subject.author, publication: subject.publication,
                                    ts: Int(subject.date.timeIntervalSince1970), text: linked.text,
                                    variant: linked.hasArticle ? Self.linkedVariant : Self.linkOnlyVariant,
                                    note: linked.hasArticle ? nil : LinkedArticle.unreadNote(linked.pointer))
        }
        var text = await body(for: subject, reader: true)
        if text?.isEmpty ?? true { text = await savedText(subject) }
        guard let text else { return nil }
        if subject.kind == .mail, let mailID = subject.mailID {
            // Reading the body, parsing MIME and scanning anchors can take a while on a large mail: off the main actor.
            let store = store, title = subject.title
            let links = await Task.detached(priority: .userInitiated) {
                Self.digestLinks(store: store, mailID: mailID, plainText: text, subject: title)
            }.value
            if !links.isEmpty {
                let reader = articles
                let fetched: [(DigestArticleLink, String?)] = await withTaskGroup(of: (Int, DigestArticleLink, String?).self) { group in
                    for (idx, link) in links.enumerated() {
                        group.addTask { (idx, link, await reader.article(link.url)) }
                    }
                    var results: [(Int, DigestArticleLink, String?)] = []
                    for await r in group { results.append(r) }
                    return results.sorted { $0.0 < $1.0 }.map { ($0.1, $0.2) }
                }
                let readable = fetched.filter { $0.1 != nil }
                if !readable.isEmpty {
                    var sections = [text]
                    var paywalled = 0
                    for (idx, pair) in fetched.enumerated() {
                        let host = pair.0.url.host(percentEncoded: false) ?? ""
                        if let articleText = pair.1 {
                            let clipped = articleText.count > 3_500 ? String(articleText.prefix(3_500)) + "…" : articleText
                            sections.append("--- Linked article \(idx + 1): \(pair.0.title) (\(host)) ---\n\(clipped)")
                        } else {
                            paywalled += 1
                            sections.append("--- Linked article \(idx + 1): \(pair.0.title) (\(host)) ---\n(Paywalled or unreadable — summarise only from the newsletter teaser above.)")
                        }
                    }
                    let n = readable.count
                    let note = "Included \(n) linked \(n == 1 ? "article" : "articles") from this newsletter"
                        + (paywalled > 0 ? " (\(paywalled) paywalled or unreadable)" : "")
                    return DeepSummaryInput(item: subject.key, title: subject.title, author: subject.author, publication: subject.publication,
                                            ts: Int(subject.date.timeIntervalSince1970), text: sections.joined(separator: "\n\n"),
                                            variant: "digest-articles", note: note)
                }
            }
        }
        return DeepSummaryInput(item: subject.key, title: subject.title, author: subject.author, publication: subject.publication,
                                ts: Int(subject.date.timeIntervalSince1970), text: text)
    }

    func summarise(_ input: DeepSummaryInput, force: Bool,
                   progress: @escaping @Sendable (DeepSummaryProgress) -> Void) async throws -> DeepSummaryResult? {
        guard let model = model() else { return nil }
        // Last check before text leaves for a model: the item's provenance under the reader's source policy.
        if let ids = Self.feedIDs(input.item), Self.aiBlocked(feed: ids.feed, store: store) != nil { return nil }
        let engine = DeepSummaryEngine(model: model, database: store.db, timeZone: timeZone, guidance: summaryGuidance, now: now)
        return try await Task.detached { try await engine.summarise(input, force: force, progress: progress) }.value
    }

    func enrich(_ subject: KnowledgeSubject) -> KnowledgeSubject {
        if subject.kind == .mail { return enrichMail(subject) }
        guard subject.kind == .feed, let ids = Self.feedIDs(subject.key) else { return subject }
        var s = subject
        if let row = try? store.db.read({ db in
            try Row.fetchOne(db, sql: "SELECT f.url, f.title, i.link FROM feed f LEFT JOIN feed_item i ON i.feed_id = f.id AND i.id = ? WHERE f.id = ?",
                             arguments: [ids.item, ids.feed])
        }) {
            s.feedAddress = row["url"] ?? ""
            s = s.withSource(.of(feedAddress: s.feedAddress), policy: SourcePolicy.load(from: store))
            let title: String = row["title"] ?? ""
            if !title.isEmpty, title != s.author { s.publication = title }
            if s.url == nil, let link = row["link"] as String?, let url = URL(string: link), url.scheme == "https" || url.scheme == "http" { s.url = url }
        }
        return s
    }

    /// A mail's recipients and receiving address, from the stored header: an agent drafting a reply needs to know who
    /// else was on it. Your own addresses read "me", as in the reader.
    private func enrichMail(_ subject: KnowledgeSubject) -> KnowledgeSubject {
        guard let id = subject.mailID, let r = try? RuntimeStore(store).recipients(id) else { return subject }
        var s = subject
        var lines: [HandoverField] = []
        if !r.to.isEmpty { lines.append(HandoverField("To", r.to.joined(separator: ", "))) }
        if !r.cc.isEmpty { lines.append(HandoverField("Cc", r.cc.joined(separator: ", "))) }
        if let address = r.accountAddress { lines.append(HandoverField("Account", address)) }
        guard !lines.isEmpty else { return s }
        let replaced = Set(lines.map(\.label))
        s.details = lines + s.details.filter { !replaced.contains($0.label) }
        return s
    }

    /// What a hand-over passes beside the details: the item's text, and for a mail the earlier messages of its
    /// conversation, received and Sent, each whole (the packet is fitted to its target later, `HandoverBudget`).
    /// Other kinds: the stored text, else what the item carries itself.
    func handoverContext(for subject: KnowledgeSubject) async -> HandoverContext {
        let own = await body(for: subject) ?? (subject.text.isEmpty ? nil : subject.text)
        // An event or a reminder: what Calendar and Reminders hold for it (notes, people, repeat rule, link), read for
        // this one item as its details popover does.
        if subject.kind == .event || subject.kind == .reminder {
            return await HandoverCalendarContext.read(subject, details: calendarDetails, own: own)
        }
        guard subject.kind == .mail, let id = subject.mailID else { return HandoverContext(body: own) }
        let store = store
        let earlier = await Task.detached { Self.earlierTurns(of: id, store: store) }.value
        return HandoverContext(body: own, thread: earlier.turns, threadOlder: earlier.older)
    }

    func attachments(for subject: KnowledgeSubject) async -> [AgentAttachment] {
        guard subject.kind == .mail, let id = subject.mailID else { return [] }
        let store = store
        return await Task.detached(priority: .userInitiated) {
            guard let body = (try? store.body(msgID: id)) ?? nil, !body.attachments.isEmpty else { return [] }
            return MailMIME.extractAttachments(body.raw, maxPerFile: AgentAttachmentLimits.maxPerFile, maxTotal: AgentAttachmentLimits.maxTotal)
                .prefix(AgentAttachmentLimits.maxFiles).map(\.agentAttachment)
        }.value
    }

    /// The live messages of the mail's conversation that came before it, with their stored text (a Sent copy past its
    /// body retention gives its snippet), and how many older ones were not read. Empty for a mail outside a conversation.
    nonisolated static func earlierTurns(of id: Int64, store: CounterphaseStore) -> (turns: [HandoverThreadTurn], older: Int) {
        guard let place = (try? store.conversationRoot(msgID: id)) ?? nil,
              let hits = try? store.conversation(root: place.root, account: place.account),
              let current = hits.first(where: { $0.id == id }) else { return ([], 0) }
        let data = RuntimeStore(store)
        let before = hits.filter { $0.id != id && ($0.ts, $0.id) < (current.ts, current.id) }
        let turns = before.suffix(HandoverThread.maxTurns).map { h in
            let name = h.fromName.isEmpty || h.fromName == h.fromAddr ? h.fromAddr : "\(h.fromName) <\(h.fromAddr)>"
            let to = h.toAddrs.split(whereSeparator: { $0 == " " || $0 == "," }).joined(separator: ", ")
            return HandoverThreadTurn(sender: h.outbound ? "You" + (to.isEmpty ? "" : " (to \(to))") : name,
                                      date: Date(timeIntervalSince1970: TimeInterval(h.ts)),
                                      text: ((try? data.plainText(h.id)) ?? nil) ?? h.snippet)
        }
        return (turns, max(before.count - turns.count, 0))
    }

    /// Why AI may not use items of this feed (Telegram under the default policy), or nil.
    nonisolated static func aiBlocked(feed: Int64, store: CounterphaseStore) -> String? {
        let url = try? store.db.read { try String.fetchOne($0, sql: "SELECT url FROM feed WHERE id = ?", arguments: [feed]) }
        return SourceProvenance.of(feedAddress: (url ?? nil) ?? "").aiBlockedReason(SourcePolicy.load(from: store))
    }

    func note(_ key: String) -> String { (try? store.itemNote(key)) ?? "" }
    func saveNote(_ key: String, _ text: String) { try? store.setItemNote(key, text, now: stamp) }
    func highlights(_ key: String) -> [String] { ((try? store.highlights(mid: key)) ?? []).map(\.text) }

    func body(for subject: KnowledgeSubject) async -> String? {
        if let text = await body(for: subject, reader: false), !text.isEmpty { return text }
        return await savedText(subject)
    }

    /// A Reading list item keeps its text after the feed drops it or the mail's body is gone.
    private func savedText(_ subject: KnowledgeSubject) async -> String? {
        let store = store, key = subject.readingKey
        return await Task.detached { ((try? store.savedText(ref: key)) ?? nil).map(ReadableText.clean) }.value
    }

    private func body(for subject: KnowledgeSubject, reader: Bool) async -> String? {
        let data = RuntimeStore(store)
        switch subject.kind {
        case .mail:
            guard let id = subject.mailID else { return nil }
            return await Task.detached {
                let plain = try? data.plainText(id)
                return reader ? Self.articleText(html: (try? data.bodyHTML(id)) ?? nil, plain: plain ?? nil) : plain ?? nil
            }.value
        case .feed:
            guard let ids = Self.feedIDs(subject.key) else { return nil }
            // A link-only item hands over (and saves) its article, read from the page, rather than the listing.
            if let linked = await LinkedFeedItems.text(itemID: ids.item, store: store, reader: articles) { return linked.text }
            let text = try? await store.db.read { try String.fetchOne($0, sql: "SELECT text FROM feed_item WHERE id = ?", arguments: [ids.item]) }
            return Self.articleText(html: nil, plain: text ?? nil)
        case .event, .reminder, .agent:
            return nil
        }
    }

    /// Settings → Knowledge.
    var settings: KnowledgeSettings {
        get { Self.loadSettings(store) }
        set { Self.saveSettings(store, newValue) }
    }

    /// The saved settings. A highlights folder chosen before the Counterphase folder existed (focus reading's own export
    /// folder) is read as the Highlights folder until another is set. Existing installs with hand-over history or saved
    /// hand-over settings keep Hand to agent on via a one-time opt-in migration; new installs stay off.
    static func loadSettings(_ store: CounterphaseStore) -> KnowledgeSettings {
        var s = store.preference(KnowledgeSettings.key, default: KnowledgeSettings())
        if s.highlightsFolder == nil, s.highlightsFolderPath.isEmpty,
           let old = ((try? store.setting(StoreFocusServices.folderKey)) ?? nil).flatMap({ Data(base64Encoded: $0) }) {
            s.highlightsFolder = old
        }
        if !s.handoverOptInMigrated {
            let hasHistory = !((try? store.handovers(since: 0, limit: 1)) ?? []).isEmpty
                || ((try? store.hasDispatchWithItem()) ?? false)
            // Only item-bearing traces count: the disclosed-origins key is also written by a plain message to an agent,
            // which must not switch hand-over on.
            let hasSavedDispatchSettings = ((try? store.setting(AgentSendModel.kindTargetsKey)) ?? nil) != nil
            if hasHistory || s.hasSavedHandoverSettings || hasSavedDispatchSettings {
                s.handoverEnabled = true
                s.handoverWarningSeen = true
            }
            // Decided once: an install with no hand-over history stays off, and later use cannot flip it on silently.
            s.handoverOptInMigrated = true
            try? store.setSetting(KnowledgeSettings.key, json: s)
        }
        return s
    }

    /// Saves them; from then on they own the highlights folder, so focus reading's old key is cleared.
    static func saveSettings(_ store: CounterphaseStore, _ s: KnowledgeSettings) {
        try? store.setSetting(KnowledgeSettings.key, json: s)
        if ((try? store.setting(StoreFocusServices.folderKey)) ?? nil) != nil { try? store.setSetting(StoreFocusServices.folderKey, nil) }
    }

    var values: KnowledgeValues { config.values.knowledge }
    var presets: [HandoverPresetSpec] { HandoverPresetSpec.effective(file: config.values.handoverPresets) }

    func wasSaved(_ key: String) -> Bool { !((try? store.knowledgeSaves(item: key)) ?? []).isEmpty }
    func savedFile(_ key: String) -> String? { ((try? store.knowledgeSaves(item: key)) ?? []).last?.file }
    func recordSave(_ key: String, file: String, auto: Bool) { try? store.recordKnowledgeSave(item: key, file: file, auto: auto, now: stamp) }
    func recordHandover(_ subject: KnowledgeSubject, agent: String, file: String?, status: String, via: String?, ref: String?) {
        _ = try? store.recordHandover(item: subject.key, title: subject.title, agent: agent, file: file, status: status, via: via, ref: ref,
                                      now: stamp)
    }
    func lastHandover(_ key: String) -> HandoverRecord? { (try? store.lastHandover(item: key)) ?? nil }
    func recentHandovers() -> [HandoverRecord] { (try? store.handovers(since: stamp - 7 * 86_400)) ?? [] }
    func everHandedOver() -> Bool { !((try? store.handovers(since: 0, limit: 1)) ?? []).isEmpty }

    func log(_ action: String, ok: Bool) {
        try? store.appendWriteLog(WriteLogEntry(ts: stamp, account: "", folder: "", uid: nil, action: action, result: ok ? "ok" : "failed"))
    }
}

extension CounterphaseRuntime {
    /// R4: Knowledge services for the shell, and the newsletter overflow's Summarise / Hand to agent.
    func configureKnowledge(runner: SmartActionRunner) {
        let deps = deps, store = store
        let services = StoreKnowledgeServices(store: store, config: config, timeZone: deps.calendar.timeZone, now: deps.now) {
            (try? deps.summaries(store)) ?? nil
        }
        services.calendarDetails = deps.details
        shell.knowledge.services = services
        shell.knowledge.now = { deps.now() }
        shell.knowledge.agentNames = { id in DispatchConnections.load(from: store).first { $0.id == id }?.name }
        runner.knowledge = { [weak self] kind, item in
            guard let shell = self?.shell else { return }
            switch kind {
            case .summarise:
                if shell.tab != .mail { shell.openMail(id: item.id) }
                shell.knowledge.summarise(.mail(item))
            case .handOver:
                guard shell.knowledge.showsHandOver else { return }
                shell.knowledge.handOver(.mail(item))
            default: break
            }
        }
        // Hand to agent shows only with an agent here (HandoverAvailability): looked up now (setting `services` above did)
        // and again whenever the app comes to the front, since an agent app may have been installed meanwhile.
        let knowledge = shell.knowledge
        let token = NotificationCenter.default.addObserver(forName: NSApplication.didBecomeActiveNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { knowledge.refreshAvailability() }
        }
        sourceObservers.append((NotificationCenter.default, token))
    }
}
