// The owner-run replay (rules revision 2): the last 90 days of mail decided again under the prototype's rules and under
// the lanes, measured against what the reader did. Counts only: the report holds numbers, never a subject, an address
// or a body, so it can be read or copied without anything leaving the Mac.
//
// Targets (docs/briefs/counterphase-triage-actions-live-handoff.md §1):
//   - strong-bulk share of Needs you under 1%;
//   - recall of mail replied to within 48 hours must not fall;
//   - opened ÷ shown in Worth reading;
//   - thumbs-down per 100 shown.
// The replay leaves teaching out (a past thumbs-down would otherwise decide its own mail), and pins (when a mail was
// pinned is not stored). Both sides see the same mail, tags and favourites the reader added.

import Foundation

public struct LaneReplayReport: Codable, Sendable, Hashable {
    public struct Side: Codable, Sendable, Hashable {
        public var revision: Int
        public var needsYou = 0
        public var needsYouStrongBulk = 0
        public var worthReading = 0
        public var worthReadingOpened = 0
        public var held = 0
        public var replied48 = 0
        public var replied48NeedsYou = 0
        public var thumbsDownShown = 0

        public var shown: Int { needsYou + worthReading }
        /// Strong-bulk share of Needs you, in percent.
        public var strongBulkShare: Double? { needsYou == 0 ? nil : 100 * Double(needsYouStrongBulk) / Double(needsYou) }
        /// Recall of mail replied to within 48 hours, in percent.
        public var recall48: Double? { replied48 == 0 ? nil : 100 * Double(replied48NeedsYou) / Double(replied48) }
        public var openedShare: Double? { worthReading == 0 ? nil : 100 * Double(worthReadingOpened) / Double(worthReading) }
        public var thumbsDownPer100: Double? { shown == 0 ? nil : 100 * Double(thumbsDownShown) / Double(shown) }
    }

    public var days: Int
    public var messages: Int
    public var strongBulk: Int
    public var old: Side
    public var new: Side

    /// Plain text with numbers only, ready to paste.
    public var text: String {
        func pct(_ v: Double?) -> String { v.map { String(format: "%.1f%%", $0) } ?? "—" }
        func num(_ v: Double?) -> String { v.map { String(format: "%.1f", $0) } ?? "—" }
        let rows: [(String, String, String)] = [
            ("Needs you", "\(old.needsYou)", "\(new.needsYou)"),
            ("  strong bulk in Needs you", "\(old.needsYouStrongBulk) (\(pct(old.strongBulkShare)))",
             "\(new.needsYouStrongBulk) (\(pct(new.strongBulkShare)))"),
            ("Worth reading", "—", "\(new.worthReading)"),
            ("  opened ÷ shown", "—", pct(new.openedShare)),
            ("Held", "\(old.held)", "\(new.held)"),
            ("Replied within 48 h", "\(old.replied48)", "\(new.replied48)"),
            ("  of those in Needs you (recall)", "\(old.replied48NeedsYou) (\(pct(old.recall48)))",
             "\(new.replied48NeedsYou) (\(pct(new.recall48)))"),
            ("Thumbs-down per 100 shown", num(old.thumbsDownPer100), num(new.thumbsDownPer100)),
        ]
        var lines = ["Counterphase triage replay · last \(days) days · \(messages) mails · \(strongBulk) with strong bulk headers",
                     "| | Before (rules \(old.revision)) | Lanes (rules \(new.revision)) |", "|---|---:|---:|"]
        lines += rows.map { "| \($0.0) | \($0.1) | \($0.2) |" }
        lines.append("Targets: strong bulk under 1% of Needs you; recall does not fall. Counts only; nothing leaves this Mac.")
        return lines.joined(separator: "\n")
    }
}

public enum LaneReplay {
    /// - Parameters:
    ///   - tags: the classifier and summary tags the store holds, by message.
    ///   - favourites: the writers the reader added (derived ones are worked out again on each side).
    ///   - opened: mail opened in Counterphase; `thumbsDown`: mail given a thumbs-down (or Does not).
    public static func run(_ msgs: [PipelineMessage], tags: [Int64: SummaryTags], favourites manual: Favourites = Favourites(),
                           opened: Set<Int64> = [], thumbsDown: Set<Int64> = [], now: Int, days: Int = 90) -> LaneReplayReport {
        let lanes = Pipeline.run(msgs, now: now, rules: .lanes)
        let proto = Pipeline.run(msgs, now: now, rules: .prototype)
        let from = now - days * 86_400, to = now - Pipeline.h48
        let window = lanes.inbound.filter { $0.ts >= from && $0.ts <= to }
        let strong = Set(window.filter { lanes.features[$0.id]?.1.bulk?.strong == true }.map(\.id))

        func side(_ run: Pipeline.RunResult, _ rules: RulesRevision) -> LaneReplayReport.Side {
            let newsletters = run.inbound.compactMap { m -> NewsletterRow? in
                guard run.features[m.id]?.1.category == .newsletter else { return nil }
                return NewsletterRow(fromName: m.fromName, detail: detail(m, run))
            }
            let fav = MattersRules.deriveFavourites(newsletters, nudges: [:], old: manual).favourites
            var s = LaneReplayReport.Side(revision: rules.rawValue)
            for m in window {
                guard let (_, ctx) = run.features[m.id], let d = run.decisions[m.id] else { continue }
                let det = detail(m, run)
                let isFav = MattersRules.favourite(fav, fromName: m.fromName, fromAddr: m.fromAddr, skey: m.signals.skey.pyLower)
                let lane: Lane
                switch rules {
                case .prototype:
                    lane = MattersRules.decide(detail: det, category: ctx.category.rawValue, bucket: d.bucket.rawValue, tags: tags[m.id],
                                               isFavourite: isFav).0 ? .needsYou : .held
                case .lanes:
                    lane = MattersRules.decideLane(detail: det, category: ctx.category.rawValue, bucket: d.bucket.rawValue, tags: tags[m.id],
                                                   isFavourite: isFav, bulk: det.bulk).lane
                }
                switch lane {
                case .needsYou:
                    s.needsYou += 1
                    if strong.contains(m.id) { s.needsYouStrongBulk += 1 }
                case .worthReading:
                    s.worthReading += 1
                    if m.signals.read || opened.contains(m.id) { s.worthReadingOpened += 1 }
                case .held:
                    s.held += 1
                }
                if m.signals.replied48 {
                    s.replied48 += 1
                    if lane == .needsYou { s.replied48NeedsYou += 1 }
                }
                if lane != .held && thumbsDown.contains(m.id) { s.thumbsDownShown += 1 }
            }
            return s
        }
        return LaneReplayReport(days: days, messages: window.count, strongBulk: strong.count, old: side(proto, .prototype),
                                new: side(lanes, .lanes))
    }

    static func detail(_ m: PipelineMessage, _ run: Pipeline.RunResult) -> MattersDetail {
        let s = m.signals
        let x = run.features[m.id].map { Dictionary($0.0.map { ($0.key, $0.value) }, uniquingKeysWith: { a, _ in a }) } ?? [:]
        let bulk = run.features[m.id]?.1.bulk
        return MattersDetail(replied: s.replied, junk: s.junk, skey: s.skey, x: x, read: s.read, kept: s.kept, bulkStrong: bulk?.strong,
                             bulkFacts: bulk?.facts, listKey: bulk.flatMap { BulkVerdict.listKey(account: m.account, listId: $0.listId) })
    }
}
