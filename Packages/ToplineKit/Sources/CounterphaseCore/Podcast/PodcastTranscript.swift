// Podcast episode transcripts (7 December 2026; docs/proposals/2026-12-07-podcast-player-fable.md §3, §6, slices 8–9):
// timestamped transcript segments from either the feed's `<podcast:transcript>` (WebVTT, SRT, JSON, plain text / HTML)
// or opt-in on-device transcription on this Mac. Pure: no network, no Speech framework, no UI.

import Foundation

/// Where an episode's transcript came from.
public enum EpisodeTranscriptSource: String, Codable, Sendable, Hashable, CaseIterable {
    /// Published by the show via `<podcast:transcript>`.
    case feed
    /// Transcribed locally on this Mac after the user clicked "Transcribe on this Mac".
    case local

    public var label: String {
        switch self {
        case .feed: "From the feed"
        case .local: "Transcribed on this Mac (may contain errors)"
        }
    }
}

/// One timestamped line or cue in a podcast transcript.
public struct EpisodeTranscriptSegment: Codable, Sendable, Hashable {
    /// Seconds from the start of the episode.
    public var start: TimeInterval
    /// End time in seconds, when known.
    public var end: TimeInterval?
    /// Spoken text for this segment.
    public var text: String
    /// Optional speaker name (e.g. from WebVTT `<v Name>` or Podcasting 2.0 JSON).
    public var speaker: String?

    public init(start: TimeInterval, end: TimeInterval? = nil, text: String, speaker: String? = nil) {
        let clampedStart = max(0, start.isFinite ? start : 0)
        self.start = clampedStart
        self.end = end.flatMap { $0.isFinite && $0 >= clampedStart ? $0 : nil }
        self.text = text
        self.speaker = speaker?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
    }
}

/// A parsed or transcribed podcast episode transcript.
public struct EpisodeTranscript: Codable, Sendable, Hashable {
    public var segments: [EpisodeTranscriptSegment]
    public var source: EpisodeTranscriptSource
    public var language: String?

    public init(segments: [EpisodeTranscriptSegment], source: EpisodeTranscriptSource, language: String? = nil) {
        self.segments = segments
        self.source = source
        self.language = language?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
    }

    public var isEmpty: Bool { segments.isEmpty }

    /// The segment playing at `time`: the last one starting at or before `time`.
    public func segmentIndex(at time: TimeInterval) -> Int? {
        guard let first = segments.first, time >= first.start else { return nil }
        return segments.lastIndex { $0.start <= time }
    }

    /// Encoded JSON for SQLite storage.
    public var json: String {
        let enc = JSONEncoder()
        enc.outputFormatting = .sortedKeys
        return (try? enc.encode(self)).map { String(decoding: $0, as: UTF8.self) } ?? ""
    }

    public static func decode(_ json: String?) -> EpisodeTranscript? {
        guard let json, !json.isEmpty else { return nil }
        return try? JSONDecoder().decode(EpisodeTranscript.self, from: Data(json.utf8))
    }
}

// MARK: - Feed transcript parser

public enum PodcastTranscriptParser {
    /// Safety cap for malformed or gigantic transcript files.
    public static let maxSegments = 5_000

    /// Orders `<podcast:transcript>` links by usefulness: timed formats (VTT, SRT, JSON) before plain text / HTML.
    public static func preferredLinks(_ links: [EpisodeTranscriptLink]) -> [EpisodeTranscriptLink] {
        let valid = links.filter { EpisodeMedia.webURL($0.url) != nil }
        return valid.enumerated().sorted { a, b in
            let pa = formatPriority(mimeType: a.element.type, url: URL(string: a.element.url))
            let pb = formatPriority(mimeType: b.element.type, url: URL(string: b.element.url))
            return pa != pb ? pa < pb : a.offset < b.offset
        }.map(\.element)
    }

    private static func formatPriority(mimeType: String, url: URL?) -> Int {
        let t = mimeType.lowercased()
        let ext = url?.pathExtension.lowercased() ?? ""
        if t.contains("vtt") || ext == "vtt" { return 0 }
        if t.contains("srt") || t.contains("subrip") || ext == "srt" { return 1 }
        if t.contains("json") || ext == "json" { return 2 }
        if t.contains("plain") || ext == "txt" { return 3 }
        if t.contains("html") || ext == "html" || ext == "htm" { return 4 }
        return 5
    }

    /// Parses raw bytes from a `<podcast:transcript>` link into an `EpisodeTranscript`.
    public static func parse(data: Data, mimeType: String?, url: URL? = nil, language: String? = nil) -> EpisodeTranscript? {
        guard !data.isEmpty else { return nil }
        let type = (mimeType ?? "").lowercased()
        let ext = url?.pathExtension.lowercased() ?? ""
        let text = String(decoding: data, as: UTF8.self)
            .replacingOccurrences(of: "\u{FEFF}", with: "") // strip UTF-8 BOM
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }

        let segments: [EpisodeTranscriptSegment]
        if type.contains("json") || ext == "json" || trimmed.hasPrefix("{") || trimmed.hasPrefix("[") {
            let parsed = parseJSON(data)
            segments = parsed.isEmpty ? parsePlainOrHTML(trimmed, isHTML: false) : parsed
        } else if type.contains("vtt") || ext == "vtt" || trimmed.hasPrefix("WEBVTT") {
            segments = parseWebVTT(trimmed)
        } else if type.contains("srt") || type.contains("subrip") || ext == "srt" || looksLikeSRT(trimmed) {
            segments = parseSRT(trimmed)
        } else if type.contains("html") || ext == "html" || ext == "htm" || looksLikeHTML(trimmed) {
            segments = parsePlainOrHTML(trimmed, isHTML: true)
        } else {
            segments = parsePlainOrHTML(trimmed, isHTML: false)
        }
        guard !segments.isEmpty else { return nil }
        return EpisodeTranscript(segments: Array(segments.prefix(maxSegments)), source: .feed, language: language)
    }

    // MARK: WebVTT

    public static func parseWebVTT(_ input: String) -> [EpisodeTranscriptSegment] {
        let blocks = input.components(separatedBy: "\n\n")
        var out: [EpisodeTranscriptSegment] = []
        for rawBlock in blocks {
            let lines = rawBlock.split(separator: "\n", omittingEmptySubsequences: false).map { String($0) }
            guard let arrowIdx = lines.firstIndex(where: { $0.contains("-->") }) else { continue }
            let timing = lines[arrowIdx]
            guard let (start, end) = parseCueTiming(timing) else { continue }
            let bodyLines = lines[(arrowIdx + 1)...].map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
            guard !bodyLines.isEmpty else { continue }
            let joined = bodyLines.joined(separator: " ")
            let (speaker, cleaned) = extractVTTSpeakerAndText(joined)
            guard !cleaned.isEmpty else { continue }
            out.append(EpisodeTranscriptSegment(start: start, end: end, text: cleaned, speaker: speaker))
            if out.count >= maxSegments { break }
        }
        return tidy(out)
    }

    // MARK: SRT

    public static func parseSRT(_ input: String) -> [EpisodeTranscriptSegment] {
        let blocks = input.components(separatedBy: "\n\n")
        var out: [EpisodeTranscriptSegment] = []
        for rawBlock in blocks {
            let lines = rawBlock.split(separator: "\n", omittingEmptySubsequences: false).map { String($0) }
            guard let arrowIdx = lines.firstIndex(where: { $0.contains("-->") }) else { continue }
            guard let (start, end) = parseCueTiming(lines[arrowIdx]) else { continue }
            let bodyLines = lines[(arrowIdx + 1)...].map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
            guard !bodyLines.isEmpty else { continue }
            let cleaned = stripTagsAndDecodeEntities(bodyLines.joined(separator: " "))
            guard !cleaned.isEmpty else { continue }
            let (speaker, text) = splitLeadingSpeaker(cleaned)
            out.append(EpisodeTranscriptSegment(start: start, end: end, text: text, speaker: speaker))
            if out.count >= maxSegments { break }
        }
        return tidy(out)
    }

    // MARK: Podcasting 2.0 JSON

    /// Parses Podcasting 2.0 JSON transcripts (`{"segments": [{"startTime": 1.2, "endTime": 4.5, "body": "...", "speaker": "..."}]}`)
    /// as well as common `start`/`end`/`text` variants.
    public static func parseJSON(_ data: Data) -> [EpisodeTranscriptSegment] {
        guard let raw = try? JSONSerialization.jsonObject(with: data) else { return [] }
        let items: [[String: Any]]
        if let dict = raw as? [String: Any], let segs = dict["segments"] as? [[String: Any]] {
            items = segs
        } else if let arr = raw as? [[String: Any]] {
            items = arr
        } else {
            return []
        }
        var out: [EpisodeTranscriptSegment] = []
        out.reserveCapacity(min(items.count, maxSegments))
        for item in items {
            let start = numberValue(item["startTime"]) ?? numberValue(item["start"])
                ?? (item["startTime"] as? String).flatMap(parseTimestamp)
                ?? (item["start"] as? String).flatMap(parseTimestamp)
            guard let start, start.isFinite, start >= 0 else { continue }
            let end = numberValue(item["endTime"]) ?? numberValue(item["end"])
                ?? (item["endTime"] as? String).flatMap(parseTimestamp)
                ?? (item["end"] as? String).flatMap(parseTimestamp)
            let rawText = (item["body"] as? String) ?? (item["text"] as? String) ?? ""
            let cleaned = stripTagsAndDecodeEntities(rawText)
            guard !cleaned.isEmpty else { continue }
            let speaker = (item["speaker"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
            out.append(EpisodeTranscriptSegment(start: start, end: end, text: cleaned, speaker: speaker))
            if out.count >= maxSegments { break }
        }
        return tidy(out)
    }

    // MARK: Plain text & HTML

    public static func parsePlainOrHTML(_ input: String, isHTML: Bool) -> [EpisodeTranscriptSegment] {
        let prepared: String
        if isHTML {
            let withBreaks = input
                .replacingOccurrences(of: #"(?i)</?(?:p|div|br|li|tr|h[1-6]|blockquote)\b[^>]*>"#, with: "\n", options: .regularExpression)
            prepared = stripTagsAndDecodeEntities(withBreaks, preserveNewlines: true)
        } else {
            prepared = input
        }
        let lines = prepared
            .components(separatedBy: "\n")
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }
        var out: [EpisodeTranscriptSegment] = []
        var lastTime: TimeInterval = 0
        for line in lines {
            if let (ts, rest) = extractLeadingTimestamp(line) {
                lastTime = ts
                let (speaker, text) = splitLeadingSpeaker(rest)
                if !text.isEmpty {
                    out.append(EpisodeTranscriptSegment(start: ts, text: text, speaker: speaker))
                }
            } else {
                let (speaker, text) = splitLeadingSpeaker(line)
                if !text.isEmpty {
                    out.append(EpisodeTranscriptSegment(start: lastTime, text: text, speaker: speaker))
                }
            }
            if out.count >= maxSegments { break }
        }
        return out
    }

    // MARK: Timing & text helpers

    /// Parses `00:01:02.500` / `00:01:02,500` / `01:02.5` / `01:02` into seconds.
    public static func parseTimestamp(_ raw: String) -> TimeInterval? {
        let cleaned = raw.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: ",", with: ".")
        guard !cleaned.isEmpty else { return nil }
        let parts = cleaned.split(separator: ":", omittingEmptySubsequences: false)
        guard (2...3).contains(parts.count) else { return nil }
        var total = 0.0
        for (idx, part) in parts.enumerated() {
            guard let v = Double(part), v >= 0, v.isFinite else { return nil }
            if idx < parts.count - 1, v != v.rounded() { return nil }
            total = total * 60 + v
        }
        return total.isFinite ? total : nil
    }

    private static func parseCueTiming(_ line: String) -> (TimeInterval, TimeInterval?)? {
        let parts = line.components(separatedBy: "-->")
        guard parts.count >= 2 else { return nil }
        let startRaw = parts[0].trimmingCharacters(in: .whitespaces)
        let endRaw = parts[1].trimmingCharacters(in: .whitespaces).split(whereSeparator: \.isWhitespace).first.map(String.init) ?? ""
        guard let start = parseTimestamp(startRaw) else { return nil }
        let end = parseTimestamp(endRaw)
        return (start, end)
    }

    private static func extractVTTSpeakerAndText(_ raw: String) -> (String?, String) {
        var speaker: String?
        if let m = raw.range(of: #"<v(?:\.[^>\s]+)?\s+([^>]+)>"#, options: .regularExpression) {
            let tag = String(raw[m])
            if let space = tag.firstIndex(where: \.isWhitespace) {
                let name = tag[tag.index(after: space)...].dropLast().trimmingCharacters(in: .whitespacesAndNewlines)
                if !name.isEmpty { speaker = name }
            }
        }
        let cleaned = stripTagsAndDecodeEntities(raw)
        if speaker == nil {
            return splitLeadingSpeaker(cleaned)
        }
        return (speaker, cleaned)
    }

    private static func splitLeadingSpeaker(_ text: String) -> (String?, String) {
        // Match short speaker labels like "Alice:" or "Dr. Smith:" (max 36 chars, no digits/colons).
        guard let colon = text.firstIndex(of: ":") else { return (nil, text) }
        let prefix = text[..<colon].trimmingCharacters(in: .whitespaces)
        let rest = text[text.index(after: colon)...].trimmingCharacters(in: .whitespaces)
        guard !prefix.isEmpty, !rest.isEmpty, prefix.count <= 36,
              prefix.allSatisfy({ $0.isLetter || $0 == " " || $0 == "." || $0 == "-" || $0 == "'" }),
              prefix.split(separator: " ").count <= 4 else {
            return (nil, text)
        }
        return (prefix, rest)
    }

    private static func extractLeadingTimestamp(_ line: String) -> (TimeInterval, String)? {
        guard let re = try? NSRegularExpression(pattern: #"^[\[\(]?((?:\d{1,2}:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?)[\]\)]?[ \t]*(?:[-–—|][ \t]*)?(.+)$"#) else {
            return nil
        }
        let ns = line as NSString
        guard let m = re.firstMatch(in: line, range: NSRange(location: 0, length: ns.length)),
              let ts = parseTimestamp(ns.substring(with: m.range(at: 1))) else { return nil }
        let rest = ns.substring(with: m.range(at: 2)).trimmingCharacters(in: .whitespaces)
        return (ts, rest)
    }

    private static func looksLikeSRT(_ text: String) -> Bool {
        text.contains("-->")
    }

    private static func looksLikeHTML(_ text: String) -> Bool {
        let lower = text.prefix(256).lowercased()
        return lower.contains("<html") || lower.contains("<body") || lower.contains("<p>") || lower.contains("<div")
    }

    private static func numberValue(_ value: Any?) -> Double? {
        if let n = value as? NSNumber { return n.doubleValue }
        if let s = value as? String { return Double(s) }
        return nil
    }

    private static func stripTagsAndDecodeEntities(_ raw: String, preserveNewlines: Bool = false) -> String {
        let noTags = raw.replacingOccurrences(of: #"<[^>]+>"#, with: "", options: .regularExpression)
        let decoded = noTags
            .replacingOccurrences(of: "&amp;", with: "&")
            .replacingOccurrences(of: "&lt;", with: "<")
            .replacingOccurrences(of: "&gt;", with: ">")
            .replacingOccurrences(of: "&quot;", with: "\"")
            .replacingOccurrences(of: "&#39;", with: "'")
            .replacingOccurrences(of: "&apos;", with: "'")
            .replacingOccurrences(of: "&nbsp;", with: " ")
        if preserveNewlines {
            return decoded
                .components(separatedBy: "\n")
                .map { $0.split(whereSeparator: \.isWhitespace).joined(separator: " ") }
                .joined(separator: "\n")
                .trimmingCharacters(in: .whitespacesAndNewlines)
        }
        return decoded.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    private static func tidy(_ segments: [EpisodeTranscriptSegment]) -> [EpisodeTranscriptSegment] {
        segments.sorted { $0.start < $1.start }
    }
}

// MARK: - Prompt & timestamp helpers for Summarise and Ask

public enum PodcastTranscriptPrompt {
    /// Formats a transcript into timestamped paragraphs (`[12:34] Speaker: ...`), grouping consecutive segments
    /// within `groupInterval` seconds unless the speaker changes.
    public static func formattedTranscript(_ transcript: EpisodeTranscript, groupInterval: TimeInterval = 30,
                                           maxChars: Int? = nil) -> String {
        guard !transcript.segments.isEmpty else { return "" }
        var blocks: [String] = []
        var blockStart: TimeInterval = transcript.segments[0].start
        var blockSpeaker: String? = transcript.segments[0].speaker
        var parts: [String] = []

        func flush() {
            guard !parts.isEmpty else { return }
            let stamp = "[\(PodcastTime.clock(blockStart))]"
            let body = parts.joined(separator: " ")
            if let speaker = blockSpeaker, !speaker.isEmpty {
                blocks.append("\(stamp) \(speaker): \(body)")
            } else {
                blocks.append("\(stamp) \(body)")
            }
            parts.removeAll(keepingCapacity: true)
        }

        for seg in transcript.segments {
            let speakerChanged = seg.speaker != blockSpeaker && (seg.speaker != nil || blockSpeaker != nil)
            let intervalExceeded = !parts.isEmpty && (seg.start - blockStart) >= groupInterval
            if speakerChanged || intervalExceeded {
                flush()
                blockStart = seg.start
                blockSpeaker = seg.speaker
            }
            let cleaned = seg.text.trimmingCharacters(in: .whitespacesAndNewlines)
            if !cleaned.isEmpty { parts.append(cleaned) }
        }
        flush()

        let joined = blocks.joined(separator: "\n\n")
        guard let maxChars, joined.count > maxChars else { return joined }
        return String(joined.prefix(maxChars))
    }

    /// Builds the input text for FOCUS-style `DeepSummary` on a podcast episode.
    /// Uses chapters (when present), show notes, and the full timestamped transcript when available.
    public static func summaryText(transcript: EpisodeTranscript?, notes: String, chapters: [EpisodeChapter]) -> String {
        var sections: [String] = []
        if !chapters.isEmpty {
            let lines = chapters.map { "- [\(PodcastTime.clock($0.start))] \($0.title)" }.joined(separator: "\n")
            sections.append("# Chapters\n\n\(lines)")
        }
        let cleanNotes = notes.trimmingCharacters(in: .whitespacesAndNewlines)
        if !cleanNotes.isEmpty {
            sections.append("# Show notes\n\n\(cleanNotes)")
        }
        if let transcript, !transcript.isEmpty {
            let heading = transcript.source == .local
                ? "# Episode transcript (transcribed on this Mac; may contain errors)"
                : "# Episode transcript (from the feed)"
            sections.append("\(heading)\n\n\(formattedTranscript(transcript))")
        }
        return sections.joined(separator: "\n\n")
    }

    /// Plain provenance line shown at the top of the Summary panel.
    public static func summaryNote(for transcript: EpisodeTranscript?) -> String {
        guard let transcript, !transcript.isEmpty else {
            return "No transcript yet — this summary is from the show notes only. Use 'Transcribe on this Mac' on the episode page for a full-episode summary."
        }
        switch transcript.source {
        case .feed:
            return "From the feed's transcript. Timestamps like [14:20] jump to that moment."
        case .local:
            return "From a transcript made on this Mac (may contain errors). Timestamps like [14:20] jump to that moment."
        }
    }

    /// Cache variant key for `DeepSummaryPrompt.version(guidance:variant:)`, keeping notes-only and transcript summaries separate.
    public static func summaryVariant(for transcript: EpisodeTranscript?) -> String {
        guard let transcript, !transcript.isEmpty else { return "podcast-notes" }
        return "podcast-transcript-\(transcript.source.rawValue)"
    }

    /// Builds the text passed into `ItemAskSource.text` for a podcast episode.
    public static func askText(transcript: EpisodeTranscript?, notes: String, chapters: [EpisodeChapter]) -> String {
        var sections: [String] = []
        if !chapters.isEmpty {
            let lines = chapters.map { "- [\(PodcastTime.clock($0.start))] \($0.title)" }.joined(separator: "\n")
            sections.append("Chapters:\n\(lines)")
        }
        let cleanNotes = notes.trimmingCharacters(in: .whitespacesAndNewlines)
        if !cleanNotes.isEmpty {
            sections.append("Show notes:\n\(cleanNotes)")
        }
        if let transcript, !transcript.isEmpty {
            sections.append("Transcript:\n\(formattedTranscript(transcript))")
        }
        return sections.joined(separator: "\n\n")
    }

    public static func askTextLabel(for transcript: EpisodeTranscript?) -> String {
        guard let transcript, !transcript.isEmpty else {
            return "Episode notes, written by the show (no transcript)"
        }
        switch transcript.source {
        case .feed:
            return "Episode transcript, from the feed (may contain errors), and show notes"
        case .local:
            return "Episode transcript, transcribed on this Mac (may contain errors), and show notes"
        }
    }

    public static func askGuidance(for transcript: EpisodeTranscript?) -> String {
        guard let transcript, !transcript.isEmpty else {
            return "This item is a podcast episode. You have only its show notes, not what is said in it (no transcript yet). Lead your answer with 'Going by the show notes only,' and when asked about more than the notes say, answer that the notes don't say and that the reader can use 'Transcribe on this Mac' on the episode page for full-episode answers."
        }
        let provenance = transcript.source == .local
            ? "The transcript was made on this Mac and may contain recognition errors, especially in names."
            : "The transcript comes from the podcast feed and may contain minor errors."
        return "This item is a podcast episode with its transcript and show notes. \(provenance) Answer from the transcript and notes only; if neither mentions something, say so. When referring to a moment in the episode, include its timestamp in square brackets like [14:20] from the transcript."
    }

    /// Finds `[MM:SS]` or `[H:MM:SS]` timestamp references in a summary or Ask answer.
    public static func timestampMatches(in text: String) -> [(range: Range<String.Index>, seconds: TimeInterval, label: String)] {
        guard text.contains("["), text.contains(":"),
              let re = try? NSRegularExpression(pattern: #"\[((?:\d{1,2}:)?\d{1,2}:\d{2})\]"#) else {
            return []
        }
        let ns = text as NSString
        var out: [(Range<String.Index>, TimeInterval, String)] = []
        for match in re.matches(in: text, range: NSRange(location: 0, length: ns.length)) {
            let inner = ns.substring(with: match.range(at: 1))
            guard let seconds = PodcastTranscriptParser.parseTimestamp(inner),
                  let range = Range(match.range, in: text) else { continue }
            out.append((range, seconds, inner))
        }
        return out
    }
}

private extension String {
    var nilIfEmpty: String? { isEmpty ? nil : self }
}
