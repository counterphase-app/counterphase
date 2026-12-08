// The targets each area's items really have, for the feedback bar's chips and for checking rules. Only what is there:
// no author chip when the author is the source, no topic until the model gave one, no area without a label.

import Foundation
import CounterphaseCore

extension SocialItem {
    /// "video", "podcast", "post", "article".
    public var ruleNoun: String {
        switch kind {
        case .video: "video"
        case .podcast: "episode"
        case .post: "post"
        case .newsletter: "newsletter"
        case .blog, .hackernews, .topic: "article"
        }
    }

    /// The item key rules store for it: "feed:<feed>:<item>" (the same as the knowledge key).
    public var ruleKey: String { "feed:\(feedID):\(id)" }

    /// This item, its feed, its writer (when not the feed itself), the model's topic, the feed's label and its kind.
    public func ruleSubject(_ destination: RuleDestination = .feeds) -> RuleSubject {
        var ts = [RuleTarget(.item, key: ruleKey, label: "This " + ruleNoun)]
        ts.append(RuleTarget(.source, key: "feed:\(feedID)", label: sourceName))
        let author = creator.trimmingCharacters(in: .whitespaces)
        if !author.isEmpty, FeedFavourites.fold(author) != FeedFavourites.fold(sourceName) {
            ts.append(RuleTarget(.author, key: author, label: author))
        }
        let topic = relevanceTopic.trimmingCharacters(in: .whitespaces)
        if !topic.isEmpty { ts.append(RuleTarget(.topic, key: topic, label: topic)) }
        if let series = RuleTarget.seriesHint(from: title), FeedFavourites.fold(series) != FeedFavourites.fold(sourceName) {
            ts.append(RuleTarget(.phrase, key: series, label: "Title: \(series)"))
        }
        let area = label.trimmingCharacters(in: .whitespaces)
        if !area.isEmpty { ts.append(RuleTarget(.area, key: area, label: area)) }
        let use = FeedUse.of(self)
        ts.append(RuleTarget(.kind, key: use.rawValue, label: use.kindTitle))
        // Rules from stars and mutes made before 3 December 2026 name the source or the site.
        var source: Set<String> = ["name:" + FeedFavourites.fold(sourceName)]
        if let host = siteHost { source.insert("site:" + host) }
        var authors: Set<String> = []
        if !author.isEmpty { authors.insert(author) }
        // A star made before 3 December 2026 named a feed or a writer the same way.
        if !author.isEmpty { source.insert("name:" + FeedFavourites.fold(author)) }
        return RuleSubject(destination: destination, targets: ts, aliases: [.source: source, .author: authors], title: title)
    }

    /// A star: More · this feed (or this writer).
    public func starTarget(_ kind: SocialModel.FavouriteKind) -> RuleTarget? {
        switch kind {
        case .source: ruleSubject().targets.first { $0.kind == .source }
        case .author: creator.isEmpty ? nil : RuleTarget(.author, key: creator, label: creator)
        }
    }
}

extension FeedUse {
    /// The kind chip: "Videos", "Articles", "Podcasts".
    public var kindTitle: String {
        switch self {
        case .watch: "Videos"
        case .read: "Articles"
        case .listen: "Podcasts"
        case .posts: "Posts"
        case .messages: "Messages"
        }
    }
}

extension MailItem {
    /// A mail as its row knows it (no List-Id or byline): this mail, the sender, its area. The runtime gives the full
    /// subject from the store when it can (`FeedbackCenter.mailSubject`).
    public func ruleSubject(_ destination: RuleDestination = .mail) -> RuleSubject {
        var known = KnownMail(id: id, itemKey: KnownMail.itemKey(mid: mid, id: id), sender: addr, senderName: from, bulk: bulk,
                              category: category, subject: subject, ts: ts)
        known.noteToSelf = noteToSelf
        var s = RuleSubject.mail(known, destination: destination, sourceName: from)
        if destination == .brief, let i = s.targets.firstIndex(where: { $0.kind == .item }) {
            s.targets[i].label = "This card"
        }
        return s
    }
}

extension PersonalEntry {
    /// An agent's update: this update, the series, the agent, its kind.
    public var ruleSubject: RuleSubject {
        var s = AgentRuleSubject.make(agent: agent, agentName: agentName, series: series, item: item?.key ?? postID, kind: kind)
        s.title = title
        return s
    }
}

extension QuietUpdate {
    public func ruleSubject(agentName: String) -> RuleSubject {
        AgentRuleSubject.make(agent: agent, agentName: agentName, series: nil, item: postID, kind: kind)
    }
}

public enum AgentRuleSubject {
    public static func make(agent: String, agentName: String, series: String?, item: String, kind: AgentPostKind) -> RuleSubject {
        var ts = [RuleTarget(.item, key: "agent:\(agent):\(series ?? "-"):\(item)", label: "This update")]
        if let series, !series.isEmpty {
            ts.append(RuleTarget(.source, key: "\(agent):\(series)", label: agentName + " · " + series))
        }
        ts.append(RuleTarget(.author, key: agent, label: agentName))
        ts.append(RuleTarget(.kind, key: kind.rawValue, label: kind.title))
        return RuleSubject(destination: .agents, targets: ts)
    }
}

/// Brief cards that are not mail: an event (its series and its calendar) and a reminder (its list).
public enum BriefRuleSubjects {
    /// "This one" (this occurrence), "Every <title>" when it repeats (EventWeekdays.swift: a weekday rule names the
    /// series), its calendar. The occurrence's weekday in `calendar` is what a weekday rule checks.
    public static func event(_ e: BriefEvent, calendar: Calendar = .current) -> RuleSubject {
        var ts = [RuleTarget(.item, key: "event:" + e.id, label: "This one")]
        if !e.repeatDays.isEmpty { ts.append(RuleTarget.series(title: e.title, calendar: e.calendar)) }
        if !e.calendar.isEmpty { ts.append(RuleTarget(.source, key: "calendar:" + e.calendar, label: e.calendar)) }
        var s = RuleSubject(destination: .brief, targets: ts, title: e.title)
        s.weekday = EventWeekdays.weekday(e.start, calendar: calendar)
        s.repeatDays = EventWeekdays.sorted(e.repeatDays)
        return s
    }

    public static func reminder(_ r: ReminderItem) -> RuleSubject {
        var ts = [RuleTarget(.item, key: "reminder:" + r.id, label: "This reminder")]
        if !r.list.isEmpty { ts.append(RuleTarget(.source, key: "list:" + r.list, label: r.list)) }
        return RuleSubject(destination: .brief, targets: ts)
    }
}
