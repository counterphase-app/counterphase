import Foundation
import CounterphaseMail

/// Video-led content in an article feed, detected locally from the stored body.
enum FeedArticleVideo: Sendable, Hashable {
    case youtube(String)
    case vimeo(String)
    case multiple

    private static let wordLimit = 150
    private static let bareLink = try! NSRegularExpression(pattern: #"(?i)\bhttps?://[^\s<>()\[\]"']+"#)
    private static let trailingPunctuation = CharacterSet(charactersIn: ".,;:!?")

    static func detect(text: String, html: String?) -> Self? {
        let hasBareLink = ["youtu", "vimeo"].contains { text.range(of: $0, options: .caseInsensitive) != nil }
        guard html != nil || hasBareLink else { return nil }
        var videos: Set<Self> = []
        var body = text
        if hasBareLink {
            var start = text.startIndex
            body = ""
            for match in bareLink.matches(in: text, range: NSRange(text.startIndex..., in: text)) {
                guard let range = Range(match.range, in: text),
                      let video = parse(text[range].trimmingCharacters(in: trailingPunctuation)) else { continue }
                videos.insert(video)
                body += text[start..<range.lowerBound] + " "
                start = range.upperBound
            }
            body += text[start...]
        }
        guard ReadingTime.words(in: body) < wordLimit else { return nil }
        if let html {
            videos.formUnion(ArticleExtract.videoLinkCandidates(in: html).compactMap(parse))
        }
        return videos.count > 1 ? .multiple : videos.first
    }

    private static func parse(_ raw: String) -> Self? {
        let address = FeedParser.decodeEntities(raw).trimmed
        guard let url = URL(string: address.hasPrefix("//") ? "https:" + address : address),
              let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http" else { return nil }
        if let video = FeedVideo.parse(url) { return .youtube(video.id) }
        let parts = url.path(percentEncoded: false).split(separator: "/")
        let id: Substring?
        switch url.host(percentEncoded: false)?.lowercased() {
        case "vimeo.com", "www.vimeo.com", "m.vimeo.com": id = parts.first
        case "player.vimeo.com" where parts.first == "video": id = parts.dropFirst().first
        default: return nil
        }
        guard let id, !id.isEmpty, id.utf8.allSatisfy({ (48...57).contains($0) }) else { return nil }
        return .vimeo(String(id))
    }
}
