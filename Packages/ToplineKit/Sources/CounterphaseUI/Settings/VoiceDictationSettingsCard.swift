// Settings → AI & Usage → Voice dictation (8 December 2026): the microphone button, which engine it uses (Apple
// Speech built in; Parakeet running inside Counterphase, downloaded once or found already on this Mac; or a Whisper
// or Parakeet server the owner runs on this Mac), the language, the filler clean-up and the optional email polish.
// Every engine offered here works end to end; "Check server" proves the third one. Changes apply at the next click.

import AppKit
import CounterphaseCore
import CounterphaseModels
import CounterphaseSpeech
import SwiftUI

/// Quiet inline confirmation badge for instant-save settings cards; fades out after ~2 seconds.
struct InstantSavedBadge: View {
    @Environment(\.apPalette) private var p
    var visible: Bool

    var body: some View {
        if visible {
            HStack(spacing: 4) {
                Image(systemName: "checkmark.circle.fill")
                    .font(.system(size: 11, weight: .semibold))
                Text("Saved")
                    .font(.system(size: 11.5, weight: .medium))
            }
            .foregroundStyle(p.today)
            .padding(.horizontal, 7).padding(.vertical, 2)
            .background(Capsule().fill(p.today.opacity(0.12)))
            .transition(.opacity)
        }
    }
}

/// Settings → AI & Usage: RAM-aware idle unload policy for on-device ML models (built-in LLM and Parakeet speech).
struct LocalModelMemoryCard: View {
    @AppStorage(LocalModelIdlePolicy.defaultsKey) private var rawPolicy = LocalModelIdlePolicy.automatic.rawValue
    @State private var savedBadge = false
    @State private var savedHideTask: Task<Void, Never>?
    var tint: Color

    private var selection: Binding<LocalModelIdlePolicy> {
        Binding(get: { LocalModelIdlePolicy(rawValue: rawPolicy) ?? .automatic },
                set: { rawPolicy = $0.rawValue })
    }

    var body: some View {
        GuidedCard {
            HStack(alignment: .center, spacing: 8) {
                InfoHeading("On-device model memory",
                            info: "Local models (the built-in assistant and Parakeet dictation) load when used and free their memory after being idle. Automatic picks 3 min on 16 GB Macs, 10 min on 24–32 GB, and 30 min on 48+ GB.",
                            tint: tint)
                Spacer(minLength: 8)
                InstantSavedBadge(visible: savedBadge)
            }
            HStack(spacing: 10) {
                Text("Unload after")
                    .font(.system(size: 13))
                Spacer(minLength: 8)
                Picker("Unload after", selection: selection) {
                    ForEach(LocalModelIdlePolicy.allCases) { policy in
                        Text(policy.label()).tag(policy)
                    }
                }
                .labelsHidden()
                .fixedSize()
            }
            GuidedNote("Longer keeps Parakeet and the built-in model warm between uses; shorter frees RAM sooner.")
        }
        .onChange(of: rawPolicy) { flashSaved() }
        .onDisappear { savedHideTask?.cancel() }
    }

    private func flashSaved() {
        savedHideTask?.cancel()
        withAnimation(.easeOut(duration: 0.15)) { savedBadge = true }
        savedHideTask = Task {
            try? await Task.sleep(for: .seconds(2))
            guard !Task.isCancelled else { return }
            withAnimation(.easeOut(duration: 0.25)) { savedBadge = false }
        }
    }
}

struct VoiceDictationSettingsCard: View {
    @Environment(\.apPalette) private var p
    @AppStorage(VoiceDictationSettings.showButtonKey) private var showButton = true
    @AppStorage(VoiceDictationSettings.engineKey) private var engine = VoiceDictationEngine.apple.rawValue
    @AppStorage(VoiceDictationSettings.languageKey) private var language = ""
    @AppStorage(VoiceDictationSettings.cleanupKey) private var cleanup = true
    @AppStorage(VoiceDictationSettings.polishEmailsKey) private var polishEmails = false
    @AppStorage(VoiceDictationSettings.serverURLKey) private var serverURL = VoiceDictationSettings.defaultServerURL
    @AppStorage(VoiceDictationSettings.serverModelKey) private var serverModel = VoiceDictationSettings.defaultServerModel
    @State private var check: CheckState = .idle
    @State private var models = SpeechModelManager.shared
    @State private var savedBadge = false
    @State private var savedHideTask: Task<Void, Never>?
    var tint: Color

    enum CheckState: Equatable {
        case idle, checking
        case done(LocalDictationServer.CheckResult)
    }

    static let privacy = "Counterphase listens only while you click the microphone button, and the orange dot shows when it does. Audio is transcribed on this Mac and never leaves it: Apple Speech and Parakeet run on device, and a local server must be at this Mac's own address. Nothing is recorded to disk. Only “Polish dictated emails” sends text, never audio, to your assistant model."

    private var chosen: VoiceDictationEngine { VoiceDictationEngine(rawValue: engine) ?? .apple }
    private var server: LocalDictationServer { LocalDictationServer(baseURL: serverURL, model: serverModel) }

    var body: some View {
        GuidedCard {
            HStack(alignment: .center, spacing: 8) {
                InfoHeading("Microphone", info: Self.privacy, tint: tint)
                Spacer(minLength: 8)
                InstantSavedBadge(visible: savedBadge)
            }
            Toggle("Show the microphone in Ask, search, agents and Mail", isOn: $showButton)
                .toggleStyle(.checkbox).font(.system(size: 13))
            Divider()
            Text("Speech to text").font(.system(size: 13, weight: .medium)).foregroundStyle(p.text)
            Picker("Speech to text", selection: $engine) {
                ForEach(VoiceDictationEngine.allCases) { Text($0.pickerLabel).tag($0.rawValue) }
            }
            .pickerStyle(.radioGroup)
            .labelsHidden()
            GuidedNote(engineNote)
            if chosen == .inApp { InAppSpeechModelRows(models: models, tint: tint) }
            if chosen == .localServer { serverRows }
            HStack(spacing: 10) {
                Text("Language").font(.system(size: 13)).foregroundStyle(p.text)
                Picker("Language", selection: $language) {
                    ForEach(VoiceDictationSettings.languages, id: \.code) { Text($0.title).tag($0.code) }
                }
                .labelsHidden().fixedSize()
                .help("The language you dictate in. Same as this Mac follows System Settings → General → Language & Region.")
                Spacer(minLength: 0)
            }
            Divider()
            Toggle("Clean up filler words (“um”, “eh”, pauses)", isOn: $cleanup)
                .toggleStyle(.checkbox).font(.system(size: 13))
                .help("Takes out hesitations and accidental repeats (“I I want”) and tidies the punctuation, on this Mac, as the words go in.")
            Toggle("Polish dictated emails with your assistant model", isOn: $polishEmails)
                .toggleStyle(.checkbox).font(.system(size: 13))
            GuidedNote("Mail replies and new messages only. Your assistant model fixes punctuation and grammar in your own words. It gets the text, never the audio; with a hosted model that text leaves this Mac, as drafts do.")
        }
        .onChange(of: showButton) { flashSaved() }
        .onChange(of: engine) { flashSaved() }
        .onChange(of: language) { flashSaved() }
        .onChange(of: cleanup) { flashSaved() }
        .onChange(of: polishEmails) { flashSaved() }
        .onDisappear { savedHideTask?.cancel() }
    }

    private func flashSaved() {
        savedHideTask?.cancel()
        withAnimation(.easeOut(duration: 0.15)) { savedBadge = true }
        savedHideTask = Task {
            try? await Task.sleep(for: .seconds(2))
            guard !Task.isCancelled else { return }
            withAnimation(.easeOut(duration: 0.25)) { savedBadge = false }
        }
    }

    private var engineNote: String {
        switch chosen {
        case .apple:
            "Words appear as you speak. Nothing to download from Counterphase; macOS fetches Apple's speech model for a language once."
        case .inApp:
            "Words appear when you stop. NVIDIA's \(ParakeetModel.title) runs inside Counterphase on the Neural Engine: English and 24 other European languages. It loads when you dictate and leaves memory after a few quiet minutes."
        case .localServer:
            "Words appear when you stop. For Whisper, or a model of your own: a speech server you run on this Mac with an OpenAI-compatible /v1/audio/transcriptions, such as mlx-audio, speaches or whisper.cpp's server."
        }
    }

    @ViewBuilder private var serverRows: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Text("Address").font(.system(size: 12.5)).foregroundStyle(p.dim).frame(width: 56, alignment: .leading)
                TextField(VoiceDictationSettings.defaultServerURL, text: $serverURL)
                    .textFieldStyle(.roundedBorder).font(.system(size: 12.5))
                    .onChange(of: serverURL) { check = .idle }
            }
            HStack(spacing: 8) {
                Text("Model").font(.system(size: 12.5)).foregroundStyle(p.dim).frame(width: 56, alignment: .leading)
                TextField(VoiceDictationSettings.defaultServerModel, text: $serverModel)
                    .textFieldStyle(.roundedBorder).font(.system(size: 12.5))
            }
            ChipPicker(options: LocalDictationModelPreset.all.map { ($0.model, $0.title) }, selection: $serverModel, tint: tint,
                       help: { model in LocalDictationModelPreset.all.first { $0.model == model }?.help ?? "" })
            HStack(spacing: 10) {
                QuietButton(title: "Check server", color: tint) { runCheck() }
                    .disabled(check == .checking)
                checkStatus
                Spacer(minLength: 0)
            }
            if server.root == nil {
                GuidedNote(VoiceDictationError.serverNotLocal.message, color: p.overdue)
            }
        }
        .padding(.leading, 20)
    }

    @ViewBuilder private var checkStatus: some View {
        switch check {
        case .idle:
            EmptyView()
        case .checking:
            WorkingDots(tint: tint, size: 4)
        case .done(.notLocal):
            StatusPill(text: "Not on this Mac", color: p.overdue)
        case .done(.unreachable):
            StatusPill(text: "No answer", color: p.overdue)
                .help("Nothing answered at \(server.root?.absoluteString ?? serverURL). Start the server, then check again.")
        case .done(.reachable(let models)):
            StatusPill(text: "Running", color: p.today)
                .help(modelHelp(models))
            if !models.isEmpty, !models.contains(serverModel) {
                GuidedNote("It doesn't list this model; it may still load it on first use.")
            }
        }
    }

    private func modelHelp(_ models: [String]) -> String {
        models.isEmpty ? "The server answered. It doesn't list its models." : "The server answered. Its models: " + models.prefix(8).joined(separator: ", ")
    }

    private func runCheck() {
        check = .checking
        let server = self.server
        Task {
            let session = LocalDictationServer.makeSession()
            let result = await server.check(session: session)
            session.invalidateAndCancel()
            check = .done(result)
        }
    }
}

// MARK: - Parakeet inside Counterphase

/// Ready (where the copy came from, its size, Remove or Stop using), or Download with live progress and Cancel, plus
/// "Use existing folder…" for a copy another app keeps where Counterphase can't look by itself.
struct InAppSpeechModelRows: View {
    @Environment(\.apPalette) private var p
    @Bindable var models: SpeechModelManager
    var tint: Color

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if !models.isSupported {
                GuidedNote("Parakeet needs a Mac with Apple silicon. Apple Speech works on this Mac.", color: p.overdue)
            } else if !models.hasChecked {
                WorkingDots(tint: tint, size: 4)
            } else if case .downloading(let done, let total) = models.phase {
                downloading(done: done, total: total)
            } else if let active = models.active {
                ready(active)
            } else {
                notInstalled
            }
            if case .failed(let message) = models.phase {
                GuidedNote(message, color: p.overdue)
            }
            if let problem = models.folderProblem {
                GuidedNote(problem, color: p.overdue)
            }
        }
        .padding(.leading, 20)
        .task { await models.refresh() }
    }

    @ViewBuilder private func ready(_ location: SpeechModelLocation) -> some View {
        HStack(spacing: 10) {
            StatusPill(text: "Ready", color: p.today)
            Text("\(location.source.title) · \(ByteSize.text(location.bytes))")
                .font(.system(size: 12.5)).foregroundStyle(p.dim)
                .help(location.directory.path)
            Spacer(minLength: 0)
            if location.isOwn {
                QuietButton(title: "Remove", color: p.overdue) { Task { await models.removeOwnCopy() } }
                    .help("Deletes Counterphase's copy (\(ByteSize.text(location.bytes))) from this Mac. You can download it again at any time.")
            } else if location.source == .chosenFolder {
                QuietButton(title: "Stop using", color: tint) { Task { await models.forgetChosenFolder() } }
                    .help("Counterphase stops using this folder. Its files stay where they are.")
            }
        }
        if !location.isOwn {
            GuidedNote("Counterphase uses this copy as it is and never changes or deletes another app's files.")
        }
    }

    @ViewBuilder private var notInstalled: some View {
        HStack(spacing: 12) {
            PillButton("Download (\(ByteSize.text(models.downloadSize)))", symbol: "arrow.down.circle", primary: tint,
                       help: "Downloads \(ParakeetModel.title) from huggingface.co into Counterphase's own folder, once.") {
                models.dismissFailure()
                models.startDownload()
            }
            QuietButton(title: "Use existing folder…", color: tint) { chooseFolder() }
                .help("Already have Parakeet from FluidAudio, TypeWhisper or another app? Point Counterphase at its folder (\(ParakeetModel.folderName)) instead of downloading it again.")
            Spacer(minLength: 0)
        }
        GuidedNote("No copy found on this Mac. Counterphase looked in its own folder, FluidAudio's and TypeWhisper's models and the Hugging Face cache.")
    }

    @ViewBuilder private func downloading(done: Int64, total: Int64) -> some View {
        HStack(spacing: 10) {
            ProgressView(value: Double(done), total: Double(max(total, 1)))
                .tint(tint)
                .frame(maxWidth: 260)
            Text("\(ByteSize.text(done)) of \(ByteSize.text(total))")
                .font(.system(size: 12.5).monospacedDigit()).foregroundStyle(p.dim)
            Spacer(minLength: 0)
            QuietButton(title: "Cancel", color: p.overdue) { models.cancelDownload() }
        }
        GuidedNote("You can keep using Counterphase while it downloads. Dictation with Parakeet works as soon as it finishes.")
    }

    private func chooseFolder() {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = false
        panel.showsHiddenFiles = true
        panel.canCreateDirectories = false
        panel.prompt = "Use this folder"
        panel.message = "Choose the folder that holds \(ParakeetModel.title) (named \(ParakeetModel.folderName)). Counterphase only reads it."
        panel.directoryURL = SpeechModelDiscovery.realHome().appending(path: "Library/Application Support", directoryHint: .isDirectory)
        FilePanels.present(panel) { url in
            guard let url else { return }
            Task { await models.useFolder(url) }
        }
    }
}
