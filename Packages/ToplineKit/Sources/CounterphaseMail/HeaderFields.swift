// Header and snippet parsing for sync. Port of tools/nc/nclib/parse.py `parse_headers` and `tidy`. Pure functions.

import CounterphaseCore
import CounterphaseStore
import CryptoKit
import Foundation
import ToplineSources

enum HeaderFields {
    /// The fields fetched with BODY.PEEK[HEADER.FIELDS (…)], as the prototype.
    static let names = "MESSAGE-ID IN-REPLY-TO REFERENCES FROM TO CC REPLY-TO SUBJECT DATE LIST-UNSUBSCRIBE LIST-UNSUBSCRIBE-POST LIST-ID PRECEDENCE "
        + "AUTO-SUBMITTED RETURN-PATH CONTENT-TYPE CONTENT-TRANSFER-ENCODING FEEDBACK-ID X-SES-OUTGOING X-MAILGUN-SID X-SG-EID "
        + "X-MC-USER X-CAMPAIGN X-CAMPAIGNID X-MAILER X-AUTO-RESPONSE-SUPPRESS X-COUNTERPHASE-AGENT DELIVERED-TO X-ORIGINAL-TO"
    static let espHeaders = ["feedback-id", "x-ses-outgoing", "x-mailgun-sid", "x-sg-eid", "x-mc-user", "x-campaign", "x-campaignid"]
    static let snippetLength = 300

    /// Parse a header block into the stored fields. `ts` is filled by the caller (INTERNALDATE first).
    static func parse(_ raw: Data, account: String, fallbackTS: Timestamp) -> MessageHeader {
        let text = String(decoding: raw, as: UTF8.self)
        let h = MailText.headers(text)
        let from = addresses(h["from"])
        let subject = String(clean(MailText.decodeHeader(h["subject"] ?? "")).prefix(300))
        let hdrTs = h["date"].flatMap(date)
        var mid = mids(h["message-id"]).first
        if mid == nil {
            let key = "\(hdrTs.map(String.init) ?? "None")|\(from.first?.addr ?? "")|\(subject)"
            mid = "nomid:" + Insecure.SHA1.hash(data: Data(key.utf8)).map { String(format: "%02x", $0) }.joined()
        }
        var header = MessageHeader(
            mid: mid!, account: account, ts: hdrTs ?? fallbackTS, hdrTs: hdrTs,
            fromName: from.first?.name ?? "", fromAddr: from.first?.addr ?? "",
            toAddrs: addresses(h["to"]).map(\.addr).joined(separator: " "),
            ccAddrs: addresses(h["cc"]).map(\.addr).joined(separator: " "),
            replyTo: addresses(h["reply-to"]).map(\.addr).joined(separator: " "),
            subject: subject,
            inReplyTo: mids(h["in-reply-to"]).prefix(1).joined(),
            refs: mids(h["references"]).suffix(20).joined(separator: " "),
            listUnsub: !(h["list-unsubscribe"] ?? "").isEmpty,
            listID: String(clean(MailText.decodeHeader(h["list-id"] ?? "")).prefix(200)),
            precedence: String(clean(h["precedence"] ?? "").lowercased().prefix(40)),
            autoSubmitted: String(clean(h["auto-submitted"] ?? "").lowercased().prefix(40)),
            esp: espHeaders.contains { !(h[$0] ?? "").isEmpty },
            returnPath: addresses(h["return-path"]).first?.addr ?? "",
            listUnsubPost: (h["list-unsubscribe-post"] ?? "").lowercased().contains("one-click"),
            listUnsubHost: unsubscribeHost(h["list-unsubscribe"]),
            listUnsubURL: MailUnsubscribe.headerURL(from: h["list-unsubscribe"])
        )
        header.agentStamp = stamp(h["x-counterphase-agent"])
        // The topmost of each only (`MailText.headers` keeps the first occurrence): a provider prepends its own above
        // any the sender wrote.
        header.deliveredTo = addresses(h["delivered-to"]).first?.addr ?? ""
        header.originalTo = addresses(h["x-original-to"]).first?.addr ?? ""
        header.autoFlags = AutoReplyFlags.flags(autoResponseSuppress: h["x-auto-response-suppress"], returnPathRaw: h["return-path"],
                                                contentType: h["content-type"])
        return header
    }

    /// The agent id an `X-Counterphase-Agent` header names: one token of letters, digits, '-' and '_', lower case.
    static func stamp(_ value: String?) -> String {
        let v = clean(value ?? "").lowercased()
        guard !v.isEmpty, v.count <= 64, v.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") }) else { return "" }
        return v
    }

    /// The host of the List-Unsubscribe link (the first https link, else the mailto domain), lower case. RFC 2369
    /// writes the links in angle brackets.
    static func unsubscribeHost(_ value: String?) -> String {
        guard let value, !value.isEmpty else { return "" }
        let links = value.matches(of: /<([^<>\s]+)>/).map { String($0.1) }
        if let web = links.first(where: { $0.lowercased().hasPrefix("http") }), let host = URL(string: web)?.host() { return host.lowercased() }
        if let mail = links.first(where: { $0.lowercased().hasPrefix("mailto:") }) {
            let addr = mail.dropFirst("mailto:".count).split(separator: "?").first.map(String.init) ?? ""
            return String(addr.split(separator: "@").last ?? "").lowercased()
        }
        return ""
    }

    static func clean(_ s: String) -> String {
        s.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    /// Message-IDs in a header, lower case, without angle brackets.
    static func mids(_ value: String?) -> [String] {
        guard let value else { return [] }
        return value.matches(of: /<([^<>\s]+)>/).map { String($0.1).lowercased() }
    }

    /// "Name <a@b>, c@d" → [(name, addr)], addresses lower case, entries without "@" dropped.
    static func addresses(_ value: String?) -> [(name: String, addr: String)] {
        guard let value, !value.isEmpty else { return [] }
        var parts: [String] = []
        var current = ""
        var quoted = false
        var angle = false
        for c in value {
            if c == "\"" { quoted.toggle() }
            if !quoted, c == "<" { angle = true }
            if !quoted, c == ">" { angle = false }
            if c == ",", !quoted, !angle {
                parts.append(current)
                current = ""
            } else {
                current.append(c)
            }
        }
        parts.append(current)
        return parts.compactMap { part in
            let p = part.trimmingCharacters(in: .whitespaces)
            var name = ""
            var addr = p
            if let open = p.lastIndex(of: "<"), let close = p[open...].firstIndex(of: ">") {
                addr = String(p[p.index(after: open)..<close])
                name = String(p[..<open])
            } else if let paren = p.firstIndex(of: "(") {
                addr = String(p[..<paren])
            }
            addr = addr.trimmingCharacters(in: .whitespaces).lowercased()
            guard addr.contains("@") else { return nil }
            name = clean(MailText.decodeHeader(name.trimmingCharacters(in: .whitespaces)))
            if name.hasPrefix("\""), name.hasSuffix("\""), name.count >= 2 { name = String(name.dropFirst().dropLast()) }
            return (name, addr)
        }
    }

    private static let formatters: [DateFormatter] = {
        ["EEE, d MMM yyyy HH:mm:ss Z", "d MMM yyyy HH:mm:ss Z", "EEE, d MMM yyyy HH:mm Z", "d MMM yyyy HH:mm Z",
         "EEE, d MMM yyyy HH:mm:ss zzz", "d MMM yyyy HH:mm:ss zzz"].map {
            let f = DateFormatter()
            f.locale = Locale(identifier: "en_US_POSIX")
            f.timeZone = TimeZone(secondsFromGMT: 0)
            f.dateFormat = $0
            return f
        }
    }()

    /// RFC 5322 Date header → seconds since 1970.
    static func date(_ value: String) -> Timestamp? {
        let text = clean(value.replacing(/\s*\([^()]*\)\s*$/, with: ""))
        for f in formatters {
            if let d = f.date(from: text) { return Int(d.timeIntervalSince1970) }
        }
        return nil
    }

    /// Keep the line boundary for the Agents sidebar before converting the main snippet to one paragraph.
    static func replyLine(_ text: String) -> String? {
        for line in text.split(whereSeparator: \.isNewline) {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            guard !trimmed.hasPrefix(">") else { continue }
            let first = clean(trimmed)
            if !first.isEmpty { return String(first.prefix(snippetLength)) }
        }
        return nil
    }

    /// A short plain snippet from body text, as the prototype's `tidy`.
    static func snippet(_ text: String) -> String {
        var t = text.replacing(/[\u{200B}-\u{200F}\u{034F}\u{00AD}\u{FEFF}\u{2060}\u{180E}\u{00A0}\u{202F}]/, with: " ")
        t = t.replacing(/https?:\/\/\S+/, with: " ")
        t = t.replacing(/(?m)^\s*>.*$/, with: " ")
        t = t.replacing(/[-=_*]{4,}/, with: " ")
        return String(clean(t).prefix(snippetLength))
    }
}
