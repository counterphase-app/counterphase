// R4 Personal agents: rows and cards shared by the Brief and the Agents tab. An agent item reads like any Counterphase
// row (title, gist, why-here, pills) with an agent chip; explanations sit on hover. Pills never wrap.

import SwiftUI
import CounterphaseCore
import CounterphaseStore

enum PersonalText {
    /// "Due 14:00", "Due tomorrow 09:00", "Due Fri 4 Dec".
    static func due(_ d: Date, now: Date, calendar: Calendar) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.calendar = calendar
        f.timeZone = calendar.timeZone
        let endOfDay = calendar.component(.hour, from: d) == 23 && calendar.component(.minute, from: d) == 59
        if calendar.isDate(d, inSameDayAs: now) {
            if endOfDay { return "Due today" }
            f.dateFormat = "HH:mm"
            return (d < now ? "Was due " : "Due ") + f.string(from: d)
        }
        if let tomorrow = calendar.date(byAdding: .day, value: 1, to: now), calendar.isDate(d, inSameDayAs: tomorrow) {
            f.dateFormat = "HH:mm"
            return endOfDay ? "Due tomorrow" : "Due tomorrow " + f.string(from: d)
        }
        f.dateFormat = "EEE d MMM"
        return (d < now ? "Was due " : "Due ") + f.string(from: d)
    }
}

/// The agent's name as a small chip, in the agents colour.
struct AgentChip: View {
    var name: String
    var body: some View { CategoryChip(name, hue: .violet).help("Reported by \(name), one of your personal agents") }
}

/// Paragraphs, lists, headings, bold, code, web links and local file links.
struct PostBodyView: View {
    @Environment(\.apPalette) private var p
    var blocks: [AgentPostBody.Block]
    /// 13.5 in cards; 14 for an answer read in full.
    var size: CGFloat = 13.5
    var open: (URL) -> Void
    @State private var fileNotice: String? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: size > 13.5 ? 9 : 6) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { i, b in
                switch b {
                case .paragraph(let runs): line(runs)
                case .heading(let runs):
                    line(runs, weight: .semibold, color: p.ink).padding(.top, i == 0 ? 0 : 4)
                case .code(let text):
                    ScrollView(.horizontal, showsIndicators: false) {
                        Text(text).font(.system(size: size - 1.5, design: .monospaced)).foregroundStyle(p.ink)
                            .fixedSize(horizontal: true, vertical: true)
                            .padding(.horizontal, 10).padding(.vertical, 8)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).fill(p.card2))
                case .bullets(let list):
                    ForEach(Array(list.enumerated()), id: \.offset) { _, runs in
                        if runs.count == 1, case .localFile(let label, let path, let isImage) = runs[0] {
                            HStack(alignment: .center, spacing: 6) {
                                Text("•").foregroundStyle(p.faint)
                                LocalAgentFileCard(label: label, path: path, isImage: isImage, inlineOnly: true)
                            }
                        } else {
                            HStack(alignment: .firstTextBaseline, spacing: 6) { Text("•").foregroundStyle(p.faint); line(runs) }
                        }
                    }
                case .numbered(let list):
                    ForEach(Array(list.enumerated()), id: \.offset) { n, runs in
                        HStack(alignment: .firstTextBaseline, spacing: 6) { Text("\(n + 1).").foregroundStyle(p.faint).monospacedDigit(); line(runs) }
                    }
                case .localFile(let label, let path, let isImage):
                    LocalAgentFileCard(label: label, path: path, isImage: isImage, inlineOnly: false)
                }
            }
            if let notice = fileNotice {
                HStack(spacing: 5) {
                    Image(systemName: "folder")
                        .font(.system(size: 10.5, weight: .medium))
                    Text(notice)
                        .font(.system(size: 11.5, weight: .medium))
                }
                .foregroundStyle(p.agents)
                .padding(.horizontal, 8).padding(.vertical, 4)
                .background(RoundedRectangle(cornerRadius: 6, style: .continuous).fill(p.agents.opacity(0.08)))
                .transition(.opacity)
            }
        }
        .environment(\.openURL, OpenURLAction { url in
            if url.isFileURL {
                openLocalFile(url)
                return .handled
            }
            open(url)
            return .handled
        })
    }

    private func openLocalFile(_ url: URL) {
        let path = url.path
        guard path.hasPrefix("/"), !path.contains("..") else { return }
        if LocalAgentFileSafety.canOpenDirectly(url), NSWorkspace.shared.open(url) { return }
        NSWorkspace.shared.activateFileViewerSelecting([url])
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(path, forType: .string)
        let name = url.lastPathComponent
        fileNotice = "Revealed \(name) in Finder · Path copied"
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(2.6))
            if fileNotice?.contains(name) == true { fileNotice = nil }
        }
    }

    private func line(_ runs: [AgentPostBody.Inline], weight: Font.Weight = .regular, color: Color? = nil) -> some View {
        var s = AttributedString()
        for r in runs {
            switch r {
            case .text(let t): s += AttributedString(t)
            case .bold(let t):
                var a = AttributedString(t)
                a.font = .system(size: size, weight: .semibold)
                s += a
            case .code(let t):
                var a = AttributedString(t)
                a.font = .system(size: size - 1, design: .monospaced)
                a.backgroundColor = p.card2
                s += a
            case .link(let t, let url, let domain):
                var a = AttributedString(t)
                a.link = url
                a.foregroundColor = p.agents
                s += a
                var d = AttributedString(" (\(domain))")
                d.foregroundColor = p.faint
                s += d
            case .localFile(let label, let path, let isImage):
                let name = (path as NSString).lastPathComponent
                var a = AttributedString("\(isImage ? "🖼 " : "📄 ")\(label)")
                a.font = .system(size: size - 0.5, weight: .medium)
                a.foregroundColor = p.agents
                a.link = URL(fileURLWithPath: path)
                s += a
                if label != name {
                    var fn = AttributedString(" (\(name))")
                    fn.font = .system(size: size - 1.5, design: .monospaced)
                    fn.foregroundColor = p.faint
                    s += fn
                }
            }
        }
        return Text(s).font(.system(size: size, weight: weight)).foregroundStyle(color ?? p.text).fixedSize(horizontal: false, vertical: true)
    }
}

/// Guardrail for local file links in agent output: never launches executables, apps, bundles, installers or scripts
/// via `NSWorkspace.shared.open`; reveals them safely in Finder instead.
enum LocalAgentFileSafety {
    private static let blockedExtensions: Set<String> = [
        "command", "tool", "terminal", "workflow", "pkg", "mpkg", "dmg", "app", "scpt", "scptd", "applescript",
        "jar", "sh", "bash", "zsh", "csh", "fish", "py", "rb", "pl", "js", "mjs", "cjs", "ts", "php", "osascript",
        "action", "inetloc", "webloc", "fileloc", "url", "prefpane", "qlgenerator", "kext", "plugin", "bundle",
        "xpc", "dylib", "so", "exe", "bat", "cmd", "vbs", "ps1", "msi",
    ]

    static func canOpenDirectly(_ url: URL) -> Bool {
        guard url.isFileURL else { return false }
        let path = url.path
        guard path.hasPrefix("/"), !path.contains("..") else { return false }
        let resolved = url.standardizedFileURL.resolvingSymlinksInPath()
        let ext = resolved.pathExtension.lowercased()
        let rawExt = url.pathExtension.lowercased()
        if blockedExtensions.contains(ext) || blockedExtensions.contains(rawExt) { return false }
        let values = try? resolved.resourceValues(forKeys: [.isApplicationKey, .isPackageKey, .isExecutableKey, .isDirectoryKey])
        if values?.isApplication == true || values?.isPackage == true { return false }
        let isDir = values?.isDirectory == true
        if !isDir && (values?.isExecutable == true || FileManager.default.isExecutableFile(atPath: resolved.path)) {
            return false
        }
        return true
    }

    static func openOrReveal(_ url: URL) {
        if canOpenDirectly(url), NSWorkspace.shared.open(url) { return }
        NSWorkspace.shared.activateFileViewerSelecting([url])
    }
}

/// Renders a local image (inline preview when readable inside granted folders) or a clean file pill with Open / Copy path.
private struct LocalAgentFileCard: View {
    @Environment(\.apPalette) private var p
    var label: String
    var path: String
    var isImage: Bool
    var inlineOnly: Bool

    @State private var copied = false

    private var filename: String { (path as NSString).lastPathComponent }
    private var fileURL: URL { URL(fileURLWithPath: path) }
    private var readable: Bool { FileManager.default.isReadableFile(atPath: path) }
    private var canOpen: Bool { readable && LocalAgentFileSafety.canOpenDirectly(fileURL) }
    private var loadedImage: NSImage? {
        guard isImage, !inlineOnly, canOpen else { return nil }
        return NSImage(contentsOfFile: path)
    }

    var body: some View {
        if let nsImage = loadedImage {
            VStack(alignment: .leading, spacing: 6) {
                Image(nsImage: nsImage)
                    .resizable()
                    .scaledToFit()
                    .frame(maxWidth: 460, maxHeight: 260, alignment: .leading)
                    .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(p.line, lineWidth: 1))
                    .onTapGesture { LocalAgentFileSafety.openOrReveal(fileURL) }
                filePill
            }
            .padding(.vertical, 2)
        } else {
            filePill
        }
    }

    private var filePill: some View {
        HStack(spacing: 6) {
            Image(systemName: isImage ? "photo" : "doc.text")
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(p.agents)
            Text(label)
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(p.ink)
                .lineLimit(1)
            if label != filename {
                Text(filename)
                    .font(.system(size: 10.5, design: .monospaced))
                    .foregroundStyle(p.faint)
                    .lineLimit(1)
            }
            if canOpen {
                Button("Open") {
                    LocalAgentFileSafety.openOrReveal(fileURL)
                }
                .buttonStyle(.plain)
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(p.agents)
            } else {
                Button("Reveal") {
                    NSWorkspace.shared.activateFileViewerSelecting([fileURL])
                }
                .buttonStyle(.plain)
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(p.agents)
            }
            Button(copied ? "Copied" : "Copy path") {
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(path, forType: .string)
                copied = true
                Task {
                    try? await Task.sleep(for: .seconds(1.8))
                    copied = false
                }
            }
            .buttonStyle(.plain)
            .font(.system(size: 11, weight: .medium))
            .foregroundStyle(copied ? p.today : p.dim)
        }
        .padding(.horizontal, 9).padding(.vertical, 5)
        .background(RoundedRectangle(cornerRadius: 7, style: .continuous).fill(p.card2))
        .overlay(RoundedRectangle(cornerRadius: 7, style: .continuous).strokeBorder(p.line, lineWidth: 1))
        .apHelp(path)
    }
}

/// One agent item: chip, title, gist, why-here, then Open source · Dismiss · Mute series, and the thumbs (Useful, Not useful).
struct PersonalEntryRow: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var entry: PersonalEntry
    var now: Date
    var calendar: Calendar
    var model: PersonalAgentsModel
    var showAgent = true
    var openAgent: ((String) -> Void)? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 7) {
                if showAgent { AgentChip(name: entry.agentName) }
                if let from = entry.item?.from, !from.isEmpty {
                    Text(from).font(APType.meta).foregroundStyle(p.dim).lineLimit(1)
                }
                if let signal = entry.signal { NoiseChip(reason: signal) }
                if entry.changed { CategoryChip("Updated", hue: .blue).help("Changed since the last edition") }
                if entry.mailID != nil {
                    CategoryChip("Also in your inbox", hue: .teal).help("Counterphase holds this mail; opening it goes to the mail")
                }
                Spacer(minLength: 0)
                if let due = entry.due {
                    Text(PersonalText.due(due, now: now, calendar: calendar)).font(APType.chip).foregroundStyle(due < now ? p.overdue : p.today)
                        .lineLimit(1).fixedSize()
                } else if let ts = entry.ts {
                    Text(AgeText.short(ts, now: now)).font(APType.time).foregroundStyle(p.faint).lineLimit(1).fixedSize()
                }
            }
            HStack(spacing: 6) {
                Text(entry.title).font(APType.row).foregroundStyle(p.ink).lineLimit(entry.replied ? 3 : 2)
                if model.writingLines.contains(entry.agent + ":" + entry.postID) { WorkingDots().help("Writing a short line for it…") }
            }
            if let gist = entry.gist, !gist.isEmpty {
                Text(gist).font(APType.snippet).foregroundStyle(entry.replied ? p.ink : p.text).lineLimit(entry.replied ? 3 : 2)
            }
            Text(entry.why).font(.system(size: 12)).foregroundStyle(p.voice).lineLimit(1)
                .help("Why this is here. Agent text is shown as reported, not checked.")
            ActionBar(items: pills, extras: FeedbackMenu.never(entry.ruleSubject, anchor: "agent:" + entry.id, center: model.taught),
                      thumbs: thumbs, compact: true).padding(.top, 4)
                .opacity(hover ? 1 : 0.85)
            FeedbackBarSlot(anchor: "agent:" + entry.id)
        }
        .padding(.vertical, 10).padding(.horizontal, 14)
        .rowSurface(RowShape(kind: .solo), selected: false, palette: p)
        .onHover { hover = $0 }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text("\(entry.agentName): \(entry.title). \(entry.why)"))
    }

    private var pills: [PillSpec] {
        var out: [PillSpec] = []
        let suggestOpen = ["read", "pay", "reply"].contains(entry.item?.suggest ?? "")
        if entry.mailID != nil {
            out.append(PillSpec("Open mail", icon: .mail, primary: suggestOpen ? p.agents : nil) { model.open(entry) })
        } else if let domain = entry.domain {
            out.append(PillSpec("Open \(domain)", icon: .open, primary: suggestOpen ? p.agents : nil) { model.open(entry) })
        } else if let openAgent {
            out.append(PillSpec("Open", icon: .open, help: "Open \(entry.agentName) in Agents") { openAgent(entry.agentName) })
        }
        out.append(PillSpec("Dismiss", symbol: "xmark", help: "Take it off the list") { model.dismiss(entry) })
        if !entry.series.hasPrefix("post:") {
            out.append(ActionCommand.mute.spec("Mute series", key: .some(nil), help: "Stop showing this series from the agent") {
                model.muteSeries(agent: entry.agent, series: entry.series)
            })
        }
        return out
    }

    /// Useful and Not useful, as the thumbs at the end of the row (filled once rated).
    private var thumbs: ActionThumbs? {
        if model.taught != nil {
            // More and Less on this update, at once; the bar offers the series, the agent and the kind.
            let marked: FeedbackDirection? = entry.verdict == "useful" ? .up : entry.verdict == "not_useful" ? .down : nil
            return FeedbackMenu.thumbs(entry.ruleSubject, anchor: "agent:" + entry.id, center: model.taught, marked: marked)
                .map { t in var t = t; t.give = { [model, entry] d in model.give(d == .up ? .more : .less, on: entry) }; return t }
        }
        guard entry.item != nil else { return nil }
        let marked: FeedbackDirection? = entry.verdict == "useful" ? .up : entry.verdict == "not_useful" ? .down : nil
        return ActionThumbs(marked: marked, upLabel: "Useful", downLabel: "Not useful", upHelp: "Useful: more like this",
                            downHelp: "Not useful: fewer like this", upKey: nil, downKey: nil) { [model, entry] d in
            model.rate(entry, useful: d == .up)
        }
    }
}

/// A question: title, body, the options as pills (the suggested one first), Dismiss.
struct PersonalQuestionCard: View {
    @Environment(\.apPalette) private var p
    var question: PersonalQuestion
    var model: PersonalAgentsModel
    var now: Date
    var openAgent: ((String) -> Void)? = nil
    /// Agent questions (4 December 2026): answered on the Agents page, never from the Brief, and choosing never sends.
    var openTab: (() -> Void)? = nil

    var body: some View {
        ContentCard {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 7) {
                    AgentChip(name: question.agentName)
                    Text("Asks you").font(APType.chip).foregroundStyle(p.agents)
                        .help(question.signal ?? "Needs you: asks you to decide")
                    Spacer(minLength: 0)
                    Text(AgeText.short(question.ts, now: now)).font(APType.time).foregroundStyle(p.faint).fixedSize()
                }
                Text(question.title).font(APType.subject).foregroundStyle(p.ink).fixedSize(horizontal: false, vertical: true)
                if let body = question.body {
                    PostBodyView(blocks: AgentPostBody.parse(body), open: { model.openURL($0) })
                }
                Text(question.options.map { "\($0.label) [\($0.id)]" }.joined(separator: " · ")).font(APType.row).foregroundStyle(p.dim).lineLimit(2)
                AdaptivePillRow([PillSpec("Answer") { openTab?() }, PillSpec("Dismiss") { model.dismiss(question: question) }])
                    .padding(.top, 2)
                    .help("Answer on the Agents page: choose, then Send. Your answer goes to \(question.agentName) through counterphase-out.")
            }
        }
    }
}

/// "Morning messages · 4 · 2 need a reply", expanding to its items.
struct PersonalDigestRow: View {
    @Environment(\.apPalette) private var p
    var digest: PersonalDigest
    var model: PersonalAgentsModel
    var now: Date
    var openAgent: ((String) -> Void)? = nil

    var body: some View {
        let open = model.expanded.contains(digest.id)
        VStack(alignment: .leading, spacing: 8) {
            Button { model.toggle(digest.id) } label: {
                HStack(spacing: 10) {
                    Image(systemName: open ? "chevron.down" : "chevron.right")
                        .font(.system(size: 11, weight: .semibold)).foregroundStyle(p.dim)
                        .frame(width: 26, height: 26)
                        .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(p.agents.opacity(0.14)))
                    AgentChip(name: digest.agentName)
                    Text(digest.line).font(.system(size: 14, weight: .semibold)).foregroundStyle(p.text).lineLimit(1)
                    Spacer(minLength: 0)
                    Text(AgeText.short(digest.ts, now: now)).font(APType.time).foregroundStyle(p.faint).fixedSize()
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help("Items from \(digest.agentName)'s \(digest.seriesName.lowercased()) that Counterphase kept after its own filters")
            .accessibilityLabel(Text("\(digest.line). \(open ? "Collapse" : "Expand")"))
            if open {
                VStack(spacing: 6) {
                    ForEach(digest.entries) { e in
                        PersonalEntryRow(entry: e, now: now, calendar: model.calendar, model: model, showAgent: false, openAgent: openAgent)
                    }
                }
                .padding(.leading, 36)
            }
        }
    }
}

// MARK: - Agents tab

struct PersonalAgentCard: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: PersonalAgentsModel
    var agent: PersonalAgent
    /// Its questions shown elsewhere on the page (an email agent's, open or answered): not "Nothing posted yet".
    var asked = false
    @State private var postLimit = 50

    var body: some View {
        let now = model.now()
        let series = model.series(of: agent.id)
        let oneOffs = model.pagePosts(of: agent.id)
        let held = model.heldToday(agent.id)
        let quiet = model.quiet(of: agent.id)
        ContentCard {
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 10) {
                    AgentAvatar(spec: .plain(key: AgentConnections.key(agent.name), name: agent.name, reach: .email), size: 30)
                    Text(agent.name).font(.system(size: 14, weight: .semibold)).foregroundStyle(p.ink)
                    if held > 0 {
                        CategoryChip("\(held) over the limit", hue: .amber)
                            .help("Over the daily limit of \(agent.dailyBudget) posts; kept but not shown. \(agent.name) can see this in its receipts.")
                    }
                    Spacer(minLength: 0)
                    if let last = model.lastPost(of: agent.id) {
                        Text("Last post " + AgeText.short(last.imported, now: now)).font(APType.time).foregroundStyle(p.faint).fixedSize()
                    }
                }
                if series.isEmpty && oneOffs.isEmpty && quiet.isEmpty && !asked {
                    Text(model.lastPost(of: agent.id) == nil ? "Nothing posted yet." : "All caught up.").font(.system(size: 12.5)).foregroundStyle(p.faint)
                }
                ForEach(series) { s in seriesRow(s, now: now) }
                if !quiet.isEmpty { quietUpdates(quiet, now: now) }
                if !oneOffs.isEmpty {
                    let id = agent.id + ":recent"
                    let open = series.isEmpty || model.expanded.contains(id)
                    if !series.isEmpty {
                        Button { model.toggle(id) } label: {
                            HStack(spacing: 8) {
                                Image(systemName: open ? "chevron.down" : "chevron.right")
                                    .font(.system(size: 10, weight: .semibold)).foregroundStyle(p.dim).frame(width: 12)
                                Text("Other posts").font(.system(size: 13, weight: .semibold)).foregroundStyle(p.text)
                                Text("\(oneOffs.count)").font(.system(size: 12.5)).foregroundStyle(p.faint)
                                Spacer(minLength: 0)
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                    if open {
                        ForEach(oneOffs.prefix(postLimit)) { post in postPage(post, now: now) }
                        if oneOffs.count > postLimit {
                            Button("Show \(oneOffs.count - postLimit) more") { postLimit += 50 }.buttonStyle(.plain)
                                .font(.system(size: 12, weight: .medium)).foregroundStyle(p.agents)
                        }
                    }
                }
            }
        }
    }

    /// "Quiet updates (N)": posts noise cancellation held, collapsed; each with its reason on hover and thumbs to teach.
    @ViewBuilder
    private func quietUpdates(_ list: [QuietUpdate], now: Date) -> some View {
        let id = agent.id + ":quiet"
        let open = model.expanded.contains(id)
        VStack(alignment: .leading, spacing: 6) {
            Button { model.toggle(id) } label: {
                HStack(spacing: 8) {
                    Image(systemName: open ? "chevron.down" : "chevron.right")
                        .font(.system(size: 10, weight: .semibold)).foregroundStyle(p.dim).frame(width: 12)
                    Text("Quiet updates").font(.system(size: 13, weight: .semibold)).foregroundStyle(p.text)
                    Text("\(list.count)").font(.system(size: 12.5)).foregroundStyle(p.faint)
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help("Progress, check-ins and notes from \(agent.name) that need nothing from you. Kept here, not in the Brief.")
            .accessibilityLabel(Text("Quiet updates, \(list.count). \(open ? "Collapse" : "Expand")"))
            if open {
                VStack(spacing: 4) {
                    ForEach(list.prefix(12)) { q in QuietUpdateRow(update: q, now: now, model: model) }
                }
                .padding(.leading, 18)
            }
        }
    }

    @ViewBuilder
    private func seriesRow(_ s: PersonalAgentsModel.SeriesRow, now: Date) -> some View {
        let open = model.expanded.contains(s.id)
        VStack(alignment: .leading, spacing: 6) {
            Button { model.toggle(s.id) } label: {
                HStack(spacing: 8) {
                    Image(systemName: open ? "chevron.down" : "chevron.right")
                        .font(.system(size: 10, weight: .semibold)).foregroundStyle(p.dim).frame(width: 12)
                    Text(s.name).font(.system(size: 13, weight: .semibold)).foregroundStyle(s.muted ? p.faint : p.text)
                    if s.muted { CategoryChip("Muted", hue: .grey) }
                    if let late = s.late {
                        Text(late).font(APType.chip).foregroundStyle(p.overdue).lineLimit(1)
                            .help("Checked after the expected time plus 30 minutes, with the folder readable")
                    } else if let last = s.last {
                        Text("Last edition " + AgeText.short(last.ts, now: now)).font(.system(size: 12.5)).foregroundStyle(p.faint).lineLimit(1)
                    }
                    if let next = s.next { Text("· " + next).font(.system(size: 12.5)).foregroundStyle(p.faint).lineLimit(1) }
                    if s.held > 0 { Text("· \(s.held) held").font(.system(size: 12.5)).foregroundStyle(p.faint).lineLimit(1).fixedSize() }
                    if s.rated > 0 {
                        Text("· \(s.useful) of \(s.rated) useful").font(.system(size: 12.5)).foregroundStyle(p.faint).lineLimit(1).fixedSize()
                    }
                    Spacer(minLength: 0)
                    if s.muted {
                        QuietButton(title: "Unmute") { model.unmuteSeries(agent: s.agent, series: s.series) }
                    }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if open, let last = s.last { postPage(last, now: now).padding(.leading, 18) }
        }
    }

    /// The post page: its title, body and items as rows (merged items say so).
    @ViewBuilder
    private func postPage(_ post: StoredAgentPost, now: Date) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            if let p0 = post.post {
                HStack(spacing: 7) {
                    Text(p0.title).font(.system(size: 13.5, weight: .semibold)).foregroundStyle(post.dismissed ? p.dim : p.ink).lineLimit(2)
                    Spacer(minLength: 0)
                    if post.dismissed {
                        Text("Dismissed").font(APType.chip).foregroundStyle(p.faint).fixedSize()
                            .help("Taken off the Brief. It stays here, in \(agent.name)'s history.")
                    }
                    Text(AgeText.short(post.ts, now: now)).font(APType.time).foregroundStyle(p.faint).fixedSize()
                }
                if let body = p0.body { PostBodyView(blocks: AgentPostBody.parse(body), open: { model.openURL($0) }) }
                ForEach(model.entries(of: post)) { e in
                    PersonalEntryRow(entry: e, now: now, calendar: model.calendar, model: model, showAgent: false)
                }
                if (p0.items ?? []).isEmpty, p0.kind != .question, !post.dismissed {
                    AdaptivePillRow([PillSpec("Dismiss") {
                        model.dismiss(PersonalAdmission.entry(post, post: p0, item: nil, agentName: agent.name, stored: nil, mail: [:]))
                    }], compact: true)
                }
            }
        }
    }
}

/// The noise verdict as a small chip: "Needs you", "Done", "Alert"; the full reason on hover.
struct NoiseChip: View {
    var reason: String

    var body: some View {
        let label = reason.split(separator: ":").first.map(String.init) ?? reason
        CategoryChip(label, hue: label == "Alert" ? .amber : (label == "Done" || label == "Replied") ? .teal : label == "Priority" ? .blue : .violet).help(reason)
    }
}

/// One held post: title, age, the reason on hover, thumbs ("Show these" / "Keep quiet").
struct QuietUpdateRow: View {
    @Environment(\.apPalette) private var p
    var update: QuietUpdate
    var now: Date
    var model: PersonalAgentsModel

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            row
            FeedbackBarSlot(anchor: "agentquiet:" + update.postID)
        }
    }

    private var row: some View {
        HStack(spacing: 8) {
            Text(update.title).font(.system(size: 13)).foregroundStyle(p.dim).lineLimit(1)
            Spacer(minLength: 6)
            Text(AgeText.short(update.ts, now: now)).font(APType.time).foregroundStyle(p.faint).fixedSize()
            ActionBar(items: [], thumbs: ActionThumbs(marked: nil, upLabel: "More: show " + update.kind.title.lowercased() + " like this",
                                                      downLabel: "Less: keep " + update.kind.title.lowercased() + " like this quiet",
                                                      upHelp: "Show these: \(update.kind.title.lowercased()) like this belong in the Brief",
                                                      downHelp: "Keep quiet: right to hold this", upKey: nil, downKey: nil) { [model, update] d in
                if model.taught != nil { model.give(d == .up ? .more : .less, onQuiet: update) } else { model.teach(update, show: d == .up) }
            }, compact: true)
            .fixedSize()
        }
        .padding(.vertical, 5).padding(.horizontal, 10)
        .help(update.reason)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text("\(update.title). \(update.reason)"))
    }
}

// MARK: - Brief

/// Your agents in the Brief: questions with their options, then one row per brief series that kept items.
struct BriefPersonalPanel: View {
    @Environment(\.apPalette) private var p
    var model: PersonalAgentsModel
    var brief: PersonalBrief
    var title: String
    var showHeader: Bool
    var now: Date
    var selectedID: String? = nil
    var onSelect: ((String) -> Void)? = nil
    var openAgent: ((String) -> Void)? = nil
    var openTab: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if showHeader {
                let n = brief.questions.count
                SectionHeader(icon: .agents, title: title,
                              subtitle: n == 0 ? "What your personal agents reported, after Counterphase's filters"
                                  : n == 1 ? "One agent asks you something" : "\(n) agents ask you something",
                              tint: p.agents, link: "Agents", onLink: openTab)
            }
            ForEach(brief.questions.prefix(PersonalBrief.cap)) { q in
                selectable(q.id, agentName: q.agentName) {
                    PersonalQuestionCard(question: q, model: model, now: now, openTab: { openAgent?(q.agentName) ?? openTab() })
                }
            }
            ForEach(brief.digests.prefix(PersonalBrief.cap)) { d in
                let postIDs = d.entries.map(\.postID)
                let openDigest: (String) -> Void = { name in
                    model.markSeenOnBrief(postIDs: postIDs)
                    if let openAgent { openAgent(name) } else { openTab() }
                }
                selectable(d.id, agentName: d.agentName, onOpen: { openDigest(d.agentName) }) {
                    PersonalDigestRow(digest: d, model: model, now: now, openAgent: openDigest)
                }
            }
            ForEach(brief.done.prefix(PersonalBrief.cap)) { e in
                let openEntry: (String) -> Void = { name in
                    model.markSeenOnBrief(postIDs: [e.postID])
                    if let openAgent { openAgent(name) } else { openTab() }
                }
                selectable(e.id, agentName: e.agentName, onOpen: { openEntry(e.agentName) }) {
                    PersonalEntryRow(entry: e, now: now, calendar: model.calendar, model: model, openAgent: openEntry)
                }
            }
        }
    }

    @ViewBuilder
    private func selectable<V: View>(_ rawID: String, agentName: String, onOpen: (() -> Void)? = nil, @ViewBuilder content: () -> V) -> some View {
        let key = BriefModel.personalAgentID(rawID)
        let selected = selectedID == key
        content()
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(selected ? p.agents.opacity(0.75) : Color.clear, lineWidth: 1.5))
            .id(key)
            .contentShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            // Single tap only: a count-2 recogniser would delay every first click while it waits.
            // First click selects; a click on the already-selected card opens the agent.
            .onTapGesture {
                if selected {
                    if let onOpen { onOpen() } else if let openAgent { openAgent(agentName) } else { openTab() }
                } else {
                    onSelect?(key)
                }
            }
    }
}
