// R3-B Settings → Out there: sites waiting for the reader's OK (feeds from the file or OPML are never fetched before
// it), OPML import with a local preview, OPML export and "Copy as TOML" of the effective list, newsletters already
// in mail, digest/live per feed, and mutes.

import Foundation
import AppKit
import CounterphaseConfig
import CounterphaseStore

extension SettingsModel {
    func reloadR3B() {
        let feeds = FeedStore(store.db)
        feedMutes = (try? feeds.mutes()) ?? FeedMutes()
        newsletterSenders = (try? NewsletterMail.senders(store.db)) ?? []
    }

    /// Sites of followed feeds that have not been agreed yet; nothing is fetched from them until each is allowed.
    public var pendingHosts: [String] { FeedStore.pendingHosts(feeds, allowed: allowedHosts) }

    /// The reader's OK for one site, after reading its disclosure.
    public func allowHost(_ host: String) {
        do {
            try FeedStore.allow(host, in: store)
            reloadOutThere()
            services.sourcesChanged(.feeds(adding: host))
            notice = "Allowed \(host). Its feeds are fetched now."
        } catch {
            notice = "That could not be saved."
        }
    }

    public func setFeedMode(_ id: Int64, _ mode: FeedMode) {
        try? FeedStore(store.db).setMode(id, mode)
        reloadOutThere()
        services.sourcesChanged(.feeds())
    }

    // MARK: OPML

    /// Reads an OPML file into a preview. Nothing is stored or fetched.
    public func previewOPML(_ data: Data) {
        opmlProblem = nil
        do {
            opmlPreview = OPML.preview(try OPML.parse(data), existing: feeds)
            if opmlPreview?.additions.isEmpty == true, opmlPreview?.duplicates.isEmpty == true, opmlPreview?.invalid.isEmpty == true {
                opmlPreview = nil
                opmlProblem = "That file lists no feeds."
            }
            outThere.pendingImport = opmlPreview.map { SourceImport(opml: $0) }   // R3-D: the shared preview
            if opmlPreview != nil { outThere.section = .feeds }
        } catch let e as OPMLError {
            opmlPreview = nil
            opmlProblem = e.description
        } catch {
            opmlPreview = nil
            opmlProblem = "That file could not be read."
        }
    }

    public func cancelOPML() { opmlPreview = nil; opmlProblem = nil; outThere.pendingImport = nil }

    /// Adds the preview's feeds, labels kept. Sites not yet allowed wait under "Waiting for your OK".
    public func confirmOPML() {
        if outThere.pendingImport?.origin == .opml { confirmImport(); return }   // R3-D: the reader's picks and batch consent
        guard let preview = opmlPreview else { return }
        let store = FeedStore(self.store.db)
        var added = 0
        for a in preview.additions where (try? store.add(a.url, kind: a.kind, title: a.title, label: a.label, now: services.now())) != nil {
            added += 1
        }
        opmlPreview = nil
        reloadOutThere()
        services.sourcesChanged(.feeds(adding: SourceChange.feedsName(added, single: preview.additions.first?.title)))
        let waiting = pendingHosts.count
        notice = "Added \(added) \(added == 1 ? "feed" : "feeds")." + (waiting > 0 ? " \(waiting) \(waiting == 1 ? "site waits" : "sites wait") for your OK before anything is fetched." : "")
    }

    public var opmlExport: String { OPML.export(feeds) }
    public var tomlExport: String { FeedTOML.export(feeds) }

    public func copyTOML(to pasteboard: NSPasteboard = .general) {
        pasteboard.clearContents()
        pasteboard.setString(tomlExport, forType: .string)
        notice = "Copied \(OPML.exportable(feeds).count) feeds as TOML. Paste them into counterphase.toml."
    }

    // MARK: Newsletters

    public func isFollowing(_ sender: NewsletterMail.Sender) -> Bool {
        let url = NewsletterMail.url(listID: sender.listID)
        return feeds.contains { $0.url == url }
    }

    /// Follows a newsletter already in mail: its issues are read from this Mac's store; nothing is fetched.
    public func followNewsletter(_ sender: NewsletterMail.Sender) {
        let url = NewsletterMail.url(listID: sender.listID)
        if let f = feeds.first(where: { $0.url == url }) {
            try? FeedStore(store.db).remove(f.id)
            notice = "No longer in Feeds. The mail itself is untouched."
        } else {
            _ = try? FeedStore(store.db).add(url, kind: .newsletter, title: sender.title, now: services.now())
            notice = "\(sender.title) now shows in Feeds, read from your mail on this Mac."
        }
        reloadOutThere()
        services.sourcesChanged(.feeds(adding: isFollowing(sender) ? sender.title : nil))
    }

    // MARK: Mutes

    public func addKeywordMute() {
        let word = muteDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !word.isEmpty else { return }
        try? FeedStore(store.db).mute(.keyword, word, now: services.now())
        muteDraft = ""
        reloadR3B()
        services.sourcesChanged(.feeds())
    }

    public func unmute(_ kind: FeedMutes.Kind, _ value: String) {
        try? FeedStore(store.db).unmute(kind, value)
        reloadR3B()
        services.sourcesChanged(.feeds())
        notice = "\(value) is back in Feeds."
    }
}
