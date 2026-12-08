// Onboarding's Interests step (4 December 2026): "What do you like to read about?", between Connect and Model, so the
// Feeds relevance scoring starts with a profile rather than a blank one. Sixteen topic chips and the reader's own
// keywords, written into the same list Settings → You edits (`ProfilePreferences`, `ReaderContext.interests`); there is
// no second store. Skipping leaves that list as it was.

import SwiftUI
import AppKit
import CounterphaseModels

// MARK: - Topics

/// One suggested topic: its chip title (also what is saved), an SF Symbol, a colour cue and a hover line.
public struct InterestTopic: Sendable, Hashable {
    public var title: String
    public var symbol: String
    public var hue: ChipHue
    public var help: String

    public static let all: [InterestTopic] = [
        InterestTopic(title: "Tech", symbol: "desktopcomputer", hue: .blue, help: "Gadgets, software and the tech industry"),
        InterestTopic(title: "AI", symbol: "sparkles", hue: .violet, help: "Artificial intelligence, models and how they are used"),
        InterestTopic(title: "Science", symbol: "atom", hue: .teal, help: "Research, discoveries and space"),
        InterestTopic(title: "Business", symbol: "briefcase", hue: .sand, help: "Companies, markets and work"),
        InterestTopic(title: "Finance", symbol: "chart.line.uptrend.xyaxis", hue: .green, help: "Money, investing and the economy"),
        InterestTopic(title: "Politics", symbol: "building.columns", hue: .amber, help: "Government, elections and policy"),
        InterestTopic(title: "World news", symbol: "globe.europe.africa", hue: .blue, help: "What is happening around the world"),
        InterestTopic(title: "Sport", symbol: "figure.run", hue: .coral, help: "Matches, results and athletes"),
        InterestTopic(title: "Design", symbol: "paintpalette", hue: .violet, help: "Product, graphic and interior design"),
        InterestTopic(title: "Health", symbol: "heart", hue: .coral, help: "Medicine, fitness and wellbeing"),
        InterestTopic(title: "Food", symbol: "fork.knife", hue: .amber, help: "Cooking, recipes and restaurants"),
        InterestTopic(title: "Travel", symbol: "airplane", hue: .teal, help: "Places, trips and getting around"),
        InterestTopic(title: "Culture", symbol: "theatermasks", hue: .violet, help: "Books, film, music and the arts"),
        InterestTopic(title: "Gaming", symbol: "gamecontroller", hue: .blue, help: "Video games and the people who make them"),
        InterestTopic(title: "Climate", symbol: "leaf", hue: .green, help: "The climate, energy and nature"),
        InterestTopic(title: "Parenting", symbol: "figure.and.child.holdinghands", hue: .sand, help: "Children, schools and family life"),
    ]

    /// The topic with this title, whatever its case.
    public static func named(_ text: String) -> InterestTopic? {
        let key = text.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return all.first { $0.title.lowercased() == key }
    }
}

// MARK: - Draft

/// What the Interests step has chosen: one ordered list, preselected from Settings → You, so a replay shows what is
/// saved. Topics and keywords share it; a typed keyword that names a topic selects that topic.
public struct InterestsDraft: Sendable, Hashable {
    /// The interests as they will be saved, in order.
    public private(set) var chosen: [String]
    /// The keyword being typed.
    public private(set) var typed = ""
    /// What Settings → You held when the step opened.
    public let atStart: [String]

    /// The longest keyword kept.
    static let maxLength = 60
    /// The most interests Settings → You keeps.
    public static let limit = ReaderContext.limit

    public init(saved: [String] = []) {
        chosen = ProfilePreferences.clean(saved)
        atStart = chosen
    }

    public func isOn(_ topic: InterestTopic) -> Bool { contains(topic.title) }

    /// No more can be added (Settings → You keeps 20).
    public var isFull: Bool { chosen.count >= Self.limit }

    public mutating func toggle(_ topic: InterestTopic) {
        if isOn(topic) { remove(topic.title) } else if !isFull { chosen.append(topic.title) }
    }

    /// How many of the suggested topics are on (keywords are counted in their own card).
    public var topicCount: Int { chosen.filter { InterestTopic.named($0) != nil }.count }

    /// Interests that are not one of the topics: the reader's own keywords, and anything typed in Settings → You.
    public var own: [String] { chosen.filter { InterestTopic.named($0) == nil } }

    /// The field's text. A comma adds what comes before it as a keyword; the rest stays in the field.
    public mutating func type(_ text: String) {
        guard text.contains(",") else { typed = text; return }
        var parts = text.components(separatedBy: ",")
        let rest = parts.removeLast()
        let refused = parts.filter { !add($0) }
        typed = (refused + [rest]).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }.joined(separator: ", ")
    }

    /// Return: adds what is typed, split at commas; what the full list refused stays in the field.
    public mutating func submit() {
        type(typed + ",")
    }

    /// Adds a keyword; false when it could not be added because the list is full. Empty text and a keyword already
    /// chosen count as done.
    @discardableResult public mutating func add(_ keyword: String) -> Bool {
        let k = String(keyword.trimmingCharacters(in: .whitespacesAndNewlines).prefix(Self.maxLength))
        guard !k.isEmpty, !contains(k) else { return true }
        guard !isFull else { return false }
        chosen.append(InterestTopic.named(k)?.title ?? k)
        return true
    }

    public mutating func remove(_ interest: String) {
        let key = interest.lowercased()
        chosen.removeAll { $0.lowercased() == key }
    }

    /// Back to what Settings → You held ("Skip").
    public mutating func reset() {
        chosen = atStart
        typed = ""
    }

    /// Something differs from what was saved (a keyword still in the field counts: Continue adds it).
    public var changed: Bool {
        let t = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        return chosen != atStart || (!t.isEmpty && !contains(t))
    }

    /// The list to save, merged into what is saved now: anything this step removed is dropped, the rest kept, the
    /// choices added, with no duplicates (`ProfilePreferences.clean`).
    public func merged(into saved: [String]) -> [String] {
        let kept = Set(chosen.map { $0.lowercased() })
        let removed = Set(atStart.map { $0.lowercased() }).subtracting(kept)
        return ProfilePreferences.clean(saved.filter { !removed.contains($0.trimmingCharacters(in: .whitespaces).lowercased()) } + chosen)
    }

    private func contains(_ text: String) -> Bool {
        let key = text.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return chosen.contains { $0.lowercased() == key }
    }
}

// MARK: - Step

struct InterestsStep: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Bindable var flow: OnboardingFlow
    var tint: Color
    /// The field's own text. A comma turns what is typed into a chip; the field is then set from the draft after the
    /// edit, because an AppKit text field ignores a value changed back inside its own binding while it is typing.
    @State private var field = ""

    static let skipHelp = "You can change these anytime in Settings → Learning & You."
    private let columns = Array(repeating: GridItem(.flexible(), spacing: 10), count: 4)

    var body: some View {
        GuidedTitle(symbol: "newspaper", title: "What do you like to read about?",
                    subtitle: "Pick a few. Counterphase uses these to rank what you read.", tint: tint)
        GuidedCard {
            HStack(spacing: 8) {
                GuidedHeading("Topics", tint: tint)
                InfoHover(text: "Feeds puts stories on these topics first. More and Less on any item keep teaching it.")
                Spacer(minLength: 0)
                if flow.interests.isFull || flow.interests.topicCount > 0 {
                    Text(flow.interests.isFull ? "\(InterestsDraft.limit) chosen, the most" : "\(flow.interests.topicCount) chosen").font(.system(size: 12.5)).foregroundStyle(p.faint)
                        .lineLimit(1).fixedSize().monospacedDigit()
                }
            }
            LazyVGrid(columns: columns, alignment: .leading, spacing: 10) {
                ForEach(InterestTopic.all, id: \.title) { topic in chip(topic) }
            }
        }
        GuidedCard {
            HStack(spacing: 8) {
                GuidedHeading("Your own topics or keywords", tint: ChipHue.teal.color(p))
                InfoHover(text: "A team, a hobby, a language, a place: anything you want to see more of.")
                Spacer(minLength: 0)
            }
            HStack(spacing: 10) {
                keywordField
                GuidedNote("Press Return or a comma to add.").lineLimit(1)
                Spacer(minLength: 0)
            }
            if !flow.interests.own.isEmpty {
                ChipFlow(spacing: 8) {
                    ForEach(flow.interests.own, id: \.self) { keywordChip($0) }
                }
            }
        }
        HStack(spacing: 6) {
            Image(systemName: "slider.horizontal.3").font(.system(size: 11.5, weight: .semibold)).foregroundStyle(p.faint)
            GuidedNote(Self.skipHelp)
            Spacer(minLength: 0)
        }
    }

    private func chip(_ topic: InterestTopic) -> some View {
        let on = flow.interests.isOn(topic), color = topic.hue.color(p), off = !on && flow.interests.isFull
        let shape = RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous)
        return Button { flow.interests.toggle(topic) } label: {
            HStack(spacing: 8) {
                Image(systemName: topic.symbol).font(.system(size: 13, weight: .semibold)).foregroundStyle(color)
                    .frame(width: 18)
                Text(topic.title).font(.system(size: 13.5, weight: on ? .semibold : .medium)).foregroundStyle(on ? p.ink : p.text)
                    .lineLimit(1).fixedSize()
                Spacer(minLength: 4)
                Image(systemName: on ? "checkmark.circle.fill" : "circle")
                    .font(.system(size: 13, weight: .semibold)).foregroundStyle(on ? color : p.line)
            }
            .padding(.horizontal, 11).padding(.vertical, 8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(shape.fill(on ? color.opacity(p.isDark ? 0.18 : 0.13) : p.card))
            .overlay(shape.strokeBorder(on ? color.opacity(0.70) : p.line, lineWidth: on ? 1.5 : 1))
            .contentShape(shape)
            .opacity(off ? 0.5 : 1)
        }
        .buttonStyle(.plain)
        .disabled(off)
        .help(off ? "\(InterestsDraft.limit) at most. Remove one to choose this." : topic.help)
        .accessibilityLabel(Text(topic.title))
        .accessibilityHint(Text(topic.help))
        .accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
    }

    private var keywordField: some View {
        Group {
            if staticRendering {
                Text(flow.interests.typed.isEmpty ? Self.placeholder : flow.interests.typed)
                    .foregroundStyle(flow.interests.typed.isEmpty ? p.faint : p.ink)
                    .lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                TextField(Self.placeholder, text: $field)
                    .textFieldStyle(.plain)
                    .onAppear { field = flow.interests.typed }
                    .onChange(of: field) { _, text in
                        guard text != flow.interests.typed else { return }
                        flow.interests.type(text)
                        syncField()
                    }
                    .onChange(of: flow.interests.typed) { _, _ in syncField() }
                    .onSubmit {
                        flow.interests.submit()
                        syncField()
                    }
            }
        }
        .font(.system(size: 13.5))
        .padding(.horizontal, 10).padding(.vertical, 7)
        .frame(width: 300)
        .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(p.card))
        .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(p.line, lineWidth: 1))
        .accessibilityLabel(Text("Your own topics or keywords"))
    }

    static let placeholder = "Formula 1, Swift, sourdough…"

    /// Shows the draft's text in the field on the next turn of the run loop, once the field has finished the edit.
    private func syncField() {
        guard field != flow.interests.typed else { return }
        Task { @MainActor in
            if field != flow.interests.typed { field = flow.interests.typed }
        }
    }

    private func keywordChip(_ keyword: String) -> some View {
        let color = ChipHue.teal.color(p)
        return HStack(spacing: 6) {
            Text(keyword).font(.system(size: 13, weight: .medium)).foregroundStyle(p.ink).lineLimit(1).fixedSize()
            Button { flow.interests.remove(keyword) } label: {
                Image(systemName: "xmark").font(.system(size: 9.5, weight: .bold)).foregroundStyle(p.dim)
                    .frame(width: 16, height: 16)
                    .background(Circle().fill(color.opacity(0.18)))
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .help("Remove \(keyword)")
            .accessibilityLabel(Text("Remove \(keyword)"))
        }
        .padding(.leading, 11).padding(.trailing, 5).padding(.vertical, 4)
        .background(Capsule().fill(color.opacity(p.isDark ? 0.16 : 0.11)))
        .overlay(Capsule().strokeBorder(color.opacity(0.45), lineWidth: 1))
    }
}
