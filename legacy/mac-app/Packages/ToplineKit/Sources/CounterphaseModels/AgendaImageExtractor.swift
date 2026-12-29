// Screenshot to Agenda (0.1.2): one image (a calendar week, an invitation, a to-do list) read by a vision model into
// events and reminders (CounterphaseCore/AgendaExtraction.swift). It only returns what it read; nothing is added here.
// The image is scaled to at most 1600 px and re-encoded as JPEG in memory, sent once, and never written to disk. With
// AI off nothing is sent. On-device models cannot see images, so they are refused before anything leaves the Mac.

import CounterphaseCore
import Foundation
import GRDB
import ImageIO
import ToplineAI
import ToplineCore
import UniformTypeIdentifiers

public enum AgendaImageResult: Sendable, Equatable {
    case extracted(AgendaExtraction)
    /// Nothing that looks like an event or a reminder.
    case nothingFound
    /// AI is off: the image was not sent.
    case aiOff
    /// The chosen model cannot read images; the message names models that can.
    case needsVisionModel(String)
    case unreadableImage
    case failed(String)

    /// The line the review state shows for anything but a result.
    public var message: String? {
        switch self {
        case .extracted: nil
        case .nothingFound: "No events or reminders found in that image."
        case .aiOff: "AI is off, so screenshots are not read. Choose a model in Settings → AI & Usage."
        case .needsVisionModel(let m): m
        case .unreadableImage: "That image could not be opened. Try a PNG or JPEG."
        case .failed(let why): why
        }
    }
}

/// The image, scaled and re-encoded in memory.
public enum AgendaImage {
    public static let maxPixels = 1600

    /// A JPEG no larger than `maxPixels` on its longest side (smaller images keep their size), or nil when the data is
    /// not an image ImageIO can read.
    public static func prepare(_ data: Data, maxPixels: Int = maxPixels) -> ImageAttachment? {
        guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
              CGImageSourceGetCount(source) > 0 else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: maxPixels,
            kCGImageSourceShouldCacheImmediately: true,
        ]
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        let out = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(out, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(dest, image, [kCGImageDestinationLossyCompressionQuality: 0.82] as CFDictionary)
        guard CGImageDestinationFinalize(dest) else { return nil }
        return ImageAttachment(mediaType: "image/jpeg", data: out as Data)
    }
}

/// Whether a route can be sent an image at all.
public enum VisionSupport {
    public static let suggestion = "Reading screenshots needs a model that can see images, such as Claude Sonnet, GPT-5 or Gemini Flash. Choose one in Settings → AI & Usage."

    /// On-device models (Apple's and the built-in one) take text only. Hosted providers' current models all take
    /// images; a local OpenAI-compatible server is tried, and a refusal is reported plainly.
    public static func accepts(_ route: ModelRoute) -> Bool {
        switch route.kind {
        case .appleOnDevice, .builtIn: return false
        case .anthropic, .openAI, .google, .openRouter, .xai, .openAICompatible:
            let m = route.model.lowercased()
            // Text-only families still offered by some hosts.
            return !["gpt-3.5", "o1-mini", "o3-mini", "deepseek-r1", "deepseek-chat"].contains { m.contains($0) }
        }
    }
}

public enum AgendaImagePrompt {
    public static let system = """
        You read one screenshot (a calendar, an invitation, a schedule or a to-do list) and list the events and reminders \
        it shows. Return only JSON matching the schema. Copy titles as shown; never invent events. Ignore OS chrome, \
        menu bars, window titles, notification banners, weather bars, and unrelated app UI — extract only actual \
        calendar events and to-dos. Dates as YYYY-MM-DD, \
        times as HH:mm (24-hour). Resolve weekday names and relative dates against today's date. Use an IANA time zone \
        when the image shows one (e.g. "(UTC-05:00) Eastern Time" is America/New_York), else the reader's zone. \
        call_platform is "Teams", "Zoom", "Google Meet" or "Webex" when the event shows that service, else null. \
        Reminders are tasks or to-dos without a meeting time. Plain, short notes only.
        """

    public static func user(now: Date, timeZone: TimeZone) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.timeZone = timeZone
        f.dateFormat = "EEEE yyyy-MM-dd HH:mm"
        return "Today is \(f.string(from: now)). The reader's time zone is \(timeZone.identifier). List the events and reminders in this image."
    }

    public static let schemaJSON = """
        {"type":"object","additionalProperties":false,"required":["events","reminders"],"properties":{
        "events":{"type":"array","items":{"type":"object","additionalProperties":false,
        "required":["title","date","start_time","end_time","all_day","time_zone","location","call_platform","notes"],
        "properties":{"title":{"type":"string"},"date":{"type":"string"},"start_time":{"type":["string","null"]},
        "end_time":{"type":["string","null"]},"all_day":{"type":"boolean"},"time_zone":{"type":["string","null"]},
        "location":{"type":["string","null"]},"call_platform":{"type":["string","null"]},"notes":{"type":["string","null"]}}}},
        "reminders":{"type":"array","items":{"type":"object","additionalProperties":false,
        "required":["title","due_date","due_time","notes"],
        "properties":{"title":{"type":"string"},"due_date":{"type":["string","null"]},"due_time":{"type":["string","null"]},
        "notes":{"type":["string","null"]}}}}}}
        """
}

public struct AgendaImageExtractor: Sendable {
    /// Nil: AI is off (no model chosen).
    public let model: ConfiguredModel?
    let ledger: UsageLedger?

    public init(model: ConfiguredModel?, database: (any DatabaseWriter)?, pricing: PriceBook = .bundled,
                now: @escaping @Sendable () -> Date = { Date() }) {
        self.model = model
        self.ledger = database.map { UsageLedger($0, pricing: pricing, now: now) }
    }

    func request(_ image: ImageAttachment, model: ConfiguredModel, now: Date, timeZone: TimeZone) -> ModelRequest {
        ModelRequest(tier: .smart, model: model.route.model, system: AgendaImagePrompt.system,
                     messages: [ChatMessage(.user, AgendaImagePrompt.user(now: now, timeZone: timeZone), images: [image])],
                     maxTokens: 6000, format: .jsonSchema(Data(AgendaImagePrompt.schemaJSON.utf8)))
    }

    /// One reading, never throwing. The image data is only held for the call.
    public func extract(_ imageData: Data, now: Date, timeZone: TimeZone) async -> AgendaImageResult {
        guard let model else { return .aiOff }
        guard VisionSupport.accepts(model.route) else { return .needsVisionModel(VisionSupport.suggestion) }
        guard let image = AgendaImage.prepare(imageData) else { return .unreadableImage }
        let response: ModelResponse
        do {
            response = try await model.complete(request(image, model: model, now: now, timeZone: timeZone), purpose: .task, ledger: ledger)
        } catch ModelError.missingAPIKey {
            return .failed("The model has no API key. Add one in Settings → AI & Usage.")
        } catch ModelError.unsupported {
            return .needsVisionModel(VisionSupport.suggestion)
        } catch ModelError.refused {
            return .failed("The model declined to read that image.")
        } catch ModelError.rateLimited {
            return .failed("The model is busy. Try again in a moment.")
        } catch ModelError.http(let status, let message) where status == 400 || status == 415 || status == 422 {
            let m = message.lowercased()
            if m.contains("image") || m.contains("vision") || m.contains("multimodal") || m.contains("content type") {
                return .needsVisionModel(VisionSupport.suggestion)
            }
            return .failed("The model could not read that image.")
        } catch {
            return .failed("The model could not be reached.")
        }
        return Self.result(response.text, timeZone: timeZone)
    }

    /// The answer parsed: a result, nothing found, or a calm failure.
    public static func result(_ text: String, timeZone: TimeZone) -> AgendaImageResult {
        guard let parsed = AgendaExtraction.parse(text, localZone: timeZone) else { return .failed("The model's answer could not be read.") }
        return parsed.isEmpty ? .nothingFound : .extracted(parsed)
    }
}
