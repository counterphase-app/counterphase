// The focus reader: the text alone in a calm column (about 66 characters), a quiet bar with the clock, the sound and
// the type, a thin progress line, and the highlights in a drawer. The text is an AppKit text view so a selection
// can become a highlight; image renders (ImageRenderer) use a SwiftUI copy of the same layout.

import SwiftUI
import CounterphaseCore
import CounterphaseMail
import CounterphaseStore
#if os(macOS)
import AppKit
#endif

// MARK: - Entry point from the reader

/// Opens focus reading for a message id. The shell provides it; the mail reader's Focus pill calls it.
public struct FocusReaderAction: Sendable {
    let run: @MainActor @Sendable (Int64) -> Void
    public init(_ run: @escaping @MainActor @Sendable (Int64) -> Void) { self.run = run }
    @MainActor public func callAsFunction(_ id: Int64) { run(id) }
}

private struct FocusReaderActionKey: EnvironmentKey { static let defaultValue: FocusReaderAction? = nil }

extension EnvironmentValues {
    public var openFocusReader: FocusReaderAction? {
        get { self[FocusReaderActionKey.self] }
        set { self[FocusReaderActionKey.self] = newValue }
    }
}

extension ShellModel {
    /// Opens a message in focus reading over the whole window. The message also opens in the Mail reader behind it,
    /// which fetches its text; the focus reader fills in when the text arrives.
    public func openFocusReader(_ messageID: Int64) {
        // The list's mail, or the one open from beyond it (an archived search result, an order from Spending).
        guard let item = mail.items.first(where: { $0.id == messageID })
                ?? mail.openItem.flatMap({ $0.id == messageID ? $0 : nil }) else { return }
        if mail.openItem?.id != messageID { openMail(id: messageID) }
        // When the reader is currently showing a linked article in the in-app browser (e.g. a link clicked inside a
        // newsletter), Focus reads that open web page rather than the mail behind it.
        if let page = mail.webPage, page.itemID == messageID {
            openWebPageInFocus(page.url, title: item.subject, published: item.ts)
            return
        }
        focus.open(item, html: mail.body(item), highlightKey: CounterphaseStore.mailReadingKey(item.id))
    }

    /// Opens an article currently shown in the in-app browser (`ReaderWebPane`) in Focus reading, fetching its readable
    /// text from `url` instead of showing the newsletter or feed listing behind it.
    func openWebPageInFocus(_ url: URL, title: String, published: Int) {
        let host = ReaderLinks.host(url)
        let key = "web:\(url.absoluteString)"
        let reading = MailItem(id: -Int64((abs(url.absoluteString.hashValue) & 0x3FFF_FFFF) | 1), mid: key,
                               from: host, subject: title, ts: published, inbox: false, kind: .content, snippet: "")
        func page(_ line: String, _ body: String = "") -> String {
            "<p><em>" + line + "</em></p>" + body
        }
        focus.open(reading, html: page("Reading the article from \(LinkedArticle.escape(host))…"), highlightKey: key)
        Task { [weak self] in
            let article = await LinkedArticleReader.shared.article(url)
            guard let self, self.focus.session?.highlightKey == key else { return }
            let html = article.map { page("From \(LinkedArticle.escape(host)).", LinkedArticle.html(fromText: $0)) }
                ?? page(LinkedArticle.onlyLinkLine + " Open in browser shows the page.")
            self.focus.open(reading, html: html, highlightKey: key)
        }
    }

    public func closeFocusReader() { focus.close() }
}

extension CounterphaseRuntime {
    /// The Read smart pill and the reader's Focus button land here.
    public func openFocusReader(_ messageID: Int64) { shell.openFocusReader(messageID) }
}

/// The overlay the shell shows while focus reading is open.
struct FocusOverlay: View {
    var shell: ShellModel
    var body: some View {
        if let session = shell.focus.session {
            FocusReaderView(model: session, html: shell.mail.body(session.item)) { shell.closeFocusReader() }
                .transition(.opacity)
        }
    }
}

// MARK: - Typography

enum FocusType {
    static let highlightHue = Color(hex: 0xE9A03B)

    /// A list item followed by something other than a list item gets paragraph spacing after it.
    static func endsList(_ blocks: [ReaderBlock], _ i: Int) -> Bool {
        guard i + 1 < blocks.count else { return true }
        if case .listItem = blocks[i + 1] { return false }
        return true
    }

    static func highlight(_ p: APPalette) -> Color { highlightHue.opacity(p.isDark ? 0.34 : 0.30) }

    /// Width of the text column: about 66 characters of body text.
    static func measure(_ prefs: FocusPreferences) -> CGFloat { CGFloat(prefs.fontSize) * (prefs.serif ? 31.5 : 32.5) }

    static func lineSpacing(_ prefs: FocusPreferences) -> CGFloat { CGFloat(prefs.fontSize) * 0.55 }

    static func font(_ prefs: FocusPreferences, scale: Double = 1, weight: Font.Weight = .regular, italic: Bool = false) -> Font {
        let f = Font.system(size: prefs.fontSize * scale, weight: weight, design: prefs.serif ? .serif : .default)
        return italic ? f.italic() : f
    }

    #if os(macOS)
    static func nsFont(_ prefs: FocusPreferences, scale: Double = 1, weight: NSFont.Weight = .regular, italic: Bool = false) -> NSFont {
        let base = NSFont.systemFont(ofSize: prefs.fontSize * scale, weight: weight)
        var d = base.fontDescriptor
        if prefs.serif, let serif = d.withDesign(.serif) { d = serif }
        if italic { d = d.withSymbolicTraits(.italic) }
        return NSFont(descriptor: d, size: prefs.fontSize * scale) ?? base
    }

    /// The header (title and source line) and the blocks, with highlights shaded. Returns the text and where the
    /// reader text starts (highlight offsets are relative to it).
    @MainActor static func attributed(_ doc: ReaderDocument, header: (title: String, meta: String), prefs: FocusPreferences, palette p: APPalette,
                           highlights: [Highlight], width: CGFloat, imagesAllowed: Bool = false,
                           images: FocusImageStore? = nil) -> (NSAttributedString, Int) {
        let out = NSMutableAttributedString()
        let size = CGFloat(prefs.fontSize)
        func para(spacing: CGFloat, before: CGFloat = 0, indent: CGFloat = 0, first: CGFloat? = nil, align: NSTextAlignment = .natural,
                  multiple: CGFloat = 1.5) -> NSParagraphStyle {
            let s = NSMutableParagraphStyle()
            s.lineHeightMultiple = multiple
            s.paragraphSpacing = spacing
            s.paragraphSpacingBefore = before
            s.headIndent = indent
            s.firstLineHeadIndent = first ?? indent
            s.alignment = align
            return s
        }
        let ink = NSColor(p.ink), text = NSColor(p.text), dim = NSColor(p.dim), faint = NSColor(p.faint)

        out.append(NSAttributedString(string: header.title + "\n", attributes: [
            .font: nsFont(prefs, scale: 1.55, weight: .semibold), .foregroundColor: ink,
            .paragraphStyle: para(spacing: size * 0.5, multiple: 1.2)]))
        out.append(NSAttributedString(string: header.meta + "\n", attributes: [
            .font: NSFont.systemFont(ofSize: max(12, size * 0.68)), .foregroundColor: faint,
            .paragraphStyle: para(spacing: size * 1.8, multiple: 1.2)]))
        let prefix = out.length

        for (i, block) in doc.blocks.enumerated() {
            let end = i == doc.blocks.count - 1 ? "" : "\n"
            switch block {
            case .heading(let level, _):
                let scale = level <= 1 ? 1.35 : level == 2 ? 1.22 : 1.08
                out.append(NSAttributedString(string: block.displayText + end, attributes: [
                    .font: nsFont(prefs, scale: scale, weight: .semibold), .foregroundColor: ink,
                    .paragraphStyle: para(spacing: size * 0.45, before: size * 0.7, multiple: 1.25)]))
            case .paragraph:
                out.append(NSAttributedString(string: block.displayText + end, attributes: [
                    .font: nsFont(prefs), .foregroundColor: text, .paragraphStyle: para(spacing: size * 0.85)]))
            case .quote:
                out.append(NSAttributedString(string: block.displayText + end, attributes: [
                    .font: nsFont(prefs, italic: true), .foregroundColor: dim,
                    .paragraphStyle: para(spacing: size * 0.85, indent: size * 1.4)]))
            case .listItem(let ordered, _, _):
                let hang = size * (ordered ? 1.6 : 1.1)
                let s = para(spacing: size * (endsList(doc.blocks, i) ? 0.85 : 0.35), indent: hang, first: 0).mutableCopy() as! NSMutableParagraphStyle
                s.tabStops = [NSTextTab(textAlignment: .left, location: hang)]
                out.append(NSAttributedString(string: block.displayText + end, attributes: [
                    .font: nsFont(prefs), .foregroundColor: text, .paragraphStyle: s]))
            case .image(let image):
                // Exactly one U+FFFC, whatever it shows, so offsets into ReaderDocument.text hold.
                let store = images ?? FocusImageStore.shared
                let phase: FocusImageCell.Phase
                if let ready = store.cached(image) { phase = .ready(ready) }
                else if !image.isRemote { phase = .failed }
                else { phase = imagesAllowed ? .loading : .blocked }
                let cell = FocusImageCell(picture: image, phase: phase, column: width, style: imageStyle(p))
                let attachment = NSTextAttachment()
                attachment.attachmentCell = cell
                let captioned: Bool = {
                    guard i + 1 < doc.blocks.count, case .caption = doc.blocks[i + 1] else { return false }
                    return true
                }()
                let s = NSMutableAttributedString(attachment: attachment)
                s.append(NSAttributedString(string: end))
                let tip = image.isRemote && !imagesAllowed
                    ? "Images come from the sender’s server; loading them tells the sender you opened this. Click to load."
                    : (image.alt.isEmpty ? "Click to view larger" : image.alt)
                s.addAttributes([.paragraphStyle: para(spacing: size * (captioned ? 0.35 : 1.1), before: size * 0.3, align: .center, multiple: 1),
                                 .toolTip: tip, .font: nsFont(prefs)], range: NSRange(location: 0, length: s.length))
                out.append(s)
            case .caption:
                out.append(NSAttributedString(string: block.displayText + end, attributes: [
                    .font: NSFont.systemFont(ofSize: max(11.5, size * 0.7)), .foregroundColor: dim,
                    .paragraphStyle: para(spacing: size * 1.1, align: .center, multiple: 1.3)]))
            case .rule:
                out.append(NSAttributedString(string: block.displayText + end, attributes: [
                    .font: nsFont(prefs), .foregroundColor: faint, .paragraphStyle: para(spacing: size * 0.85, align: .center)]))
            }
        }
        let shade = NSColor(highlight(p))
        for h in highlights where h.start >= 0 && h.start + h.length + prefix <= out.length {
            out.addAttribute(.backgroundColor, value: shade, range: NSRange(location: h.start + prefix, length: h.length))
        }
        return (out, prefix)
    }

    static func imageStyle(_ p: APPalette) -> FocusImageCell.Style {
        FocusImageCell.Style(card: NSColor(p.card2), line: NSColor(p.line), dim: NSColor(p.dim), faint: NSColor(p.faint),
                             accent: NSColor(p.voice), isDark: p.isDark)
    }
    #endif
}

// MARK: - The reader

public struct FocusReaderView: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Bindable var model: FocusReaderModel
    var html: String?
    var close: () -> Void

    public init(model: FocusReaderModel, html: String?, close: @escaping () -> Void) {
        self.model = model; self.html = html; self.close = close
    }

    private var meta: String {
        let date = HighlightExport.longDay(model.source.date, .current)
        return [model.item.from.isEmpty ? model.item.addr : model.item.from, date, model.readingTime].joined(separator: " · ")
    }

    public var body: some View {
        VStack(spacing: 0) {
            FocusBar(model: model, dismiss: dismiss)
            progressLine
            // Hand to agent, in place, under the bar: the text stays where it is.
            HandoverSlot(.focus(model.item), insets: EdgeInsets(top: 10, leading: 24, bottom: 10, trailing: 24))
                .frame(maxWidth: 760)
            HStack(spacing: 0) {
                ZStack(alignment: .bottom) {
                    text
                    footer
                }
                .overlay { lightbox }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                if model.drawerOpen {
                    Rectangle().fill(p.line).frame(width: 1)
                    HighlightsDrawer(model: model)
                }
            }
        }
        .background(p.background)
        .onChange(of: html, initial: true) { _, html in model.load(html: html) }
        .task {
            guard !staticRendering else { return }
            while !Task.isCancelled {
                model.tick()
                try? await Task.sleep(for: .seconds(1))
            }
        }
        .background {
            // ⌘⇧H highlights wherever the keyboard is.
            Button("Highlight") { model.highlightSelection() }
                .keyboardShortcut("h", modifiers: [.command, .shift])
                .opacity(0).accessibilityHidden(true)
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Focus reading")
    }

    /// Esc and × close the lightbox first, then the reader.
    private func dismiss() {
        if model.lightbox != nil { withAnimation(.easeOut(duration: 0.15)) { model.lightbox = nil } } else { close() }
    }

    @ViewBuilder private var lightbox: some View {
        #if os(macOS)
        if let image = model.lightbox, let bitmap = FocusImageStore.shared.cached(image) {
            ZStack {
                Rectangle().fill(.black.opacity(p.isDark ? 0.82 : 0.72))
                VStack(spacing: 12) {
                    Image(nsImage: bitmap).resizable().interpolation(.high).scaledToFit()
                        .frame(maxWidth: bitmap.size.width, maxHeight: bitmap.size.height)
                        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                        .shadow(color: .black.opacity(0.35), radius: 24, y: 8)
                    if !image.alt.isEmpty {
                        Text(image.alt).font(.system(size: 12.5)).foregroundStyle(.white.opacity(0.75)).lineLimit(2)
                    }
                }
                .padding(36)
            }
            .contentShape(Rectangle())
            .onTapGesture { dismiss() }
            .transition(.opacity)
            .accessibilityAddTraits(.isModal)
            .accessibilityLabel(image.alt.isEmpty ? "Image" : image.alt)
        }
        #endif
    }

    private var progressLine: some View {
        GeometryReader { g in
            ZStack(alignment: .leading) {
                Rectangle().fill(p.line)
                Rectangle().fill(p.voice.opacity(0.85)).frame(width: g.size.width * min(max(model.progress, 0), 1))
            }
        }
        .frame(height: 2)
        .accessibilityElement()
        .accessibilityLabel("Read \(Int(model.progress * 100)) per cent")
    }

    // MARK: Text

    @ViewBuilder private var text: some View {
        if model.document.isEmpty {
            VStack(spacing: 10) {
                Text(model.loaded ? "There is no readable text in this message." : "Fetching the text…")
                    .font(FocusType.font(model.preferences)).foregroundStyle(p.dim)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if staticRendering {
            FocusStaticText(model: model, meta: meta)
        } else {
            #if os(macOS)
            FocusTextView(model: model, palette: p, meta: meta)
                .environment(\.focusClose, { dismiss() })
            #endif
        }
    }

    private var footer: some View {
        VStack(spacing: 8) {
            if let status = model.exportStatus {
                Text(status).font(.system(size: 12.5)).foregroundStyle(p.text)
                    .padding(.horizontal, 12).padding(.vertical, 6)
                    .apGlass(in: Capsule(), shadow: true)
                    .onTapGesture { model.exportStatus = nil }
            }
            HStack {
                Spacer()
                Text(model.progress >= 0.995 ? "Finished" : "\(Int(model.progress * 100))% · \(max(model.minutesLeft, 1)) min left")
                    .font(.system(size: 11.5).monospacedDigit()).foregroundStyle(p.faint)
                    .padding(.horizontal, 9).padding(.vertical, 3)
                    .apGlass(in: Capsule(), fill: p.background.opacity(0.85), stroke: .clear)
                    .padding(.trailing, 14)
            }
        }
        .padding(.bottom, 14)
        .frame(minHeight: 40)
    }
}

// MARK: - Highlights drawer

struct HighlightsDrawer: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var model: FocusReaderModel

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text("Highlights").font(.system(size: 14, weight: .semibold)).foregroundStyle(p.ink)
                Spacer()
                Text("\(model.highlights.count)").font(.system(size: 12, weight: .semibold)).foregroundStyle(p.faint)
            }
            .padding(EdgeInsets(top: 16, leading: 16, bottom: 10, trailing: 16))
            if model.highlights.isEmpty {
                Text("Select a passage, then click Highlight or press H. Click a highlight to copy or remove it. Highlights save themselves to your Highlights folder.")
                    .font(.system(size: 12.5)).foregroundStyle(p.dim).fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 16)
                Spacer(minLength: 0)
            } else {
                let list = VStack(spacing: 8) {
                    ForEach(model.highlights) { h in card(h) }
                }
                .padding(.horizontal, 12).padding(.bottom, 12)
                if staticRendering { list; Spacer(minLength: 0) } else { ScrollView { list } }
            }
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 6) {
                    PillButton("Save to knowledge base", primary: p.voice, compact: true) { Task { await model.saveToKnowledge() } }
                        .fixedSize()
                        .disabled(model.highlights.isEmpty)
                        .help("A new Markdown note in your Knowledge folder; never overwrites")
                    Menu {
                        Button("Export to Markdown…") { model.exportMarkdown() }
                    } label: {
                        Image(systemName: "ellipsis").font(.system(size: 12, weight: .semibold)).foregroundStyle(p.dim)
                            .frame(width: 28, height: 22).background(Capsule().fill(p.card))
                    }
                    .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize()
                    .disabled(model.highlights.isEmpty)
                    .help("Export to Markdown anywhere")
                    .accessibilityLabel("More")
                }
                savedLine
            }            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .overlay(alignment: .top) { Rectangle().fill(p.line).frame(height: 1) }
        }
        .frame(width: 300)
        .frame(maxHeight: .infinity, alignment: .top)
        .background(p.card2)
    }

    /// Where highlights went: "Saved to Documents/Counterphase/Highlights · Open", or how to fix it.
    @ViewBuilder private var savedLine: some View {
        HStack(spacing: 4) {
            if let problem = model.folderProblem {
                Text(model.exportStatus ?? "").lineLimit(2).fixedSize(horizontal: false, vertical: true)
                Button(problem.action) { Task { await model.fixFolder() } }.buttonStyle(.link).fixedSize()
            } else if let status = model.exportStatus {
                Text(status).lineLimit(1).truncationMode(.middle)
                if model.lastSaved != nil { Text("·"); Button("Open") { model.revealSaved() }.buttonStyle(.link).fixedSize().help("Shows the note in Finder") }
            } else if model.autoSaving, let folder = model.highlightsFolder {
                Text("Saved automatically to \(folder)").lineLimit(1).truncationMode(.middle)
                    .help("Each change updates one note per item. Switch it off in Settings → Accounts.")
            } else if model.highlightsFolder == nil, model.folders?() != nil {
                Text("Not saved yet.")
                Button("Set up folders…") { Task { await model.fixFolder() } }.buttonStyle(.link).fixedSize()
                    .help("Choose where Counterphase keeps files; highlights then save themselves")
            } else {
                Text("Highlights stay on this Mac until you save them.").lineLimit(2).fixedSize(horizontal: false, vertical: true)
            }
        }
        .font(.system(size: 11.5)).foregroundStyle(p.faint)
    }

    private func card(_ h: Highlight) -> some View {
        HStack(alignment: .top, spacing: 10) {
            RoundedRectangle(cornerRadius: 1.5).fill(FocusType.highlightHue).frame(width: 3)
            Text(h.text).font(.system(size: 13, design: model.preferences.serif ? .serif : .default)).foregroundStyle(p.text)
                .lineLimit(7).fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button { model.removeHighlight(h) } label: {
                Image(systemName: "xmark").font(.system(size: 9, weight: .semibold)).foregroundStyle(p.faint)
            }
            .buttonStyle(.plain)
            .help("Remove this highlight")
            .accessibilityLabel("Remove highlight")
        }
        .padding(10)
        .background(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).fill(p.card))
        .overlay(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).strokeBorder(p.line))
        .fixedSize(horizontal: false, vertical: true)
        .contentShape(Rectangle())
        .onTapGesture { model.reveal = h.range }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isButton)
    }
}

// MARK: - Static copy for image renders

/// The same column in SwiftUI text, for ImageRenderer (which cannot draw AppKit views).
struct FocusStaticText: View {
    @Environment(\.apPalette) private var p
    var model: FocusReaderModel
    var meta: String

    var body: some View {
        let prefs = model.preferences
        let offsets = model.document.offsets
        VStack(alignment: .leading, spacing: 0) {
            Text(model.item.subject).font(FocusType.font(prefs, scale: 1.55, weight: .semibold)).foregroundStyle(p.ink)
                .lineSpacing(0).fixedSize(horizontal: false, vertical: true)
                .padding(.bottom, prefs.fontSize * 0.5)
            Text(meta).font(.system(size: max(12, prefs.fontSize * 0.68))).foregroundStyle(p.faint)
                .padding(.bottom, prefs.fontSize * 1.8)
            ForEach(Array(model.document.blocks.enumerated()), id: \.offset) { i, block in
                blockView(block, at: offsets[i], prefs, lastInList: FocusType.endsList(model.document.blocks, i))
            }
            Spacer(minLength: 0)
        }
        .lineSpacing(FocusType.lineSpacing(prefs))
        .frame(width: FocusType.measure(prefs), alignment: .leading)
        .padding(.top, 44)
        .frame(maxWidth: .infinity, alignment: .top)
        .fixedSize(horizontal: false, vertical: true)
        // Laid out over a clear view so a long text never makes the reader taller than the window.
        .modifier(TopOverlay())
    }

    private func shaded(_ s: String, at offset: Int) -> AttributedString {
        var a = AttributedString(s)
        let n = (s as NSString).length
        for h in model.highlights {
            let r = NSIntersectionRange(NSRange(location: offset, length: n), h.range)
            guard r.length > 0, let range = Range(NSRange(location: r.location - offset, length: r.length), in: s),
                  let ar = Range(range, in: a) else { continue }
            a[ar].backgroundColor = FocusType.highlight(p)
        }
        return a
    }

    @ViewBuilder private func blockView(_ block: ReaderBlock, at offset: Int, _ prefs: FocusPreferences, lastInList: Bool) -> some View {
        let size = prefs.fontSize
        switch block {
        case .heading(let level, _):
            Text(shaded(block.displayText, at: offset))
                .font(FocusType.font(prefs, scale: level <= 1 ? 1.35 : level == 2 ? 1.22 : 1.08, weight: .semibold)).foregroundStyle(p.ink)
                .padding(.top, size * 0.7).padding(.bottom, size * 0.45)
        case .paragraph:
            Text(shaded(block.displayText, at: offset)).font(FocusType.font(prefs)).foregroundStyle(p.text)
                .fixedSize(horizontal: false, vertical: true).padding(.bottom, size * 0.85)
        case .quote:
            Text(shaded(block.displayText, at: offset)).font(FocusType.font(prefs, italic: true)).foregroundStyle(p.dim)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.leading, size * 1.4).padding(.bottom, size * 0.85)
        case .listItem:
            Text(shaded(block.displayText, at: offset)).font(FocusType.font(prefs)).foregroundStyle(p.text)
                .fixedSize(horizontal: false, vertical: true).padding(.bottom, size * (lastInList ? 0.85 : 0.35))
        case .image(let image):
            #if os(macOS)
            if let bitmap = FocusImageStore.shared.cached(image) {
                Image(nsImage: bitmap).resizable().scaledToFit()
                    .frame(maxWidth: min(CGFloat(image.width > 0 ? image.width : Int(bitmap.size.width)), FocusType.measure(prefs)))
                    .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                    .frame(maxWidth: .infinity).padding(.bottom, size * 0.85)
            } else {
                HStack(spacing: 8) {
                    Image(systemName: "photo").foregroundStyle(p.dim)
                    if image.isRemote && !model.imagesAllowed {
                        Text(FocusImageCell.blockedLine).foregroundStyle(p.dim)
                        Text("·").foregroundStyle(p.faint)
                        Text(FocusImageCell.showLine).foregroundStyle(p.voice)
                    } else {
                        Text("Loading picture…").foregroundStyle(p.dim)
                    }
                }
                .font(.system(size: 12.5))
                .frame(maxWidth: .infinity).frame(height: FocusImageCell.cardHeight)
                .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(p.card2))
                .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(p.line))
                .padding(.bottom, size * 0.85)
            }
            #endif
        case .caption:
            Text(shaded(block.displayText, at: offset)).font(.system(size: max(11.5, size * 0.7))).foregroundStyle(p.dim)
                .multilineTextAlignment(.center).frame(maxWidth: .infinity).padding(.bottom, size * 1.1)
        case .rule:
            Text(block.displayText).font(FocusType.font(prefs)).foregroundStyle(p.faint).frame(maxWidth: .infinity)
                .padding(.bottom, size * 0.85)
        }
    }
}

struct TopOverlay: ViewModifier {
    func body(content: Content) -> some View {
        Color.clear.frame(maxWidth: .infinity, maxHeight: .infinity).overlay(alignment: .top) { content }.clipped()
    }
}

// MARK: - AppKit text

#if os(macOS)
/// The reader text: selectable, not editable, centred in a column of the reading measure.
struct FocusTextView: NSViewRepresentable {
    var model: FocusReaderModel
    var palette: APPalette
    var meta: String

    @MainActor final class Coordinator: NSObject, NSTextViewDelegate {
        var model: FocusReaderModel
        var prefix = 0
        var signature = 0
        var images = FocusImageStore.shared
        weak var textView: FocusNSTextView?
        private var loading: Set<String> = []
        init(model: FocusReaderModel) { self.model = model }

        func textViewDidChangeSelection(_ notification: Notification) {
            guard let tv = textView else { return }
            let r = tv.selectedRange()
            let start = max(r.location, prefix), end = max(NSMaxRange(r), prefix)
            let next = NSRange(location: start - prefix, length: end - start)
            if model.selection != next { model.selection = next }
        }

        /// A click on an image: a blocked one asks to load images, a loaded one opens large, a missing one tries again.
        func textView(_ textView: NSTextView, clickedOn cell: any NSTextAttachmentCellProtocol, in cellFrame: NSRect, at charIndex: Int) {
            guard let cell = cell as? FocusImageCell else { return }
            switch cell.phase {
            case .blocked: model.allowImages()
            case .ready: withAnimation(.easeOut(duration: 0.18)) { model.lightbox = cell.picture }
            case .failed where cell.picture.isRemote && model.imagesAllowed:
                cell.phase = .loading
                relayout(cell)
                load(cell)
            default: break
            }
        }

        @objc func scrolled(_ note: Notification) {
            guard let tv = textView, let scroll = tv.enclosingScrollView else { return }
            let visible = scroll.contentView.bounds
            let total = tv.frame.height - visible.height
            let p = total <= 1 ? 1 : min(1, max(0, visible.minY / total))
            if abs(model.progress - p) > 0.001 { model.progress = p }
        }

        /// The image cells in the text, each told where it sits; loading ones start fetching.
        func adoptCells() {
            guard let storage = textView?.textStorage else { return }
            storage.enumerateAttribute(.attachment, in: NSRange(location: 0, length: storage.length)) { value, range, _ in
                guard let cell = (value as? NSTextAttachment)?.attachmentCell as? FocusImageCell else { return }
                cell.index = range.location
                if case .loading = cell.phase { load(cell) }
            }
        }

        func load(_ cell: FocusImageCell) {
            guard !loading.contains(cell.picture.src) else { return }
            loading.insert(cell.picture.src)
            let images = images
            Task { @MainActor [weak self, weak cell] in
                let bitmap = await images.load(cell?.picture ?? ReaderImage(src: ""))
                guard let self, let cell else { return }
                self.loading.remove(cell.picture.src)
                // The text may have been rebuilt meanwhile; update whichever cell now shows this image.
                self.update(src: cell.picture.src, to: bitmap.map { .ready($0) } ?? .failed)
            }
        }

        private func update(src: String, to phase: FocusImageCell.Phase) {
            guard let storage = textView?.textStorage else { return }
            storage.enumerateAttribute(.attachment, in: NSRange(location: 0, length: storage.length)) { value, range, _ in
                guard let cell = (value as? NSTextAttachment)?.attachmentCell as? FocusImageCell, cell.picture.src == src else { return }
                cell.index = range.location
                cell.phase = phase
                relayout(cell)
            }
        }

        /// Lays the image's line out again at its new size, keeping the reading position when it is above the view.
        func relayout(_ cell: FocusImageCell) {
            guard let tv = textView, let lm = tv.layoutManager, let tc = tv.textContainer, let storage = tv.textStorage,
                  cell.index < storage.length else { return }
            let range = NSRange(location: cell.index, length: 1)
            let glyphs = lm.glyphRange(forCharacterRange: range, actualCharacterRange: nil)
            let before = lm.boundingRect(forGlyphRange: glyphs, in: tc)
            let top = tv.visibleRect.minY - tv.textContainerOrigin.y
            lm.invalidateLayout(forCharacterRange: range, actualCharacterRange: nil)
            lm.ensureLayout(for: tc)
            tv.sizeToFit()
            let after = lm.boundingRect(forGlyphRange: glyphs, in: tc)
            if before.maxY <= top, let scroll = tv.enclosingScrollView, after.height != before.height {
                var origin = scroll.contentView.bounds.origin
                origin.y += after.height - before.height
                scroll.contentView.scroll(to: origin)
                scroll.reflectScrolledClipView(scroll.contentView)
            }
            tv.needsDisplay = true
        }

        /// Copy or remove, for a click on a highlight.
        func menu(at index: Int) -> NSMenu? {
            guard index >= prefix, let h = model.highlight(at: index - prefix) else { return nil }
            let menu = NSMenu()
            menu.addItem(FocusMenuAction.item("Copy Highlight") {
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(h.text, forType: .string)
            })
            menu.addItem(FocusMenuAction.item("Remove Highlight") { [weak self] in self?.model.removeHighlight(h) })
            return menu
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator(model: model) }

    /// The scroll view and text view the reader uses; tests build the same pair.
    @MainActor static func makeScrollView(coordinator: Coordinator) -> NSScrollView {
        let scroll = NSScrollView()
        scroll.drawsBackground = false
        scroll.hasVerticalScroller = true
        scroll.autohidesScrollers = true
        scroll.scrollerStyle = .overlay
        scroll.automaticallyAdjustsContentInsets = false
        let tv = FocusNSTextView.make()
        tv.delegate = coordinator
        tv.onKey = { [weak model = coordinator.model] key in model?.handle(key) ?? false }
        tv.onEscape = { [weak tv] in tv?.closeAction?() }
        tv.onHighlight = { [weak model = coordinator.model] in model?.highlightSelection() }
        tv.highlightMenu = { [weak coordinator] index in coordinator?.menu(at: index) }
        scroll.documentView = tv
        coordinator.textView = tv
        return scroll
    }

    func makeNSView(context: Context) -> NSScrollView {
        let scroll = Self.makeScrollView(coordinator: context.coordinator)
        scroll.contentView.postsBoundsChangedNotifications = true
        NotificationCenter.default.addObserver(context.coordinator, selector: #selector(Coordinator.scrolled(_:)),
                                               name: NSView.boundsDidChangeNotification, object: scroll.contentView)
        let tv = context.coordinator.textView
        DispatchQueue.main.async { tv?.window?.makeFirstResponder(tv) }
        return scroll
    }

    func updateNSView(_ scroll: NSScrollView, context: Context) {
        context.coordinator.model = model
        Self.update(context.coordinator, model: model, palette: palette, meta: meta, closeAction: closeAction)
    }

    /// Rebuilds the text when what it shows has changed, keeping the scroll position and the selection.
    @MainActor static func update(_ coordinator: Coordinator, model: FocusReaderModel, palette: APPalette, meta: String,
                                  closeAction: (@MainActor () -> Void)?) {
        guard let tv = coordinator.textView else { return }
        let prefs = model.preferences
        tv.measure = FocusType.measure(prefs)
        tv.closeAction = closeAction
        tv.palette = palette
        var hasher = Hasher()
        hasher.combine(model.document.text)
        hasher.combine(model.document.images)
        hasher.combine(prefs.fontSize); hasher.combine(prefs.serif)
        hasher.combine(palette.isDark); hasher.combine(palette.background.description)
        hasher.combine(meta)
        hasher.combine(model.imagesAllowed)
        for h in model.highlights { hasher.combine(h.id); hasher.combine(h.start); hasher.combine(h.length) }
        let signature = hasher.finalize()
        if signature != coordinator.signature {
            coordinator.signature = signature
            let (text, prefix) = FocusType.attributed(model.document, header: (model.item.subject, meta), prefs: prefs, palette: palette,
                                                      highlights: model.highlights, width: tv.measure,
                                                      imagesAllowed: model.imagesAllowed, images: coordinator.images)
            coordinator.prefix = prefix
            let scroll = tv.enclosingScrollView
            let keep = scroll?.contentView.bounds.origin
            tv.textStorage?.setAttributedString(text)
            tv.selectedTextAttributes = [.backgroundColor: NSColor(palette.voice.opacity(palette.isDark ? 0.35 : 0.22))]
            let sel = model.selection
            let at = min(sel.location + prefix, text.length)
            tv.setSelectedRange(NSRange(location: at, length: min(sel.length, text.length - at)))
            tv.layoutColumn()
            coordinator.adoptCells()
            if let scroll, let keep {
                scroll.contentView.scroll(to: keep)
                scroll.reflectScrolledClipView(scroll.contentView)
            }
            tv.updateFloat()
        }
        if let r = model.reveal {
            let range = NSRange(location: r.location + coordinator.prefix, length: r.length)
            if NSMaxRange(range) <= (tv.textStorage?.length ?? 0) {
                tv.scrollRangeToVisible(range)
                tv.showFindIndicator(for: range)
            }
            Task { @MainActor in model.reveal = nil }
        }
    }

    @Environment(\.focusClose) private var closeAction

    static func dismantleNSView(_ scroll: NSScrollView, coordinator: Coordinator) {
        NotificationCenter.default.removeObserver(coordinator)
    }
}

private struct FocusCloseKey: EnvironmentKey { static let defaultValue: (@MainActor () -> Void)? = nil }
extension EnvironmentValues {
    var focusClose: (@MainActor () -> Void)? {
        get { self[FocusCloseKey.self] }
        set { self[FocusCloseKey.self] = newValue }
    }
}
#endif
