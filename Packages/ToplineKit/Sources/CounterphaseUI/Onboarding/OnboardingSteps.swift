// Onboarding's Welcome and Model steps (3 December 2026): one line and three promises, then one choice of where the
// model runs. Which assistant model, Look again and the separate sorting model are in Settings → AI & Usage.

import SwiftUI
import CounterphaseModels

// MARK: - Welcome

struct WelcomeStep: View {
    @Environment(\.apPalette) private var p
    var tint: Color

    var body: some View {
        VStack(spacing: 6) {
            WaveMark(bars: p.voice, slash: p.voice).frame(width: 40, height: 40)
            Text("Welcome to Counterphase").font(.system(size: 30, weight: .bold)).foregroundStyle(p.ink)
                .lineLimit(1).minimumScaleFactor(0.8)
            Text("It shows you what matters and holds the rest.").font(.system(size: 16)).foregroundStyle(p.dim)
                .multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
        .padding(.top, 6)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)

        WelcomeDiagram()

        HStack(spacing: 10) {
            Spacer(minLength: 0)
            ForEach(Self.promises, id: \.title) { promise in
                chip(promise.symbol, promise.title, promise.help)
            }
            Spacer(minLength: 0)
        }
    }

    /// The three promises: two or three words each, the whole promise on hover.
    static let promises: [(symbol: String, title: String, help: String)] = [
        ("trash.slash", "Never deletes", "Counterphase never deletes mail by itself, and nothing is marked read unless you turn that on."),
        ("hand.tap", "Only when you click", "It changes or sends something only when you press the button, with time to undo."),
        ("lock", "Private by default", "Everything can run on this Mac. Your mail and items go nowhere you haven't chosen."),
    ]

    private func chip(_ symbol: String, _ title: String, _ help: String) -> some View {
        HStack(spacing: 7) {
            Image(systemName: symbol).font(.system(size: 12, weight: .semibold)).foregroundStyle(p.today)
            Text(title).font(.system(size: 13.5, weight: .medium)).foregroundStyle(p.text).lineLimit(1).fixedSize()
        }
        .padding(.horizontal, 12).padding(.vertical, 7)
        .background(Capsule().fill(p.today.opacity(p.isDark ? 0.12 : 0.08)))
        .overlay(Capsule().strokeBorder(p.today.opacity(0.30), lineWidth: 1))
        .help(help)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(help))
    }
}

/// Comes in → what matters → helps you act: everything that is possible, agents included (owner, 3 December 2026),
/// even though only mail, Reminders and Calendar are connected here. No model names: those appear on the Model step.
struct WelcomeDiagram: View {
    @Environment(\.apPalette) private var p

    var body: some View {
        HStack(spacing: 10) {
            box("Comes in", p.mail) {
                item("envelope", "Mail", p.mail)
                item("checkmark.circle", "Reminders", p.today)
                item("calendar", "Calendar", ChipHue.blue.color(p))
                item("globe", "Feeds and podcasts", p.world)
                item("cpu", "Your agents", p.agents)
            }
            arrow
            box("What matters", p.agents) {
                item("exclamationmark.circle", "Needs you", p.mail)
                item("book", "Worth reading", p.world)
                Rectangle().fill(p.line).frame(height: 1).padding(.vertical, 2)
                item("tray.full", "The rest, held", p.faint, quiet: true)
            }
            arrow
            box("Helps you act", p.voice) {
                item("text.alignleft", "Summaries", p.voice)
                item("arrowshape.turn.up.left", "Replies", p.voice)
                item("checklist", "Tasks", p.voice)
                item("arrow.up.forward.app", "Hand to agents", p.voice)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .padding(.horizontal, 30)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Mail, reminders, calendar, feeds, podcasts and your agents come in. You see what matters; the rest is held. Then it helps you act: summaries, replies, tasks, hand-offs to agents.")
    }

    private var arrow: some View {
        Image(systemName: "arrow.right").font(.system(size: 12, weight: .bold)).foregroundStyle(p.faint)
    }

    private func box<Content: View>(_ title: String, _ color: Color, @ViewBuilder content: () -> Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: APRadius.group, style: .continuous)
        return VStack(alignment: .leading, spacing: 8) {
            Text(title).font(.system(size: 12.5, weight: .semibold)).foregroundStyle(color).lineLimit(1)
            content()
            Spacer(minLength: 0)
        }
        .padding(14)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(shape.fill(p.card))
        .overlay(shape.strokeBorder(color.opacity(0.30), lineWidth: 1))
        .apShadow(p)
    }

    private func item(_ symbol: String, _ text: String, _ color: Color, quiet: Bool = false) -> some View {
        HStack(spacing: 7) {
            Image(systemName: symbol).font(.system(size: 12, weight: .semibold)).foregroundStyle(color).frame(width: 16)
            Text(text).font(.system(size: 13, weight: quiet ? .regular : .medium)).foregroundStyle(quiet ? p.dim : p.text)
                .lineLimit(1).minimumScaleFactor(0.85)
        }
    }
}

// MARK: - Model

struct ModelsStep: View {
    @Environment(\.apPalette) private var p
    @Bindable var flow: OnboardingFlow
    var tint: Color

    static let assistantHelp = "The assistant model writes summaries and reply drafts, and proposes tasks, when you ask or when something matters."

    var body: some View {
        GuidedTitle(symbol: "cpu", title: "Choose your model", subtitle: "It sorts and summarises for you.", tint: tint)
        HStack(alignment: .top, spacing: 12) {
            placeCard(.onThisMac, title: "On this Mac", badge: flow.lowMemoryForBuiltIn ? nil : "Recommended",
                      symbol: "lock.laptopcomputer", color: p.today,
                      subtitle: flow.lowMemoryForBuiltIn ? "Sorting only; no assistant yet." : "Private. Nothing leaves this Mac.",
                      help: localHelp)
            placeCard(.cloud, title: "Cloud with your key", badge: flow.lowMemoryForBuiltIn ? "Recommended" : nil,
                      symbol: "key", color: ConsentBox.warm,
                      subtitle: "Stronger. Uses your own API key.", help: cloudHelp)
        }
        .fixedSize(horizontal: false, vertical: true)
        if flow.place == .onThisMac {
            if flow.lowMemoryForBuiltIn {
                HStack(alignment: .top, spacing: 8) {
                    Image(systemName: "exclamationmark.triangle").font(.system(size: 13)).foregroundStyle(ConsentBox.warm).padding(.top, 1)
                    GuidedNote(BuiltInModel.lowMemoryWarning, color: p.dim)
                }
                .padding(10)
                .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(ConsentBox.warm.opacity(p.isDark ? 0.12 : 0.08)))
            } else if flow.summary.place == .onThisMac && flow.summary.local == .apple && flow.onDevice.apple != .ready {
                AppleGuidanceView(setup: flow.onDevice)
            }
        } else {
            cloudDetail
        }
    }

    /// The assistant "On this Mac" uses, by name, for the hover.
    private var localAssistant: String {
        let s = flow.place == .onThisMac ? flow.summary : flow.recommendedSummary
        switch s.place {
        case .notNow, .withAPIKey: return "none on this Mac yet"
        case .onThisMac:
            switch s.local {
            case .apple: return "Apple Intelligence"
            case .builtIn: return "Counterphase's built-in model"
            case .server: return s.serverModel.isEmpty ? "none found yet" : s.serverModel
            }
        }
    }

    private var localHelp: String {
        "Sorting: GLiNER. Assistant: \(localAssistant). Both run on this Mac. Best with short, clear requests in the bar. Simple rules sort your mail until the download ends. Change either in Settings → AI & Usage."
    }

    private var cloudHelp: String {
        "Sorting stays on this Mac (GLiNER). The assistant runs at the provider you choose, with your own key, only after you agree below. Follows shorthand and longer requests in the bar more reliably."
    }

    private func placeCard(_ place: ModelsPlace, title: String, badge: String?, symbol: String, color: Color, subtitle: String,
                           help: String) -> some View {
        let on = flow.place == place
        let line = flow.downloadLine(for: place)
        let shape = RoundedRectangle(cornerRadius: APRadius.card, style: .continuous)
        return Button { flow.choose(place) } label: {
            HStack(alignment: .top, spacing: 12) {
                RadioMark(on: on, tint: color).padding(.top, 8)
                Image(systemName: symbol).font(.system(size: 16, weight: .semibold)).foregroundStyle(color)
                    .frame(width: 34, height: 34)
                    .background(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).fill(color.opacity(0.15)))
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 8) {
                        Text(title).font(.system(size: 15, weight: .semibold)).foregroundStyle(p.ink).lineLimit(1).fixedSize()
                        if let badge {
                            Text(badge).font(APType.chip).foregroundStyle(color).lineLimit(1).fixedSize()
                                .padding(.horizontal, 8).padding(.vertical, 1).background(Capsule().fill(color.opacity(0.15)))
                        }
                    }
                    Text(subtitle).font(.system(size: 13)).foregroundStyle(p.dim).lineLimit(1).minimumScaleFactor(0.85)
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Image(systemName: line == "Ready" ? "checkmark.circle.fill" : "arrow.down.circle")
                            .font(.system(size: 11.5, weight: .semibold)).foregroundStyle(line == "Ready" ? p.today : p.faint)
                        Text(line).font(.system(size: 12.5)).foregroundStyle(p.dim)
                            .lineLimit(2).fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(.top, 6)
                }
                Spacer(minLength: 0)
            }
            .padding(16)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .background(shape.fill(on ? color.opacity(p.isDark ? 0.08 : 0.05) : p.card))
            .overlay(shape.strokeBorder(on ? color.opacity(0.65) : p.line, lineWidth: on ? 1.5 : 1))
            .apShadow(p)
            .contentShape(shape)
        }
        .buttonStyle(.plain)
        .help(help)
        .accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
    }

    // MARK: Cloud with your key

    @ViewBuilder private var cloudDetail: some View {
        GuidedCard {
            HStack(spacing: 8) {
                GuidedHeading("Assistant model", tint: p.voice)
                InfoHover(text: Self.assistantHelp)
                Spacer()
                GuidedNote("Sorting stays on this Mac.")
                InfoHover(text: "Sorting looks at every item, so it stays on this Mac. Settings → AI & Usage offers a hosted sorting model.")
            }
            ChipPicker(options: SummaryDraft.providers.map { ($0, ModelRoute(kind: $0, model: "").providerName) },
                       selection: Binding(get: { flow.summary.provider }, set: { flow.summary.choose(provider: $0) }), tint: ConsentBox.warm)
            HStack(alignment: .bottom, spacing: 10) {
                GuidedField(label: "Model", placeholder: "model name", text: $flow.summary.providerModel, width: 190)
                GuidedField(label: "API key", placeholder: flow.summary.keySaved ? "Saved; paste to replace" : "Paste your key",
                            text: $flow.summary.apiKey, secure: true)
                PillButton(flow.keyTest == .testing ? "Checking…" : "Test key", primary: ConsentBox.warm,
                           help: "Asks the provider whether the key works. Only the key is sent.") { Task { await flow.testKey() } }
                    .disabled(flow.summary.apiKey.trimmingCharacters(in: .whitespaces).isEmpty || flow.keyTest == .testing)
                    .padding(.bottom, 3)
            }
            ModelSuggestionRow(provider: flow.summary.provider, model: $flow.summary.providerModel, tint: ConsentBox.warm)
            keyStatus
            if let statement = flow.summary.statement {
                ConsentBox(statement: statement,
                           detail: "When you ask for a summary or a draft, that item's sender, subject and text go to \(flow.summary.route?.providerName ?? "the provider").",
                           ticked: $flow.summary.consentTicked)
            }
        }
    }

    @ViewBuilder private var keyStatus: some View {
        HStack(spacing: 10) {
            switch flow.keyTest {
            case .idle:
                Image(systemName: "key.horizontal").font(.system(size: 11)).foregroundStyle(p.faint)
                GuidedNote("Your key is kept in this Mac's Keychain and tested when you continue.")
            case .testing:
                WorkingDots(tint: ConsentBox.warm)
                GuidedNote("Asking the provider. Only the key is sent.")
            case .passed:
                StatusPill(text: "Key works", color: p.today)
                GuidedNote("It goes to this Mac's Keychain when you continue.")
            case .accepted:
                StatusPill(text: "Not checked", color: p.mail)
                GuidedNote("The key is used as it is.")
            case .failed(let why):
                GuidedNote(why, color: p.overdue)
                QuietButton(title: "Use it anyway", color: ConsentBox.warm) { flow.useKeyAnyway() }.fixedSize()
            }
            Spacer(minLength: 0)
        }
    }

}

// MARK: - Agents

/// Onboarding's Agents step (6 December 2026): Hand to agent is opt-in, off by default, offered with a safety warning
/// and a single "Turn on" button.
struct AgentsStep: View {
    @Environment(\.apPalette) private var p
    @Bindable var flow: OnboardingFlow
    var tint: Color

    var body: some View {
        GuidedTitle(symbol: "arrow.up.forward.app", title: "Hand to agent",
                    subtitle: "Optional. Pass an email, article, event or reminder to an agent with ⇧A.", tint: tint)
        GuidedCard(tint: flow.handoverEnabled ? tint : ConsentBox.warm) {
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: "exclamationmark.triangle")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(ConsentBox.warm)
                    .padding(.top, 2)
                VStack(alignment: .leading, spacing: 6) {
                    Text("Before you turn it on").font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink)
                    Text(HandoverSafety.warningText)
                        .font(.system(size: 13)).foregroundStyle(p.text)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            Rectangle().fill(p.line).frame(height: 1)
            HStack(spacing: 10) {
                if flow.handoverEnabled {
                    StatusPill(text: "On", color: p.today)
                    GuidedNote("Hand to agent will be available in your Brief, Mail, Feeds and Agenda.")
                    Spacer(minLength: 8)
                    QuietButton(title: "Turn off") { flow.turnOffHandover() }
                        .help("Keep Hand to agent off")
                } else {
                    PillButton("Turn on", primary: tint, help: "Turns on Hand to agent (⇧A). Off by default.") {
                        flow.turnOnHandover()
                    }
                    GuidedNote("Off by default. Press Continue to leave it off.")
                    Spacer(minLength: 0)
                }
            }
        }
        GuidedNote("Run Claude Code, Codex or Antigravity here, in a folder you approve — or message your email agents and answer their questions either way. You can turn Hand to agent on or off any time in Settings → Agents.")
        // What an agent that works by email needs on its own side (7 December 2026), before the owner adds one.
        GuidedCard(tint: tint) {
            Text("If your agent works by email").font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink)
            AgentNeedsList(needs: AgentNeeds.onboarding, showTitle: false)
        }
    }
}
