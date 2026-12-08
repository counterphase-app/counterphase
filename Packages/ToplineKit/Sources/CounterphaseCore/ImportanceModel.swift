// A small, transparent scorer. Port of tools/nc/nclib/model.py: hand-set prior weights, refitted by logistic
// regression regularised towards the priors. Arithmetic follows the Python order term by term, and sums use
// Python's own `sum()` (compensated since Python 3.12), so fitted weights agree bit for bit.

import Foundation

/// One feature and its value. Order matters: sums run in the order the features were added, as in Python.
public struct Feature: Codable, Sendable, Hashable {
    public var key: String
    public var value: Double
    public init(_ key: String, _ value: Double) { self.key = key; self.value = value }

    /// Encoded as `[key, value]`, the shape the golden files use.
    public init(from decoder: Decoder) throws {
        var c = try decoder.unkeyedContainer()
        key = try c.decode(String.self); value = try c.decode(Double.self)
    }
    public func encode(to encoder: Encoder) throws {
        var c = encoder.unkeyedContainer()
        try c.encode(key); try c.encode(value)
    }
}

public typealias FeatureVector = [Feature]
public typealias Weights = [String: Double]

public enum Bucket: String, Codable, Sendable, Hashable { case important, unsorted, cancelled }

public struct FitInfo: Codable, Sendable, Hashable {
    public var n: Int
    public var pos: Double
    public var fitted: Bool
}

/// One training example: features, label (0 or 1) and sample weight.
public struct TrainingRow: Sendable, Hashable {
    public var x: FeatureVector
    public var y: Int
    public var weight: Double
    public init(_ x: FeatureVector, _ y: Int, _ weight: Double) { self.x = x; self.y = y; self.weight = weight }
}

public enum ImportanceModel {
    public static let important = 0.6, unsorted = 0.4
    public static let posWeightCap = 40.0

    /// Prior weights in logit space, in the prototype's order.
    public static let priors: [(String, Double)] = [
        ("bias", -1.7), ("thread_mine", 2.2), ("wrote_before", 2.0), ("reply_rate", 3.0), ("dom_reply_rate", 1.2),
        ("to_me_alone", 0.5), ("to_me_few", 0.4), ("cc_only", -0.3), ("is_reply", 0.8), ("personal", 1.3), ("question", 0.3),
        ("urgent", 0.4), ("sender_kept", 1.2), ("read_rate", 0.6), ("first_contact", 0.2), ("bulk", -1.8), ("noreply", -1.0),
        ("auto", -0.8), ("cat_receipt", -0.6), ("cat_delivery", -0.6), ("cat_notification", -0.6), ("cat_newsletter", -1.2),
        ("cat_promotion", -1.6), ("security", 0.0), ("relay", 0.6), ("from_self", -0.5), ("junk", -4.0),
    ]
    public static let priorWeights: Weights = Dictionary(uniqueKeysWithValues: priors)

    public static func sigmoid(_ z: Double) -> Double {
        if z < -35 { return 0 }
        if z > 35 { return 1 }
        return 1.0 / (1.0 + exp(-z))
    }

    public static func logit(_ w: Weights, _ x: FeatureVector) -> Double {
        w["bias"]! + pySum(x.lazy.map { (w[$0.key] ?? 0) * $0.value })
    }

    public static func predict(_ w: Weights, _ x: FeatureVector) -> Double { sigmoid(logit(w, x)) }

    public static func fit(_ rows: [TrainingRow], lam: Double = 0.03, iters: Int = 300, lr: Double = 1.0,
                           minPos: Double = 8) -> (Weights, FitInfo) {
        var w = priorWeights
        let pos = pySum(rows.lazy.filter { $0.y != 0 }.map(\.weight)), neg = pySum(rows.lazy.filter { $0.y == 0 }.map(\.weight))
        var info = FitInfo(n: rows.count, pos: pyRound(pos, 1), fitted: false)
        if pos < minPos || neg < minPos { return (w, info) }
        // Replies are rare, so positives are weighted up (a missed reply costs more than one extra Important mail).
        let pw = Swift.min(neg / pos, posWeightCap)
        let total = neg + pos * pw
        for _ in 0..<iters {
            var g = Weights(uniqueKeysWithValues: priors.map { ($0.0, 0.0) })
            for r in rows {
                let err = (predict(w, r.x) - Double(r.y)) * r.weight * (r.y != 0 ? pw : 1.0)
                g["bias"]! += err
                for f in r.x { g[f.key, default: 0] += err * f.value }
            }
            for (k, prior) in priors { w[k]! -= lr * (g[k]! / total + lam * (w[k]! - prior)) }
        }
        info.fitted = true
        return (w, info)
    }

    public static func bucket(_ p: Double) -> Bucket { p >= important ? .important : p >= unsorted ? .unsorted : .cancelled }

    /// Features sorted by how hard they pushed the score, strongest first.
    public static func contributions(_ w: Weights, _ x: FeatureVector) -> [Feature] {
        x.filter { $0.value != 0 }.map { Feature($0.key, (w[$0.key] ?? 0) * $0.value) }.stableSorted { -abs($0.value) < -abs($1.value) }
    }
}
