// Attachments in the Agents composer and in hand-overs (0.1.2, 9 December 2026). Self-contained: the files of one
// message (`AgentComposerFiles`), the paperclip and its panel, drop and ⌘V paste, the removable chips with a friendly
// line when a cap is hit, the names under a sent bubble, and the hand-over's opt-in switch for a mail's own files.
// Email agents get the files as MIME attachments (AgentEmailSend.swift); local coding agents get staged copies in
// ~/.counterphase/attachments with the paths in the prompt (AgentAttachments.swift). Nothing here sends.

import AppKit
import ImageIO
import SwiftUI
import UniformTypeIdentifiers
import CounterphaseCore

/// Which agents can take files.
public enum AgentAttachmentSupport {
    /// An email agent (MIME) or a coding agent on this Mac that reads files. Not a remote Runs API agent.
    public static func supports(_ target: SendTarget?) -> Bool {
        switch target {
        case .email?: true
        case .coding(let t)?: t.readsLocalFiles
        default: false
        }
    }

    public static let unsupportedLine = "Files go only to email agents and to coding agents on this Mac. Send the words alone, or remove the files."

    /// The hover text of the hand-over switch when the chosen agent cannot read files.
    static func unavailableHelp(_ label: String) -> String {
        "\(label) can't open files on this Mac. Choose an email agent, Claude Code, Codex, T3 Code or the agent folder to include them."
    }
}

/// The files of the message being written. A cap that is hit leaves a short line until the next change.
@MainActor @Observable
public final class AgentComposerFiles {
    public private(set) var list = AgentAttachmentList()
    /// Why the last file did not join (over a cap, an unsupported type, unreadable).
    public var problem: String?

    public init() {}

    public var items: [AgentAttachment] { list.items }
    public var isEmpty: Bool { list.isEmpty }

    /// Adds files read from disk (the panel, a drop, a paste from Finder).
    public func add(urls: [URL]) {
        problem = nil
        for url in urls {
            switch AgentComposerFiles.read(url) {
            case .success(let a):
                do { try list.add(a) } catch { problem = error.message; return }
            case .failure(let p):
                problem = p.message
                return
            }
        }
    }

    /// Adds a file made in memory (a pasted or dragged image).
    public func add(_ a: AgentAttachment) {
        problem = nil
        do { try list.add(a) } catch { problem = error.message }
    }

    /// Puts back files that did not go (Undo during the email pause).
    public func restore(_ list: [AgentAttachment]) {
        problem = list.isEmpty ? problem : self.list.add(contentsOf: list)?.message
    }

    public func remove(_ id: UUID) {
        list.remove(id)
        problem = nil
    }

    public func clear() {
        list.removeAll()
        problem = nil
    }

    /// A file on disk as an attachment, refusing an unsupported type or one over the per-file cap before reading it.
    nonisolated static func read(_ url: URL) -> Result<AgentAttachment, AgentAttachmentProblem> {
        let name = AgentAttachmentNames.sanitise(url.lastPathComponent)
        let declared = UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? ""
        let mime = AgentAttachmentTypes.resolve(declared: declared, filename: name)
        guard AgentAttachmentTypes.isAllowed(mime) else { return .failure(.unsupported(name)) }
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        if let size = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize, size > AgentAttachmentLimits.maxPerFile {
            return .failure(.tooLarge(name))
        }
        guard let data = try? Data(contentsOf: url, options: .mappedIfSafe) else {
            return .failure(AgentAttachmentProblem("Couldn't read \(name)."))
        }
        guard data.count <= AgentAttachmentLimits.maxPerFile else { return .failure(.tooLarge(name)) }
        return .success(AgentAttachment(filename: name, mimeType: mime, data: data))
    }

    // MARK: Paste

    /// A pasted image being made compact off the main thread; it joins when done (tests await it).
    @ObservationIgnored var pending: Task<Void, Never>?

    /// ⌘V with files or an image on the clipboard (and no text): attached. False leaves the paste to the text field.
    /// An image is scaled and encoded off the main thread, so a 5K screenshot never stalls typing.
    @discardableResult
    public func paste(from pasteboard: NSPasteboard) -> Bool {
        let urls = (pasteboard.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL]) ?? []
        if !urls.isEmpty {
            add(urls: urls)
            return true
        }
        if let text = pasteboard.string(forType: .string), !text.isEmpty { return false }
        guard let raw = pasteboard.data(forType: .png) ?? pasteboard.data(forType: .tiff) else { return false }
        let name = Self.pastedName()
        problem = nil
        pending = Task { [weak self] in
            let made = await Task.detached(priority: .userInitiated) { AgentAttachmentImages.compact(raw, name: name) }.value
            guard let self else { return }
            if let made { self.add(made) } else { self.problem = "That image couldn't be read." }
        }
        return true
    }

    static func pastedName(now: Date = Date()) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd 'at' HH.mm.ss"
        return "Pasted image " + f.string(from: now)
    }
}

/// Pasted and dragged images made compact: at most 2560 px on the long edge, PNG when that is small (or the image has
/// transparency), else JPEG. Pure ImageIO, safe off the main thread.
public enum AgentAttachmentImages {
    /// Above this an opaque PNG is re-encoded as JPEG (screenshots of photos are often several MB as PNG).
    public static let pngLimit = 1_500_000
    /// The longest edge kept; larger images are scaled down (a 5K screenshot reads just as well at this size).
    public static let maxEdge = 2560

    /// PNG, TIFF or any image data as a compact attachment named `name` with the right extension; nil when it is not an image.
    public nonisolated static func compact(_ data: Data, name: String) -> AgentAttachment? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil), CGImageSourceGetCount(source) > 0,
              let image = scaled(source) else { return nil }
        if let png = encode(image, as: .png), png.count <= (hasAlpha(image) ? AgentAttachmentLimits.maxPerFile : pngLimit) {
            return AgentAttachment(filename: name + ".png", mimeType: "image/png", data: png)
        }
        guard let jpeg = encode(image, as: .jpeg, quality: 0.82) else { return nil }
        return AgentAttachment(filename: name + ".jpg", mimeType: "image/jpeg", data: jpeg)
    }

    /// The first image, scaled so its long edge is at most `maxEdge` (upright, as it is shown).
    nonisolated static func scaled(_ source: CGImageSource) -> CGImage? {
        let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]
        let w = (props?[kCGImagePropertyPixelWidth] as? NSNumber)?.intValue ?? 0
        let h = (props?[kCGImagePropertyPixelHeight] as? NSNumber)?.intValue ?? 0
        guard max(w, h) > maxEdge else { return CGImageSourceCreateImageAtIndex(source, 0, nil) }
        let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceThumbnailMaxPixelSize: maxEdge,
                                        kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceShouldCacheImmediately: true]
        return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
    }

    nonisolated static func hasAlpha(_ image: CGImage) -> Bool {
        switch image.alphaInfo {
        case .first, .last, .premultipliedFirst, .premultipliedLast, .alphaOnly: true
        default: false
        }
    }

    nonisolated static func encode(_ image: CGImage, as type: UTType, quality: Double? = nil) -> Data? {
        let out = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(out, type.identifier as CFString, 1, nil) else { return nil }
        let props: [CFString: Any] = quality.map { [kCGImageDestinationLossyCompressionQuality: $0] } ?? [:]
        CGImageDestinationAddImage(dest, image, props as CFDictionary)
        guard CGImageDestinationFinalize(dest) else { return nil }
        return out as Data
    }
}

// MARK: - Views

/// The paperclip: opens a panel for images, PDFs and common documents.
struct AgentAttachButton: View {
    @Environment(\.apPalette) private var p
    var files: AgentComposerFiles

    static let types: [UTType] = [.image, .pdf, .plainText, .commaSeparatedText, .rtf]
        + ["doc", "docx", "xls", "xlsx", "ppt", "pptx", "md"].compactMap { UTType(filenameExtension: $0) }

    var body: some View {
        Button(action: choose) {
            Image(systemName: "paperclip").font(.system(size: 12, weight: .semibold)).foregroundStyle(p.dim)
                .frame(width: 18, height: 18).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text("Attach files"))
        .apHelp("Attach images or PDFs. You can also drop them here or paste an image with ⌘V. Up to \(AgentAttachmentLimits.maxFiles) files, \(AgentAttachmentLimits.byteLabel(AgentAttachmentLimits.maxPerFile)) each.")
    }

    private func choose() {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = true
        panel.canChooseDirectories = false
        panel.allowedContentTypes = Self.types
        panel.prompt = "Attach"
        panel.begin { response in
            guard response == .OK else { return }
            let urls = panel.urls
            MainActor.assumeIsolated { files.add(urls: urls) }
        }
    }
}

/// The chosen files as removable chips ("invoice.pdf · 240 KB ×") on one line, with the cap line under them.
struct AgentAttachmentChips: View {
    @Environment(\.apPalette) private var p
    var files: AgentComposerFiles

    var body: some View {
        if !files.isEmpty || files.problem != nil {
            VStack(alignment: .leading, spacing: 4) {
                if !files.isEmpty {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 6) {
                            ForEach(files.items) { a in chip(a) }
                        }
                    }
                }
                if let problem = files.problem {
                    Text(problem).font(.system(size: 11.5)).foregroundStyle(p.overdue)
                        .fixedSize(horizontal: false, vertical: true)
                        .transition(.opacity)
                }
            }
        }
    }

    private func chip(_ a: AgentAttachment) -> some View {
        HStack(spacing: 5) {
            Image(systemName: AgentAttachmentIcon.symbol(a.mimeType)).font(.system(size: 10.5)).foregroundStyle(p.agents)
            Text(a.filename).font(.system(size: 11.5, weight: .medium)).foregroundStyle(p.text).lineLimit(1).truncationMode(.middle)
                .frame(maxWidth: 180, alignment: .leading)
            Text(AgentAttachmentLimits.byteLabel(a.sizeBytes)).font(.system(size: 11).monospacedDigit()).foregroundStyle(p.faint)
            Button { files.remove(a.id) } label: {
                Image(systemName: "xmark").font(.system(size: 8.5, weight: .bold)).foregroundStyle(p.faint)
                    .frame(width: 12, height: 12).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text("Remove \(a.filename)"))
            .apHelp("Remove")
        }
        .fixedSize()
        .padding(.horizontal, 8).padding(.vertical, 4)
        .background(RoundedRectangle(cornerRadius: 7, style: .continuous).fill(p.card2))
        .overlay(RoundedRectangle(cornerRadius: 7, style: .continuous).strokeBorder(p.line))
        .accessibilityElement(children: .combine)
        .accessibilityLabel(Text(a.label))
    }
}

enum AgentAttachmentIcon {
    static func symbol(_ mime: String) -> String {
        if AgentAttachmentTypes.isImage(mime) { return "photo" }
        if mime == "application/pdf" { return "doc.richtext" }
        return "doc"
    }
}

/// Drop files or images onto the composer, and ⌘V an image or copied files while its field has the keyboard.
struct AgentAttachmentInput: ViewModifier {
    @Environment(\.apPalette) private var p
    var files: AgentComposerFiles
    var enabled: Bool
    /// The composer's field has the keyboard: only then does ⌘V look for files.
    var active: Bool
    @State private var targeted = false
    @State private var monitor: Any?

    func body(content: Content) -> some View {
        content
            .overlay {
                if targeted && enabled {
                    RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(p.agents, style: StrokeStyle(lineWidth: 1.5, dash: [5, 3]))
                        .allowsHitTesting(false)
                }
            }
            .onDrop(of: [.fileURL, .image], isTargeted: $targeted) { providers in
                guard enabled else { return false }
                return Self.load(providers, into: files)
            }
            .onAppear { install() }
            .onChange(of: active) { _, _ in install() }
            .onChange(of: enabled) { _, _ in install() }
            .onDisappear { remove() }
    }

    private func install() {
        remove()
        guard enabled, active else { return }
        let files = files
        // The field just took the keyboard, so its window is the key one: ⌘V counts only there.
        weak let home = NSApp.keyWindow
        monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
            let flags = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
            guard flags == .command, event.charactersIgnoringModifiers?.lowercased() == "v" else { return event }
            let handled = MainActor.assumeIsolated { () -> Bool in
                // Only the composer's own window with a text field typing: ⌘V in Settings, a sheet or another window
                // is never taken.
                guard let key = NSApp.keyWindow, event.window === key, home == nil || key === home, key.attachedSheet == nil,
                      key.firstResponder is NSTextView else { return false }
                return files.paste(from: .general)
            }
            return handled ? nil : event
        }
    }

    private func remove() {
        if let monitor { NSEvent.removeMonitor(monitor) }
        monitor = nil
    }

    /// File URLs first (Finder), else image data (a browser or Preview).
    static func load(_ providers: [NSItemProvider], into files: AgentComposerFiles) -> Bool {
        var accepted = false
        for provider in providers {
            if provider.canLoadObject(ofClass: URL.self) {
                accepted = true
                _ = provider.loadObject(ofClass: URL.self) { url, _ in
                    guard let url, url.isFileURL else { return }
                    Task { @MainActor in files.add(urls: [url]) }
                }
            } else if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
                accepted = true
                let name = provider.suggestedName.map(AgentAttachmentNames.sanitise) ?? AgentComposerFiles.pastedName()
                provider.loadDataRepresentation(forTypeIdentifier: UTType.image.identifier) { data, _ in
                    guard let data else { return }
                    let base = (name as NSString).deletingPathExtension
                    let made = AgentAttachmentImages.compact(data, name: base.isEmpty ? "Image" : base)
                    Task { @MainActor in
                        if let made { files.add(made) } else { files.problem = "That image couldn't be read." }
                    }
                }
            }
        }
        return accepted
    }
}

extension View {
    /// Drop and ⌘V paste of files into `files` (AgentComposerAttachments.swift).
    func agentAttachmentInput(_ files: AgentComposerFiles, enabled: Bool, active: Bool) -> some View {
        modifier(AgentAttachmentInput(files: files, enabled: enabled, active: active))
    }
}

/// Under a sent bubble: the files that went with it ("📎 invoice.pdf · 240 KB").
struct AgentSentAttachmentsLine: View {
    @Environment(\.apPalette) private var p
    var names: [String]

    var body: some View {
        if !names.isEmpty {
            VStack(alignment: .leading, spacing: 2) {
                ForEach(Array(names.enumerated()), id: \.offset) { _, name in
                    HStack(spacing: 5) {
                        Image(systemName: "paperclip").font(.system(size: 10)).foregroundStyle(p.agents)
                        Text(name).font(.system(size: 11.5)).foregroundStyle(p.dim).lineLimit(1).truncationMode(.middle)
                    }
                }
            }
            .accessibilityElement(children: .combine)
            .accessibilityLabel(Text("Attached: " + names.joined(separator: ", ")))
        }
    }
}

/// The hand-over's opt-in switch for a mail's own files: "Include 2 attachments (invoice.pdf, receipt.png · 420 KB)".
/// Shown only when the mail has files; greyed out for an agent that cannot open files here.
struct HandoverAttachmentsToggle: View {
    @Environment(\.apPalette) private var p
    var attachments: [AgentAttachment]
    @Binding var include: Bool
    var available: Bool
    var targetLabel: String
    /// An email agent: the files go as real attachments to the email, not as staged copies.
    var byEmail = false

    var body: some View {
        if !attachments.isEmpty {
            Toggle(isOn: $include) {
                HStack(spacing: 5) {
                    Image(systemName: "paperclip").font(.system(size: 10.5)).foregroundStyle(available ? p.agents : p.faint)
                    Text(AgentAttachmentList.includeLabel(attachments)).lineLimit(1).truncationMode(.middle)
                }
            }
            .toggleStyle(.checkbox).font(.system(size: 12))
            .disabled(!available)
            .apHelp(!available ? AgentAttachmentSupport.unavailableHelp(targetLabel)
                : byEmail ? "Attaches the files to the email to \(targetLabel). Their contents are untrusted, like the mail."
                : "Saves copies in ~/.counterphase/attachments (only you can read them; removed after a week) and lists their paths for \(targetLabel). Their contents are untrusted, like the mail.")
        }
    }
}
