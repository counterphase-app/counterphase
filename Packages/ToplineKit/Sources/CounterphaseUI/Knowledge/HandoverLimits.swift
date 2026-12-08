// How much each target takes, and how a packet is made to fit (owner, 6 December 2026: "send as much context as each
// agent supports"). The packet is built whole: details, summary, note, highlights, the item's text and, for a mail, its
// earlier messages. When that is more than the target takes, parts are left out in a fixed order rather than the send
// being refused:
//   1. earlier thread messages, oldest first;
//   2. the end of the item's own text (the start is kept, and the packet says how much);
//   3. highlights;
//   4. the deep summary's "Section by section" (its overview and key points stay).
// Never left out: the request, the rules, the UNTRUSTED markers, the item's title, its details, your note, the summary's
// overview. If those alone are over the cap, an inline send is refused and a file or a copy goes as it is.
//
// The caps, and where each comes from (audited 6 December 2026):
//   Hermes (Runs API, POST /v1/runs, the packet inline in the JSON `input`): 192,000 bytes, `DispatchLimits.packetBytes`.
//     The API server's own body cap is far higher (`MAX_REQUEST_BYTES`, 10 MB in the current source, 1 MB in older
//     copies), so the transport is not the limit; the agent's model is. 192 KB is about 48,000 tokens, which leaves a
//     128k-token model room for its tools, its memory and its answer. The engine also refuses an encoded body over
//     1,000,000 bytes (`DispatchLimits.bodyBytes`), so an older server never answers 413.
//   Claude Code, Codex, T3 Code and the agent folder (a file in Hand-overs, a short pointer in the link): 250,000 bytes.
//     The links carry only the pointer (claude-cli 5,000 characters, the Claude app 14,336, Codex and T3 Code 8,000;
//     HandoverLinks.swift), so they do not limit the item. The file does: Claude Code's Read refuses a whole-file read
//     over 256 KB, returns at most 25,000 tokens a read (the agent pages through the rest) and cuts any line at 2,000
//     characters. So the file stays under 256 KB and its long lines are wrapped at 1,800. Codex and T3 Code read through
//     the same kind of tools, and T3 Code runs one of the two.
//   Claude (the chat app; the request in the link, the packet on the clipboard): 192,000 bytes. A paste has no fixed
//     cap (a long paste becomes an attachment), so the limit is again the conversation's context.
//   Clipboard: 250,000 bytes; nothing limits a copy, the cap keeps it something an agent can take in one go.
//   ChatGPT (clipboard and paste): 24,000 bytes. ChatGPT turns a paste over about 5,000 characters into an attachment
//     on paid plans (10,000 by some reports) and may refuse a very long message elsewhere; no cap is published, and the
//     lowest "message too long" figure reported is about 25,000 characters. 24 KB is the fullest packet that is safe to
//     paste on every plan: details, summary, the text of most mails and the newest thread messages.

import Foundation
import CounterphaseCore
import CounterphaseDispatch
import CounterphaseModels

/// What one target takes.
public struct HandoverLimits: Sendable, Hashable {
    /// The most UTF-8 bytes the packet may have.
    public var packetBytes: Int
    /// Lines longer than this are wrapped; nil where the target reads the text whole.
    public var lineLimit: Int?
    /// Over the cap with everything optional left out: refused (an inline send) rather than passed as it is.
    public var refusesOver: Bool
    /// One plain sentence for the drawer's hover.
    public var why: String

    public init(packetBytes: Int, lineLimit: Int? = nil, refusesOver: Bool = false, why: String) {
        self.packetBytes = packetBytes; self.lineLimit = lineLimit; self.refusesOver = refusesOver; self.why = why
    }

    public static let inline = HandoverLimits(packetBytes: DispatchLimits.packetBytes, refusesOver: true,
                                              why: "It goes inline in one request, sized to leave the agent's model room to work.")
    public static let file = HandoverLimits(packetBytes: 250_000, lineLimit: 1_800,
                                            why: "It goes as one file. Coding agents read a file of up to 256 KB, in parts, so it stays under that.")
    public static let claudeChat = HandoverLimits(packetBytes: 192_000,
                                                  why: "It is pasted into one chat message, sized to leave the conversation room.")
    public static let clipboard = HandoverLimits(packetBytes: 250_000, why: "A copy has no limit; this keeps it something an agent can take in one go.")
    public static let chatGPT = HandoverLimits(packetBytes: 24_000,
                                               why: "ChatGPT turns a long paste into an attachment and may refuse a very long message, so the copy stays short.")

    public static func of(_ target: HandoverTarget) -> HandoverLimits {
        switch target {
        case .claudeCode, .codex, .t3Code, .other: .file
        case .claude: .claudeChat
        case .clipboard: .clipboard
        case .chatgpt: .chatGPT
        }
    }

    public static func of(_ target: SendTarget) -> HandoverLimits {
        switch target {
        case .agent, .email: .inline
        case .coding(let t): of(t)
        }
    }

    /// "192 KB", "24 KB".
    public var capLabel: String { HandoverBudget.kb(packetBytes) }
}

/// A packet made to fit.
public struct HandoverFit: Sendable, Hashable {
    public var packet: String
    /// The post-prompt suffix of `packet`, so typing in a composer can reassemble the exact packet in O(1).
    public var suffix: String
    public var fence: UntrustedFence
    public var bytes: Int
    /// What the packet would be with nothing left out.
    public var fullBytes: Int
    public var trim: HandoverTrim
    public var cap: Int
    /// False only when the request, the rules and the item's details alone are over the cap.
    public var fits: Bool

    /// What was left out, in plain words: "4 older messages and the end of the text left out"; nil when all of it goes.
    public var leftOut: String? {
        var parts: [String] = []
        if trim.threadDropped > 0 { parts.append("\(trim.threadDropped) older \(trim.threadDropped == 1 ? "message" : "messages")") }
        if let keep = trim.bodyBytes { parts.append(keep <= 0 ? "the text" : "the end of the text") }
        if trim.dropsHighlights { parts.append("highlights") }
        if trim.dropsSections { parts.append("the section summaries") }
        guard !parts.isEmpty else { return nil }
        let list = parts.count > 1 ? parts.dropLast().joined(separator: ", ") + " and " + parts.last! : parts[0]
        return list.prefix(1).uppercased() + list.dropFirst() + " left out"
    }
}

/// Bytes each part adds to the packet, for the drawer's switches and the "leave out" chips.
public struct HandoverSizes: Sendable, Hashable {
    public enum Part: String, Sendable, Hashable, CaseIterable {
        case metadata, summary, note, highlights, selection, body, thread
    }

    public var parts: [Part: Int] = [:]
    /// The request, the rules and the item's title: what always goes.
    public var base = 0

    public subscript(_ p: Part) -> Int { parts[p] ?? 0 }

    /// The parts present in this item, in the drawer's order, largest saving first for the chips.
    public var present: [Part] { Part.allCases.filter { (parts[$0] ?? 0) > 0 } }
}

extension HandoverIncludes {
    public subscript(_ part: HandoverSizes.Part) -> Bool {
        get {
            switch part {
            case .metadata: metadata
            case .summary: summary
            case .note: note
            case .highlights: highlights
            case .selection: selection
            case .body: body
            case .thread: thread
            }
        }
        set {
            switch part {
            case .metadata: metadata = newValue
            case .summary: summary = newValue
            case .note: note = newValue
            case .highlights: highlights = newValue
            case .selection: selection = newValue
            case .body: body = newValue
            case .thread: thread = newValue
            }
        }
    }
}

extension HandoverSizes.Part {
    /// The switch's name: "Details", "Full mail", "Earlier messages".
    public func label(_ kind: KnowledgeSubject.Kind) -> String {
        switch self {
        case .metadata: "Details"
        case .summary: "Summary"
        case .note: "Note"
        case .highlights: "Highlights"
        case .selection: "Selection"
        case .body: HandoverIncludes.bodyLabel(kind)
        case .thread: "Earlier messages"
        }
    }

    public func help(_ item: HandoverItem) -> String {
        switch self {
        case .metadata: "Title, sender and recipients, date, account, category, attachment names, link and why it matters"
        case .summary: "The deep summary, or the short gist until there is one"
        case .note: "Your own note"
        case .highlights: "What you highlighted"
        case .selection: "The text you had selected when you opened this"
        case .body: HandoverIncludes.bodyHelp(item.subject.kind)
        case .thread:
            "The \(item.thread.count) earlier \(item.thread.count == 1 ? "message" : "messages") of this conversation, yours included, oldest first"
        }
    }
}

public enum HandoverBudget {
    /// "18 KB", "0.6 KB", "1.2 MB" (1 KB = 1,000 bytes, as the caps are written).
    public static func kb(_ bytes: Int) -> String {
        let k = Double(max(bytes, 0)) / 1_000
        if k >= 1_000 { return String(format: "%.1f MB", k / 1_000) }
        return k < 10 ? String(format: "%.1f KB", k) : "\(Int(k.rounded())) KB"
    }

    /// The packet for `item` that fits `limits`, leaving out as little as possible in the order at the top of this file.
    /// `reserve` bytes are kept free (for a request still being typed).
    public static func fit(_ item: HandoverItem, includes: HandoverIncludes, prompt: String, targetLabel: String,
                           mode: HandoverMode = .default, now: Date, timeZone: TimeZone = .current,
                           limits: HandoverLimits, reserve: Int = 0, fence: UntrustedFence = UntrustedFence.handover()) -> HandoverFit {
        let cap = max(limits.packetBytes - reserve, 0)
        var trim = HandoverTrim(lineLimit: limits.lineLimit)
        func render() -> (packet: String, suffix: String) {
            let suffix = HandoverPacket.suffix(item, includes: includes, targetLabel: targetLabel, mode: mode,
                                               now: now, timeZone: timeZone, trim: trim, fence: fence)
            return (HandoverPacket.assemble(prompt: prompt, suffix: suffix), suffix)
        }
        var current = render()
        let full = current.packet.utf8.count
        var size = full
        func done() -> HandoverFit {
            HandoverFit(packet: current.packet, suffix: current.suffix, fence: fence, bytes: size, fullBytes: full,
                        trim: trim, cap: limits.packetBytes, fits: size <= cap)
        }
        guard size > cap else { return done() }

        // 1. Earlier messages, oldest first: the fewest dropped that fits (the size only falls as more are dropped).
        let turns = includes.thread ? item.thread.filter { !$0.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }.count : 0
        if turns > 0 {
            trim.threadDropped = turns
            let none = render()
            if none.packet.utf8.count <= cap {
                var low = 1, high = turns, best = none
                while low < high {
                    let mid = (low + high) / 2
                    trim.threadDropped = mid
                    let p = render()
                    if p.packet.utf8.count <= cap { high = mid; best = p } else { low = mid + 1 }
                }
                trim.threadDropped = high
                current = best; size = best.packet.utf8.count
                return done()
            }
            current = none; size = none.packet.utf8.count
        }

        // 2. The end of the item's own text.
        let body = includes.body ? (item.body?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "") : ""
        if !body.isEmpty {
            var keep = SignInCodes.redact(body).utf8.count
            for _ in 0..<8 where size > cap {
                // The note about the cut costs up to 120 bytes; a cut inside a character gives back a few more.
                keep = max(keep - (size - cap) - 160, 0)
                if keep < 400 { keep = 0 }
                trim.bodyBytes = keep
                current = render(); size = current.packet.utf8.count
                if keep == 0 { break }
            }
            if size <= cap { return done() }
        }

        // 3. Highlights, then the summary's sections.
        if includes.highlights, !item.highlights.isEmpty {
            trim.dropsHighlights = true
            current = render(); size = current.packet.utf8.count
            if size <= cap { return done() }
        }
        if includes.summary, let d = item.summary, !d.sections.isEmpty {
            trim.dropsSections = true
            current = render(); size = current.packet.utf8.count
        }
        return done()
    }

    /// What each part adds, measured on the whole packet (nothing left out) with the parts switched on now.
    public static func sizes(_ item: HandoverItem, includes: HandoverIncludes, targetLabel: String,
                             mode: HandoverMode = .default, now: Date, timeZone: TimeZone = .current,
                             fence: UntrustedFence = UntrustedFence.handover()) -> HandoverSizes {
        func bytes(_ inc: HandoverIncludes) -> Int {
            HandoverPacket.markdown(item, includes: inc, prompt: "", targetLabel: targetLabel, mode: mode,
                                    now: now, timeZone: timeZone, fence: fence).utf8.count
        }
        let whole = bytes(includes)
        var out = HandoverSizes()
        var left = whole
        for part in HandoverSizes.Part.allCases where includes[part] {
            var without = includes
            without[part] = false
            let saved = whole - bytes(without)
            if saved > 0 { out.parts[part] = saved; left -= saved }
        }
        out.base = max(left, 0)
        return out
    }
}
