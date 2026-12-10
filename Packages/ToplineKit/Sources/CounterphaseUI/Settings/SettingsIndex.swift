// Settings search (Fable's proposal, 9 December 2026, §2): one entry per setting, matched locally on every keystroke.
// No network, no model, no debounce. Each entry's id is also the row's anchor (`.settingAnchor(id)`), so a hit can
// switch pane, open a Feeds & Podcasts section or a closed group, scroll to the row and tint it. A test checks every id
// here is drawn by a Settings view (SettingsSearchTests), so the index cannot drift from the rows.

import Foundation

public struct SettingsEntry: Identifiable, Sendable, Hashable {
    public enum Kind: Sendable, Hashable { case section, toggle, choice, field, action }

    /// "mail.markReadOnOpen": also the scroll anchor. Headings that deep links already scroll to keep "section.<pane>".
    public let id: String
    /// The row's title, word for word.
    public let title: String
    /// The row's note, short: shown under the title in the results.
    public let note: String
    /// Other words people use for it ("unread", "seen"). British and American spellings need not both be listed.
    public let synonyms: [String]
    /// The sidebar pane that hosts it.
    public let pane: SettingsPane
    /// A Feeds & Podcasts section to open first.
    public let section: OutThereSection?
    /// A closed group to open first (`SettingsModel.revealed`).
    public let reveal: String?
    public let kind: Kind

    init(_ id: String, _ title: String, _ note: String, _ synonyms: [String] = [], pane: SettingsPane,
         section: OutThereSection? = nil, reveal: String? = nil, kind: Kind = .section) {
        self.id = id; self.title = title; self.note = note; self.synonyms = synonyms
        self.pane = pane; self.section = section; self.reveal = reveal; self.kind = kind
    }

    /// Where it lives, for the result's second line: "Feeds & Podcasts › X (via Grok)".
    public var place: String { section.map { "\(pane.title) › \($0.title)" } ?? pane.title }
}

public struct SettingsSearchHit: Identifiable, Sendable, Hashable {
    public let entry: SettingsEntry
    public let score: Int
    public var id: String { entry.id }
}

public enum SettingsIndex {
    public static func entry(_ id: String) -> SettingsEntry? { byID[id] }

    /// The entries matching every word of `query`, best first, at most `limit`. Empty query: none.
    /// Per word: start of a title word 100, inside the title 60, a synonym 40, the note 20, the pane's or section's
    /// name 10; a word of four letters or more with no match is retried one letter out, at half those. Ties go to
    /// the shorter title (so "favourite" finds Favourite people before Favourite people on X), then pane order.
    public static func search(_ query: String, limit: Int = 12) -> [SettingsSearchHit] {
        let words = SettingsSearchFold.words(query).map { Array($0.utf8) }
        guard !words.isEmpty, limit > 0 else { return [] }
        var hits: [(hit: SettingsSearchHit, order: Int, length: Int, pane: Int)] = []
        for (i, p) in prepared.enumerated() {
            guard let s = p.score(words) else { continue }
            hits.append((SettingsSearchHit(entry: entries[i], score: s), i, p.titleLength, p.paneOrder))
        }
        hits.sort { a, b in
            if a.hit.score != b.hit.score { return a.hit.score > b.hit.score }
            if a.length != b.length { return a.length < b.length }
            if a.pane != b.pane { return a.pane < b.pane }
            return a.order < b.order
        }
        return hits.prefix(limit).map(\.hit)
    }

    /// Hits grouped by pane, the panes in the order of their best hit, so the first row is the best hit and
    /// ↑ ↓ walk the list as drawn.
    public static func grouped(_ hits: [SettingsSearchHit]) -> [(pane: SettingsPane, hits: [SettingsSearchHit])] {
        var order: [SettingsPane] = []
        var groups: [SettingsPane: [SettingsSearchHit]] = [:]
        for h in hits {
            if groups[h.entry.pane] == nil { order.append(h.entry.pane) }
            groups[h.entry.pane, default: []].append(h)
        }
        return order.map { ($0, groups[$0] ?? []) }
    }

    /// The hits in drawn order (grouped), for keyboard selection.
    public static func drawnOrder(_ hits: [SettingsSearchHit]) -> [SettingsSearchHit] { grouped(hits).flatMap(\.hits) }

    // MARK: Entries

    public static let entries: [SettingsEntry] = [
        // General
        .init("pane.general", "General", "Updates, how links open, and the version", ["about", "version"], pane: .general),
        .init("general.updates", "Updates", "Look for new versions once a day", ["sparkle", "upgrade", "new version", "auto update"], pane: .general),
        .init("general.checkUpdates", "Check for updates automatically", "Once a day; off: only when you choose", ["auto update", "sparkle"], pane: .general, kind: .toggle),
        .init("general.installUpdates", "Download and install automatically", "Install new versions by themselves", ["auto install", "upgrade"], pane: .general, kind: .toggle),
        .init("general.openLinks", "Open links in", "Where links in mail and articles open", ["browser", "safari", "chrome", "firefox", "youtube", "reading"], pane: .general, kind: .choice),
        .init("general.about", "About", "The version and the beta line", ["version", "beta", "coffee", "credits"], pane: .general),
        .init("general.reportProblem", "Report a Problem…", "Write to the person who makes the app", ["bug", "feedback", "support", "contact", "diagnostics"], pane: .general, kind: .action),

        // Appearance
        .init("pane.appearance", "Appearance", "Light, dark, or follow your Mac", ["look", "style"], pane: .appearance),
        .init("appearance.mode", "Light, dark or system", "Follow your Mac, or always light or dark", ["theme", "dark mode", "light mode", "system", "appearance"], pane: .appearance, kind: .choice),
        .init("appearance.darkStyle", "Dark style", "How the app looks in dark mode", ["dark theme", "colour", "palette", "black"], pane: .appearance, kind: .choice),
        .init("appearance.typography", "Reading typography", "Text in Mail, Feeds and Focus reading", ["font", "text size", "line height", "serif", "typeface"], pane: .appearance),
        .init("appearance.sidebar", "Sidebar", "The tabs on the left, in your order", ["tabs", "order", "reorder", "menu", "number keys"], pane: .appearance),
        .init("appearance.sidePanel", "Side panel", "What the panel on the right holds", ["right panel", "widgets", "parcels", "notes", "clocks"], pane: .appearance),
        .init("appearance.focusTimer", "Focus timer", "Lengths, the chime and the Dock badge", ["pomodoro", "timer", "break", "chime", "dock badge"], pane: .appearance),
        .init("appearance.bonsai", "Bonsai", "The plant in the side panel", ["plant", "tree", "pet"], pane: .appearance, kind: .choice),

        // Accounts
        .init("pane.accounts", "Accounts", "Mail accounts, task apps, and notes", ["sign in", "login"], pane: .accounts),
        .init("accounts.mail", "Mail accounts", "Your mail accounts and their folders", ["email", "icloud", "gmail", "outlook", "hotmail", "imap", "password", "folders"], pane: .accounts),
        .init("accounts.add", "Add an account", "iCloud, Gmail or Outlook", ["new account", "connect", "sign in", "email"], pane: .accounts, kind: .action),
        .init("section.readwise", "Reading list", "Readwise Reader sync", ["readwise", "reader", "read later", "pocket"], pane: .accounts),
        .init("section.tasks", "Task apps", "Todoist and Things", ["todoist", "things", "to-do", "todo"], pane: .accounts),
        .init("section.knowledge", "Notes & export", "Notes, highlights and export folders", ["obsidian", "markdown", "vault", "highlights", "export"], pane: .accounts),

        // AI & Usage
        .init("pane.models", "AI & Usage", "The sorting and assistant models, and what they used", ["ai", "models", "llm"], pane: .models),
        .init("models.sorting", "Sorting model", "Labels new mail", ["classifier", "gliner", "triage", "labels", "categorise"], pane: .models, kind: .choice),
        .init("models.assistant", "Assistant model", "Summaries, drafts and Ask", ["claude", "anthropic", "openai", "gpt", "gemini", "ollama", "lm studio", "api key", "apple intelligence", "on device", "local"], pane: .models, kind: .choice),
        .init("models.backups", "Backups", "Models to try when the first one fails", ["fallback", "failover", "backup model"], pane: .models),
        .init("models.workingPhrases", "Playful waiting notes", "A quiet line saying where the model is thinking", ["whimsy", "working", "waiting", "phrase", "kettle", "loading", "local or cloud"], pane: .models, kind: .toggle),
        .init("section.dictation", "Voice dictation", "Speak instead of typing", ["dictate", "microphone", "speech", "voice", "parakeet", "whisper"], pane: .models),
        .init("models.dictationMic", "Show the microphone in Ask, search, agents and Mail", "The dictation button", ["mic", "dictate", "voice button"], pane: .models, kind: .toggle),
        .init("models.dictationCleanup", "Clean up filler words", "Takes out “um”, “eh” and repeats", ["um", "filler", "hesitations"], pane: .models, kind: .toggle),
        .init("models.dictationPolish", "Polish dictated emails with your assistant model", "Tidies dictated mail", ["dictation", "rewrite", "tidy"], pane: .models, kind: .toggle),
        .init("models.modelMemory", "On-device model memory", "When local models leave memory", ["ram", "unload", "idle", "mlx"], pane: .models),
        .init("section.usage", "Usage", "Tokens and cost by model and purpose", ["tokens", "cost", "spend", "price", "bill", "csv"], pane: .models),
        .init("models.compare", "Compare models", "Run a second model quietly and measure it", ["shadow", "re-run", "benchmark", "advanced"], pane: .models, reveal: "models.compare"),

        // Brief & Agenda
        .init("pane.brief", "Brief & Agenda", "What joins Today, greeting, weather, travel", ["today", "brief"], pane: .brief),
        .init("brief.onTheBrief", "On the Brief", "What may join Today when the day calls for it", ["today", "rows", "cards"], pane: .brief),
        .init("brief.greeting", "Encouraging greetings", "Now and then “Keep building”", ["greeting", "motivation", "encouragement"], pane: .brief, kind: .toggle),
        .init("brief.calmness", "How much the Brief shows", "Calm, balanced or everything", ["calm", "busy", "quiet", "density"], pane: .brief, kind: .choice),
        .init("brief.weather", "Weather", "Today's weather on the Brief", ["forecast", "open-meteo", "temperature", "place", "town"], pane: .brief, kind: .toggle),
        .init("brief.travel", "Travel times", "When to leave for events with an address", ["leave by", "maps", "commute", "directions", "journey"], pane: .brief, kind: .toggle),
        .init("brief.sidePanelAtLaunch", "Side panel open at launch", "Show the right panel when the app opens", ["side panel", "startup", "launch"], pane: .brief, kind: .toggle),
        .init("section.upcoming", "Agenda", "Quick add, weather and holidays on each day", ["calendar", "upcoming", "events"], pane: .brief),
        .init("brief.quickAdd", "Where things go", "Quick add's calendar, list and task app", ["quick add", "default calendar", "reminders list", "cmd n"], pane: .brief, kind: .choice),
        .init("brief.defaultEventAlert", "Default alert for new events", "Alert applied to new calendar events", ["alert", "alarm", "notification", "calendar alert", "event alert", "bell"], pane: .brief, kind: .choice),
        .init("brief.agendaWeather", "Weather on each day", "About ten days ahead, at home and away", ["forecast", "agenda weather"], pane: .brief, kind: .toggle),
        .init("brief.holidays", "Public holidays from the web", "Holidays for your regions", ["bank holidays", "nager", "regions", "country"], pane: .brief, kind: .toggle),
        .init("brief.occasions", "Show on the days", "Birthdays, anniversaries and other occasions", ["birthdays", "anniversaries", "occasions", "categories"], pane: .brief),

        // Mail
        .init("pane.mail", "Mail", "How your clicks reach the mailbox", ["email", "inbox"], pane: .mail),
        .init("mail.calmness", "How much Mail shows up front", "Calm, balanced or everything", ["calm", "busy", "quiet", "density"], pane: .mail, kind: .choice),
        .init("mail.listDays", "Show mail in Counterphase's lists for", "How long older mail stays in the lists", ["retention", "older mail", "days", "keep"], pane: .mail, kind: .choice),
        .init("mail.markReadOnOpen", "Mark read when I open a mail", "Opening a mail marks it read", ["unread", "seen", "mark as read"], pane: .mail, kind: .toggle),
        .init("mail.remoteImages", "Remote images", "Load pictures in mail, or ask first", ["pictures", "images", "tracking pixels", "load images"], pane: .mail, kind: .choice),
        .init("mail.howYouWrite", "How you write", "Greeting, closing, signature and instructions", ["greeting", "closing", "reply", "compose", "draft"], pane: .mail),
        .init("mail.signature", "Signature", "Added below every reply you send", ["sign off", "footer"], pane: .mail, kind: .field),
        .init("mail.replyInstructions", "Instructions", "How drafted replies should read", ["reply style", "tone", "drafts", "prompt"], pane: .mail, kind: .field),
        .init("mail.composeFont", "Font", "Font and size for replies and new mail", ["font size", "typeface", "compose", "text size"], pane: .mail, kind: .choice),
        .init("mail.undoSend", "Undo send", "How long Send waits before the mail leaves", ["delay", "unsend", "recall", "cancel send"], pane: .mail, kind: .choice),
        .init("mail.checkmark", "Checkmark", "What the checkmark on a row does", ["done", "archive", "delete", "trash"], pane: .mail, kind: .choice),
        .init("mail.confirmBulkArchive", "Ask before archiving a section", "Confirm before archiving a whole group", ["confirm", "bulk", "held back"], pane: .mail, kind: .toggle),
        .init("mail.archiveAfterReply", "Archive after I reply", "Sending a reply also archives the thread", ["send and archive", "auto archive"], pane: .mail, kind: .toggle),
        .init("mail.languages", "Languages I read", "Other languages offer Translate", ["translate", "translation", "language"], pane: .mail, kind: .field),

        // Feeds & Podcasts
        .init("pane.social", "Feeds & Podcasts", "Feeds, podcasts, social sources and X via Grok", ["sources", "out there"], pane: .social),
        .init("social.sources", "Sources", "Feeds, Mastodon, Bluesky, YouTube, topics and more", ["rss", "mastodon", "bluesky", "youtube", "follow", "subscribe"], pane: .social),
        .init("social.keepItems", "Keep items for", "How long Feeds keeps older items", ["retention", "delete after", "older items", "days"], pane: .social, kind: .choice),
        .init("social.feedKinds", "Show in Feeds", "Hide a kind of item from Feeds", ["hide", "kinds", "categories", "videos", "articles"], pane: .social),
        .init("social.mutes", "Muted", "Words and sources you have muted", ["mute", "block", "hide words", "silence"], pane: .social),
        .init("social.summaries", "Automatic summaries", "Switch summaries off for a kind of item", ["summarise", "summary off", "tl dr"], pane: .social),
        .init("social.sitesAllowed", "Sites allowed", "Sites Counterphase may fetch from", ["allowed hosts", "domains", "websites"], pane: .social, reveal: "social.sitesAllowed"),
        .init("social.addFeed", "Add a feed or website", "Paste a feed or a site's address", ["rss", "atom", "subscribe", "blog", "substack"], pane: .social, section: .feeds, kind: .field),
        .init("social.opml", "Import and export", "OPML from any feed reader", ["opml", "import", "export", "feedly", "inoreader", "netnewswire"], pane: .social, section: .feeds, kind: .action),
        .init("social.findPodcast", "Find a podcast", "Search by a show's name or paste a podcast app's link", ["podcast", "show", "search", "add", "subscribe", "follow"], pane: .social, section: .podcasts, kind: .field),
        .init("social.importPodcasts", "Import podcasts", "From Apple Podcasts, Overcast, Pocket Casts, Spotify and others", ["apple podcasts", "overcast", "spotify", "pocket casts", "castro", "tripod", "opml", "shows"], pane: .social, section: .podcasts, kind: .action),
        .init("social.videos", "Videos", "How videos play", ["youtube", "player", "play"], pane: .social, section: .feeds, kind: .choice),
        .init("social.podcasts", "Podcasts", "Where episodes play", ["episodes", "playback", "speed"], pane: .social, section: .podcasts, kind: .choice),
        .init("social.transcribe", "Offer 'Transcribe on this Mac' on episode pages", "Transcripts made on this Mac", ["transcript", "transcription"], pane: .social, section: .podcasts, kind: .toggle),
        .init("social.calmness", "How much Feeds shows up front", "Calm, balanced or everything", ["calm", "busy", "quiet", "density"], pane: .social, section: .feeds, kind: .choice),
        .init("social.trending", "Show Trending in your feed", "Topics several sources started writing about", ["trending", "popular", "hot"], pane: .social, section: .feeds, kind: .toggle),
        .init("social.forYou", "For you", "Items picked by your assistant model", ["recommendations", "ranking", "rated", "learn"], pane: .social, section: .feeds),
        .init("social.explore", "Show something new now and then", "One item in ten from something new", ["explore", "discover", "new to you"], pane: .social, section: .feeds, kind: .toggle),
        .init("social.learnFromMail", "Learn from newsletters in Mail", "Newsletters you read count for For you", ["newsletters", "learn"], pane: .social, section: .feeds, kind: .toggle),
        .init("social.youtubeBackground", "YouTube playback",
              "Mini video player, audio only, or stop when switching tabs",
              ["youtube mini player", "mini-player", "audio only", "floating video", "background playback", "picture in picture", "pip"],
              pane: .social, section: .youtube, kind: .choice),
        .init("social.youtubeImport", "Import your subscriptions", "From Google Takeout's subscriptions.csv", ["takeout", "youtube", "csv"], pane: .social, section: .youtube, kind: .action),
        .init("social.topic", "Follow a topic", "A news search as a feed", ["google news", "bing", "news", "search"], pane: .social, section: .topics, kind: .field),
        .init("social.alerts", "Paste a Google Alerts feed", "An alert as a feed", ["google alerts", "alerts"], pane: .social, section: .topics, kind: .field),
        .init("social.hackerNews", "Front page", "Hacker News stories with enough points", ["hacker news", "hn", "points"], pane: .social, section: .hackernews),
        .init("social.newsletters", "Newsletters in your mail", "Newsletters found in Mail", ["newsletter", "substack"], pane: .social, section: .newsletters),
        .init("social.grokKey", "X via Grok — xAI key and your OK", "Your own xAI API key", ["x", "twitter", "xai", "api key", "grok"], pane: .social, section: .grok, kind: .field),
        .init("social.grokFavourites", "Favourite people on X", "Recent posts from your favourite people", ["x", "twitter", "grok", "handles"], pane: .social, section: .grok, kind: .toggle),
        .init("social.grokReplies", "Leave out replies", "Only their own posts", ["replies", "x", "twitter"], pane: .social, section: .grok, kind: .toggle),
        .init("social.grokTopic", "Add a topic", "Research a topic on X with Grok", ["research", "x", "twitter", "grok"], pane: .social, section: .grok, kind: .field),
        .init("social.grokLimits", "Cost and limits", "Daily runs, turns and output", ["cost", "price", "cap", "limit", "xai"], pane: .social, section: .grok),
        .init("social.xAvatars", "Profile pictures", "Pictures of X accounts", ["avatars", "x", "twitter", "photos"], pane: .social, section: .grok, kind: .toggle),

        // Agents
        .init("pane.agents", "Agents", "Agents you use and what they share", ["claude code", "codex", "t3 code", "antigravity", "agy", "muse", "chatgpt", "email agent", "run here", "project folder"], pane: .agents),
        .init("agents.yours", "Your agents", "Add, connect or remove an agent", ["claude code", "codex", "t3 code", "antigravity", "agy", "hermes", "muse", "chatgpt", "email agent", "run here", "project folder", "add agent", "connect"], pane: .agents),
        .init("agents.display", "Display", "What the app shows of agents", ["show", "agents tab"], pane: .agents),
        .init("agents.history", "History", "How long finished work stays listed", ["days", "log", "finished"], pane: .agents, kind: .choice),
        .init("agents.handover", "Hand to agent", "Pass an item to an agent with ⇧A", ["hand over", "send to agent", "delegate", "shift a"], pane: .agents, kind: .toggle),
        .init("agents.advanced", "Advanced", "Shipped today and the post skill", ["repositories", "skill"], pane: .agents, reveal: "agents.advanced"),
        .init("agents.shippedToday", "Shipped today", "Repositories whose commits show today", ["repository", "repo", "commits", "git"], pane: .agents, reveal: "agents.advanced", kind: .action),
        .init("agents.postSkill", "Post skill", "The skill folder agents use to post", ["skill", "post", "folder"], pane: .agents, reveal: "agents.advanced", kind: .action),

        // Learning & You
        .init("pane.taught", "Learning & You", "What it learnt, your profile, favourites", ["learning", "rules", "taught", "feedback", "thumbs"], pane: .taught),
        .init("taught.noticed", "Noticed", "Patterns it noticed, to keep or forget", ["learned", "patterns", "habits"], pane: .taught),
        .init("taught.remembered", "Remembered from Ask", "Things Ask was told to remember", ["memory", "remember", "ask"], pane: .taught),
        .init("section.you", "You", "Your name, facts and interests", ["profile", "me", "about me", "writing style", "what it knows"], pane: .taught),
        .init("taught.name", "Your name", "The Brief greets you by your first name", ["first name", "full name"], pane: .taught, kind: .field),
        .init("taught.about", "About you, one fact per line", "Facts that help summaries", ["facts", "context", "family", "names that matter"], pane: .taught, kind: .field),
        .init("taught.interests", "Interests", "What you care about, one per line", ["hobbies", "topics"], pane: .taught, kind: .field),
        .init("taught.sites", "Your sites", "Your own blog or website", ["blog", "website", "own posts"], pane: .taught, kind: .field),
        // Favourites
        .init("pane.favourites", "Favourites", "People and writers whose mail and posts come first", ["favorite", "people", "writers", "star", "x"], pane: .favourites),
        .init("taught.favouritePeople", "Favourite people", "People whose mail and posts come first", ["vip", "important people", "friends", "priority", "star", "contacts", "x", "handles"], pane: .favourites),
        .init("taught.favouriteWriters", "Favourite writers", "Newsletters that always reach the Brief", ["newsletters", "authors", "writers"], pane: .favourites),

        // Privacy & Storage
        .init("pane.privacy", "Privacy & Storage", "What leaves this Mac, storage, and your data", ["privacy", "security", "leaves", "third party"], pane: .privacy),
        .init("section.storage", "Storage on this Mac", "Space used, and caches to clear", ["disk", "space", "cache", "caches"], pane: .privacy),
        .init("privacy.clearCaches", "Clear caches…", "Mail copies, feed items, pictures and logs", ["clear", "cache", "free space", "disk"], pane: .privacy, kind: .action),
        .init("privacy.export", "Export…", "Settings and what you taught, as JSON", ["export", "json", "backup", "download"], pane: .privacy, kind: .action),
        .init("privacy.deleteAll", "Delete all data…", "Everything the app keeps on this Mac", ["wipe", "reset", "erase", "start over", "remove"], pane: .privacy, kind: .action),
        .init("privacy.destinations", "Everywhere Counterphase can connect", "Every site and service the app can reach", ["network", "hosts", "servers", "domains", "connections"], pane: .privacy, reveal: "privacy.destinations"),
        .init("privacy.writeLog", "Changes made to your mailbox", "Every archive, pin, read mark and draft", ["write log", "audit", "history", "changes"], pane: .privacy, reveal: "privacy.writeLog"),
        .init("privacy.securityLog", "Security & prompt-injection log", "Flagged items, blocked links and hand-overs", ["injection", "blocked", "security", "audit"], pane: .privacy, reveal: "privacy.securityLog"),
        .init("privacy.config", "Config file (counterphase.toml)", "The advanced settings file", ["toml", "config", "advanced", "file"], pane: .privacy, reveal: "privacy.config"),
    ]

    // MARK: Prepared haystacks (folded once, at first use)

    private static let byID: [String: SettingsEntry] = Dictionary(entries.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
    private static let prepared: [Prepared] = entries.map(Prepared.init)

    /// One entry's text, folded into bytes once: the title, synonyms, note and place, each whole and as words.
    struct Prepared: Sendable {
        struct Field: Sendable {
            let text: [UInt8]
            let words: [[UInt8]]
            init(_ words: [String]) {
                self.words = words.map { Array($0.utf8) }
                text = Array(words.joined(separator: " ").utf8)
            }
        }
        let title: Field
        let synonyms: Field
        let note: Field
        let place: Field
        let titleLength: Int
        let paneOrder: Int

        init(_ e: SettingsEntry) {
            title = Field(SettingsSearchFold.words(e.title))
            synonyms = Field(e.synonyms.flatMap { SettingsSearchFold.words($0) + ["|"] })
            note = Field(SettingsSearchFold.words(e.note))
            place = Field(SettingsSearchFold.words(e.place))
            titleLength = e.title.count
            paneOrder = SettingsPane.sidebarPanes.firstIndex(of: e.pane) ?? SettingsPane.sidebarPanes.count
        }

        /// The summed score when every word matches; nil when one does not.
        func score(_ words: [[UInt8]]) -> Int? {
            var total = 0
            for w in words {
                var s = exact(w)
                if s == 0, w.count >= 4 { s = near(w) }
                if s == 0 { return nil }
                total += s
            }
            return total
        }

        private func exact(_ w: [UInt8]) -> Int {
            if title.words.contains(where: { SettingsSearchFold.hasPrefix($0, w) }) { return 100 }
            if SettingsSearchFold.contains(title.text, w) { return 60 }
            if SettingsSearchFold.contains(synonyms.text, w) { return 40 }
            if SettingsSearchFold.contains(note.text, w) { return 20 }
            if SettingsSearchFold.contains(place.text, w) { return 10 }
            return 0
        }

        private func near(_ w: [UInt8]) -> Int {
            func any(_ f: Field) -> Bool { f.words.contains { SettingsSearchFold.nearPrefix(w, $0) } }
            if any(title) { return 50 }
            if any(synonyms) { return 20 }
            if any(note) { return 10 }
            if any(place) { return 5 }
            return 0
        }
    }
}

extension SettingsPane {
    /// Whether this pane matches a Settings search: its title, or any setting it hosts (empty matches every pane).
    public func matches(_ query: String) -> Bool {
        let words = SettingsSearchFold.words(query)
        guard !words.isEmpty else { return true }
        let titleWords = SettingsSearchFold.words(sidebarPane.title)
        if words.allSatisfy({ w in titleWords.contains { $0.hasPrefix(w) } }) { return true }
        return SettingsIndex.search(query, limit: SettingsIndex.entries.count).contains { $0.entry.pane == sidebarPane }
    }
}

/// Case, accents, punctuation and British/American spelling folded away, so "Favourite" finds "favorite" and
/// "summarize" finds "Summarise". Both the query and the index go through the same fold.
enum SettingsSearchFold {
    /// British → American stems. Substrings, so "favourite", "favoured" and "colours" all fold.
    static let spellings: [(String, String)] = [
        ("colour", "color"), ("favour", "favor"), ("behaviour", "behavior"), ("honour", "honor"), ("flavour", "flavor"),
        ("neighbour", "neighbor"), ("labour", "labor"), ("humour", "humor"), ("centre", "center"), ("catalogue", "catalog"),
        ("dialogue", "dialog"), ("licence", "license"), ("programme", "program"), ("grey", "gray"), ("travell", "travel"),
        ("cancell", "cancel"), ("learnt", "learned"),
    ]

    /// Lowercased, accent-free alphanumeric words, spellings folded, "-ize" written "-ise".
    static func words(_ text: String) -> [String] {
        var s = text.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil)
        s = String(String.UnicodeScalarView(s.unicodeScalars.map { CharacterSet.alphanumerics.contains($0) ? $0 : " " }))
        for (uk, us) in spellings where s.contains(uk) { s = s.replacingOccurrences(of: uk, with: us) }
        // -ise / -ize (organise, summarise, prioritise, analyse): fold z after i or y to s. "size" becomes "sise" on
        // both sides, which is harmless.
        if s.contains("iz") || s.contains("yz") {
            s = s.replacingOccurrences(of: "iz", with: "is").replacingOccurrences(of: "yz", with: "ys")
        }
        return s.split(separator: " ").map(String.init)
    }

    static func hasPrefix(_ word: [UInt8], _ q: [UInt8]) -> Bool {
        guard word.count >= q.count else { return false }
        for i in 0..<q.count where word[i] != q[i] { return false }
        return true
    }

    static func contains(_ text: [UInt8], _ q: [UInt8]) -> Bool {
        guard !q.isEmpty, text.count >= q.count else { return q.isEmpty }
        let first = q[0]
        var i = 0
        let last = text.count - q.count
        outer: while i <= last {
            if text[i] == first {
                var j = 1
                while j < q.count {
                    if text[i + j] != q[j] { i += 1; continue outer }
                    j += 1
                }
                return true
            }
            i += 1
        }
        return false
    }

    /// Whether `q` is one edit (a letter added, missing, changed or two swapped) from `word` or from the start of it.
    static func nearPrefix(_ q: [UInt8], _ word: [UInt8]) -> Bool {
        guard word.count >= 3, word.count + 1 >= q.count else { return false }
        for k in max(1, q.count - 1)...(q.count + 1) where k <= word.count {
            if withinOneEdit(q, word, k) { return true }
        }
        return false
    }

    /// Whether `a` and the first `n` bytes of `b` are at most one edit apart (optimal string alignment).
    static func withinOneEdit(_ a: [UInt8], _ b: [UInt8], _ n: Int) -> Bool {
        let m = a.count
        if abs(m - n) > 1 { return false }
        var i = 0
        while i < m, i < n, a[i] == b[i] { i += 1 }
        if i == m && i == n { return true }
        func same(_ x: Int, _ y: Int) -> Bool {
            // a[x...] == b[y..<n]
            guard m - x == n - y else { return false }
            var x = x, y = y
            while x < m { if a[x] != b[y] { return false }; x += 1; y += 1 }
            return true
        }
        if m == n {
            if same(i + 1, i + 1) { return true }
            return i + 1 < m && a[i] == b[i + 1] && a[i + 1] == b[i] && same(i + 2, i + 2)
        }
        return m < n ? same(i, i + 1) : same(i + 1, i)
    }
}
