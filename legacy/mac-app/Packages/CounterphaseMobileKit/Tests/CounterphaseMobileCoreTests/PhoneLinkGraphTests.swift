// The phone's link graph (docs/proposals/2026-12-06-iphone-architecture.md §1.1, §9 item 4). Reads both manifests and
// walks every dependency of the phone's modules; fails if a Mac-only module or a heavy package becomes reachable.

import Testing
import Foundation

/// A small reader for the two Package.swift files: each target's name and the names it depends on (targets, products
/// and the packages those products come from). Good enough for these manifests; it is not a Swift parser.
struct ManifestGraph {
    private(set) var edges: [String: Set<String>] = [:]

    init(_ sources: [String]) {
        let start = try! NSRegularExpression(pattern: #"\.(?:target|testTarget|executableTarget)\(\s*name:\s*"([^"]+)""#)
        let quoted = try! NSRegularExpression(pattern: #""([^"]+)""#)
        for text in sources {
            let ns = text as NSString
            let matches = start.matches(in: text, range: NSRange(location: 0, length: ns.length))
            for (i, m) in matches.enumerated() {
                let name = ns.substring(with: m.range(at: 1))
                let from = m.range.location + m.range.length
                let to = i + 1 < matches.count ? matches[i + 1].range.location : ns.length
                let chunk = ns.substring(with: NSRange(location: from, length: to - from))
                // Only what follows `dependencies:`; resources and paths come after a closing bracket we stop at.
                guard let deps = chunk.range(of: "dependencies:") else { edges[name, default: []].formUnion([]); continue }
                let body = String(chunk[deps.upperBound...])
                let names = quoted.matches(in: body, range: NSRange(body.startIndex..., in: body)).map { (body as NSString).substring(with: $0.range(at: 1)) }
                    .filter { !$0.contains("/") && !$0.hasSuffix(".json") }
                edges[name, default: []].formUnion(names)
            }
        }
    }

    /// Everything reachable from `roots`.
    func reachable(from roots: [String]) -> Set<String> {
        var seen = Set<String>(), stack = roots
        while let next = stack.popLast() {
            guard seen.insert(next).inserted else { continue }
            stack.append(contentsOf: edges[next] ?? [])
        }
        return seen
    }

    /// The modules and packages the phone must never link.
    static let forbidden = ["CounterphaseStore", "CounterphaseMail", "CounterphaseModels", "CounterphaseDispatch",
                            "ToplineSources", "ToplineAI", "ToplineSecrets"]
    static func isForbidden(_ name: String) -> Bool {
        forbidden.contains(name) || ["GRDB", "NIO", "nio", "MLX", "mlx"].contains { name.contains($0) }
    }
}

@Suite struct PhoneLinkGraphTests {
    static let packages = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()

    static func manifest(_ package: String) throws -> String {
        try String(contentsOf: packages.appendingPathComponent("\(package)/Package.swift"), encoding: .utf8)
    }

    static let phone = ["CounterphaseMobileCore", "CounterphaseMobileServices", "CounterphaseMobileUI"]

    @Test func thePhoneNeverReachesAMacOnlyModule() throws {
        let graph = ManifestGraph([try Self.manifest("ToplineKit"), try Self.manifest("CounterphaseMobileKit")])
        let reach = graph.reachable(from: Self.phone)
        // The graph was read: the phone does reach the shared contracts and the design tokens.
        #expect(reach.isSuperset(of: ["CounterphaseSync", "CounterphaseCore", "CounterphaseDesign"]))
        let bad = reach.filter(ManifestGraph.isForbidden).sorted()
        #expect(bad.isEmpty, "The phone now links \(bad)")
    }

    @Test func theCheckWouldCatchALeak() {
        let leaky = """
        .target(name: "CounterphaseMobileCore", dependencies: ["Middle"]),
        .target(name: "Middle", dependencies: ["CounterphaseStore"]),
        .target(name: "CounterphaseStore", dependencies: [.product(name: "GRDB", package: "GRDB.swift")]),
        """
        let reach = ManifestGraph([leaky]).reachable(from: ["CounterphaseMobileCore"])
        #expect(Set(reach.filter(ManifestGraph.isForbidden)) == ["CounterphaseStore", "GRDB", "GRDB.swift"])
    }

    @Test func theMacPackageNoLongerCarriesThePhoneScreens() throws {
        let mac = try Self.manifest("ToplineKit").split(separator: "\n")
            .filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("//") }.joined(separator: "\n")
        #expect(!mac.contains("CounterphaseMobile"))
        #expect(mac.contains(".iOS(.v18)"))   // the shared modules still build for the phone
    }
}
