// Finds a model server already running on this Mac: llama.cpp (8080, 18085), Ollama (11434) and LM Studio (1234), each
// asked for its model list at `/v1/models` on the loopback address. Nothing is sent but that one GET; nothing leaves
// the Mac. Apple's on-device model is reported separately.

import Foundation

/// One running server and the models it offers.
public struct DetectedServer: Sendable, Hashable, Identifiable {
    public var name: String
    /// The OpenAI-compatible base URL, ending in /v1.
    public var endpoint: URL
    public var models: [String]
    public var id: String { endpoint.absoluteString }
    public init(name: String, endpoint: URL, models: [String]) { self.name = name; self.endpoint = endpoint; self.models = models }
}

/// Asks one base URL for its models. Nil when nothing answers there. Tests pass a fake.
public protocol LocalServerProbing: Sendable {
    func models(at base: URL) async -> [String]?
}

/// GET <base>/models with a short timeout. Loopback only.
public struct HTTPLocalServerProber: LocalServerProbing {
    let session: URLSession
    public init(timeout: TimeInterval = 0.8) {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = timeout
        config.timeoutIntervalForResource = timeout * 2
        config.waitsForConnectivity = false
        session = URLSession(configuration: config)
    }

    public func models(at base: URL) async -> [String]? {
        guard let host = base.host(), ["127.0.0.1", "localhost", "::1"].contains(host) else { return nil }
        do {
            let (data, response) = try await session.data(from: base.appending(path: "models"))
            guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else { return nil }
            return LocalServerDetector.modelNames(data)
        } catch {
            return nil
        }
    }
}

public struct LocalServerDetector: Sendable {
    public struct Candidate: Sendable, Hashable {
        public var name: String
        public var endpoint: URL
    }

    /// The common loopback ports, in the order they are shown.
    public static let candidates: [Candidate] = [
        Candidate(name: "llama.cpp", endpoint: URL(string: "http://127.0.0.1:8080/v1")!),
        Candidate(name: "llama.cpp", endpoint: URL(string: "http://127.0.0.1:18085/v1")!),
        Candidate(name: "Ollama", endpoint: URL(string: "http://127.0.0.1:11434/v1")!),
        Candidate(name: "LM Studio", endpoint: URL(string: "http://127.0.0.1:1234/v1")!),
    ]

    let prober: any LocalServerProbing
    let candidates: [Candidate]

    public init(prober: any LocalServerProbing = HTTPLocalServerProber(), candidates: [Candidate] = LocalServerDetector.candidates) {
        self.prober = prober; self.candidates = candidates
    }

    /// Every candidate that answers, in candidate order, probed concurrently.
    public func detect() async -> [DetectedServer] {
        await withTaskGroup(of: (Int, DetectedServer?).self) { group in
            for (i, c) in candidates.enumerated() {
                group.addTask {
                    guard let models = await prober.models(at: c.endpoint) else { return (i, nil) }
                    return (i, DetectedServer(name: c.name, endpoint: c.endpoint, models: models))
                }
            }
            var found: [(Int, DetectedServer)] = []
            for await (i, s) in group { if let s { found.append((i, s)) } }
            return found.sorted { $0.0 < $1.0 }.map(\.1)
        }
    }

    /// Model ids from an OpenAI-style list (`{"data": [{"id": …}]}`) or Ollama's (`{"models": [{"name": …}]}`).
    public static func modelNames(_ data: Data) -> [String] {
        guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return [] }
        let list = (root["data"] as? [[String: Any]]) ?? (root["models"] as? [[String: Any]]) ?? []
        var seen = Set<String>()
        return list.compactMap { ($0["id"] as? String) ?? ($0["name"] as? String) ?? ($0["model"] as? String) }
            .filter { !$0.isEmpty && seen.insert($0).inserted }
    }
}
