// Settings → Models → Backups (docs/proposals/2026-12-07-backup-models.md): a second cloud model and a model on this
// Mac, tried in that order when the assistant model runs out of usage or stops answering. Shown only with a cloud
// assistant model. Short titles, explanations on hover; the quiet status line appears only while a backup is in use or
// nothing answers. No alerts.

import SwiftUI
import CounterphaseModels

/// What the section shows, worked out from its inputs, so tests can read it without drawing.
struct BackupModelsLayout: Equatable {
    /// The built-in model on this Mac, as the pane knows it.
    enum BuiltIn: Equatable { case hidden, notDownloaded, ready }

    static let localPrimaryNote = "Backups are for a cloud assistant model. This one runs on this Mac."
    static let intro = "If the assistant model runs out of usage or stops answering, Counterphase uses these, in order."
    static let builtInNote = "Download it in the assistant model's on-device options first."
    static let cloudHelp = "A second hosted model, tried first when the assistant model fails. The same provider works with its own key."
    static let keyHelp = "Its own key, separate from the main one."
    static let localHelp = "Used when the cloud models are not answering. Nothing leaves this Mac."

    var primaryHosted: Bool
    var showsBackupFields: Bool
    var localOptions: [LocalFallback?]
    var builtInNote: String?
    var statusLine: String?

    init(draft: FallbackDraft, primaryHosted: Bool, appleAvailable: Bool, builtIn: BuiltIn, status: ModelFallbackStatus?,
         timeZone: TimeZone = .current) {
        self.primaryHosted = primaryHosted
        showsBackupFields = primaryHosted && draft.provider != nil
        // Apple Intelligence only when it is ready; the built-in model only where it runs. A choice already made stays
        // listed, so the picker never shows something else as chosen.
        var options: [LocalFallback?] = [nil]
        if appleAvailable || draft.local == .appleOnDevice { options.append(.appleOnDevice) }
        if builtIn != .hidden || draft.local == .builtIn { options.append(.builtIn) }
        localOptions = options
        builtInNote = primaryHosted && draft.local == .builtIn && builtIn != .ready ? Self.builtInNote : nil
        statusLine = status?.line(timeZone: timeZone)
    }
}

struct BackupModelsView: View {
    @Environment(\.apPalette) private var p
    @Binding var draft: FallbackDraft
    var primaryHosted: Bool
    var appleAvailable: Bool
    var builtIn: BackupModelsLayout.BuiltIn
    var status: ModelFallbackStatus?
    var tint: Color

    var body: some View {
        let layout = BackupModelsLayout(draft: draft, primaryHosted: primaryHosted, appleAvailable: appleAvailable,
                                        builtIn: builtIn, status: status)
        GuidedHeading("Backups", tint: tint).settingAnchor("models.backups").padding(.top, 6)
        if !layout.primaryHosted {
            GuidedNote(BackupModelsLayout.localPrimaryNote)
        } else {
            GuidedNote(BackupModelsLayout.intro)
            GuidedCard {
                cloud(layout)
                Divider().opacity(0.6)
                local(layout)
            }
        }
        if let status { FallbackStatusLine(status: status) }
    }

    @ViewBuilder private func cloud(_ layout: BackupModelsLayout) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            rowTitle("Backup cloud model", help: BackupModelsLayout.cloudHelp)
            ChipPicker(options: [(ModelRoute.Kind?.none, "None")] + SummaryDraft.providers.map { (Optional($0), ModelRoute(kind: $0, model: "").providerName) },
                       selection: Binding(get: { draft.provider }, set: { draft.choose(provider: $0) }), tint: ConsentBox.warm)
            if layout.showsBackupFields {
                HStack(spacing: 10) {
                    GuidedField(label: "Model", placeholder: "model name", text: $draft.model, width: 200)
                    GuidedField(label: "API key", placeholder: draft.keySaved ? "Saved; paste to replace" : "Paste the key",
                                text: $draft.apiKey, secure: true)
                        .help(BackupModelsLayout.keyHelp)
                }
                if let provider = draft.provider {
                    ModelSuggestionRow(provider: provider, model: $draft.model, tint: ConsentBox.warm)
                }
                if let statement = draft.statement {
                    ConsentBox(statement: statement,
                               detail: "Only when the assistant model is not answering: the same items go to \(draft.backupRoute?.providerName ?? "the provider") instead.",
                               ticked: $draft.consentTicked)
                }
            }
        }
    }

    @ViewBuilder private func local(_ layout: BackupModelsLayout) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            rowTitle("On this Mac", help: BackupModelsLayout.localHelp)
            ChipPicker(options: layout.localOptions.map { ($0, $0?.title ?? "None") }, selection: $draft.local, tint: p.today)
            if let note = layout.builtInNote { GuidedNote(note) }
        }
    }

    private func rowTitle(_ title: String, help: String) -> some View {
        Text(title).font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink)
            .help(help)
    }
}

/// The quiet line under Backups and on Settings → Usage: a small dot and which model is answering. Only shown while
/// the assistant model is not the one answering.
struct FallbackStatusLine: View {
    @Environment(\.apPalette) private var p
    var status: ModelFallbackStatus

    var body: some View {
        HStack(spacing: 8) {
            Circle().fill(color).frame(width: 7, height: 7)
            GuidedNote(status.line())
        }
        .help(status.hover)
        .accessibilityElement(children: .combine)
    }

    private var color: Color {
        if status.allFailed { return p.overdue }
        return status.active == .local ? p.today : ConsentBox.warm
    }
}
