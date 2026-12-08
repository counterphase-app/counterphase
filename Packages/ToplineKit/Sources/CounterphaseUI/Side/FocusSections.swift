// The side panel's Focus timer and Sound sections (owner, 3 December 2026: moved from the Brief so they are there on
// every tab). Cards drawn for the panel's width (about 260–320 points): the timer's ring on the left with the time
// beside it and the controls under them; the sound's kind, volume and play in two short rows. Coral for focus, green
// for a break, violet for sound.
//
// Light: the timer's one-second redraw runs only while it runs and its section is open in the open panel; folded,
// hidden or closed, nothing here is in the window and only the timer's own clock (PomodoroModel) keeps time.

import SwiftUI
import AppKit

// MARK: - Focus timer

struct FocusTimerSection: View {
    @Environment(\.apPalette) private var p
    var extras: ExtrasModel
    var tools: FocusToolsModel

    var body: some View {
        let pomodoro = tools.pomodoro
        let tint = FocusTimerCard.tint(pomodoro.stretch, p)
        let folded = extras.isFolded(.focusTimer)
        VStack(alignment: .leading, spacing: 8) {
            ExtrasSectionHeader(section: .focusTimer, count: nil, tint: tint, folded: folded, toggle: { extras.toggleFold(.focusTimer) }) {
                // Folded while it runs: when it ends, without a ticking clock ("until 14:32").
                if folded, pomodoro.isUnderway {
                    SectionTag(text: pomodoro.until(at: pomodoro.now()) ?? "Paused", tint: tint, live: pomodoro.isRunning)
                }
            }
            if !folded {
                FocusTimerCard(model: pomodoro, tools: tools, hide: { extras.setShown(.focusTimer, false) })
            }
        }
    }
}

/// A small tag beside a folded section's title: "until 14:32", "Playing". Still; it never ticks.
struct SectionTag: View {
    var text: String
    var tint: Color
    var live = true

    var body: some View {
        HStack(spacing: 4) {
            Circle().fill(tint.opacity(live ? 1 : 0.4)).frame(width: 5, height: 5)
            Text(text).font(.system(size: 11, weight: .medium).monospacedDigit()).foregroundStyle(tint).lineLimit(1)
        }
        .padding(.horizontal, 7).padding(.vertical, 2)
        .background(Capsule().fill(tint.opacity(0.12)))
        .fixedSize()
    }
}

struct FocusTimerCard: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var model: PomodoroModel
    var tools: FocusToolsModel
    var hide: () -> Void
    /// A ring that spreads out from the dial and fades: small on start, wider when a stretch ends.
    @State private var halo: CGFloat = 1
    @State private var haloOpacity: Double = 0
    /// The dial's own little "breath" on start.
    @State private var dialScale: CGFloat = 1
    /// The card's warm wash for the few seconds after a stretch ends.
    @State private var glow = false

    static func tint(_ stretch: PomodoroModel.Stretch, _ p: APPalette) -> Color {
        stretch == .focus ? ChipHue.coral.color(p) : ChipHue.green.color(p)
    }

    private var tint: Color { Self.tint(model.stretch, p) }

    var body: some View {
        // A one-second redraw only while the clock runs; otherwise the card holds still.
        Group {
            if model.isRunning && !staticRendering {
                TimelineView(.periodic(from: .now, by: 1)) { ctx in card(ctx.date) }
            } else {
                card(model.now())
            }
        }
        .onChange(of: model.starts) { _, _ in started() }
        .onChange(of: model.finished?.at) { _, at in if at != nil { finished() } }
        .onAppear {
            // A stretch that ended while the section was folded or the panel closed: its moment has passed.
            if let f = model.finished, model.now().timeIntervalSince(f.at) > 8 { model.settle() }
        }
    }

    /// Start: the dial breathes in and a faint ring leaves it.
    private func started() {
        guard !reduceMotion, !staticRendering else { return }
        dialScale = 0.86
        withAnimation(.spring(response: 0.42, dampingFraction: 0.55)) { dialScale = 1 }
        ripple(to: 1.45, strength: 0.45, duration: 0.7)
    }

    /// End: two rings bloom out, the card glows for a moment and says so in words, then it all settles.
    private func finished() {
        withAnimation(.easeOut(duration: 0.3)) { glow = true }
        if !reduceMotion, !staticRendering {
            ripple(to: 1.9, strength: 0.7, duration: 1.1)
            Task { @MainActor in
                try? await Task.sleep(for: .milliseconds(450))
                ripple(to: 1.9, strength: 0.5, duration: 1.1)
            }
        }
        let at = model.finished?.at
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(8))
            guard model.finished?.at == at else { return }
            withAnimation(.easeInOut(duration: 0.6)) { glow = false; model.settle() }
        }
    }

    private func ripple(to scale: CGFloat, strength: Double, duration: Double) {
        halo = 1
        haloOpacity = strength
        withAnimation(.easeOut(duration: duration)) { halo = scale; haloOpacity = 0 }
    }

    private func card(_ date: Date) -> some View {
        let progress = model.progress(at: date)
        let done = model.doneToday(at: date)
        return VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 14) {
                dial(progress)
                VStack(alignment: .leading, spacing: 1) {
                    Text(model.label(at: date))
                        .font(.system(size: 28, weight: .medium, design: .rounded).monospacedDigit())
                        .foregroundStyle(model.isUnderway ? p.ink : p.dim)
                        .contentTransition(.numericText(countsDown: true))
                        .accessibilityLabel(Text(model.stretch.title + ", " + model.label(at: date) + " left"))
                    if let line = model.finishedLine {
                        Text(line).font(.system(size: 11.5, weight: .medium)).foregroundStyle(tint)
                            .lineLimit(2).fixedSize(horizontal: false, vertical: true)
                            .transition(.opacity)
                    } else {
                        Text(subtitle(done: done)).font(.system(size: 11.5)).foregroundStyle(p.dim).lineLimit(1)
                    }
                }
                .apHelp(model.help(at: date))
                Spacer(minLength: 0)
            }
            HStack(spacing: 6) {
                FocusPrimaryButton(symbol: model.isRunning ? "pause.fill" : "play.fill", title: primaryTitle, tint: tint,
                                   help: model.help(at: date)) { model.toggle() }
                if model.isUnderway || model.stretch == .rest {
                    FocusRoundButton(symbol: "arrow.counterclockwise", help: "Reset to a fresh focus") { model.reset() }
                }
                Spacer(minLength: 0)
                menu
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: APRadius.group, style: .continuous).fill(p.card))
        .overlay(RoundedRectangle(cornerRadius: APRadius.group, style: .continuous).fill(tint.opacity(glow ? 0.12 : (p.isDark ? 0.06 : 0.045)))
            .allowsHitTesting(false))
        .overlay(RoundedRectangle(cornerRadius: APRadius.group, style: .continuous).strokeBorder(tint.opacity(0.25), lineWidth: 1))
        .animation(reduceMotion ? nil : .easeOut(duration: 0.25), value: model.stretch)
        .accessibilityElement(children: .contain)
        .accessibilityValue(Text(model.finishedLine ?? ""))
    }

    private func dial(_ progress: Double) -> some View {
        ZStack {
            Circle().stroke(tint, lineWidth: 2)
                .scaleEffect(halo).opacity(haloOpacity)
            Circle().fill(tint.opacity(0.08))
            Circle().stroke(tint.opacity(0.18), lineWidth: 4.5)
            Circle().trim(from: 0, to: progress)
                .stroke(tint, style: StrokeStyle(lineWidth: 4.5, lineCap: .round))
                .rotationEffect(.degrees(-90))
                .animation(reduceMotion ? nil : .easeOut(duration: 0.5), value: progress)
            Image(systemName: model.finished != nil ? "checkmark"
                  : (model.stretch == .focus ? "brain.head.profile" : "cup.and.saucer.fill"))
                .font(.system(size: 17, weight: model.finished != nil ? .bold : .regular)).foregroundStyle(tint)
                .contentTransition(.symbolEffect(.replace))
                .symbolEffect(.bounce, options: .nonRepeating, value: model.starts)
        }
        .scaleEffect(dialScale)
        .frame(width: 58, height: 58)
        .accessibilityHidden(true)
    }

    private var primaryTitle: String {
        if model.isRunning { return "Pause" }
        if model.isUnderway { return "Carry on" }
        return model.stretch == .focus ? "Start" : "Start break"
    }

    private func subtitle(done: Int) -> String {
        let length = "\(model.stretch.title) · \(model.minutes(model.stretch)) min"
        guard done > 0 else { return length }
        return length + " · " + (done == 1 ? "1 done today" : "\(done) done today")
    }

    @ViewBuilder private var menu: some View {
        let label = Image(systemName: "ellipsis").font(.system(size: 12, weight: .semibold)).foregroundStyle(p.dim)
            .frame(width: 26, height: 26).contentShape(Rectangle())
        if staticRendering {
            label
        } else {
            Menu {
                Button(model.stretch == .focus ? "Skip to the break" : "Skip the break") { model.skip() }
                Divider()
                Picker("Focus", selection: Binding(get: { tools.preferences.focusMinutes },
                                                   set: { m in tools.update { $0.focusMinutes = m } })) {
                    ForEach(FocusToolPreferences.focusChoices, id: \.self) { Text("\($0) minutes").tag($0) }
                }
                Picker("Break", selection: Binding(get: { tools.preferences.breakMinutes },
                                                   set: { m in tools.update { $0.breakMinutes = m } })) {
                    ForEach(FocusToolPreferences.breakChoices, id: \.self) { Text("\($0) minutes").tag($0) }
                }
                Toggle("Chime at the end", isOn: Binding(get: { tools.preferences.chime },
                                                          set: { on in tools.update { $0.chime = on } }))
                Toggle("Minutes on the Dock icon", isOn: Binding(get: { tools.preferences.dockBadge },
                                                                  set: { on in tools.update { $0.dockBadge = on } }))
                Divider()
                Button("Hide Focus timer", action: hide)
            } label: { label }
            .menuStyle(.borderlessButton)
            .menuIndicator(.hidden)
            .fixedSize()
            .apHelp("Skip, lengths, the chime, the Dock badge")
            .accessibilityLabel(Text("Timer options"))
        }
    }
}

/// The card's main control: a filled capsule with a word ("Start", "Pause", "Carry on").
struct FocusPrimaryButton: View {
    @State private var hover = false
    var symbol: String
    var title: String
    var tint: Color
    var help: String
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 5) {
                Image(systemName: symbol).font(.system(size: 10.5, weight: .bold))
                    .contentTransition(.symbolEffect(.replace))
                Text(title).font(.system(size: 12.5, weight: .semibold)).lineLimit(1)
            }
            .foregroundStyle(Color.white)
            .padding(.horizontal, 13).frame(height: 28)
            .background(Capsule().fill(tint.opacity(hover ? 0.88 : 1)))
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .fixedSize()
        .onHover { hover = $0 }
        .apHelp(help)
        .accessibilityLabel(Text(title))
    }
}

/// A small round control: reset, play.
struct FocusRoundButton: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var symbol: String
    var tint: Color?
    var size: CGFloat = 28
    /// A tinted button drawn as a ring in its colour (Sound while paused) rather than filled.
    var outlined = false
    var help: String
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: tint == nil ? 11 : 12, weight: .semibold))
                .foregroundStyle(tint == nil ? p.dim : outlined ? (tint ?? p.dim) : Color.white)
                .contentTransition(.symbolEffect(.replace))
                .frame(width: size, height: size)
                .background(Circle().fill(outlined ? (hover ? (tint ?? p.dim).opacity(0.1) : p.card)
                                          : tint.map { $0.opacity(hover ? 0.88 : 1) } ?? (hover ? p.card2 : p.background)))
                .overlay(Circle().strokeBorder(tint == nil ? p.line : outlined ? (tint ?? p.dim) : Color.clear, lineWidth: tint != nil && outlined ? 1.5 : 1))
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .apHelp(help)
        .accessibilityLabel(Text(help))
    }
}

extension FocusRoundButton {
    init(symbol: String, help: String, action: @escaping () -> Void) {
        self.init(symbol: symbol, tint: nil, help: help, action: action)
    }
}

// MARK: - Sound

struct SoundSection: View {
    @Environment(\.apPalette) private var p
    var extras: ExtrasModel
    var session: AmbientSession

    var body: some View {
        let folded = extras.isFolded(.sound)
        VStack(alignment: .leading, spacing: 8) {
            ExtrasSectionHeader(section: .sound, count: nil, tint: p.agents, folded: folded, toggle: { extras.toggleFold(.sound) }) {
                if folded, session.isPlaying { SectionTag(text: session.chosen.label, tint: p.agents) }
            }
            if !folded {
                SoundCard(session: session, hide: { extras.setShown(.sound, false) })
            }
        }
    }
}

struct SoundCard: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var session: AmbientSession
    var hide: () -> Void

    var body: some View {
        let on = session.isPlaying
        let tint = p.agents
        HStack(spacing: 12) {
            Image(systemName: on ? "speaker.wave.2.fill" : "speaker.fill")
                .font(.system(size: 16)).foregroundStyle(tint)
                .contentTransition(.symbolEffect(.replace))
                .frame(width: 40, height: 40)
                .background(Circle().fill(tint.opacity(on ? 0.2 : 0.1)))
                .animation(.easeOut(duration: 0.2), value: on)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 5) {
                kindMenu
                HStack(spacing: 5) {
                    Image(systemName: "speaker.fill").font(.system(size: 8.5)).foregroundStyle(p.faint)
                    Slider(value: Binding(get: { session.volume }, set: { session.setVolume($0) }), in: 0...1)
                        .controlSize(.mini)
                        .tint(tint)
                        .accessibilityLabel(Text("Volume"))
                    Image(systemName: "speaker.wave.3.fill").font(.system(size: 8.5)).foregroundStyle(p.faint)
                }
                .apHelp("Volume")
            }
            // Outlined while paused, filled while playing (7 December 2026).
            FocusRoundButton(symbol: on ? "pause.fill" : "play.fill", tint: tint, size: 32, outlined: !on,
                             help: on ? "Pause" : "Play " + session.chosen.label.lowercased()) { session.toggle() }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: APRadius.group, style: .continuous).fill(p.card))
        .overlay(RoundedRectangle(cornerRadius: APRadius.group, style: .continuous).fill(tint.opacity(p.isDark ? 0.06 : 0.045)).allowsHitTesting(false))
        .overlay(RoundedRectangle(cornerRadius: APRadius.group, style: .continuous).strokeBorder(tint.opacity(on ? 0.35 : 0.22), lineWidth: 1))
        .apHelp("Made on this Mac as it plays. The same sound as focus reading: start it here and it carries on there, on every tab")
        .accessibilityElement(children: .contain)
    }

    @ViewBuilder private var kindMenu: some View {
        let label = HStack(spacing: 4) {
            Text(session.chosen.label).font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink).lineLimit(1)
            Image(systemName: "chevron.down").font(.system(size: 8, weight: .bold)).foregroundStyle(p.faint)
        }
        if staticRendering {
            label
        } else {
            Menu {
                ForEach(AmbientKind.allCases.filter { $0 != .off }, id: \.self) { k in
                    Button { session.choose(k) } label: {
                        if k == session.chosen { Label(k.label, systemImage: "checkmark") } else { Text(k.label) }
                    }
                }
                Divider()
                Button("Hide Sound", action: hide)
            } label: { label }
            .menuStyle(.borderlessButton)
            .menuIndicator(.hidden)
            .fixedSize()
            .apHelp("Choose the sound")
            .accessibilityLabel(Text("Sound: " + session.chosen.label))
        }
    }
}
