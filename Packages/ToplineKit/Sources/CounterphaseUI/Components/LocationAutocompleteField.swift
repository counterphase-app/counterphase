// Native Apple Maps location autocomplete (MKLocalSearchCompleter) for addresses, postcodes and venues.
// Queries only while the user actively types (debounced, >= 3 characters); never runs in static snapshots.

import SwiftUI
#if os(macOS)
import MapKit
#endif

public struct LocationSuggestion: Identifiable, Hashable, Sendable {
    public var id: String { title + "|" + subtitle }
    public var title: String
    public var subtitle: String

    public init(title: String, subtitle: String) {
        self.title = title
        self.subtitle = subtitle
    }

    /// Combines title and subtitle into a single clean address string without duplicating parts.
    public var formattedAddress: String {
        let t = title.trimmingCharacters(in: .whitespacesAndNewlines)
        let s = subtitle.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !s.isEmpty else { return t }
        if t.isEmpty { return s }
        if s.lowercased().hasPrefix(t.lowercased()) { return s }
        if t.lowercased().contains(s.lowercased()) { return t }
        return "\(t), \(s)"
    }
}

#if os(macOS)
@MainActor @Observable
final class LocationCompleter: NSObject, MKLocalSearchCompleterDelegate {
    var suggestions: [LocationSuggestion] = []
    private let completer = MKLocalSearchCompleter()
    private var debounceTask: Task<Void, Never>?
    private var suppressedText: String?

    override init() {
        super.init()
        completer.delegate = self
        completer.resultTypes = [.address, .pointOfInterest]
    }

    func update(query: String) {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        if let suppressedText, suppressedText == trimmed {
            return
        }
        suppressedText = nil
        debounceTask?.cancel()
        guard trimmed.count >= 3 else {
            suggestions = []
            return
        }
        debounceTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(200))
            guard !Task.isCancelled, let self else { return }
            self.completer.queryFragment = trimmed
        }
    }

    func pick(_ suggestion: LocationSuggestion) -> String {
        let formatted = suggestion.formattedAddress
        suppressedText = formatted
        debounceTask?.cancel()
        suggestions = []
        return formatted
    }

    func clear() {
        debounceTask?.cancel()
        suggestions = []
    }

    nonisolated func completerDidUpdateResults(_ completer: MKLocalSearchCompleter) {
        let mapped = completer.results.prefix(5).map {
            LocationSuggestion(title: $0.title, subtitle: $0.subtitle)
        }
        Task { @MainActor [weak self] in
            self?.suggestions = mapped
        }
    }

    nonisolated func completer(_ completer: MKLocalSearchCompleter, didFailWithError error: Error) {
        Task { @MainActor [weak self] in
            self?.suggestions = []
        }
    }
}
#endif

/// A compact text field with quiet Apple Maps address/postcode/venue autocomplete suggestions below it.
struct LocationAutocompleteField: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var placeholder: String
    @Binding var text: String
    var font: Font = .system(size: 13)
    var bordered: Bool = false
    var width: CGFloat? = nil
    #if os(macOS)
    @State private var completer = LocationCompleter()
    #endif
    @State private var highlighted: Int? = nil
    @FocusState private var focused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            field
                .onChange(of: text) { _, newValue in
                    #if os(macOS)
                    guard !staticRendering, focused else { return }
                    highlighted = nil
                    completer.update(query: newValue)
                    #endif
                }
                .onChange(of: focused) { _, isFocused in
                    #if os(macOS)
                    if !isFocused {
                        highlighted = nil
                        completer.clear()
                    }
                    #endif
                }
                #if os(macOS)
                .onKeyPress(.downArrow) {
                    guard !completer.suggestions.isEmpty else { return .ignored }
                    highlighted = min((highlighted ?? -1) + 1, completer.suggestions.count - 1)
                    return .handled
                }
                .onKeyPress(.upArrow) {
                    guard !completer.suggestions.isEmpty else { return .ignored }
                    if let h = highlighted, h > 0 { highlighted = h - 1 } else { highlighted = nil }
                    return .handled
                }
                .onKeyPress(.return) {
                    guard let h = highlighted, completer.suggestions.indices.contains(h) else { return .ignored }
                    text = completer.pick(completer.suggestions[h])
                    highlighted = nil
                    return .handled
                }
                .onKeyPress(.escape) {
                    guard !completer.suggestions.isEmpty else { return .ignored }
                    completer.clear()
                    highlighted = nil
                    return .handled
                }
                #endif

            #if os(macOS)
            if !staticRendering, focused, !completer.suggestions.isEmpty {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(completer.suggestions.enumerated()), id: \.element.id) { idx, suggestion in
                        if idx > 0 {
                            Rectangle().fill(p.line).frame(height: 1)
                        }
                        Button {
                            text = completer.pick(suggestion)
                            highlighted = nil
                        } label: {
                            HStack(spacing: 7) {
                                Image(systemName: "mappin.and.ellipse")
                                    .font(.system(size: 10.5))
                                    .foregroundStyle(p.faint)
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(suggestion.title)
                                        .font(.system(size: 12.5, weight: .medium))
                                        .foregroundStyle(p.ink)
                                        .lineLimit(1)
                                    if !suggestion.subtitle.isEmpty {
                                        Text(suggestion.subtitle)
                                            .font(.system(size: 11))
                                            .foregroundStyle(p.dim)
                                            .lineLimit(1)
                                    }
                                }
                                Spacer(minLength: 0)
                            }
                            .padding(.horizontal, 9).padding(.vertical, 6)
                            .background(highlighted == idx ? p.selection : .clear)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                }
                .frame(maxWidth: width ?? .infinity, alignment: .leading)
                .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(p.card))
                .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(p.line))
                .apShadow(p)
            }
            #endif
        }
    }

    @ViewBuilder private var field: some View {
        let base = TextField(placeholder, text: $text)
            .textFieldStyle(.plain)
            .font(font)
            .focused($focused)
        if bordered {
            base
                .padding(.horizontal, 8).padding(.vertical, 5)
                .frame(width: width)
                .background(RoundedRectangle(cornerRadius: 7, style: .continuous).fill(p.card))
                .overlay(RoundedRectangle(cornerRadius: 7, style: .continuous).strokeBorder(focused ? p.today.opacity(0.6) : p.line))
        } else {
            base
                .frame(maxWidth: width ?? .infinity, alignment: .leading)
        }
    }
}
