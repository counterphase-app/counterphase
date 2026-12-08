// Rich text formatting, inline image/GIF attachments, file attachments, and HTML export for
// Counterphase's email composers (both Reply and New Mail).

import SwiftUI
import CounterphaseMail
#if os(macOS)
import AppKit
import UniformTypeIdentifiers
#endif

/// Result of exporting the rich composer buffer for sending or saving to Drafts.
public struct ComposedBody: Equatable, Sendable {
    public var plain: String
    public var html: String?
    public var inlineImages: [OutgoingAttachment]

    public init(plain: String, html: String? = nil, inlineImages: [OutgoingAttachment] = []) {
        self.plain = plain
        self.html = html
        self.inlineImages = inlineImages
    }
}

#if os(macOS)
/// An inline image or GIF embedded in `ComposeNSTextView`, preserving its original bytes and CID for MIME export.
final class InlineImageTextAttachment: NSTextAttachment {
    let attachment: OutgoingAttachment

    init(attachment: OutgoingAttachment, previewImage: NSImage) {
        self.attachment = attachment
        super.init(data: nil, ofType: nil)
        let scaled = Self.scaledPreview(previewImage, maxWidth: 360, maxHeight: 240)
        self.image = scaled
        self.bounds = CGRect(origin: .zero, size: scaled.size)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) not supported") }

    private static func scaledPreview(_ img: NSImage, maxWidth: CGFloat, maxHeight: CGFloat) -> NSImage {
        let sz = img.size
        guard sz.width > 0, sz.height > 0 else { return img }
        let ratio = min(1, min(maxWidth / sz.width, maxHeight / sz.height))
        let target = NSSize(width: max(24, floor(sz.width * ratio)), height: max(24, floor(sz.height * ratio)))
        if ratio >= 0.99 { return img }
        let out = NSImage(size: target)
        out.lockFocus()
        img.draw(in: NSRect(origin: .zero, size: target), from: .zero, operation: .copy, fraction: 1)
        out.unlockFocus()
        return out
    }
}

/// Bridges SwiftUI formatting toolbar buttons with the active `ComposeNSTextView`.
@MainActor @Observable
final class ComposeEditorController {
    var isBold = false
    var isItalic = false
    var isUnderline = false
    var showLinkPopover = false
    var linkURL = ""
    var linkText = ""
    var inlineImageCount = 0

    @ObservationIgnored weak var textView: ComposeNSTextView?
    @ObservationIgnored var onChanged: (() -> Void)?

    func syncSelectionState() {
        guard let tv = textView else { return }
        let attrs: [NSAttributedString.Key: Any]
        let range = tv.selectedRange()
        if range.length > 0, let storage = tv.textStorage, range.location < storage.length {
            attrs = storage.attributes(at: range.location, effectiveRange: nil)
        } else {
            attrs = tv.typingAttributes
        }
        let font = (attrs[.font] as? NSFont) ?? tv.baseFont
        let traits = NSFontManager.shared.traits(of: font)
        isBold = traits.contains(.boldFontMask)
        isItalic = traits.contains(.italicFontMask)
        let underline = (attrs[.underlineStyle] as? Int) ?? 0
        isUnderline = underline != 0
        inlineImageCount = countInlineImages()
    }

    func toggleBold() {
        toggleFontTrait(.boldFontMask)
    }

    func toggleItalic() {
        toggleFontTrait(.italicFontMask)
    }

    func toggleUnderline() {
        guard let tv = textView, let storage = tv.textStorage else { return }
        let range = tv.selectedRange()
        let nextStyle: Int = isUnderline ? 0 : NSUnderlineStyle.single.rawValue
        if range.length > 0 {
            storage.beginEditing()
            if nextStyle == 0 {
                storage.removeAttribute(.underlineStyle, range: range)
            } else {
                storage.addAttribute(.underlineStyle, value: nextStyle, range: range)
            }
            storage.endEditing()
            tv.didChangeText()
        } else {
            var typing = tv.typingAttributes
            if nextStyle == 0 {
                typing.removeValue(forKey: .underlineStyle)
            } else {
                typing[.underlineStyle] = nextStyle
            }
            tv.typingAttributes = typing
        }
        syncSelectionState()
        onChanged?()
    }

    func toggleBulletList() {
        guard let tv = textView, let storage = tv.textStorage else { return }
        let ns = storage.string as NSString
        let range = tv.selectedRange()
        let lineRange = ns.lineRange(for: range)
        let lineText = ns.substring(with: lineRange)
        let lines = lineText.components(separatedBy: "\n")
        let allBulleted = lines.filter { !$0.isEmpty }.allSatisfy { $0.hasPrefix("• ") }
        let updated = lines.map { line -> String in
            if line.isEmpty { return line }
            if allBulleted {
                return line.hasPrefix("• ") ? String(line.dropFirst(2)) : line
            }
            return line.hasPrefix("• ") ? line : "• " + line
        }.joined(separator: "\n")
        if tv.shouldChangeText(in: lineRange, replacementString: updated) {
            storage.replaceCharacters(in: lineRange, with: updated)
            tv.didChangeText()
            tv.setSelectedRange(NSRange(location: lineRange.location + (updated as NSString).length, length: 0))
            onChanged?()
        }
    }

    func openLinkEditor() {
        guard let tv = textView else { return }
        let range = tv.selectedRange()
        if range.length > 0, let storage = tv.textStorage {
            linkText = (storage.string as NSString).substring(with: range)
            if let existing = storage.attribute(.link, at: range.location, effectiveRange: nil) {
                linkURL = (existing as? URL)?.absoluteString ?? (existing as? String) ?? ""
            } else {
                linkURL = ""
            }
        } else {
            linkText = ""
            linkURL = ""
        }
        showLinkPopover = true
    }

    func applyLink() {
        let rawURL = linkURL.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !rawURL.isEmpty else { showLinkPopover = false; return }
        let normalized = rawURL.contains("://") || rawURL.lowercased().hasPrefix("mailto:") ? rawURL : "https://" + rawURL
        guard let url = URL(string: normalized), let tv = textView, let storage = tv.textStorage else {
            showLinkPopover = false
            return
        }
        let label = linkText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? normalized : linkText.trimmingCharacters(in: .whitespacesAndNewlines)
        let range = tv.selectedRange()
        var attrs = tv.typingAttributes
        attrs[.font] = attrs[.font] ?? tv.baseFont
        attrs[.link] = url
        attrs[.foregroundColor] = NSColor.linkColor
        attrs[.underlineStyle] = NSUnderlineStyle.single.rawValue
        let attrStr = NSAttributedString(string: label, attributes: attrs)
        if tv.shouldChangeText(in: range, replacementString: label) {
            storage.replaceCharacters(in: range, with: attrStr)
            tv.didChangeText()
            let after = range.location + (label as NSString).length
            tv.setSelectedRange(NSRange(location: after, length: 0))
            // Reset typing attributes after link so subsequent typing isn't linked.
            var reset = tv.typingAttributes
            reset.removeValue(forKey: .link)
            reset.removeValue(forKey: .underlineStyle)
            reset[.foregroundColor] = tv.inkColor
            tv.typingAttributes = reset
            onChanged?()
        }
        showLinkPopover = false
    }

    func insertInlineImage(_ attachment: OutgoingAttachment, preview: NSImage) {
        guard let tv = textView, let storage = tv.textStorage else { return }
        let range = tv.selectedRange()
        let textAttachment = InlineImageTextAttachment(attachment: attachment, previewImage: preview)
        let attrStr = NSAttributedString(attachment: textAttachment)
        if tv.shouldChangeText(in: range, replacementString: "\u{FFFC}") {
            storage.replaceCharacters(in: range, with: attrStr)
            tv.didChangeText()
            tv.setSelectedRange(NSRange(location: range.location + 1, length: 0))
            tv.reportGeometry()
            syncSelectionState()
            onChanged?()
        }
    }

    func countInlineImages() -> Int {
        guard let storage = textView?.textStorage else { return 0 }
        var count = 0
        storage.enumerateAttribute(.attachment, in: NSRange(location: 0, length: storage.length)) { value, _, _ in
            if value is InlineImageTextAttachment { count += 1 }
        }
        return count
    }

    /// Exports the editor's current content into plain text + optional clean HTML + inline CID images.
    func exportBody(font: ComposeFontChoice, fontSize: Int) -> ComposedBody {
        guard let storage = textView?.textStorage else {
            return ComposedBody(plain: "")
        }
        return RichBodyExporter.export(storage, font: font, fontSize: fontSize)
    }

    private func toggleFontTrait(_ trait: NSFontTraitMask) {
        guard let tv = textView, let storage = tv.textStorage else { return }
        let fm = NSFontManager.shared
        let range = tv.selectedRange()
        let turningOn: Bool = {
            if trait == .boldFontMask { return !isBold }
            if trait == .italicFontMask { return !isItalic }
            return true
        }()
        if range.length > 0 {
            storage.beginEditing()
            storage.enumerateAttribute(.font, in: range) { value, subrange, _ in
                let current = (value as? NSFont) ?? tv.baseFont
                let updated = turningOn ? fm.convert(current, toHaveTrait: trait) : fm.convert(current, toNotHaveTrait: trait)
                storage.addAttribute(.font, value: updated, range: subrange)
            }
            storage.endEditing()
            tv.didChangeText()
        } else {
            var typing = tv.typingAttributes
            let current = (typing[.font] as? NSFont) ?? tv.baseFont
            typing[.font] = turningOn ? fm.convert(current, toHaveTrait: trait) : fm.convert(current, toNotHaveTrait: trait)
            tv.typingAttributes = typing
        }
        syncSelectionState()
        onChanged?()
    }
}

/// Pure exporter: converts an `NSAttributedString` (with bold/italic/underline/links/inline images)
/// into plain text + clean HTML + inline `OutgoingAttachment`s.
enum RichBodyExporter {
    static func export(_ attr: NSAttributedString, font: ComposeFontChoice, fontSize: Int) -> ComposedBody {
        let fullRange = NSRange(location: 0, length: attr.length)
        var plainParts: [String] = []
        var htmlParts: [String] = []
        var inlineImages: [OutgoingAttachment] = []
        var hasRichFormatting = (font != .system || fontSize != ComposeFontSize.defaultSize)

        let nsString = attr.string as NSString
        attr.enumerateAttributes(in: fullRange) { attrs, range, _ in
            if let inline = attrs[.attachment] as? InlineImageTextAttachment {
                hasRichFormatting = true
                inlineImages.append(inline.attachment)
                let cid = inline.attachment.contentID ?? inline.attachment.id.uuidString.lowercased()
                let alt = MIMEBuilder.escapeHTML(inline.attachment.filename)
                plainParts.append("[\(inline.attachment.filename)]")
                htmlParts.append("<img src=\"cid:\(cid)\" alt=\"\(alt)\" style=\"max-width:100%;height:auto;border-radius:6px;margin:4px 0;\" />")
                return
            }

            let rawChunk = nsString.substring(with: range).replacingOccurrences(of: "\u{FFFC}", with: "")
            guard !rawChunk.isEmpty else { return }
            plainParts.append(rawChunk)

            var htmlChunk = MIMEBuilder.escapeHTML(rawChunk)
                .replacingOccurrences(of: "\r\n", with: "\n")
                .replacingOccurrences(of: "\n", with: "<br>")

            let runFont = attrs[.font] as? NSFont
            let traits = runFont.map { NSFontManager.shared.traits(of: $0) } ?? []
            let bold = traits.contains(.boldFontMask)
            let italic = traits.contains(.italicFontMask)
            let underline = ((attrs[.underlineStyle] as? Int) ?? 0) != 0
            let linkURL: String? = {
                if let u = attrs[.link] as? URL { return u.absoluteString }
                if let s = attrs[.link] as? String, !s.isEmpty { return s }
                return nil
            }()

            if bold { hasRichFormatting = true; htmlChunk = "<strong>\(htmlChunk)</strong>" }
            if italic { hasRichFormatting = true; htmlChunk = "<em>\(htmlChunk)</em>" }
            if underline && linkURL == nil { hasRichFormatting = true; htmlChunk = "<u>\(htmlChunk)</u>" }
            if let href = linkURL {
                hasRichFormatting = true
                let safeHref = MIMEBuilder.escapeHTML(href)
                htmlChunk = "<a href=\"\(safeHref)\">\(htmlChunk)</a>"
            }
            htmlParts.append(htmlChunk)
        }

        let plain = plainParts.joined()
        guard hasRichFormatting else {
            return ComposedBody(plain: plain, html: nil, inlineImages: [])
        }
        let css = "font-family:\(font.cssFamily);font-size:\(ComposeFontSize.clamp(fontSize))px;line-height:1.45;"
        let html = "<div style=\"\(css)\">\(htmlParts.joined())</div>"
        return ComposedBody(plain: plain, html: html, inlineImages: inlineImages)
    }
}

/// Reads files or pasted images into `OutgoingAttachment` values.
enum ComposeAttachmentLoader {
    @MainActor
    static func pickFiles() -> [OutgoingAttachment] {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = true
        panel.canChooseDirectories = false
        panel.canChooseFiles = true
        panel.prompt = "Attach"
        guard panel.runModal() == .OK else { return [] }
        return panel.urls.compactMap(loadFile(at:))
    }

    @MainActor
    static func pickInlineImage() -> (OutgoingAttachment, NSImage)? {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = false
        panel.canChooseDirectories = false
        panel.canChooseFiles = true
        panel.allowedContentTypes = [.image, .gif, .png, .jpeg, .webP]
        panel.prompt = "Insert"
        guard panel.runModal() == .OK, let url = panel.url else { return nil }
        return loadInlineImage(at: url)
    }

    static func loadFile(at url: URL) -> OutgoingAttachment? {
        guard let data = try? Data(contentsOf: url), !data.isEmpty else { return nil }
        let ext = url.pathExtension
        let mime = UTType(filenameExtension: ext)?.preferredMIMEType ?? "application/octet-stream"
        return OutgoingAttachment(filename: url.lastPathComponent, mimeType: mime, data: data)
    }

    static func loadInlineImage(at url: URL) -> (OutgoingAttachment, NSImage)? {
        guard let data = try? Data(contentsOf: url), !data.isEmpty, let img = NSImage(data: data) else { return nil }
        let ext = url.pathExtension.lowercased()
        let mime = UTType(filenameExtension: ext)?.preferredMIMEType ?? (ext == "gif" ? "image/gif" : "image/png")
        let cid = UUID().uuidString.lowercased() + "@counterphase.local"
        if mime == "image/gif" {
            return (OutgoingAttachment(filename: url.lastPathComponent, mimeType: mime, data: data, contentID: cid), img)
        }
        let (optData, optMime, optExt) = optimizePhotoIfNeeded(data: data, mimeType: mime, image: img)
        let baseName = url.deletingPathExtension().lastPathComponent
        let filename = optMime == mime ? url.lastPathComponent : "\(baseName).\(optExt)"
        return (OutgoingAttachment(filename: filename, mimeType: optMime, data: optData, contentID: cid), img)
    }

    /// Reads an image or GIF from the pasteboard (preserving raw GIF animation bytes; optimising large pasted photos).
    static func inlineImage(from pb: NSPasteboard) -> (OutgoingAttachment, NSImage)? {
        let gifType = NSPasteboard.PasteboardType("com.compuserve.gif")
        if let gifData = pb.data(forType: gifType), let img = NSImage(data: gifData) {
            let cid = UUID().uuidString.lowercased() + "@counterphase.local"
            return (OutgoingAttachment(filename: "pasted.gif", mimeType: "image/gif", data: gifData, contentID: cid), img)
        }
        if let pngData = pb.data(forType: .png), let img = NSImage(data: pngData) {
            let cid = UUID().uuidString.lowercased() + "@counterphase.local"
            let (optData, optMime, optExt) = optimizePhotoIfNeeded(data: pngData, mimeType: "image/png", image: img)
            return (OutgoingAttachment(filename: "pasted.\(optExt)", mimeType: optMime, data: optData, contentID: cid), img)
        }
        let jpegType = NSPasteboard.PasteboardType("public.jpeg")
        if let jpgData = pb.data(forType: jpegType), let img = NSImage(data: jpgData) {
            let cid = UUID().uuidString.lowercased() + "@counterphase.local"
            let (optData, optMime, optExt) = optimizePhotoIfNeeded(data: jpgData, mimeType: "image/jpeg", image: img)
            return (OutgoingAttachment(filename: "pasted.\(optExt)", mimeType: optMime, data: optData, contentID: cid), img)
        }
        if let tiffData = pb.data(forType: .tiff), let rep = NSBitmapImageRep(data: tiffData),
           let pngData = rep.representation(using: .png, properties: [:]), let img = NSImage(data: pngData) {
            let cid = UUID().uuidString.lowercased() + "@counterphase.local"
            let (optData, optMime, optExt) = optimizePhotoIfNeeded(data: pngData, mimeType: "image/png", image: img)
            return (OutgoingAttachment(filename: "pasted.\(optExt)", mimeType: optMime, data: optData, contentID: cid), img)
        }
        return nil
    }

    /// Keeps small screenshots/images as-is; resizes and JPEG-compresses large inline photos (> 400 KB or > 1600 px)
    /// so emails stay fast, lightweight, and never get truncated mid-image.
    private static func optimizePhotoIfNeeded(data: Data, mimeType: String, image: NSImage) -> (Data, String, String) {
        let maxDimension: CGFloat = 1600
        let maxBytes = 400_000
        let ext = mimeType == "image/jpeg" ? "jpg" : "png"
        guard let cgImage = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
            return (data, mimeType, ext)
        }
        let w = CGFloat(cgImage.width), h = CGFloat(cgImage.height)
        guard data.count > maxBytes || max(w, h) > maxDimension else {
            return (data, mimeType, ext)
        }
        let scale = min(1, maxDimension / max(w, h))
        let targetW = max(1, Int((w * scale).rounded()))
        let targetH = max(1, Int((h * scale).rounded()))
        guard let rep = NSBitmapImageRep(
            bitmapDataPlanes: nil, pixelsWide: targetW, pixelsHigh: targetH,
            bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
            colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0
        ) else {
            return (data, mimeType, ext)
        }
        NSGraphicsContext.saveGraphicsState()
        if let ctx = NSGraphicsContext(bitmapImageRep: rep) {
            NSGraphicsContext.current = ctx
            ctx.imageInterpolation = .high
            NSColor.white.setFill()
            NSRect(x: 0, y: 0, width: targetW, height: targetH).fill()
            image.draw(in: NSRect(x: 0, y: 0, width: targetW, height: targetH), from: .zero, operation: .sourceOver, fraction: 1)
        }
        NSGraphicsContext.restoreGraphicsState()
        if let jpeg = rep.representation(using: .jpeg, properties: [.compressionFactor: 0.82]), jpeg.count < data.count {
            return (jpeg, "image/jpeg", "jpg")
        }
        return (data, mimeType, ext)
    }

    static func isImageURL(_ url: URL) -> Bool {
        guard let ut = UTType(filenameExtension: url.pathExtension) else { return false }
        return ut.conforms(to: .image) || ut.conforms(to: .gif)
    }

    static func humanSize(_ bytes: Int) -> String {
        ByteCountFormatter.string(fromByteCount: Int64(bytes), countStyle: .file)
    }
}

/// Compact formatting + attachment toolbar shown above the compose editor.
struct ComposeFormattingBar: View {
    @Environment(\.apPalette) private var p
    @Bindable var controller: ComposeEditorController
    var onAttachFiles: ([OutgoingAttachment]) -> Void

    var body: some View {
        HStack(spacing: 4) {
            formatButton("B", active: controller.isBold, bold: true, help: "Bold (⌘B)") {
                controller.toggleBold()
            }
            formatButton("I", active: controller.isItalic, italic: true, help: "Italic (⌘I)") {
                controller.toggleItalic()
            }
            formatButton("U", active: controller.isUnderline, underline: true, help: "Underline (⌘U)") {
                controller.toggleUnderline()
            }
            iconButton("link", help: "Add link (⌘K)") {
                controller.openLinkEditor()
            }
            .popover(isPresented: $controller.showLinkPopover, arrowEdge: .bottom) {
                linkPopover
            }
            iconButton("list.bullet", help: "Bulleted list") {
                controller.toggleBulletList()
            }
            Rectangle().fill(p.line).frame(width: 1, height: 14).padding(.horizontal, 4)
            iconButton("paperclip", label: "Attach", help: "Attach files (or drag and drop onto the message)") {
                let picked = ComposeAttachmentLoader.pickFiles()
                if !picked.isEmpty { onAttachFiles(picked) }
            }
            iconButton("photo", help: "Insert image or GIF into body (or paste with ⌘V)") {
                if let (att, img) = ComposeAttachmentLoader.pickInlineImage() {
                    controller.insertInlineImage(att, preview: img)
                }
            }
            Spacer(minLength: 0)
        }
    }

    private func formatButton(_ title: String, active: Bool, bold: Bool = false, italic: Bool = false, underline: Bool = false,
                              help: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(.system(size: 12.5, weight: bold ? .bold : .medium, design: italic ? .serif : .default))
                .italic(italic)
                .underline(underline)
                .foregroundStyle(active ? p.mail : p.dim)
                .frame(width: 24, height: 22)
                .background(RoundedRectangle(cornerRadius: 5, style: .continuous).fill(active ? p.mail.opacity(0.14) : .clear))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(help)
    }

    private func iconButton(_ systemImage: String, label: String? = nil, help: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 4) {
                Image(systemName: systemImage).font(.system(size: 11.5, weight: .medium))
                if let label { Text(label).font(.system(size: 12, weight: .medium)) }
            }
            .foregroundStyle(p.dim)
            .padding(.horizontal, label == nil ? 6 : 8)
            .frame(height: 22)
            .background(RoundedRectangle(cornerRadius: 5, style: .continuous).fill(p.card2.opacity(0.6)))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(help)
    }

    private var linkPopover: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Add link").font(.system(size: 13, weight: .semibold)).foregroundStyle(p.ink)
            TextField("https://example.com", text: $controller.linkURL)
                .textFieldStyle(.roundedBorder)
                .frame(width: 240)
                .onSubmit { controller.applyLink() }
            TextField("Link text (optional)", text: $controller.linkText)
                .textFieldStyle(.roundedBorder)
                .frame(width: 240)
                .onSubmit { controller.applyLink() }
            HStack {
                Spacer()
                Button("Cancel") { controller.showLinkPopover = false }
                Button("Add") { controller.applyLink() }
                    .keyboardShortcut(.defaultAction)
            }
        }
        .padding(12)
    }
}

/// Strip of attached file chips with size and remove button.
struct ComposeAttachmentStrip: View {
    @Environment(\.apPalette) private var p
    var attachments: [OutgoingAttachment]
    var editable: Bool
    var onRemove: (UUID) -> Void

    var body: some View {
        if !attachments.isEmpty {
            FlowRow(spacing: 6) {
                ForEach(attachments) { file in
                    HStack(spacing: 5) {
                        Image(systemName: symbol(for: file.mimeType))
                            .font(.system(size: 11)).foregroundStyle(p.mail)
                        Text(file.filename)
                            .font(.system(size: 12, weight: .medium)).foregroundStyle(p.ink)
                            .lineLimit(1).truncationMode(.middle)
                            .frame(maxWidth: 180, alignment: .leading)
                        Text(ComposeAttachmentLoader.humanSize(file.data.count))
                            .font(.system(size: 11)).foregroundStyle(p.faint)
                        if editable {
                            Button { onRemove(file.id) } label: {
                                Image(systemName: "xmark").font(.system(size: 8, weight: .bold)).foregroundStyle(p.faint)
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Remove \(file.filename)")
                        }
                    }
                    .padding(.horizontal, 8).padding(.vertical, 4)
                    .background(RoundedRectangle(cornerRadius: 7, style: .continuous).fill(p.card2))
                    .overlay(RoundedRectangle(cornerRadius: 7, style: .continuous).strokeBorder(p.line))
                }
            }
        }
    }

    private func symbol(for mime: String) -> String {
        if mime.hasPrefix("image/") { return "photo" }
        if mime == "application/pdf" { return "doc.richtext" }
        if mime.contains("zip") || mime.contains("archive") { return "doc.zipper" }
        return "doc"
    }
}
#endif
