import Foundation
@testable import CounterphaseCore

/// Loads a golden file written by tools/nc/tests/golden.py.
enum Golden {
    static let zurich = TimeZone(identifier: "Europe/Zurich")!

    static func load<T: Decodable>(_ name: String, as: T.Type = T.self) throws -> T {
        guard let url = Bundle.module.url(forResource: name, withExtension: "json", subdirectory: "Golden") else {
            throw CocoaError(.fileNoSuchFile, userInfo: [NSFilePathErrorKey: "Golden/\(name).json"])
        }
        return try JSONDecoder().decode(T.self, from: Data(contentsOf: url))
    }

    static func bytes(_ b64: String) -> Data { Data(base64Encoded: b64)! }
}

/// Doubles compared with a tolerance; golden floats come from Python's shortest repr.
func close(_ a: Double, _ b: Double, _ tol: Double = 1e-12) -> Bool { abs(a - b) <= tol * max(1, abs(b)) }
