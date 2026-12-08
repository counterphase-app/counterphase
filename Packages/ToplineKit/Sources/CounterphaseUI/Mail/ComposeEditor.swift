// The reply editor: an NSTextView, because the composer's keys must reach it reliably (SwiftUI's TextEditor does not
// promise Tab, and ⌘↩ / ⌘J / ⌘S must be the composer's, not the menu's). The grey proposal is drawn by the view, never
// put in its text, so autosave, Save and Send cannot reach it; the first typed, pasted or dictated character replaces it.
// A click on a word of the proposal accepts it with the caret there. Gaps such as [time] are tinted.

#if os(macOS)
import AppKit
import SwiftUI
import CounterphaseCore
import CounterphaseMail

struct ComposeEditor: NSViewRepresentable {
    var text: String
    var ghost: String?
    var ghostBelow: Bool
    var editable: Bool
    var caret: Int?
    var selection: NSRange?
    var inkColor: NSColor
    var ghostColor: NSColor
    var gapColor: NSColor
    var baseFont: NSFont = ComposeEditor.font
    var controller: ComposeEditorController? = nil
    var onText: (String) -> Void
    var onKey: (ComposeKey) -> Bool
    var onAcceptGhost: (Int) -> Void
    var onHeight: (CGFloat) -> Void
    var onGhostVisible: (Bool) -> Void
    var onFocus: (Bool) -> Void
    var onCaretApplied: () -> Void
    var onAttachFiles: ([OutgoingAttachment]) -> Void = { _ in }
    var onRichChange: () -> Void = {}

    static let font = NSFont.systemFont(ofSize: 14)
    static let lineSpacing: CGFloat = 3

    final class Coordinator: NSObject, NSTextViewDelegate {
        var parent: ComposeEditor
        var focusedOnce = false
        nonisolated(unsafe) var boundsObserver: NSObjectProtocol?
        init(_ parent: ComposeEditor) { self.parent = parent }
        deinit {
            if let observer = boundsObserver {
                NotificationCenter.default.removeObserver(observer)
            }
        }

        func textDidChange(_ notification: Notification) {
            guard let tv = notification.object as? ComposeNSTextView else { return }
            parent.onText(tv.plainTextWithoutAttachments)
            parent.controller?.syncSelectionState()
            parent.onRichChange()
            tv.refreshGaps()
            tv.reportGeometry()
        }

        func textViewDidChangeSelection(_ notification: Notification) {
            parent.controller?.syncSelectionState()
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeNSView(context: Context) -> NSScrollView {
        let tv = ComposeNSTextView(usingTextLayoutManager: false)
        tv.delegate = context.coordinator
        tv.isRichText = true
        tv.allowsUndo = true
        tv.importsGraphics = false
        tv.isAutomaticQuoteSubstitutionEnabled = false
        tv.isAutomaticDashSubstitutionEnabled = false
        tv.drawsBackground = false
        tv.baseFont = baseFont
        tv.inkColor = inkColor
        tv.font = baseFont
        tv.textContainerInset = NSSize(width: 0, height: 6)
        tv.isVerticallyResizable = true
        tv.isHorizontallyResizable = false
        tv.autoresizingMask = [.width]
        tv.textContainer?.widthTracksTextView = true
        tv.textContainer?.lineFragmentPadding = 5
        let para = NSMutableParagraphStyle()
        para.lineSpacing = Self.lineSpacing
        tv.defaultParagraphStyle = para
        tv.typingAttributes = [.font: baseFont, .paragraphStyle: para, .foregroundColor: inkColor]
        tv.setAccessibilityLabel("Reply text")
        controller?.textView = tv
        let scroll = NSScrollView()
        scroll.drawsBackground = false
        scroll.hasVerticalScroller = true
        scroll.autohidesScrollers = true
        scroll.borderType = .noBorder
        scroll.documentView = tv
        scroll.contentView.postsBoundsChangedNotifications = true
        context.coordinator.boundsObserver = NotificationCenter.default.addObserver(forName: NSView.boundsDidChangeNotification, object: scroll.contentView, queue: .main) { [weak tv] _ in
            MainActor.assumeIsolated { tv?.reportGeometry() }
        }
        return scroll
    }

    func updateNSView(_ scroll: NSScrollView, context: Context) {
        context.coordinator.parent = self
        guard let tv = scroll.documentView as? ComposeNSTextView else { return }
        tv.handlers = self
        tv.controller = controller
        if controller?.textView !== tv { controller?.textView = tv }
        tv.isEditable = editable
        tv.inkColor = inkColor
        tv.applyBaseFontIfNeeded(baseFont, inkColor: inkColor)
        if tv.plainTextWithoutAttachments != text {
            let keep = tv.selectedRange()
            let para = NSMutableParagraphStyle()
            para.lineSpacing = Self.lineSpacing
            let attrs: [NSAttributedString.Key: Any] = [.font: baseFont, .paragraphStyle: para, .foregroundColor: inkColor]
            tv.textStorage?.setAttributedString(NSAttributedString(string: text, attributes: attrs))
            tv.typingAttributes = attrs
            let end = (text as NSString).length
            tv.setSelectedRange(NSRange(location: min(keep.location, end), length: 0))
            controller?.syncSelectionState()
        }
        let changedGhost = tv.ghost != ghost || tv.ghostBelow != ghostBelow
        tv.ghost = ghost
        tv.ghostBelow = ghostBelow
        tv.ghostColor = ghostColor
        tv.gapColor = gapColor
        tv.refreshGaps()
        if changedGhost { tv.needsDisplay = true }
        if let selection {
            let end = (tv.string as NSString).length
            if NSMaxRange(selection) <= end { tv.setSelectedRange(selection); tv.scrollRangeToVisible(selection) }
            DispatchQueue.main.async { onCaretApplied() }
        } else if let caret {
            let at = min(caret, (tv.string as NSString).length)
            tv.setSelectedRange(NSRange(location: at, length: 0))
            tv.scrollRangeToVisible(NSRange(location: at, length: 0))
            DispatchQueue.main.async { onCaretApplied() }
        }
        if !context.coordinator.focusedOnce {
            context.coordinator.focusedOnce = true
            DispatchQueue.main.async { tv.window?.makeFirstResponder(tv) }
        }
        DispatchQueue.main.async { tv.reportGeometry() }
    }
}

/// The text view behind `ComposeEditor`.
final class ComposeNSTextView: NSTextView {
    var handlers: ComposeEditor?
    weak var controller: ComposeEditorController?
    var baseFont: NSFont = ComposeEditor.font
    var inkColor: NSColor = .labelColor
    var ghost: String?
    var ghostBelow = false
    var ghostColor: NSColor = .tertiaryLabelColor
    var gapColor: NSColor = .systemPurple
    private var lastHeight: CGFloat = -1
    private var lastVisible: Bool?

    var plainTextWithoutAttachments: String {
        string.replacingOccurrences(of: "\u{FFFC}", with: "")
    }

    func applyBaseFontIfNeeded(_ newFont: NSFont, inkColor newInk: NSColor) {
        let fontChanged = baseFont.fontName != newFont.fontName || abs(baseFont.pointSize - newFont.pointSize) > 0.1
        baseFont = newFont
        inkColor = newInk
        if fontChanged {
            let fm = NSFontManager.shared
            if let storage = textStorage, storage.length > 0 {
                let full = NSRange(location: 0, length: storage.length)
                storage.beginEditing()
                storage.enumerateAttribute(.font, in: full) { val, range, _ in
                    let traits = (val as? NSFont).map { fm.traits(of: $0) } ?? []
                    var converted = newFont
                    if traits.contains(.boldFontMask) { converted = fm.convert(converted, toHaveTrait: .boldFontMask) }
                    if traits.contains(.italicFontMask) { converted = fm.convert(converted, toHaveTrait: .italicFontMask) }
                    storage.addAttribute(.font, value: converted, range: range)
                }
                storage.endEditing()
            }
            var typing = typingAttributes
            typing[.font] = newFont
            typing[.foregroundColor] = newInk
            typingAttributes = typing
            font = newFont
            reportGeometry()
        }
    }

    // MARK: Paste (images, GIFs, files, plain text)

    override func paste(_ sender: Any?) {
        let pb = NSPasteboard.general
        // 1. Pasted image or GIF directly from clipboard
        if let (att, preview) = ComposeAttachmentLoader.inlineImage(from: pb) {
            controller?.insertInlineImage(att, preview: preview)
            return
        }
        // 2. Pasted file URLs (images/GIFs insert inline; other files attach)
        if let urls = pb.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL], !urls.isEmpty {
            var fileAttachments: [OutgoingAttachment] = []
            for url in urls {
                if ComposeAttachmentLoader.isImageURL(url), let (att, preview) = ComposeAttachmentLoader.loadInlineImage(at: url) {
                    controller?.insertInlineImage(att, preview: preview)
                } else if let file = ComposeAttachmentLoader.loadFile(at: url) {
                    fileAttachments.append(file)
                }
            }
            if !fileAttachments.isEmpty { handlers?.onAttachFiles(fileAttachments) }
            return
        }
        // 3. Regular text: paste matching current composer font/style cleanly
        pasteAsPlainText(sender)
    }

    // MARK: Keys

    override func keyDown(with event: NSEvent) {
        if let key = Self.composeKey(event), handlers?.onKey(key) == true { return }
        super.keyDown(with: event)
    }

    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        if window?.firstResponder === self {
            let mods = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
            let chars = event.charactersIgnoringModifiers?.lowercased() ?? ""
            if mods == .command {
                switch chars {
                case "b": controller?.toggleBold(); return true
                case "i": controller?.toggleItalic(); return true
                case "u": controller?.toggleUnderline(); return true
                case "k": controller?.openLinkEditor(); return true
                default: break
                }
            }
            if let key = Self.composeKey(event), [ComposeKey.commandReturn, .commandShiftReturn, .commandJ, .commandS].contains(key) {
                if handlers?.onKey(key) == true { return true }
            }
        }
        return super.performKeyEquivalent(with: event)
    }

    /// The composer's keys, from a key event. Anything else is the editor's.
    static func composeKey(_ event: NSEvent) -> ComposeKey? {
        let mods = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
        let command = mods.contains(.command), shift = mods.contains(.shift)
        let other = !mods.intersection([.control, .option]).isEmpty
        guard !other else { return nil }
        switch event.keyCode {
        case 48: return command ? nil : (shift ? .shiftTab : .tab)
        case 124: return command || shift ? nil : .right
        case 53: return .escape
        case 36, 76: return command ? (shift ? .commandShiftReturn : .commandReturn) : nil
        default: break
        }
        let chars = event.charactersIgnoringModifiers?.lowercased() ?? ""
        if command, !shift {
            if chars == "j" { return .commandJ }
            if chars == "s" { return .commandS }
            return nil
        }
        if !command, !shift, chars.count == 1, let n = Int(chars), (1...9).contains(n) { return .digit(n) }
        return nil
    }

    // MARK: Focus

    override func becomeFirstResponder() -> Bool {
        let ok = super.becomeFirstResponder()
        if ok { handlers?.onFocus(true) }
        return ok
    }

    override func resignFirstResponder() -> Bool {
        let ok = super.resignFirstResponder()
        if ok { handlers?.onFocus(false) }
        return ok
    }

    // MARK: The grey proposal

    private var paragraph: NSParagraphStyle {
        let p = NSMutableParagraphStyle()
        p.lineSpacing = ComposeEditor.lineSpacing
        return p
    }

    private var ghostAttributed: NSAttributedString? {
        guard let ghost, !ghost.isEmpty else { return nil }
        return NSAttributedString(string: ghost, attributes: [.font: baseFont, .foregroundColor: ghostColor,
                                                              .paragraphStyle: paragraph])
    }

    /// Where the proposal is drawn: at the start of an empty body, or a blank line below the reader's notes (⌘J).
    var ghostRect: NSRect? {
        guard let g = ghostAttributed, let container = textContainer, let lm = layoutManager else { return nil }
        let pad = container.lineFragmentPadding
        let width = max(bounds.width - textContainerInset.width * 2 - pad * 2, 40)
        var y = textContainerOrigin.y
        if ghostBelow && !string.isEmpty {
            lm.ensureLayout(for: container)
            y += lm.usedRect(for: container).maxY + (baseFont.boundingRectForFont.height + ComposeEditor.lineSpacing)
        }
        let size = g.boundingRect(with: NSSize(width: width, height: .greatestFiniteMagnitude),
                                  options: [.usesLineFragmentOrigin, .usesFontLeading]).size
        return NSRect(x: textContainerOrigin.x + pad, y: y, width: width, height: ceil(size.height))
    }

    override func draw(_ dirtyRect: NSRect) {
        super.draw(dirtyRect)
        if let g = ghostAttributed, let r = ghostRect {
            g.draw(with: r, options: [.usesLineFragmentOrigin, .usesFontLeading])
        }
    }

    override func mouseDown(with event: NSEvent) {
        let point = convert(event.locationInWindow, from: nil)
        if let g = ghostAttributed, let r = ghostRect, r.insetBy(dx: -4, dy: -4).contains(point) {
            handlers?.onAcceptGhost(Self.index(in: g, width: r.width, at: NSPoint(x: point.x - r.minX, y: point.y - r.minY)))
            return
        }
        super.mouseDown(with: event)
    }

    /// The character offset (UTF-16) of a point in the laid-out proposal, snapped to the start of the word clicked.
    static func index(in text: NSAttributedString, width: CGFloat, at point: NSPoint) -> Int {
        let storage = NSTextStorage(attributedString: text)
        let lm = NSLayoutManager()
        let container = NSTextContainer(size: NSSize(width: width, height: .greatestFiniteMagnitude))
        container.lineFragmentPadding = 0
        lm.addTextContainer(container)
        storage.addLayoutManager(lm)
        lm.ensureLayout(for: container)
        var fraction: CGFloat = 0
        let i = lm.characterIndex(for: point, in: container, fractionOfDistanceBetweenInsertionPoints: &fraction)
        let s = text.string as NSString
        var start = min(i, s.length)
        while start > 0, let c = Unicode.Scalar(s.character(at: start - 1)), !CharacterSet.whitespacesAndNewlines.contains(c) { start -= 1 }
        return start
    }

    // MARK: Gaps and geometry

    func refreshGaps() {
        guard let lm = layoutManager else { return }
        let all = NSRange(location: 0, length: (string as NSString).length)
        lm.removeTemporaryAttribute(.backgroundColor, forCharacterRange: all)
        lm.removeTemporaryAttribute(.foregroundColor, forCharacterRange: all)
        for r in ReplyGaps.nsRanges(in: string) {
            lm.addTemporaryAttribute(.backgroundColor, value: gapColor.withAlphaComponent(0.16), forCharacterRange: r)
            lm.addTemporaryAttribute(.foregroundColor, value: gapColor, forCharacterRange: r)
        }
    }

    /// Tells SwiftUI how tall the text and proposal are, and whether all of the proposal is on screen.
    func reportGeometry() {
        guard let container = textContainer, let lm = layoutManager else { return }
        lm.ensureLayout(for: container)
        let textBottom = lm.usedRect(for: container).maxY + textContainerInset.height * 2
        let ghostBottom = ghostRect.map { $0.maxY + textContainerInset.height } ?? 0
        let height = ceil(max(textBottom, ghostBottom))
        if minSize.height != height {
            minSize = NSSize(width: 0, height: height)
            sizeToFit()
        }
        if height != lastHeight {
            lastHeight = height
            handlers?.onHeight(height)
        }
        let visible: Bool = {
            guard let r = ghostRect, let clip = enclosingScrollView?.contentView else { return true }
            let shown = convert(clip.bounds, from: clip)
            return shown.minY <= r.minY + 1 && shown.maxY >= r.maxY - 1
        }()
        if visible != lastVisible {
            lastVisible = visible
            handlers?.onGhostVisible(visible)
        }
        needsDisplay = true
    }
}
#endif
