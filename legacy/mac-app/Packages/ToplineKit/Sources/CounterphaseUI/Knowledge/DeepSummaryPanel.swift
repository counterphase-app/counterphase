// R4 Summary panel: beside the Mail reader, Out there, or over the right of focus reading (same place as the
// highlights drawer). Order: your note, topics and keywords, summary, key points, section by section, source.
// Explanations live in hover help; titles stay short; pills never wrap.

import SwiftUI
import CounterphaseCore
import CounterphaseModels

public struct DeepSummaryPanel: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Environment(\.openSettingsPane) private var openSettingsPane
    @Environment(\.podcastPlayer) private var podcast
    @Bindable var model: DeepSummaryModel

    /// Hides the panel. The header shows the same panel button as the title bar, because Focus reading covers the
    /// title-bar strip (Marc, 3 December 2026: "we need a way to close the summary pane"). S still toggles it.
    var hide: (() -> Void)?

    /// The shell sets the width (`SummaryColumn`: the user drags it, 320–640 pt, 360 by default).
    public init(model: DeepSummaryModel, hide: (() -> Void)? = nil) { self.model = model; self.hide = hide }

    public var body: some View {
        VStack(spacing: 0) {
            header
            Rectangle().fill(p.line).frame(height: 1)
            if staticRendering { content; Spacer(minLength: 0) } else { ScrollView { content } }
            footer
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(p.card2)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Summary")
    }

    // MARK: Header

    private var header: some View {
        HStack(spacing: 8) {
            WaveMark(bars: p.faint, slash: p.voice).frame(width: 14, height: 14)
            Text("Summary").font(.system(size: 14, weight: .semibold)).foregroundStyle(p.voice)
            Spacer(minLength: 6)
            if let name = model.model {
                Text(name).font(.system(size: 11, weight: .medium)).foregroundStyle(p.dim).lineLimit(1).truncationMode(.middle)
                    .padding(.horizontal, 8).padding(.vertical, 2)
                    .background(Capsule().fill(p.card))
                    .overlay(Capsule().strokeBorder(p.line))
                    .frame(maxWidth: 150)
                    .fixedSize(horizontal: false, vertical: true)
                    .help(model.cached ? "Written earlier by \(name); kept on this Mac." : "Written by \(name).")
            }
            if let hide {
                PanelCloseButton(help: "Close the Summary (S)", action: hide)
            }
        }
        .padding(.horizontal, 14)
        .frame(height: 48)
    }

    // MARK: Content

    private var content: some View {
        VStack(alignment: .leading, spacing: 18) {
            source
            noteField
            switch model.phase {
            case .working(let progress): working(progress)
            case .failed(let message), .unavailable(let message): notice(message)
            case .idle, .ready: EmptyView()
            }
            if let s = model.summary, !s.refused { summary(s) }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var source: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(model.subject.title).font(.system(size: 14, weight: .semibold)).foregroundStyle(p.ink)
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 6) {
                Text([model.subject.sourceLine, HighlightExport.longDay(model.subject.date, .current)].filter { !$0.isEmpty }
                        .joined(separator: " · "))
                    .lineLimit(1).truncationMode(.tail)
                if let url = model.subject.url, let host = url.host(percentEncoded: false) {
                    Link(destination: url) { Text(host + " ↗").lineLimit(1) }
                        .help("Opens the original in your browser")
                }
            }
            .font(.system(size: 12)).foregroundStyle(p.dim)
            // A link-only item whose article could not be read: said once, plainly.
            if let line = model.textNote {
                Text(line).font(.system(size: 12)).foregroundStyle(p.dim)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private var noteField: some View {
        VStack(alignment: .leading, spacing: 6) {
            label("Your note", help: "Your own words, kept on this Mac and saved first in the note. Saved as you type.")
            ZStack(alignment: .topLeading) {
                if model.note.isEmpty {
                    Text("What you think, why it matters to you…").font(.system(size: 13)).foregroundStyle(p.faint)
                        .padding(.horizontal, 5).padding(.vertical, 8)
                        .allowsHitTesting(false)
                }
                if staticRendering {
                    Text(model.note).font(.system(size: 13)).foregroundStyle(p.text).padding(.horizontal, 5).padding(.vertical, 8)
                } else {
                    TextEditor(text: $model.note)
                        .font(.system(size: 13))
                        .scrollContentBackground(.hidden)
                        .padding(.vertical, 4)
                        .accessibilityLabel("Your note")
                }
            }
            .frame(minHeight: 64, alignment: .topLeading)
            .fixedSize(horizontal: false, vertical: true)
            .padding(4)
            .background(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).fill(p.card))
            .overlay(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).strokeBorder(p.line))
        }
    }

    private func working(_ progress: DeepSummaryProgress) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            ProgressView(value: max(0.05, progress.fraction)).tint(p.voice)
            HStack(spacing: 6) {
                Text(progress.label).font(.system(size: 12)).foregroundStyle(p.dim)
                WorkingPhraseLine(leading: "· ")
                Spacer()
                if !staticRendering { Button("Stop") { model.cancel() }.buttonStyle(.link).font(.system(size: 12)) }
            }
        }
    }

    private func notice(_ text: String) -> some View {
        Text(text).font(.system(size: 12.5)).foregroundStyle(p.dim).fixedSize(horizontal: false, vertical: true)
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).fill(p.card))
    }

    @ViewBuilder private func summary(_ s: DeepSummary) -> some View {
        if !s.topics.isEmpty || !s.keywords.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                label("Topics", help: "Themes first, then the names and terms the piece turns on.")
                FlowRow(spacing: 5) {
                    ForEach(s.topics, id: \.self) { chip($0, strong: true) }
                    ForEach(s.keywords, id: \.self) { chip($0, strong: false) }
                }
            }
        }
        if !s.executive.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                label("In short", help: "Two to four sentences: who writes, what about, and why it matters.")
                summaryText(s.executive).font(.system(size: 13.5)).foregroundStyle(p.ink).lineSpacing(3)
                    .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
            }
        }
        if !s.keyPoints.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                label("Key points", help: "Arguments, facts and numbers worth remembering. Each was checked against the text.")
                ForEach(Array(s.keyPoints.enumerated()), id: \.offset) { _, point in
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Circle().fill(p.voice).frame(width: 5, height: 5).offset(y: -2)
                        summaryText(point).font(.system(size: 13)).foregroundStyle(p.text).lineSpacing(2)
                            .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                    }
                }
            }
        }
        if !s.sections.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                label("Section by section", help: "Follows the piece's own headings when it has them.")
                ForEach(Array(s.sections.enumerated()), id: \.offset) { _, sec in
                    VStack(alignment: .leading, spacing: 3) {
                        summaryText(sec.heading).font(.system(size: 12.5, weight: .semibold)).foregroundStyle(p.ink)
                            .fixedSize(horizontal: false, vertical: true)
                        summaryText(sec.summary).font(.system(size: 12.5)).foregroundStyle(p.text).lineSpacing(2)
                            .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                    }
                    .padding(.leading, 10)
                    .overlay(alignment: .leading) { RoundedRectangle(cornerRadius: 1).fill(p.voice.opacity(0.35)).frame(width: 2) }
                }
            }
        }
        if !model.highlights.isEmpty {
            Text("\(model.highlights.count) highlight\(model.highlights.count == 1 ? "" : "s") from focus reading go with it.")
                .font(.system(size: 11.5)).foregroundStyle(p.faint)
        }
        promptHint
        if s.chunks > 1 || s.dropped > 0 {
            Text([s.chunks > 1 ? "Read in \(s.chunks) parts" : "", s.dropped > 0 ? "\(s.dropped) unchecked detail\(s.dropped == 1 ? "" : "s") left out" : ""]
                    .filter { !$0.isEmpty }.joined(separator: " · "))
                .font(.system(size: 11.5)).foregroundStyle(p.faint)
                .help("Long pieces are read part by part so smaller models on this Mac can follow. Details the text does not contain are dropped.")
        }
    }

    /// Under the summary: a quiet way to the prompt in Settings → Knowledge.
    @ViewBuilder private var promptHint: some View {
        if let openSettingsPane {
            Button { openSettingsPane(.knowledge) } label: {
                HStack(spacing: 6) {
                    WaveMark(bars: p.faint, slash: p.voice, cut: false).frame(width: 12, height: 12)
                    Text("Change how summaries are written").font(.system(size: 11.5)).foregroundStyle(p.dim)
                }
            }
            .buttonStyle(.plain)
            .help("Opens Settings → Accounts, where you can read the summary prompt and write your own. Regenerate to use it.")
        }
    }

    private func label(_ text: String, help: String) -> some View {
        Text(text.uppercased()).font(.system(size: 10.5, weight: .semibold)).tracking(0.6).foregroundStyle(p.faint)
            .help(help)
    }

    private func chip(_ text: String, strong: Bool) -> some View {
        Text(text).font(.system(size: 11.5, weight: strong ? .semibold : .regular)).lineLimit(1).fixedSize()
            .foregroundStyle(strong ? p.voice : p.text)
            .padding(.horizontal, 8).padding(.vertical, 3)
            .background(Capsule().fill(strong ? p.voice.opacity(0.12) : p.card))
            .overlay(Capsule().strokeBorder(strong ? p.voice.opacity(0.3) : p.line))
    }

    // MARK: Footer

    private var footer: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                PillButton(model.saveTitle, primary: p.voice) { Task { await model.saveToKnowledge() } }
                    .fixedSize()
                    .disabled(model.isSaving || (model.summary == nil && model.note.isEmpty))
                    .help(saveHelp)
                    .accessibilityLabel(model.saveIsCurrent ? model.saveTitle.replacingOccurrences(of: " ✓", with: "") : model.saveTitle)
                    .animation(.easeOut(duration: 0.15), value: model.saveTitle)
                if model.showsHandOver {
                    PillButton("Hand to agent") { model.handOver() }
                        .fixedSize()
                        .help("Pass this item, the summary and your note to an agent. You see exactly what goes (⇧A).")
                }
                Spacer(minLength: 0)
                if !staticRendering { moreMenu }
            }
            savedLine
            if model.subject.canSummarise, !model.subject.autoSaveKey.isEmpty {
                Toggle(isOn: Binding(get: { model.autoSave || model.autoSaveFromFile }, set: { model.autoSave = $0 })) {
                    Text("Save automatically from \(model.subject.autoSaveLabel)").font(.system(size: 12)).foregroundStyle(p.dim)
                        .lineLimit(1).truncationMode(.tail)
                }
                .toggleStyle(.switch).controlSize(.mini)
                .disabled(model.autoSaveFromFile)
                .help(model.autoSaveFromFile ? "Set in counterphase.toml ([knowledge] auto_save_senders)."
                      : "Saves each new summary from this sender to your knowledge folder, once.")
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .overlay(alignment: .top) { Rectangle().fill(p.line).frame(height: 1) }
    }

    private var saveHelp: String {
        if model.saveIsCurrent { return "Saved. Change your note or regenerate the summary to update the same note." }
        if model.savedNote != nil { return "Brings the same note up to date with the summary and your note. No second copy." }
        return model.folderName.map { "The summary and your note as a Markdown note in \($0). Saving again updates it." }
            ?? "The summary and your note as a Markdown note; you choose where the first time."
    }

    /// Right under the button: "✓ Saved to Obsidian › notes · Open in Obsidian · Show in Finder", or what went wrong
    /// and how to fix it, in plain words.
    @ViewBuilder private var savedLine: some View {
        if let status = model.status {
            let failed = model.folderProblem != nil
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline, spacing: 5) {
                    Image(systemName: failed ? "exclamationmark.circle" : "checkmark.circle.fill")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(failed ? p.overdue : p.voice)
                    Text(status).foregroundStyle(failed ? p.text : p.dim)
                        .lineLimit(2).truncationMode(.middle).fixedSize(horizontal: false, vertical: true)
                        .help(model.lastSaved?.path ?? status)
                }
                if model.folderProblem != nil || model.lastSaved != nil { HStack(spacing: 5) {
                    if let problem = model.folderProblem {
                        Button(problem.action) { Task { await model.fixFolder() } }.buttonStyle(.link).fixedSize()
                    } else if model.lastSaved != nil {
                        if model.obsidianLink != nil {
                            Button("Open in Obsidian") { model.openInObsidian() }.buttonStyle(.link).fixedSize()
                                .help("Opens the note in Obsidian")
                            Text("·").foregroundStyle(p.faint)
                        }
                        Button("Show in Finder") { model.revealSaved() }.buttonStyle(.link).fixedSize()
                            .help("Shows the note in its folder")
                    }
                }
                .padding(.leading, 16) }
            }
            .font(.system(size: 12))
            .transition(.opacity)
            .accessibilityElement(children: .contain)
        }
    }

    private var moreMenu: some View {
        Menu {
            Button("Export to Markdown…") { model.saveAs() }
            Button("Copy as Markdown") { model.copyMarkdown() }
            Divider()
            Button("Regenerate") { model.generate(force: true) }.disabled(model.isWorking)
        } label: {
            Image(systemName: "ellipsis").font(.system(size: 12, weight: .semibold)).foregroundStyle(p.dim)
                .frame(width: 30, height: 24).background(Capsule().fill(p.card))
        }
        .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize()
        .help("Export to Markdown, copy, or write the summary again")
        .accessibilityLabel("More")
    }

    /// Renders summary text with clickable `[MM:SS]` / `[H:MM:SS]` timestamp links when a podcast player is active.
    private func summaryText(_ raw: String) -> some View {
        let attributed = ItemAskAnswerText.attributed(raw, link: p.voice, linkTimestamps: podcast != nil)
        return Text(attributed)
            .environment(\.openURL, OpenURLAction { url in
                if url.scheme == "counterphase-seek", let sec = url.host.flatMap(Double.init), let podcast {
                    podcast.seek(to: sec)
                    return .handled
                }
                return SafeOpen.action(url, provenance: .untrusted)
            })
    }
}

/// A clear dismiss for a side panel's header: an ✕ with the word "Close", lit on hover. Not the window's panel icon,
/// which reads as "show or hide a sidebar" (Marc, 3 December 2026: the panel icon was not a clear dismiss).
struct PanelCloseButton: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var help: String
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 4) {
                Image(systemName: "xmark").font(.system(size: 10, weight: .bold))
                Text("Close").font(.system(size: 12, weight: .medium))
            }
            .foregroundStyle(hover ? p.ink : p.dim)
            .padding(.horizontal, 8).frame(height: 22)
            .background(Capsule().fill(hover ? p.card : .clear))
            .overlay(Capsule().strokeBorder(p.line))
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .fixedSize()
        .onHover { hover = $0 }
        .help(help)
        .accessibilityLabel(Text(help))
    }
}
