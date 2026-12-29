// The on-device assistant's pieces, shared by onboarding's Model step and Settings → Models: Apple Intelligence's
// guidance (turn it on, still preparing), the built-in model's download controls, and Settings' panel (what is in
// use, size, Remove model, Re-download, a quiet note when Apple's model failed).

import SwiftUI
import AppKit
import CounterphaseModels

/// What to do while Apple Intelligence is not ready: one line, one button, and a re-check that runs by itself.
struct AppleGuidanceView: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var setup: OnDeviceSetup

    var body: some View {
        let g = setup.apple.guidance
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: symbol).font(.system(size: 14, weight: .semibold)).foregroundStyle(color).frame(width: 18).padding(.top, 1)
            VStack(alignment: .leading, spacing: 4) {
                Text(g.title).font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink)
                GuidedNote(g.detail)
                HStack(spacing: 10) {
                    switch setup.apple {
                    case .notEnabled:
                        PillButton("Open System Settings", symbol: "gearshape", primary: color,
                                   help: "Opens Apple Intelligence & Siri in System Settings; Counterphase checks again when you come back") {
                            setup.openAppleSettings()
                        }
                        if setup.watchingApple { WorkingDots(tint: color); GuidedNote("Checking…") }
                    case .preparing:
                        WorkingDots(tint: color)
                        QuietButton(title: "Check now", color: color) { setup.refresh() }
                    default:
                        EmptyView()
                    }
                }
                .padding(.top, 2)
            }
            Spacer(minLength: 0)
        }
        .padding(10)
        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(color.opacity(p.isDark ? 0.10 : 0.07)))
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in setup.refresh() }
        .task {
            guard !staticRendering else { return }
            if setup.apple == .preparing { setup.watchApple() }
        }
    }

    private var symbol: String {
        switch setup.apple {
        case .ready: "checkmark.circle.fill"
        case .notEnabled: "switch.2"
        case .preparing: "arrow.down.circle"
        case .notEligible, .unsupported: "info.circle"
        }
    }

    private var color: Color { setup.apple == .ready ? p.today : p.voice }
}

/// The built-in model's state and its buttons. `full` adds Remove model and Re-download (Settings).
struct BuiltInModelControls: View {
    @Environment(\.apPalette) private var p
    var setup: OnDeviceSetup
    var full = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 10) {
                switch setup.builtIn {
                case .unsupported:
                    GuidedNote("The built-in model needs a Mac with Apple silicon.")
                case .absent(let onDisk):
                    PillButton(onDisk > 0 ? "Resume download" : "Download, \(BuiltInModel.sizeText)", symbol: "arrow.down.circle", primary: p.voice,
                               help: "Downloads Counterphase's built-in model from huggingface.co, checked file by file. It stays on this Mac.") {
                        setup.downloadBuiltIn()
                    }
                    if onDisk > 0 { QuietButton(title: "Cancel", color: p.dim) { setup.cancel() } }
                case .downloading:
                    StatusPill(text: "Downloading \(Int((setup.progress ?? 0) * 100))%", color: p.mail)
                    QuietButton(title: "Pause", color: p.voice) { setup.pause() }
                    QuietButton(title: "Cancel", color: p.dim) { setup.cancel() }
                case .paused:
                    StatusPill(text: "Paused at \(Int((setup.progress ?? 0) * 100))%", color: p.mail)
                    QuietButton(title: "Resume", color: p.voice) { setup.downloadBuiltIn() }
                    QuietButton(title: "Cancel", color: p.dim) { setup.cancel() }
                case .failed:
                    PillButton("Try again", symbol: "arrow.clockwise", primary: p.voice,
                               help: "Picks up where the download stopped") { setup.downloadBuiltIn() }
                    QuietButton(title: "Cancel", color: p.dim) { setup.cancel() }
                case .installed:
                    StatusPill(text: "Downloaded and checked", color: p.today)
                    if full {
                        QuietButton(title: "Remove model", color: p.dim) { setup.removeBuiltIn() }
                            .help("Frees \(BuiltInModel.sizeText). Apple's model, or nothing, writes summaries until it is downloaded again.")
                        QuietButton(title: "Re-download", color: p.voice) { setup.redownload() }
                            .help("Removes the model and downloads it again, checked file by file")
                    }
                }
                Spacer(minLength: 0)
            }
            if let progress = setup.progress { GuidedProgress(value: progress, tint: p.voice).frame(maxWidth: 360) }
            if case .failed(let why) = setup.builtIn { GuidedNote(why, color: p.overdue) }
        }
    }
}

/// Settings → Models, under the assistant model: what answers now, Apple's guidance, the built-in model's download and
/// a quiet note when Apple's model failed and the built-in model took over.
struct OnDevicePanel: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var setup: OnDeviceSetup
    /// The saved route, to say what is in use.
    var route: ModelRoute?

    var body: some View {
        GuidedCard {
            HStack(spacing: 8) {
                GuidedHeading("On this Mac", tint: p.voice)
                InfoHover(text: "Apple Intelligence's model when this Mac has it, else Counterphase's built-in model (\(BuiltInModel.sizeText), Qwen3 4B, Apache 2.0). Neither sends anything off this Mac.")
                Spacer()
                StatusPill(text: inUse, color: inUseColor)
            }
            if setup.apple != .ready && setup.apple != .unsupported && route?.kind != .builtIn {
                AppleGuidanceView(setup: setup)
            }
            HStack(spacing: 8) {
                Text("Built-in model").font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink)
                Text("\(BuiltInModel.sizeText) · Qwen3 4B").font(.system(size: 12)).foregroundStyle(p.faint)
                Spacer(minLength: 0)
            }
            if setup.builtInSupported && !setup.builtInRecommended {
                GuidedNote(BuiltInModel.lowMemoryWarning, color: ConsentBox.warm)
            }
            BuiltInModelControls(setup: setup, full: true)
            if let f = setup.appleFailure {
                HStack(alignment: .top, spacing: 8) {
                    Image(systemName: "exclamationmark.circle").font(.system(size: 12)).foregroundStyle(p.faint).padding(.top, 1)
                    GuidedNote("\(f.reason) at \(f.at.formatted(date: .abbreviated, time: .shortened)). "
                               + (setup.builtInReady ? "The built-in model answered instead; Apple's is tried again later."
                                                      : "Download the built-in model so summaries carry on when this happens."))
                }
            }
        }
        .task {
            guard !staticRendering else { return }
            setup.refresh()
        }
    }

    /// "In use: Apple Intelligence", "In use: Built-in model", "Preparing…".
    private var inUse: String {
        guard let route, route.isOnDevice else { return route == nil ? "Not in use" : "Not in use (another model is chosen)" }
        switch AssistantResolver.inUse(route: route.kind, apple: setup.apple, appleFailing: setup.appleFailure.map { Date().timeIntervalSince($0.at) < OnDeviceHealth.shared.coolDown } ?? false,
                                       builtInInstalled: setup.builtInReady) {
        case .apple: return "In use: Apple Intelligence"
        case .builtIn: return "In use: Built-in model"
        default: return "Preparing on-device model…"
        }
    }

    private var inUseColor: Color { inUse.hasPrefix("In use") ? p.today : inUse.hasPrefix("Preparing") ? p.mail : p.dim }
}
