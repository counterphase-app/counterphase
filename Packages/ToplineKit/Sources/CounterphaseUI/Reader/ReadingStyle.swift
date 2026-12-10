// How article text reads (3 December 2026): typeface, size, line spacing, column width and an optional page colour,
// chosen from the reader's "Aa" button (⌘+ and ⌘− change the size, ⌘0 resets it). One setting for the whole app, kept
// in UserDefaults; not per item. Feeds' reader uses it; any reader that typesets text can take the same store.

import SwiftUI
import Observation

public struct ReadingStyle: Codable, Sendable, Equatable {
    public enum Face: String, Codable, Sendable, CaseIterable {
        case system, serif, rounded
        public var label: String {
            switch self {
            case .system: "System"
            case .serif: "Serif"
            case .rounded: "Rounded"
            }
        }
        public var design: Font.Design {
            switch self {
            case .system: .default
            case .serif: .serif      // New York
            case .rounded: .rounded
            }
        }
        /// CSS font-family stack used when applying the user's reading typeface inside the Mail web reader.
        public var cssFamily: String {
            switch self {
            case .system: #"-apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif"#
            case .serif: #"ui-serif, "New York", Charter, Georgia, serif"#
            case .rounded: #"ui-rounded, -apple-system, BlinkMacSystemFont, sans-serif"#
            }
        }
    }

    public enum Spacing: String, Codable, Sendable, CaseIterable {
        case compact, normal, relaxed
        public var label: String {
            switch self {
            case .compact: "Compact"
            case .normal: "Normal"
            case .relaxed: "Relaxed"
            }
        }
        /// Line height as a multiple of the size.
        public var lineHeight: CGFloat {
            switch self {
            case .compact: 1.35
            case .normal: 1.5
            case .relaxed: 1.7
            }
        }
    }

    public enum Width: String, Codable, Sendable, CaseIterable {
        case narrow, normal, wide
        public var label: String {
            switch self {
            case .narrow: "Narrow"
            case .normal: "Normal"
            case .wide: "Wide"
            }
        }
        /// The column in ems of the text size: Normal holds about 70 characters a line.
        public var ems: CGFloat {
            switch self {
            case .narrow: 31
            case .normal: 38
            case .wide: 46
            }
        }
    }

    public enum Theme: String, Codable, Sendable, CaseIterable {
        case app, light, sepia, dark
        public var label: String {
            switch self {
            case .app: "Auto"
            case .light: "Light"
            case .sepia: "Sepia"
            case .dark: "Dark"
            }
        }
    }

    public static let sizes: ClosedRange<CGFloat> = 13...28
    public static let defaultSize: CGFloat = 17

    public var face: Face = .system
    public var size: CGFloat = ReadingStyle.defaultSize
    public var spacing: Spacing = .normal
    public var width: Width = .normal
    public var theme: Theme = .app

    public init(face: Face = .system, size: CGFloat = ReadingStyle.defaultSize, spacing: Spacing = .normal, width: Width = .normal,
                theme: Theme = .app) {
        self.face = face; self.size = size; self.spacing = spacing; self.width = width; self.theme = theme
    }

    /// Points added between lines for the chosen line height (a font's own line is about 1.2 × its size).
    public var lineSpacing: CGFloat { max(0, size * (spacing.lineHeight - 1.2)) }

    /// The text column, in points.
    public var measure: CGFloat { max(420, (size * width.ems).rounded()) }

    public func font(scale: CGFloat = 1, weight: Font.Weight = .regular) -> Font {
        .system(size: size * scale, weight: weight, design: face.design)
    }

    public var canGrow: Bool { size < Self.sizes.upperBound }
    public var canShrink: Bool { size > Self.sizes.lowerBound }
    public mutating func grow() { size = min(Self.sizes.upperBound, size + 1) }
    public mutating func shrink() { size = max(Self.sizes.lowerBound, size - 1) }
}

/// The app's reading style, saved whenever it changes.
@MainActor @Observable
public final class ReadingStyleStore {
    public static let shared = ReadingStyleStore()
    public static let key = "counterphase.reading.style"

    @ObservationIgnored private let defaults: UserDefaults
    public var style: ReadingStyle { didSet { if style != oldValue { save() } } }

    public init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        style = defaults.data(forKey: Self.key).flatMap { try? JSONDecoder().decode(ReadingStyle.self, from: $0) } ?? ReadingStyle()
        style.size = min(max(style.size, ReadingStyle.sizes.lowerBound), ReadingStyle.sizes.upperBound)
    }

    private func save() {
        if let data = try? JSONEncoder().encode(style) { defaults.set(data, forKey: Self.key) }
    }
}

extension APPalette {
    /// Warm paper for long reading (the reader's Sepia).
    static let sepia: APPalette = {
        var s = APPalette.light
        s.background = Color(hex: 0xF5EEDC)
        s.card = Color(hex: 0xFAF5E8)
        s.card2 = Color(hex: 0xEFE6D0)
        s.line = Color(hex: 0xE0D4B8)
        s.ink = Color(hex: 0x33291D)
        s.text = Color(hex: 0x45382A)
        s.dim = Color(hex: 0x76654F)
        s.faint = Color(hex: 0x9A8970)
        s.selection = Color(hex: 0xE9DEC4)
        s.hasShadow = false
        return s
    }()
}

extension View {
    /// The reader's page colours: the app's, or the reading style's Light, Sepia or Dark.
    @ViewBuilder func readingTheme(_ theme: ReadingStyle.Theme) -> some View {
        switch theme {
        case .app: self
        case .light: counterphaseTheme().environment(\.colorScheme, .light)
        case .dark: counterphaseTheme().environment(\.colorScheme, .dark)
        case .sepia: environment(\.apPalette, .sepia).environment(\.colorScheme, .light)
        }
    }
}

/// "Aa": the reading controls in a popover.
struct ReadingStyleButton: View {
    @Environment(\.apPalette) private var p
    @Bindable var store: ReadingStyleStore
    @State private var open = false

    var body: some View {
        Button { open.toggle() } label: {
            Text("Aa").font(.system(size: 13, weight: .semibold, design: store.style.face.design))
                .lineLimit(1)
                .foregroundStyle(p.text)
                .padding(.horizontal, 10).padding(.vertical, 4)
                .background(Capsule().fill(p.card2))
                .overlay(Capsule().strokeBorder(p.line))
                .fixedSize()
        }
        .buttonStyle(.plain)
        .apHelp("Typeface, size, spacing and width (⌘+ and ⌘− change the size)")
        .accessibilityLabel("Reading settings")
        .popover(isPresented: $open, arrowEdge: .bottom) { ReadingStyleControls(store: store) }
        .background { ReadingShortcuts(store: store) }
    }
}

/// The popover's controls; every change applies at once and is kept for the whole app.
struct ReadingStyleControls: View {
    @Bindable var store: ReadingStyleStore

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Picker("Typeface", selection: $store.style.face) {
                ForEach(ReadingStyle.Face.allCases, id: \.self) { f in
                    Text(f.label).font(.system(size: 12, design: f.design)).tag(f)
                }
            }
            .pickerStyle(.segmented)
            .help("System, Serif (New York) or Rounded")
            HStack(spacing: 8) {
                Text("Size").font(.system(size: 12)).foregroundStyle(.secondary).frame(width: 62, alignment: .leading)
                Button { store.style.shrink() } label: { Text("A−").font(.system(size: 12, weight: .semibold)).frame(width: 30) }
                    .disabled(!store.style.canShrink).help("Smaller (⌘−)")
                Text("\(Int(store.style.size)) pt").font(.system(size: 12).monospacedDigit()).frame(width: 42)
                Button { store.style.grow() } label: { Text("A+").font(.system(size: 15, weight: .semibold)).frame(width: 30) }
                    .disabled(!store.style.canGrow).help("Larger (⌘+)")
            }
            row("Lines") {
                Picker("Line spacing", selection: $store.style.spacing) {
                    ForEach(ReadingStyle.Spacing.allCases, id: \.self) { Text($0.label).tag($0) }
                }
            }
            row("Width") {
                Picker("Width", selection: $store.style.width) {
                    ForEach(ReadingStyle.Width.allCases, id: \.self) { Text($0.label).tag($0) }
                }
            }
            row("Page") {
                Picker("Page colour", selection: $store.style.theme) {
                    ForEach(ReadingStyle.Theme.allCases, id: \.self) { Text($0.label).tag($0) }
                }
            }
            HStack {
                Spacer()
                Button("Reset") { store.style = ReadingStyle() }.disabled(store.style == ReadingStyle())
            }
        }
        .controlSize(.small)
        .padding(14)
        .frame(width: 300)
    }

    private func row(_ label: String, @ViewBuilder _ picker: () -> some View) -> some View {
        HStack(spacing: 8) {
            Text(label).font(.system(size: 12)).foregroundStyle(.secondary).frame(width: 62, alignment: .leading)
            picker().pickerStyle(.segmented).labelsHidden()
        }
    }
}

/// ⌘+ (and ⌘=), ⌘− and ⌘0 while a reader with the "Aa" button is on screen.
struct ReadingShortcuts: View {
    var store: ReadingStyleStore

    var body: some View {
        ZStack {
            Button("Larger text") { store.style.grow() }.keyboardShortcut("+", modifiers: .command)
            Button("Larger text") { store.style.grow() }.keyboardShortcut("=", modifiers: .command)
            Button("Smaller text") { store.style.shrink() }.keyboardShortcut("-", modifiers: .command)
            Button("Actual size") { store.style.size = ReadingStyle.defaultSize }.keyboardShortcut("0", modifiers: .command)
        }
        .buttonStyle(.plain)
        .opacity(0)
        .frame(width: 0, height: 0)
        .accessibilityHidden(true)
        .allowsHitTesting(false)
    }
}
