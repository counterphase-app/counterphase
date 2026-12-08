// Attachments for the reader's strip: name, type and size of each attached part, read from the stored raw message
// only. Nothing is fetched: a part cut off by the sync cap (1.5 MB) is listed as incomplete and cannot be previewed.

import Foundation

/// One attached file, as the reader lists it.
public struct MailAttachment: Sendable, Hashable, Identifiable {
    /// Its position among the message's attachments (stable for the same raw bytes).
    public var index: Int
    public var name: String
    /// The lowercased MIME type.
    public var type: String
    /// Decoded size in bytes; for an incomplete part, what was kept.
    public var size: Int
    /// False when the stored message was cut off inside or before the end of this part.
    public var complete: Bool

    public var id: Int { index }
    public var isCalendar: Bool { type == "text/calendar" || type == "application/ics" || name.lowercased().hasSuffix(".ics") }
    public var isImage: Bool { type.hasPrefix("image/") }

    public init(index: Int, name: String, type: String, size: Int, complete: Bool = true) {
        self.index = index; self.name = name; self.type = type; self.size = size; self.complete = complete
    }
}

extension MailMIME {
    /// The message's attachments in order. `truncated` says the stored bytes end before the message did, so the last
    /// part found may be partial.
    public static func attachmentList(_ raw: Data, truncated: Bool = false) -> [MailAttachment] {
        var out: [MailAttachment] = []
        var budget = maxParts
        walkAttachments(Entity(ArraySlice(raw)), depth: 0, budget: &budget) { e, name, type in
            out.append(MailAttachment(index: out.count, name: name, type: type, size: e.decodedBytes.count))
            return false
        }
        if truncated, !out.isEmpty { out[out.count - 1].complete = false }
        return out
    }

    /// The decoded bytes of attachment `index`, or nil when there is no such part.
    public static func attachmentData(_ raw: Data, index: Int) -> Data? {
        var found: Data?
        var n = 0
        var budget = maxParts
        walkAttachments(Entity(ArraySlice(raw)), depth: 0, budget: &budget) { e, _, _ in
            defer { n += 1 }
            guard n == index else { return false }
            found = Data(e.decodedBytes)
            return true
        }
        return found
    }

    /// Visits each attached part as `extract` counts them (inline body parts and cid images are not attachments).
    /// The visitor returns true to stop.
    @discardableResult
    private static func walkAttachments(_ e: Entity, depth: Int, budget: inout Int,
                                        _ visit: (Entity, String, String) -> Bool) -> Bool {
        guard budget > 0 else { return true }
        budget -= 1
        let (ctype, params) = e.contentType
        let disposition = e.disposition
        if ctype.hasPrefix("multipart/") {
            guard let boundary = params["boundary"], !boundary.isEmpty, depth < maxDepth else { return false }
            for child in split(e.body, boundary: boundary) {
                if walkAttachments(Entity(child), depth: depth + 1, budget: &budget, visit) { return true }
            }
            return false
        }
        if ctype == "message/rfc822" {
            if disposition == "attachment" || e.filename != nil {
                return visit(e, String((e.filename ?? "Forwarded message.eml").prefix(120)), ctype)
            }
            guard depth < maxDepth else { return false }
            return walkAttachments(Entity(ArraySlice(e.decodedBytes)), depth: depth + 1, budget: &budget, visit)
        }
        let name = e.filename
        let cid = (e.header("content-id") ?? "").trimmingCharacters(in: .whitespaces)
        if (ctype == "text/html" || ctype == "text/plain"), disposition != "attachment", name == nil { return false }
        if safeImages.contains(ctype), !cid.isEmpty, disposition != "attachment" { return false }
        guard disposition == "attachment" || name != nil || ctype == "text/calendar" else { return false }
        return visit(e, String((name ?? defaultName(ctype)).prefix(120)), ctype)
    }

    static func defaultName(_ type: String) -> String {
        switch type {
        case "text/calendar", "application/ics": "invite.ics"
        case "application/pdf": "document.pdf"
        default: type
        }
    }
}

/// How the strip writes sizes and picks icons. Pure, en-GB, decimal units as Finder shows them.
public enum AttachmentFormat {
    /// "820 bytes", "12 KB", "1.4 MB", "2.1 GB".
    public static func size(_ bytes: Int) -> String {
        let b = max(bytes, 0)
        if b < 1000 { return b == 1 ? "1 byte" : "\(b) bytes" }
        let units = ["KB", "MB", "GB", "TB"]
        var value = Double(b) / 1000
        var unit = 0
        while value.rounded() >= 1000, unit < units.count - 1 { value /= 1000; unit += 1 }
        if value < 9.95 {
            let r = (value * 10).rounded() / 10
            return (r == r.rounded() ? String(Int(r)) : String(format: "%.1f", r)) + " " + units[unit]
        }
        return "\(Int(value.rounded())) \(units[unit])"
    }

    /// An SF Symbol for the file's kind.
    public static func symbol(name: String, type: String) -> String {
        let ext = (name.split(separator: ".").last.map(String.init) ?? "").lowercased()
        if type.hasPrefix("image/") || ["png", "jpg", "jpeg", "gif", "heic", "webp", "tiff"].contains(ext) { return "photo" }
        if ext == "ics" || type == "text/calendar" { return "calendar" }
        if ext == "pdf" || type == "application/pdf" { return "doc.richtext" }
        if ["xls", "xlsx", "csv", "numbers"].contains(ext) { return "tablecells" }
        if ["ppt", "pptx", "key"].contains(ext) { return "rectangle.on.rectangle" }
        if ["zip", "gz", "tar", "7z", "rar"].contains(ext) { return "doc.zipper" }
        if ["mp3", "m4a", "wav", "aac"].contains(ext) || type.hasPrefix("audio/") { return "waveform" }
        if ["mov", "mp4", "m4v"].contains(ext) || type.hasPrefix("video/") { return "film" }
        if type == "message/rfc822" || ext == "eml" { return "envelope" }
        return "doc.text"
    }

    /// A file name safe to write in a folder: no path separators or control characters, never empty or hidden.
    public static func safeFileName(_ name: String) -> String {
        let cleaned = String(name.unicodeScalars.map { s -> Character in
            s.value < 32 || s.value == 127 || "/\\:".unicodeScalars.contains(s) ? "_" : Character(s)
        }).trimmingCharacters(in: .whitespacesAndNewlines)
        let noDots = cleaned.drop(while: { $0 == "." })
        return noDots.isEmpty ? "attachment" : String(noDots.prefix(120))
    }
}
