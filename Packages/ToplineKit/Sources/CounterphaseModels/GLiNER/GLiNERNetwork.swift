// GLiNER2 span checkpoint, classification path only: DeBERTa-v3 encoder (relative attention with log buckets,
// shared c2p/p2c keys) and the `classifier` MLP. Ported op for op from gliner2-mlx (`gliner2_mlx.py`,
// copyright 2026 Andrew Chen Wang, MIT licence), so the 4-bit weights give the same answers as the Python run.
// The span, count and entity heads are not loaded.
//
// Copyright 2026 Andrew Chen Wang
//
// Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the “Software”), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED “AS IS”, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

import Foundation
import MLX
import MLXNN

struct GLiNEREncoderConfig: Sendable, Equatable {
    var hiddenSize: Int
    var layers: Int
    var heads: Int
    var positionBuckets: Int
    var maxRelativePositions: Int
    var layerNormEps: Float

    /// Reads `config.json` (`encoder_config` inline) and refuses anything but the DeBERTa-v3 span layout.
    static func load(_ data: Data) throws -> (encoder: GLiNEREncoderConfig, quantization: (groupSize: Int, bits: Int)?) {
        guard let root = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let enc = root["encoder_config"] as? [String: Any] else {
            throw GLiNERError.unsupportedModel("config.json has no encoder_config")
        }
        guard (root["architecture"] as? String ?? "span") == "span",
              enc["relative_attention"] as? Bool == true, enc["share_att_key"] as? Bool == true,
              enc["position_biased_input"] as? Bool == false, (enc["norm_rel_ebd"] as? String) == "layer_norm",
              (enc["type_vocab_size"] as? Int ?? 0) == 0, (enc["conv_kernel_size"] as? Int ?? 0) == 0,
              Set(enc["pos_att_type"] as? [String] ?? []) == ["c2p", "p2c"],
              let hidden = enc["hidden_size"] as? Int, let layers = enc["num_hidden_layers"] as? Int,
              let heads = enc["num_attention_heads"] as? Int, let buckets = enc["position_buckets"] as? Int,
              let maxPos = enc["max_position_embeddings"] as? Int,
              let eps = (enc["layer_norm_eps"] as? NSNumber)?.floatValue, hidden % heads == 0 else {
            throw GLiNERError.unsupportedModel("not a DeBERTa-v3 GLiNER2 span encoder")
        }
        let maxRel = enc["max_relative_positions"] as? Int ?? -1
        let config = GLiNEREncoderConfig(hiddenSize: hidden, layers: layers, heads: heads, positionBuckets: buckets,
                                         maxRelativePositions: maxRel > 0 ? maxRel : maxPos, layerNormEps: eps)
        var quantization: (Int, Int)?
        if let q = root["quantization"] as? [String: Any] {
            guard let group = q["group_size"] as? Int, let bits = q["bits"] as? Int, (q["mode"] as? String ?? "affine") == "affine" else {
                throw GLiNERError.unsupportedModel("unsupported quantization")
            }
            quantization = (group, bits)
        }
        return (config, quantization)
    }
}

public enum GLiNERError: Error, Equatable, Sendable {
    case unsupportedModel(String)
    case missingWeight(String)
    case modelNotInstalled
    case download(String)
    case checksumMismatch(file: String)
}

/// Owns MLX arrays; used only from inside `GLiNERClassifier`'s actor, one request at a time.
final class GLiNERNetwork: @unchecked Sendable {
    let config: GLiNEREncoderConfig
    private let weights: [String: MLXArray]
    private let groupSize: Int
    private let bits: Int
    /// Per layer, `query_proj` and `key_proj` of the normalised relative embeddings, split into heads. They depend only
    /// on weights; the Python port recomputes them per call with the same ops and shapes, so caching changes no value.
    private var positionQueries: [MLXArray] = []
    private var positionKeys: [MLXArray] = []
    private var relativeIndexCache: [Int: (c2p: MLXArray, p2c: MLXArray)] = [:]

    init(config: GLiNEREncoderConfig, quantization: (groupSize: Int, bits: Int)?, weights all: [String: MLXArray]) throws {
        self.config = config
        self.groupSize = quantization?.groupSize ?? 64
        self.bits = quantization?.bits ?? 4
        // Classification needs the encoder and the classifier head only; the other heads are dropped unevaluated.
        let kept = all.filter { $0.key.hasPrefix("encoder.") || $0.key.hasPrefix("classifier.") }
        var required = ["encoder.embeddings.word_embeddings.weight", "encoder.embeddings.LayerNorm.weight",
                        "encoder.encoder.rel_embeddings.weight", "encoder.encoder.LayerNorm.weight",
                        "classifier.fc1.weight", "classifier.fc2.weight"]
        for i in 0..<config.layers {
            let p = "encoder.encoder.layer.\(i)."
            required += ["attention.self.query_proj", "attention.self.key_proj", "attention.self.value_proj",
                         "attention.output.dense", "intermediate.dense", "output.dense"].map { p + $0 + ".weight" }
        }
        if let missing = required.first(where: { kept[$0] == nil }) { throw GLiNERError.missingWeight(missing) }
        self.weights = kept
        eval(Array(kept.values))

        let rel = layerNorm(weights["encoder.encoder.rel_embeddings.weight"]!, "encoder.encoder.LayerNorm").expandedDimensions(axis: 0)
        for i in 0..<config.layers {
            let a = "encoder.encoder.layer.\(i).attention.self."
            positionQueries.append(split(linear(rel, a + "query_proj")))
            positionKeys.append(split(linear(rel, a + "key_proj")))
        }
        eval(positionQueries + positionKeys)
    }

    // MARK: Layers

    /// `nn.QuantizedLinear` when the checkpoint has scales for this layer, otherwise `nn.Linear` (addmm).
    private func linear(_ x: MLXArray, _ key: String) -> MLXArray {
        let w = weights[key + ".weight"]!
        let bias = weights[key + ".bias"]
        if let scales = weights[key + ".scales"] {
            let y = quantizedMM(x, w, scales: scales, biases: weights[key + ".biases"], transpose: true,
                                    groupSize: groupSize, bits: bits)
            return bias.map { y + $0 } ?? y
        }
        if let bias { return addMM(bias, x, w.T) }
        return matmul(x, w.T)
    }

    private func layerNorm(_ x: MLXArray, _ key: String) -> MLXArray {
        MLX.layerNorm(x, weight: weights[key + ".weight"], bias: weights[key + ".bias"], eps: config.layerNormEps)
    }

    private func embed(_ ids: MLXArray) -> MLXArray {
        let key = "encoder.embeddings.word_embeddings"
        let w = weights[key + ".weight"]!
        if let scales = weights[key + ".scales"] {
            return dequantized(w[ids], scales: scales[ids], biases: weights[key + ".biases"]?[ids], groupSize: groupSize, bits: bits)
        }
        return w[ids]
    }

    /// (B, L, D) → (B, H, L, D/H)
    private func split(_ x: MLXArray) -> MLXArray {
        let s = x.shape
        return x.reshaped(s[0], s[1], config.heads, s[2] / config.heads).transposed(0, 2, 1, 3)
    }

    // MARK: Relative positions

    /// `make_log_bucket_position`, in Float32 as numpy computes it.
    static func logBucket(_ relative: Int, buckets: Int, maxPosition: Int) -> Int {
        let mid = buckets / 2
        let absPos = (relative < mid && relative > -mid) ? mid - 1 : abs(relative)
        if absPos <= mid { return relative }
        let ratio = Float(Double(maxPosition - 1) / Double(mid))
        let logPos = (log(Float(absPos) / Float(mid)) / log(ratio) * Float(mid - 1)).rounded(.up) + Float(mid)
        return Int(logPos) * (relative > 0 ? 1 : -1)
    }

    private func relativeIndices(_ length: Int) -> (c2p: MLXArray, p2c: MLXArray) {
        if let hit = relativeIndexCache[length] { return hit }
        let b = config.positionBuckets
        let table = (-(length - 1)..<length).map { Self.logBucket($0, buckets: b, maxPosition: config.maxRelativePositions) }
        var c2p = [Int32](), p2c = [Int32]()
        c2p.reserveCapacity(length * length); p2c.reserveCapacity(length * length)
        for q in 0..<length {
            for k in 0..<length {
                let rel = table[q - k + length - 1]
                c2p.append(Int32(min(max(rel + b, 0), 2 * b - 1)))
                p2c.append(Int32(min(max(-rel + b, 0), 2 * b - 1)))
            }
        }
        let result = (MLXArray(c2p, [length, length]), MLXArray(p2c, [length, length]))
        if relativeIndexCache.count > 64 { relativeIndexCache.removeAll() }
        relativeIndexCache[length] = result
        return result
    }

    // MARK: Forward

    /// Hidden states (1, L, D) for one unpadded sequence.
    func encode(_ ids: [Int]) -> MLXArray {
        let n = ids.count
        var x = layerNorm(embed(MLXArray(ids.map(Int32.init), [1, n])), "encoder.embeddings.LayerNorm")
        let (c2pIdx, p2cIdx) = relativeIndices(n)
        let shape = [1, config.heads, n, n]
        let c2pB = broadcast(c2pIdx, to: shape), p2cB = broadcast(p2cIdx, to: shape)
        let headDim = config.hiddenSize / config.heads
        let scale = Float(1.0 / (Double(headDim * 3)).squareRoot())
        for i in 0..<config.layers {
            let p = "encoder.encoder.layer.\(i)."
            let q = split(linear(x, p + "attention.self.query_proj"))
            let k = split(linear(x, p + "attention.self.key_proj"))
            let v = split(linear(x, p + "attention.self.value_proj"))
            let c2p = takeAlong(matmul(q, positionKeys[i].transposed(0, 1, 3, 2)), c2pB, axis: -1)
            let p2c = takeAlong(matmul(k, positionQueries[i].transposed(0, 1, 3, 2)), p2cB, axis: -1)
            // Python: (c2p + p2c.T) * scale with a weakly typed float, so the scale is rounded to the array dtype.
            let bias = (c2p + p2c.transposed(0, 1, 3, 2)) * MLXArray(scale).asType(q.dtype)
            let attended = scaledDotProductAttention(queries: q, keys: k, values: v, scale: scale, mask: bias)
            let context = attended.transposed(0, 2, 1, 3).reshaped(1, n, config.hiddenSize)
            let a = layerNorm(linear(context, p + "attention.output.dense") + x, p + "attention.output.LayerNorm")
            let inner = gelu(linear(a, p + "intermediate.dense"))
            x = layerNorm(linear(inner, p + "output.dense") + a, p + "output.LayerNorm")
        }
        return x
    }

    /// Logits per label for each task, from the [L] marker embeddings.
    func classify(_ input: GLiNEREncodedInput) -> [[Float]] {
        let hidden = encode(input.ids)[0]
        let heads = input.labelPositions.map { positions -> MLXArray in
            let embs = hidden[MLXArray(positions.map(Int32.init))]
            return linear(relu(linear(embs, "classifier.fc1")), "classifier.fc2")[0..., 0]
        }
        eval(heads)
        return heads.map { $0.asType(.float32).asArray(Float.self) }
    }
}
