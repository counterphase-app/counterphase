// Who wrote the latest message (2 December 2026, from Marc's synthetic test mail). The From display name is often not
// the writer: shared or role addresses (info@, a team mailbox), a PA or a colleague's assistant, forwarded mail, or mail
// sent from one of the owner's own addresses but signed by someone else. The writer is, in this order:
//
//   1. the sign-off at the end of the latest message (above the quote and the signature block): "Chris", "— Chris",
//      "Thanks, Chris", "Best, Sam Lee", or a closing line with the name on the next line of a signature block;
//   2. the summary model's `writer`, when it appears in the latest message or the From header;
//   3. the From display name, when it is a person's;
//   4. the address's local part, when it looks like a name ("sam.lee@" → "Sam Lee").
//
// The greeting never names the owner: a writer who is the owner, or an unknown one, gets a plain "Hi,".
// Pure: nothing here reads mail or calls a model.

import Foundation

/// The owner's own names and addresses: from their Sent mail and their account sign-in names.
public struct OwnerIdentity: Sendable, Hashable {
    public var names: [String]
    public var addresses: [String]
    /// Social handles in `OwnAccounts`' normal form ("@ada@social.example", "@ada.bsky.social").
    public var handles: [String]

    public init(names: [String] = [], addresses: [String] = [], handles: [String] = []) {
        self.names = Array(names.prefix(20))
        self.addresses = addresses.map { $0.lowercased() }
        self.handles = handles.compactMap { OwnAccounts.handle($0) }
    }

    public static let unknown = OwnerIdentity()

    /// The owner's first names, folded: "Marc Puricelli" → "marc".
    var firstNames: Set<String> {
        Set(names.compactMap { WriterName.displayName($0).flatMap { $0.split(separator: " ").first.map { WriterName.fold(String($0)) } } })
    }

    /// The name is the owner's: its first name is one of theirs. A namesake is not greeted by name either; "Hi," is
    /// always safe, greeting the owner by their own name never is.
    public func isOwner(name: String) -> Bool {
        guard let first = name.split(separator: " ").first.map({ WriterName.fold(String($0)) }) else { return false }
        return firstNames.contains(first)
    }

    /// An address or handle that is the owner's (`OwnAccounts.isMe`).
    public func isMe(_ s: String) -> Bool { OwnAccounts.isMe(s, addresses: addresses, handles: handles) }

    public func isOwn(address: String) -> Bool { isMe(address) }
}

/// The person who wrote the latest message, and how that is known.
public struct ReplyWriter: Sendable, Hashable, Codable {
    public enum Source: String, Sendable, Hashable, Codable {
        /// Signed at the end of the latest message.
        case signed
        /// The summary model named them, and the name is in the message or the From header.
        case model
        /// The From display name.
        case displayName = "display_name"
        /// The address's local part.
        case address
    }

    /// "Chris", "Sam Lee".
    public var name: String
    public var source: Source
    /// The writer is the owner (their name, or their own address with no other sign-off).
    public var isOwner: Bool

    public init(name: String, source: Source, isOwner: Bool = false) {
        self.name = name; self.source = source; self.isOwner = isOwner
    }

    public var firstName: String { name.split(separator: " ").first.map(String.init) ?? name }

    /// The name for "Hi {first},": nil (plain "Hi,") when the writer is the owner.
    public var greetingName: String? { isOwner ? nil : firstName }

    /// The line the summary prompt carries: "Chris (signed)", "Sam Lee (From name)", "the reader (Marc)".
    public var promptLine: String {
        if isOwner { return name.isEmpty ? "the reader themselves" : "the reader themselves (\(name))" }
        switch source {
        case .signed: return "\(name) (signed)"
        case .model: return "\(name) (named in the message)"
        case .displayName: return "\(name) (From name)"
        case .address: return "\(name) (from the address)"
        }
    }

    /// The writer, in the order above; nil when nothing names a person.
    /// - Parameters:
    ///   - text: the message's text (the quote and signature are found here).
    ///   - modelWriter: the summary's `writer`, already checked against the message (`WriterName.validated`).
    public static func resolve(text: String, displayName: String, address: String, modelWriter: String? = nil,
                               owner: OwnerIdentity = .unknown) -> ReplyWriter? {
        let ownAddress = owner.isOwn(address: address)
        func make(_ name: String, _ source: Source) -> ReplyWriter {
            // From one of the owner's own addresses, only a signature naming someone else is someone else.
            let mine = owner.isOwner(name: name) || (ownAddress && source != .signed && source != .model)
            return ReplyWriter(name: name, source: source, isOwner: mine)
        }
        if let signed = WriterName.signOff(in: text) { return make(signed, .signed) }
        if let m = modelWriter.flatMap(WriterName.cleanName), !m.isEmpty { return make(m, .model) }
        if let d = WriterName.displayName(displayName) { return make(d, .displayName) }
        if let a = WriterName.fromAddress(address) { return make(a, .address) }
        return nil
    }
}

public enum WriterName {
    // MARK: The latest message

    static let attribution = [
        #"^on\b.{0,200}\bwrote:?\s*$"#, #"^am\b.{0,200}\bschrieb.{0,80}:\s*$"#, #"^le\b.{0,200}\ba écrit\s*:\s*$"#,
        #"^el\b.{0,200}\bescribió:\s*$"#, #"^il giorno\b.{0,200}\bha scritto:\s*$"#, #"^op\b.{0,200}\bschreef.{0,80}:\s*$"#,
        #"^-{2,}\s*(original message|forwarded message|ursprüngliche nachricht)\s*-{2,}\s*$"#, #"^_{10,}\s*$"#,
    ]

    /// The text above the quoted earlier mail: up to the first "On … wrote:" line, "Original Message" rule, Outlook
    /// "From:/Sent:" block or ">" line.
    public static func latestMessage(_ text: String) -> String {
        let lines = text.replacingOccurrences(of: "\r\n", with: "\n").split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        var cut = lines.count
        for (i, raw) in lines.enumerated() {
            let t = raw.trimmingCharacters(in: .whitespaces)
            if t.hasPrefix(">") { cut = i; break }
            if attribution.contains(where: { t.range(of: $0, options: [.regularExpression, .caseInsensitive]) != nil }) { cut = i; break }
            let low = t.lowercased()
            if low.hasPrefix("from:") || low.hasPrefix("von:") || low.hasPrefix("de:") {
                let next = lines[(i + 1)..<min(lines.count, i + 5)].map { $0.trimmingCharacters(in: .whitespaces).lowercased() }
                if next.contains(where: { $0.hasPrefix("sent:") || $0.hasPrefix("date:") || $0.hasPrefix("gesendet:") }) { cut = i; break }
            }
        }
        return lines[..<cut].joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
    }

    // MARK: Sign-off

    static let closings = ["kind regards", "best regards", "warm regards", "warmest regards", "regards", "best wishes", "all the best",
                           "many thanks", "thanks again", "thanks so much", "thank you", "thanks", "thx", "best", "cheers", "sincerely",
                           "yours sincerely", "yours faithfully", "yours", "love", "lots of love", "speak soon", "talk soon", "see you",
                           "take care", "cordialement", "bien à vous", "bises", "merci", "saludos", "un saludo", "atentamente", "gracias",
                           "viele grüße", "liebe grüße", "lg", "mit freundlichen grüßen", "danke", "cordiali saluti", "grazie", "a presto",
                           "x", "xx", "xxx"]
    static let closingAlternation = closings.sorted { $0.count > $1.count }
        .map { NSRegularExpression.escapedPattern(for: $0) }.joined(separator: "|")

    /// Lines that end a message without being part of it.
    static let deviceLines = ["sent from my", "get outlook for", "sent from outlook", "envoyé de mon", "von meinem", "enviado desde mi",
                              "inviato da"]

    /// The name the latest message is signed with, or nil.
    public static func signOff(in text: String) -> String? {
        var lines = latestMessage(text).split(separator: "\n").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        lines.removeAll { l in deviceLines.contains { l.lowercased().hasPrefix($0) } }
        guard !lines.isEmpty else { return nil }
        // A "-- " signature: the body ends above it; its first line may be the name.
        var signature: [String] = []
        if let dash = lines.firstIndex(where: { $0 == "--" || $0 == "-- " }) {
            signature = Array(lines[(dash + 1)...])
            lines = Array(lines[..<dash])
        }
        let all = lines + signature
        // 1. A closing on its own line, the name on the next ("Best,\nSam Lee\nHead of Operations"), or on the same line
        //    ("Thanks, Chris"); searched from the end, within the last few lines.
        let tail = max(0, all.count - 8)
        for i in stride(from: all.count - 1, through: tail, by: -1) {
            if let n = closingWithName(all[i]) { return n }
            if isClosing(all[i]), i + 1 < all.count, let n = cleanName(all[i + 1]) { return n }
        }
        // 2. "— Chris" on its own line, or at the end of the last sentence ("What time works? — Chris").
        if let last = lines.last {
            if let n = dashName(last) { return n }
            // 3. A bare name on the last line of a message with more than one line ("See you then.\nChris").
            if lines.count > 1, last.split(separator: " ").count <= 3, let n = cleanName(last) { return n }
        }
        // 4. The signature's first line.
        if let first = signature.first, let n = cleanName(first) { return n }
        return nil
    }

    static func isClosing(_ line: String) -> Bool {
        line.range(of: #"^("# + closingAlternation + #")\s*[,.!]*\s*$"#, options: [.regularExpression, .caseInsensitive]) != nil
    }

    /// "Thanks, Chris" / "Best, Sam Lee" / "Cheers Chris" / "Love, Sam x".
    static func closingWithName(_ line: String) -> String? {
        let pattern = #"^(?:"# + closingAlternation + #")\s*[,.!]*\s+(.+?)\s*(?:x{1,3})?\s*$"#
        guard let re = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]),
              let m = re.firstMatch(in: line, range: NSRange(line.startIndex..., in: line)),
              let r = Range(m.range(at: 1), in: line) else { return nil }
        return cleanName(String(line[r]))
    }

    /// "— Chris", "-Chris", "~ Sam Lee", or a sentence ending in " — Chris".
    static func dashName(_ line: String) -> String? {
        let pattern = #"(?:^|\s)[—–~-]{1,2}\s*([^\s—–~-][^—–~]{0,40})$"#
        guard let re = try? NSRegularExpression(pattern: pattern),
              let m = re.firstMatch(in: line, range: NSRange(line.startIndex..., in: line)),
              let r = Range(m.range(at: 1), in: line) else { return nil }
        return cleanName(String(line[r]))
    }

    // MARK: Names

    /// Words that are never a person's name in a sign-off or a display name.
    static let notNames: Set<String> = [
        "hi", "hello", "hey", "dear", "thanks", "thank", "cheers", "regards", "best", "love", "yours", "sincerely", "sent", "from",
        "yes", "no", "ok", "okay", "sure", "great", "fine", "perfect", "sorry", "please", "see", "you", "soon", "speak", "talk", "take",
        "care", "the", "a", "an", "and", "or", "me", "us", "we", "i", "it", "this", "that", "tomorrow", "today", "tonight", "later",
        "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "january", "february", "march", "april", "june",
        "july", "august", "september", "october", "november", "december", "mobile", "tel", "phone", "email", "web", "www",
        "merci", "danke", "gracias", "grazie", "bises", "lg", "x", "xx", "xxx", "via", "on", "behalf", "of", "noreply", "reply",
    ]
    /// Words that make a display name a role, a team or a firm rather than a person.
    static let roleWords: Set<String> = [
        "team", "support", "office", "service", "services", "info", "information", "admin", "administrator", "customer", "customers",
        "sales", "desk", "department", "dept", "ltd", "limited", "inc", "llc", "plc", "gmbh", "sa", "ag", "group", "club", "school",
        "bank", "notifications", "notification", "alerts", "updates", "news", "newsletter", "billing", "accounts", "account", "help",
        "helpdesk", "hr", "reception", "bookings", "booking", "orders", "noreply", "no-reply", "mailer", "system", "automated",
        "council", "clinic", "surgery", "practice", "store", "shop", "app", "community", "foundation", "trust", "agency", "studio",
        "company", "co", "corp", "hq", "global", "uk", "us", "eu", "official", "membership", "members", "events", "hello", "contact",
    ]
    static let honorifics: Set<String> = ["mr", "mrs", "ms", "miss", "mx", "dr", "prof", "sir", "dame"]

    /// Folded for comparison: lower case, no accents.
    public static func fold(_ s: String) -> String {
        s.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: Locale(identifier: "en_GB"))
    }

    /// A person's name of one to three words ("Chris", "Sam Lee", "Anne-Marie O'Neill"), without honorifics and trailing
    /// punctuation; nil for anything else (a sentence, a firm, a role, an address, a weekday).
    public static func cleanName(_ raw: String) -> String? {
        var s = raw.trimmingCharacters(in: CharacterSet(charactersIn: " \t,.;:!\"'“”‘’()[]*_"))
        s = s.replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
        guard !s.isEmpty, s.count <= 40, !s.contains("@"), !s.contains(where: \.isNumber) else { return nil }
        var words = s.split(separator: " ").map(String.init)
        while let w = words.first, honorifics.contains(fold(w).trimmingCharacters(in: CharacterSet(charactersIn: "."))), words.count > 1 {
            words.removeFirst()
        }
        guard (1...3).contains(words.count) else { return nil }
        for (i, w) in words.enumerated() {
            let letters = w.trimmingCharacters(in: CharacterSet(charactersIn: "."))
            guard let first = letters.first, first.isLetter, first.isUppercase,
                  letters.allSatisfy({ $0.isLetter || $0 == "-" || $0 == "'" || $0 == "’" }) else { return nil }
            // A first name of at least two letters; later words may be an initial ("Sam L.").
            if i == 0, letters.count < 2 { return nil }
            // All capitals of three letters or more reads as a firm ("ACME"), not a name.
            if letters.count >= 3, letters == letters.uppercased() { return nil }
            let f = fold(letters)
            if notNames.contains(f) || roleWords.contains(f) { return nil }
        }
        return words.joined(separator: " ")
    }

    /// A person's name from a display name: "Sam Lee" → "Sam Lee", "Lee, Sam" → "Sam Lee", "Marc Puricelli (test
    /// sender)" → "Marc Puricelli", "Sam Lee via Docs" → "Sam Lee"; nil for a firm, a role or an address.
    public static func displayName(_ raw: String) -> String? {
        var s = raw.replacingOccurrences(of: #"\([^)]*\)|\[[^\]]*\]|<[^>]*>"#, with: " ", options: .regularExpression)
        s = s.trimmingCharacters(in: CharacterSet(charactersIn: " \"'"))
        if let via = s.range(of: #"\s+(via|on behalf of|for)\s+.*$"#, options: [.regularExpression, .caseInsensitive]) {
            s = String(s[..<via.lowerBound])
        }
        guard !s.isEmpty, !s.contains("@") else { return nil }
        let commas = s.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }
        if commas.count == 2, !commas[0].isEmpty, !commas[1].isEmpty { s = commas[1] + " " + commas[0] }
        return cleanName(s)
    }

    /// Consonant pairs a first name may start with; "jsmith" does not, "chris" does.
    static let onsets: Set<String> = ["bl", "br", "ch", "cl", "cr", "dr", "fl", "fr", "gl", "gr", "kl", "kr", "ph", "pl", "pr", "sc",
                                      "sh", "sk", "sl", "sm", "sn", "sp", "st", "sv", "sw", "th", "tr", "tw", "wh", "wr", "zh"]

    /// A name from the address's local part: "sam.lee" → "Sam Lee", "chris" → "Chris"; nil for roles ("info"),
    /// initials-and-surname ("jsmith") and anything with digits.
    public static func fromAddress(_ address: String) -> String? {
        guard let at = address.firstIndex(of: "@") else { return nil }
        var local = String(address[..<at]).lowercased()
        if let plus = local.firstIndex(of: "+") { local = String(local[..<plus]) }
        let parts = local.split(whereSeparator: { $0 == "." || $0 == "_" || $0 == "-" }).map(String.init)
        guard (1...2).contains(parts.count), parts.allSatisfy({ $0.count >= 2 && $0.count <= 15 && $0.allSatisfy(\.isLetter) }),
              !parts.contains(where: { roleWords.contains($0) || notNames.contains($0) }) else { return nil }
        let first = parts[0]
        guard first.count >= 3 else { return nil }
        let vowels = Set("aeiouy")
        let a = first[first.startIndex], b = first[first.index(after: first.startIndex)]
        if !vowels.contains(a), !vowels.contains(b), !onsets.contains(String([a, b])) { return nil }
        return cleanName(parts.map { $0.prefix(1).uppercased() + $0.dropFirst() }.joined(separator: " "))
    }

    /// The summary model's `writer`, kept only when it is a person's name that appears in the latest message or the From
    /// header (display name or address); otherwise nil.
    public static func validated(_ modelWriter: String, text: String, displayName: String, address: String) -> String? {
        guard let name = cleanName(modelWriter) else { return nil }
        let hay = fold(latestMessage(text) + "\n" + displayName + "\n" + address.replacingOccurrences(of: ".", with: " "))
        let words = Set(hay.components(separatedBy: CharacterSet.letters.union(CharacterSet(charactersIn: "'-’")).inverted))
        let parts = name.split(separator: " ").map { fold(String($0)).trimmingCharacters(in: CharacterSet(charactersIn: ".")) }
        return parts.allSatisfy({ $0.count <= 1 || words.contains($0) }) ? name : nil
    }
}
