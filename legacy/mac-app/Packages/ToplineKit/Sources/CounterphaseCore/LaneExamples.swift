// The synthetic mailbox behind the lane tests and `ToplineEval --lanes` (rules revision 2): Fable's table from
// docs/briefs/counterphase-triage-actions-live-handoff.md §1, run through the whole pipeline. Every name and address is
// invented (example.* domains); nothing here is real mail.

import Foundation

public enum LaneExamples {
    /// A small synthetic mailbox, run through the whole pipeline and the rules, under either revision.
    public struct Mailbox: Sendable {
        public init() {}
        public static let now = 1_796_000_000          // a fixed clock
        public static let me = "reader@home.example.net"
        public static let day = 86_400

        public var msgs: [PipelineMessage] = []
        public var tags: [Int64: SummaryTags] = [:]
        var next: Int64 = 1

        @discardableResult
        public mutating func add(_ from: String, _ name: String, _ subject: String, daysAgo: Double, listId: String = "", unsub: Bool = false,
                          oneClick: Bool = false, unsubHost: String = "", esp: Bool = false, returnPath: String = "", read: Bool = false,
                          inReplyTo: String = "", sent: Bool = false, to: String = Mailbox.me, cc: String = "", auto: String = "",
                          tags t: SummaryTags? = nil, mid: String? = nil) -> Int64 {
            let id = next
            next += 1
            var m = PipelineMessage(id: id, mid: mid ?? "m\(id)@example.org", account: "acct", ts: Self.now - Int(daysAgo * Double(Self.day)),
                                    fromName: name, fromAddr: from, toAddrs: to, ccAddrs: cc, subject: subject, inReplyTo: inReplyTo,
                                    listUnsub: unsub ? 1 : 0, listId: listId, autoSubmitted: auto, esp: esp ? 1 : 0, returnPath: returnPath,
                                    roles: [sent ? "sent" : "inbox"],
                                    flags: read || sent ? ["\\Seen"] : [])
            m.listUnsubPost = oneClick ? 1 : 0
            m.listUnsubHost = unsubHost
            msgs.append(m)
            if let t { tags[id] = t }
            return id
        }

        /// Two sent mails make the reader's address known to the pipeline.
        public mutating func reader() {
            add(Self.me, "Reader", "Plans for the weekend", daysAgo: 40, sent: true, to: "friend@example.com")
            add(Self.me, "Reader", "Thanks for the book", daysAgo: 39, sent: true, to: "friend@example.com")
        }

        /// Every inbox item as the screen would build it.
        public func items(rules: RulesRevision, teaching: [TeachingEvent] = [], favourites manual: Favourites = Favourites()) -> [Int64: MailItem] {
            let run = Pipeline.run(msgs, teaching: teaching, now: Self.now, rules: rules)
            let (over, nudges) = Pipeline.teaching(teaching)
            let newsletters = run.inbound.compactMap { m -> NewsletterRow? in
                run.features[m.id]?.1.category == .newsletter ? NewsletterRow(fromName: m.fromName, detail: LaneReplay.detail(m, run)) : nil
            }
            let fav = MattersRules.deriveFavourites(newsletters, nudges: nudges, old: manual).favourites
            var out: [Int64: MailItem] = [:]
            for m in run.inbound {
                let d = run.decisions[m.id]!
                let row = MatterRow(id: m.id, mid: m.mid, account: m.account, fromName: m.fromName, fromAddr: m.fromAddr, subject: m.subject,
                                    ts: m.ts, snippet: "", category: run.features[m.id]!.1.category.rawValue, bucket: d.bucket.rawValue)
                out[m.id] = MattersRules.item(row, location: InboxLocation(account: "acct", unread: !m.signals.read, pinned: false),
                                              detail: LaneReplay.detail(m, run), tags: tags[m.id], favourites: fav, override: over[m.id],
                                              nudges: nudges, attachments: [], later: nil, now: Self.now, rules: rules)
            }
            return out
        }

        // The writers and lists in the table.
        public static let ada = "ada@writer.example.org"
        public static let adaList = "<ada.writer.example.org>"
        public static func issue(_ topic: String) -> SummaryTags {   // a first-person newsletter fools the model
            SummaryTags(senderType: "person", relevance: "none", needs: "reply", action: "tell her what you think", topics: [topic])
        }
    }

    /// Builds the table's mailbox once: history first, then the cases.
    public struct Table: Sendable {
        public var box = Mailbox()
        public var substack: Int64 = 0, columnist: Int64 = 0, health: Int64 = 0, writerReply: Int64 = 0, school: Int64 = 0
        public var shop: Int64 = 0, person: Int64 = 0, adaEarlier: Int64 = 0
        /// Notes to yourself (4 December 2026): a plain one, and a script's report from your own address.
        public var note: Int64 = 0, script: Int64 = 0

        public init() {
            box.reader()
            // Ada's essays: opened every time. Other lists: rarely opened. So Ada is a writer the reader reads.
            for n in 0..<4 {
                let id = box.add(Mailbox.ada, "Ada Writer", "Essay \(n + 1): on small gardens", daysAgo: Double(30 - n * 5),
                                 listId: Mailbox.adaList, unsub: true, oneClick: true, unsubHost: "writer.example.org", read: true)
                if n == 3 { adaEarlier = id }
            }
            for n in 0..<4 {
                box.add("news@health.example.net", "Wellbeing Weekly", "Wellbeing weekly no. \(n + 40)", daysAgo: Double(29 - n * 5),
                        listId: "Wellbeing Weekly <weekly.health.example.net>", unsub: true)
            }
            for n in 0..<3 {
                box.add("carl@columns.example.com", "Carl Column", "Column \(n + 1)", daysAgo: Double(28 - n * 5), unsub: true, oneClick: true)
            }
            // The cases.
            substack = box.add(Mailbox.ada, "Ada Writer", "Essay 5: reply and tell me what you think", daysAgo: 0.2,
                               listId: Mailbox.adaList, unsub: true, oneClick: true, unsubHost: "writer.example.org",
                               tags: Mailbox.issue("gardens"))
            columnist = box.add("carl@columns.example.com", "Carl Column", "An update on the vote, and what it means for you", daysAgo: 0.3,
                                unsub: true, oneClick: true,
                                tags: SummaryTags(senderType: "person", relevance: "none", needs: "action", action: "read the update"))
            health = box.add("news@health.example.net", "Wellbeing Weekly", "Sleep better this winter", daysAgo: 0.4,
                             listId: "Wellbeing Weekly <weekly.health.example.net>", unsub: true,
                             tags: SummaryTags(senderType: "public_or_health", relevance: "health", needs: "none"))
            box.add(Mailbox.me, "Reader", "Re: Essay 4: on small gardens", daysAgo: 1, inReplyTo: "", sent: true, to: Mailbox.ada,
                    mid: "mine@home.example.net")
            writerReply = box.add(Mailbox.ada, "Ada Writer", "Re: Essay 4: on small gardens", daysAgo: 0.5, listId: Mailbox.adaList,
                                  unsub: true, inReplyTo: "mine@home.example.net",
                                  tags: SummaryTags(senderType: "writer", relevance: "none", needs: "reply"))
            school = box.add("bulletins@school.example.org", "Hillside School", "Bulletin: trip consent form due Friday", daysAgo: 0.6,
                             unsub: true, unsubHost: "u.sendgrid.net", esp: true, returnPath: "bounce@mailer.example.net",
                             tags: SummaryTags(senderType: "school", relevance: "school", needs: "action", action: "return the consent form"))
            shop = box.add("offers@shop.example.com", "Example Shop", "Last chance: 30% off everything", daysAgo: 0.7,
                           listId: "<offers.shop.example.com>", unsub: true, oneClick: true,
                           tags: SummaryTags(senderType: "shop", relevance: "none", needs: "none", commercial: true))
            person = box.add("jo@example.com", "Jo Friend", "Dinner on Saturday?", daysAgo: 0.8,
                             tags: SummaryTags(senderType: "person", relevance: "none", needs: "reply", action: "say if Saturday works"))
            // The model reads a note's to-do words as asking for action; a note still only goes to Worth reading.
            note = box.add(Mailbox.me, "Reader", "Remember: book the boiler service", daysAgo: 0.9,
                           tags: SummaryTags(senderType: "person", relevance: "home", needs: "action", action: "book the boiler service"))
            script = box.add(Mailbox.me, "Reader", "Nightly backup report", daysAgo: 0.95, auto: "auto-generated")
        }
    }

    /// The table's rows: what each case is, what the brief expects, and the lane under each revision.
    public struct Row: Sendable { public var name: String; public var expected: String; public var old: Lane; public var new: Lane; public var passes: Bool }

    public static func rows() -> [Row] {
        let t = Table()
        let old = t.box.items(rules: .prototype), new = t.box.items(rules: .lanes)
        let key = BulkVerdict.listKey(account: "acct", listId: "ada.writer.example.org")!
        let down = [TeachingEvent(kind: "teach_not", msgId: t.adaEarlier, sender: key)]
        let oldDown = t.box.items(rules: .prototype, teaching: down), newDown = t.box.items(rules: .lanes, teaching: down)
        func row(_ name: String, _ expected: String, _ id: Int64, _ ok: (Lane) -> Bool, o: [Int64: MailItem] = old, n: [Int64: MailItem] = new) -> Row {
            Row(name: name, expected: expected, old: o[id]!.lane, new: n[id]!.lane, passes: ok(n[id]!.lane))
        }
        return [
            row("Substack writer, List-Id, often opened, \"reply and tell me\"", "Worth reading", t.substack) { $0 == .worthReading },
            row("Columnist, \"update\" in the subject, List-Unsubscribe-Post", "never Needs you", t.columnist) { $0 != .needsYou },
            row("Health newsletter", "Held", t.health) { $0 == .held },
            row("Same writer replying in the reader's thread", "Needs you", t.writerReply) { $0 == .needsYou },
            row("School bulletin via ESP asking for a form", "Needs you", t.school) { $0 == .needsYou },
            row("Shop \"last chance\"", "Held", t.shop) { $0 == .held },
            row("One thumbs-down on a favourite", "next issue Held", t.substack, { $0 == .held }, o: oldDown, n: newDown),
            row("Person on freemail asking a question", "Needs you", t.person) { $0 == .needsYou },
            row("A note you mailed yourself, with to-do words", "Worth reading", t.note) { $0 == .worthReading },
            row("A script's report from your own address (Auto-Submitted)", "Held", t.script) { $0 == .held },
        ]
    }
}
