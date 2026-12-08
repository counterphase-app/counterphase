// Share… on the shell (3 December 2026). One entry point for every surface:
//
//   `@Environment(\.shareActions)` → `ShareActions.share(_ subject: KnowledgeSubject)` opens the sheet for any item
//   (mail, feed item, or anything a future section turns into a `KnowledgeSubject`, such as Read later);
//   `ShellModel.share(_:)` does the same from code; `ShareMenuItem(subject)` is the context-menu line; the
//   Counterphase verbs (`CounterphaseVerbs.specs`) carry the "Share…" pill in the Mail reader, Feeds and Focus.
//   ⇧S shares the selected item, as S summarises it.
//
// Nothing here sends: the sheet does, on Send.

import SwiftUI
import CounterphaseCore

/// Opens the share sheet. The shell provides it; nil where sharing is not set up.
public struct ShareActions: Sendable {
    let run: @MainActor @Sendable (KnowledgeSubject) -> Void
    public init(share: @escaping @MainActor @Sendable (KnowledgeSubject) -> Void) { run = share }
    @MainActor public func share(_ subject: KnowledgeSubject) { run(subject) }
}

private struct ShareActionsKey: EnvironmentKey { static let defaultValue: ShareActions? = nil }

extension EnvironmentValues {
    public var shareActions: ShareActions? {
        get { self[ShareActionsKey.self] }
        set { self[ShareActionsKey.self] = newValue }
    }
}

extension KnowledgeSubject {
    /// Mail and articles can be shared by email; events, reminders and agent posts cannot (yet).
    public var canShare: Bool { kind == .mail || kind == .feed }
}

/// "Share…" as a menu item (list rows, cards). Shows nothing without a shell that can share.
public struct ShareMenuItem: View {
    @Environment(\.shareActions) private var actions
    var subject: KnowledgeSubject
    public init(_ subject: KnowledgeSubject) { self.subject = subject }
    public var body: some View {
        if let actions, subject.canShare { Button("Share…") { actions.share(subject) } }
    }
}

extension ShellModel {
    /// Opens the share sheet for `subject`. Does nothing while one is open or when sharing is not set up.
    public func share(_ subject: KnowledgeSubject) {
        guard let shareServices, sharing == nil, subject.canShare else { return }
        sharing = ShareModel(subject: subject, services: shareServices)
        knowledge.used?(subject, .shared)
    }

    public func closeShare() {
        let added = !(sharing?.addedFavourites.isEmpty ?? true)
        sharing = nil
        // "Add to favourites" in the sheet: the stars and the Brief read the new favourite at once.
        if added {
            favouriteSenders.reload()
            favouriteSendersChanged()
        }
    }

    var shareActions: ShareActions? {
        shareServices == nil ? nil : ShareActions { [weak self] s in self?.share(s) }
    }

    /// ⇧S. Typing in a field, choosing Later and tuning keep their keys. Returns true when the key was used.
    func handleShareKey(_ key: ShellKey) -> Bool {
        guard key == .char("S"), shareServices != nil, sharing == nil else { return false }
        if !focus.isOpen {
            switch tab {
            case .mail where mail.searchFocused || mail.editorFocused || mail.choosingLater || mail.feedbackPrompt != nil: return false
            case .brief where brief.choosingLater || brief.tuningID != nil: return false
            case .reminders where reminders.choosingLater: return false
            default: break
            }
        }
        guard let subject = knowledgeSubject(), subject.canShare else { return false }
        share(subject)
        return true
    }
}

extension View {
    /// The share sheet, and the action the item views use.
    func shareSheet(_ shell: ShellModel) -> some View {
        self
            .environment(\.shareActions, shell.shareActions)
            .sheet(item: Binding(get: { shell.sharing }, set: { if $0 == nil { shell.closeShare() } })) { model in
                ShareSheet(model: model) { shell.closeShare() }.counterphaseTheme()
            }
    }
}
