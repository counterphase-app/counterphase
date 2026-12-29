// GLiNER2 classification input, as `gliner2_mlx.Preprocessor` (after gliner2 2.0.0 `SchemaTransformer`) builds it:
// every task as `( [P] task ( [L] label … ) )`, tasks joined by [SEP_STRUCT], then [SEP_TEXT] and the lower-cased words.

import Foundation

struct GLiNERTask: Sendable, Hashable {
    var name: String
    var labels: [String]
}

struct GLiNEREncodedInput: Sendable, Equatable {
    var ids: [Int]
    /// Per task, the positions of its [L] markers in `ids`, one per label.
    var labelPositions: [[Int]]
}

enum GLiNERPreprocessor {
    /// The whitespace word splitter. Python's `\w` (letters, numbers, underscore) is spelled out because ICU's `\w`
    /// also matches combining marks.
    private static let wordPattern = try! NSRegularExpression(
        pattern: #"(?:https?://[^\s]+|www\.[^\s]+)|[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}|@[a-z0-9_]+|[\p{L}\p{N}_]+(?:[-_][\p{L}\p{N}_]+)*|\S"#,
        options: [.caseInsensitive])

    static func words(_ text: String) -> [String] {
        let ns = text as NSString
        return wordPattern.matches(in: text, range: NSRange(location: 0, length: ns.length)).map {
            ns.substring(with: $0.range).lowercased()
        }
    }

    /// The text the prototype's GLiNER run classifies (tools/nc/eval/gliner_run.py).
    static func text(from: String, subject: String, body: String) -> String {
        "From: \(from)\nSubject: \(subject)\n\n\(body)"
    }

    static func encode(_ text: String, tasks: [GLiNERTask], tokenizer: GLiNERTokenizer) -> GLiNEREncodedInput {
        var text = text
        if text.isEmpty { text = "." } else if !(text.hasSuffix(".") || text.hasSuffix("!") || text.hasSuffix("?")) { text += "." }

        var cache: [String: [Int]] = [:]
        func tokens(_ s: String) -> [Int] {
            if let hit = cache[s] { return hit }
            let ids = tokenizer.encode(s)
            cache[s] = ids
            return ids
        }

        var ids: [Int] = []
        var labelPositions: [[Int]] = []
        for (index, task) in tasks.enumerated() {
            if index > 0 { ids += tokens("[SEP_STRUCT]") }
            ids += tokens("(")
            ids += tokens("[P]")
            ids += tokens(task.name)
            ids += tokens("(")
            var positions: [Int] = []
            for label in task.labels {
                positions.append(ids.count)
                ids += tokens("[L]")
                ids += tokens(label)
            }
            ids += tokens(")")
            ids += tokens(")")
            labelPositions.append(positions)
        }
        ids += tokens("[SEP_TEXT]")
        for word in words(text) { ids += tokens(word) }
        return GLiNEREncodedInput(ids: ids, labelPositions: labelPositions)
    }
}
