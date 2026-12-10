// Favourite people on X in the Feeds list (9 December 2026):
// - The Refresh X bar at the top of the X filter: one click refreshes, and the button says what it costs
//   ("Refresh X (~$0.02 via xAI)", from Counterphase's own measured average, else "uses xAI credits"), with when it
//   last ran. No new request is made to show it.
// - The never-seen line: one calm line when a favourite handle has shown no post after three checks, with
//   Check on X ↗ · Edit · It's just quiet. Never a notification, a badge or a Brief card; it never says the account
//   does not exist, because Grok is a search and can miss a real account.

import SwiftUI
import CounterphaseCore

struct FeedXRefreshBar: View {
    @Environment(\.apPalette) private var p
    var model: SocialModel
    var status: XFavouritesStatus
    var now: Date

    var body: some View {
        HStack(spacing: 10) {
            if model.refreshingGrokFavourites {
                ProgressView().controlSize(.small)
                Text("Refreshing X…").font(.system(size: 12.5, weight: .medium)).foregroundStyle(p.dim)
            } else {
                Button { model.refreshFavouritesOnX() } label: {
                    HStack(spacing: 5) {
                        Image(systemName: "arrow.clockwise").font(.system(size: 11, weight: .semibold))
                        Text(status.refreshTitle).font(.system(size: 12.5, weight: .semibold)).lineLimit(1)
                    }
                    .foregroundStyle(p.world)
                    .padding(.horizontal, 10).padding(.vertical, 4)
                    .background(Capsule().fill(p.world.opacity(0.12)))
                    .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .apHelp("Asks Grok for your favourite people's latest X posts now. Each refresh uses your xAI API credits; the amount is the average of your recent refreshes.")
            }
            Text(model.grokFavouritesNotice ?? status.lastLine(now: now))
                .font(.system(size: 12)).foregroundStyle(p.faint).lineLimit(1).truncationMode(.tail)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 6).padding(.vertical, 2)
        .accessibilityElement(children: .contain)
    }
}

struct FeedXNeverSeenLine: View {
    @Environment(\.apPalette) private var p
    @Environment(\.openSettingsPane) private var openSettingsPane
    var model: SocialModel
    var status: XFavouritesStatus

    var body: some View {
        if let line = status.neverSeenLine {
            let amber = ChipHue.amber.color(p)
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 7) {
                    Circle().fill(amber).frame(width: 7, height: 7)
                    Text(line).font(.system(size: 12.5)).foregroundStyle(p.text).lineLimit(2)
                }
                HStack(spacing: 12) {
                    if status.neverSeen.count == 1, let h = status.neverSeen.first {
                        if let url = GrokHandles.profileURL(h.handle) {
                            QuietButton(title: "Check on X ↗", color: amber) { model.openURL(url) }
                        }
                        if let openSettingsPane {
                            QuietButton(title: "Edit") { FavouritesIntent.shared.request(.edit(handle: h.handle)); openSettingsPane(.favourites) }
                        }
                        QuietButton(title: "It's just quiet") { model.acknowledgeQuiet(h.handle) }
                    } else if let openSettingsPane {
                        QuietButton(title: "Review", color: amber) { openSettingsPane(.favourites) }
                    }
                }
                .font(.system(size: 12.5))
                .padding(.leading, 14)
            }
            .padding(.horizontal, 6).padding(.vertical, 2)
            .apHelp("Grok has not found a post from this account in \(XHandleHealth.neverSeenAfter) or more checks. It may be a typo, or the account may just be quiet.")
        }
    }
}
