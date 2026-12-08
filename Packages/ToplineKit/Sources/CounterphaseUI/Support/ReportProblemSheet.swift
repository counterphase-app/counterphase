// The Report a Problem sheet: what happened, a reply address, two switches that start off, "Show what's sent", the
// account it goes from, and Send (⌘↩). Short titles; the explanations are on hover.

import SwiftUI
import CounterphaseCore

public struct ReportProblemSheet: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Bindable var model: ReportProblemModel
    var close: () -> Void
    @FocusState private var textFocused: Bool

    public init(model: ReportProblemModel, close: @escaping () -> Void) { self.model = model; self.close = close }

    public var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            header
            switch model.phase {
            case .sent(let from): done("Sent. Thank you.", detail: "From \(from) to \(ProblemReport.address).")
            case .handedOff:
                done("Ready in your mail app. Thank you.",
                     detail: "Send it from there." + (model.includeCrash ? " The crash report is selected in the Finder: drag it into the message." : ""))
            case .uncertain(let why): done(why, detail: nil, warning: true)
            default: form
            }
        }
        .padding(20)
        .frame(width: 520)
        .background(p.background)
        .task { await model.start() }
        .onAppear { textFocused = true }
    }

    private var header: some View {
        HStack(spacing: 8) {
            Image(systemName: "exclamationmark.bubble").foregroundStyle(p.voice)
            Text("Report a Problem").font(.system(size: 16, weight: .semibold)).foregroundStyle(p.ink)
            Spacer(minLength: 0)
            Text("To \(ProblemReport.address)").font(.system(size: 12)).foregroundStyle(p.faint).lineLimit(1)
                .help("Reports are read by the person who makes \(Brand.name). Nothing goes to a server of ours.")
        }
    }

    @ViewBuilder private var form: some View {
        whatHappened
        GuidedField(label: "Your email for a reply", placeholder: "Optional", text: $model.replyTo)
            .help("Only so a reply can reach you. Leave it empty to stay anonymous apart from the sending address.")
            .disabled(model.phase != .editing)
        switches
        whatsSent
        if case .failed(let why) = model.phase {
            Text(why).font(.system(size: 12.5)).foregroundStyle(p.overdue).fixedSize(horizontal: false, vertical: true)
        }
        buttons
    }

    private var whatHappened: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("What were you doing, and what happened?").font(.system(size: 12, weight: .medium)).foregroundStyle(p.dim)
            Group {
                if staticRendering {
                    Text(model.text.isEmpty ? " " : model.text).foregroundStyle(p.ink)
                        .frame(maxWidth: .infinity, minHeight: 96, alignment: .topLeading)
                } else {
                    TextEditor(text: $model.text).scrollContentBackground(.hidden).frame(height: 96).focused($textFocused)
                }
            }
            .font(.system(size: 13.5))
            .padding(.horizontal, 8).padding(.vertical, 6)
            .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(p.card))
            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(textFocused ? p.voice.opacity(0.55) : p.line))
            .disabled(model.phase != .editing)
            .help("A few plain sentences are enough: what you clicked or typed, what you expected, what happened instead.")
        }
    }

    private var switches: some View {
        VStack(alignment: .leading, spacing: 8) {
            toggle("Include diagnostics", on: model.includeDiagnostics,
                   help: "Versions, your Mac's model, which areas are on (counts and account types) and recent problem lines from \(Brand.name)'s own logs, with every address, link, quoted text and long number removed. Off: only what you write goes.") {
                await model.setIncludeDiagnostics($0)
            }
            if let crash = model.crashFile {
                toggle("Attach the last crash report", on: model.includeCrash,
                       help: "\(Brand.name) quit unexpectedly on \(crash.date.formatted(date: .abbreviated, time: .shortened)). The report shows where in the code; your user name is removed from its paths.") {
                    await model.setIncludeCrash($0)
                }
            }
        }
        .disabled(model.phase != .editing)
    }

    private func toggle(_ title: String, on: Bool, help: String, set: @escaping (Bool) async -> Void) -> some View {
        HStack(spacing: 8) {
            GuidedSwitch(tint: p.voice, on: Binding(get: { on }, set: { v in Task { await set(v) } }))
            Text(title).font(.system(size: 13)).foregroundStyle(p.text)
        }
        .help(help)
        .accessibilityElement(children: .combine)
    }

    private var whatsSent: some View {
        DisclosureGroup(isExpanded: $model.showWhatsSent) {
            ScrollView {
                Text(model.preview).font(.system(size: 11.5, design: .monospaced)).foregroundStyle(p.text)
                    .textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading).padding(8)
            }
            .frame(maxHeight: 180)
            .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(p.card))
            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(p.line))
        } label: {
            HStack(spacing: 8) {
                Text("Show what's sent").font(.system(size: 12.5, weight: .medium)).foregroundStyle(p.dim)
                if model.gathering {
                    WorkingDots(tint: p.voice, size: 4)
                    Text("Gathering diagnostics…").font(.system(size: 11.5)).foregroundStyle(p.dim)
                }
            }
        }
        .help("The exact text that goes, word for word")
    }

    private var buttons: some View {
        HStack(spacing: 10) {
            from
            if let issues = ProblemReport.issues {
                Link("or open an issue on GitHub", destination: issues).font(.system(size: 12))
            }
            Spacer(minLength: 8)
            if case .failed = model.phase { QuietButton(title: "Edit") { model.editAgain() } }
            Button("Cancel", action: close).keyboardShortcut(.cancelAction)
            Button {
                Task { await model.send() }
            } label: {
                if model.phase == .sending { HStack(spacing: 6) { ProgressView().controlSize(.small); Text("Sending…") } }
                else { Text(model.sendingAccount == nil ? "Open in Mail…" : "Send") }
            }
            .keyboardShortcut(.return, modifiers: .command)
            .buttonStyle(.borderedProminent)
            .tint(p.voice)
            .disabled(!model.canSend)
            .help(sendHelp)
        }
    }

    /// The account it sends from, always in view; the mail app is the other route.
    @ViewBuilder private var from: some View {
        if model.accounts.isEmpty {
            Text("Opens your mail app").font(.system(size: 12)).foregroundStyle(p.dim).lineLimit(1)
                .help("No connected account can send from \(Brand.name), so your mail app opens with the report filled in. You send it from there.")
        } else {
            Picker("From", selection: $model.accountID) {
                ForEach(model.accounts) { a in Text(a.address).tag(Optional(a.id)) }
                Divider()
                Text("Your mail app").tag(String?.none)
            }
            .pickerStyle(.menu).fixedSize()
            .disabled(model.phase != .editing)
            .help("The account the report is sent from. Your mail app: it opens with the report filled in, and you send it.")
        }
    }

    private var sendHelp: String {
        if !model.hasText { return "Say what happened first" }
        if let a = model.sendingAccount { return "Send from \(a.address) to \(ProblemReport.address) (⌘↩)" }
        return "Open your mail app with the report filled in (⌘↩)"
    }

    private func done(_ line: String, detail: String?, warning: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Image(systemName: warning ? "exclamationmark.triangle.fill" : "checkmark.circle.fill").foregroundStyle(warning ? p.overdue : p.today)
                Text(line).font(.system(size: 13.5)).foregroundStyle(p.ink).fixedSize(horizontal: false, vertical: true)
            }
            if let detail { Text(detail).font(.system(size: 12.5)).foregroundStyle(p.dim).fixedSize(horizontal: false, vertical: true) }
            HStack { Spacer(); Button("Done", action: close).keyboardShortcut(.defaultAction) }
        }
    }
}

extension View {
    /// The report sheet, open while `model` is set.
    func reportProblemSheet(_ model: Binding<ReportProblemModel?>) -> some View {
        sheet(item: model) { m in
            ReportProblemSheet(model: m) { model.wrappedValue = nil }.counterphaseTheme()
        }
    }
}
