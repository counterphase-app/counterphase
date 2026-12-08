// Crash-proof local Drafts: both in-progress replies (via `ReplyAutosave`) and new messages (via `NewMailDraftStore`)
// are saved automatically on this Mac as you type so nothing is lost if the app quits or crashes.
// Listed together under Mail → Drafts, newest first, with one-click reopen or discard.

import Foundation
import SwiftUI
import CounterphaseCore

/// One locally autosaved New Message draft.
public struct SavedNewMailDraft: Codable, Sendable, Equatable, Identifiable {
    public var id: String
    public var to: [String]
    public var cc: [String]
    public var bcc: [String]
    public var subject: String
    public var text: String
    public var fromAccountID: String?
    public var fromAddress: String?
    public var updatedAt: Date

    public init(id: String, to: [String], cc: [String], bcc: [String], subject: String, text: String,
                fromAccountID: String? = nil, fromAddress: String? = nil, updatedAt: Date = Date()) {
        self.id = id; self.to = to; self.cc = cc; self.bcc = bcc; self.subject = subject; self.text = text
        self.fromAccountID = fromAccountID; self.fromAddress = fromAddress; self.updatedAt = updatedAt
    }

    public var isEmpty: Bool {
        to.isEmpty && cc.isEmpty && bcc.isEmpty
            && subject.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
}

/// Persists unsaved New Message drafts locally on this Mac.
public protocol NewMailDraftStore: Sendable {
    func all() -> [SavedNewMailDraft]
    func save(_ draft: SavedNewMailDraft)
    func remove(_ id: String)
}

public final class MemoryNewMailDraftStore: NewMailDraftStore, @unchecked Sendable {
    private let lock = NSLock()
    private var entries: [String: SavedNewMailDraft] = [:]
    public init() {}
    public func all() -> [SavedNewMailDraft] {
        lock.withLock { entries.values.sorted { $0.updatedAt > $1.updatedAt } }
    }
    public func save(_ draft: SavedNewMailDraft) {
        lock.withLock { entries[draft.id] = draft }
    }
    public func remove(_ id: String) {
        lock.withLock { entries[id] = nil }
    }
}

public final class DefaultsNewMailDraftStore: NewMailDraftStore, @unchecked Sendable {
    private let defaults: UserDefaults
    private let lock = NSLock()
    static let key = "counterphase.newMailDrafts.v1"

    public init(defaults: UserDefaults = .standard) { self.defaults = defaults }

    private func loadUnlocked() -> [String: SavedNewMailDraft] {
        defaults.data(forKey: Self.key)
            .flatMap { try? JSONDecoder().decode([String: SavedNewMailDraft].self, from: $0) } ?? [:]
    }

    private func writeUnlocked(_ map: [String: SavedNewMailDraft]) {
        defaults.set(try? JSONEncoder().encode(map), forKey: Self.key)
    }

    public func all() -> [SavedNewMailDraft] {
        lock.withLock { loadUnlocked().values.sorted { $0.updatedAt > $1.updatedAt } }
    }

    public func save(_ draft: SavedNewMailDraft) {
        lock.withLock {
            var map = loadUnlocked()
            map[draft.id] = draft
            if map.count > 20, let oldest = map.values.min(by: { $0.updatedAt < $1.updatedAt }) {
                map[oldest.id] = nil
            }
            writeUnlocked(map)
        }
    }

    public func remove(_ id: String) {
        lock.withLock {
            var map = loadUnlocked()
            guard map.removeValue(forKey: id) != nil else { return }
            writeUnlocked(map)
        }
    }
}

/// Unified row model for Mail → Drafts (covering both unsaved replies and unsaved new messages).
public struct MailDraftSummary: Identifiable, Equatable, Sendable {
    public enum Kind: Equatable, Sendable {
        case reply(itemID: Int64)
        case newMessage(sessionID: String)
    }
    public var id: String
    public var kind: Kind
    public var toLine: String
    public var subject: String
    public var snippet: String
    public var updatedAt: Date?

    public var isReply: Bool {
        if case .reply = kind { return true }
        return false
    }
}

extension MailViewModel {
    /// Persists the active New Message composer locally on every edit so nothing is lost on crash or quit.
    func persistNewComposeDraft(_ compose: NewMailCompose?) {
        guard let c = compose else { return }
        switch c.phase {
        case .writing, .failed:
            let draft = SavedNewMailDraft(id: c.session, to: c.to, cc: c.cc, bcc: c.bcc, subject: c.subject,
                                          text: c.text, fromAccountID: c.fromAccountID, fromAddress: c.fromAddress,
                                          updatedAt: wallClock())
            if draft.isEmpty {
                newMailDrafts.remove(c.session)
            } else {
                newMailDrafts.save(draft)
            }
            draftsRevision += 1
        case .sent, .saved:
            newMailDrafts.remove(c.session)
            draftsRevision += 1
        case .saving, .pendingSend, .sending, .uncertain:
            break
        }
    }

    /// All unsent local drafts (replies + new messages), newest first.
    public var localDrafts: [MailDraftSummary] {
        _ = draftsRevision
        var out: [MailDraftSummary] = []
        for (itemID, entry) in replyAutosave.allEntries() {
            let trimmed = entry.text.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else { continue }
            let snippet = trimmed.split(whereSeparator: \.isWhitespace).joined(separator: " ")
            out.append(MailDraftSummary(id: "reply:\(itemID)", kind: .reply(itemID: itemID),
                                        toLine: entry.to.joined(separator: ", "), subject: entry.subject,
                                        snippet: snippet, updatedAt: entry.updatedAt))
        }
        for d in newMailDrafts.all() where !d.isEmpty {
            let snippet = d.text.trimmingCharacters(in: .whitespacesAndNewlines)
                .split(whereSeparator: \.isWhitespace).joined(separator: " ")
            out.append(MailDraftSummary(id: "new:\(d.id)", kind: .newMessage(sessionID: d.id),
                                        toLine: d.to.joined(separator: ", "), subject: d.subject,
                                        snippet: snippet, updatedAt: d.updatedAt))
        }
        return out.sorted { ($0.updatedAt ?? .distantPast) > ($1.updatedAt ?? .distantPast) }
    }

    public func showDrafts() {
        if isSearching { endSearch() }
        showingDrafts = true
    }

    public func openLocalDraft(_ draft: MailDraftSummary) {
        switch draft.kind {
        case .reply(let itemID):
            showingDrafts = false
            if let item = composeItem(itemID) {
                startReply(item)
            } else if let idx = searchIndex {
                Task { @MainActor [weak self] in
                    guard let self, let hit = try? await idx.stored(id: itemID) else { return }
                    let item = MailSearch.item(hit)
                    self.openFromElsewhere(item)
                    self.startReply(self.openItem ?? item)
                }
            }
        case .newMessage(let sessionID):
            guard let saved = newMailDrafts.all().first(where: { $0.id == sessionID }) else { return }
            refreshQuickRecipients?()
            let options = availableFromOptions()
            var c = NewMailCompose(fromOptions: options, to: saved.to, subject: saved.subject)
            c.session = saved.id
            c.cc = saved.cc
            c.bcc = saved.bcc
            c.showCcBcc = !saved.cc.isEmpty || !saved.bcc.isEmpty
            c.text = saved.text
            if let acc = saved.fromAccountID,
               let match = options.first(where: { $0.accountID == acc && (saved.fromAddress == nil || $0.address == saved.fromAddress?.lowercased()) }) {
                c.fromAccountID = match.accountID
                c.fromAddress = match.address
            } else if let first = options.first {
                c.fromAccountID = first.accountID
                c.fromAddress = first.address
            }
            newCompose = c
        }
    }

    public func discardLocalDraft(_ draft: MailDraftSummary) {
        switch draft.kind {
        case .reply(let itemID):
            replyAutosave.clear(itemID)
            if compose?.itemID == itemID { compose = nil }
        case .newMessage(let sessionID):
            newMailDrafts.remove(sessionID)
            if newCompose?.session == sessionID { newCompose = nil }
        }
        draftsRevision += 1
    }
}

/// The Drafts list pane shown when Mail → Drafts is selected.
struct MailDraftsList: View {
    @Environment(\.apPalette) private var p
    var model: MailViewModel

    var body: some View {
        let drafts = model.localDrafts
        ScrollView {
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    Text(drafts.isEmpty ? "Drafts" : "\(drafts.count) \(drafts.count == 1 ? "draft" : "drafts") on this Mac")
                        .font(APType.sectionSub).foregroundStyle(p.dim)
                    Spacer(minLength: 0)
                }
                .padding(.top, 6).padding(.bottom, 2)

                if drafts.isEmpty {
                    EmptyNote(text: "No unsent drafts. Replies and new messages save automatically on this Mac as you type so nothing is lost if Counterphase closes.")
                } else {
                    ForEach(drafts) { draft in
                        MailDraftRow(draft: draft, clock: model.clock,
                                     open: { model.openLocalDraft(draft) },
                                     discard: { model.discardLocalDraft(draft) })
                    }
                }
            }
            .frame(maxWidth: APLayout.contentMax)
            .padding(.horizontal, model.layout == .split ? 16 : 28)
            .padding(.bottom, 40)
            .frame(maxWidth: .infinity, alignment: .top)
        }
    }
}

private struct MailDraftRow: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var draft: MailDraftSummary
    var clock: MailClock
    var open: () -> Void
    var discard: () -> Void

    var body: some View {
        HStack(spacing: 10) {
            ZStack {
                Circle().fill(p.mail.opacity(0.14)).frame(width: 24, height: 24)
                Image(systemName: draft.isReply ? "arrowshape.turn.up.left.fill" : "square.and.pencil")
                    .font(.system(size: 10, weight: .semibold)).foregroundStyle(p.mail)
            }
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(draft.toLine.isEmpty ? "(No recipient)" : "To \(draft.toLine)")
                        .font(APType.row).foregroundStyle(p.ink).lineLimit(1)
                    CategoryChip(draft.isReply ? "Reply draft" : "Draft", hue: .grey)
                }
                Text(draft.subject.isEmpty ? "(No subject)" : draft.subject)
                    .font(APType.row).foregroundStyle(p.text).lineLimit(1)
                if !draft.snippet.isEmpty {
                    Text(draft.snippet).font(.system(size: 12.5)).foregroundStyle(p.dim).lineLimit(1)
                }
            }
            Spacer(minLength: 8)
            if hover {
                Button(action: discard) {
                    Image(systemName: "trash")
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(p.dim)
                        .frame(width: 24, height: 24)
                        .background(Circle().fill(p.card2))
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
                .help("Discard draft")
                .accessibilityLabel("Discard draft")
            } else if let updatedAt = draft.updatedAt {
                Text(clock.short(Timestamp(updatedAt.timeIntervalSince1970)))
                    .font(APType.time).foregroundStyle(p.faint).fixedSize()
            }
        }
        .padding(.horizontal, 14).padding(.vertical, 9)
        .background(RowShape(kind: .solo).fill(hover ? p.card2.opacity(0.6) : .clear))
        .rowSurface(RowShape(kind: .solo), selected: false, palette: p)
        .contentShape(Rectangle())
        .onTapGesture(perform: open)
        .onHover { hover = $0 }
    }
}
