// The focus reader's AppKit text: an explicit TextKit 1 stack (storage → FocusLayoutManager → container → text view),
// so layout, drawing and hit-testing share one geometry that tests can measure.
//
// Why the layout manager matters: the body is set at 1.5× line height. TextKit puts all of that extra leading *above*
// each line's glyphs, so the blank band under a line belonged to the line below it. A pointer resting just under the
// words it was aimed at (where an I-beam naturally sits) selected, and so highlighted, the next line down, and the
// selection shading sat half a line too high. FocusLayoutManager moves the baseline up by half the extra leading, so
// every line's glyphs sit in the middle of their own line box, and splits the space between paragraphs at its middle
// too: the space between two lines is shared evenly between them, and the highlight band is centred on the words.

#if os(macOS)
import AppKit
import SwiftUI
import CounterphaseMail

// MARK: - Layout

final class FocusLayoutManager: NSLayoutManager, NSLayoutManagerDelegate {
    /// Splits a paragraph's extra leading evenly above and below its glyphs. Off only to show the old behaviour in tests.
    var centresLeading = true
    private var drawOrigin = NSPoint.zero

    override init() {
        super.init()
        delegate = self
    }

    required init?(coder: NSCoder) {
        super.init(coder: coder)
        delegate = self
    }

    func layoutManager(_ layoutManager: NSLayoutManager, shouldSetLineFragmentRect lineFragmentRect: UnsafeMutablePointer<NSRect>,
                       lineFragmentUsedRect: UnsafeMutablePointer<NSRect>, baselineOffset: UnsafeMutablePointer<CGFloat>,
                       in textContainer: NSTextContainer, forGlyphRange glyphRange: NSRange) -> Bool {
        guard centresLeading, glyphRange.length > 0, let storage = textStorage, storage.length > 0 else { return false }
        let chars = characterRange(forGlyphRange: glyphRange, actualGlyphRange: nil)
        guard chars.location < storage.length else { return false }
        let text = storage.string as NSString
        let paragraph = text.paragraphRange(for: NSRange(location: chars.location, length: 0))
        let style = storage.attribute(.paragraphStyle, at: chars.location, effectiveRange: nil) as? NSParagraphStyle ?? .default
        var changed = false

        /// The extra line height of a line in this style and font (1.5× body text has half a line of it).
        func extra(_ style: NSParagraphStyle, at index: Int) -> CGFloat {
            guard style.lineHeightMultiple > 1, let font = storage.attribute(.font, at: index, effectiveRange: nil) as? NSFont else { return 0 }
            return defaultLineHeight(for: font) * (style.lineHeightMultiple - 1)
        }
        // 1. The extra line height: half above the glyphs, half below.
        let own = extra(style, at: chars.location)
        if own > 0 {
            baselineOffset.pointee -= own / 2
            changed = true
        }
        // 2. The space between paragraphs: TextKit gives all of `paragraphSpacing` to the paragraph above and all of
        //    `paragraphSpacingBefore` to the one below. Move the boundary to the middle of the white space between the
        //    two lines' glyphs. The last line of a paragraph gives up `d`; the first line of the next takes it back above
        //    its glyphs, so nothing moves on screen.
        func split(above: NSParagraphStyle, aboveIndex: Int, below: NSParagraphStyle, belowIndex: Int) -> CGFloat {
            let whiteAbove = above.paragraphSpacing + extra(above, at: aboveIndex) / 2
            let whiteBelow = below.paragraphSpacingBefore + extra(below, at: belowIndex) / 2
            return (whiteAbove - whiteBelow) / 2
        }
        let end = NSMaxRange(paragraph)
        if NSMaxRange(chars) >= end, end < storage.length {
            let next = storage.attribute(.paragraphStyle, at: end, effectiveRange: nil) as? NSParagraphStyle ?? .default
            lineFragmentRect.pointee.size.height -= split(above: style, aboveIndex: chars.location, below: next, belowIndex: end)
            changed = true
        }
        if chars.location == paragraph.location, paragraph.location > 0 {
            let prevIndex = text.paragraphRange(for: NSRange(location: paragraph.location - 1, length: 0)).location
            let lastLineStart = max(prevIndex, paragraph.location - 1)
            let previous = storage.attribute(.paragraphStyle, at: paragraph.location - 1, effectiveRange: nil) as? NSParagraphStyle ?? .default
            let d = split(above: previous, aboveIndex: lastLineStart, below: style, belowIndex: chars.location)
            lineFragmentRect.pointee.size.height += d
            lineFragmentUsedRect.pointee.origin.y += d
            baselineOffset.pointee += d
            changed = true
        }
        return changed
    }

    override func drawBackground(forGlyphRange glyphsToShow: NSRange, at origin: NSPoint) {
        drawOrigin = origin
        super.drawBackground(forGlyphRange: glyphsToShow, at: origin)
    }

    /// Highlights and the selection as soft rounded bands around the words, not slabs filling the whole line box.
    override func fillBackgroundRectArray(_ rectArray: UnsafePointer<NSRect>, count rectCount: Int, forCharacterRange charRange: NSRange,
                                          color: NSColor) {
        guard let storage = textStorage, let container = textContainers.first, charRange.location < storage.length else {
            super.fillBackgroundRectArray(rectArray, count: rectCount, forCharacterRange: charRange, color: color)
            return
        }
        color.setFill()
        for i in 0..<rectCount {
            let r = rectArray[i]
            guard r.width > 0.5, r.height > 0.5 else { continue }
            // 3 December 2026: AppKit passes a multi-line selection as first line, ONE block for every middle line, last
            // line. Treating each rect as a single line drew only one of the middle lines ("3 lines max", "it skips a
            // line"). So: one band per line fragment the rect covers, clipped to the rect and to the line's text.
            let glyphs = glyphRange(forBoundingRect: r.offsetBy(dx: -drawOrigin.x, dy: -drawOrigin.y), in: container)
            var drew = false
            enumerateLineFragments(forGlyphRange: glyphs) { lineRect, usedRect, _, lineGlyphs, _ in
                let line = lineRect.offsetBy(dx: self.drawOrigin.x, dy: self.drawOrigin.y)
                let used = usedRect.offsetBy(dx: self.drawOrigin.x, dy: self.drawOrigin.y)
                guard line.maxY > r.minY + 0.5, line.minY < r.maxY - 0.5 else { return }
                let minX = max(r.minX, used.minX), maxX = min(r.maxX, used.maxX)
                guard maxX - minX > 0.5 else { return }
                drew = true
                let glyph = lineGlyphs.location
                let char = self.characterIndexForGlyph(at: glyph)
                guard char < storage.length, storage.attribute(.attachment, at: char, effectiveRange: nil) == nil,
                      let font = storage.attribute(.font, at: char, effectiveRange: nil) as? NSFont else {
                    let box = NSRect(x: minX, y: max(r.minY, line.minY), width: maxX - minX,
                                     height: max(0, min(r.maxY, line.maxY) - max(r.minY, line.minY)))
                    NSBezierPath(roundedRect: box, xRadius: 6, yRadius: 6).fill()
                    return
                }
                let baseline = line.minY + self.location(forGlyphAt: glyph).y
                let pad = font.pointSize * 0.16
                let top = max(r.minY, baseline - font.ascender - pad)
                let bottom = min(r.maxY, baseline - font.descender + pad)
                let band = NSRect(x: minX - 1.5, y: top, width: maxX - minX + 3, height: max(0, bottom - top))
                NSBezierPath(roundedRect: band, xRadius: 3, yRadius: 3).fill()
            }
            if !drew { NSBezierPath(roundedRect: r, xRadius: 6, yRadius: 6).fill() }
        }
    }
}

// MARK: - Images

/// An image in the text: drawn with rounded corners, or as a quiet card while it is blocked, loading or missing. Its
/// size is reserved from the markup's width and height, so the text does not jump when it arrives.
final class FocusImageCell: NSTextAttachmentCell {
    enum Phase { case blocked, loading, ready(NSImage), failed }

    struct Style {
        var card: NSColor
        var line: NSColor
        var dim: NSColor
        var faint: NSColor
        var accent: NSColor
        var isDark: Bool
    }

    let picture: ReaderImage
    var phase: Phase
    var column: CGFloat
    let style: Style
    /// Where its U+FFFC sits in the text storage.
    var index = 0

    static let cardHeight: CGFloat = 64
    static let blockedLine = "Images off"
    static let showLine = "Show"
    static let blockedHeight: CGFloat = 132

    init(picture: ReaderImage, phase: Phase, column: CGFloat, style: Style) {
        self.picture = picture; self.phase = phase; self.column = column; self.style = style
        super.init(textCell: "")
    }

    required init(coder: NSCoder) { fatalError("not coded") }

    var isReady: Bool { if case .ready = phase { true } else { false } }

    /// The natural size in points: the markup's, else the loaded bitmap's.
    var natural: NSSize? {
        var w = CGFloat(picture.width), h = CGFloat(picture.height)
        if case .ready(let bitmap) = phase, bitmap.size.width > 0 {
            if w == 0 { w = bitmap.size.width }
            if h == 0 || picture.width == 0 { h = w * bitmap.size.height / bitmap.size.width }
        }
        return w > 0 && h > 0 ? NSSize(width: w, height: h) : nil
    }

    var displaySize: NSSize {
        guard let n = natural else { return NSSize(width: column, height: Self.cardHeight) }
        var w = min(n.width, column), h = w * n.height / n.width
        let tallest = column * 1.3
        if h > tallest { w *= tallest / h; h = tallest }
        if !isReady { h = max(h, Self.cardHeight); w = max(w, min(column, 260)) }
        // Waiting for consent: a quiet card, not a page of empty space. Once allowed, the full shape is held while it loads.
        if case .blocked = phase { h = min(h, Self.blockedHeight) }
        return NSSize(width: w.rounded(), height: h.rounded())
    }

    override func cellSize() -> NSSize { displaySize }
    override func cellBaselineOffset() -> NSPoint { .zero }
    override func wantsToTrackMouse() -> Bool { true }

    override func draw(withFrame frame: NSRect, in controlView: NSView?) {
        let radius: CGFloat = 8
        let shape = NSBezierPath(roundedRect: frame.insetBy(dx: 0.5, dy: 0.5), xRadius: radius, yRadius: radius)
        if case .ready(let bitmap) = phase {
            NSGraphicsContext.saveGraphicsState()
            shape.addClip()
            bitmap.draw(in: frame, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true,
                        hints: [.interpolation: NSImageInterpolation.high])
            NSGraphicsContext.restoreGraphicsState()
            // A hairline keeps white-edged pictures from bleeding into a light page, and dark ones into a dark page.
            (style.isDark ? style.line : NSColor.black.withAlphaComponent(0.07)).setStroke()
            shape.lineWidth = 1
            shape.stroke()
            return
        }
        style.card.setFill()
        shape.fill()
        style.line.setStroke()
        shape.lineWidth = 1
        shape.stroke()

        let label = NSMutableAttributedString()
        let small = NSFont.systemFont(ofSize: 12.5)
        func add(_ s: String, _ color: NSColor, _ font: NSFont = small) {
            label.append(NSAttributedString(string: s, attributes: [.font: font, .foregroundColor: color]))
        }
        let symbol: String
        switch phase {
        case .blocked:
            symbol = "photo"
            // Off by Settings → Mail → Remote images (Ask first): the card says so and how to show them.
            add(FocusImageCell.blockedLine, style.dim)
            if !picture.alt.isEmpty { add(" · " + picture.alt, style.faint) }
            add(" · ", style.faint)
            add(FocusImageCell.showLine, style.accent, .systemFont(ofSize: 12.5, weight: .medium))
        case .loading:
            symbol = "photo"
            add("Loading image…", style.faint)
        case .failed:
            symbol = "photo.badge.exclamationmark"
            add(picture.alt.isEmpty ? "Image unavailable" : picture.alt, style.faint)
        case .ready:
            return
        }
        let para = NSMutableParagraphStyle()
        para.lineBreakMode = .byTruncatingTail
        label.addAttribute(.paragraphStyle, value: para, range: NSRange(location: 0, length: label.length))
        let iconSize: CGFloat = 15
        let gap: CGFloat = 8
        let textSize = label.size()
        let maxText = frame.width - 32 - iconSize - gap
        let textWidth = min(textSize.width, maxText)
        let total = iconSize + gap + textWidth
        let x = frame.midX - total / 2
        if let icon = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)?
            .withSymbolConfiguration(.init(pointSize: 13, weight: .regular).applying(.init(paletteColors: [style.dim]))) {
            let s = icon.size
            icon.draw(in: NSRect(x: x + (iconSize - s.width) / 2, y: frame.midY - s.height / 2, width: s.width, height: s.height),
                      from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
        }
        label.draw(with: NSRect(x: x + iconSize + gap, y: frame.midY - textSize.height / 2, width: textWidth, height: textSize.height),
                   options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine])
    }
}

// MARK: - The text view

final class FocusNSTextView: NSTextView {
    var measure: CGFloat = 620 { didSet { if measure != oldValue { layoutColumn() } } }
    var onKey: ((ShellKey) -> Bool)?
    var onEscape: (() -> Void)?
    var closeAction: (@MainActor () -> Void)?
    /// The menu for a click on a highlight (Copy, Remove), given its character index in the storage.
    var highlightMenu: ((Int) -> NSMenu?)?
    /// Makes the selection a highlight.
    var onHighlight: (() -> Void)?
    var palette: APPalette = .light { didSet { if palette != oldValue { floatButton = nil } } }

    private var tracking = false
    private var floatButton: NSView? { didSet { if oldValue !== floatButton { oldValue?.removeFromSuperview() } } }

    /// The reader's text system: TextKit 1, so layout, drawing and hit-testing share FocusLayoutManager's geometry.
    static func make() -> FocusNSTextView {
        let storage = NSTextStorage()
        let layout = FocusLayoutManager()
        storage.addLayoutManager(layout)
        let container = NSTextContainer(size: NSSize(width: 600, height: CGFloat.greatestFiniteMagnitude))
        container.widthTracksTextView = true
        container.lineFragmentPadding = 0
        layout.addTextContainer(container)
        let tv = FocusNSTextView(frame: NSRect(x: 0, y: 0, width: 800, height: 600), textContainer: container)
        tv.isEditable = false
        tv.isSelectable = true
        tv.isRichText = true
        tv.drawsBackground = false
        tv.usesFindBar = true
        tv.isIncrementalSearchingEnabled = true
        tv.minSize = .zero
        tv.maxSize = NSSize(width: CGFloat.greatestFiniteMagnitude, height: CGFloat.greatestFiniteMagnitude)
        tv.isVerticallyResizable = true
        tv.isHorizontallyResizable = false
        tv.autoresizingMask = [.width]
        tv.layoutColumn()
        return tv
    }

    override func setFrameSize(_ newSize: NSSize) {
        super.setFrameSize(newSize)
        layoutColumn()
    }

    /// Centres a column of the reading measure.
    func layoutColumn() {
        let side = max(28, ((bounds.width - measure) / 2).rounded())
        let inset = NSSize(width: side, height: 44)
        if textContainerInset != inset {
            textContainerInset = inset
            updateFloat()
        }
    }

    /// The character under a point in the view, or nil when the point is off the text (in the margins, past a line's end).
    func characterIndex(atViewPoint p: NSPoint) -> Int? {
        guard let lm = layoutManager, let tc = textContainer, let storage = textStorage, storage.length > 0 else { return nil }
        let q = NSPoint(x: p.x - textContainerOrigin.x, y: p.y - textContainerOrigin.y)
        var fraction: CGFloat = 0
        let glyph = lm.glyphIndex(for: q, in: tc, fractionOfDistanceThroughGlyph: &fraction)
        let line = lm.lineFragmentRect(forGlyphAt: glyph, effectiveRange: nil)
        let used = lm.lineFragmentUsedRect(forGlyphAt: glyph, effectiveRange: nil)
        guard line.minY <= q.y, q.y <= line.maxY, used.minX - 2 <= q.x, q.x <= used.maxX + 2 else { return nil }
        return lm.characterIndexForGlyph(at: glyph)
    }

    override func mouseDown(with event: NSEvent) {
        let p = convert(event.locationInWindow, from: nil)
        let index = characterIndex(atViewPoint: p)
        floatButton?.isHidden = true
        tracking = true
        super.mouseDown(with: event)   // runs the drag; returns on mouse up
        tracking = false
        let plain = event.modifierFlags.intersection([.shift, .command, .option, .control]).isEmpty
        if event.clickCount == 1, plain, selectedRange().length == 0, let index, let menu = highlightMenu?(index) {
            menu.popUp(positioning: nil, at: p, in: self)
        }
        updateFloat()
    }

    override func setSelectedRanges(_ ranges: [NSValue], affinity: NSSelectionAffinity, stillSelecting: Bool) {
        super.setSelectedRanges(ranges, affinity: affinity, stillSelecting: stillSelecting)
        if !stillSelecting, !tracking { updateFloat() }
    }

    override func cancelOperation(_ sender: Any?) { onEscape?() }

    override func keyDown(with event: NSEvent) {
        let mods = event.modifierFlags.intersection([.command, .control, .option])
        if event.keyCode == 53 { onEscape?(); return }
        if mods.isEmpty, let c = event.charactersIgnoringModifiers, c.count == 1, "hHtTdD+=-".contains(c), let key = c.first {
            if onKey?(.char(key)) == true { return }
        }
        super.keyDown(with: event)
    }

    // MARK: Floating Highlight button

    /// The rects the selection covers, in view coordinates, first line first.
    func selectionRects() -> [NSRect] {
        let r = selectedRange()
        guard r.length > 0, let lm = layoutManager, let tc = textContainer else { return [] }
        let glyphs = lm.glyphRange(forCharacterRange: r, actualCharacterRange: nil)
        var rects: [NSRect] = []
        lm.enumerateEnclosingRects(forGlyphRange: glyphs, withinSelectedGlyphRange: glyphs, in: tc) { rect, _ in
            if rect.width > 1 { rects.append(rect.offsetBy(dx: self.textContainerOrigin.x, dy: self.textContainerOrigin.y)) }
        }
        return rects
    }

    /// Shows a small "Highlight H" pill just above the selection (below it when the top is off screen).
    func updateFloat() {
        let rects = selectionRects()
        let text = (textStorage?.string ?? "") as NSString
        let r = selectedRange()
        let meaningful = r.length > 0 && NSMaxRange(r) <= text.length
            && !text.substring(with: r).replacingOccurrences(of: "\u{FFFC}", with: "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        guard meaningful, let first = rects.first, let last = rects.last, onHighlight != nil else {
            floatButton?.isHidden = true
            return
        }
        let button: NSView
        if let existing = floatButton { button = existing } else { button = makeFloat(); floatButton = button }
        let size = button.fittingSize
        let column = NSRect(x: textContainerOrigin.x, y: 0, width: measure, height: bounds.height)
        var x: CGFloat, y: CGFloat
        if bounds.width - column.maxX >= size.width + 12 {
            // In the margin beside the selection's last line: it never covers a word.
            x = column.maxX + 4
            y = last.midY - size.height / 2
        } else {
            x = first.minX + min(first.width, 240) / 2 - size.width / 2
            x = min(max(x, column.minX - 8), column.maxX - size.width + 8)
            y = first.minY - size.height
            if y < visibleRect.minY + 4 { y = last.maxY }
        }
        button.frame = NSRect(x: x.rounded(), y: y.rounded(), width: size.width, height: size.height)
        button.isHidden = false
    }

    private func makeFloat() -> NSView {
        let view = NSHostingView(rootView: FocusFloatingHighlight { [weak self] in self?.onHighlight?() }
            .environment(\.apPalette, palette))
        view.setFrameSize(view.fittingSize)
        addSubview(view)
        return view
    }
}

/// The pill that floats above a selection.
struct FocusFloatingHighlight: View {
    @Environment(\.apPalette) private var p
    var action: () -> Void
    var body: some View {
        GlassReader { glass in
            if glass {
                PillButton("Highlight", key: "H", primary: FocusType.highlightHue, action: action)
                    .environment(\.apPillGlass, true)
                    .padding(6)   // room for the glass's own shadow
            } else {
                PillButton("Highlight", key: "H", primary: FocusType.highlightHue, action: action)
                    .background(Capsule().fill(p.card))
                    .apShadow(p)
                    .padding(6)   // room for the shadow
            }
        }
        .help("Keep this passage (H)")
    }
}

/// An NSMenuItem action that runs a closure.
final class FocusMenuAction: NSObject {
    let run: () -> Void
    init(_ run: @escaping () -> Void) { self.run = run }
    @objc func fire(_ sender: Any?) { run() }

    static func item(_ title: String, _ run: @escaping () -> Void) -> NSMenuItem {
        let action = FocusMenuAction(run)
        let item = NSMenuItem(title: title, action: #selector(fire(_:)), keyEquivalent: "")
        item.target = action
        item.representedObject = action   // keeps the target alive as long as the item
        return item
    }
}
#endif
