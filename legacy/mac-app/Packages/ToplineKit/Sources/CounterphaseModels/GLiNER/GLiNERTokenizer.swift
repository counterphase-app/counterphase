// The DeBERTa-v3 SentencePiece tokenizer as exported to `tokenizer.json`, reimplemented so the classifier needs no
// tokenizer dependency. It mirrors Hugging Face `tokenizers` 0.23 for this export only: added tokens split out first,
// then Replace(`\s{2,}|[\n\r\t]` → " ") → NFC → strip right → Metaspace(▁, prepend always, split) → Unigram Viterbi
// with unknown pieces fused. Parity with the Python tokenizer is checked on synthetic text in the tests.

import Foundation

struct GLiNERTokenizer: Sendable {
    enum LoadError: Error, Equatable { case notUnigram, malformed(String) }

    private let pieceIDs: [String: Int]
    private let scores: [Double]
    private let maxPieceLength: Int
    private let unkID: Int
    private let unkScore: Double
    /// Added tokens (`[P]`, `[L]`, `[SEP_TEXT]`, …), matched on raw text before normalisation, longest first.
    let addedTokens: [String: Int]
    private let addedByLength: [String]

    init(contentsOf url: URL) throws {
        try self.init(data: Data(contentsOf: url))
    }

    init(data: Data) throws {
        guard let root = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let model = root["model"] as? [String: Any] else { throw LoadError.malformed("no model") }
        guard model["type"] as? String == "Unigram" else { throw LoadError.notUnigram }
        guard let vocab = model["vocab"] as? [[Any]], let unk = model["unk_id"] as? Int else {
            throw LoadError.malformed("no vocab or unk_id")
        }
        var ids: [String: Int] = [:]
        ids.reserveCapacity(vocab.count)
        var scores: [Double] = []
        scores.reserveCapacity(vocab.count)
        var longest = 1
        for (index, entry) in vocab.enumerated() {
            guard entry.count == 2, let piece = entry[0] as? String, let score = (entry[1] as? NSNumber)?.doubleValue else {
                throw LoadError.malformed("vocab entry \(index)")
            }
            if ids[piece] == nil { ids[piece] = index }
            scores.append(score)
            longest = max(longest, piece.unicodeScalars.count)
        }
        var added: [String: Int] = [:]
        for entry in root["added_tokens"] as? [[String: Any]] ?? [] {
            if let content = entry["content"] as? String, let id = entry["id"] as? Int { added[content] = id }
        }
        self.pieceIDs = ids
        self.scores = scores
        self.maxPieceLength = longest
        self.unkID = unk
        // tokenizers: kUnkPenalty = 10 below the lowest piece score.
        self.unkScore = (scores.min() ?? 0) - 10
        self.addedTokens = added
        self.addedByLength = added.keys.sorted { $0.count != $1.count ? $0.count > $1.count : $0 < $1 }
    }

    /// Token ids without special tokens, as `tokenizer.encode(text, add_special_tokens=False)` gives them.
    func encode(_ text: String) -> [Int] {
        if let id = addedTokens[text] { return [id] }
        var out: [Int] = []
        for segment in splitAdded(text) {
            switch segment {
            case .added(let id): out.append(id)
            case .text(let raw): out += encodeSegment(raw)
            }
        }
        return out
    }

    // MARK: Added tokens

    private enum Segment { case added(Int), text(String) }

    private func splitAdded(_ text: String) -> [Segment] {
        guard !addedByLength.isEmpty, text.contains("[") || addedByLength.contains(where: { !$0.hasPrefix("[") }) else {
            return [.text(text)]
        }
        var segments: [Segment] = []
        var pending = ""
        var index = text.startIndex
        outer: while index < text.endIndex {
            for token in addedByLength where text[index...].hasPrefix(token) {
                if !pending.isEmpty { segments.append(.text(pending)); pending = "" }
                segments.append(.added(addedTokens[token]!))
                index = text.index(index, offsetBy: token.count)
                continue outer
            }
            pending.append(text[index])
            index = text.index(after: index)
        }
        if !pending.isEmpty { segments.append(.text(pending)) }
        return segments
    }

    // MARK: Normaliser and pre-tokeniser

    static func normalise(_ text: String) -> String {
        // Replace `\s{2,}|[\n\r\t]` with one space (Rust regex `\s` is Unicode White_Space), then NFC, then strip right.
        let scalars = Array(text.unicodeScalars)
        var out = String.UnicodeScalarView()
        var i = 0
        while i < scalars.count {
            let s = scalars[i]
            if s.properties.isWhitespace {
                var j = i
                while j < scalars.count, scalars[j].properties.isWhitespace { j += 1 }
                if j - i >= 2 {
                    out.append(" ")
                    i = j
                    continue
                }
                out.append(s == "\n" || s == "\r" || s == "\t" ? " " : s)
                i += 1
                continue
            }
            out.append(s)
            i += 1
        }
        var result = String(out).precomposedStringWithCanonicalMapping.unicodeScalars
        while let last = result.last, last.properties.isWhitespace { result.removeLast() }
        return String(result)
    }

    static let metaspace: Unicode.Scalar = "\u{2581}"

    /// Metaspace with `prepend_scheme: always` and `split: true`: spaces become ▁, a ▁ is prepended unless already
    /// there, and the string splits before every ▁.
    static func metaspaceSplit(_ normalised: String) -> [[Unicode.Scalar]] {
        guard !normalised.isEmpty else { return [] }
        var scalars = normalised.unicodeScalars.map { $0 == " " ? metaspace : $0 }
        if scalars.first != metaspace { scalars.insert(metaspace, at: 0) }
        var pieces: [[Unicode.Scalar]] = []
        var current: [Unicode.Scalar] = []
        for s in scalars {
            if s == metaspace, !current.isEmpty { pieces.append(current); current = [] }
            current.append(s)
        }
        if !current.isEmpty { pieces.append(current) }
        return pieces
    }

    private func encodeSegment(_ raw: String) -> [Int] {
        Self.metaspaceSplit(Self.normalise(raw)).flatMap(viterbi)
    }

    // MARK: Unigram

    /// Best segmentation by summed piece scores. Candidates are visited by start, then by length, and only a strictly
    /// better score replaces an earlier one, as in `tokenizers`' `encode_optimized`. Consecutive unknowns fuse into one.
    private func viterbi(_ scalars: [Unicode.Scalar]) -> [Int] {
        let n = scalars.count
        guard n > 0 else { return [] }
        var bestScore = [Double](repeating: 0, count: n + 1)
        var bestStart = [Int](repeating: -1, count: n + 1)
        var bestID = [Int](repeating: -1, count: n + 1)
        bestStart[0] = 0
        for start in 0..<n where bestStart[start] >= 0 {
            var hasSingle = false
            var piece = String.UnicodeScalarView()
            for length in 1...min(maxPieceLength, n - start) {
                piece.append(scalars[start + length - 1])
                guard let id = pieceIDs[String(piece)] else { continue }
                if length == 1 { hasSingle = true }
                let end = start + length
                let candidate = bestScore[start] + scores[id]
                if bestStart[end] < 0 || candidate > bestScore[end] {
                    bestScore[end] = candidate; bestStart[end] = start; bestID[end] = id
                }
            }
            if !hasSingle {
                let end = start + 1
                let candidate = bestScore[start] + unkScore
                if bestStart[end] < 0 || candidate > bestScore[end] {
                    bestScore[end] = candidate; bestStart[end] = start; bestID[end] = unkID
                }
            }
        }
        var ids: [Int] = []
        var end = n
        while end > 0 {
            let id = bestID[end]
            if !(id == unkID && ids.last == unkID) { ids.append(id) }
            end = bestStart[end]
        }
        return ids.reversed()
    }
}
