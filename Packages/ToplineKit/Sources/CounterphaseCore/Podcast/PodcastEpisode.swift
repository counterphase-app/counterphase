// Podcast player, slice 1 (docs/proposals/2026-12-07-podcast-player-fable.md §1, §3, §5): what a feed says about one
// episode's audio, kept with the feed item (`feed_item.episode`) and copied into a saved item (`saved_item.episode`)
// so the Reading list can play it once the feed drops the episode. Pure: no network, no AVFoundation.
//
// Chapters come from four sources, in this order (§3): `<podcast:chapters>` JSON (fetched when the episode is opened
// or played, never at feed refresh), Podlove Simple Chapters (`psc:chapters`, inline in the feed, so kept here),
// chapters inside the file (read by AVFoundation once the stream opens) and timestamps in the show notes.

import Foundation

/// The audio and its companions for one episode, as the feed gives them.
public struct EpisodeMedia: Codable, Sendable, Hashable {
    /// The enclosure's address (http or https; the player tries https first).
    public var audio: String
    /// The enclosure's MIME type ("audio/mpeg"), when given.
    public var type: String?
    /// The enclosure's size in bytes, when given and above zero.
    public var length: Int64?
    /// `<podcast:chapters url>`: a JSON chapters file (Podcasting 2.0).
    public var chapters: String?
    /// `<podcast:transcript>` links, in feed order.
    public var transcripts: [EpisodeTranscriptLink]
    /// Podlove Simple Chapters given inline in the feed.
    public var psc: [EpisodeChapter]

    public init(audio: String, type: String? = nil, length: Int64? = nil, chapters: String? = nil,
                transcripts: [EpisodeTranscriptLink] = [], psc: [EpisodeChapter] = []) {
        self.audio = audio; self.type = type; self.length = length; self.chapters = chapters
        self.transcripts = transcripts; self.psc = psc
    }

    enum CodingKeys: String, CodingKey { case audio, type, length, chapters, transcripts, psc }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        audio = try c.decode(String.self, forKey: .audio)
        type = try c.decodeIfPresent(String.self, forKey: .type)
        length = try c.decodeIfPresent(Int64.self, forKey: .length)
        chapters = try c.decodeIfPresent(String.self, forKey: .chapters)
        transcripts = try c.decodeIfPresent([EpisodeTranscriptLink].self, forKey: .transcripts) ?? []
        psc = try c.decodeIfPresent([EpisodeChapter].self, forKey: .psc) ?? []
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(audio, forKey: .audio)
        try c.encodeIfPresent(type, forKey: .type)
        try c.encodeIfPresent(length, forKey: .length)
        try c.encodeIfPresent(chapters, forKey: .chapters)
        if !transcripts.isEmpty { try c.encode(transcripts, forKey: .transcripts) }
        if !psc.isEmpty { try c.encode(psc, forKey: .psc) }
    }

    /// The address AVPlayer is given first: https, even when the feed wrote http (§5 Privacy). Rejects private/local hosts.
    public var playURL: URL? {
        guard var c = URLComponents(string: audio), let scheme = c.scheme?.lowercased(), ["http", "https"].contains(scheme),
              let host = c.host, Self.isPublicHost(host) else { return nil }
        c.scheme = "https"
        return c.url
    }

    /// The feed's own address, used only when https fails and the show serves http alone. Rejects private/local hosts.
    public var plainURL: URL? {
        guard let u = URL(string: audio), u.scheme?.lowercased() == "http",
              let host = u.host(), Self.isPublicHost(host) else { return nil }
        return u
    }

    /// The feed wrote an http address: if the https try fails, the episode plays unencrypted ("Not encrypted").
    public var isPlainHTTP: Bool { plainURL != nil }

    /// The chapters file's address, http(s) public hosts only.
    public var chaptersURL: URL? { chapters.flatMap(EpisodeMedia.webURL) }

    public static func webURL(_ s: String) -> URL? {
        guard let u = URL(string: s), ["http", "https"].contains(u.scheme?.lowercased() ?? ""),
              let host = u.host(), isPublicHost(host) else { return nil }
        return u
    }

    /// Rejects loopback, link-local, RFC1918 private IPs, and `.local`/`.internal` hostnames so untrusted podcast feeds
    /// cannot probe services on this Mac or the local network.
    public static func isPublicHost(_ rawHost: String) -> Bool {
        var h = rawHost.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if h.hasPrefix("[") && h.hasSuffix("]") { h = String(h.dropFirst().dropLast()) }
        if h.hasSuffix(".") { h = String(h.dropLast()) }
        guard !h.isEmpty else { return false }
        if h == "localhost" || h.hasSuffix(".localhost") || h.hasSuffix(".local") || h.hasSuffix(".internal") { return false }
        if h == "::1" || h == "::" || h.hasPrefix("fe80:") || h.hasPrefix("fc") && h.contains(":") || h.hasPrefix("fd") && h.contains(":") { return false }
        if h.hasPrefix("::ffff:") { return isPublicHost(String(h.dropFirst(7))) }
        let parts = h.split(separator: ".").compactMap { Int($0) }
        if parts.count == 4, parts.allSatisfy({ (0...255).contains($0) }) {
            let (a, b) = (parts[0], parts[1])
            if a == 0 || a == 10 || a == 127 { return false }
            if a == 169 && b == 254 { return false }
            if a == 172 && (16...31).contains(b) { return false }
            if a == 192 && b == 168 { return false }
            if a == 100 && (64...127).contains(b) { return false } // CGNAT / Tailscale
        }
        return true
    }

    // MARK: Stored form

    public var json: String {
        let enc = JSONEncoder()
        enc.outputFormatting = .sortedKeys
        return (try? enc.encode(self)).map { String(decoding: $0, as: UTF8.self) } ?? ""
    }

    public static func decode(_ json: String?) -> EpisodeMedia? {
        guard let json, !json.isEmpty else { return nil }
        return try? JSONDecoder().decode(EpisodeMedia.self, from: Data(json.utf8))
    }

    // MARK: Enclosures

    /// An enclosure the player can stream: an audio type, or no type and an audio file name. Video enclosures are not
    /// played in 0.1.1.
    public static func isAudio(url: String, type: String?) -> Bool {
        let t = (type ?? "").lowercased().trimmingCharacters(in: .whitespaces)
        if t.hasPrefix("audio/") { return true }
        if !t.isEmpty, t != "application/octet-stream" { return false }
        let path = URL(string: url)?.path.lowercased() ?? ""
        return ["mp3", "m4a", "aac", "mp4a", "ogg", "oga", "opus", "wav", "flac"].contains { path.hasSuffix("." + $0) }
    }
}

/// One `<podcast:transcript>` link.
public struct EpisodeTranscriptLink: Codable, Sendable, Hashable {
    public var url: String
    public var type: String
    public var language: String?
    public var rel: String?
    public init(url: String, type: String, language: String? = nil, rel: String? = nil) {
        self.url = url; self.type = type; self.language = language; self.rel = rel
    }
}

/// One chapter, whatever its source.
public struct EpisodeChapter: Codable, Sendable, Hashable {
    /// Seconds from the start.
    public var start: Double
    public var title: String
    /// A chapter picture, http(s).
    public var image: String?
    /// A link the chapter names.
    public var url: String?

    public init(start: Double, title: String, image: String? = nil, url: String? = nil) {
        self.start = start; self.title = title; self.image = image; self.url = url
    }
}

/// Where an episode's chapters came from (§3), in the order they are tried.
public enum ChapterSource: String, Codable, Sendable, Hashable, CaseIterable {
    case podcastJSON, podlove, file, notes
}

// MARK: - Chapters

public enum PodcastChapters {
    /// The most chapters ever shown (a malformed file can list thousands).
    public static let maxCount = 200

    /// `<podcast:chapters>` JSON (https://github.com/Podcastindex-org/podcast-namespace, chapters 1.2): entries with a
    /// `startTime` and a title; `toc: false` ones are hidden. Sorted, de-duplicated by start.
    public static func json(_ data: Data) -> [EpisodeChapter] {
        guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let list = root["chapters"] as? [[String: Any]] else { return [] }
        let chapters: [EpisodeChapter] = list.compactMap { c in
            if (c["toc"] as? Bool) == false { return nil }
            let start: Double? = (c["startTime"] as? NSNumber)?.doubleValue ?? (c["startTime"] as? String).flatMap(Double.init)
            guard let start, start.isFinite, start >= 0 else { return nil }
            let title = ((c["title"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            guard !title.isEmpty else { return nil }
            return EpisodeChapter(start: start, title: String(title.prefix(200)),
                                  image: (c["img"] as? String).flatMap(EpisodeMedia.webURL)?.absoluteString,
                                  url: (c["url"] as? String).flatMap(EpisodeMedia.webURL)?.absoluteString)
        }
        return tidy(chapters)
    }

    /// Podlove's `start` ("01:02:03.500", "62:03", "3723"): seconds, or nil.
    public static func pscTime(_ s: String?) -> Double? {
        guard let s = s?.trimmingCharacters(in: .whitespaces), !s.isEmpty else { return nil }
        let parts = s.split(separator: ":", omittingEmptySubsequences: false)
        guard (1...3).contains(parts.count) else { return nil }
        var total = 0.0
        for (i, p) in parts.enumerated() {
            guard let v = Double(p), v >= 0 else { return nil }
            if i < parts.count - 1, v != v.rounded() { return nil }
            total = total * 60 + v
        }
        return total.isFinite ? total : nil
    }

    /// Timestamps at the start of a line (or after a bullet) in the show notes: "12:40 The interview",
    /// "(01:02:03) Questions", "[4:20] – Gear". Needs at least two, rising, and the first within the first ten minutes,
    /// so a stray time in the text is not mistaken for a chapter list.
    public static func notes(_ text: String) -> [EpisodeChapter] {
        guard text.contains(":"),
              let re = try? NSRegularExpression(pattern: #"(?m)^[ \t]*(?:[-•*–][ \t]*)?[\(\[]?((?:\d{1,2}:)?\d{1,2}:\d{2})[\)\]]?[ \t]*(?:[-–—:|][ \t]*)?(\S[^\n]{0,160})"#)
        else { return [] }
        let ns = text as NSString
        var out: [EpisodeChapter] = []
        for m in re.matches(in: text, range: NSRange(location: 0, length: min(ns.length, 60_000))) {
            guard let t = pscTime(ns.substring(with: m.range(at: 1))) else { continue }
            let title = ns.substring(with: m.range(at: 2)).trimmingCharacters(in: .whitespacesAndNewlines)
            guard !title.isEmpty, title.contains(where: \.isLetter) else { continue }
            out.append(EpisodeChapter(start: t, title: String(title.prefix(200))))
        }
        guard out.count >= 2, out[0].start <= 600 else { return [] }
        for i in 1..<out.count where out[i].start <= out[i - 1].start { return [] }
        return out
    }

    /// Sorted by start, one chapter per start time, capped.
    public static func tidy(_ chapters: [EpisodeChapter]) -> [EpisodeChapter] {
        var seen = Set<Double>()
        return Array(chapters.sorted { $0.start < $1.start }.filter { seen.insert($0.start).inserted }.prefix(maxCount))
    }

    /// The first source that has any chapters, in §3's order.
    public static func pick(json: [EpisodeChapter], podlove: [EpisodeChapter], file: [EpisodeChapter],
                            notes: [EpisodeChapter]) -> (source: ChapterSource, chapters: [EpisodeChapter])? {
        for (source, list) in [(ChapterSource.podcastJSON, json), (.podlove, podlove), (.file, file), (.notes, notes)] {
            let t = tidy(list)
            if !t.isEmpty { return (source, t) }
        }
        return nil
    }

    /// The chapter playing at `time`: the last one starting at or before it.
    public static func index(at time: Double, in chapters: [EpisodeChapter]) -> Int? {
        guard let first = chapters.first, time >= first.start else { return nil }
        return chapters.lastIndex { $0.start <= time }
    }

    /// Each chapter's length in seconds (the last runs to `duration`, when known).
    public static func lengths(_ chapters: [EpisodeChapter], duration: Double?) -> [Double?] {
        chapters.indices.map { i in
            let end = i + 1 < chapters.count ? chapters[i + 1].start : duration
            return end.map { max(0, $0 - chapters[i].start) }
        }
    }
}

// MARK: - Times as text

public enum PodcastTime {
    /// "4:05", "1:02:03": a clock for scrubbers and chapter rows.
    public static func clock(_ seconds: Double) -> String {
        let s = Int(max(0, seconds.isFinite ? seconds : 0).rounded(.down))
        let h = s / 3600, m = (s % 3600) / 60, sec = s % 60
        return h > 0 ? String(format: "%d:%02d:%02d", h, m, sec) : String(format: "%d:%02d", m, sec)
    }

    /// "48 min", "1 h 5 min", "under a minute".
    public static func length(_ seconds: Double) -> String {
        let minutes = Int((max(0, seconds) / 60).rounded())
        if minutes < 1 { return "under a minute" }
        if minutes < 60 { return "\(minutes) min" }
        let h = minutes / 60, m = minutes % 60
        return m == 0 ? "\(h) h" : "\(h) h \(m) min"
    }

    /// "32 min left" (at least a minute).
    public static func left(_ seconds: Double) -> String {
        let minutes = max(1, Int((max(0, seconds) / 60).rounded()))
        if minutes < 60 { return "\(minutes) min left" }
        let h = minutes / 60, m = minutes % 60
        return m == 0 ? "\(h) h left" : "\(h) h \(m) min left"
    }
}
