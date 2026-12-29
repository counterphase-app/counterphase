// The focus reader's top bar: leave, the subject, then the clock, the sound and the type, and the actions. The bar
// never wraps: the subject gives way first, then the action bar gives way in its fixed order (`ActionBar`, house
// rule: pills never wrap). The clock, sound and type controls keep their size.

import SwiftUI
import CounterphaseCore

struct FocusBar: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Environment(\.knowledgeActions) private var knowledge
    @Environment(\.taskApps) private var taskApps
    @Bindable var model: FocusReaderModel
    var dismiss: () -> Void
    @State private var soundOpen = false
    @State private var typeOpen = false
    @State private var width: CGFloat = 0

    /// Narrower than this, the subject goes so the controls keep their room; wider, it keeps at least `subjectMin`.
    static let subjectFrom: CGFloat = 820
    static let subjectMin: CGFloat = 120

    var body: some View {
        HStack(spacing: 10) {
            Button(action: dismiss) {
                Image(systemName: "xmark").font(.system(size: 11, weight: .semibold)).foregroundStyle(p.dim)
                    .frame(width: 28, height: 28)
                    .apGlass(in: Circle(), interactive: true)
            }
            .buttonStyle(.plain)
            .keyboardShortcut(.cancelAction)
            .apHelp("Leave focus reading (esc)")
            .accessibilityLabel("Leave focus reading")

            HStack(spacing: 7) {
                WaveMark(bars: p.faint, slash: p.voice).frame(width: 14, height: 14)
                Text("Focus").font(.system(size: 13, weight: .semibold)).foregroundStyle(p.voice).lineLimit(1).fixedSize()
            }
            // The subject keeps a readable stretch on a wide bar and goes on a narrow one, never a lone "…".
            if width >= Self.subjectFrom {
                Text(model.item.subject).font(.system(size: 12.5)).foregroundStyle(p.faint).lineLimit(1).truncationMode(.tail)
                    .frame(minWidth: Self.subjectMin, maxWidth: 360, alignment: .leading)
                    .help(model.item.subject)
            }
            Spacer(minLength: 8)
            controls.layoutPriority(1)
        }
        .padding(.horizontal, 16)
        .frame(height: 52)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
    }

    /// The bar's own verb (Load images, while pictures are held back), then Counterphase's: Summarise, Highlights,
    /// Hand to agent and the task app's "Add to …", from the shared commands (`ActionCommand`).
    var bar: (items: [PillSpec], counterphase: [PillSpec]) {
        var items: [PillSpec] = []
        if model.hasBlockedImages {
            items.append(PillSpec("Load images", symbol: "photo", help: "Images in this mail live on the sender’s server. Loading them lets the sender see that you opened it. For this reading only") {
                model.allowImages()
            })
        }
        let subject = KnowledgeSubject.focus(model.item)
        var cp = CounterphaseVerbs.specs(subject, knowledge: knowledge, taskApps: taskApps)
        let highlights = ActionCommand.highlights.spec(model.highlights.isEmpty ? nil : "Highlights \(model.highlights.count)",
                                                       primary: model.drawerOpen ? FocusType.highlightHue : nil) {
            model.drawerOpen.toggle()
        }
        cp.insert(highlights, at: cp.first?.title == ActionCommand.summarise.title ? 1 : 0)
        return (items, cp)
    }

    /// The bar's controls float as chrome: glass on macOS 26, blended as one group.
    private var controls: some View {
        APGlassGroup(spacing: 10) {
            HStack(spacing: 10) {
                timerControl.fixedSize()
                soundControl.fixedSize()
                typeControl.fixedSize()
                let bar = bar
                ActionBar(items: bar.items, counterphase: bar.counterphase, spacing: 10, leadMayFold: true)
            }
        }
        .environment(\.apPillGlass, true)
    }

    private var timerControl: some View {
        let running = model.timer.isRunning
        let finished = model.timer.phase == .finished
        return HStack(spacing: 6) {
            Button { model.toggleTimer() } label: {
                Image(systemName: running ? "pause.fill" : finished ? "arrow.counterclockwise" : "play.fill")
                    .font(.system(size: 10, weight: .bold)).foregroundStyle(p.today)
                    .frame(width: 22, height: 22)
                    .background(Circle().fill(p.today.opacity(0.16)))
            }
            .buttonStyle(.plain)
            .apHelp(running ? "Pause the timer (T)" : "Start the timer (T)")
            .accessibilityLabel(running ? "Pause the timer" : "Start the timer")
            if let progress = model.timer.progress(at: model.now) {
                ZStack {
                    Circle().stroke(p.line, lineWidth: 2.5)
                    Circle().trim(from: 0, to: progress).stroke(p.today, style: StrokeStyle(lineWidth: 2.5, lineCap: .round))
                        .rotationEffect(.degrees(-90))
                }
                .frame(width: 14, height: 14)
            }
            Text(model.timer.label(at: model.now)).font(.system(size: 13, weight: .medium).monospacedDigit()).foregroundStyle(p.ink)
                .frame(minWidth: 40, alignment: .leading)
            if staticRendering {
                Text(model.preferences.sessionMinutes == 0 ? "count up" : "\(model.preferences.sessionMinutes) min")
                    .font(.system(size: 12)).foregroundStyle(p.dim)
            } else {
            Menu {
                Picker("Timer", selection: $model.preferences.sessionMinutes) {
                    Text("Count up").tag(0)
                    ForEach(FocusTimer.Mode.sessions, id: \.self) { Text("\($0) minute session").tag($0) }
                }
                .pickerStyle(.inline)
                Divider()
                Button("Reset") { model.resetTimer() }
            } label: {
                Text(model.preferences.sessionMinutes == 0 ? "count up" : "\(model.preferences.sessionMinutes) min")
                    .font(.system(size: 12)).foregroundStyle(p.dim)
            }
            .menuStyle(.borderlessButton)
            .menuIndicator(.visible)
            .fixedSize()
            }
        }
        .padding(.leading, 4).padding(.trailing, 10).padding(.vertical, 3)
        .apGlass(in: Capsule(), fill: p.card2)
    }

    private var soundControl: some View {
        let on = model.preferences.ambient != .off
        return Button { soundOpen.toggle() } label: {
            HStack(spacing: 6) {
                Image(systemName: on ? "speaker.wave.2.fill" : "speaker.slash").font(.system(size: 12))
                    .foregroundStyle(on ? p.agents : p.dim)
                Text(on ? model.preferences.ambient.label : "Sound").font(APType.pill).foregroundStyle(p.text)
                    .lineLimit(1).fixedSize()
            }
            .padding(.horizontal, 11).padding(.vertical, 4)
            .apGlass(in: Capsule(), interactive: true, fill: on ? p.agents.opacity(0.14) : p.card2, stroke: on ? p.agents.opacity(0.4) : p.line)
        }
        .buttonStyle(.plain)
        .apHelp("Ambient sound, made on this Mac")
        .popover(isPresented: $soundOpen, arrowEdge: .bottom) {
            VStack(alignment: .leading, spacing: 10) {
                Text("Ambient sound").font(.system(size: 13, weight: .semibold))
                Picker("Sound", selection: $model.preferences.ambient) {
                    ForEach(AmbientKind.allCases, id: \.self) { Text($0.label).tag($0) }
                }
                .pickerStyle(.radioGroup)
                .labelsHidden()
                HStack(spacing: 8) {
                    Image(systemName: "speaker.fill").font(.system(size: 10)).foregroundStyle(.secondary)
                    Slider(value: $model.preferences.volume, in: 0...1)
                    Image(systemName: "speaker.wave.3.fill").font(.system(size: 10)).foregroundStyle(.secondary)
                }
                .disabled(model.preferences.ambient == .off)
                Text("Generated on this Mac as it plays. It fades out when you leave.")
                    .font(.system(size: 11)).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
            .padding(14)
            .frame(width: 240)
        }
    }

    private var typeControl: some View {
        Button { typeOpen.toggle() } label: {
            Text("Aa").font(.system(size: 13, weight: .semibold, design: model.preferences.serif ? .serif : .default))
                .foregroundStyle(p.text)
                .padding(.horizontal, 11).padding(.vertical, 4)
                .apGlass(in: Capsule(), interactive: true, fill: p.card2)
        }
        .buttonStyle(.plain)
        .apHelp("Text size and typeface (+ and −)")
        .popover(isPresented: $typeOpen, arrowEdge: .bottom) {
            VStack(alignment: .leading, spacing: 12) {
                Picker("Typeface", selection: $model.preferences.serif) {
                    Text("Serif").tag(true)
                    Text("Sans").tag(false)
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                HStack(spacing: 8) {
                    Text("A").font(.system(size: 11))
                    Slider(value: $model.preferences.fontSize, in: FocusPreferences.sizes, step: 1)
                    Text("A").font(.system(size: 17))
                }
            }
            .padding(14)
            .frame(width: 220)
        }
    }
}
