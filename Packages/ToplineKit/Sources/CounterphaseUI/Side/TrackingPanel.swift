// The Tracking side panel (docs/briefs/counterphase-side-panel.md, v1). Read-only and sourced: every card opens the mail
// it came from. Colour: a teal wash for things on their way, a coral "Late" pill, a green tick and dimming once delivered.
// No remote images: the tile is the merchant's initial, since a fetched logo would tell the sender the mail was opened.

import SwiftUI
import CounterphaseCore
import CounterphaseModels

enum TrackingLayout {
    /// The default width; the user drags it between 260 and 480 pt (Shell/PanelWidths.swift).
    static let width: CGFloat = ResizablePanel.tracking.limits.standard
    /// Below this window width the panel folds to its edge tab (and opens over the content when asked).
    static let collapseBelow: CGFloat = 1100
    static let delivered = Color(hex: 0x3FB27F)
}

struct TrackingPanel: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var model: TrackingModel

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            header
            if model.isEmpty {
                TrackingEmptyState(checking: model.checking)
                Spacer(minLength: 0)
            } else if staticRendering {
                list      // snapshots cannot draw a scroll view's content
                Spacer(minLength: 0)
            } else {
                ScrollView(.vertical) { list }.scrollIndicators(.never)
            }
            if let undo = model.undo {
                TrackingUndoBar(undo: undo, action: { model.undoLast() }, close: { model.dismissUndo() })
                    .padding(.horizontal, 14).padding(.bottom, 12)
                    .task(id: undo.label + undo.key) {
                        guard !staticRendering else { return }
                        try? await Task.sleep(for: .seconds(8))
                        if model.undo == undo { model.dismissUndo() }
                    }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(p.background)
    }

    private var list: some View {
        VStack(alignment: .leading, spacing: 14) {
            ForEach(model.groups, id: \.group) { g in
                TrackingGroupView(model: model, group: g.group, cards: g.cards)
            }
            if model.checking > 0 { CheckingLine(count: model.checking) }
        }
        .padding(.horizontal, 14).padding(.bottom, 16).padding(.top, 2)
    }

    private var header: some View {
        HStack(spacing: 9) {
            Image(systemName: "shippingbox.fill").font(.system(size: 11, weight: .semibold)).foregroundStyle(p.today)
                .frame(width: 22, height: 22)
                .background(RoundedRectangle(cornerRadius: APRadius.icon, style: .continuous).fill(p.today.opacity(0.15)))
            Text("Tracking").font(.system(size: 14, weight: .semibold)).foregroundStyle(p.ink).lineLimit(1)
                .help("Parcels, returns and refunds from your mail. Nothing here changes your mailbox.")
            Spacer(minLength: 0)
        }
        .padding(EdgeInsets(top: 14, leading: 18, bottom: 12, trailing: 12))
    }
}

struct TrackingEmptyState: View {
    @Environment(\.apPalette) private var p
    var checking: Int
    var body: some View {
        VStack(spacing: 10) {
            Image(systemName: "shippingbox").font(.system(size: 22, weight: .medium)).foregroundStyle(p.today)
                .frame(width: 52, height: 52)
                .background(Circle().fill(p.today.opacity(0.13)))
            Text("Nothing on the way.").font(.system(size: 14, weight: .semibold)).foregroundStyle(p.ink)
            Text("Parcels from your mail show up here.").font(.system(size: 12.5)).foregroundStyle(p.dim)
                .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
            if checking > 0 { CheckingLine(count: checking).padding(.top, 4) }
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 28).padding(.horizontal, 18)
        .background(RoundedRectangle(cornerRadius: APRadius.card, style: .continuous).fill(p.today.opacity(0.05)))
        .overlay(RoundedRectangle(cornerRadius: APRadius.card, style: .continuous)
            .strokeBorder(p.today.opacity(0.25), style: StrokeStyle(lineWidth: 1, dash: [4, 3])))
        .padding(.horizontal, 14).padding(.top, 6)
    }
}

struct CheckingLine: View {
    @Environment(\.apPalette) private var p
    var count: Int
    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: "sparkle").font(.system(size: 10, weight: .semibold)).foregroundStyle(p.voice)
            Text("Checking \(count) more…").font(.system(size: 12)).foregroundStyle(p.dim).lineLimit(1)
        }
        .padding(.leading, 4)
        .help("Mail that may be a parcel. The model is checking it before it shows here.")
    }
}

struct TrackingGroupView: View {
    @Environment(\.apPalette) private var p
    var model: TrackingModel
    var group: TrackingGroup
    var cards: [TrackingCard]

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if group == .delivered {
                HStack(spacing: 6) {
                    Button { model.deliveredOpen.toggle() } label: { heading(chevron: true) }
                        .buttonStyle(.plain)
                        .help(model.deliveredOpen ? "Hide delivered" : "Show delivered")
                    TrackingClearButton { model.clearDelivered() }
                }
            } else {
                heading(chevron: false).help(group.help)
            }
            if group != .delivered || model.deliveredOpen {
                ForEach(cards) { c in
                    TrackingCardView(model: model, card: c, selected: model.focused && model.selection == c.id)
                }
            }
        }
    }

    private func heading(chevron: Bool) -> some View {
        HStack(spacing: 6) {
            Text(group.title).font(.system(size: 12, weight: .semibold)).foregroundStyle(group == .delivered ? p.dim : p.text)
            Text("\(cards.count)").font(.system(size: 11, weight: .semibold)).foregroundStyle(p.faint)
            if chevron {
                Image(systemName: model.deliveredOpen ? "chevron.down" : "chevron.right")
                    .font(.system(size: 9, weight: .bold)).foregroundStyle(p.faint)
            }
            Spacer(minLength: 0)
        }
        .lineLimit(1)
        .padding(.leading, 4)
        .contentShape(Rectangle())
    }
}

struct TrackingCardView: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var model: TrackingModel
    var card: TrackingCard
    var selected: Bool

    private var tint: Color { card.delivered ? TrackingLayout.delivered : card.group == .returns ? p.mail : p.today }
    private var showsActions: Bool { hover || selected }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button { model.openMail(card.tracker) } label: { content }
                .buttonStyle(.plain)
            if card.late && !card.delivered {
                lateFailsafeBar
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: APRadius.group, style: .continuous).fill(p.card))
        .overlay(RoundedRectangle(cornerRadius: APRadius.group, style: .continuous)
            .fill(card.delivered ? Color.clear : tint.opacity(p.isDark ? 0.07 : 0.05))
            .allowsHitTesting(false))
        .overlay(RoundedRectangle(cornerRadius: APRadius.group, style: .continuous)
            .strokeBorder(selected ? p.focus.opacity(0.7) : card.late ? p.overdue.opacity(0.35) : card.delivered ? p.line : tint.opacity(0.22),
                          lineWidth: selected ? 1.5 : 1)
            .allowsHitTesting(false))
        .background(RoundedRectangle(cornerRadius: APRadius.group, style: .continuous).stroke(p.focus.opacity(selected ? 0.15 : 0), lineWidth: 8))
        // Extras sit just below the content: flat cards, no shadow (7 December 2026).
        .opacity(card.delivered ? 0.72 : 1)
        .overlay(alignment: .topTrailing) {
            if showsActions {
                TrackingCardActions(model: model, card: card).padding(.top, 8).padding(.trailing, 8)
            }
        }
        .onHover { hover = $0 }
        .help(TrackingModel.cardHelp(card))
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text(accessibilityText))
    }

    private var lateFailsafeBar: some View {
        HStack(spacing: 8) {
            Text("Did this arrive?").font(.system(size: 11.5)).foregroundStyle(p.dim)
            Spacer(minLength: 4)
            Button { model.markReceived(card.tracker) } label: {
                HStack(spacing: 4) {
                    Image(systemName: "checkmark").font(.system(size: 9.5, weight: .bold))
                    Text("Mark delivered").font(.system(size: 11.5, weight: .semibold))
                }
                .foregroundStyle(TrackingLayout.delivered)
                .padding(.horizontal, 8).padding(.vertical, 3)
                .background(Capsule().fill(TrackingLayout.delivered.opacity(0.14)))
                .overlay(Capsule().strokeBorder(TrackingLayout.delivered.opacity(0.35)))
                .contentShape(Capsule())
            }
            .buttonStyle(.plain)
            .help("Mark this parcel as delivered (only here; your mail is not changed)")
            Button { model.hide(card.tracker) } label: {
                Text("Hide").font(.system(size: 11.5, weight: .medium)).foregroundStyle(p.faint)
                    .padding(.horizontal, 6).padding(.vertical, 3)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help("Remove from Tracking")
        }
        .padding(EdgeInsets(top: 6, leading: 10, bottom: 8, trailing: 10))
        .overlay(alignment: .top) { Rectangle().fill(p.line).frame(height: 1).padding(.horizontal, 10) }
    }

    private var content: some View {
        HStack(alignment: .top, spacing: 10) {
            Text(card.initial)
                .font(.system(size: 13, weight: .bold)).foregroundStyle(tint)
                .frame(width: 30, height: 30)
                .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(tint.opacity(card.delivered ? 0.12 : 0.16)))
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(card.title).font(.system(size: 13.5, weight: .semibold)).foregroundStyle(card.delivered ? p.dim : p.ink)
                        .lineLimit(1).truncationMode(.tail)
                    Spacer(minLength: 0)
                    if card.late && !showsActions { TrackingPill(text: "Late", color: p.overdue) }
                }
                .padding(.trailing, showsActions ? TrackingCardActions.width(card) : 0)
                .frame(height: 18)
                Text(card.subtitle).font(.system(size: 12)).foregroundStyle(p.dim).lineLimit(1).truncationMode(.tail)
                HStack(spacing: 8) {
                    if card.group == .returns {
                        Text(card.tracker.status).font(.system(size: 11.5, weight: .semibold)).foregroundStyle(tint).lineLimit(1)
                    } else {
                        TrackingTimeline(card: card, tint: tint, calendar: model.calendar)
                    }
                    if let eta = TrackingModel.etaPhrase(card, now: model.now(), calendar: model.calendar) {
                        Text(eta).font(.system(size: 11.5, weight: .semibold)).foregroundStyle(card.late ? p.overdue : tint)
                            .lineLimit(1).fixedSize()
                    } else if card.delivered {
                        Text(card.received && !card.tracker.delivered ? "Received" : "Delivered")
                            .font(.system(size: 11.5, weight: .semibold)).foregroundStyle(TrackingLayout.delivered).lineLimit(1).fixedSize()
                    }
                    Spacer(minLength: 0)
                }
                .padding(.top, 3)
            }
        }
        .padding(EdgeInsets(top: 10, leading: 10, bottom: card.late && !card.delivered ? 8 : 10, trailing: 12))
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
    }

    private var accessibilityText: String {
        var parts = [card.title, card.subtitle]
        if let eta = TrackingModel.etaPhrase(card, now: model.now(), calendar: model.calendar) { parts.append(eta) }
        else { parts.append(card.delivered ? "Delivered" : card.tracker.status) }
        if card.late { parts.append("Late") }
        return parts.joined(separator: ", ")
    }
}

/// Ordered → Shipped → Out for delivery → Delivered. Each dot's hover gives the day a mail showed that stage.
struct TrackingTimeline: View {
    @Environment(\.apPalette) private var p
    var card: TrackingCard
    var tint: Color
    var calendar: Calendar

    var body: some View {
        let stages = TrackingModel.stages(card, calendar: calendar)
        HStack(spacing: 0) {
            ForEach(Array(stages.enumerated()), id: \.offset) { i, s in
                if i > 0 {
                    Rectangle().fill(s.reached ? tint.opacity(0.7) : p.line).frame(width: 12, height: 2)
                }
                dot(s.reached, last: i == stages.count - 1).help(s.help)
            }
        }
        .accessibilityHidden(true)
    }

    @ViewBuilder private func dot(_ reached: Bool, last: Bool) -> some View {
        if last && reached {
            Image(systemName: "checkmark.circle.fill").font(.system(size: 11, weight: .semibold)).foregroundStyle(TrackingLayout.delivered)
                .frame(width: 11, height: 11)
        } else {
            Circle().fill(reached ? tint : Color.clear)
                .overlay(Circle().strokeBorder(reached ? tint : p.faint.opacity(0.7), lineWidth: 1.5))
                .frame(width: 8, height: 8)
        }
    }
}

/// A one-word pill that never wraps.
struct TrackingPill: View {
    var text: String
    var color: Color
    var body: some View {
        Text(text).font(.system(size: 10.5, weight: .semibold)).foregroundStyle(color)
            .lineLimit(1).fixedSize()
            .padding(.horizontal, 7).padding(.vertical, 2)
            .background(Capsule().fill(color.opacity(0.14)))
    }
}

/// Track ↗, Received, Hide and ⋯ (Not a delivery), shown on hover or keyboard focus. All local except Track, which
/// opens the mail's own link through the smart-action runner (first-use consent; the tracked-link warning on hover).
struct TrackingCardActions: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var model: TrackingModel
    var card: TrackingCard

    static func width(_ card: TrackingCard) -> CGFloat {
        (card.tracker.trackURL != nil ? 62 : 0) + (card.delivered ? 0 : 26) + 26 + 26
    }

    var body: some View {
        HStack(spacing: 4) {
            if let raw = card.tracker.trackURL, let url = URL(string: raw) {
                Button { model.openTrack(card.tracker, url) } label: {
                    Text("Track ↗").font(.system(size: 11.5, weight: .semibold)).foregroundStyle(p.today).lineLimit(1).fixedSize()
                        .padding(.horizontal, 8).frame(height: 22)
                        .apGlass(in: Capsule(), interactive: true)
                }
                .buttonStyle(.plain)
                .help(TrackingCardActions.trackHelp(url))
            }
            if !card.delivered {
                icon("checkmark", help: "Received: mark it arrived. Only here; your mail is not changed.") { model.markReceived(card.tracker) }
            }
            icon("xmark", help: "Remove from Tracking. Only here; your mail is not changed.") { model.hide(card.tracker) }
            Group {
                if staticRendering {
                    more      // snapshots cannot draw a menu
                } else {
                    Menu {
                        if !card.delivered {
                            Button("Mark as delivered") { model.markReceived(card.tracker) }
                        }
                        Button("Open mail") { model.openMail(card.tracker) }
                        Button("Not a delivery") { model.notADelivery(card.tracker) }
                    } label: { more }
                    .menuStyle(.borderlessButton)
                    .menuIndicator(.hidden)
                    .fixedSize()
                }
            }
            .frame(width: 22, height: 22)
            .apGlass(in: Circle(), interactive: true)
            .help("More: Not a delivery stops mail from \(card.tracker.sender ?? "this sender") showing here")
        }
    }

    private var more: some View {
        Image(systemName: "ellipsis").font(.system(size: 11, weight: .semibold)).foregroundStyle(p.dim)
            .frame(width: 22, height: 22)
    }

    static func trackHelp(_ url: URL) -> String {
        let host = url.host(percentEncoded: false) ?? "the carrier"
        return LinkExtractor.looksTracked(url)
            ? "Opens a click-tracking link in your browser; the sender learns you clicked."
            : "Opens the tracking page on \(host) in your browser"
    }

    private func icon(_ name: String, help: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: name).font(.system(size: 10.5, weight: .semibold)).foregroundStyle(p.dim)
                .frame(width: 22, height: 22)
                .apGlass(in: Circle(), interactive: true)
        }
        .buttonStyle(.plain)
        .help(help)
    }
}

struct TrackingUndoBar: View {
    @Environment(\.apPalette) private var p
    var undo: TrackingUndo
    var action: () -> Void
    var close: () -> Void
    var body: some View {
        HStack(spacing: 8) {
            Text(undo.label).font(.system(size: 12.5)).foregroundStyle(p.text).lineLimit(1).truncationMode(.middle)
            Spacer(minLength: 0)
            Button("Undo", action: action).buttonStyle(.plain)
                .font(.system(size: 12.5, weight: .semibold)).foregroundStyle(p.today).fixedSize()
                .help("Put it back")
            Button(action: close) {
                Image(systemName: "xmark").font(.system(size: 9, weight: .bold)).foregroundStyle(p.faint)
            }
            .buttonStyle(.plain)
            .help("Dismiss")
        }
        .padding(.horizontal, 12).frame(height: 34)
        .apGlass(in: Capsule(), shadow: true)
    }
}


/// "Clear" beside Delivered: every delivered parcel leaves the panel (they also go by themselves 48 hours after
/// arriving). Undo brings them back.
struct TrackingClearButton: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            Text("Clear").font(.system(size: 11.5, weight: .medium)).foregroundStyle(hover ? p.ink : p.dim)
                .lineLimit(1).fixedSize()
                .padding(.horizontal, 7).padding(.vertical, 2)
                .background(Capsule().fill(hover ? p.card2 : .clear))
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .help("Clear delivered: remove every delivered parcel from Tracking. Only here; your mail is not changed. Delivered parcels also go by themselves 48 hours after arriving.")
        .accessibilityLabel(Text("Clear delivered"))
    }
}
