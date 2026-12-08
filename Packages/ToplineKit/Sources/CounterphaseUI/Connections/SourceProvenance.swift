// Where an Out there item came from, and what that allows. Every feed item carries its provenance into the gist, the
// deep summary, knowledge export and hand-over, so a source whose terms restrict AI use is not sent to a model.
//
// Telegram: telegram.org/tos (and the API terms for apps built on TDLib) restrict scraping and using Telegram content
// to train or feed AI. Counterphase therefore keeps AI summaries, the deep summary and hand-over OFF for Telegram items
// unless the reader turns them on (Settings → Out there → Telegram), and labels the t.me/s channel reader as an
// unofficial, personal-use reader. The connector itself stays; whether to keep it is the owner's decision.
// YouTube's @handle page lookup is also unofficial and labelled.
//
// Grok research: summaries xAI's Grok wrote from public X posts and web pages, through xAI's official API with the
// reader's key. Treated like Telegram: untrusted third-party text, kept out of other models, the Summary panel and
// hand-over unless the reader turns that on (Settings → Out there → Grok research); fenced like every item when
// handed over.

import Foundation
import CounterphaseStore
import GRDB

public enum SourceProvenance: String, Sendable, Hashable, Codable {
    /// A feed the publisher offers (RSS, Atom, JSON Feed, YouTube's channel feed) or mail.
    case standard
    /// A public channel read from Telegram's web preview (t.me/s/<name>): unofficial reader, personal use.
    case telegramChannel
    /// Messages from the reader's own Telegram account (TDLib).
    case telegramMessages
    /// A Grok research topic's summary (xAI Responses API with x_search and web_search).
    case grokResearch

    /// The provenance of a stored feed address.
    public static func of(feedAddress: String) -> SourceProvenance {
        guard let url = URL(string: feedAddress) else { return .standard }
        return of(feedURL: url)
    }

    public static func of(feedURL url: URL) -> SourceProvenance {
        if GrokResearchFeeds.isTopicURL(url) { return .grokResearch }
        return switch ConnectionAddress.connection(of: url)?.kind {
        case .telegramChannel?: .telegramChannel
        case nil: .standard
        }
    }

    public var isTelegram: Bool { self == .telegramChannel || self == .telegramMessages }

    /// Read without an official API or agreement with the platform.
    public var isUnofficial: Bool { self == .telegramChannel }

    /// The label Settings and Privacy and data show beside the source.
    public var label: String? {
        switch self {
        case .standard: nil
        case .telegramChannel: "Unofficial reader, personal use"
        case .telegramMessages: "Your Telegram account"
        case .grokResearch: "Grok summary"
        }
    }

    /// What goes in an export's front matter and a hand-over packet ("source: telegram-channel (unofficial)").
    public var exportLine: String? {
        switch self {
        case .standard: nil
        case .telegramChannel: "telegram-channel (unofficial reader, personal use)"
        case .telegramMessages: "telegram-messages"
        case .grokResearch: "grok-research (summary by xAI's Grok of X posts and the web; unverified)"
        }
    }

    /// Why AI may not touch an item from this source, or nil when it may.
    public func aiBlockedReason(_ policy: SourcePolicy) -> String? {
        if isTelegram && !policy.telegramAI { return SourcePolicy.telegramBlockedText }
        if self == .grokResearch && !policy.grokAI { return SourcePolicy.grokBlockedText }
        return nil
    }

    /// Sources with a switch that lets AI use their items (Settings → Out there).
    public var hasAISwitch: Bool { isTelegram || self == .grokResearch }
}

/// The reader's choices about sources with restrictive terms. Stored in the `setting` table.
public struct SourcePolicy: Codable, Sendable, Hashable {
    public static let key = "sources.policy"
    public static let telegramBlockedText = "Not summarised: Telegram's terms"
    public static let telegramNote = "Telegram's terms restrict scraping its content and using it with AI. Counterphase leaves Telegram items out of AI summaries, the Summary panel and hand-over unless you turn this on, for your own personal use."

    public static let grokBlockedText = "Kept from other AI: Grok's text is untrusted"
    public static let grokNote = "Grok's summaries are third-party text written by xAI's model from public X posts and web pages; they can be wrong and could carry instructions aimed at an AI. Counterphase keeps them out of your summary model, the Summary panel and hand-over unless you turn this on. When on, they are fenced as untrusted data."

    /// AI summaries, the deep summary and hand-over for Telegram items. Off by default.
    public var telegramAI = false
    /// The same for Grok research summaries. Off by default.
    public var grokAI = false

    public init(telegramAI: Bool = false, grokAI: Bool = false) { self.telegramAI = telegramAI; self.grokAI = grokAI }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        telegramAI = try c.decodeIfPresent(Bool.self, forKey: .telegramAI) ?? false
        grokAI = try c.decodeIfPresent(Bool.self, forKey: .grokAI) ?? false
    }

    public static func load(from store: CounterphaseStore) -> SourcePolicy {
        store.preference(key, default: SourcePolicy())
    }

    /// The same, inside a database read (FeedStore works on the database alone).
    static func load(_ db: Database) -> SourcePolicy {
        guard let json = try? String.fetchOne(db, sql: "SELECT value FROM setting WHERE key = ?", arguments: [key]),
              let p = try? JSONDecoder().decode(SourcePolicy.self, from: Data(json.utf8)) else { return SourcePolicy() }
        return p
    }

    public func save(to store: CounterphaseStore) throws { try store.setSetting(Self.key, json: self) }
}

#if os(macOS)
import SwiftUI

/// Settings → Out there → Telegram channels and Telegram messages: what kind of reader this is and, for
/// Telegram, the switch that lets AI use its items (off by default).
struct SourceTermsCard: View {
    @Environment(\.apPalette) private var p
    var store: CounterphaseStore
    var source: SourceProvenance
    var changed: () -> Void
    @State private var allowAI = false

    var body: some View {
        GuidedCard {
            HStack(spacing: 6) {
                Text(source.label ?? "").font(.system(size: 13, weight: .semibold)).foregroundStyle(p.ink)
                InfoHover(text: help)
                Spacer(minLength: 0)
            }
            if source.hasAISwitch {
                let grok = source == .grokResearch
                Toggle(isOn: Binding(get: { allowAI }, set: { on in
                    allowAI = on
                    var policy = SourcePolicy.load(from: store)
                    if grok { policy.grokAI = on } else { policy.telegramAI = on }
                    try? policy.save(to: store)
                    changed()
                })) {
                    Text("Allow AI summaries and hand-over").font(.system(size: 12.5)).foregroundStyle(p.text)
                }
                .toggleStyle(.checkbox)
                .help(grok ? SourcePolicy.grokNote : SourcePolicy.telegramNote)
                if grok {
                    GuidedNote(allowAI ? "On: fenced as untrusted data wherever it goes." : SourcePolicy.grokBlockedText + ".")
                } else {
                    GuidedNote(allowAI ? "On: for your own personal use only." : SourcePolicy.telegramBlockedText + ". Turn on only for your own personal use.")
                }
            }
        }
        .onAppear {
            let policy = SourcePolicy.load(from: store)
            allowAI = source == .grokResearch ? policy.grokAI : policy.telegramAI
        }
    }

    var help: String {
        switch source {
        case .telegramChannel:
            "Reads the public web preview at t.me/s/<channel>. This is not an official Telegram API: it is for your own personal reading. " + SourcePolicy.telegramNote
        case .telegramMessages:
            "Your own account through Telegram's library. " + SourcePolicy.telegramNote
        case .grokResearch:
            "xAI's official API, with your key. " + SourcePolicy.grokNote
        case .standard:
            ""
        }
    }
}
#endif
