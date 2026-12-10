// Import podcasts…: the guided sheet from Settings → Feeds & Podcasts and Feeds → Podcasts. Three steps: pick the app
// you listen in, follow its two or three steps (a file, or pasted links), then tick the shows to follow. Shows already
// in Feeds are marked and left alone; shows without a public feed say why. Following a show allows its feed's site,
// as Add does in the finder.

import AppKit
import CounterphaseCore
import SwiftUI
import UniformTypeIdentifiers

@MainActor @Observable
public final class PodcastImportModel: Identifiable {
    public enum Stage: Equatable {
        case choose
        case source(PodcastImportApp)
        case reading
        case resolving(done: Int, total: Int)
        case preview
        case finished(String)
    }

    public let id = UUID()
    public private(set) var stage: Stage = .choose
    public private(set) var app: PodcastImportApp?
    public var pasted = ""
    public private(set) var problem: String?
    public private(set) var rows: [PodcastImportRow] = []
    public var selected: Set<String> = []

    @ObservationIgnored let resolver: PodcastImportResolver
    /// `FeedAddress.identity` of every followed feed.
    @ObservationIgnored let followed: @MainActor () -> Set<String>
    /// Follows the rows off the main thread (`PodcastImportRow.followInBackground`); returns how many were added.
    @ObservationIgnored let add: @MainActor ([PodcastImportRow]) async -> Int
    /// The ticked shows are being followed.
    public private(set) var importing = false
    @ObservationIgnored private var work: Task<Void, Never>?

    public init(resolver: PodcastImportResolver, followed: @escaping @MainActor () -> Set<String>,
                add: @escaping @MainActor ([PodcastImportRow]) async -> Int) {
        self.resolver = resolver; self.followed = followed; self.add = add
    }

    // MARK: Steps

    public func choose(_ app: PodcastImportApp) {
        self.app = app
        problem = nil
        pasted = ""
        stage = .source(app)
    }

    public func back() {
        work?.cancel()
        problem = nil
        switch stage {
        case .preview, .resolving, .reading, .finished: if let app { stage = .source(app) } else { stage = .choose }
        default: app = nil; stage = .choose
        }
    }

    public func cancel() { work?.cancel() }

    /// A file the reader chose for the current app (read off the main actor; Apple's library is copied first).
    public func load(fileAt url: URL) {
        guard let app else { return }
        problem = nil
        stage = .reading
        work = Task { [weak self] in
            let result = await Task.detached(priority: .userInitiated) { () -> Result<[PodcastImportShow], Error> in
                let scoped = url.startAccessingSecurityScopedResource()
                defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                return Result { try Self.read(url, for: app) }
            }.value
            guard let self, !Task.isCancelled else { return }
            switch result {
            case .success(let shows): await self.review(shows)
            case .failure(let error): self.fail((error as? PodcastImportError)?.description ?? "That file could not be read.")
            }
        }
    }

    nonisolated static func read(_ url: URL, for app: PodcastImportApp) throws -> [PodcastImportShow] {
        switch app {
        case .apple: return try ApplePodcastsLibrary.read(url)
        case .spotify: return try SpotifyLibrary.parse(try Data(contentsOf: url))
        default:
            let data = try Data(contentsOf: url)
            do { return try PodcastOPML.parse(data) } catch PodcastImportError.notOPML {
                // A plain list of addresses saved as text works too.
                let list = PodcastPasted.parse(String(decoding: data, as: UTF8.self), names: false)
                guard !list.isEmpty else { throw PodcastImportError.notOPML }
                return list
            }
        }
    }

    /// The paste field's lines.
    public func loadPasted() {
        let shows = PodcastPasted.parse(pasted)
        guard !shows.isEmpty else { fail("Nothing to import there. Paste one show link, feed address or name per line."); return }
        problem = nil
        work = Task { [weak self] in await self?.review(shows) }
    }

    /// Looks up the shows without a feed (with progress), then shows the checklist. New shows start ticked.
    public func review(_ shows: [PodcastImportShow]) async {
        var list = shows
        let total = PodcastImportResolver.pending(shows)
        if total > 0 {
            stage = .resolving(done: 0, total: total)
            list = await resolver.resolve(shows, fromSpotify: app == .spotify) { done, total in
                await MainActor.run { [weak self] in
                    if case .resolving = self?.stage { self?.stage = .resolving(done: done, total: total) }
                }
            }
            if Task.isCancelled { return }
        }
        rows = PodcastImportPreview.rows(list, followed: followed())
        guard !rows.isEmpty else { fail(PodcastImportError.empty.description); return }
        selected = Set(rows.filter(\.isNew).map(\.id))
        stage = .preview
    }

    private func fail(_ text: String) {
        problem = text
        if let app { stage = .source(app) } else { stage = .choose }
    }

    // MARK: The checklist

    public var selectable: [PodcastImportRow] { rows.filter(\.isNew) }
    public var allSelected: Bool { !selectable.isEmpty && selectable.allSatisfy { selected.contains($0.id) } }

    public func toggle(_ row: PodcastImportRow) {
        guard row.isNew else { return }
        if selected.contains(row.id) { selected.remove(row.id) } else { selected.insert(row.id) }
    }

    public func setAll(_ on: Bool) { selected = on ? Set(selectable.map(\.id)) : [] }

    public var summary: String { PodcastImportPreview.summary(rows) }

    /// Follows the ticked shows. The write runs off the main thread, so hundreds of shows never stall the app.
    public func importSelected() async {
        let chosen = rows.filter { $0.isNew && selected.contains($0.id) }
        guard !chosen.isEmpty, !importing else { return }
        importing = true
        let n = await add(chosen)
        importing = false
        stage = .finished(n == 0 ? "Nothing was added." : "Following \(n) \(n == 1 ? "show" : "shows"). Their latest episodes arrive in Feeds → Podcasts in a moment.")
    }
}

// MARK: - The sheet

struct PodcastImportSheet: View {
    @Environment(\.apPalette) private var p
    @Environment(\.dismiss) private var dismiss
    @Bindable var model: PodcastImportModel
    var tint: Color

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            header
            Group {
                switch model.stage {
                case .choose: chooser
                case .source(let app): source(app)
                case .reading: busy("Reading…")
                case .resolving(let done, let total):
                    busy("Finding public feeds in Apple's podcast directory… \(done) of \(total)")
                case .preview: checklist
                case .finished(let text): GuidedNote(text)
                }
            }
            .frame(maxHeight: .infinity, alignment: .top)
            footer
        }
        .padding(20)
        .frame(width: 560, height: 540)
        .background(p.background)
        .onDisappear { model.cancel() }
    }

    private var header: some View {
        HStack(spacing: 8) {
            if model.stage != .choose, !isFinished {
                Button { model.back() } label: { Image(systemName: "chevron.left").font(.system(size: 12, weight: .semibold)) }
                    .buttonStyle(.plain).foregroundStyle(tint).help("Back")
            }
            Text(model.app.map { "Import from \($0.title)" } ?? "Import podcasts")
                .font(.system(size: 17, weight: .semibold)).foregroundStyle(p.ink)
            InfoHover(text: "Your shows come over as feeds Counterphase follows. Nothing is followed until you tick and confirm. Files are read on this Mac; only show names or links without a feed are looked up in Apple's podcast directory.")
            Spacer(minLength: 0)
        }
    }

    private var isFinished: Bool { if case .finished = model.stage { true } else { false } }

    // Step 1
    private var chooser: some View {
        VStack(alignment: .leading, spacing: 10) {
            GuidedNote("Which app do you listen in?")
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: 8)], spacing: 8) {
                ForEach(PodcastImportApp.allCases) { app in
                    Button { model.choose(app) } label: {
                        HStack(spacing: 8) {
                            Image(systemName: app.symbol).font(.system(size: 14)).foregroundStyle(tint).frame(width: 20)
                            Text(app.title).font(.system(size: 13.5, weight: .medium)).foregroundStyle(p.ink).lineLimit(1)
                            Spacer(minLength: 0)
                        }
                        .padding(.horizontal, 12).padding(.vertical, 10)
                        .background(RoundedRectangle(cornerRadius: 10).fill(p.card2))
                        .contentShape(RoundedRectangle(cornerRadius: 10))
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    // Step 2
    private func source(_ app: PodcastImportApp) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 6) {
                ForEach(Array(app.steps.enumerated()), id: \.offset) { n, step in
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text("\(n + 1)").font(.system(size: 11.5, weight: .semibold).monospacedDigit()).foregroundStyle(tint)
                        Text(step).font(.system(size: 13)).foregroundStyle(p.text).fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
            PillButton(app.fileButton, primary: tint) { chooseFile(app) }
            if let prompt = app.pastePrompt {
                VStack(alignment: .leading, spacing: 6) {
                    Text(prompt).font(.system(size: 12.5)).foregroundStyle(p.dim)
                    TextEditor(text: $model.pasted)
                        .font(.system(size: 12.5)).scrollContentBackground(.hidden)
                        .padding(6).frame(height: 96)
                        .background(RoundedRectangle(cornerRadius: 8).fill(p.card2))
                    PillButton("Look up") { model.loadPasted() }
                        .disabled(model.pasted.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
            if let problem = model.problem { GuidedNote(problem, color: p.overdue) }
        }
    }

    private func busy(_ text: String) -> some View {
        HStack(spacing: 8) { ProgressView().controlSize(.small); GuidedNote(text) }
    }

    // Step 3
    private var checklist: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                GuidedNote(model.summary)
                Spacer(minLength: 8)
                if !model.selectable.isEmpty {
                    Toggle("Select all", isOn: Binding(get: { model.allSelected }, set: { model.setAll($0) }))
                        .toggleStyle(.checkbox).font(.system(size: 12.5))
                }
            }
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 2) {
                    ForEach(model.rows) { row in
                        PodcastImportRowView(row: row, ticked: model.selected.contains(row.id), tint: tint) { model.toggle(row) }
                    }
                }
            }
            .background(RoundedRectangle(cornerRadius: 10).fill(p.card2.opacity(0.5)))
        }
    }

    private var footer: some View {
        HStack(spacing: 8) {
            if model.stage == .preview {
                GuidedNote("Following a show allows its site; episodes stream from there.")
            }
            Spacer(minLength: 0)
            if isFinished {
                PillButton("Done", primary: tint) { dismiss() }.keyboardShortcut(.defaultAction)
            } else {
                PillButton("Cancel") { dismiss() }.keyboardShortcut(.cancelAction)
                if model.stage == .preview {
                    let n = model.rows.filter { $0.isNew && model.selected.contains($0.id) }.count
                    PillButton(n == 1 ? "Follow 1 show" : "Follow \(n) shows", primary: tint) { Task { await model.importSelected() } }
                        .disabled(n == 0 || model.importing).keyboardShortcut(.defaultAction)
                }
            }
        }
    }

    private func chooseFile(_ app: PodcastImportApp) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = false
        panel.prompt = "Preview"
        switch app {
        case .apple:
            panel.canChooseDirectories = true
            panel.canChooseFiles = true
            panel.directoryURL = PodcastImportApp.appleLibraryFolder
            panel.message = "Choose MTLibrary.sqlite, or the Documents folder that holds it. Counterphase reads a copy and never changes it."
        case .spotify:
            panel.allowedContentTypes = [.json]
            panel.message = "Choose YourLibrary.json from your Spotify data."
        default:
            panel.allowedContentTypes = [UTType(filenameExtension: "opml") ?? .xml, .xml, .plainText]
            panel.message = "Choose the OPML file \(app.title) exported. You will see the shows before anything is followed."
        }
        FilePanels.present(panel) { url in
            guard let url else { return }
            model.load(fileAt: url)
        }
    }
}

struct PodcastImportRowView: View {
    @Environment(\.apPalette) private var p
    var row: PodcastImportRow
    var ticked: Bool
    var tint: Color
    var toggle: () -> Void

    var body: some View {
        Button(action: toggle) {
            HStack(spacing: 10) {
                Image(systemName: symbol).font(.system(size: 14)).foregroundStyle(color).frame(width: 18)
                VStack(alignment: .leading, spacing: 1) {
                    Text(row.title).font(.system(size: 13, weight: .medium)).foregroundStyle(row.isNew ? p.ink : p.dim).lineLimit(1)
                    if !row.detail.isEmpty {
                        Text(row.detail).font(.system(size: 11.5)).foregroundStyle(p.faint).lineLimit(1)
                    }
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 10).padding(.vertical, 6)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!row.isNew)
        .help(row.feedURL?.absoluteString ?? row.detail)
    }

    private var symbol: String {
        switch row.status {
        case .new: ticked ? "checkmark.square.fill" : "square"
        case .following: "checkmark.circle"
        case .unavailable: "exclamationmark.circle"
        }
    }

    private var color: Color {
        switch row.status {
        case .new: ticked ? tint : p.faint
        case .following: p.faint
        case .unavailable: p.overdue.opacity(0.8)
        }
    }
}
