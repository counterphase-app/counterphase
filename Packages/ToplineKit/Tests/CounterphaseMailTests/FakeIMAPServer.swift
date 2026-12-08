import Foundation
import NIOCore
@testable import CounterphaseMail
import ToplineSources

/// A synthetic mail for the fake server. Plain only, or plain and HTML as multipart/alternative.
struct FakeMail: Sendable {
    var messageID: String?
    var fromName = "Synthetic Sender"
    var from = "sender@example.test"
    var to = "reader@example.test"
    var subject = "Hello"
    var date: Date
    var plain: String
    var html: String?
    var listUnsubscribe = false
    /// A message as appended by a client (raw RFC 5322); overrides the fields above for every section.
    var rawOverride: String?
    /// Threading and copies, for sent mail and replies.
    var inReplyTo: String?
    var cc: String?
    /// Further header lines ("X-Counterphase-Agent: muse", "Delivered-To: …").
    var extraHeaders: [String] = []

    /// A mail stored from APPEND bytes.
    static func appended(_ raw: String, date: Date) -> FakeMail {
        let header = raw.components(separatedBy: "\r\n\r\n").first ?? ""
        let mid = header.firstMatch(of: /(?im)^Message-ID: <([^>]+)>/).map { String($0.1) }
        let body = raw.range(of: "\r\n\r\n").map { String(raw[$0.upperBound...]) } ?? ""
        return FakeMail(messageID: mid, date: date, plain: body, rawOverride: raw)
    }

    var headerBlock: String {
        if let rawOverride { return (rawOverride.components(separatedBy: "\r\n\r\n").first ?? "") + "\r\n\r\n" }
        var h: [String] = []
        if let messageID { h.append("Message-ID: <\(messageID)>") }
        h.append("From: \"\(fromName)\" <\(from)>")
        h.append("To: \(to)")
        if let cc { h.append("Cc: \(cc)") }
        if let inReplyTo { h.append("In-Reply-To: <\(inReplyTo)>"); h.append("References: <\(inReplyTo)>") }
        h.append("Subject: \(subject)")
        h.append("Date: \(Self.rfc5322(date))")
        h += extraHeaders
        if listUnsubscribe { h.append("List-Unsubscribe: <mailto:unsubscribe@example.test>") }
        h.append("MIME-Version: 1.0")
        h.append(html == nil ? "Content-Type: text/plain; charset=utf-8" : "Content-Type: multipart/alternative; boundary=\"b1\"")
        return h.joined(separator: "\r\n") + "\r\n\r\n"
    }

    var parts: [(type: String, text: String)] {
        html.map { [("PLAIN", plain), ("HTML", $0)] } ?? [("PLAIN", plain)]
    }

    var bodyText: String {
        if rawOverride != nil { return plain }
        guard html != nil else { return plain }
        return parts.map { "--b1\r\nContent-Type: text/\($0.type.lowercased()); charset=utf-8\r\n\r\n\($0.text)\r\n" }.joined() + "--b1--\r\n"
    }

    var raw: String { rawOverride ?? headerBlock + bodyText }

    var structure: String {
        func leaf(_ type: String, _ text: String) -> String {
            "(\"TEXT\" \"\(type)\" (\"CHARSET\" \"UTF-8\") NIL NIL \"7BIT\" \(text.utf8.count) \(text.split(separator: "\n").count + 1))"
        }
        guard html != nil else { return leaf("PLAIN", plain) }
        return "(" + parts.map { leaf($0.type, $0.text) }.joined() + " \"ALTERNATIVE\")"
    }

    static func rfc5322(_ date: Date) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(secondsFromGMT: 0)
        f.dateFormat = "EEE, d MMM yyyy HH:mm:ss Z"
        return f.string(from: date)
    }
}

/// A stateful in-process IMAP server. Every connection shares its mailboxes. It behaves like a careless real
/// server: a non-PEEK body fetch sets \Seen even on an EXAMINEd mailbox, so only PEEK keeps mail unread.
actor FakeIMAPServer {
    struct Stored { var mail: FakeMail; var flags: Set<String>; var labels: Set<String> = [] }
    struct Folder { var validity: UInt32; var nextUID: UInt32 = 1; var messages: [UInt32: Stored] = [:] }

    let username: String
    let password: String
    private(set) var folders: [String: Folder] = [:]
    /// Every command received, without tags, in order. Includes LOGIN (synthetic credentials only).
    private(set) var commands: [String] = []
    private(set) var connections = 0
    /// Misbehaviour switch: mark messages read on any body fetch, PEEK included, to test fault detection.
    var marksReadOnPeek = false

    // Write path: capabilities and failure modes (M6).
    var capabilities = "IMAP4rev1 UIDPLUS"
    /// COPY answers OK but nothing arrives in the destination.
    var losesCopies = false
    /// UID EXPUNGE is refused with NO.
    var refusesExpunge = false
    /// STORE answers OK but changes nothing.
    var ignoresStores = false
    /// CREATE answers NO (a server that won't make the Counterphase folder).
    var refusesCreate = false
    /// APPEND answers OK but nothing is stored.
    var ignoresAppends = false
    /// FETCH in these mailboxes returns nothing (a copy that cannot be read back).
    var hidesFetchIn: Set<String> = []
    /// Gmail: the Inbox label on a message in All Mail decides whether INBOX holds it.
    var gmail = false
    /// LIST answers BAD (a server without a usable listing).
    var refusesList = false
    /// iCloud: SEARCH HEADER matches the Message-ID case-sensitively (RFC 3501 says it should not).
    var caseSensitiveSearch = false
    /// A copy stays invisible to this many SEARCHes in its mailbox (a search index catching up).
    var searchLag = 0
    private var lagging: [String: [UInt32: Int]] = [:]
    /// COPY and MOVE answer without the COPYUID response code.
    var omitsCopyUID = false
    /// RFC 6154 special-use attributes by mailbox name, e.g. ["Archive": "\\Archive"].
    var specialUse: [String: String] = [:]
    /// OAuth: bearer tokens the server accepts for AUTHENTICATE XOAUTH2.
    var validTokens: Set<String> = []
    /// The greeting advertises LOGINDISABLED.
    var loginDisabled = false
    /// Drop the connection right after this command's change is applied, before answering it (an uncertain outcome).
    var dropAfter: String?
    /// SELECT/EXAMINE answer without UIDNEXT.
    var omitsUIDNext = false
    /// The next SELECT (not EXAMINE) of this mailbox finds its UIDVALIDITY changed (the mailbox was rebuilt).
    var bumpValidityOnSelect: String?
    /// The next APPEND is stored but its answer is lost with the connection.
    var dropAfterAppend = false
    static let allMail = "[Gmail]/All Mail"
    /// Live mail: DONE is never answered (a NAT that ate the session).
    var ignoresDone = false
    /// Connections currently idling, told about new mail by `announce`.
    private var idlers: [FakeConnection] = []

    func registerIdler(_ c: FakeConnection) { if !idlers.contains(where: { $0 === c }) { idlers.append(c) } }

    /// Sends an untagged line (e.g. "* 3 EXISTS") to every connection that is idling now.
    func announce(_ line: String) async {
        for c in idlers { await c.push(line + "\r\n") }
    }

    /// "* N EXISTS" with the inbox's current count, to every idler.
    func announceInbox() async { await announce("* \(folders["INBOX"]?.messages.count ?? 0) EXISTS") }

    /// The network goes: every idling connection is dropped.
    func dropIdlers() async {
        for c in idlers { await c.drop() }
        idlers = []
    }

    var idleCount: Int { commands.filter { $0 == "IDLE" }.count }

    func configure(_ change: @Sendable (isolated FakeIMAPServer) -> Void) { change(self) }
    func messages(_ folder: String) -> [UInt32: Stored] { folders[folder]?.messages ?? [:] }
    func labels(uid: UInt32, in folder: String) -> Set<String>? { folders[folder]?.messages[uid]?.labels }
    /// Simulate a label change made elsewhere (Gmail web, phone).
    func setLabels(_ labels: Set<String>, uid: UInt32, in folder: String) { folders[folder]?.messages[uid]?.labels = labels }
    /// Gmail fixture: one mail in All Mail only, with these labels (an archived or sent mail has no \Inbox).
    @discardableResult
    func addAllMail(_ mail: FakeMail, labels: Set<String>, flags: Set<String> = []) -> UInt32 {
        let uid = add(mail, to: Self.allMail, flags: flags)
        folders[Self.allMail]!.messages[uid]!.labels = labels
        return uid
    }

    /// Gmail fixture: one mail in INBOX and in All Mail with the Inbox label.
    @discardableResult
    func addGmail(_ mail: FakeMail, flags: Set<String> = []) -> (inbox: UInt32, all: UInt32) {
        let inbox = add(mail, to: "INBOX", flags: flags)
        let all = add(mail, to: Self.allMail, flags: flags)
        folders[Self.allMail]!.messages[all]!.labels = ["\\Inbox"]
        return (inbox, all)
    }

    init(username: String = "reader@example.test", password: String = "synthetic-app-password") {
        self.username = username
        self.password = password
    }

    func setMarksReadOnPeek(_ value: Bool) { marksReadOnPeek = value }
    /// Remove this UID from INBOX when the next UID FETCH arrives: another client archiving it mid-sync.
    private var removeOnNextFetch: UInt32?
    func removeDuringNextFetch(_ uid: UInt32) { removeOnNextFetch = uid }

    func addFolder(_ name: String, validity: UInt32 = 7) {
        folders[name] = Folder(validity: validity)
    }

    @discardableResult
    func add(_ mail: FakeMail, to folder: String = "INBOX", flags: Set<String> = []) -> UInt32 {
        if folders[folder] == nil { addFolder(folder) }
        let uid = folders[folder]!.nextUID
        folders[folder]!.nextUID += 1
        folders[folder]!.messages[uid] = Stored(mail: mail, flags: flags)
        return uid
    }

    /// Simulate a change made elsewhere (another client).
    func setFlags(_ flags: Set<String>, uid: UInt32, in folder: String = "INBOX") { folders[folder]?.messages[uid]?.flags = flags }
    func remove(uid: UInt32, from folder: String = "INBOX") { folders[folder]?.messages[uid] = nil }
    func resetValidity(_ folder: String, to validity: UInt32) { folders[folder]?.validity = validity }
    func flags(uid: UInt32, in folder: String = "INBOX") -> Set<String>? { folders[folder]?.messages[uid]?.flags }
    func allFlags(_ folder: String = "INBOX") -> [UInt32: Set<String>] { folders[folder]?.messages.mapValues(\.flags) ?? [:] }
    func unseen(_ folder: String = "INBOX") -> Set<UInt32> {
        Set(folders[folder]?.messages.filter { !$0.value.flags.contains("\\Seen") }.keys ?? [:].keys)
    }
    func clearLog() { commands = [] }

    func connection() -> FakeConnection {
        connections += 1
        return FakeConnection(server: self, greeting: loginDisabled ? "* OK [CAPABILITY IMAP4rev1 LOGINDISABLED] Synthetic IMAP ready\r\n"
                                                                  : "* OK Synthetic IMAP ready\r\n")
    }

    // MARK: Protocol

    struct Session: Sendable {
        struct Appending: Sendable { var tag: String; var mailbox: String; var flags: Set<String>; var size: Int }
        var authenticated = false
        var selected: String?
        var readOnly = true
        var appending: Appending?
        /// A refused XOAUTH2 waits for the client's empty line, then answers NO with this tag.
        var saslTag: String?
        var dropped = false
        /// The tag of an IDLE in progress; the next line must be DONE.
        var idleTag: String?
    }

    func handle(_ line: String, session: inout Session) -> String {
        if let tag = session.saslTag {
            session.saslTag = nil
            commands.append("<sasl answer>")
            return line.isEmpty ? "\(tag) NO [AUTHENTICATIONFAILED] invalid\r\n" : "\(tag) BAD expected an empty line\r\n"
        }
        if let tag = session.idleTag {
            commands.append(line)
            guard line == "DONE" else { return "* BAD expected DONE\r\n" }
            session.idleTag = nil
            return ignoresDone ? "" : "\(tag) OK IDLE terminated\r\n"
        }
        guard let space = line.firstIndex(of: " ") else { return "* BAD no tag\r\n" }
        let tag = String(line[..<space])
        let command = String(line[line.index(after: space)...])
        commands.append(command)
        let upper = command.uppercased()
        if upper.hasPrefix("LOGIN ") {
            let args = Self.quotedStrings(command)
            guard args == [username, password] else { return "\(tag) NO [AUTHENTICATIONFAILED] invalid\r\n" }
            session.authenticated = true
            return "\(tag) OK logged in\r\n"
        }
        if upper.hasPrefix("AUTHENTICATE XOAUTH2 ") {
            let blob = String(command.dropFirst("AUTHENTICATE XOAUTH2 ".count))
            let decoded = Data(base64Encoded: blob).map { String(decoding: $0, as: UTF8.self) } ?? ""
            for token in validTokens where decoded == "user=\(username)\u{01}auth=Bearer \(token)\u{01}\u{01}" {
                session.authenticated = true
                return "\(tag) OK authenticated\r\n"
            }
            session.saslTag = tag
            return "+ eyJzdGF0dXMiOiI0MDEifQ==\r\n"
        }
        if upper == "CAPABILITY" { return "* CAPABILITY \(capabilities)\r\n\(tag) OK capabilities\r\n" }
        if upper == "LOGOUT" { return "* BYE bye\r\n\(tag) OK bye\r\n" }
        guard session.authenticated else { return "\(tag) NO not authenticated\r\n" }
        if upper.hasPrefix("LIST ") {
            guard !refusesList else { return "\(tag) BAD listing refused\r\n" }
            // Every folder, plus a non-selectable parent, as a real hierarchy would show it.
            let lines = ["* LIST (\\Noselect \\HasChildren) \"/\" \"[Gmail]\""]
                + folders.keys.sorted().map { "* LIST (\\HasNoChildren\(specialUse[$0].map { " " + $0 } ?? "")) \"/\" \"\($0)\"" }
            return lines.joined(separator: "\r\n") + "\r\n\(tag) OK listed\r\n"
        }
        if upper.hasPrefix("CREATE ") {
            if refusesCreate { return "\(tag) NO [CANNOT] mailbox not created\r\n" }
            if let name = Self.quotedStrings(command).first, folders[name] == nil { addFolder(name) }
            return "\(tag) OK created\r\n"
        }
        if upper.hasPrefix("APPEND ") {
            let args = Self.quotedStrings(command)
            guard let name = args.first, folders[name] != nil else { return "\(tag) NO [TRYCREATE] no such mailbox\r\n" }
            guard let size = command.firstMatch(of: /\{([0-9]+)\}$/).flatMap({ Int($0.1) }) else { return "\(tag) BAD literal\r\n" }
            let flags = Set(command.matches(of: /\\[A-Za-z]+/).map { String($0.0) })
            session.appending = .init(tag: tag, mailbox: name, flags: flags, size: size)
            return "+ Ready for literal data\r\n"
        }
        if upper.hasPrefix("EXAMINE ") || upper.hasPrefix("SELECT ") {
            guard let name = Self.quotedStrings(command).first, folders[name] != nil else { return "\(tag) NO [NONEXISTENT] no\r\n" }
            if upper.hasPrefix("SELECT "), bumpValidityOnSelect == name {
                bumpValidityOnSelect = nil
                folders[name]!.validity += 100
            }
            let folder = folders[name]!
            session.selected = name
            session.readOnly = upper.hasPrefix("EXAMINE ")
            return "* \(folder.messages.count) EXISTS\r\n* OK [UIDVALIDITY \(folder.validity)] v\r\n"
                + (omitsUIDNext ? "" : "* OK [UIDNEXT \(folder.nextUID)] n\r\n")
                + "* OK [PERMANENTFLAGS (\\Seen \\Flagged \\Deleted)] f\r\n"
                + "\(tag) OK [\(session.readOnly ? "READ-ONLY" : "READ-WRITE")] selected\r\n"
        }
        if upper == "IDLE" {
            guard capabilities.split(separator: " ").contains("IDLE") else { return "\(tag) BAD unknown command\r\n" }
            session.idleTag = tag
            return "+ idling\r\n"
        }
        guard let selected = session.selected else { return "\(tag) BAD no mailbox selected\r\n" }
        if upper == "EXPUNGE" || upper == "CLOSE" {
            if !session.readOnly {
                let kept = folders[selected]!.messages.filter { !$0.value.flags.contains("\\Deleted") }
                folders[selected]?.messages = kept
            }
            if upper == "CLOSE" { session.selected = nil }
            return "\(tag) OK done\r\n"
        }
        if upper.hasPrefix("UID EXPUNGE ") {
            guard !session.readOnly else { return "\(tag) NO mailbox is read-only\r\n" }
            guard !refusesExpunge else { return "\(tag) NO expunge refused\r\n" }
            let uids = Self.uids(String(command.split(separator: " ")[2]), max: folders[selected]!.nextUID)
            var out = ""
            for uid in uids.sorted().reversed() where folders[selected]?.messages[uid]?.flags.contains("\\Deleted") == true {
                let seq = folders[selected]!.messages.keys.sorted().firstIndex(of: uid)! + 1
                folders[selected]?.messages[uid] = nil
                out += "* \(seq) EXPUNGE\r\n"
            }
            return out + "\(tag) OK expunged\r\n"
        }
        if upper.hasPrefix("UID COPY ") || upper.hasPrefix("UID MOVE ") {
            guard let name = Self.quotedStrings(command).first, folders[name] != nil else {
                return "\(tag) NO [TRYCREATE] no such mailbox\r\n"
            }
            let moving = upper.hasPrefix("UID MOVE ")
            if moving, !capabilities.uppercased().split(separator: " ").contains("MOVE") { return "\(tag) BAD unsupported command\r\n" }
            guard !session.readOnly || !moving else { return "\(tag) NO mailbox is read-only\r\n" }
            let uids = Self.uids(String(command.split(separator: " ")[2]), max: folders[selected]!.nextUID)
            var src: [UInt32] = [], dst: [UInt32] = []
            var expunged = ""
            for uid in uids.sorted() {
                guard let stored = folders[selected]?.messages[uid] else { continue }
                if !losesCopies {
                    let new = add(stored.mail, to: name, flags: stored.flags.subtracting(["\\Deleted"]))
                    folders[name]!.messages[new]!.labels = stored.labels
                    if searchLag > 0 { lagging[name, default: [:]][new] = searchLag }
                    src.append(uid); dst.append(new)
                }
                if moving {
                    let seq = folders[selected]!.messages.keys.sorted().firstIndex(of: uid)! + 1
                    folders[selected]?.messages[uid] = nil
                    expunged += "* \(seq) EXPUNGE\r\n"
                }
            }
            if let drop = dropAfter, upper.hasPrefix(drop) { session.dropped = true; return "" }
            let code = omitsCopyUID || src.isEmpty ? ""
                : "[COPYUID \(folders[name]!.validity) \(src.map(String.init).joined(separator: ",")) \(dst.map(String.init).joined(separator: ","))] "
            if moving { return (code.isEmpty ? "" : "* OK \(code)moved\r\n") + expunged + "\(tag) OK done\r\n" }
            return "\(tag) OK \(code)copied\r\n"
        }
        if upper.hasPrefix("UID SEARCH ") {
            let hits = search(String(command.dropFirst("UID SEARCH ".count)), in: selected)
            return "* SEARCH" + hits.map { " \($0)" }.joined() + "\r\n\(tag) OK searched\r\n"
        }
        if upper.hasPrefix("UID FETCH ") {
            if let uid = removeOnNextFetch {
                removeOnNextFetch = nil
                folders["INBOX"]?.messages[uid] = nil
            }
            return fetch(String(command.dropFirst("UID FETCH ".count)), in: selected, readOnly: session.readOnly) + "\(tag) OK fetched\r\n"
        }
        if upper.hasPrefix("UID STORE ") {
            guard !session.readOnly else { return "\(tag) NO mailbox is read-only\r\n" }
            if upper.contains("X-GM-LABELS"), !capabilities.contains("X-GM-EXT-1") { return "\(tag) BAD unsupported command\r\n" }
            defer { if let drop = dropAfter, upper.hasPrefix(drop) { session.dropped = true } }
            let words = command.split(separator: " ")
            let uids = Self.uids(String(words[2]), max: folders[selected]!.nextUID)
            let item = words[3].uppercased()
            // Gmail user labels come quoted ("Counterphase"); system labels and flags as \Name.
            let flags = command.matches(of: /\\[A-Za-z]+/).map { String($0.0) } + (item.contains("X-GM-LABELS") ? Self.quotedStrings(command) : [])
            let adding = item.hasPrefix("+")
            guard !ignoresStores else { return "\(tag) OK stored\r\n" }
            for uid in uids where folders[selected]?.messages[uid] != nil {
                if item.contains("X-GM-LABELS") {
                    if adding { folders[selected]!.messages[uid]!.labels.formUnion(flags) } else {
                        folders[selected]!.messages[uid]!.labels.subtract(flags)
                    }
                    if gmail, selected == Self.allMail, flags.contains("\\Inbox") {
                        syncGmailInbox(folders[selected]!.messages[uid]!, inbox: adding)
                    }
                } else if item.hasPrefix("FLAGS") {
                    folders[selected]!.messages[uid]!.flags = Set(flags)
                } else if adding {
                    folders[selected]!.messages[uid]!.flags.formUnion(flags)
                } else {
                    folders[selected]!.messages[uid]!.flags.subtract(flags)
                }
            }
            return "\(tag) OK stored\r\n"
        }
        return "\(tag) BAD unsupported command\r\n"
    }

    /// Gmail keeps INBOX in step with the Inbox label.
    private func syncGmailInbox(_ stored: Stored, inbox: Bool) {
        let mid = stored.mail.messageID
        if inbox {
            if !(folders["INBOX"]?.messages.values.contains { $0.mail.messageID == mid } ?? true) {
                add(stored.mail, to: "INBOX", flags: stored.flags)
            }
        } else {
            let kept = (folders["INBOX"]?.messages ?? [:]).filter { $0.value.mail.messageID != mid }
            folders["INBOX"]?.messages = kept
        }
    }

    /// The literal of an APPEND arrived.
    func finishAppend(_ pending: Session.Appending, literal: [UInt8]) -> String {
        commands.append("<literal \(literal.count) bytes>")
        if !ignoresAppends {
            add(FakeMail.appended(String(decoding: literal, as: UTF8.self), date: Date()), to: pending.mailbox, flags: pending.flags)
        }
        if dropAfterAppend { dropAfterAppend = false; return "" }
        let box = folders[pending.mailbox]!
        return "\(pending.tag) OK [APPENDUID \(box.validity) \(box.nextUID - 1)] appended\r\n"
    }

    /// The raw bytes of the last message appended to a mailbox.
    func lastRaw(in folder: String) -> String? {
        folders[folder]?.messages.max { $0.key < $1.key }?.value.mail.raw
    }

    private func search(_ criteria: String, in folder: String) -> [UInt32] {
        let box = folders[folder]!
        var hits = Set(box.messages.keys)
        if criteria.uppercased().hasPrefix("HEADER MESSAGE-ID ") {
            // Index lag: a fresh copy is missed by the next few searches.
            var unseen = Set<UInt32>()
            for (uid, n) in lagging[folder] ?? [:] {
                unseen.insert(uid)
                lagging[folder]?[uid] = n > 1 ? n - 1 : nil
            }
            let quoted = Self.quotedStrings(criteria).first ?? ""
            let fold: (String) -> String = caseSensitiveSearch ? { $0 } : { $0.lowercased() }
            return hits.subtracting(unseen).filter { uid in
                box.messages[uid]!.mail.messageID.map { fold("<\($0)>") } == fold(quoted)
            }.sorted()
        }
        var words = criteria.split(separator: " ").map(String.init)[...]
        while let word = words.popFirst() {
            switch word.uppercased() {
            case "ALL": break
            case "DELETED": hits = hits.filter { box.messages[$0]!.flags.contains("\\Deleted") }
            case "UNSEEN": hits = hits.filter { !box.messages[$0]!.flags.contains("\\Seen") }
            case "SINCE":
                let since = Self.parseSearchDate(words.popFirst() ?? "")
                hits = hits.filter { box.messages[$0]!.mail.date >= since }
            case "UID": hits.formIntersection(Self.uids(words.popFirst() ?? "", max: box.nextUID))
            default: hits = []
            }
        }
        return hits.sorted()
    }

    private func fetch(_ rest: String, in folder: String, readOnly: Bool) -> String {
        guard let space = rest.firstIndex(of: " ") else { return "" }
        let wanted = Self.uids(String(rest[..<space]), max: folders[folder]!.nextUID)
        var items = String(rest[rest.index(after: space)...])
        if items.hasPrefix("("), items.hasSuffix(")") { items = String(items.dropFirst().dropLast()) }
        let tokens = Self.fetchItems(items)
        var out = ""
        let ordered = folders[folder]!.messages.keys.sorted()
        if hidesFetchIn.contains(folder) { return "" }
        for (index, uid) in ordered.enumerated() where wanted.contains(uid) {
            var parts = ["UID \(uid)"]
            var literal: (key: String, bytes: [UInt8])?
            for token in tokens {
                let stored = folders[folder]!.messages[uid]!
                let mail = stored.mail
                let upper = token.uppercased()
                switch upper {
                case "UID": continue
                case "FLAGS": parts.append("FLAGS (\(stored.flags.sorted().joined(separator: " ")))")
                case "X-GM-LABELS": parts.append("X-GM-LABELS (\(stored.labels.sorted().joined(separator: " ")))")
                case "INTERNALDATE": parts.append("INTERNALDATE \"\(Self.internalDate(mail.date))\"")
                case "RFC822.SIZE": parts.append("RFC822.SIZE \(mail.raw.utf8.count)")
                case "BODYSTRUCTURE": parts.append("BODYSTRUCTURE \(mail.structure)")
                case "RFC822":
                    folders[folder]!.messages[uid]!.flags.insert("\\Seen")
                    literal = ("RFC822", Array(mail.raw.utf8))
                default:
                    guard upper.hasPrefix("BODY") else { continue }
                    let peek = upper.hasPrefix("BODY.PEEK[")
                    guard let open = token.firstIndex(of: "["), let close = token.lastIndex(of: "]") else { continue }
                    let section = String(token[token.index(after: open)..<close])
                    var bytes = Self.section(section, of: mail)
                    var origin = ""
                    if let partial = token[close...].firstMatch(of: /<(\d+)\.(\d+)>/), let start = Int(partial.1), let count = Int(partial.2) {
                        bytes = Array(bytes.dropFirst(start).prefix(count))
                        origin = "<\(start)>"
                    }
                    if !peek || marksReadOnPeek { folders[folder]!.messages[uid]!.flags.insert("\\Seen") }
                    literal = ("BODY[\(section)]\(origin)", bytes)
                }
            }
            var line = "* \(index + 1) FETCH (" + parts.joined(separator: " ")
            if let literal {
                line += " \(literal.key) {\(literal.bytes.count)}\r\n" + String(decoding: literal.bytes, as: UTF8.self)
            }
            out += line + ")\r\n"
        }
        return out
    }

    static func section(_ section: String, of mail: FakeMail) -> [UInt8] {
        let upper = section.uppercased()
        if upper.isEmpty { return Array(mail.raw.utf8) }
        if upper == "TEXT" { return Array(mail.bodyText.utf8) }
        if upper == "HEADER" { return Array(mail.headerBlock.utf8) }
        if upper.hasPrefix("HEADER.FIELDS (") {
            let names = Set(upper.dropFirst("HEADER.FIELDS (".count).dropLast().split(separator: " ").map(String.init))
            let lines = mail.headerBlock.components(separatedBy: "\r\n").filter { line in
                guard let colon = line.firstIndex(of: ":") else { return false }
                return names.contains(line[..<colon].uppercased())
            }
            return Array((lines.map { $0 + "\r\n" }.joined() + "\r\n").utf8)
        }
        if let n = Int(upper), n >= 1, n <= mail.parts.count {
            return Array((mail.html == nil ? mail.plain : mail.parts[n - 1].text).utf8)
        }
        return []
    }

    static func fetchItems(_ items: String) -> [String] {
        var out: [String] = []
        var current = ""
        var depth = 0
        for c in items {
            if c == "[" { depth += 1 }
            if c == "]" { depth -= 1 }
            if c == " ", depth == 0 {
                if !current.isEmpty { out.append(current) }
                current = ""
            } else {
                current.append(c)
            }
        }
        if !current.isEmpty { out.append(current) }
        return out
    }

    static func uids(_ set: String, max: UInt32) -> Set<UInt32> {
        var out = Set<UInt32>()
        for part in set.split(separator: ",") {
            let ends = part.split(separator: ":").map { $0 == "*" ? max : UInt32($0) ?? 0 }
            if ends.count == 2 { out.formUnion(min(ends[0], ends[1])...Swift.max(ends[0], ends[1])) } else if let one = ends.first { out.insert(one) }
        }
        return out
    }

    static func quotedStrings(_ s: String) -> [String] {
        s.matches(of: /"((?:[^"\\]|\\.)*)"/).map { String($0.1).replacing("\\\"", with: "\"").replacing("\\\\", with: "\\") }
    }

    static func parseSearchDate(_ s: String) -> Date {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(secondsFromGMT: 0)
        f.dateFormat = "d-MMM-yyyy"
        return f.date(from: s) ?? .distantFuture
    }

    static func internalDate(_ date: Date) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(secondsFromGMT: 0)
        f.dateFormat = "dd-MMM-yyyy HH:mm:ss Z"
        return f.string(from: date)
    }
}

/// One client connection to the fake server. Responses arrive split in two, as a socket might deliver them.
actor FakeConnection: MailWire {
    private let server: FakeIMAPServer
    private var session = FakeIMAPServer.Session()
    private var pending: [ByteBuffer]
    private var partial: [UInt8] = []
    private var closed = false

    init(server: FakeIMAPServer, greeting: String = "* OK Synthetic IMAP ready\r\n") {
        self.server = server
        pending = [ByteBuffer(string: greeting)]
    }

    func read() async throws -> ByteBuffer {
        if session.dropped { throw ChannelError.ioOnClosedChannel }
        guard !pending.isEmpty else { throw CancellationError() }
        return pending.removeFirst()
    }

    /// IDLE: waits for pushed lines up to `limit`; nil when none came, the connection stays open.
    func read(within limit: Duration) async throws -> ByteBuffer? {
        let clock = ContinuousClock()
        let deadline = clock.now.advanced(by: limit)
        while pending.isEmpty {
            if session.dropped || closed { throw ChannelError.ioOnClosedChannel }
            if clock.now >= deadline { return nil }
            try await Task.sleep(for: .milliseconds(5))
        }
        if session.dropped { throw ChannelError.ioOnClosedChannel }
        return pending.removeFirst()
    }

    /// A line from the server while idling (ignored once the IDLE has ended).
    func push(_ line: String) {
        guard session.idleTag != nil, !session.dropped, !closed else { return }
        pending.append(ByteBuffer(string: line))
    }

    func drop() {
        session.dropped = true
        pending = []
    }

    func write(_ bytes: ByteBuffer) async throws {
        partial += Array(bytes.readableBytesView)
        while true {
            let response: String
            if let pending = session.appending {
                guard partial.count >= pending.size + 2 else { return }
                let literal = Array(partial[..<pending.size])
                partial.removeFirst(pending.size + 2)
                session.appending = nil
                response = await server.finishAppend(pending, literal: literal)
                if response.isEmpty { session.dropped = true; self.pending = []; return }
            } else {
                guard let end = Self.crlf(partial) else { return }
                let line = String(decoding: partial[..<end], as: UTF8.self)
                partial.removeFirst(end + 2)
                var s = session
                response = await server.handle(line, session: &s)
                session = s
                if session.dropped { pending = []; return }
                if session.idleTag != nil { await server.registerIdler(self) }
                if response.isEmpty { continue }
            }
            let data = Array(response.utf8)
            let mid = max(1, data.count / 2)
            pending.append(ByteBuffer(bytes: data.prefix(mid)))
            if mid < data.count { pending.append(ByteBuffer(bytes: data.dropFirst(mid))) }
        }
    }

    func close() async { closed = true }

    static func crlf(_ b: [UInt8]) -> Int? {
        guard b.count >= 2 else { return nil }
        for i in 0..<(b.count - 1) where b[i] == 13 && b[i + 1] == 10 { return i }
        return nil
    }
}

/// Synthetic credentials, never the Keychain.
struct FakeCredentials: MailCredentials {
    var passwords: [String: String]
    func password(for account: MailAccount) throws -> String? { passwords[account.id] }
}
