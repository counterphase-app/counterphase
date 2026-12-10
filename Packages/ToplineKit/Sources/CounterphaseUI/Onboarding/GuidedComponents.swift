// The guided screens' parts, shared by onboarding and Settings: choice cards with a radio mark, the consent box,
// fields, check boxes, switches and a progress bar. All are drawn here rather than taken from AppKit, so they follow
// the palette and render in `ImageRenderer` (screenshots) as on screen.

import SwiftUI
import AppKit

// MARK: - Layout

private struct GuidedCompactKey: EnvironmentKey { static let defaultValue = false }
extension EnvironmentValues {
    /// Settings sets this: titles and choice cards draw at pane density (no icon tiles, explanations on hover),
    /// while onboarding keeps the larger, explained version.
    var apGuidedCompact: Bool {
        get { self[GuidedCompactKey.self] }
        set { self[GuidedCompactKey.self] = newValue }
    }
}

/// A step or pane title: a tinted icon tile, the title and one sentence under it.
struct GuidedTitle: View {
    @Environment(\.apPalette) private var p
    var symbol: String
    var title: String
    var subtitle: String
    var tint: Color

    @Environment(\.apGuidedCompact) private var compact

    var body: some View {
        if compact {
            HStack(spacing: 8) {
                Text(title).font(.system(size: 20, weight: .semibold)).foregroundStyle(p.ink)
                InfoHover(text: subtitle)
                Spacer(minLength: 0)
            }
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)
        } else {
            full
        }
    }

    private var full: some View {
        HStack(alignment: .top, spacing: 14) {
            Image(systemName: symbol)
                .font(.system(size: 20, weight: .semibold))
                .foregroundStyle(tint)
                .frame(width: 44, height: 44)
                .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(tint.opacity(0.16)))
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.system(size: 24, weight: .semibold)).foregroundStyle(p.ink)
                Text(subtitle).font(.system(size: 14)).foregroundStyle(p.dim).fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }
}

/// A faint ⓘ that explains a heading: a click opens the explanation in a small popover, hover shows it as a tooltip,
/// and VoiceOver reads it. Headings stay one short line.
struct InfoHover: View {
    @Environment(\.apPalette) private var p
    var text: String
    @State private var shown = false
    var body: some View {
        if !text.isEmpty {
            Button { shown.toggle() } label: {
                Image(systemName: shown ? "info.circle.fill" : "info.circle")
                    .font(.system(size: 12))
                    .foregroundStyle(shown ? p.dim : p.faint)
                    .frame(width: 18, height: 18)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help(text)
            .popover(isPresented: $shown, arrowEdge: .bottom) { InfoPopoverText(text: text) }
            .accessibilityLabel("More about this")
            .accessibilityHint(text)
        }
    }
}

/// The text an ⓘ opens: a short paragraph at a readable width.
struct InfoPopoverText: View {
    var text: String
    var body: some View {
        Text(text)
            .font(.system(size: 12.5))
            .fixedSize(horizontal: false, vertical: true)
            .frame(width: 280, alignment: .leading)
            .padding(12)
    }
}

/// A small heading inside a pane.
struct GuidedHeading: View {
    @Environment(\.apPalette) private var p
    var text: String
    var tint: Color?
    init(_ text: String, tint: Color? = nil) { self.text = text; self.tint = tint }
    var body: some View {
        HStack(spacing: 8) {
            if let tint { Circle().fill(tint).frame(width: 8, height: 8) }
            Text(text).font(.system(size: 15, weight: .semibold)).foregroundStyle(p.ink)
        }
        .accessibilityAddTraits(.isHeader)
    }
}

/// Quiet explanatory text.
struct GuidedNote: View {
    @Environment(\.apPalette) private var p
    var text: String
    var color: Color?
    init(_ text: String, color: Color? = nil) { self.text = text; self.color = color }
    var body: some View {
        Text(text).font(.system(size: 12.5)).foregroundStyle(color ?? p.dim).fixedSize(horizontal: false, vertical: true)
    }
}

// MARK: - Choice cards

/// One of two (or more) choices: a radio mark, a title, an optional badge, a sentence, and its own controls when chosen.
struct ChoiceCard<Content: View>: View {
    @Environment(\.apPalette) private var p
    var title: String
    var subtitle: String
    var symbol: String
    var tint: Color
    var badge: String?
    var selected: Bool
    var select: () -> Void
    @ViewBuilder var content: Content

    init(title: String, subtitle: String, symbol: String, tint: Color, badge: String? = nil, selected: Bool,
         select: @escaping () -> Void, @ViewBuilder content: () -> Content) {
        self.title = title; self.subtitle = subtitle; self.symbol = symbol; self.tint = tint; self.badge = badge
        self.selected = selected; self.select = select; self.content = content()
    }

    @Environment(\.apGuidedCompact) private var compact

    var body: some View {
        if compact { compactBody } else { fullBody }
    }

    /// Settings: one line per option (radio, title, badge); the sentence and controls only for the chosen one,
    /// on a card drawn like every other Settings card.
    private var compactBody: some View {
        let shape = RoundedRectangle(cornerRadius: APRadius.card, style: .continuous)
        return VStack(alignment: .leading, spacing: 10) {
            Button(action: select) {
                HStack(spacing: 10) {
                    RadioMark(on: selected, tint: tint)
                    Text(title).font(.system(size: 14, weight: .semibold)).foregroundStyle(p.ink)
                    if let badge {
                        Text(badge).font(APType.chip).foregroundStyle(tint)
                            .padding(.horizontal, 7).padding(.vertical, 1)
                            .background(Capsule().fill(tint.opacity(0.14)))
                    }
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help(subtitle)
            .accessibilityHint(subtitle)
            .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
            if selected {
                VStack(alignment: .leading, spacing: 10) {
                    GuidedNote(subtitle)
                    content
                }
                .padding(.leading, 28)
            }
        }
        .padding(.horizontal, 16).padding(.vertical, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(shape.fill(p.card))
        .overlay(shape.strokeBorder(selected ? tint.opacity(0.35) : p.line, lineWidth: 1))
        .apShadow(p)
    }

    private var fullBody: some View {
        let shape = RoundedRectangle(cornerRadius: APRadius.card, style: .continuous)
        return VStack(alignment: .leading, spacing: 12) {
            Button(action: select) {
                HStack(alignment: .top, spacing: 12) {
                    RadioMark(on: selected, tint: tint).padding(.top, 3)
                    Image(systemName: symbol)
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundStyle(tint)
                        .frame(width: 34, height: 34)
                        .background(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).fill(tint.opacity(0.15)))
                    VStack(alignment: .leading, spacing: 3) {
                        HStack(spacing: 8) {
                            Text(title).font(.system(size: 15, weight: .semibold)).foregroundStyle(p.ink)
                            if let badge {
                                Text(badge).font(APType.chip).foregroundStyle(tint)
                                    .padding(.horizontal, 8).padding(.vertical, 1)
                                    .background(Capsule().fill(tint.opacity(0.15)))
                            }
                        }
                        Text(subtitle).font(.system(size: 13)).foregroundStyle(p.dim).fixedSize(horizontal: false, vertical: true)
                    }
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
            if selected {
                content.padding(.leading, 34)
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(shape.fill(selected ? tint.opacity(p.isDark ? 0.08 : 0.05) : p.card))
        .overlay(shape.strokeBorder(selected ? tint.opacity(0.65) : p.line, lineWidth: selected ? 1.5 : 1))
        .apShadow(p)
    }
}

struct RadioMark: View {
    @Environment(\.apPalette) private var p
    var on: Bool
    var tint: Color
    var body: some View {
        ZStack {
            Circle().strokeBorder(on ? tint : p.faint, lineWidth: 1.5)
            if on { Circle().fill(tint).padding(4) }
        }
        .frame(width: 18, height: 18)
        .accessibilityHidden(true)
    }
}

/// A row of small options, one chosen (providers, sizes).
struct ChipPicker<Value: Hashable>: View {
    @Environment(\.apPalette) private var p
    var options: [(Value, String)]
    @Binding var selection: Value
    var tint: Color
    /// The sentence shown on hover over each option, when the short label needs one.
    var help: ((Value) -> String)? = nil
    /// A small mark before each label (the mail services' logos).
    var mark: ((Value) -> AnyView)? = nil

    var body: some View {
        // Wraps onto a second line rather than widening the pane (many providers in Settings → Models).
        FlowRow(spacing: 6) {
            ForEach(options.indices, id: \.self) { i in
                let (value, label) = options[i]
                let on = value == selection
                Button { selection = value } label: {
                    HStack(spacing: 6) {
                        if let mark { mark(value) }
                        Text(label).font(.system(size: 12.5, weight: .medium)).lineLimit(1)
                    }
                        .fixedSize()
                        .foregroundStyle(on ? p.ink : p.text)
                        .padding(.horizontal, 11).padding(.vertical, 5)
                        .background(Capsule().fill(on ? tint.opacity(0.18) : p.card2))
                        .overlay(Capsule().strokeBorder(on ? tint.opacity(0.6) : p.line, lineWidth: 1))
                }
                .buttonStyle(.plain)
                .help(help?(value) ?? "")
                .accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
            }
        }
    }
}

// MARK: - Consent

/// The box that must be ticked before anything is sent off the Mac. Shows the exact statement the consent records.
struct ConsentBox: View {
    @Environment(\.apPalette) private var p
    var statement: String
    var detail: String?
    @Binding var ticked: Bool

    static let warm = Color(hex: 0xE9A03B)

    var body: some View {
        Button { ticked.toggle() } label: {
            HStack(alignment: .top, spacing: 10) {
                CheckMark(on: ticked, tint: Self.warm).padding(.top, 1)
                VStack(alignment: .leading, spacing: 3) {
                    Text(statement + " I accept this.").font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink)
                    if let detail { Text(detail).font(.system(size: 12.5)).foregroundStyle(p.dim).fixedSize(horizontal: false, vertical: true) }
                }
                Spacer(minLength: 0)
            }
            .padding(12)
            .background(RoundedRectangle(cornerRadius: APRadius.group, style: .continuous).fill(Self.warm.opacity(0.10)))
            .overlay(RoundedRectangle(cornerRadius: APRadius.group, style: .continuous).strokeBorder(Self.warm.opacity(0.45), lineWidth: 1))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(statement + " I accept this."))
        .accessibilityValue(Text(ticked ? "ticked" : "not ticked"))
    }
}

struct CheckMark: View {
    @Environment(\.apPalette) private var p
    var on: Bool
    var tint: Color
    var body: some View {
        RoundedRectangle(cornerRadius: 4, style: .continuous)
            .fill(on ? tint : Color.clear)
            .overlay(RoundedRectangle(cornerRadius: 4, style: .continuous).strokeBorder(on ? tint : p.faint, lineWidth: 1.5))
            .overlay(Image(systemName: "checkmark").font(.system(size: 10, weight: .bold)).foregroundStyle(.white).opacity(on ? 1 : 0))
            .frame(width: 17, height: 17)
            .accessibilityHidden(true)
    }
}

/// A labelled check box row.
struct GuidedCheck: View {
    @Environment(\.apPalette) private var p
    var title: String
    var detail: String?
    var tint: Color
    @Binding var on: Bool

    var body: some View {
        Button { on.toggle() } label: {
            HStack(alignment: .top, spacing: 10) {
                CheckMark(on: on, tint: tint).padding(.top, 1)
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).font(.system(size: 13.5)).foregroundStyle(p.ink)
                    if let detail { Text(detail).font(.system(size: 12.5)).foregroundStyle(p.dim).fixedSize(horizontal: false, vertical: true) }
                }
                Spacer(minLength: 0)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityValue(Text(on ? "on" : "off"))
    }
}

/// An on/off setting that takes effect at once: the native small macOS switch, with a spoken label.
///
/// Colour rule: the system accent by default (`tint: nil`); `ConsentBox.warm` only when switching on
/// sends something off this Mac or lowers a safeguard. In screenshots and snapshot tests
/// (`apStaticRendering`) a capsule of the same size is drawn instead of the AppKit control.
struct GuidedSwitch: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    /// Spoken by VoiceOver; not drawn. Usually the row's title.
    let label: String
    /// nil: the accent. `ConsentBox.warm` when switching on sends something off this Mac.
    let tint: Color?
    @Binding var on: Bool

    init(_ label: String, tint: Color? = nil, on: Binding<Bool>) {
        self.label = label
        self.tint = tint
        self._on = on
    }

    /// The size of the native small switch, used by the drawn fallback.
    static let drawnSize = CGSize(width: 30, height: 17)

    var body: some View {
        if staticRendering {
            drawn
        } else {
            Toggle(label, isOn: $on)
                .toggleStyle(.switch)
                .controlSize(.small)
                .labelsHidden()
                .tint(tint)
        }
    }

    private var drawn: some View {
        Button { on.toggle() } label: {
            Capsule().fill(on ? (tint ?? Color.accentColor) : p.line)
                .frame(width: Self.drawnSize.width, height: Self.drawnSize.height)
                .overlay(alignment: on ? .trailing : .leading) { Circle().fill(.white).padding(2).shadow(radius: 0.5) }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(label))
        .accessibilityValue(Text(on ? "on" : "off"))
        .accessibilityAddTraits(.isToggle)
    }
}

/// A row for an on/off setting: title on the left, an optional one-line note under it, the switch at the right.
/// Dims with the row when disabled (a setting that depends on another stays visible, not hidden).
struct GuidedSwitchRow: View {
    @Environment(\.apPalette) private var p
    @Environment(\.isEnabled) private var isEnabled
    let title: String
    var note: String?
    var tint: Color?
    var size: CGFloat
    @Binding var on: Bool

    init(_ title: String, note: String? = nil, tint: Color? = nil, size: CGFloat = 13, on: Binding<Bool>) {
        self.title = title
        self.note = note
        self.tint = tint
        self.size = size
        self._on = on
    }

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.system(size: size)).foregroundStyle(isEnabled ? p.text : p.faint)
                    .fixedSize(horizontal: false, vertical: true)
                if let note { GuidedNote(note) }
            }
            Spacer(minLength: 8)
            GuidedSwitch(title, tint: tint, on: $on)
        }
    }
}

// MARK: - Fields

/// A text field in a rounded box; in screenshots the text (or placeholder) is drawn instead of the AppKit field.
struct GuidedField: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var label: String?
    var placeholder: String
    @Binding var text: String
    var secure = false
    var width: CGFloat?

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let label { Text(label).font(.system(size: 12, weight: .medium)).foregroundStyle(p.dim) }
            Group {
                if staticRendering {
                    Text(text.isEmpty ? placeholder : (secure ? String(repeating: "•", count: min(text.count, 19)) : text))
                        .foregroundStyle(text.isEmpty ? p.faint : p.ink)
                        .frame(maxWidth: .infinity, alignment: .leading)
                } else if secure {
                    SecureField(placeholder, text: $text).textFieldStyle(.plain)
                } else {
                    TextField(placeholder, text: $text).textFieldStyle(.plain)
                }
            }
            .font(.system(size: 13.5))
            .padding(.horizontal, 10).padding(.vertical, 7)
            .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(p.card))
            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(p.line, lineWidth: 1))
            .accessibilityLabel(Text(label ?? placeholder))
        }
        .frame(width: width)
    }
}

/// A multi-line list edited as text, one entry per line.
struct GuidedLines: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var label: String
    var placeholder: String
    @Binding var lines: [String]
    var height: CGFloat = 70

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label).font(.system(size: 12, weight: .medium)).foregroundStyle(p.dim)
            Group {
                if staticRendering {
                    Text(lines.isEmpty ? placeholder : lines.joined(separator: "\n"))
                        .foregroundStyle(lines.isEmpty ? p.faint : p.ink)
                        .frame(maxWidth: .infinity, minHeight: height, alignment: .topLeading)
                } else {
                    TextEditor(text: Binding(get: { lines.joined(separator: "\n") },
                                             set: { lines = $0.components(separatedBy: "\n") }))
                        .scrollContentBackground(.hidden)
                        .frame(minHeight: height)
                }
            }
            .font(.system(size: 13.5))
            .padding(.horizontal, 6).padding(.vertical, 6)
            .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(p.card))
            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(p.line, lineWidth: 1))
            .accessibilityLabel(Text(label))
        }
    }
}

// MARK: - Progress and buttons

struct GuidedProgress: View {
    @Environment(\.apPalette) private var p
    var value: Double?
    var tint: Color
    var body: some View {
        GeometryReader { g in
            ZStack(alignment: .leading) {
                Capsule().fill(p.line)
                Capsule().fill(tint).frame(width: max(8, g.size.width * min(1, max(0, value ?? 0.35))))
            }
        }
        .frame(height: 6)
        .accessibilityValue(Text(value.map { "\(Int($0 * 100)) percent" } ?? "working"))
    }
}

/// The main button of a step: filled in the step's colour (prominent glass on macOS 26). The label is white or ink,
/// whichever reads better on the colour, so the pastel dark-theme colours keep AA contrast.
struct PrimaryButton: View {
    @Environment(\.self) private var environment
    @Environment(\.apPalette) private var p
    var title: String
    var tint: Color
    var enabled: Bool = true
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(title).font(.system(size: 14, weight: .semibold))
                .foregroundStyle(enabled ? APContrast.label(on: tint, in: environment) : p.dim)
                .padding(.horizontal, 18).padding(.vertical, 8)
                .modifier(PrimarySurface(tint: tint, enabled: enabled))
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .disabled(!enabled)
    }
}

/// Prominent glass in the step's colour where glass is on; the solid capsule elsewhere.
private struct PrimarySurface: ViewModifier {
    var tint: Color
    var enabled: Bool

    func body(content: Content) -> some View {
        GlassReader { on in
            if on, #available(macOS 26, iOS 26, *) {
                // Disabled is plain glass: a faded colour under glass reads as mud.
                content.glassEffect(enabled ? .regular.tint(tint).interactive() : .regular, in: Capsule())
            } else {
                content.background(Capsule().fill(tint.opacity(enabled ? 1 : 0.35)))
            }
        }
    }
}

/// A quiet text button ("Back", "Set up mail later").
struct QuietButton: View {
    @Environment(\.apPalette) private var p
    var title: String
    var color: Color?
    var action: () -> Void
    var body: some View {
        Button(title, action: action).buttonStyle(.plain).font(.system(size: 13.5, weight: .medium)).foregroundStyle(color ?? p.dim)
    }
}

/// A status pill: a coloured dot and a short word ("Connected", "Allowed").
struct StatusPill: View {
    @Environment(\.apPalette) private var p
    var text: String
    var color: Color
    var body: some View {
        HStack(spacing: 6) {
            Circle().fill(color).frame(width: 7, height: 7)
            Text(text).font(.system(size: 12, weight: .medium)).foregroundStyle(p.text)
        }
        .padding(.horizontal, 9).padding(.vertical, 3)
        .background(Capsule().fill(color.opacity(0.12)))
    }
}

/// A plain card for grouping rows in Settings and onboarding.
struct GuidedCard<Content: View>: View {
    @Environment(\.apPalette) private var p
    var tint: Color?
    /// Stretch to the tallest card beside it (with `.fixedSize(horizontal: false, vertical: true)` on the row).
    var fillsHeight = false
    @ViewBuilder var content: Content
    init(tint: Color? = nil, fillsHeight: Bool = false, @ViewBuilder content: () -> Content) {
        self.tint = tint; self.fillsHeight = fillsHeight; self.content = content()
    }
    var body: some View {
        let shape = RoundedRectangle(cornerRadius: APRadius.card, style: .continuous)
        VStack(alignment: .leading, spacing: 12) { content }
            .padding(16)
            .frame(maxWidth: .infinity, maxHeight: fillsHeight ? .infinity : nil, alignment: .topLeading)
            .background(shape.fill(tint.map { $0.opacity(p.isDark ? 0.08 : 0.05) } ?? p.card))
            .overlay(shape.strokeBorder(tint.map { $0.opacity(0.35) } ?? p.line, lineWidth: 1))
            .apShadow(p)
    }
}

/// A scroll view, except in screenshots where `ImageRenderer` needs the plain stack.
struct GuidedScroll<Content: View>: View {
    @Environment(\.apStaticRendering) private var staticRendering
    @ViewBuilder var content: Content
    init(@ViewBuilder content: () -> Content) { self.content = content() }
    var body: some View {
        if staticRendering { content.frame(maxHeight: .infinity, alignment: .top) } else { ScrollView { content } }
    }
}
