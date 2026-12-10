// The two models as cards, each chosen by itself: Settings → Models, and onboarding's "Advanced". "On this Mac" is
// teal (nothing leaves); "Cloud with your key" is warm amber and always carries the consent box.

import SwiftUI
import CounterphaseModels

struct ClassifierChoiceView: View {
    @Environment(\.apPalette) private var p
    @Binding var draft: ClassifierDraft
    var glinerInstalled: Bool
    var glinerProgress: Double?
    var glinerError: String?
    var download: () -> Void

    var body: some View {
        VStack(spacing: 12) {
            ChoiceCard(title: "On this Mac", subtitle: "GLiNER, a small model, sorts everything here: who wrote it and whether it needs you. Nothing leaves this Mac.",
                       symbol: "lock.laptopcomputer", tint: p.today, badge: "Recommended", selected: draft.place == .onThisMac,
                       select: { draft.place = .onThisMac; draft.local = .gliner }) {
                VStack(alignment: .leading, spacing: 8) {
                    if glinerInstalled {
                        StatusPill(text: "Downloaded and checked", color: p.today)
                    } else if let glinerProgress {
                        GuidedProgress(value: glinerProgress, tint: p.today).frame(maxWidth: 320)
                        GuidedNote("Downloading… \(Int(glinerProgress * 100))% of \(ByteSize.text(Int64(GLiNERModelSpec.decide4bit.totalBytes))). You can carry on; it finishes in the background.")
                    } else {
                        HStack(spacing: 10) {
                            PillButton("Download, \(ByteSize.text(Int64(GLiNERModelSpec.decide4bit.totalBytes)))", primary: p.today, action: download)
                            GuidedNote("From huggingface.co, checked file by file.")
                        }
                        GuidedNote("Until it is downloaded, simple rules sort your mail.")
                    }
                    if let glinerError { GuidedNote(glinerError, color: p.overdue) }
                }
            }
            ChoiceCard(title: "Cloud with your key", subtitle: "A hosted decision model sorts each item. Quick to start, but items leave this Mac.",
                       symbol: "key", tint: ConsentBox.warm, selected: draft.place == .withAPIKey,
                       select: { draft.place = .withAPIKey }) {
                VStack(alignment: .leading, spacing: 10) {
                    ChipPicker(options: ClassifierSetting.Choice.hostedChoices.map { ($0, $0.title) },
                               selection: Binding(get: { draft.hosted }, set: { if $0 != draft.hosted { draft.hosted = $0; draft.consentTicked = false; draft.keySaved = false } }),
                               tint: ConsentBox.warm)
                    if draft.hosted.hosted?.verified == false {
                        GuidedNote("This provider's request format is not yet confirmed from its documentation; it may not work.")
                    }
                    GuidedField(label: "API key", placeholder: draft.keySaved ? "Saved in the Keychain; paste a new one to replace it" : "Paste the key",
                                text: $draft.apiKey, secure: true)
                    if let statement = draft.statement {
                        ConsentBox(statement: statement,
                                   detail: "Sender, subject and the start of each mail go to \(draft.hosted.hosted!.displayName) to be sorted.",
                                   ticked: $draft.consentTicked)
                    }
                }
            }
        }
    }
}

struct SummaryChoiceView: View {
    @Environment(\.apPalette) private var p
    @Binding var draft: SummaryDraft
    var servers: [DetectedServer]
    var appleAvailable: Bool
    var detecting: Bool
    /// Apple Intelligence's status and the built-in model; nil shows Apple's row only when it is ready.
    var onDevice: OnDeviceSetup? = nil
    var lookAgain: () -> Void

    var body: some View {
        let localRecommended = onDevice.map { $0.apple.isComing || $0.builtInRecommended || !servers.isEmpty } ?? true
        VStack(spacing: 12) {
            ChoiceCard(title: "On this Mac", subtitle: "Apple Intelligence, Counterphase's built-in model, or a model server you run writes the summaries and reply drafts. Nothing leaves this Mac. Best with short, clear requests in the bar.",
                       symbol: "lock.laptopcomputer", tint: p.today, badge: localRecommended ? "Recommended" : nil, selected: draft.place == .onThisMac,
                       select: { draft.place = .onThisMac }) {
                localContent
            }
            ChoiceCard(title: "Cloud with your key", subtitle: "A hosted model writes them. Only what matters, or what you open, is sent. Follows shorthand and longer requests in the bar more reliably.",
                       symbol: "key", tint: ConsentBox.warm, selected: draft.place == .withAPIKey,
                       select: { draft.place = .withAPIKey }) {
                VStack(alignment: .leading, spacing: 10) {
                    ChipPicker(options: SummaryDraft.providers.map { ($0, ModelRoute(kind: $0, model: "").providerName) },
                               selection: Binding(get: { draft.provider }, set: { draft.choose(provider: $0) }), tint: ConsentBox.warm)
                    HStack(spacing: 10) {
                        GuidedField(label: "Model", placeholder: "model name", text: $draft.providerModel, width: 200)
                        GuidedField(label: "API key", placeholder: draft.keySaved ? "Saved; paste to replace" : "Paste the key",
                                    text: $draft.apiKey, secure: true)
                    }
                    ModelSuggestionRow(provider: draft.provider, model: $draft.providerModel, tint: ConsentBox.warm)
                    if let statement = draft.statement {
                        ConsentBox(statement: statement, detail: "The mail's sender, subject and text go to \(draft.route?.providerName ?? "the provider") when a summary or draft is asked for.",
                                   ticked: $draft.consentTicked)
                    }
                }
            }
            ChoiceCard(title: "Not now", subtitle: "Counterphase still sorts your mail and says why each one is there; there are just no summaries or drafts.",
                       symbol: "moon.zzz", tint: p.dim, selected: draft.place == .notNow,
                       select: { draft.place = .notNow }) { EmptyView() }
        }
    }

    @ViewBuilder private var localContent: some View {
        VStack(alignment: .leading, spacing: 8) {
            if detecting {
                GuidedNote("Looking for a model server on this Mac…")
            } else if servers.isEmpty && !appleAvailable && onDevice == nil {
                GuidedNote("No model server is running on this Mac. Start llama.cpp, Ollama or LM Studio, then look again, or type its address below.")
            }
            ForEach(servers) { s in
                ForEach(s.models.isEmpty ? [""] : Array(s.models.prefix(4)), id: \.self) { model in
                    localRow(title: "\(s.name) · \(model.isEmpty ? "no model loaded" : model)",
                             detail: s.endpoint.host().map { "\($0):\(s.endpoint.port ?? 80)" } ?? "",
                             on: draft.local == .server && draft.serverURL == s.endpoint.absoluteString && draft.serverModel == model) {
                        draft.use(s, model: model)
                    }
                }
            }
            if let setup = onDevice {
                if setup.apple.isComing {
                    localRow(title: "Apple Intelligence", detail: setup.apple == .ready ? "Ready on this Mac" : setup.apple.guidance.title,
                             on: draft.local == .apple) { draft.local = .apple }
                }
                if setup.builtInSupported {
                    let detail = setup.builtInReady
                        ? "Downloaded · Qwen3 4B"
                        : (setup.builtInRecommended ? "\(BuiltInModel.sizeText) download · Qwen3 4B"
                                                    : "Not recommended under 16 GB RAM · \(BuiltInModel.sizeText)")
                    localRow(title: "Built-in model", detail: detail,
                             on: draft.local == .builtIn) { draft.local = .builtIn }
                    if !setup.builtInRecommended {
                        GuidedNote(BuiltInModel.lowMemoryWarning, color: ConsentBox.warm)
                    }
                }
            } else if appleAvailable {
                localRow(title: "Apple Intelligence", detail: "Ready on this Mac", on: draft.local == .apple) {
                    draft.local = .apple
                }
            }
            let custom = draft.local == .server && !servers.contains { s in draft.serverURL == s.endpoint.absoluteString && s.models.contains(draft.serverModel) }
            localRow(title: "Another address", detail: "Any OpenAI-compatible server", on: custom) {
                draft.local = .server
                if servers.contains(where: { $0.endpoint.absoluteString == draft.serverURL }) { draft.serverModel = "" }
            }
            if custom {
                HStack(spacing: 10) {
                    GuidedField(label: "Address", placeholder: "http://127.0.0.1:8080/v1", text: $draft.serverURL)
                    GuidedField(label: "Model", placeholder: "model name", text: $draft.serverModel, width: 200)
                }
                if let statement = draft.statement {
                    ConsentBox(statement: statement, detail: "That address is not on this Mac, so mail would leave it.", ticked: $draft.consentTicked)
                }
            }
            QuietButton(title: detecting ? "Looking…" : "Look again", color: p.today, action: lookAgain)
        }
    }

    private func localRow(title: String, detail: String, on: Bool, select: @escaping () -> Void) -> some View {
        Button(action: select) {
            HStack(spacing: 10) {
                RadioMark(on: on, tint: p.today)
                Text(title).font(.system(size: 13.5, weight: on ? .semibold : .regular)).foregroundStyle(p.ink)
                Text(detail).font(.system(size: 12)).foregroundStyle(p.faint)
                Spacer(minLength: 0)
            }
            .padding(.vertical, 5).padding(.horizontal, 8)
            .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(on ? p.today.opacity(0.10) : .clear))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

/// Clickable suggested model chips below a hosted provider's Model box. The text box stays editable for any model ID.
struct ModelSuggestionRow: View {
    @Environment(\.apPalette) private var p
    var provider: ModelRoute.Kind
    @Binding var model: String
    var tint: Color

    var body: some View {
        let suggestions = SummaryDraft.suggestedModels(provider)
        if !suggestions.isEmpty {
            ChipFlow(spacing: 6) {
                ForEach(suggestions, id: \.self) { id in
                    let active = model.trimmingCharacters(in: .whitespaces) == id
                    Button { model = id } label: {
                        Text(id)
                            .font(.system(size: 11.5, weight: active ? .semibold : .regular, design: .monospaced))
                            .foregroundStyle(active ? tint : p.dim)
                            .padding(.horizontal, 8).padding(.vertical, 3)
                            .background(Capsule().fill(active ? tint.opacity(0.14) : p.card))
                            .overlay(Capsule().strokeBorder(active ? tint.opacity(0.45) : p.line, lineWidth: 1))
                    }
                    .buttonStyle(.plain)
                    .help("Use \(id)")
                }
            }
        }
    }
}
