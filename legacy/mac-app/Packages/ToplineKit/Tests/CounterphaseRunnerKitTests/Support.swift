// Shared helpers for the runner tests. Every folder, prompt, path and session here is invented. Fake homes live in
// the temporary folder; fake CLIs live under the package's .build folder, because the binary resolver (rightly)
// refuses anything in a temporary folder.

import Darwin
import Foundation
import Testing
@testable import CounterphaseRunnerKit

enum Fixture {
    static func lines(_ name: String) throws -> [Data] {
        let url = try #require(Bundle.module.url(forResource: name, withExtension: "jsonl", subdirectory: "Fixtures"))
        return try Data(contentsOf: url).split(separator: 0x0A).map { Data($0) }
    }

    static func text(_ name: String) throws -> String {
        let url = try #require(Bundle.module.url(forResource: name, withExtension: "jsonl", subdirectory: "Fixtures"))
        return try String(contentsOf: url, encoding: .utf8)
    }
}

/// The repository root (…/Packages/ToplineKit/Tests/CounterphaseRunnerKitTests/Support.swift → four levels up).
let repoRoot = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent()
let packageRoot = repoRoot.appending(path: "Packages/ToplineKit")

/// A fake home folder in the temporary folder, canonicalised.
func makeHome(_ label: String = "home") throws -> String {
    let url = FileManager.default.temporaryDirectory.appending(path: "runnerkit-\(label)-\(UUID().uuidString)", directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    return try #require(PathTools.realPath(url.path))
}

func makeDirectory(_ path: String) throws {
    try FileManager.default.createDirectory(atPath: path, withIntermediateDirectories: true)
}

func account(home: String) -> UserAccount {
    UserAccount(uid: getuid(), name: "example", home: home, shell: "/bin/sh")
}

/// A private folder under .build (not a temporary folder) for fake CLIs.
func makeBinDirectory() throws -> String {
    let path = packageRoot.appending(path: ".build/runner-kit-tests/\(UUID().uuidString)").path
    try makeDirectory(path)
    chmod(path, 0o755)
    return path
}

/// Write an executable shell script, mode 0755.
@discardableResult
func writeScript(_ directory: String, _ name: String, _ body: String) throws -> String {
    let path = directory + "/" + name
    try ("#!/bin/sh\n" + body + "\n").write(toFile: path, atomically: true, encoding: .utf8)
    chmod(path, 0o755)
    return path
}

/// Collects values from any thread.
final class Collector<T>: @unchecked Sendable {
    private let lock = NSLock()
    private var items: [T] = []

    func append(_ item: T) {
        lock.lock()
        items.append(item)
        lock.unlock()
    }

    var all: [T] {
        lock.lock()
        defer { lock.unlock() }
        return items
    }
}

/// Poll until `condition` is true or `seconds` pass.
func waitUntil(_ seconds: Double = 10, _ condition: () -> Bool) async -> Bool {
    let deadline = Date().addingTimeInterval(seconds)
    while Date() < deadline {
        if condition() { return true }
        try? await Task.sleep(for: .milliseconds(20))
    }
    return condition()
}

/// Call a reply-style API and wait for its value.
func awaitReply<T: Sendable>(_ call: (@escaping @Sendable (T) -> Void) -> Void) async -> T {
    await withCheckedContinuation { continuation in
        call { continuation.resume(returning: $0) }
    }
}
