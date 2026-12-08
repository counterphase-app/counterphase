// R2-D: the model chip at the foot of the sidebar, "GLiNER · Apple on-device": the sorting model, then the assistant model.
// It says what sorts and what writes,
// and warns when GLiNER is chosen but not downloaded (the app is then running on rules), with one-click Download.

import Foundation
import CounterphaseModels

public struct ModelChip: Equatable, Sendable {
    public enum State: Equatable, Sendable {
        case ready
        /// GLiNER is chosen but its weights are missing: rules sort the mail meanwhile.
        case needsDownload
        case downloading(Double)
        case failed(String)
    }

    /// "GLiNER", "Rules", "OpenAI Decisions".
    public var classifier: String
    /// "Apple on-device", "qwen3.5-9b", "Anthropic", "no assistant model".
    public var summaries: String
    public var state: State

    /// Both models, for the hover and VoiceOver: "GLiNER · Built-in model".
    public var label: String { classifier + " · " + summaries }

    /// What the chip shows, on one line: the assistant model's plain name ("Built-in model", "Apple Intelligence").
    /// The sorting model is in the hover; the chip never wraps (beta test, 5 December 2026).
    public var shortLabel: String { summaries.prefix(1).uppercased() + summaries.dropFirst() }

    public var warning: String? {
        switch state {
        case .ready: nil
        case .needsDownload: "The sorting model is not downloaded yet. Rules sort your mail for now."
        case .downloading(let v): "Downloading GLiNER… \(Int((v * 100).rounded()))%"
        case .failed(let why): why
        }
    }

    public var offersDownload: Bool {
        switch state {
        case .needsDownload, .failed: true
        default: false
        }
    }

    /// The chip from the saved choices. `progress` is the running download; `error` the last failed one.
    public static func make(classifier setting: ClassifierSetting, glinerInstalled: Bool, summaries: ModelRouteSetting?,
                            summariesError: Bool = false, progress: Double? = nil, error: String? = nil) -> ModelChip {
        let c: String = switch setting.primary {
        case .gliner: glinerInstalled ? "GLiNER" : "Rules"
        case .rules: "Rules"
        default: setting.primary.title
        }
        let s: String
        if let r = summaries?.route {
            switch r.kind {
            case .appleOnDevice, .builtIn: s = r.onDeviceTitle ?? ""
            case .openAICompatible: s = r.model.isEmpty ? "local model" : r.model
            default: s = r.providerName
            }
        } else {
            s = "no assistant model"
        }
        let state: State
        if let progress { state = .downloading(progress) }
        else if setting.primary == .gliner && !glinerInstalled { state = error.map { .failed($0) } ?? .needsDownload }
        else { state = .ready }
        // An on-device model that is not there yet (put off, paused, downloading) is explained by Needs a hand; the chip
        // only names it, so it fits on one line and does not read as broken when the owner chose Download later.
        let onDevice: Bool = switch summaries?.route.kind {
        case .appleOnDevice?, .builtIn?: true
        default: false
        }
        return ModelChip(classifier: c, summaries: summariesError && !onDevice ? s + " (not available)" : s, state: state)
    }
}

extension ShellTab {
    /// For the View menu: "Brief", "Out there".
    public var menuTitle: String { title }
}
