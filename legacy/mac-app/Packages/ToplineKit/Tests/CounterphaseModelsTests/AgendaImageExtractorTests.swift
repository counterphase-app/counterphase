// Screenshot to Agenda on a fake model: the strict parse (one event, a weekly work calendar with Teams/Zoom and time
// zones, a reminders list, malformed answers), the AI-off guard, on-device refusal, the image sent once and scaled, and
// each failure kept apart. No network, no real model, no real calendar data.

import CounterphaseCore
import CounterphaseStore
import CoreGraphics
import Foundation
import GRDB
import ImageIO
import Testing
import ToplineAI
import ToplineCore
import UniformTypeIdentifiers
@testable import CounterphaseModels

private struct VisionFakeProvider: ModelProvider {
    let id: ProviderID = "fake"
    let displayName = "Fake"
    let capabilities = ProviderCapabilities(streaming: false, embeddings: false, structuredOutput: true, isLocal: true)
    let reply: @Sendable (ModelRequest) async throws -> ModelResponse
    func complete(_ request: ModelRequest) async throws -> ModelResponse { try await reply(request) }
    func stream(_ request: ModelRequest) -> AsyncThrowingStream<ModelStreamEvent, any Error> {
        AsyncThrowingStream { $0.finish(throwing: ModelError.unsupported("fake")) }
    }
    func embed(_ texts: [String]) async throws -> [[Float]] { [] }
}

/// A plain PNG of the given size, made in memory.
func fixturePNG(width: Int, height: Int) -> Data {
    let ctx = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    ctx.setFillColor(CGColor(red: 0.2, green: 0.4, blue: 0.8, alpha: 1))
    ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
    let out = NSMutableData()
    let dest = CGImageDestinationCreateWithData(out, UTType.png.identifier as CFString, 1, nil)!
    CGImageDestinationAddImage(dest, ctx.makeImage()!, nil)
    CGImageDestinationFinalize(dest)
    return out as Data
}

private func reply(_ text: String) -> ModelResponse {
    ModelResponse(text: text, stopReason: .endTurn, usage: TokenUsage(inputTokens: 1200, outputTokens: 300), model: "fake-vision")
}

@Suite struct AgendaExtractionParseTests {
    let london = TimeZone(identifier: "Europe/London")!

    @Test func singleEvent() throws {
        let json = #"{"events":[{"title":"Dentist","date":"2026-12-14","start_time":"9:30","end_time":"10:15","all_day":false,"time_zone":null,"location":"High St","call_platform":null,"notes":""}],"reminders":[]}"#
        let x = try #require(AgendaExtraction.parse(json, localZone: london))
        #expect(x.isSingle)
        let e = try #require(x.events.first)
        #expect(e.title == "Dentist" && e.date == "2026-12-14" && e.startTime == "09:30" && e.endTime == "10:15")
        #expect(e.timeZone == "Europe/London" && e.location == "High St" && e.callPlatform == nil && !e.allDay)
        let span = try #require(e.interval())
        #expect(span.end.timeIntervalSince(span.start) == 45 * 60)
    }

    @Test func weeklyOutlookCalendarWithCallsAndZones() throws {
        let json = """
        Here is what I found:
        ```json
        {"events":[
          {"title":"Team stand-up","date":"2026-12-14","start_time":"09:00","end_time":"09:15","all_day":false,"time_zone":"America/New_York","location":"","call_platform":"Microsoft Teams","notes":null},
          {"title":"Client demo","date":"2026-12-15","start_time":"14:00","end_time":"15:00","all_day":false,"time_zone":"EST","location":"","call_platform":"zoom","notes":"Bring the deck"},
          {"title":"Planning","date":"2026-12-16","start_time":"11:00","end_time":"12:00","all_day":false,"time_zone":"Mars/Olympus","location":"Room 4","call_platform":"meet","notes":""},
          {"title":"Offsite","date":"2026-12-18","start_time":null,"end_time":null,"all_day":true,"time_zone":null,"location":"","call_platform":null,"notes":""},
          {"title":"","date":"2026-12-17","start_time":"10:00","end_time":"11:00","all_day":false,"time_zone":null,"location":"","call_platform":null,"notes":""},
          {"title":"Bad date","date":"2026-02-30","start_time":"10:00","end_time":"11:00","all_day":false,"time_zone":null,"location":"","call_platform":null,"notes":""}
        ],"reminders":[]}
        ```
        """
        let x = try #require(AgendaExtraction.parse(json, localZone: london))
        #expect(x.events.map(\.title) == ["Team stand-up", "Client demo", "Planning", "Offsite"])
        #expect(x.events.map(\.callPlatform) == [.teams, .zoom, .googleMeet, nil])
        #expect(x.events[0].timeZone == "America/New_York")
        #expect(x.events[1].timeZone == "America/New_York")        // "EST" read to its named zone
        #expect(x.events[2].timeZone == "Europe/London")           // unknown zone falls back to the reader's
        #expect(x.events[3].allDay && x.events[3].startTime == nil)
        // 09:00 in New York is 14:00 in London in December.
        let standup = try #require(x.events[0].interval())
        var c = Calendar(identifier: .gregorian); c.timeZone = london
        #expect(c.component(.hour, from: standup.start) == 14)
        let offsite = try #require(x.events[3].interval())
        #expect(offsite.end.timeIntervalSince(offsite.start) == 86400)
    }

    @Test func remindersList() throws {
        let json = #"{"events":[],"reminders":[{"title":"Renew passport","due_date":"2026-12-20","due_time":null,"notes":""},{"title":"Buy milk","due_date":null,"due_time":"08:00","notes":null},{"title":"Call bank","due_date":"2026-12-11","due_time":"16:30","notes":"Ask about fees"},{"title":"   ","due_date":null,"due_time":null,"notes":""}]}"#
        let x = try #require(AgendaExtraction.parse(json, localZone: london))
        #expect(x.reminders.map(\.title) == ["Renew passport", "Buy milk", "Call bank"])
        #expect(x.reminders[1].dueDate == nil && x.reminders[1].dueTime == nil)  // a time without a date is dropped
        #expect(x.reminders[2].dueTime == "16:30" && x.reminders[2].notes == "Ask about fees")
        let due = try #require(x.reminders[0].due(zone: london))
        var c = Calendar(identifier: .gregorian); c.timeZone = london
        #expect(c.component(.hour, from: due) == 0 && c.component(.day, from: due) == 20)
    }

    @Test func malformedAnswers() {
        #expect(AgendaExtraction.parse("I can't see any calendar here.", localZone: london) == nil)
        #expect(AgendaExtraction.parse(#"{"events": [ {"title": "x", "#, localZone: london) == nil)
        // Wrong shapes are dropped, not trusted.
        let odd = AgendaExtraction.parse(#"{"events":"none","reminders":[{"title":42}]}"#, localZone: london)
        #expect(odd?.isEmpty == true)
        let badTimes = AgendaExtraction.parse(#"{"events":[{"title":"X","date":"2026-12-14","start_time":"25:00","end_time":"9am","all_day":false}],"reminders":[]}"#, localZone: london)
        #expect(badTimes?.events.first?.allDay == true)             // no valid time: kept as an all-day row to review
    }

    @Test func sanitisesControlCharactersAndLength() throws {
        let long = String(repeating: "a", count: 500)
        let json = "{\"events\":[{\"title\":\"Line\\u0007one\\n  two\",\"date\":\"2026-12-14\",\"start_time\":\"10:00\",\"end_time\":\"11:00\",\"all_day\":false,\"notes\":\"\(long)\"}],\"reminders\":[]}"
        let x = try #require(AgendaExtraction.parse(json, localZone: london))
        #expect(x.events.first?.title == "Line one two")
        #expect(x.events.first?.notes.count == 500)
        let longTitle = AgendaExtraction.parse("{\"events\":[],\"reminders\":[{\"title\":\"\(long)\"}]}", localZone: london)
        #expect(longTitle?.reminders.first?.title.count == 200)
    }
}

@Suite struct AgendaImageExtractorTests {
    let london = TimeZone(identifier: "Europe/London")!
    let now = Date(timeIntervalSince1970: 1_796_000_400)

    func extractor(route: ModelRoute = .llamaCpp(model: "qwen2.5-vl-test", port: 18086),
                   _ reply: @escaping @Sendable (ModelRequest) async throws -> ModelResponse) throws -> AgendaImageExtractor {
        AgendaImageExtractor(model: try ConfiguredModel(route: route, provider: VisionFakeProvider(reply: reply), consent: nil), database: nil)
    }

    @Test func sendsOneScaledImageWithTheSchemaAndToday() async throws {
        let e = try extractor { request in
            let m = try #require(request.messages.first)
            #expect(m.images.count == 1)
            #expect(m.images.first?.mediaType == "image/jpeg")
            #expect(m.text.contains("Europe/London"))
            if case .jsonSchema(let s) = request.format { #expect(String(decoding: s, as: UTF8.self) == AgendaImagePrompt.schemaJSON) }
            else { Issue.record("expected a JSON schema") }
            return reply(#"{"events":[{"title":"Stand-up","date":"2026-12-14","start_time":"09:00","end_time":"09:15","all_day":false,"time_zone":null,"location":"","call_platform":"Teams","notes":""}],"reminders":[]}"#)
        }
        let r = await e.extract(fixturePNG(width: 40, height: 30), now: now, timeZone: london)
        guard case .extracted(let x) = r else { Issue.record("expected events, got \(r)"); return }
        #expect(x.events.first?.callPlatform == .teams)
    }

    @Test func imageIsScaledToTheLimit() throws {
        let big = try #require(AgendaImage.prepare(fixturePNG(width: 3200, height: 1800)))
        let src = try #require(CGImageSourceCreateWithData(big.data as CFData, nil))
        let props = try #require(CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [CFString: Any])
        #expect(props[kCGImagePropertyPixelWidth] as? Int == 1600)
        #expect(props[kCGImagePropertyPixelHeight] as? Int == 900)
        #expect(AgendaImage.prepare(Data("not an image".utf8)) == nil)
    }

    @Test func aiOffSendsNothing() async {
        let off = AgendaImageExtractor(model: nil, database: nil)
        #expect(await off.extract(fixturePNG(width: 10, height: 10), now: now, timeZone: london) == .aiOff)
        #expect(AgendaImageResult.aiOff.message?.contains("AI is off") == true)
    }

    @Test func onDeviceModelsAreRefusedBeforeSending() async throws {
        let e = try extractor(route: .appleOnDevice) { _ in
            Issue.record("an on-device model must not be sent an image")
            return reply("{}")
        }
        let r = await e.extract(fixturePNG(width: 10, height: 10), now: now, timeZone: london)
        #expect(r == .needsVisionModel(VisionSupport.suggestion))
        #expect(!VisionSupport.accepts(.builtIn))
        #expect(VisionSupport.accepts(.anthropic(model: "claude-sonnet-5-5")))
    }

    @Test func failuresStayApart() async throws {
        let png = fixturePNG(width: 10, height: 10)
        let textOnly = try extractor { _ in throw ModelError.http(status: 400, message: "This model does not support image input") }
        #expect(await textOnly.extract(png, now: now, timeZone: london) == .needsVisionModel(VisionSupport.suggestion))
        let busy = try extractor { _ in throw ModelError.rateLimited(retryAfter: nil) }
        guard case .failed = await busy.extract(png, now: now, timeZone: london) else { Issue.record("expected failed"); return }
        let nothing = try extractor { _ in reply(#"{"events":[],"reminders":[]}"#) }
        #expect(await nothing.extract(png, now: now, timeZone: london) == .nothingFound)
        let garbled = try extractor { _ in reply("Sorry, no JSON") }
        #expect(await garbled.extract(png, now: now, timeZone: london) == .failed("The model's answer could not be read."))
        let unreadable = try extractor { _ in reply("{}") }
        #expect(await unreadable.extract(Data([1, 2, 3]), now: now, timeZone: london) == .unreadableImage)
    }
}
