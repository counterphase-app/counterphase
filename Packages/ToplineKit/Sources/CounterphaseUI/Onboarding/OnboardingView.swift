// The onboarding window: one step at a time, five coloured dots at the top, the step's choices as cards, and
// Back / Continue at the bottom. Each step has its own colour; violet is Counterphase speaking. The steps
// themselves are in OnboardingSteps.swift (welcome, model), OnboardingSetupSteps.swift (connect, ready) and
// OnboardingInterests.swift (interests).

import SwiftUI
import AppKit
import CounterphaseMail
import CounterphaseModels

public struct OnboardingView: View {
    @Environment(\.apPalette) private var p
    @Bindable var flow: OnboardingFlow

    /// The size the window opens at; every step fits it without scrolling.
    public static let defaultSize = CGSize(width: 880, height: 720)
    static let minimumSize = CGSize(width: 800, height: 660)

    public init(flow: OnboardingFlow) { self.flow = flow }

    func tint(_ step: OnboardingStep) -> Color {
        switch step {
        case .welcome, .ready: p.voice
        case .connect: p.mail
        case .interests: p.world
        case .models, .agents: p.agents
        }
    }

    public var body: some View {
        VStack(spacing: 0) {
            header
            GuidedScroll {
                VStack(alignment: .leading, spacing: 16) {
                    stepBody
                }
                .padding(.horizontal, 40).padding(.top, 6).padding(.bottom, 20)
                .frame(maxWidth: 800)
                .frame(maxWidth: .infinity)
            }
            footer
        }
        .background(p.background)
        .frame(minWidth: Self.minimumSize.width, idealWidth: Self.defaultSize.width,
               minHeight: Self.minimumSize.height, idealHeight: Self.defaultSize.height)
    }

    // MARK: Frame

    private var header: some View {
        HStack(spacing: 10) {
            WaveMark(bars: p.voice, slash: p.voice).frame(width: 22, height: 22)
            Text("Counterphase").font(.system(size: 15, weight: .semibold)).foregroundStyle(p.ink).lineLimit(1).fixedSize()
            BetaBadge()
            if flow.isReplay {
                StatusPill(text: "Replay", color: p.mail)
                    .help("A replay over your own setup. Nothing is saved until you finish; closing it saves nothing.")
            }
            Spacer()
            HStack(spacing: 6) {
                ForEach(flow.steps, id: \.self) { s in
                    let done = s.rawValue < flow.step.rawValue, now = s == flow.step
                    Capsule().fill(now || done ? tint(s) : p.line)
                        .frame(width: now ? 22 : 8, height: 8)
                        .opacity(done ? 0.55 : 1)
                        .help(s.title)
                        .accessibilityLabel(Text(s.title + (now ? ", current step" : done ? ", done" : "")))
                }
            }
            Spacer()
            Text("Step \(flow.index + 1) of \(flow.steps.count)").font(.system(size: 12)).foregroundStyle(p.faint).lineLimit(1).fixedSize()
            if flow.isReplay {
                QuietButton(title: "Close") { flow.cancel() }.help("Close the replay without saving anything")
            }
        }
        .padding(.horizontal, 24).padding(.vertical, 16)
    }

    private var footer: some View {
        HStack(spacing: 14) {
            if flow.index > 0 && !(flow.step == .ready && !flow.isReplay) {
                QuietButton(title: "Back") { flow.back() }.keyboardShortcut(.cancelAction)
            }
            if flow.step == .connect && flow.accounts.isEmpty {
                QuietButton(title: "Later") { Task { await flow.skipAccounts() } }
                    .help("The Brief shows Reminders and Calendar. Add mail in Settings → Accounts.")
            }
            if flow.step == .interests {
                QuietButton(title: "Skip") { Task { await flow.skipInterests() } }
                    .help(InterestsStep.skipHelp)
            }
            Spacer(minLength: 8)
            if let e = flow.error { footnote(e, p.overdue) }
            else if let h = flow.hint { footnote(h, p.faint) }
            if flow.offersDownloadLater {
                QuietButton(title: "Download later") { Task { await flow.downloadLater() } }
                    .help("Simple rules sort your mail until then. Download in Settings → AI & Usage.")
            }
            if flow.step == .ready && !flow.canContinue {
                QuietButton(title: "Open the Brief now", color: p.voice) { flow.finishNow() }
            }
            if flow.offersRecommended {
                QuietButton(title: "Use recommended", color: tint(flow.step)) { Task { await flow.useRecommended() } }
                    .help("Put this step back to the recommended choices and move on")
            }
            PrimaryButton(title: flow.primaryTitle, tint: tint(flow.step), enabled: flow.canContinue) { Task { await flow.primary() } }
                .keyboardShortcut(returnContinues ? .defaultAction : nil)
                .fixedSize()
        }
        .padding(.horizontal, 24).padding(.vertical, 14)
        .background(p.card.opacity(p.isDark ? 0.6 : 0.9))
        .overlay(alignment: .top) { Rectangle().fill(p.line).frame(height: 1) }
    }

    /// Return presses Continue, except while a keyword is being typed on Interests: there it adds the keyword.
    private var returnContinues: Bool {
        !(flow.step == .interests && !flow.interests.typed.trimmingCharacters(in: .whitespaces).isEmpty)
    }

    /// The reason beside the buttons: one or two lines, never pushing the buttons off their line.
    private func footnote(_ text: String, _ color: Color) -> some View {
        Text(text).font(.system(size: 12.5)).foregroundStyle(color)
            .multilineTextAlignment(.trailing).lineLimit(2).fixedSize(horizontal: false, vertical: true)
            .layoutPriority(-1)
    }

    @ViewBuilder private var stepBody: some View {
        switch flow.step {
        case .welcome: WelcomeStep(tint: tint(.welcome))
        case .connect: ConnectStep(flow: flow, tint: tint(.connect))
        case .interests: InterestsStep(flow: flow, tint: tint(.interests))
        case .models: ModelsStep(flow: flow, tint: tint(.models))
        case .agents: AgentsStep(flow: flow, tint: tint(.agents))
        case .ready: ReadyStep(flow: flow, tint: tint(.ready))
        }
    }
}
