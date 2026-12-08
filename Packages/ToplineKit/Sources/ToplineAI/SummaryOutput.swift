import Foundation
import ToplineCore

enum SummaryOutput {
    private struct Short: Decodable {
        let sentences: [String]
        let whyItMatters: String
    }

    private struct Full: Decodable {
        struct Term: Decodable {
            let term: String
            let definition: String
        }

        struct Point: Decodable {
            let point: String
            let quote: String
        }

        let orientation: String
        let terms: [Term]
        let keyPoints: [Point]
    }

    static func markdown(from response: String, style: SummaryEngine.Style, item: Item) throws -> String {
        let data = Data(response.utf8)
        let object = try HTTP.object(data)
        let decoder = JSONDecoder()
        var sections: [String]
        switch style {
        case .short:
            guard Set(object.keys) == ["sentences", "whyItMatters"] else { throw invalidOutput }
            let result = try decoder.decode(Short.self, from: data)
            guard (3...5).contains(result.sentences.count), result.sentences.allSatisfy(validLine),
                  validLine(result.whyItMatters) else { throw invalidOutput }
            sections = [result.sentences.map(escape).joined(separator: " "),
                        "**Why it matters**\n\n\(escape(result.whyItMatters))"]
        case .full:
            guard Set(object.keys) == ["orientation", "terms", "keyPoints"],
                  let terms = object["terms"] as? [[String: Any]],
                  terms.allSatisfy({ Set($0.keys) == ["term", "definition"] }),
                  let points = object["keyPoints"] as? [[String: Any]],
                  points.allSatisfy({ Set($0.keys) == ["point", "quote"] }) else { throw invalidOutput }
            let result = try decoder.decode(Full.self, from: data)
            guard validLine(result.orientation), result.terms.count <= 8,
                  result.terms.allSatisfy({ validLine($0.term) && validLine($0.definition) }),
                  (1...10).contains(result.keyPoints.count),
                  result.keyPoints.allSatisfy({ validLine($0.point) && validQuote($0.quote, in: item.body) })
            else { throw invalidOutput }

            sections = ["## Overview\n\n\(escape(result.orientation))"]
            if !result.terms.isEmpty {
                let definitions = result.terms.map { "- **\(escape($0.term))** — \(escape($0.definition))" }
                sections.append("## Terms\n\n" + definitions.joined(separator: "\n"))
            }
            let keyPoints = result.keyPoints.map { entry in
                let point = "- \(escape(entry.point))"
                return entry.quote.isEmpty ? point : point + "\n\n  > \(escape(entry.quote))"
            }
            sections.append("## Key points\n\n" + keyPoints.joined(separator: "\n\n"))
        }

        if let url = [item.webURL, item.deepLink].compactMap({ $0 }).first(where: {
            ["https", "http"].contains($0.scheme?.lowercased() ?? "") && $0.host() != nil
        }) {
            sections.append("[Original source](<\(url.absoluteString)>)")
        }
        return sections.joined(separator: "\n\n")
    }

    private static var invalidOutput: ModelError { .decoding("Invalid summary output") }

    private static func validLine(_ text: String) -> Bool {
        !text.trimmingCharacters(in: .whitespaces).isEmpty
            && text.rangeOfCharacter(from: .controlCharacters.union(.newlines)) == nil
    }

    private static func validQuote(_ quote: String, in source: String) -> Bool {
        quote.isEmpty || (quote.count <= 160 && validLine(quote)
                         && source.range(of: quote, options: .literal) != nil)
    }

    private static func escape(_ text: String) -> String {
        let markup: Set<Character> = ["\\", "*", "_", "`", "[", "]", "<", ">", "~", "|", "#", "&"]
        let trimmed = text.trimmingCharacters(in: .whitespaces)
        let escaped = trimmed.map { markup.contains($0) ? "\\\($0)" : String($0) }.joined()
        if let first = escaped.first, ["-", "+", "="].contains(first) { return "\\" + escaped }
        return escaped.replacingOccurrences(of: #"^(\d+)([.)])(?=\s|$)"#,
                                            with: "$1\\\\$2", options: .regularExpression)
    }
}
