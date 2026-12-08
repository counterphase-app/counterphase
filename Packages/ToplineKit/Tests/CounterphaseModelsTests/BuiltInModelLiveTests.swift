// A manual run of the real built-in model (Qwen3-4B-Instruct-2507 4-bit) on a synthetic mail: speed, peak memory and
// whether the summary comes back in shape. Needs the weights on disk, so it runs only when
// COUNTERPHASE_BUILTIN_MODEL_DIR points at a folder with the files `BuiltInModel.spec` lists. Never in CI.

import Darwin
import Foundation
import MLX
import Testing
import ToplineCore
@testable import CounterphaseModels

let builtInModelDir = ProcessInfo.processInfo.environment["COUNTERPHASE_BUILTIN_MODEL_DIR"]

@Suite(.serialized, .enabled(if: builtInModelDir != nil, "set COUNTERPHASE_BUILTIN_MODEL_DIR to run"))
struct BuiltInModelLiveTests {
    static let mail = SummaryInput(
        messageID: 1, fromName: "Northfield Swim Club", fromAddr: "bookings@swim.example.org",
        subject: "Spring lessons: confirm your place by Friday", ts: 1_796_117_400,
        text: """
        Hello,

        Your child has a provisional place in the Tuesday 17:30 Dolphins group for the spring term (6 lessons, starting
        on 13 January). To keep the place, please confirm and pay the term fee of 84.00 through the members' page by
        Friday 9 January. Places not confirmed by then are offered to the waiting list.

        Goggles are recommended; caps are provided. Parents may watch from the gallery.

        Thank you,
        Priya Shah
        Bookings, Northfield Swim Club
        """)

    static func maxRSS() -> Int {
        var usage = rusage()
        getrusage(RUSAGE_SELF, &usage)
        return Int(usage.ru_maxrss)   // bytes on macOS
    }

    @Test func summaryOnTheRealModel() async throws {
        let dir = URL(filePath: try #require(builtInModelDir))
        let runtime = MLXBuiltInRuntime(directory: dir)
        let provider = BuiltInModelProvider(generator: runtime)
        let clock = ContinuousClock()
        let rssBefore = Self.maxRSS()

        var start = clock.now
        try await runtime.load()
        let loadTime = clock.now - start

        let request = ModelRequest(tier: .fast, system: SummaryPrompt.system(ReaderContext()),
                                   messages: [ChatMessage(.user, SummaryPrompt.user(Self.mail, timeZone: TimeZone(identifier: "UTC")!))],
                                   maxTokens: 420, format: .jsonSchema(SummaryPrompt.schema()))
        // Warm-up, then the measured run.
        _ = try await provider.complete(request)
        Memory.peakMemory = 0   // resets the peak
        start = clock.now
        let response = try await provider.complete(request)
        let elapsed = clock.now - start
        let seconds = Double(elapsed.components.seconds) + Double(elapsed.components.attoseconds) / 1e18

        // Pure generation speed on a plain text request.
        let speed = try await runtime.generate(BuiltInPrompt(system: "Write British English.", messages: [
            ChatMessage(.user, "In about 150 words, explain how a library lends books."),
        ]), maxTokens: 256, temperature: 0.3)
        let report = """
            load: \(loadTime)
            summary: \(response.usage.inputTokens) prompt + \(response.usage.outputTokens) output tokens in \(String(format: "%.2f", seconds)) s
            plain text: \(speed.outputTokens) tokens
            MLX peak memory (summary run): \(Memory.peakMemory / 1_048_576) MB, active now \(Memory.activeMemory / 1_048_576) MB
            process max RSS: \(Self.maxRSS() / 1_048_576) MB (before load \(rssBefore / 1_048_576) MB)
            answer: \(response.text)
            """
        print(report)
        try report.write(to: URL(filePath: NSTemporaryDirectory()).appending(path: "builtin-model-run.txt"), atomically: true, encoding: .utf8)
        guard case .valid = JSONSchemaCheck.validate(response.text, against: try JSONSerialization.jsonObject(with: SummaryPrompt.schema()) as! [String: Any]) else {
            Issue.record("the answer did not fit the summary schema")
            return
        }
        await runtime.unload()
    }

    @Test func tokensPerSecond() async throws {
        let dir = URL(filePath: try #require(builtInModelDir))
        let runtime = MLXBuiltInRuntime(directory: dir)
        try await runtime.load()
        let prompt = BuiltInPrompt(system: "Write British English.", messages: [ChatMessage(.user, "Describe a walk along a river in spring, in about 200 words.")])
        _ = try await runtime.generate(prompt, maxTokens: 32, temperature: 0.3)
        let clock = ContinuousClock()
        let start = clock.now
        let out = try await runtime.generate(prompt, maxTokens: 300, temperature: 0.3)
        let elapsed = clock.now - start
        let seconds = Double(elapsed.components.seconds) + Double(elapsed.components.attoseconds) / 1e18
        let line = "generation: \(out.outputTokens) tokens in \(String(format: "%.2f", seconds)) s = \(String(format: "%.1f", Double(out.outputTokens) / seconds)) tok/s (prompt \(out.promptTokens))"
        print(line)
        try line.write(to: URL(filePath: NSTemporaryDirectory()).appending(path: "builtin-model-speed.txt"), atomically: true, encoding: .utf8)
        #expect(out.outputTokens > 50)
        await runtime.unload()
    }
}
