// R4 Personal agents: what reaches the Brief, by kind (docs/briefs/counterphase-personal-agents.md §UI).
//   question → Your agents, with option pills, until answered or dismissed;
//   alert with a deadline → Today when due today, else To process; without a deadline it stays in Agents;
//   brief → one expandable row ("Morning messages · 6 · 2 need a reply") only when items survive filtering;
//   result with handover_id → a chip on the originating item when one is known, else Recent in Agents;
//   note → never.
// Noise cancellation (2 December 2026, CounterphaseCore/NoiseFilter.swift) comes first: a post reaches the Brief only
// when it needs you, is done or is an alert. Held posts are listed under the agent as Quiet updates, never counted.
// With that verdict an alert without a deadline goes to To process, and a result whose item is unknown shows as Done.
// Filtering: revoked agents, muted series, expired, superseded and dismissed posts, dismissed or answered items, and the
// reader's mutes (sender, domain, keyword) go first. An item naming a message_id Counterphase already holds merges into
// that mail ("Reported by Hermes") instead of showing twice. Hints never promote anything.

import Foundation
import CounterphaseCore
import CounterphaseStore

/// Finds the item a `result` belongs to, by its handover id. The handover packets live elsewhere (agent handover);
/// until they are on this branch nothing resolves and results go to Recent.
public protocol HandoverResolving: Sendable {
    /// The originating item's id (for a mail, `mail:<id>`), or nil.
    func originatingItem(handoverID: String) -> String?
}

public struct NoHandovers: HandoverResolving {
    public init() {}
    public func originatingItem(handoverID: String) -> String? { nil }
}

/// One agent item as the Brief and the post page show it.
public struct PersonalEntry: Sendable, Hashable, Identifiable {
    public var agent: String
    public var agentName: String
    public var postID: String
    public var series: String
    public var kind: AgentPostKind
    /// Nil for a post shown as a whole (a question, a result).
    public var item: AgentPostItem?
    public var title: String
    public var gist: String?
    /// "Reported by Hermes: …".
    public var why: String
    public var link: URL?
    public var domain: String?
    public var due: Date?
    /// "Updated" since the last edition.
    public var changed: Bool
    /// The mail this item matched by message id.
    public var mailID: Int64?
    public var verdict: String?
    /// The noise verdict's reason, for hover ("Needs you: asks for approval").
    public var signal: String?
    /// True when this entry is an email-agent reply to a message the owner sent.
    public var replied: Bool = false
    /// When the agent posted this entry, for the Brief card's quiet age indicator.
    public var ts: Date? = nil
    public var id: String { agent + ":" + series + ":" + (item?.key ?? "post:" + postID) }

    public var needsReply: Bool { item?.suggest == "reply" }
}

/// A post noise cancellation held: listed under its agent, with the reason on hover and thumbs to teach.
public struct QuietUpdate: Sendable, Hashable, Identifiable {
    public var agent: String
    public var postID: String
    public var kind: AgentPostKind
    public var title: String
    public var reason: String
    public var ts: Date
    public var id: String { agent + ":" + postID }
    public init(agent: String, postID: String, kind: AgentPostKind, title: String, reason: String, ts: Date) {
        self.agent = agent; self.postID = postID; self.kind = kind; self.title = title; self.reason = reason; self.ts = ts
    }
}

public struct PersonalQuestion: Sendable, Hashable, Identifiable {
    public var agent: String
    public var agentName: String
    public var postID: String
    public var series: String
    public var title: String
    public var body: String?
    public var options: [AgentPostOption]
    public var ts: Date
    /// The noise verdict's reason, for hover.
    public var signal: String?
    public var id: String { agent + ":" + postID }
}

/// A brief edition as one expandable row.
public struct PersonalDigest: Sendable, Hashable, Identifiable {
    public var agent: String
    public var agentName: String
    public var postID: String
    public var series: String
    public var seriesName: String
    public var entries: [PersonalEntry]
    public var ts: Date
    public var id: String { agent + ":" + series }

    /// "Morning messages · 6 · 2 need a reply".
    public var line: String {
        let replies = entries.filter(\.needsReply).count
        return [seriesName, "\(entries.count)", replies > 0 ? "\(replies) need\(replies == 1 ? "s" : "") a reply" : nil]
            .compactMap { $0 }.joined(separator: " · ")
    }
}

public struct PersonalBrief: Sendable, Hashable {
    public var questions: [PersonalQuestion] = []
    public var today: [PersonalEntry] = []
    public var toProcess: [PersonalEntry] = []
    public var digests: [PersonalDigest] = []
    /// Originating item id → the result reported for it.
    public var resultChips: [String: PersonalEntry] = [:]
    /// Mail id → "Reported by Hermes".
    public var mailReports: [Int64: String] = [:]
    /// Finished work whose originating item is not known here.
    public var done: [PersonalEntry] = []
    /// Agent id → its held posts, newest first. Never in the Brief, never counted.
    public var quiet: [String: [QuietUpdate]] = [:]
    public init() {}

    public var isEmpty: Bool { questions.isEmpty && today.isEmpty && toProcess.isEmpty && digests.isEmpty && done.isEmpty }

    /// What the Brief counts: held posts are not in it.
    public var count: Int { questions.count + today.count + toProcess.count + digests.reduce(0) { $0 + $1.entries.count } + done.count }

    public static let cap = 3
}

/// The reader's mutes, from Out there and the matters rules, as they apply to an agent item.
public struct PersonalFilters: Sendable, Hashable {
    public var senders: [String] = []
    public var domains: [String] = []
    public var keywords: [String] = []
    public init(senders: [String] = [], domains: [String] = [], keywords: [String] = []) {
        self.senders = senders; self.domains = domains; self.keywords = keywords
    }

    public init(_ m: FeedMutes) { self.init(senders: m.creators, domains: m.domains, keywords: m.keywords) }

    public func hides(_ item: AgentPostItem) -> Bool {
        let text = (item.title + " " + (item.gist ?? "")).lowercased()
        if keywords.contains(where: { !$0.isEmpty && text.contains($0.lowercased()) }) { return true }
        if let from = item.from?.lowercased(), senders.contains(where: { !$0.isEmpty && from.contains($0.lowercased()) }) { return true }
        if let u = item.ref?.url.flatMap(URL.init(string:)), let host = u.host(percentEncoded: false)?.lowercased() {
            if domains.contains(where: { host == $0 || host.hasSuffix("." + $0) }) { return true }
        }
        return false
    }
}

public enum PersonalAdmission {
    /// "<f1@example.org>" and "F1@example.org" are the same message.
    public static func messageKey(_ mid: String) -> String {
        mid.trimmingCharacters(in: CharacterSet(charactersIn: "<> \t")).lowercased()
    }

    /// Posts that still count: accepted, current, not expired, not dismissed, from an active agent, series not muted.
    public static func live(_ posts: [StoredAgentPost], agents: [String: PersonalAgent], mutedSeries: Set<String>, now: Date) -> [StoredAgentPost] {
        posts.filter { p in
            guard p.status == .accepted, !p.superseded, !p.dismissed, let post = p.post, agents[p.agent]?.active == true else { return false }
            if let e = p.expires, e <= now { return false }
            return !mutedSeries.contains(p.agent + ":" + post.seriesKey)
        }
    }

    /// Each item of a post as an entry, with its stored state; dismissed and answered items, and muted ones, left out.
    public static func entries(_ p: StoredAgentPost, agentName: String, items: [String: StoredAgentItem], filters: PersonalFilters,
                               mail: [String: Int64]) -> [PersonalEntry] {
        guard let post = p.post else { return [] }
        return (post.items ?? []).compactMap { i in
            let stored = items[p.agent + ":" + post.seriesKey + ":" + i.key]
            if stored?.state != nil || filters.hides(i) { return nil }
            return entry(p, post: post, item: i, agentName: agentName, stored: stored, mail: mail)
        }
    }

    static func bodyGist(_ raw: String) -> String? {
        let collapsed = raw
            .components(separatedBy: .whitespacesAndNewlines)
            .filter { !$0.isEmpty }
            .joined(separator: " ")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !collapsed.isEmpty else { return nil }
        if collapsed.count <= 260 { return collapsed }
        return String(collapsed.prefix(257)).trimmingCharacters(in: .whitespacesAndNewlines) + "…"
    }

    static func entry(_ p: StoredAgentPost, post: AgentPost, item i: AgentPostItem?, agentName: String, stored: StoredAgentItem?,
                      mail: [String: Int64], replied: Bool = false) -> PersonalEntry {
        let link = i?.ref?.url.flatMap(AgentPostLinks.allowed)
        let mailID = i?.ref?.messageID.flatMap { mail[messageKey($0)] }
        let reason = i?.why.flatMap { $0.isEmpty ? nil : $0 }
        let bodyPreview = i == nil ? post.body.flatMap(Self.bodyGist) : nil
        let rawTitle = i?.title ?? post.title
        let title: String
        let gist: String?
        let why: String
        if replied, i == nil {
            // The agent's chip and the Replied chip already say who and what: the answer is the headline, the prompt
            // it answers sits quietly under it.
            let prompt = rawTitle.trimmingCharacters(in: .whitespacesAndNewlines)
            gist = nil
            if let answer = bodyPreview, !answer.isEmpty {
                title = answer
                why = !prompt.isEmpty && prompt != answer ? "Re: \(prompt)" : "Replied by email"
            } else {
                title = prompt.isEmpty ? "\(agentName) replied" : prompt
                why = "Replied by email"
            }
        } else {
            title = rawTitle
            gist = i?.gist ?? (bodyPreview == rawTitle ? nil : bodyPreview)
            why = "Reported by \(agentName)" + (reason.map { ": " + $0 } ?? "")
        }
        return PersonalEntry(agent: p.agent, agentName: agentName, postID: p.postID, series: post.seriesKey, kind: post.kind, item: i,
                             title: title, gist: gist, why: why,
                             link: link, domain: link.map(AgentPostLinks.domain), due: i?.dueDate, changed: stored?.changed ?? false,
                             mailID: mailID, verdict: stored?.verdict, replied: replied && i == nil, ts: p.ts)
    }

    /// Agents whose newest reply/done post of the last 24 hours (one the Brief would show: current, not expired, not
    /// a hand-over's result) is dismissed.
    static func dismissedNewestResult(_ posts: [StoredAgentPost], agents: [String: PersonalAgent], handovers: any HandoverResolving,
                                      now: Date) -> Set<String> {
        var newest: [String: StoredAgentPost] = [:]
        for p in posts {
            guard p.status == .accepted, !p.superseded, let post = p.post, post.kind == .result, agents[p.agent]?.active == true,
                  now.timeIntervalSince(p.ts) <= 86_400 else { continue }
            if let e = p.expires, e <= now { continue }
            if post.handoverID.flatMap({ handovers.originatingItem(handoverID: $0) }) != nil { continue }
            if let kept = newest[p.agent], kept.ts >= p.ts { continue }
            newest[p.agent] = p
        }
        return Set(newest.values.filter(\.dismissed).map(\.agent))
    }

    public static func compute(agents: [PersonalAgent], posts: [StoredAgentPost], items: [StoredAgentItem], series: [AgentSeriesSetting],
                               mail: [String: Int64], filters: PersonalFilters = PersonalFilters(), handovers: any HandoverResolving = NoHandovers(),
                               teaching: NoiseTeaching = NoiseTeaching(), judged: [String: NoiseVerdict] = [:],
                               pushed: PushJudgements = PushJudgements(), rules: [KnowledgeRecord] = [],
                               repliedKeys: Set<String> = [], now: Date,
                               calendar: Calendar) -> PersonalBrief {
        var out = PersonalBrief()
        let byID = Dictionary(agents.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        let muted = Set(series.filter(\.muted).map { $0.agent + ":" + $0.series })
        let itemMap = Dictionary(items.map { ($0.agent + ":" + $0.series + ":" + $0.key, $0) }, uniquingKeysWith: { a, _ in a })
        var seenSeries = Set<String>(), seenEntries = Set<String>(), seenDoneAgents = Set<String>()
        // An agent whose newest reply of the last 24 hours was dismissed shows none: an older one never pops back up.
        for agent in dismissedNewestResult(posts, agents: byID, handovers: handovers, now: now) { seenDoneAgents.insert(agent) }
        for p in live(posts, agents: byID, mutedSeries: muted, now: now).sorted(by: { $0.ts > $1.ts }) {
            guard var post = p.post, let agent = byID[p.agent] else { continue }
            let origin = post.handoverID.flatMap { handovers.originatingItem(handoverID: $0) }
            // Pushed through counterphase-agent: the on-Mac model's line is the title, and its verdict replaces the
            // word lists (PushInbox.swift).
            let key = p.agent + ":" + p.postID
            let push = pushed.byPost[key]
            let isReply = repliedKeys.contains(key)
            // One line-writer for every agent update: the model's line, else (pushed, not judged yet or no model) the
            // agent's own title trimmed. A linked post's single item carries the same line, so the Brief never shows
            // the agent's raw title instead.
            let line: String? = if let t = push?.title, !t.isEmpty { t }
                else if pushed.pushed[key] != nil { AgentUpdateLine.fallback(title: post.title, kind: post.kind.rawValue, agent: agent.name) }
                else { nil }
            if let line {
                post.title = line
                if var items = post.items, items.count == 1, items[0].key == "main" { items[0].title = line; post.items = items }
            }
            var noise: NoiseVerdict
            if isReply, post.kind == .result {
                // Email reply to the owner's own message: never score the echoed subject ("can you read me") as Needs you.
                let bodyText = NoiseText(agent: post.agent, title: "", body: post.body ?? "")
                if let bodyVerdict = NoiseRules.wording(bodyText), bodyVerdict.signal == .alert || bodyVerdict.signal == .needsYou {
                    noise = bodyVerdict
                } else {
                    noise = NoiseVerdict(.done, "Replied: answered your message", basis: .fields)
                }
            } else {
                noise = AgentNoise.verdict(post, handoverKnown: origin != nil, teaching: teaching, model: push?.verdict ?? judged[key],
                                           preferModel: pushed.pushed[key] != nil)
            }
            // Your rules first: Never mutes the update, Less keeps it quiet, More shows it.
            if !rules.isEmpty, let w = RuleResolver.winner(AgentRuleSubject.make(agent: p.agent, agentName: agent.name, series: post.seriesKey,
                                                                                    item: p.postID, kind: post.kind), ordered: rules) {
                if w.effect == .never { continue }
                noise = NoiseVerdict(w.effect == .more ? .done : .held, w.why, basis: .taught)
            }
            guard noise.shows else {
                out.quiet[p.agent, default: []].append(QuietUpdate(agent: p.agent, postID: p.postID, kind: post.kind, title: post.title,
                                                                   reason: noise.reason, ts: p.ts))
                continue
            }
            let all = entries(p, agentName: agent.name, items: itemMap, filters: filters, mail: mail)
            // Merged into mail Counterphase already holds: the mail carries "Reported by …", the item does not repeat.
            for e in all { if let m = e.mailID { out.mailReports[m] = "Reported by \(agent.name)" } }
            // Newest edition first: an item key already shown from a later edition is not repeated.
            let own = all.filter { e in
                guard e.mailID == nil, seenEntries.insert(e.id).inserted else { return false }
                guard !rules.isEmpty, let w = RuleResolver.winner(e.ruleSubject, ordered: rules) else { return true }
                return w.effect == .more
            }.map { e -> PersonalEntry in
                var e = e
                e.signal = noise.reason
                return e
            }
            switch post.kind {
            case .question:
                guard p.answer == nil else { continue }
                out.questions.append(PersonalQuestion(agent: p.agent, agentName: agent.name, postID: p.postID, series: post.seriesKey,
                                                      title: post.title, body: post.body, options: post.options ?? [], ts: p.ts,
                                                      signal: noise.reason))
            case .alert:
                if (post.items ?? []).isEmpty {
                    var e = entry(p, post: post, item: nil, agentName: agent.name, stored: nil, mail: mail)
                    e.signal = noise.reason
                    out.toProcess.append(e)
                }
                // With deadlines, the dated items speak for the alert; without any, it is the alert itself (a failure).
                let dated = own.contains { $0.due != nil }
                for e in own {
                    guard let due = e.due else { if !dated { out.toProcess.append(e) }; continue }
                    if due < calendar.startOfDay(for: now).addingTimeInterval(-86_400) { continue }   // long past: Agents only
                    if calendar.isDate(due, inSameDayAs: now) { out.today.append(e) } else { out.toProcess.append(e) }
                }
            case .brief:
                if seenSeries.insert(p.agent + ":" + post.seriesKey).inserted, !own.isEmpty {
                    out.digests.append(PersonalDigest(agent: p.agent, agentName: agent.name, postID: p.postID, series: post.seriesKey,
                                                      seriesName: PersonalSeriesHealth.name(post.seriesKey), entries: own, ts: p.ts))
                }
            case .result:
                var e = entry(p, post: post, item: nil, agentName: agent.name, stored: nil, mail: mail, replied: isReply)
                e.signal = noise.reason
                // A pushed result carries its link on its one item.
                if e.link == nil, post.items?.count == 1, let u = post.items?.first?.ref?.url.flatMap(AgentPostLinks.allowed) {
                    e.link = u
                    e.domain = AgentPostLinks.domain(u)
                }
                if let origin {
                    out.resultChips[origin] = e
                } else {
                    // Brief stays calm: only the newest reply/done card per agent, and only from the last 24 hours.
                    guard now.timeIntervalSince(p.ts) <= 86_400, seenDoneAgents.insert(p.agent).inserted else { continue }
                    out.done.append(e)
                }
            case .note:
                break
            }
        }
        out.today.sort { ($0.due ?? .distantFuture) < ($1.due ?? .distantFuture) }
        out.toProcess.sort { ($0.due ?? .distantFuture) < ($1.due ?? .distantFuture) }
        return out
    }
}
