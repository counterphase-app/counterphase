// Collapsible, resizable right-side companion rail for Personal Agents (Muse, Hermes, ChatGPT dots):
// - Wide (>= 1,100 pt): docked right rail (260–380 pt, draggable left edge, collapsible to 44 pt icon strip).
// - Medium (820–1,099 pt): auto-collapses to the 44 pt icon strip with unread cues; clicking an avatar opens
//   a floating overlay drawer on the right edge (Esc or click-outside dismisses).
// - Compact (< 820 pt): presented as a sheet from the feed header button.

import SwiftUI
import CounterphaseCore

struct PersonalAgentsRail: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: AgentsModel
    var personalRows: [AgentListRow]
    @Binding var selectedKey: String?
    @Binding var collapsed: Bool
    @Binding var railWidth: CGFloat
    var isOverlay: Bool = false
    var onCloseOverlay: (() -> Void)? = nil

    static let minWidth: CGFloat = 250
    static let maxWidth: CGFloat = 400
    static let collapsedWidth: CGFloat = 46

    @State private var dragStartWidth: CGFloat?

    private var activeRow: AgentListRow? {
        if let key = selectedKey, let match = personalRows.first(where: { $0.key == key }) {
            return match
        }
        return personalRows.first
    }

    var body: some View {
        if collapsed && !isOverlay {
            collapsedStrip
        } else {
            expandedRail
        }
    }

    // MARK: Collapsed 46 pt Icon Strip

    private var collapsedStrip: some View {
        VStack(spacing: 10) {
            Button {
                withAnimation(.easeOut(duration: 0.16)) { collapsed = false }
            } label: {
                Image(systemName: "sidebar.right")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(p.dim)
                    .frame(width: 28, height: 28)
                    .background(RoundedRectangle(cornerRadius: 7, style: .continuous).fill(p.card))
                    .overlay(RoundedRectangle(cornerRadius: 7, style: .continuous).strokeBorder(p.line, lineWidth: 1))
            }
            .buttonStyle(.plain)
            .apHelp("Expand Personal agents")

            Rectangle().fill(p.line).frame(width: 22, height: 1)

            ForEach(personalRows) { row in
                Button {
                    selectedKey = row.key
                    withAnimation(.easeOut(duration: 0.16)) { collapsed = false }
                } label: {
                    ZStack(alignment: .topTrailing) {
                        AgentAvatar(spec: model.iconSpec(row), size: 28)
                        if row.newAnswer || row.state == .needsYou {
                            Circle()
                                .fill(p.agents)
                                .frame(width: 8, height: 8)
                                .overlay(Circle().strokeBorder(p.background, lineWidth: 1.5))
                                .offset(x: 2, y: -2)
                        }
                    }
                    .frame(width: 34, height: 34)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .apHelp(row.newAnswer ? "\(row.name) — new reply" : row.name)
            }
            Spacer(minLength: 0)
        }
        .padding(.top, 26)
        .frame(width: Self.collapsedWidth)
        .frame(maxHeight: .infinity)
        .background(p.background)
        .overlay(alignment: .leading) {
            Rectangle().fill(p.line).frame(width: 1)
        }
    }

    // MARK: Expanded Rail (Docked or Overlay)

    private var expandedRail: some View {
        HStack(spacing: 0) {
            if !isOverlay {
                resizeHandle
            } else {
                Rectangle().fill(p.line).frame(width: 1)
            }

            VStack(alignment: .leading, spacing: 0) {
                railHeader
                if personalRows.count > 1 {
                    agentSwitcherTabs
                }
                if let row = activeRow {
                    if let route = model.emailRoute(row) {
                        compactRouteHeader(route: route, row: row)
                        Rectangle().fill(p.line).frame(height: 1)
                    }
                    personalThread(for: row)
                    if row.ask != nil {
                        Rectangle().fill(p.line).frame(height: 1)
                        AgentQuickDispatchBar(model: model, row: row)
                            .id("rail-composer-\(row.key)")
                            .padding(.horizontal, 10).padding(.vertical, 10)
                            .background(p.background)
                    }
                } else {
                    emptyPersonal
                }
            }
            .frame(minWidth: 0, maxWidth: .infinity, maxHeight: .infinity)
            .clipped()
            .background(p.background)
        }
        .frame(width: isOverlay ? min(320, railWidth) : min(Self.maxWidth, max(Self.minWidth, railWidth)))
        .frame(maxHeight: .infinity)
        .clipped()
        .shadow(color: isOverlay ? Color.black.opacity(p.isDark ? 0.45 : 0.14) : .clear, radius: 14, x: -4, y: 0)
    }

    private var resizeHandle: some View {
        Rectangle()
            .fill(p.line)
            .frame(width: 1)
            .padding(.horizontal, 3)
            .contentShape(Rectangle())
            .onHover { hovering in
                if hovering { NSCursor.resizeLeftRight.push() } else { NSCursor.pop() }
            }
            .gesture(
                DragGesture(minimumDistance: 1)
                    .onChanged { value in
                        let start = dragStartWidth ?? railWidth
                        if dragStartWidth == nil { dragStartWidth = start }
                        let proposed = start - value.translation.width
                        railWidth = min(Self.maxWidth, max(Self.minWidth, proposed))
                    }
                    .onEnded { _ in
                        dragStartWidth = nil
                    }
            )
    }

    private var railHeader: some View {
        HStack(spacing: 6) {
            Text("PERSONAL")
                .font(.system(size: 10.5, weight: .bold))
                .tracking(0.6)
                .foregroundStyle(p.faint)
            if personalRows.count == 1, let only = personalRows.first {
                Text("· \(only.name)")
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundStyle(p.ink)
            }
            Spacer(minLength: 4)
            Button {
                if let close = onCloseOverlay {
                    close()
                } else {
                    withAnimation(.easeOut(duration: 0.16)) { collapsed = true }
                }
            } label: {
                Image(systemName: isOverlay ? "xmark" : "arrow.right.to.line")
                    .font(.system(size: 10.5, weight: .semibold))
                    .foregroundStyle(p.dim)
                    .frame(width: 24, height: 24)
                    .background(RoundedRectangle(cornerRadius: 6, style: .continuous).fill(p.card))
                    .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous).strokeBorder(p.line, lineWidth: 1))
            }
            .buttonStyle(.plain)
            .apHelp(isOverlay ? "Close Personal agents" : "Collapse Personal agents rail")
        }
        .padding(.horizontal, 12)
        .padding(.top, isOverlay ? 16 : 26)
        .padding(.bottom, 10)
        .overlay(alignment: .bottom) {
            Rectangle().fill(p.line).frame(height: 1)
        }
    }

    private var agentSwitcherTabs: some View {
        HStack(spacing: 4) {
            ForEach(personalRows) { row in
                let isSelected = row.key == activeRow?.key
                Button {
                    selectedKey = row.key
                } label: {
                    HStack(spacing: 5) {
                        AgentAvatar(spec: model.iconSpec(row), size: 16)
                        Text(row.name)
                            .font(.system(size: 11.5, weight: isSelected ? .semibold : .medium))
                            .foregroundStyle(isSelected ? p.ink : p.dim)
                            .lineLimit(1)
                        if row.newAnswer || row.state == .needsYou {
                            Circle()
                                .fill(p.agents)
                                .frame(width: 6, height: 6)
                        }
                    }
                    .padding(.horizontal, 8).padding(.vertical, 5)
                    .frame(maxWidth: .infinity)
                    .background(
                        RoundedRectangle(cornerRadius: 7, style: .continuous)
                            .fill(isSelected ? p.card : Color.clear)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: 7, style: .continuous)
                            .strokeBorder(isSelected ? p.line : Color.clear, lineWidth: 1)
                    )
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.horizontal, 8).padding(.vertical, 7)
        .overlay(alignment: .bottom) {
            Rectangle().fill(p.line).frame(height: 1)
        }
    }

    /// Two-line compact email route for the narrow right rail so both From and the full To address stay readable.
    private func compactRouteHeader(route: AgentEmailRoute, row: AgentListRow) -> some View {
        let options = (model.email?.accountOptions ?? []).filter(\.canSend)
        return VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 5) {
                Text("From")
                    .font(.system(size: 10.5, weight: .medium))
                    .foregroundStyle(p.faint)
                if options.count > 1, let from = route.from {
                    Menu {
                        ForEach(options) { o in Button(o.address) { model.page.emailFrom[row.key] = o } }
                    } label: {
                        HStack(spacing: 3) {
                            Text(from)
                                .font(.system(size: 11))
                                .foregroundStyle(p.dim)
                                .lineLimit(1)
                                .truncationMode(.middle)
                            Image(systemName: "chevron.up.chevron.down")
                                .font(.system(size: 7.5, weight: .semibold))
                                .foregroundStyle(p.faint)
                        }
                    }
                    .menuStyle(.borderlessButton).menuIndicator(.hidden)
                } else {
                    Text(route.from ?? "Your account")
                        .font(.system(size: 11))
                        .foregroundStyle(p.dim)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
                Spacer(minLength: 4)
                if let facts = route.facts(now: model.now(), calendar: model.calendar) {
                    Text(facts)
                        .font(.system(size: 10).monospacedDigit())
                        .foregroundStyle(p.faint)
                        .lineLimit(1)
                        .fixedSize()
                }
            }
            HStack(spacing: 5) {
                Text("To")
                    .font(.system(size: 10.5, weight: .medium))
                    .foregroundStyle(p.faint)
                Text(route.to)
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(p.ink)
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .textSelection(.enabled)
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 7)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(p.card.opacity(0.6))
        .apHelp(route.help(name: row.name))
    }

    private func personalThread(for row: AgentListRow) -> some View {
        let convo = model.conversation(of: row.key)
        let visibleEntries = convo.entries.filter { !$0.cleared }
        return ScrollView {
            VStack(alignment: .leading, spacing: 8) {
                if visibleEntries.isEmpty {
                    Text("Send a quick note to \(row.name) below — replies appear here with a quiet cue.")
                        .font(.system(size: 12))
                        .foregroundStyle(p.faint)
                        .padding(.top, 18)
                } else {
                    ForEach(visibleEntries) { entry in
                        railBubble(for: entry)
                    }
                }
            }
            .padding(.horizontal, 10).padding(.vertical, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .defaultScrollAnchor(.bottom)
    }

    private func railBubble(for entry: AgentConversationEntry) -> some View {
        let bodyText = entry.text?.trimmingCharacters(in: .whitespacesAndNewlines)
        let showBody = (bodyText?.isEmpty == false) && bodyText != entry.title
        return HStack {
            if entry.isMine { Spacer(minLength: 24) }
            VStack(alignment: .leading, spacing: 4) {
                if !entry.title.isEmpty {
                    Text(entry.title)
                        .font(.system(size: 12, weight: showBody ? .semibold : .regular))
                        .foregroundStyle(p.ink)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if showBody, let bodyText {
                    Text(bodyText)
                        .font(.system(size: 11.5))
                        .foregroundStyle(p.text)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Text(AgentsModel.clock(entry.ts, now: model.now(), calendar: model.calendar))
                    .font(.system(size: 9.5).monospacedDigit())
                    .foregroundStyle(p.faint)
            }
            .padding(.horizontal, 10).padding(.vertical, 7)
            .background(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .fill(entry.isMine ? p.agents.opacity(p.isDark ? 0.20 : 0.11) : p.card)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .strokeBorder(entry.isMine ? p.agents.opacity(0.28) : p.line, lineWidth: 1)
            )
            if !entry.isMine { Spacer(minLength: 14) }
        }
    }

    private var emptyPersonal: some View {
        VStack(spacing: 8) {
            Spacer()
            Text("Personal agents")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(p.ink)
            Text("Connect Muse or Hermes to shoot quick tasks off on the side.")
                .font(.system(size: 12))
                .foregroundStyle(p.dim)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 16)
            if model.canAddAgent {
                PillButton("Add personal agent…", primary: p.agents, compact: true) {
                    model.startAddingAgent()
                }
                .padding(.top, 4)
            }
            Spacer()
        }
        .frame(maxWidth: .infinity)
    }
}
