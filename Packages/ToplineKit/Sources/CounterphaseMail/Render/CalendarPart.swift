// R2-B: the first text/calendar part of a message (an invitation or an attached .ics), for the "Add to Calendar"
// smart action. Read from the stored raw message only; nothing is fetched.

import Foundation

extension MailMIME {
    /// The text of the first `text/calendar` part or `.ics` attachment, capped at 256 KB; nil when there is none.
    public static func calendarText(_ raw: Data) -> String? {
        var budget = maxParts
        return findCalendar(Entity(ArraySlice(raw)), depth: 0, budget: &budget)
    }

    private static func findCalendar(_ e: Entity, depth: Int, budget: inout Int) -> String? {
        guard budget > 0 else { return nil }
        budget -= 1
        let (ctype, params) = e.contentType
        if ctype.hasPrefix("multipart/") {
            guard let boundary = params["boundary"], !boundary.isEmpty, depth < maxDepth else { return nil }
            for child in split(e.body, boundary: boundary) {
                if let found = findCalendar(Entity(child), depth: depth + 1, budget: &budget) { return found }
            }
            return nil
        }
        let isICS = ctype == "text/calendar" || ctype == "application/ics"
            || (e.filename?.lowercased().hasSuffix(".ics") ?? false)
        guard isICS else { return nil }
        let bytes = e.decodedBytes
        guard bytes.count <= 262_144 else { return nil }
        let text = String(decoding: bytes, as: UTF8.self)
        return text.contains("BEGIN:VCALENDAR") ? text : nil
    }
}
