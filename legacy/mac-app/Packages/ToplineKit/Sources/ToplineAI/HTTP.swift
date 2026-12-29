import Foundation
import ToplineCore

/// Shared HTTP helpers for providers. `URLSession` is injected so tests can stub responses.
enum HTTP {
    static func json(_ object: [String: Any]) throws -> Data {
        try JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])
    }

    static func object(_ data: Data) throws -> [String: Any] {
        guard let object = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw ModelError.decoding("Expected a JSON object")
        }
        return object
    }

    /// Maps non-2xx responses to `ModelError`. `body` is read for the error message only.
    static func check(_ response: URLResponse, body: Data?) throws {
        guard let http = response as? HTTPURLResponse else { throw ModelError.transport("Not an HTTP response") }
        guard !(200..<300).contains(http.statusCode) else { return }
        if http.statusCode == 429, !isQuotaExhausted(body) {
            throw ModelError.rateLimited(retryAfter: RetryHint.seconds(http.allHeaderFields, now: Date()))
        }
        var message = HTTPURLResponse.localizedString(forStatusCode: http.statusCode)
        if let body, let object = try? object(body) {
            if let error = object["error"] as? [String: Any], let text = error["message"] as? String { message = text }
            else if let text = object["error"] as? String { message = text }
        }
        throw ModelError.http(status: http.statusCode, message: message)
    }

    /// OpenAI reports an empty prepaid balance as HTTP 429 `insufficient_quota`. Retrying cannot help, so
    /// it surfaces as a plain HTTP error carrying the provider's message instead of a rate limit.
    static func isQuotaExhausted(_ body: Data?) -> Bool {
        guard let body, let error = (try? object(body))?["error"] as? [String: Any] else { return false }
        return error["type"] as? String == "insufficient_quota" || error["code"] as? String == "insufficient_quota"
            || error["code"] as? String == "credit_balance_exhausted"
    }

    /// Reads an SSE stream and yields each `data:` payload. Ignores comments and `event:` lines
    /// because both APIs we use repeat the event type inside the JSON payload.
    static func serverSentEvents(_ bytes: URLSession.AsyncBytes) -> AsyncThrowingStream<String, any Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    for try await line in bytes.lines {
                        guard line.hasPrefix("data:") else { continue }
                        let payload = line.dropFirst(5).trimmingCharacters(in: .whitespaces)
                        if !payload.isEmpty { continuation.yield(payload) }
                    }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    static func errorBody(_ bytes: URLSession.AsyncBytes) async -> Data {
        var data = Data()
        do { for try await byte in bytes { data.append(byte); if data.count > 64_000 { break } } } catch {}
        return data
    }
}

/// How long a provider asks to wait after a rate limit, from whichever header it sends: `Retry-After` (seconds or an
/// HTTP date), Anthropic's `anthropic-ratelimit-*-reset` (RFC 3339 times) or OpenAI's `x-ratelimit-reset-*`
/// (durations such as `1s`, `6m0s`, `20ms`). The longest wait named wins; nil when none is readable.
public enum RetryHint {
    public static func seconds(_ headers: [AnyHashable: Any], now: Date) -> TimeInterval? {
        var fields: [String: String] = [:]
        for (k, v) in headers {
            guard let key = (k as? String)?.lowercased() else { continue }
            fields[key] = (v as? String) ?? "\(v)"
        }
        var waits: [TimeInterval] = []
        if let value = fields["retry-after"]?.trimmingCharacters(in: .whitespaces) {
            if let s = TimeInterval(value) { waits.append(s) } else if let d = httpDate(value) { waits.append(d.timeIntervalSince(now)) }
        }
        for (key, value) in fields where key.hasPrefix("anthropic-ratelimit-") && key.hasSuffix("-reset") {
            if let d = rfc3339(value) { waits.append(d.timeIntervalSince(now)) }
        }
        for (key, value) in fields where key.hasPrefix("x-ratelimit-reset") {
            if let s = duration(value) { waits.append(s) }
        }
        return waits.filter { $0 > 0 && $0.isFinite }.max()
    }

    static func httpDate(_ s: String) -> Date? {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(identifier: "GMT")
        f.dateFormat = "EEE, dd MMM yyyy HH:mm:ss zzz"
        return f.date(from: s)
    }

    static func rfc3339(_ s: String) -> Date? {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = f.date(from: s) { return d }
        f.formatOptions = [.withInternetDateTime]
        return f.date(from: s)
    }

    /// "1s", "6m0s", "1h2m3.5s", "20ms" → seconds. A bare number is seconds.
    public static func duration(_ s: String) -> TimeInterval? {
        let text = s.trimmingCharacters(in: .whitespaces).lowercased()
        if let plain = TimeInterval(text) { return plain }
        var total: TimeInterval = 0
        var number = ""
        var matched = false
        var i = text.startIndex
        while i < text.endIndex {
            let c = text[i]
            if c.isNumber || c == "." { number.append(c); i = text.index(after: i); continue }
            guard let n = TimeInterval(number) else { return nil }
            let rest = text[i...]
            if rest.hasPrefix("ms") { total += n / 1000; i = text.index(i, offsetBy: 2) }
            else if c == "h" { total += n * 3600; i = text.index(after: i) }
            else if c == "m" { total += n * 60; i = text.index(after: i) }
            else if c == "s" { total += n; i = text.index(after: i) }
            else { return nil }
            number = ""
            matched = true
        }
        guard number.isEmpty, matched else { return nil }
        return total
    }
}
