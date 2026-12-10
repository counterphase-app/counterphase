// Signals -> features -> decisions -> backtest. Port of the pure part of tools/nc/nclib/pipeline.py:
// `load` and `run` read and write SQLite and stay in CounterphaseStore; everything they call is here, taking
// its inputs as parameters.

import Foundation

/// One stored message with where it is filed, as `pipeline.load` returns it.
public struct PipelineMessage: Codable, Sendable, Hashable {
    public var id: Int64
    public var mid: String
    public var account: String?
    public var ts: Int
    public var hdrTs: Int?
    public var fromName: String?
    public var fromAddr: String?
    public var toAddrs: String?
    public var ccAddrs: String?
    public var replyTo: String?
    public var subject: String?
    public var inReplyTo: String?
    public var refs: String?
    public var listUnsub: Int
    public var listId: String?
    public var precedence: String?
    public var autoSubmitted: String?
    public var esp: Int
    public var returnPath: String?
    public var size: Int?
    public var snippet: String?
    /// Folder roles of the live copies: inbox, archive, sent, junk, important, newsletters, starred, gm_important...
    public var roles: Set<String>
    public var flags: Set<String>
    public var `where`: [String]
    /// Roles of copies that have left their folder.
    public var gone: [String]
    /// What he did, filled in by `Pipeline.signals`.
    public var signals = Signals()
    /// Revision 2's extra header facts (nil before they were stored, and in the golden files).
    public var listUnsubPost: Int?
    public var listUnsubHost: String?

    enum CodingKeys: String, CodingKey {
        case id, mid, account, ts, subject, refs, esp, precedence, size, snippet, roles, flags, `where`, gone
        case hdrTs = "hdr_ts", fromName = "from_name", fromAddr = "from_addr", toAddrs = "to_addrs", ccAddrs = "cc_addrs"
        case replyTo = "reply_to", inReplyTo = "in_reply_to", listUnsub = "list_unsub", listId = "list_id"
        case autoSubmitted = "auto_submitted", returnPath = "return_path"
        case listUnsubPost = "list_unsub_post", listUnsubHost = "list_unsub_host"
    }

    public init(id: Int64, mid: String, account: String? = nil, ts: Int, hdrTs: Int? = nil, fromName: String? = "", fromAddr: String? = "",
                toAddrs: String? = "", ccAddrs: String? = "", replyTo: String? = "", subject: String? = "", inReplyTo: String? = "",
                refs: String? = "", listUnsub: Int = 0, listId: String? = "", precedence: String? = "", autoSubmitted: String? = "",
                esp: Int = 0, returnPath: String? = "", size: Int? = nil, snippet: String? = "", roles: Set<String> = [],
                flags: Set<String> = [], where: [String] = [], gone: [String] = []) {
        self.id = id; self.mid = mid; self.account = account; self.ts = ts; self.hdrTs = hdrTs; self.fromName = fromName
        self.fromAddr = fromAddr; self.toAddrs = toAddrs; self.ccAddrs = ccAddrs; self.replyTo = replyTo; self.subject = subject
        self.inReplyTo = inReplyTo; self.refs = refs; self.listUnsub = listUnsub; self.listId = listId; self.precedence = precedence
        self.autoSubmitted = autoSubmitted; self.esp = esp; self.returnPath = returnPath; self.size = size; self.snippet = snippet
        self.roles = roles; self.flags = flags; self.where = `where`; self.gone = gone
    }

    public var categoriserInput: CategoriserInput {
        CategoriserInput(listUnsub: listUnsub, listId: listId, precedence: precedence, esp: esp, returnPath: returnPath,
                         autoSubmitted: autoSubmitted, inReplyTo: inReplyTo, snippet: snippet, fromName: fromName, fromAddr: fromAddr,
                         subject: subject, listUnsubPost: listUnsubPost, listUnsubHost: listUnsubHost)
    }
}

/// Revealed preference for one inbound message.
public struct Signals: Codable, Sendable, Hashable {
    public var isSent = false
    public var fromSelf = false
    public var relay = false
    public var skey = ""
    public var replied = false
    public var replyTs: Int?
    public var latency: Int?
    public var replied48 = false
    public var read = false
    public var flagged = false
    public var kept = false
    public var junk = false
    public var filedNewsletter = false
    public var ignored = false
    public var bulkEv: [String] = []
    public var bulk = false
    public var nRcpt = 0
    public var addressing = "list"

    enum CodingKeys: String, CodingKey {
        case relay, skey, replied, latency, replied48, read, flagged, kept, junk, ignored, bulk, addressing
        case isSent = "is_sent", fromSelf = "from_self", replyTs = "reply_ts", filedNewsletter = "filed_newsletter"
        case bulkEv = "bulk_ev", nRcpt = "n_rcpt"
    }

    public init() {}
}

/// What was knowable about a sender at one moment.
public struct SenderStats: Codable, Sendable, Hashable {
    public var n = 0, replied = 0, read = 0, kept = 0
}

/// The context a feature vector was computed in, used to phrase the reasons.
public struct FeatureContext: Codable, Sendable, Hashable {
    public var s: SenderStats
    public var d: SenderStats
    public var wrote: Int
    public var category: MailCategory
    public var personal: Bool
    /// Revision 2: the strong bulk verdict (nil under the prototype's rules).
    public var bulk: BulkVerdict?
}

/// An explicit correction on one message.
public enum Override: String, Codable, Sendable, Hashable { case important = "imp", notImportant = "not" }

/// One teaching event, in the order it was recorded.
public struct TeachingEvent: Codable, Sendable, Hashable {
    public var kind: String
    public var msgId: Int64?
    public var sender: String?
    enum CodingKeys: String, CodingKey { case kind, sender, msgId = "msg_id" }
    public init(kind: String, msgId: Int64?, sender: String?) { self.kind = kind; self.msgId = msgId; self.sender = sender }
}

public struct Decision: Codable, Sendable, Hashable {
    public var p: Double
    public var bucket: Bucket
    public var why: [String]
}

public struct BacktestResult: Codable, Sendable, Hashable {
    public struct Row: Codable, Sendable, Hashable { public var id: Int64; public var score: Double; public var bucket: Bucket; public var why: [String] }
    public var ts: Int
    public var train: Int
    public var trainPos: Double
    public var fitted: Bool
    public var test: Int
    public var replied48 = 0, replied48Important = 0, replied48Unsorted = 0, replied48Cancelled = 0
    public var repliedLater = 0, repliedLaterImportant = 0
    public var important = 0, importantIgnored = 0, importantNoReply = 0
    public var unsorted = 0, cancelled = 0, cancelledReplied = 0, kept = 0, keptImportant = 0
    public var misses: [Row] = []
    public var ignored: [Row] = []

    enum CodingKeys: String, CodingKey {
        case ts, train, fitted, test, replied48, important, unsorted, cancelled, kept, misses, ignored
        case trainPos = "train_pos", replied48Important = "replied48_important", replied48Unsorted = "replied48_unsorted"
        case replied48Cancelled = "replied48_cancelled", repliedLater = "replied_later", repliedLaterImportant = "replied_later_important"
        case importantIgnored = "important_ignored", importantNoReply = "important_no_reply", cancelledReplied = "cancelled_replied"
        case keptImportant = "kept_important"
    }
}

public enum Pipeline {
    public static let h48 = 48 * 3600
    public static let teachStep = 1.5
    public static let teachCap = 4.5
    public static let backtestDays = 30

    // MARK: who he is

    /// Addresses that are him: senders of Sent mail, plus sole-recipient addresses many senders write to.
    public static func myAddresses(_ msgs: [PipelineMessage]) -> Set<String> {
        var sentFrom: [String: Int] = [:]
        for m in msgs where m.roles.contains("sent") {
            if let a = m.fromAddr, !a.isEmpty { sentFrom[a, default: 0] += 1 }
        }
        var out = Set(sentFrom.filter { $0.value >= 2 || sentFrom.count == 1 }.keys)
        var sole: [String: Int] = [:], doms: [String: Set<String>] = [:]
        let inbound = msgs.filter { !$0.roles.contains("sent") }
        for m in inbound {
            let to = (m.toAddrs ?? "").pySplit
            if to.count == 1 && (m.ccAddrs ?? "").isEmpty {
                sole[to[0], default: 0] += 1
                doms[to[0], default: []].insert(Categoriser.orgDomain(m.fromAddr ?? ""))
            }
        }
        let floor = Swift.max(10, 0.03 * Double(inbound.count))
        out.formUnion(sole.filter { Double($0.value) >= floor && doms[$0.key]!.count >= 5 }.keys)
        return out
    }

    // MARK: notes to yourself

    /// Mail you sent yourself (4 December 2026, owner): from one of your addresses, addressed only to your own addresses
    /// (at least one, To and Cc), not a reply, with no list or automated headers, and not from an address one of your
    /// personal agents writes from. Group mail, list mail, a script's report and a Sent-only copy (never inbound) are not
    /// notes.
    public static func isNoteToSelf(_ m: PipelineMessage, me: Set<String>, agents: Set<String> = []) -> Bool {
        let mine = Set(me.map { $0.lowercased() })
        let from = (m.fromAddr ?? "").lowercased()
        guard !from.isEmpty, mine.contains(from), !agents.contains(where: { $0.lowercased() == from }) else { return false }
        let rcpt = Set(((m.toAddrs ?? "") + " " + (m.ccAddrs ?? "")).pySplit.map { $0.lowercased() })
        guard !rcpt.isEmpty, rcpt.isSubset(of: mine) else { return false }
        if !(m.inReplyTo ?? "").isEmpty || Categoriser.replyPrefix.match(m.subject ?? "") != nil { return false }
        if !Categoriser.bulkReasons(m.categoriserInput).isEmpty || (m.listUnsubPost ?? 0) != 0 { return false }
        return true
    }

    // MARK: signals

    /// Revealed preference: what he did with each inbound message. Returns inbound and sent mail, each by time.
    public static func signals(_ msgs: [PipelineMessage], me: Set<String>) -> (inbound: [PipelineMessage], sent: [PipelineMessage]) {
        var msgs = msgs
        var names: [String: Set<String>] = [:]
        for i in msgs.indices {
            let m = msgs[i]
            msgs[i].signals.isSent = (m.roles.contains("sent") || m.gone.contains("sent")) && m.roles.subtracting(["sent"]).isEmpty
            names[m.fromAddr ?? "", default: []].insert((m.fromName ?? "").pyLower)
        }
        var byMid: [String: Int] = [:]
        for (i, m) in msgs.enumerated() { byMid[m.mid] = i }
        // Sent mail is what sits in a Sent folder; a copy that also arrived elsewhere still counts as inbound.
        let sent = msgs.filter { $0.roles.contains("sent") || $0.gone.contains("sent") }.stableSorted { $0.ts < $1.ts }
        var replyTs: [String: Int] = [:]
        for s in sent {
            let irt = (s.inReplyTo ?? "").pySplit
            let target = irt.isEmpty ? Array((s.refs ?? "").pySplit.suffix(1)) : Array(irt.prefix(1))
            for t in target {
                if let j = byMid[t], !msgs[j].signals.isSent, s.ts >= msgs[j].ts - 300 {
                    replyTs[t] = Swift.min(replyTs[t] ?? s.ts, s.ts)
                }
            }
        }
        var inbound = msgs.filter { !$0.signals.isSent }.stableSorted { $0.ts < $1.ts }
        for i in inbound.indices {
            var m = inbound[i]
            let rt = replyTs[m.mid]
            let answered = m.flags.contains("\\Answered")
            let from = m.fromAddr ?? ""
            m.signals.fromSelf = me.contains(from)
            // Platforms relay people through one no-reply address, with the person in Reply-To or the display name.
            let rto = (m.replyTo ?? "").pySplit.filter {
                $0 != from && !me.contains($0) && !Categoriser.isNoreply($0) && !Categoriser.roleLocal.matches($0.pySplit("@")[0])
            }
            m.signals.relay = !rto.isEmpty && m.listUnsub == 0 && (m.listId ?? "").isEmpty
            let token = !rto.isEmpty && (rto[0].pySplit("@")[0].pyLen >= 24 || rto[0].pyContains("+"))
                && Categoriser.orgDomain(rto[0]) == Categoriser.orgDomain(from)
            if token {
                m.signals.skey = from + "|" + (m.fromName ?? "").pyLower
            } else if let r = rto.first {
                m.signals.skey = r
            } else if (names[from]?.count ?? 0) >= 4 && Categoriser.isNoreply(from) {
                m.signals.skey = from + "|" + (m.fromName ?? "").pyLower
            } else {
                m.signals.skey = from
            }
            m.signals.replied = rt != nil || answered
            m.signals.replyTs = rt
            m.signals.latency = rt.map { Swift.max(0, $0 - m.ts) }
            m.signals.replied48 = rt != nil && m.signals.latency! <= h48
            m.signals.read = m.flags.contains("\\Seen")
            m.signals.flagged = m.flags.contains("\\Flagged") || m.roles.contains("starred")
            m.signals.kept = m.signals.flagged || m.roles.contains("important")
            m.signals.junk = m.roles.contains("junk")
            m.signals.filedNewsletter = m.roles.contains("newsletters")
            m.signals.ignored = !m.signals.replied && !m.signals.kept && (!m.signals.read || m.signals.junk)
            var ev = Categoriser.bulkReasons(m.categoriserInput)
            if m.signals.relay { ev = ev.filter { $0 == "precedence" || $0 == "auto-submitted" } }
            m.signals.bulkEv = ev
            m.signals.bulk = Categoriser.isBulk(ev)
            let to = Set((m.toAddrs ?? "").pySplit), cc = Set((m.ccAddrs ?? "").pySplit)
            m.signals.nRcpt = to.union(cc).count
            m.signals.addressing = !to.isDisjoint(with: me) ? "direct" : !cc.isDisjoint(with: me) ? "cc" : "list"
            inbound[i] = m
        }
        return (inbound, sent)
    }

    static let replyStrip = PyRegex(#"^(\s*(re|aw|sv|antw|tr|rv|fwd?|wg)\s*:)+"#, ignoreCase: true)

    public static func subjectKey(_ subject: String?) -> String {
        let k = replyStrip.sub(subject ?? "", "").pyStrip.pyLower
        return k.pyLen >= 8 ? k : ""
    }

    // MARK: history

    /// What was knowable about a sender at a given moment (no peeking at later behaviour).
    public struct History: Sendable {
        struct Prev: Sendable { let ts: Int; let replyTs: Int?; let replied: Bool; let read: Bool; let kept: Bool }
        var bySender: [String: [Prev]] = [:]
        var byDom: [String: [Prev]] = [:]
        var wrote: [String: [Int]] = [:]
        var sentMids: [String: Int] = [:]
        var sentSubj: [String: Int] = [:]
        public private(set) var newsletterSenders: Set<String> = []
        /// Notes to yourself (4 December 2026, `Pipeline.isNoteToSelf`): under rules revision 2 they are never a
        /// notification and never held back by default.
        public private(set) var notes: Set<Int64> = []

        public init(inbound: [PipelineMessage], sent: [PipelineMessage], me: Set<String>, agents: Set<String> = []) {
            notes = Set(inbound.filter { Pipeline.isNoteToSelf($0, me: me, agents: agents) }.map(\.id))
            for m in inbound {   // already time-ordered
                let p = Prev(ts: m.ts, replyTs: m.signals.replyTs, replied: m.signals.replied, read: m.signals.read, kept: m.signals.kept)
                bySender[m.signals.skey, default: []].append(p)
                let d = Categoriser.orgDomain(m.fromAddr ?? "")
                if !d.isEmpty && !Categoriser.freemail.contains(d) { byDom[d, default: []].append(p) }
            }
            for s in sent {
                sentMids[s.mid] = s.ts
                let k = Pipeline.subjectKey(s.subject)
                if !k.isEmpty && sentSubj[k] == nil { sentSubj[k] = s.ts }
                let addrs = Set(((s.toAddrs ?? "") + " " + (s.ccAddrs ?? "")).pySplit).subtracting(me)
                for a in addrs { wrote[a, default: []].append(s.ts) }
            }
            newsletterSenders = Set(inbound.filter(\.signals.filedNewsletter).map(\.signals.skey))
        }

        static func before(_ list: [Prev], _ ts: Int) -> ArraySlice<Prev> {
            var lo = 0, hi = list.count
            while lo < hi {
                let mid = (lo + hi) / 2
                if list[mid].ts < ts { lo = mid + 1 } else { hi = mid }
            }
            return list[..<lo]
        }

        func stats(_ list: [Prev]?, _ ts: Int) -> SenderStats {
            let prev = Self.before(list ?? [], ts).suffix(30)
            var s = SenderStats(n: prev.count)
            for p in prev {
                if let r = p.replyTs, r < ts { s.replied += 1 } else if p.replied && p.replyTs == nil { s.replied += 1 }
                if p.read { s.read += 1 }
                if p.kept { s.kept += 1 }
            }
            return s
        }

        public func sender(_ m: PipelineMessage) -> SenderStats { stats(bySender[m.signals.skey], m.ts) }
        public func domain(_ m: PipelineMessage) -> SenderStats { stats(byDom[Categoriser.orgDomain(m.fromAddr ?? "")], m.ts) }

        public func wroteBefore(_ m: PipelineMessage) -> Int {
            var keys = Set((m.replyTo ?? "").pySplit)
            keys.insert(m.signals.skey)
            if let a = m.fromAddr { keys.insert(a) }
            var n = 0
            for k in keys where !k.isEmpty {
                let l = wrote[k] ?? []
                var lo = 0, hi = l.count
                while lo < hi { let mid = (lo + hi) / 2; if l[mid] < m.ts { lo = mid + 1 } else { hi = mid } }
                n += lo
            }
            return n
        }

        public func threadMine(_ m: PipelineMessage) -> Bool {
            // Platforms rewrite threading headers, so a conversation is also matched on its subject.
            if let t = sentSubj[Pipeline.subjectKey(m.subject)], t < m.ts { return true }
            return ((m.inReplyTo ?? "") + " " + (m.refs ?? "")).pySplit.contains { r in sentMids[r].map { $0 < m.ts } ?? false }
        }
    }

    // MARK: features

    /// The strong bulk verdict for one message (revision 2): its headers, a relayed person, a sender filed under Newsletters.
    public static func bulkVerdict(_ m: PipelineMessage, _ hist: History) -> BulkVerdict {
        Categoriser.bulkVerdict(m.categoriserInput, filedNewsletter: m.signals.filedNewsletter || hist.newsletterSenders.contains(m.signals.skey),
                                relay: m.signals.relay)
    }

    public static func features(_ m: PipelineMessage, _ hist: History, rules: RulesRevision = .current) -> (FeatureVector, FeatureContext) {
        let s = hist.sender(m), d = hist.domain(m), wrote = hist.wroteBefore(m)
        let newsletterSender = hist.newsletterSenders.contains(m.signals.skey) && m.signals.bulk
        let verdict: BulkVerdict? = rules == .lanes ? bulkVerdict(m, hist) : nil
        var (category, security) = verdict.map {
            Categoriser.categorise(m.categoriserInput, m.signals.bulkEv, newsletterSender: newsletterSender, verdict: $0)
        } ?? Categoriser.categorise(m.categoriserInput, m.signals.bulkEv, newsletterSender: newsletterSender)
        // A note to yourself (revision 2) stays as it is; other mail from your own address that is not a reply (a script's
        // report, say) is a notification, as before.
        let note = rules == .lanes && hist.notes.contains(m.id)
        if m.signals.fromSelf && category == .other && (m.inReplyTo ?? "").isEmpty && !note { category = .notification }
        let personal = Categoriser.looksPersonal(m.categoriserInput, m.signals.bulkEv)
        let subj = m.subject ?? ""
        let isReply = !(m.inReplyTo ?? "").isEmpty || Categoriser.replyPrefix.match(subj) != nil
        let b = { (c: Bool) -> Double in c ? 1 : 0 }
        var x: FeatureVector = [
            Feature("thread_mine", b(hist.threadMine(m))),
            Feature("wrote_before", Swift.min(1.0, log1p(Double(wrote)) / log(6.0))),
            Feature("reply_rate", Double(s.replied) / (Double(s.n) + 3.0)),
            Feature("dom_reply_rate", Double(d.replied) / (Double(d.n) + 3.0)),
            Feature("to_me_alone", b(m.signals.addressing == "direct" && m.signals.nRcpt == 1)),
            Feature("to_me_few", b(m.signals.addressing == "direct" && m.signals.nRcpt > 1 && m.signals.nRcpt <= 5)),
            Feature("cc_only", b(m.signals.addressing == "cc")),
            Feature("is_reply", b(isReply)),
            Feature("personal", b(personal)),
            Feature("question", b(subj.pyContains("?"))),
            Feature("urgent", b(Categoriser.urgent.matches(subj))),
            Feature("sender_kept", b(s.kept != 0)),
            Feature("read_rate", s.n >= 3 ? Double(s.read) / Double(s.n) : 0),
            Feature("first_contact", b(s.n == 0 && wrote == 0 && !m.signals.bulk)),
            Feature("bulk", b(m.signals.bulk)),
            Feature("noreply", b(m.signals.bulkEv.contains("no-reply"))),
            Feature("auto", b(m.signals.bulkEv.contains("auto-submitted"))),
            Feature("security", b(security)),
            Feature("junk", b(m.signals.junk)),
            Feature("relay", b(m.signals.relay)),
            // Revision 2 weighs your own address at nothing: the −0.5 prior stays for the prototype's golden files only.
            Feature("from_self", b(m.signals.fromSelf && rules != .lanes)),
            // Read by the lane rules ("A note to yourself"); no prior, so the importance model gives it no weight.
            Feature("note_self", b(note)),
            // Read by the lane rules (two-signal local promotion floor); no prior, so the importance model gives it no weight.
            Feature("strong_promo", b(rules == .lanes && Categoriser.isStrongLocalPromotion(m.categoriserInput, isReply: isReply, security: security))),
        ]
        if category != .other { x.append(Feature("cat_" + category.rawValue, 1)) }
        x = x.filter { $0.value != 0 }
        return (x, FeatureContext(s: s, d: d, wrote: wrote, category: category, personal: personal, bulk: verdict))
    }

    // MARK: reasons

    static let catWord: [String: String] = ["receipt": "a receipt", "delivery": "a delivery update", "notification": "an automated notification",
                                            "newsletter": "a newsletter", "promotion": "a promotion"]

    public static func phrase(_ k: String, _ m: PipelineMessage, _ ctx: FeatureContext) -> String {
        let s = ctx.s, d = ctx.d
        switch k {
        case "thread_mine": return "In a thread you took part in"
        case "wrote_before": return "You have written to this sender \(ctx.wrote) time\(ctx.wrote == 1 ? "" : "s")"
        case "reply_rate": return "You replied to \(s.replied) of the last \(s.n) from this sender"
        case "dom_reply_rate": return "You replied to \(d.replied) of the last \(d.n) from this organisation"
        case "to_me_alone": return "Addressed to you alone"
        case "to_me_few": return "Addressed to you and \(m.signals.nRcpt - 1) other\(m.signals.nRcpt == 2 ? "" : "s")"
        case "cc_only": return "You are in Cc, not To"
        case "is_reply": return "A reply in a conversation"
        case "personal": return "Sent by a person, not a system"
        case "question": return "The subject asks a question"
        case "urgent": return "The subject asks for action or names a deadline"
        case "sender_kept": return "You flagged or kept mail from this sender before"
        case "read_rate": return "You opened \(s.read) of the last \(s.n) from this sender"
        case "first_contact": return "First mail from this sender"
        case "bulk":
            let ev = m.signals.bulkEv
            return ev.contains("list-unsubscribe") || ev.contains("list-id") ? "Sent to a list (List-Unsubscribe header)" : "Bulk sender"
        case "noreply": return "Automated sender with no reply address"
        case "auto": return "Marked as auto-generated by the sender"
        case "junk": return "It sits in Junk"
        case "relay": return "Replies go to a person, not to the sending system"
        case "from_self": return "Sent from your own address"
        case "note_self": return "A note to yourself"
        case "security": return "A sign-in or verification message"
        default:
            if k.pyStartsWith("cat_"), let w = catWord[k.pySlice(4)] { return "Recognised as " + w }
            return k
        }
    }

    public static func reasons(_ w: Weights, _ x: FeatureVector, _ m: PipelineMessage, _ ctx: FeatureContext, _ b: Bucket,
                               nudge: Double = 0, override: Override? = nil) -> [String] {
        var out: [String] = []
        if let o = override { out.append("You marked this \(o == .important ? "important" : "not important")") }
        if nudge != 0 { out.append("You said mail from this sender matters " + (nudge > 0 ? "more" : "less")) }
        let want: (Double) -> Bool = b == .important ? { $0 > 0 } : b == .cancelled ? { $0 < 0 } : { _ in true }
        if b == .unsorted { out.append("Not enough evidence either way") }
        for c in ImportanceModel.contributions(w, x) {
            if out.count >= 3 { break }
            if want(c.value) && abs(c.value) >= 0.15 { out.append(phrase(c.key, m, ctx)) }
        }
        if out.count < 2 && b != .important && ctx.s.replied == 0 && ctx.wrote == 0 { out.append("No reply history with this sender") }
        if out.count < 2 && b == .cancelled { out.append("No request or reply history found") }
        return Array(out.prefix(3))
    }

    /// Training label and weight: a reply is the strong signal, flagging or keeping a weaker one.
    public static func label(_ m: PipelineMessage) -> (Int, Double) {
        if m.signals.replied { return (1, 1.0) }
        if m.signals.kept { return (1, 0.5) }
        return (0, 1.0)
    }

    // MARK: teaching

    /// Explicit corrections: per-message overrides and per-sender nudges, replayed in order.
    public static func teaching(_ events: [TeachingEvent]) -> (overrides: [Int64: Override], nudges: [String: Double]) {
        var over: [Int64: Override] = [:]
        var nudge: [String: Double] = [:]
        for e in events where ["teach_imp", "teach_not", "teach_undo"].contains(e.kind) {
            if e.kind == "teach_undo" {
                let prev = e.msgId.flatMap { over.removeValue(forKey: $0) }
                if let prev, let s = e.sender, !s.isEmpty { nudge[s, default: 0] -= prev == .important ? teachStep : -teachStep }
                continue
            }
            let d: Override = e.kind == "teach_imp" ? .important : .notImportant
            let prev = e.msgId.flatMap { over[$0] }
            if prev == d { continue }
            if let id = e.msgId { over[id] = d }
            if let s = e.sender, !s.isEmpty { nudge[s, default: 0] += (d == .important ? teachStep : -teachStep) * (prev != nil ? 2 : 1) }
        }
        return (over, nudge.filter { abs($0.value) > 1e-9 }.mapValues { Swift.max(-teachCap, Swift.min(teachCap, $0)) })
    }

    public static func decide(_ w: Weights, _ m: PipelineMessage, _ x: FeatureVector, _ ctx: FeatureContext,
                              overrides: [Int64: Override] = [:], nudges: [String: Double] = [:]) -> Decision {
        let n = nudges[m.signals.skey] ?? 0
        let p = ImportanceModel.sigmoid(ImportanceModel.logit(w, x) + n)
        var b = ImportanceModel.bucket(p)
        let ov = overrides[m.id]
        if let ov { b = ov == .important ? .important : .cancelled }
        return Decision(p: p, bucket: b, why: reasons(w, x, m, ctx, b, nudge: n, override: ov))
    }

    /// After a teach event: re-decide one stored decision from its stored features, as `rescore_sender` does.
    public static func rescore(_ w: Weights, x: FeatureVector, nudge n: Double, override ov: Override?, oldReasons: [String]) -> Decision {
        let p = ImportanceModel.sigmoid(ImportanceModel.logit(w, x) + n)
        var b = ImportanceModel.bucket(p)
        if let ov { b = ov == .important ? .important : .cancelled }
        let old = oldReasons.filter { !($0.pyStartsWith("You marked this") || $0.pyStartsWith("You said mail from") || $0.pyStartsWith("Not enough evidence")) }
        var why: [String] = []
        if let ov { why.append("You marked this \(ov == .important ? "important" : "not important")") }
        if n != 0 { why.append("You said mail from this sender matters " + (n > 0 ? "more" : "less")) }
        if b == .unsorted && ov == nil { why.append("Not enough evidence either way") }
        return Decision(p: p, bucket: b, why: Array((why + old).prefix(3)))
    }

    // MARK: backtest

    /// Learn from older mail, score the most recent 30 days, and compare with what he did.
    public static func backtest(_ inbound: [PipelineMessage], _ feats: [Int64: (FeatureVector, FeatureContext)], now: Int) -> BacktestResult {
        let split = now - backtestDays * 86400
        let train = inbound.filter { $0.ts < split }.map { m -> TrainingRow in
            let (y, sw) = label(m); return TrainingRow(feats[m.id]!.0, y, sw)
        }
        let test = inbound.filter { split <= $0.ts && $0.ts <= now - h48 }   // the last mails get 48 h to be answered
        let (w, info) = ImportanceModel.fit(train)
        var rows: [(PipelineMessage, Double, Bucket, [String])] = []
        for m in test {
            let (x, ctx) = feats[m.id]!
            let p = ImportanceModel.predict(w, x)
            let b = ImportanceModel.bucket(p)
            rows.append((m, p, b, reasons(w, x, m, ctx, b)))
        }
        let replied = rows.filter { $0.0.signals.replied48 }
        let imp = rows.filter { $0.2 == .important }
        let cancelled = rows.filter { $0.2 == .cancelled }
        let late = rows.filter { $0.0.signals.replied && !$0.0.signals.replied48 }
        let pack = { (r: (PipelineMessage, Double, Bucket, [String])) in BacktestResult.Row(id: r.0.id, score: pyRound(r.1, 3), bucket: r.2, why: r.3) }
        var bt = BacktestResult(ts: now, train: train.count, trainPos: info.pos, fitted: info.fitted, test: test.count)
        bt.replied48 = replied.count
        bt.replied48Important = replied.filter { $0.2 == .important }.count
        bt.replied48Unsorted = replied.filter { $0.2 == .unsorted }.count
        bt.replied48Cancelled = replied.filter { $0.2 == .cancelled }.count
        bt.repliedLater = late.count
        bt.repliedLaterImportant = late.filter { $0.2 == .important }.count
        bt.important = imp.count
        bt.importantIgnored = imp.filter { $0.0.signals.ignored }.count
        bt.importantNoReply = imp.filter { !$0.0.signals.replied }.count
        bt.unsorted = rows.filter { $0.2 == .unsorted }.count
        bt.cancelled = cancelled.count
        bt.cancelledReplied = cancelled.filter { $0.0.signals.replied }.count
        bt.kept = rows.filter { $0.0.signals.kept }.count
        bt.keptImportant = rows.filter { $0.0.signals.kept && $0.2 == .important }.count
        bt.misses = replied.filter { $0.2 != .important }.map(pack)
        bt.ignored = imp.filter { $0.0.signals.ignored }.map(pack)
        return bt
    }

    // MARK: the whole run

    public struct RunResult: Sendable {
        public var me: Set<String>
        public var inbound: [PipelineMessage]
        public var sent: [PipelineMessage]
        public var features: [Int64: (FeatureVector, FeatureContext)]
        public var weights: Weights
        public var info: FitInfo
        public var backtest: BacktestResult
        public var decisions: [Int64: Decision]
    }

    /// Everything `pipeline.run` computes, without the store: signals, features, the fit and every decision.
    /// `owner`: addresses the owner confirmed as theirs ("Your accounts"), added to the ones read from Sent mail.
    /// `agents`: addresses your personal agents write from; their mail is never a note to yourself.
    public static func run(_ msgs: [PipelineMessage], teaching events: [TeachingEvent] = [], now: Int,
                           rules: RulesRevision = .current, owner: Set<String> = [], agents: Set<String> = []) -> RunResult {
        let me = myAddresses(msgs).union(owner.map { $0.lowercased() })
        let (inbound, sent) = signals(msgs, me: me)
        let hist = History(inbound: inbound, sent: sent, me: me, agents: agents)
        var feats: [Int64: (FeatureVector, FeatureContext)] = [:]
        for m in inbound { feats[m.id] = features(m, hist, rules: rules) }
        let bt = backtest(inbound, feats, now: now)
        let (w, info) = ImportanceModel.fit(inbound.filter { $0.ts < now - h48 }.map { m in
            let (y, sw) = label(m); return TrainingRow(feats[m.id]!.0, y, sw)
        })
        let (over, nudge) = teaching(events)
        var decisions: [Int64: Decision] = [:]
        for m in inbound {
            let (x, ctx) = feats[m.id]!
            decisions[m.id] = decide(w, m, x, ctx, overrides: over, nudges: nudge)
        }
        return RunResult(me: me, inbound: inbound, sent: sent, features: feats, weights: w, info: info, backtest: bt, decisions: decisions)
    }

    public struct ScoreResult: Sendable {
        public var me: Set<String>
        public var inbound: [PipelineMessage]
        public var sent: [PipelineMessage]
        public var features: [Int64: (FeatureVector, FeatureContext)]
        public var decisions: [Int64: Decision]
    }

    /// Re-scores mail with already-fitted weights (`decide`), without running a model fit or backtest (P2).
    public static func score(_ msgs: [PipelineMessage], weights w: Weights, teaching events: [TeachingEvent] = [],
                             rules: RulesRevision = .current, owner: Set<String> = [], agents: Set<String> = []) -> ScoreResult {
        let me = myAddresses(msgs).union(owner.map { $0.lowercased() })
        let (inbound, sent) = signals(msgs, me: me)
        let hist = History(inbound: inbound, sent: sent, me: me, agents: agents)
        var feats: [Int64: (FeatureVector, FeatureContext)] = [:]
        for m in inbound { feats[m.id] = features(m, hist, rules: rules) }
        let (over, nudge) = teaching(events)
        var decisions: [Int64: Decision] = [:]
        for m in inbound {
            let (x, ctx) = feats[m.id]!
            decisions[m.id] = decide(w, m, x, ctx, overrides: over, nudges: nudge)
        }
        return ScoreResult(me: me, inbound: inbound, sent: sent, features: feats, decisions: decisions)
    }
}
