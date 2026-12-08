import CounterphaseCore
import CryptoKit
import Foundation
import Testing
@testable import CounterphaseModels

/// A tiny Unigram export in the shape of the real tokenizer.json, with an invented vocabulary.
private func tinyTokenizer() throws -> GLiNERTokenizer {
    let vocab: [[Any]] = [
        ["[PAD]", 0.0], ["[UNK]", 0.0], ["▁", -2.0], ["▁hello", -1.0], ["▁he", -3.0], ["llo", -3.0], ["▁world", -1.5],
        ["▁w", -4.0], ["orld", -4.0], ["▁(", -1.0], ["h", -5.0], ["e", -5.0], ["l", -5.0], ["o", -5.0], ["▁é", -2.0],
        ["t", -5.0], ["▁t", -4.0], ["é", -3.0],
    ]
    let json: [String: Any] = [
        "model": ["type": "Unigram", "unk_id": 1, "byte_fallback": false, "vocab": vocab],
        "added_tokens": [["id": 100, "content": "[P]"], ["id": 101, "content": "[L]"], ["id": 102, "content": "[SEP_TEXT]"],
                         ["id": 103, "content": "[SEP_STRUCT]"]],
    ]
    return try GLiNERTokenizer(data: JSONSerialization.data(withJSONObject: json))
}

@Suite struct GLiNERTokenizerTests {
    @Test func viterbiPrefersTheBestScoringSegmentation() throws {
        let t = try tinyTokenizer()
        #expect(t.encode("hello") == [3])            // ▁hello (-1) beats ▁he + llo (-6)
        #expect(t.encode("hello world") == [3, 6])
        #expect(t.encode("(") == [9])
    }

    @Test func addedTokensSplitBeforeNormalisation() throws {
        let t = try tinyTokenizer()
        #expect(t.encode("[SEP_TEXT]") == [102])
        #expect(t.encode("hello[L]world") == [3, 101, 6])
    }

    @Test func unknownCharactersFuseIntoOneUnk() throws {
        let t = try tinyTokenizer()
        #expect(t.encode("hello ☃☃") == [3, 2, 1])   // ▁hello, ▁, one fused [UNK]
    }

    @Test func normaliserCollapsesWhitespaceComposesAndStripsRight() {
        #expect(GLiNERTokenizer.normalise("a  b\tc\nd  ") == "a b c d")
        #expect(GLiNERTokenizer.normalise("e\u{301}t") == "\u{e9}t")       // NFC
        #expect(GLiNERTokenizer.normalise("a\u{a0}b") == "a\u{a0}b")        // one non-ASCII space stays
        #expect(GLiNERTokenizer.metaspaceSplit("hi there").map { String(String.UnicodeScalarView($0)) } == ["▁hi", "▁there"])
    }

    @Test func wordSplitterMatchesThePythonPattern() {
        #expect(GLiNERPreprocessor.words("Mail anna.k@example.com, see https://x.example/a?b=1 now!")
                == ["mail", "anna.k@example.com", ",", "see", "https://x.example/a?b=1", "now", "!"])
        #expect(GLiNERPreprocessor.words("e-mail well_known Größe") == ["e-mail", "well_known", "größe"])
    }

    @Test func promptLayoutMarksEveryLabel() throws {
        let t = try tinyTokenizer()
        let encoded = GLiNERPreprocessor.encode("hello", tasks: [GLiNERTask(name: "hello", labels: ["world", "hello"]),
                                                                 GLiNERTask(name: "world", labels: ["hello"])], tokenizer: t)
        // ( [P] hello ( [L] world [L] hello ) ) [SEP_STRUCT] ( [P] world ( [L] hello ) ) [SEP_TEXT] hello .
        // ")" is not in the tiny vocabulary, so each one is "▁" plus a fused [UNK]: two ids.
        #expect(encoded.labelPositions == [[4, 6], [17]])
        #expect(encoded.ids[4] == 101 && encoded.ids[6] == 101 && encoded.ids[17] == 101)
        #expect(encoded.ids.contains(103) && encoded.ids.contains(102))
    }

    @Test func logBucketsMatchDeBERTa() {
        #expect(GLiNERNetwork.logBucket(5, buckets: 256, maxPosition: 512) == 5)
        #expect(GLiNERNetwork.logBucket(-128, buckets: 256, maxPosition: 512) == -128)
        // Expected values from numpy (`_log_bucket_position` in gliner2_mlx.py).
        #expect(GLiNERNetwork.logBucket(129, buckets: 256, maxPosition: 512) == 129)
        #expect(GLiNERNetwork.logBucket(-300, buckets: 256, maxPosition: 512) == -207)
        #expect(GLiNERNetwork.logBucket(200, buckets: 256, maxPosition: 512) == 169)
        #expect(GLiNERNetwork.logBucket(511, buckets: 256, maxPosition: 512) == 255)
    }
}

struct WordingLabel: Decodable { var label: String; var description: String }
struct WordingQuestion: Decodable { var question: String; var labels: [WordingLabel] }

@Suite struct QuestionLabelTests {
    @Test func wordingFixtureMatchesTheSwiftTable() throws {
        let fixture = try JSONDecoder().decode([WordingQuestion].self, from: Data(contentsOf: Fixtures.url("gliner-labels-v1.json")))
        #expect(fixture.map(\.question) == QuestionLabels.v1.map(\.question))
        for (f, s) in zip(fixture, QuestionLabels.v1) {
            #expect(f.labels.map(\.label) == s.labels.map(\.label))
            #expect(f.labels.map(\.description) == s.labels.map(\.description))
        }
    }

    @Test func everyV1LabelHasWording() {
        let plan = QuestionLabels.plan(for: .v1)
        #expect(plan.unsupported.isEmpty)
        for task in plan.tasks { #expect(Set(task.labels.map(\.label)) == Set(QuestionSet.v1.questions[task.question]!)) }
    }

    @Test func unknownQuestionsAreAbstainedNotGuessed() throws {
        let questions = try JSONDecoder().decode(QuestionSet.self, from: Data(#"{"version":"v9","questions":{"needs":["reply","action","none"],"mood":["happy","sad"]}}"#.utf8))
        let plan = QuestionLabels.plan(for: questions)
        #expect(plan.tasks.map(\.question) == ["needs"])
        #expect(plan.unsupported["mood"] != nil)
    }
}

final class FakeEngine: GLiNEREngine, @unchecked Sendable {
    let lock = NSLock()
    private(set) var calls: [[GLiNERTask]] = []
    func logits(text: String, tasks: [GLiNERTask]) throws -> [[Float]] {
        lock.withLock { calls.append(tasks) }
        // Highest score on the first label of every task.
        return tasks.map { task in task.labels.indices.map { $0 == 0 ? 3 : 0 } }
    }
}

private let sample = ClassifierInput(id: 7, from: "Anna Keller <anna@example.com>", subject: "Dinner?", text: "Free on Saturday?")

private func installedStore() throws -> GLiNERModelStore {
    let root = FileManager.default.temporaryDirectory.appending(path: "gliner-\(UUID().uuidString)")
    let spec = GLiNERModelSpec(repository: "test/model", revision: "abc", files: [
        .init(name: "config.json", sha256: SHA256.hash(data: Data("{}".utf8)).map { String(format: "%02x", $0) }.joined(), size: 2)])
    let store = GLiNERModelStore(root: root, spec: spec)
    try FileManager.default.createDirectory(at: store.directory, withIntermediateDirectories: true)
    try Data("{}".utf8).write(to: store.directory.appending(path: "config.json"))
    return store
}

@Suite struct GLiNERClassifierTests {
    @Test func mapsWordingBackToLabelsWithProbabilities() async throws {
        let engine = FakeEngine()
        let classifier = GLiNERClassifier(store: try installedStore(), idleAfter: .seconds(60), loader: { _ in engine })
        let result = try await classifier.classify(sample, .v1)
        #expect(result.classifier == ClassifierID("gliner2.5-decide-4bit/v1"))
        #expect(result.questionSet == "v1")
        #expect(result.modelRevision == "test/model@abc")
        #expect(result.top("sender") == "person")
        #expect(result.top("needs") == "reply")
        #expect(result.top("category") == "personal")
        #expect(result.top("commercial") == "yes")
        #expect(abs((result.answers["needs"]?.values.reduce(0, +) ?? 0) - 1) < 1e-9)
        #expect(result.abstained.isEmpty)
        // GLiNER saw the wording, never the label ids.
        #expect(engine.calls.first?.first?.labels.first == "a person writing personally")
        #expect(classifier.isLocal)
    }

    @Test func loadsLazilyAndUnloadsWhenIdle() async throws {
        let classifier = GLiNERClassifier(store: try installedStore(), idleAfter: .milliseconds(50), loader: { _ in FakeEngine() })
        #expect(await classifier.isLoaded == false)
        _ = try await classifier.classify(sample, .v1)
        #expect(await classifier.isLoaded)
        try await Task.sleep(for: .milliseconds(400))
        #expect(await classifier.isLoaded == false)
    }

    @Test func refusesToRunWithoutWeights() async throws {
        let store = GLiNERModelStore(root: FileManager.default.temporaryDirectory.appending(path: "none-\(UUID().uuidString)"))
        let classifier = GLiNERClassifier(store: store, idleAfter: .seconds(1), loader: { _ in FakeEngine() })
        await #expect(throws: GLiNERError.modelNotInstalled) { try await classifier.classify(sample, .v1) }
    }

    @Test func softmaxIsStable() {
        let p = GLiNERClassifier.softmax([1000, 1000, 0])
        #expect(abs(p[0] - 0.5) < 1e-12 && p[2] < 1e-12)
    }
}

struct FakeDownloader: ModelFileDownloading {
    var contents: [String: Data]
    func download(_ url: URL, to destination: URL) async throws {
        guard let data = contents[url.lastPathComponent] else { throw GLiNERError.download("missing") }
        try data.write(to: destination)
    }
}

@Suite struct GLiNERModelStoreTests {
    func store(_ files: [(String, Data)]) -> GLiNERModelStore {
        let spec = GLiNERModelSpec(repository: "org/name", revision: "rev1", files: files.map {
            .init(name: $0.0, sha256: SHA256.hash(data: $0.1).map { String(format: "%02x", $0) }.joined(), size: $0.1.count)
        })
        return GLiNERModelStore(root: FileManager.default.temporaryDirectory.appending(path: "store-\(UUID().uuidString)"), spec: spec)
    }

    @Test func installsVerifiedFilesUnderTheRevision() async throws {
        let files = [("config.json", Data("{\"a\":1}".utf8)), ("model.safetensors", Data(repeating: 7, count: 1000))]
        let s = store(files)
        #expect(!s.isInstalled)
        try await s.install(using: FakeDownloader(contents: Dictionary(uniqueKeysWithValues: files)))
        #expect(s.isInstalled)
        #expect(s.directory.path.hasSuffix("org--name/rev1"))
        #expect(s.spec.url(for: s.spec.files[1]).absoluteString == "https://huggingface.co/org/name/resolve/rev1/model.safetensors")
        try s.remove()
        #expect(!s.isInstalled)
    }

    @Test func aTamperedDownloadIsDeletedAndRefused() async throws {
        let s = store([("model.safetensors", Data(repeating: 7, count: 1000))])
        await #expect(throws: GLiNERError.checksumMismatch(file: "model.safetensors")) {
            try await s.install(using: FakeDownloader(contents: ["model.safetensors": Data(repeating: 8, count: 1000)]))
        }
        #expect(!s.isInstalled)
        #expect(!FileManager.default.fileExists(atPath: s.directory.appending(path: "model.safetensors.partial").path))
    }

    @Test func installWritesAVerifiedMarker() async throws {
        let files = [("config.json", Data("{\"a\":1}".utf8)), ("model.safetensors", Data(repeating: 7, count: 1000))]
        let s = store(files)
        try await s.install(using: FakeDownloader(contents: Dictionary(uniqueKeysWithValues: files)))
        let m = try #require(s.marker())
        #expect(m.revision == "rev1")
        #expect(m.sha256 == Dictionary(uniqueKeysWithValues: s.spec.files.map { ($0.name, $0.sha256) }))
        #expect(m.appVersion == s.appVersion)
    }

    @Test func aNewAppVersionHashesAgainAndCatchesAChangedFile() async throws {
        let files = [("model.safetensors", Data(repeating: 7, count: 1000))]
        var s = store(files)
        s.appVersion = "1.0 (1)"
        try await s.install(using: FakeDownloader(contents: Dictionary(uniqueKeysWithValues: files)))
        #expect(s.isInstalled)
        // Same size, different bytes: the marker of the same version is trusted without hashing…
        try Data(repeating: 9, count: 1000).write(to: s.directory.appending(path: "model.safetensors"))
        #expect(s.isInstalled)
        // …a new version hashes once and refuses the changed file.
        s.appVersion = "1.1 (2)"
        #expect(!s.isInstalled)
        #expect(s.marker() == nil)
    }

    @Test func anInstallWithoutAMarkerIsVerifiedOnce() throws {
        let data = Data(repeating: 3, count: 64)
        let s = store([("model.safetensors", data)])
        try FileManager.default.createDirectory(at: s.directory, withIntermediateDirectories: true)
        try data.write(to: s.directory.appending(path: "model.safetensors"))
        #expect(s.marker() == nil)
        #expect(s.isInstalled)
        #expect(s.marker()?.revision == "rev1")
    }

    @Test func theDownloaderUsesAnEphemeralSession() {
        let c = URLSessionModelDownloader.ephemeral.configuration
        #expect(c.httpCookieStorage == nil && c.urlCache == nil && c.urlCredentialStorage == nil)
    }

    @Test func pinnedSpecIsTheEvaluatedConversion() {
        let spec = GLiNERModelSpec.decide4bit
        #expect(spec.repository == "souuzaa/GLiNER2.5-Decide-4bit")
        #expect(spec.revision.hasPrefix("6023a32c"))
        #expect(spec.files.map(\.name) == ["config.json", "tokenizer.json", "model.safetensors"])
        #expect(spec.totalBytes > 350_000_000)
    }
}
