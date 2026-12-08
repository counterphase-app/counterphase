// M3 acceptance: the Swift GLiNER against the Python GLiNER on the synthetic set. Needs the 4-bit weights on disk, so
// it runs only when COUNTERPHASE_GLINER_MODEL_DIR points at a folder with config.json, tokenizer.json and
// model.safetensors (revision 6023a32c). Regenerate the reference with Fixtures/gliner_reference.py.

import CounterphaseCore
import Foundation
import Testing
@testable import CounterphaseModels

struct GLiNERReference: Decodable {
    struct Item: Decodable {
        var id: Int64
        var ids: [Int]
        var top: [String: String]
        var probs: [String: [String: Double]]
    }
    var warm_median_ms: Double
    var items: [Item]
}

enum Fixtures {
    static func url(_ name: String) -> URL {
        Bundle.module.url(forResource: "Fixtures/\(name)", withExtension: nil)!
    }

    static func synthetic() throws -> [ClassifierInput] {
        struct Row: Decodable { var id: Int64; var from: String; var subject: String; var text: String }
        let lines = try String(contentsOf: url("gliner-synthetic.jsonl"), encoding: .utf8).split(separator: "\n")
        return try lines.map {
            let r = try JSONDecoder().decode(Row.self, from: Data($0.utf8))
            return ClassifierInput(id: r.id, from: r.from, subject: r.subject, text: r.text)
        }
    }

    static func reference() throws -> GLiNERReference {
        try JSONDecoder().decode(GLiNERReference.self, from: Data(contentsOf: url("gliner-reference.json")))
    }
}

let glinerModelDir = ProcessInfo.processInfo.environment["COUNTERPHASE_GLINER_MODEL_DIR"]

@Suite(.serialized, .enabled(if: glinerModelDir != nil, "set COUNTERPHASE_GLINER_MODEL_DIR to run"))
struct GLiNERParityTests {
    static let engine: MLXGLiNEREngine? = glinerModelDir.flatMap { try? MLXGLiNEREngine(directory: URL(filePath: $0)) }

    func tasks() -> [GLiNERTask] {
        QuestionLabels.plan(for: .v1).tasks.map { GLiNERTask(name: $0.question, labels: $0.labels.map(\.description)) }
    }

    @Test func tokenIDsMatchPython() throws {
        let engine = try #require(Self.engine)
        let reference = try Fixtures.reference()
        let inputs = try Fixtures.synthetic()
        var mismatched: [Int64] = []
        for (input, ref) in zip(inputs, reference.items) {
            let text = GLiNERPreprocessor.text(from: input.from, subject: input.subject, body: input.text)
            if engine.encode(text: text, tasks: tasks()).ids != ref.ids { mismatched.append(ref.id) }
        }
        #expect(mismatched.isEmpty, "token ids differ for \(mismatched)")
    }

    @Test func topLabelsAgreeAndWarmLatencyIsUnderBudget() async throws {
        let engine = try #require(Self.engine)
        let reference = try Fixtures.reference()
        let inputs = try Fixtures.synthetic()
        let classifier = GLiNERClassifier(store: GLiNERModelStore(root: URL(filePath: "/nonexistent")), idleAfter: .seconds(600),
                                          loader: { _ in engine })
        // The store path is unused: the loader hands back the already loaded engine.
        await classifier.preload(engine)
        var agree = 0, total = 0, maxDelta = 0.0
        var latencies: [Int] = []
        var disagreements: [String] = []
        for (index, (input, ref)) in zip(inputs, reference.items).enumerated() {
            let result = try await classifier.classify(input, .v1)
            if index > 0 { latencies.append(result.latencyMs) }
            for (question, label) in ref.top {
                total += 1
                if result.top(question) == label { agree += 1 } else { disagreements.append("\(ref.id) \(question): \(label) → \(result.top(question) ?? "-")") }
                for (l, p) in ref.probs[question] ?? [:] { maxDelta = max(maxDelta, abs((result.answers[question]?[l] ?? 0) - p)) }
            }
        }
        let rate = Double(agree) / Double(total)
        let median = latencies.sorted()[latencies.count / 2]
        print("GLiNER parity: \(agree)/\(total) top labels agree (\(String(format: "%.1f", rate * 100))%), max probability delta \(String(format: "%.4f", maxDelta)), warm median \(median) ms (Python \(reference.warm_median_ms) ms)")
        if !disagreements.isEmpty { print("disagreements: \(disagreements)") }
        #expect(rate >= 0.95)
        #expect(median < 150)
    }
}
