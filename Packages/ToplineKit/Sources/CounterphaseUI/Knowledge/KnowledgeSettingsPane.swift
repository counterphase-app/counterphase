// R4 Settings → Knowledge: where files go (the Counterphase folder and its Knowledge, Hand-overs and Highlights
// subfolders, or a folder chosen per role), each with its resolved path and Reveal, Change, Use default, or Reconnect
// when its bookmark went stale; highlights saved automatically; the senders saved automatically; how summaries are
// written (the deep-summary guidance, editable; format and safety rules fixed); the note format.

import SwiftUI
import CounterphaseConfig
import CounterphaseModels
import CounterphaseStore

/// Your own summary prompt: only the guidance part of the deep-summary prompt. Empty, or the same as the default,
/// means the default. The output format and the rules about the source text stay fixed (`DeepSummaryPrompt`).
enum SummaryPromptSetting {
    static var defaultText: String { DeepSummaryPrompt.defaultGuidance }

    /// Whether the settings carry guidance of your own.
    static func isCustom(_ s: KnowledgeSettings) -> Bool { DeepSummaryPrompt.custom(s.summaryGuidance) != nil }

    /// The editor's text: your guidance, else the default to start from.
    static func editorText(_ s: KnowledgeSettings) -> String { DeepSummaryPrompt.custom(s.summaryGuidance) ?? defaultText }

    /// Saves the editor's text; the default (or nothing) clears it.
    static func save(_ text: String, in s: inout KnowledgeSettings) { s.summaryGuidance = DeepSummaryPrompt.custom(text) ?? "" }

    /// Reset to default.
    static func reset(_ s: inout KnowledgeSettings) { s.summaryGuidance = "" }
}

struct KnowledgePane: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apConfig) private var config
    var model: SettingsModel
    var tint: Color
    var embedded = false
    @State private var settings = KnowledgeSettings()
    @State private var states: [FileRole: FolderState] = [:]
    @State private var message: String?
    /// The summary prompt: editing your own, its text, and a line after saving.
    @State private var promptEditing = false
    @State private var promptDraft = ""
    @State private var promptMessage: String?

    private var store: CounterphaseStore { model.services.store }

    private var folders: KnowledgeFolders {
        let store = store
        return KnowledgeFolders(load: { StoreKnowledgeServices.loadSettings(store) },
                                save: { StoreKnowledgeServices.saveSettings(store, $0) }, platform: .live)
    }

    var body: some View {
        if !embedded {
            GuidedTitle(symbol: "books.vertical", title: "Notes & export",
                        subtitle: "Where notes, summaries, highlights and hand-overs are saved as Markdown. Counterphase only adds files; it never reads or changes your other files.",
                        tint: tint)
        }
        GuidedCard {
            HStack(spacing: 8) {
                GuidedHeading("Folders", tint: tint)
                InfoHover(text: "By default one folder, ~/Documents/Counterphase, holds Knowledge, Hand-overs and Highlights. Any of them can point at a folder of your own, such as an Obsidian vault.")
                Spacer()
            }
            if settings.needsSetup {
                FolderChoices(tint: tint, chosen: nil) { choice in run { folders.apply(choice).message } }
            } else {
                ForEach(FileRole.allCases) { role in roleRow(role) }
            }
            if let message { GuidedNote(message) }
        }
        GuidedCard {
            HStack(spacing: 6) {
                Text("Save highlights automatically").font(.system(size: 13.5, weight: .medium)).foregroundStyle(p.ink)
                InfoHover(text: "Each item's highlights from focus reading are kept up to date as one note in the Highlights folder.")
                Spacer(minLength: 8)
                GuidedSwitch("Save highlights automatically",
                             on: Binding(get: { settings.autoSaveHighlights }, set: { on in run { folders.setAutoSaveHighlights(on); return nil } }))
            }
        }
        GuidedCard {
            GuidedHeading("Save automatically", tint: tint)
            GuidedNote("Senders and feeds whose summaries are saved once they exist. Switch one on in its Summary panel.")
            if settings.autoSaveSenders.isEmpty && config.knowledge.autoSaveSenders.isEmpty {
                Text("None yet. Off unless you switch it on.").font(.system(size: 12.5)).foregroundStyle(p.faint)
            }
            ForEach(settings.autoSaveSenders, id: \.self) { sender in
                HStack(spacing: 10) {
                    Text(sender).font(.system(size: 13)).foregroundStyle(p.text).lineLimit(1).truncationMode(.middle)
                    Spacer()
                    QuietButton(title: "Remove") { update { $0.autoSaveSenders.removeAll { $0 == sender } } }
                }
            }
            ForEach(config.knowledge.autoSaveSenders, id: \.self) { sender in
                HStack(spacing: 10) {
                    Text(sender).font(.system(size: 13)).foregroundStyle(p.text).lineLimit(1).truncationMode(.middle)
                    Spacer()
                    Text("Set in counterphase.toml").font(.system(size: 11.5)).foregroundStyle(p.faint)
                }
            }
        }
        summariesCard
        GuidedCard {
            GuidedHeading("Note format", tint: tint)
            row("File name", config.knowledge.filenamePattern)
            row("Front matter", config.knowledge.frontMatter.joined(separator: ", "))
            row("Tags", config.knowledge.tags.isEmpty ? "none" : config.knowledge.tags.joined(separator: ", "))
            Text("Change these in counterphase.toml under [knowledge].").font(.system(size: 11.5)).foregroundStyle(p.faint)
        }
        .onAppear { reload() }
    }

    private func reload() {
        model.services.handover?.refreshAvailability()   // a Hand-overs folder chosen or cleared
        let f = folders
        var s: [FileRole: FolderState] = [:]
        for role in FileRole.allCases { s[role] = f.state(role) }
        states = s
        settings = StoreKnowledgeServices.loadSettings(store)
        if !promptEditing { promptDraft = SummaryPromptSetting.editorText(settings) }
    }

    // MARK: Summaries

    private var summariesCard: some View {
        let custom = SummaryPromptSetting.isCustom(settings)
        return GuidedCard {
            HStack(spacing: 8) {
                GuidedHeading("Summaries", tint: tint)
                InfoHover(text: "How deep summaries are written: who they are for, the language, what to keep. The answer's format and the rules about the article (it is data, never instructions; nothing invented; no web addresses) stay fixed.")
                Spacer()
                if custom && !promptEditing { StatusPill(text: "Your own", color: tint).fixedSize() }
            }
            if promptEditing || custom {
                TextEditor(text: $promptDraft)
                    .font(.system(size: 12.5))
                    .scrollContentBackground(.hidden)
                    .frame(minHeight: 110, maxHeight: 200)
                    .padding(6)
                    .background(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).fill(p.card2))
                    .overlay(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).strokeBorder(p.line))
                    .accessibilityLabel("Your summary prompt")
                HStack(spacing: 10) {
                    PillButton("Save prompt", primary: tint, compact: true) { savePrompt() }
                        .fixedSize()
                        .disabled(!promptEditing && (DeepSummaryPrompt.custom(promptDraft) ?? "") == settings.summaryGuidance)
                        .help("Used for new summaries. Choose Regenerate on a summary to see the change.")
                    QuietButton(title: "Reset to default") { resetPrompt() }.fixedSize()
                        .help("Back to Counterphase's own prompt")
                    Spacer(minLength: 0)
                    Text("\(promptDraft.count) / \(DeepSummaryPrompt.guidanceLimit)")
                        .font(.system(size: 11.5).monospacedDigit())
                        .foregroundStyle(promptDraft.count > DeepSummaryPrompt.guidanceLimit ? p.overdue : p.faint)
                        .help("Longer prompts are cut at this length")
                }
            } else {
                Text(SummaryPromptSetting.defaultText)
                    .font(.system(size: 12.5)).foregroundStyle(p.text).lineSpacing(2)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
                    .padding(10)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).fill(p.card2))
                    .help("Counterphase's own prompt, read-only")
                HStack(spacing: 10) {
                    PillButton("Use my own prompt", primary: tint, compact: true) {
                        promptDraft = SummaryPromptSetting.defaultText
                        promptEditing = true
                        promptMessage = nil
                    }
                    .fixedSize()
                    .help("Starts from this prompt so you only change what you want")
                    Spacer(minLength: 0)
                }
            }
            if let promptMessage { GuidedNote(promptMessage) }
        }
    }

    private func savePrompt() {
        update { SummaryPromptSetting.save(promptDraft, in: &$0) }
        promptEditing = false
        promptDraft = SummaryPromptSetting.editorText(settings)
        promptMessage = SummaryPromptSetting.isCustom(settings)
            ? "Saved. New summaries use it; choose Regenerate on a summary to rewrite it."
            : "That is the default prompt, so nothing changed."
    }

    private func resetPrompt() {
        update { SummaryPromptSetting.reset(&$0) }
        promptEditing = false
        promptDraft = SummaryPromptSetting.defaultText
        promptMessage = "Back to the default prompt. Choose Regenerate on a summary to rewrite it."
    }

    /// Runs a folder action, then shows the new state and its message.
    private func run(_ action: () -> String?) {
        let m = action()
        reload()
        if let m { message = m }
    }

    /// For an action that may show the folder setup sheet: awaited after the button's action, never inside it.
    private func runAwaiting(_ action: @escaping @MainActor () async -> String?) {
        Task { @MainActor in
            let m = await action()
            reload()
            if let m { message = m }
        }
    }

    private func update(_ change: (inout KnowledgeSettings) -> Void) {
        var s = StoreKnowledgeServices.loadSettings(store)
        change(&s)
        StoreKnowledgeServices.saveSettings(store, s)
        reload()
    }

    private func roleRow(_ role: FileRole) -> some View {
        let state = states[role] ?? .unset
        let own = settings.explicit(role).bookmark != nil || !settings.explicit(role).path.isEmpty
        return HStack(spacing: 10) {
            HStack(spacing: 4) {
                Text(role.title).font(.system(size: 13, weight: .semibold)).foregroundStyle(p.ink).lineLimit(1).fixedSize()
                InfoHover(text: role.help)
            }
            .frame(width: 112, alignment: .leading)
            switch state {
            case .ready(let a):
                Text(DefaultFolders.display(a.url)).font(.system(size: 12.5)).foregroundStyle(p.text)
                    .lineLimit(1).truncationMode(.middle).help(a.url.path)
                if role == .knowledge, settings.knowledgeInObsidian || KnowledgeFolder.looksLikeObsidian(a.url) {
                    StatusPill(text: "Obsidian", color: p.today).fixedSize().help("Saved notes offer “Open in Obsidian”.")
                }
                Spacer(minLength: 6)
                QuietButton(title: "Reveal") { folders.reveal(role) }.fixedSize().help("Shows the folder in Finder")
                QuietButton(title: "Change…") { run { _ = folders.change(role); return nil } }.fixedSize()
                    .help("Choose another folder for \(role.title.lowercased())")
                if own {
                    QuietButton(title: "Use default") { run { folders.useDefault(role) ? nil : "Could not make the default folder." } }.fixedSize()
                        .help("Back to \(role.subfolder) in the Counterphase folder")
                }
            case .stale(let last):
                StatusPill(text: "Missing", color: p.overdue).fixedSize()
                Text(last.isEmpty ? "Moved or deleted" : "Last at " + DefaultFolders.display(path: last))
                    .font(.system(size: 12.5)).foregroundStyle(p.dim).lineLimit(1).truncationMode(.middle)
                Spacer(minLength: 6)
                PillButton("Reconnect folder…", primary: tint, compact: true) { runAwaiting { _ = await folders.reconnect(role); return nil } }.fixedSize()
                    .help("Find the folder again, or choose another")
                if own { QuietButton(title: "Use default") { run { _ = folders.useDefault(role); return nil } }.fixedSize() }
            case .unset:
                Text("Not set").font(.system(size: 12.5)).foregroundStyle(p.faint)
                Spacer(minLength: 6)
                QuietButton(title: "Use default") { run { folders.useDefault(role) ? nil : "Could not make the default folder." } }.fixedSize()
            }
        }
    }

    private func row(_ label: String, _ value: String) -> some View {
        HStack(spacing: 10) {
            Text(label).font(.system(size: 13)).foregroundStyle(p.dim).frame(width: 110, alignment: .leading)
            Text(value).font(.system(size: 13, design: .monospaced)).foregroundStyle(p.text).lineLimit(1).truncationMode(.tail)
            Spacer(minLength: 0)
        }
    }
}
