// An invitation's first event (VEVENT) for the reader's event card: title, start, end, all-day and location. Read from
// the stored .ics text only. Adding it to Calendar stays a separate, explicit action.

import Foundation

public struct CalendarInvite: Sendable, Hashable {
    public var title: String
    public var start: Date
    public var end: Date?
    public var allDay: Bool
    public var location: String
    /// REQUEST, CANCEL, PUBLISH … when the file says.
    public var method: String

    public init(title: String, start: Date, end: Date? = nil, allDay: Bool = false, location: String = "", method: String = "") {
        self.title = title; self.start = start; self.end = end; self.allDay = allDay; self.location = location; self.method = method
    }

    /// The first VEVENT with a start, or nil. Floating times are read in `timeZone`; TZID names known to the system are
    /// honoured; UTC times ("Z") are UTC.
    public static func parse(_ ics: String, timeZone: TimeZone = .current) -> CalendarInvite? {
        let lines = unfold(ics)
        var method = ""
        var inEvent = false
        var fields: [String: (params: [String: String], value: String)] = [:]
        for line in lines {
            guard let colon = line.firstIndex(of: ":") else { continue }
            let head = String(line[..<colon])
            let value = String(line[line.index(after: colon)...])
            let parts = head.split(separator: ";").map(String.init)
            let name = parts.first?.uppercased() ?? ""
            var params: [String: String] = [:]
            for p in parts.dropFirst() {
                let kv = p.split(separator: "=", maxSplits: 1).map(String.init)
                if kv.count == 2 { params[kv[0].uppercased()] = kv[1].trimmingCharacters(in: CharacterSet(charactersIn: "\"")) }
            }
            switch name {
            case "METHOD" where !inEvent: method = value.uppercased()
            case "BEGIN" where value.uppercased() == "VEVENT": inEvent = true; fields = [:]
            case "END" where value.uppercased() == "VEVENT":
                if let invite = make(fields, method: method, timeZone: timeZone) { return invite }
                inEvent = false
            default:
                if inEvent, fields[name] == nil { fields[name] = (params, value) }
            }
        }
        return nil
    }

    static func make(_ f: [String: (params: [String: String], value: String)], method: String, timeZone: TimeZone) -> CalendarInvite? {
        guard let s = f["DTSTART"], let (start, allDay) = date(s.value, params: s.params, timeZone: timeZone) else { return nil }
        let end = f["DTEND"].flatMap { date($0.value, params: $0.params, timeZone: timeZone)?.0 }
        let title = unescape(f["SUMMARY"]?.value ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return CalendarInvite(title: title.isEmpty ? "Invitation" : String(title.prefix(200)), start: start, end: end, allDay: allDay,
                              location: String(unescape(f["LOCATION"]?.value ?? "").prefix(200)), method: method)
    }

    /// RFC 5545 line unfolding: a line starting with a space or tab continues the previous one.
    static func unfold(_ s: String) -> [String] {
        var out: [String] = []
        for raw in s.replacingOccurrences(of: "\r\n", with: "\n").split(separator: "\n", omittingEmptySubsequences: false) {
            if let c = raw.first, c == " " || c == "\t", !out.isEmpty { out[out.count - 1] += raw.dropFirst() } else { out.append(String(raw)) }
        }
        return out
    }

    static func unescape(_ s: String) -> String {
        s.replacingOccurrences(of: "\\n", with: " ").replacingOccurrences(of: "\\N", with: " ")
            .replacingOccurrences(of: "\\,", with: ",").replacingOccurrences(of: "\\;", with: ";")
            .replacingOccurrences(of: "\\\\", with: "\\")
    }

    static func date(_ v: String, params: [String: String], timeZone: TimeZone) -> (Date, Bool)? {
        let value = v.trimmingCharacters(in: .whitespaces)
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.calendar = Calendar(identifier: .gregorian)
        if params["VALUE"]?.uppercased() == "DATE" || (value.count == 8 && value.allSatisfy(\.isNumber)) {
            f.timeZone = timeZone
            f.dateFormat = "yyyyMMdd"
            return f.date(from: String(value.prefix(8))).map { ($0, true) }
        }
        if value.hasSuffix("Z") {
            f.timeZone = TimeZone(identifier: "UTC")
            f.dateFormat = "yyyyMMdd'T'HHmmss'Z'"
        } else {
            f.timeZone = params["TZID"].flatMap { TimeZone(identifier: $0) } ?? timeZone
            f.dateFormat = "yyyyMMdd'T'HHmmss"
        }
        return f.date(from: value).map { ($0, false) }
    }
}
