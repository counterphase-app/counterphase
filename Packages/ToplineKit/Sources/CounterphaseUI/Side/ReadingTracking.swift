import AppKit
import CounterphaseCore
import SwiftUI

/// The shell supplies the focused item. AppKit supplies window activity and input that SwiftUI
/// readers (including web views) consume before it reaches the shell's keyboard handlers.
struct ReadingTracking: View {
    @Environment(\.appearsActive) private var appearsActive
    @Environment(\.apStaticRendering) private var staticRendering
    @State private var windowID = UUID()
    @State private var monitor: Any?
    @State private var sleeping = false
    let shell: ShellModel

    private var model: ReadingStatsModel { shell.readingStats }

    private var target: ReadingTarget? {
        guard model.enabled, !staticRendering, appearsActive, !sleeping else { return nil }
        return shell.readingTarget
    }

    var body: some View {
        Color.clear
            .allowsHitTesting(false)
            .accessibilityHidden(true)
            .onChange(of: target, initial: true) { _, next in update(next) }
            .onReceive(NotificationCenter.default.publisher(for: NSApplication.didResignActiveNotification)) { _ in
                update(nil)
            }
            .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
                update(target)
            }
            .onReceive(NotificationCenter.default.publisher(for: NSApplication.willTerminateNotification)) { _ in
                update(nil)
            }
            .onReceive(NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.willSleepNotification)) { _ in
                sleeping = true
                update(nil)
            }
            .onReceive(NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.didWakeNotification)) { _ in
                sleeping = false
            }
            .onDisappear { update(nil) }
    }

    private func update(_ next: ReadingTarget?) {
        model.view(next, in: windowID)
        if next == nil {
            if let monitor { NSEvent.removeMonitor(monitor) }
            monitor = nil
        } else if monitor == nil {
            monitor = NSEvent.addLocalMonitorForEvents(matching: [.scrollWheel, .keyDown, .leftMouseDown, .rightMouseDown,
                                                                 .otherMouseDown, .leftMouseDragged]) { [weak model, windowID] event in
                if NSApp.isActive, event.window?.isKeyWindow == true {
                    model?.noteActivity(in: windowID)
                }
                return event
            }
        }
    }
}

extension ShellModel {
    var readingTarget: ReadingTarget? {
        if let item = focus.session?.item {
            return ReadingTarget(area: tab.readingArea, id: "focus:\(item.id)",
                                 category: tab == .mail || item.category == .newsletter ? item.category : nil)
        }
        switch tab {
        case .brief:
            guard brief.tuningID == nil, let id = brief.detailID ?? brief.selectedID else { return nil }
            let category = brief.detailID == nil ? brief.selected?.mail?.category : nil
            return ReadingTarget(area: .brief, id: id, category: category)
        case .mail:
            guard mail.compose == nil, !mail.searchFocused, let item = mail.openItem else { return nil }
            return ReadingTarget(area: .mail, id: String(item.id), category: item.category)
        case .reminders:
            guard let id = upcoming.detailID ?? upcoming.selectedID else { return nil }
            return ReadingTarget(area: .agenda, id: id)
        case .social:
            guard social.layout == .split || social.reading, let item = social.openItem else { return nil }
            return ReadingTarget(area: .feeds, id: String(item.id), category: item.kind == .newsletter ? .newsletter : nil)
        case .saved:
            guard !readingList.showingHighlights, let item = readingList.selected, item.kind.isReading else { return nil }
            return ReadingTarget(area: .readingList, id: String(item.id),
                                 category: item.kind == .newsletter ? .newsletter : nil)
        case .agents:
            guard !agents.page.single || agents.page.showingDetail, let row = agents.selectedRow,
                  let entry = agents.latest(of: row.key) else { return nil }
            return ReadingTarget(area: .agents, id: entry.id)
        }
    }
}

private extension ShellTab {
    var readingArea: ReadingArea {
        switch self {
        case .brief: .brief
        case .mail: .mail
        case .reminders: .agenda
        case .social: .feeds
        case .saved: .readingList
        case .agents: .agents
        }
    }
}
