// Shared Ask on the runtime (5 December 2026): Mail, Agenda and the Brief each use the "Summaries and drafts" route,
// read when each call starts so a model changed in Settings applies at once. `AskContentLoader` reads full text for
// Ask's bounded retrieved candidates off the main actor: the mail `body` table, a bounded read-only live IMAP fetch
// via `MailSync.readStoredMessage` when a mail body has been pruned (cached in memory for follow-ups), full feed
// article/newsletter HTML/text, and saved Reading list text. Sign-in codes are redacted before any mail text reaches
// the model.

import Foundation
import GRDB
import NaturalLanguage
import CounterphaseCore
import CounterphaseMail
import CounterphaseModels
import CounterphaseStore
import ToplineSecrets

/// Loads full text for Ask's bounded retrieved candidates: mail bodies (store `body` table, in-memory reader cache,
/// Reading list copy, or bounded live read-only archived fetch) and full feed article/newsletter/transcript text.
public actor AskContentLoader {
    public static let defaultMaxLiveFetches = 3
    /// Linked article pages one load may fetch (pages already read are free); the rest go as their listing.
    public static let maxArticleFetches = 4
    public static let cacheCap = 32

    private let store: CounterphaseStore
    private let liveFetch: (@Sendable (Int64, String) async throws -> Data?)?
    private let maxLiveFetches: Int
    /// Link-only feed items read through to their article (LinkedArticleReader.swift).
    private let articles: LinkedArticleReader
    private var liveCache: [Int64: String] = [:]
    private var cacheOrder: [Int64] = []

    public init(store: CounterphaseStore,
                liveFetch: (@Sendable (Int64, String) async throws -> Data?)? = nil,
                maxLiveFetches: Int = defaultMaxLiveFetches, articles: LinkedArticleReader = .shared) {
        self.store = store
        self.liveFetch = liveFetch
        self.maxLiveFetches = maxLiveFetches
        self.articles = articles
    }

    /// Loads full text for each candidate in `items` that needs it, returning `item.id → text`.
    /// `cachedHTML` supplies any HTML already loaded in memory (e.g. an archived mail open in the reader).
    public func load(for items: [AskItem], cachedHTML: [Int64: String] = [:]) async -> [String: String] {
        var out: [String: String] = [:]
        var liveBudget = maxLiveFetches
        var pages = Self.maxArticleFetches

        for item in items {
            guard !Task.isCancelled else { break }
            switch item.area {
            case .mail:
                guard let id = MailAsk.mailID(from: item.id) else { continue }
                if let text = await loadMail(id: id, cachedHTML: cachedHTML[id], liveBudget: &liveBudget), !text.isEmpty {
                    out[item.id] = text
                }
            case .feeds:
                guard let id = BriefAsk.feedID(from: item.id) else { continue }
                if let text = await loadFeedOrArticle(id: id, existing: item.content, keepLabelledX: true, pages: &pages), !text.isEmpty {
                    out[item.id] = text
                }
            case .agenda, .agents, .trackers:
                continue
            }
        }
        return out
    }

    /// Loads full article/newsletter text for a bounded list of Feed item ids (used by Feed Ask).
    public func loadFeedItems(_ ids: [Int64]) async -> [Int64: String] {
        var out: [Int64: String] = [:]
        var pages = Self.maxArticleFetches
        for id in ids {
            guard !Task.isCancelled else { break }
            if let text = await loadFeedOrArticle(id: id, existing: "", pages: &pages), !text.isEmpty, text != AskItem.blockedContent {
                out[id] = text
            }
        }
        return out
    }

    // MARK: - Mail body resolution

    private func loadMail(id: Int64, cachedHTML: String?, liveBudget: inout Int) async -> String? {
        if let hit = liveCache[id] { return hit }

        // 1. Reader HTML already in memory (e.g. an archived mail already opened in Mail).
        if let html = cachedHTML, !html.isEmpty {
            let extracted = StoreKnowledgeServices.articleText(html: html, plain: nil)
                ?? MessageBodyPolicy.plainText(html)
            let cleaned = SignInCodes.redact(extracted.trimmingCharacters(in: .whitespacesAndNewlines))
            if !cleaned.isEmpty { return cleaned }
        }

        // 2. Local SQLite `body` table (plain text and/or raw MIME for HTML newsletters).
        if let stored = readStoredMailBody(id: id), !stored.isEmpty {
            return SignInCodes.redact(stored)
        }

        // 3. Saved Reading list copy, if the body was pruned after saving.
        if let saved = (try? store.savedText(ref: CounterphaseStore.mailReadingKey(id))) ?? nil {
            let cleaned = SignInCodes.redact(ReadableText.clean(saved).trimmingCharacters(in: .whitespacesAndNewlines))
            if !cleaned.isEmpty { return cleaned }
        }

        // 4. Sent mail's text in the search index (read by the sync for search; no stored body).
        if let indexed = (try? store.indexedText(msgID: id)) ?? nil {
            let cleaned = SignInCodes.redact(ReadableText.clean(indexed).trimmingCharacters(in: .whitespacesAndNewlines))
            if !cleaned.isEmpty { return cleaned }
        }

        // 5. Pruned / archived mail: bounded live read-only fetch via the existing archived-mail loader.
        guard liveBudget > 0, let liveFetch, !Task.isCancelled,
              let account = try? store.message(id: id)?.account, !account.isEmpty else {
            return nil
        }
        liveBudget -= 1
        guard let raw = try? await liveFetch(id, account), !raw.isEmpty, !Task.isCancelled else {
            return nil
        }
        let extracted = Self.extractMailText(raw: raw)
        let redacted = SignInCodes.redact(extracted.trimmingCharacters(in: .whitespacesAndNewlines))
        guard !redacted.isEmpty else { return nil }
        rememberLive(id: id, text: redacted)
        return redacted
    }

    private func readStoredMailBody(id: Int64) -> String? {
        guard let row = try? store.db.read({ db in
            try Row.fetchOne(db, sql: "SELECT raw, text FROM body WHERE msg_id = ?", arguments: [id])
        }) else { return nil }
        let storedText = ((row["text"] as String?) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if let raw = row["raw"] as Data?, !raw.isEmpty {
            let extracted = Self.extractMailText(raw: raw, fallbackPlain: storedText)
            if !extracted.isEmpty { return extracted }
        }
        return storedText.isEmpty ? nil : ReadableText.clean(storedText)
    }

    /// Extracts readable plain text from raw MIME bytes, using HTML extraction when the plain part is absent or
    /// significantly shorter than the HTML (typical for newsletters whose plain part is just a teaser).
    public nonisolated static func extractMailText(raw: Data, fallbackPlain: String = "") -> String {
        let parts = MailMIME.extract(raw)
        let plain = ReadableText.clean(parts.plain ?? fallbackPlain).trimmingCharacters(in: .whitespacesAndNewlines)
        if let html = parts.html, !html.isEmpty {
            let fromHTML = StoreKnowledgeServices.articleText(html: html, plain: nil)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            if !fromHTML.isEmpty && (plain.isEmpty || (plain.count < 240 && fromHTML.count > plain.count * 2)) {
                return fromHTML
            }
        }
        if !plain.isEmpty { return plain }
        if let html = parts.html, !html.isEmpty {
            return MessageBodyPolicy.plainText(html)
        }
        return ""
    }

    private func rememberLive(id: Int64, text: String) {
        liveCache[id] = text
        cacheOrder.removeAll { $0 == id }
        cacheOrder.append(id)
        while cacheOrder.count > Self.cacheCap {
            let oldest = cacheOrder.removeFirst()
            liveCache[oldest] = nil
        }
    }

    // MARK: - Feed article / newsletter / transcript resolution

    /// A link-only item (a Hacker News listing, a Reddit link post…): its listing and the article read from the page,
    /// or the listing and "Only the link was available." Any other item: its stored text, as before. A source kept
    /// from AI is checked first, so nothing is fetched for it.
    private func loadFeedOrArticle(id: Int64, existing: String, keepLabelledX: Bool = false, pages: inout Int) async -> String? {
        let own = loadFeed(id: id, existing: existing, keepLabelledX: keepLabelledX)
        guard own != AskItem.blockedContent else { return own }
        let found = LinkedFeedItems.pointer(itemID: id, store: store) ?? LinkedFeedItems.socialPostPointer(itemID: id, store: store)
        guard let pointer = found?.pointer else {
            // For short RSS excerpts (< 1,200 chars) on standard blog/article feeds, check the linked web page
            // on-demand and use it only when it has substantially more text than the RSS blurb (so small complete
            // posts stay untouched and cached).
            if let own, own.count < 1_200, pages > 0, let link = shortExcerptArticleURL(id: id) {
                if !(await articles.isSettled(link)) { pages -= 1 }
                if let article = await articles.article(link), article.count > own.count + 200 {
                    return article
                }
            }
            return own
        }
        var fetch = true
        if !(await articles.isSettled(pointer.url)) {
            fetch = pages > 0
            if fetch { pages -= 1 }
        }
        let linked = await LinkedFeedItems.text(itemID: id, store: store, reader: articles, fetch: fetch, includeSocialPost: true)
        guard let linked else { return own }
        // A copy saved to the Reading list beats the listing alone.
        if !linked.hasArticle, let own, own.count >= LinkedArticleReader.minArticleCharacters { return own }
        // Past the budget and not read yet: the listing and where it links, not "could not be read".
        return linked.hasArticle || fetch ? linked.text : LinkedArticle.listing(linked.pointer)
    }

    private func loadFeed(id: Int64, existing: String, keepLabelledX: Bool = false) -> String? {
        guard let row = try? store.db.read({ db in
            try Row.fetchOne(db, sql: """
                SELECT i.feed_id, i.text, i.html, f.url FROM feed_item i JOIN feed f ON f.id = i.feed_id WHERE i.id = ?
                """, arguments: [id])
        }) else { return nil }
        let feedID: Int64 = row["feed_id"]
        // Read again before anything leaves: a source turned off since the list loaded drops the item from Ask.
        guard StoreKnowledgeServices.aiBlocked(feed: feedID, store: store) == nil else { return AskItem.blockedContent }
        // X via Grok: the in-memory text is already labelled from the stored posts (whose they are, with handles);
        // the flat card text would lose that.
        if keepLabelledX, SourceProvenance.of(feedAddress: (row["url"] as String?) ?? "") == .grokResearch { return nil }
        let plain = (row["text"] as String?) ?? ""
        let html = (row["html"] as String?) ?? ""
        var best = existing.trimmingCharacters(in: .whitespacesAndNewlines)
        if let article = StoreKnowledgeServices.articleText(html: html.isEmpty ? nil : html,
                                                            plain: plain.isEmpty ? nil : plain),
           article.count > best.count {
            best = article
        }
        if let saved = (try? store.savedText(ref: "feed:\(feedID):\(id)")) ?? nil {
            let cleaned = ReadableText.clean(saved).trimmingCharacters(in: .whitespacesAndNewlines)
            if cleaned.count > best.count { best = cleaned }
        }
        return best.isEmpty ? nil : best
    }

    private func shortExcerptArticleURL(id: Int64) -> URL? {
        guard let row = try? store.db.read({ db in
            try Row.fetchOne(db, sql: """
                SELECT i.link, f.url, f.kind, f.is_local FROM feed_item i JOIN feed f ON f.id = i.feed_id WHERE i.id = ?
                """, arguments: [id])
        }) else { return nil }
        let isLocal: Bool = row["is_local"] ?? false
        guard !isLocal else { return nil }
        let feedAddr: String = row["url"] ?? ""
        guard SourceProvenance.of(feedAddress: feedAddr) == .standard else { return nil }
        let kindRaw: String = row["kind"] ?? ""
        guard kindRaw != FeedURL.Kind.video.rawValue, kindRaw != FeedURL.Kind.podcast.rawValue else { return nil }
        guard let linkStr = row["link"] as String?, let url = URL(string: linkStr),
              url.scheme?.lowercased() == "https",
              let host = url.host?.lowercased(), PublicHost.isPublic(host) else { return nil }
        return url
    }
}

extension CounterphaseRuntime {
    func configureAsk() {
        let store = store, deps = deps
        let model: @Sendable () -> ConfiguredModel? = { (try? deps.summaries(store)) ?? nil }
        let askHandler: @Sendable (AskRequest) -> AsyncThrowingStream<String, any Error>? = { turn in
            guard let m = model() else { return nil }
            return AskEngine(model: m, database: store.db, now: deps.now).answer(turn)
        }
        let sync = deps.sync as? MailSync
        let liveFetch: (@Sendable (Int64, String) async throws -> Data?)?
        if let sync {
            liveFetch = { id, accountID in try await sync.readStoredMessage(id: id, accountID: accountID) }
        } else {
            liveFetch = nil
        }
        let loader = AskContentLoader(store: store, liveFetch: liveFetch)
        let contentHandler: @MainActor ([AskItem], String) async -> [String: String] = { [weak self] items, _ in
            guard let self else { return [:] }
            var cachedHTML: [Int64: String] = [:]
            for item in items where item.area == .mail {
                if let id = MailAsk.mailID(from: item.id), let html = self.bodies[id], !html.isEmpty {
                    cachedHTML[id] = html
                }
            }
            return await loader.load(for: items, cachedHTML: cachedHTML)
        }
        // What an answer offers to do next: one more call on the same route, read and checked as data.
        let actionHandler: @Sendable (AskActionRequest) async -> String? = { request in
            guard let m = model() else { return nil }
            return await AskActionEngine(model: m, database: store.db, now: deps.now).propose(request)
        }
        let ownerName = shell.brief.ownerName
        let draftEmailHandler: @Sendable (String, String?, String?) async -> AskEmailDraft? = { [weak shell] prompt, recipientName, language in
            guard let m = model() else { return nil }
            let hasSig = await MainActor.run { !(shell?.mail.signature.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true) }
            return await AskActionEngine(model: m, database: store.db, now: deps.now)
                .draftEmail(prompt: prompt, recipientName: recipientName, ownerName: ownerName, language: language, hasSignature: hasSig)
        }
        for askModel in shell.actionAsks {
            askModel.now = deps.now
            askModel.services.ask = askHandler
            askModel.services.proposeActions = actionHandler
            askModel.services.draftNewEmail = draftEmailHandler
        }
        // A dump read into the Omnibar's action catalog: one call on the same route; the words, the date and calendar
        // and list names only, never mail (Ask/OmnibarActionEngine.swift).
        if let catalog = shell.mail.ask.catalogEngine {
            catalog.routeMode = {
                guard let m = model() else { return .none }
                if m.route.kind == .appleOnDevice { return .appleOnDevice }
                return m.route.isLocal ? .local : .hosted
            }
            catalog.propose = { request in
                guard let m = model() else { return nil }
                return await OmnibarActionParseEngine(model: m, database: store.db, now: deps.now).propose(request)
            }
            catalog.log = { action in
                try? store.appendWriteLog(WriteLogEntry(ts: Timestamp(deps.now().timeIntervalSince1970), account: "", folder: "",
                                                        uid: nil, action: action, result: "ok"))
            }
        }
        shell.mail.ask.services.loadContent = contentHandler
        shell.brief.ask.services.loadContent = contentHandler
        shell.readingList.assistant.services.loadContent = contentHandler
        // The Brief's Ask anything offers "Search X via Grok" (and routes X questions there) when X via Grok is set up.
        let grokStore = store, grokHTTP = grokHTTP, grokFile = config.values.grok, grokNow = deps.now
        shell.brief.ask.services.xSearch = { question in
            await GrokResearchRunner(store: grokStore, http: grokHTTP, secrets: KeychainStore.counterphase, file: grokFile)
                .searchX(question, now: grokNow())
        }
        shell.social.insights.loadItemText = { ids in await loader.loadFeedItems(ids) }
        // Ask's search by meaning (8 December 2026): the question alone goes to the same route; no mail text.
        let termEngine = AskTermEngine(model: model, database: store.db, now: deps.now)
        let languages = AskMailLanguages(store: store)
        shell.askSearchTerms = { question in
            await termEngine.terms(for: question, languages: await languages.names())
        }
    }
}

/// The languages the owner's mail is written in, read once on this Mac from recent subjects and previews (Natural
/// Language), so Ask's search terms come in those languages too. Only the language names reach the model.
actor AskMailLanguages {
    private let store: CounterphaseStore
    private var cached: [String]?

    init(store: CounterphaseStore) { self.store = store }

    func names() -> [String] {
        if let cached { return cached }
        let texts = (try? store.db.read { db in
            try String.fetchAll(db, sql: """
                SELECT COALESCE(m.subject, '') || '. ' || COALESCE(m.snippet, '') FROM message m ORDER BY m.ts DESC LIMIT 400
                """)
        }) ?? []
        let found = Self.languages(in: texts)
        cached = found
        return found
    }

    /// The languages at least 5% of the texts (and three of them) are in, most used first, at most four, as English
    /// names ("English", "French").
    nonisolated static func languages(in texts: [String]) -> [String] {
        var counts: [String: Int] = [:]
        var total = 0
        let recognizer = NLLanguageRecognizer()
        for t in texts where t.count >= 12 {
            recognizer.reset()
            recognizer.processString(t)
            guard let lang = recognizer.dominantLanguage, lang != .undetermined else { continue }
            counts[lang.rawValue, default: 0] += 1
            total += 1
        }
        guard total > 0 else { return [] }
        let english = Locale(identifier: "en")
        return counts.filter { $0.value >= 3 && Double($0.value) / Double(total) >= 0.05 }
            .sorted { $0.value != $1.value ? $0.value > $1.value : $0.key < $1.key }
            .prefix(4)
            .compactMap { english.localizedString(forLanguageCode: $0.key) }
    }
}
