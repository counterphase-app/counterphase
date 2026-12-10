// R3-B Settings → Out there cards: sites waiting for an OK, the feed list with "Set in counterphase.toml", OPML import
// (preview first) and export, Copy as TOML, newsletters from mail, and mutes.

import SwiftUI
import AppKit
import UniformTypeIdentifiers
import CounterphaseConfig

/// "Set in counterphase.toml" beside a value the file decides.
struct FileSetBadge: View {
    @Environment(\.apPalette) private var p
    var body: some View {
        HStack(spacing: 4) {
            Image(systemName: "doc.text").font(.system(size: 10, weight: .semibold))
            Text("Set in counterphase.toml")
        }
        .font(.system(size: 11.5, weight: .medium)).foregroundStyle(p.voice)
        .padding(.horizontal, 7).padding(.vertical, 2)
        .background(Capsule().fill(p.voiceBackground))
        .fixedSize()
        .accessibilityLabel("Set in counterphase.toml")
    }
}

struct OutTherePendingCard: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel

    var body: some View {
        let hosts = model.pendingHosts
        if !hosts.isEmpty {
            GuidedCard(tint: ConsentBox.warm) {
                InfoHeading("Waiting for your OK", info: "These sites come from counterphase.toml or an import. Nothing is fetched from a site until you allow it.",
                            tint: ConsentBox.warm)
                HostConsentList(hosts: hosts, ticked: $model.outThere.waitingTicked)
                HStack(spacing: 8) {
                    let n = hosts.filter { model.outThere.waitingTicked.contains($0) }.count
                    PillButton(n == 0 ? "Allow" : "Allow \(n) \(n == 1 ? "site" : "sites")", primary: ConsentBox.warm) { model.allowWaiting() }
                        .disabled(n == 0)
                    Spacer(minLength: 0)
                }
            }
        }
    }
}

struct OutThereFeedsCard: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel
    var tint: Color
    /// R3-D: one section's feeds; nil lists them all.
    var feeds: [FeedSource]? = nil
    var heading = "Feeds"

    var body: some View {
        let list = feeds ?? model.feeds
        GuidedCard {
            HStack(spacing: 8) {
                GuidedHeading(heading, tint: tint)
                if !list.isEmpty { Text("\(list.count)").font(.system(size: 12.5)).foregroundStyle(p.faint) }
                Spacer(minLength: 0)
            }
            if list.isEmpty { GuidedNote("None yet.") }
            ForEach(list) { f in
                HStack(spacing: 10) {
                    CategoryChip(f.effectiveKind.label, hue: f.effectiveKind.hue)
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 6) {
                            Text(f.displayTitle).font(.system(size: 13.5, weight: .semibold))
                                .foregroundStyle(f.muted || !f.enabled ? p.faint : p.ink).lineLimit(1)
                            if f.inFile { FileSetBadge() }
                            if !f.label.isEmpty { Text(f.label).font(.system(size: 11.5)).foregroundStyle(p.dim).lineLimit(1) }
                        }
                        Text(detail(f)).font(.system(size: 12)).foregroundStyle(f.error == nil ? p.faint : p.overdue)
                            .lineLimit(1).truncationMode(.middle)
                    }
                    Spacer()
                    if f.fileFields.contains("mode") {
                        Text(f.mode == .live ? "Live" : "Digest").font(.system(size: 12)).foregroundStyle(p.dim)
                    } else {
                        ChipPicker(options: [(FeedMode.live, "Live"), (FeedMode.digest, "Digest")],
                                   selection: Binding(get: { f.mode }, set: { model.setFeedMode(f.id, $0) }), tint: tint,
                                   help: { $0 == .live ? "Live: shown as it arrives" : "Digest: gathered into the daily digest" })
                            .fixedSize()
                    }
                    if f.enabled {
                        QuietButton(title: f.muted ? "Unmute" : "Mute") { model.setFeedMuted(f.id, !f.muted) }
                    }
                    if f.origin == .file {
                        Text("Listed there").font(.system(size: 12)).foregroundStyle(p.faint).help("Remove it from counterphase.toml to stop following it.")
                    } else {
                        QuietButton(title: "Remove") { model.removeFeed(f.id) }
                    }
                }
            }
        }
    }

    func detail(_ f: FeedSource) -> String {
        if let e = f.error { return e }
        if !f.enabled { return "Turned off in counterphase.toml (enabled = false)" }
        let address = f.isLocal ? "From your mail, on this Mac" : f.url.absoluteString
        var parts = [address, "\(f.budget) a week"]
        if !f.muteWords.isEmpty { parts.append("mutes " + f.muteWords.joined(separator: ", ")) }
        return parts.joined(separator: " · ")
    }
}

struct OutThereNewslettersCard: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel
    var tint: Color

    var body: some View {
        GuidedCard {
            GuidedHeading("Newsletters in your mail", tint: tint)
            GuidedNote("Choose senders to read in Feeds. Issues come from the mail already on this Mac; nothing is fetched, and the mail is not changed.")
            if model.newsletterSenders.isEmpty { GuidedNote("No mailing lists in your mail yet.") }
            ForEach(model.newsletterSenders.prefix(12)) { s in
                HStack(spacing: 10) {
                    VStack(alignment: .leading, spacing: 1) {
                        Text(s.title).font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink).lineLimit(1)
                        Text("\(s.address) · \(s.count) \(s.count == 1 ? "issue" : "issues")").font(.system(size: 12)).foregroundStyle(p.faint).lineLimit(1)
                    }
                    Spacer()
                    let on = model.isFollowing(s)
                    QuietButton(title: on ? "Following" : "Follow", color: on ? tint : nil) { model.followNewsletter(s) }
                }
            }
        }
        .settingAnchor("social.newsletters")
    }
}

struct OutThereMutesCard: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel
    var tint: Color

    var body: some View {
        GuidedCard {
            GuidedHeading("Muted", tint: tint)
            HStack(alignment: .bottom, spacing: 10) {
                GuidedField(label: "Mute a word or phrase", placeholder: "giveaway", text: $model.muteDraft)
                PillButton("Mute") { model.addKeywordMute() }.disabled(model.muteDraft.trimmingCharacters(in: .whitespaces).isEmpty)
            }
            if model.services.taught != nil {
                HStack(spacing: 8) {
                    GuidedNote("Feeds, writers and sites you hid with Never are in What Counterphase learnt.")
                    QuietButton(title: "Open", color: tint) { model.pane = .taught }
                        .apHelp("See, pause or delete what you hid")
                }
            } else if model.feedMutes.isEmpty {
                GuidedNote("Nothing muted. Mute a creator or a site from an item's … menu in Feeds.")
            }
            ForEach(rows, id: \.1) { kind, value in
                HStack(spacing: 10) {
                    Text(label(kind)).font(.system(size: 12)).foregroundStyle(p.dim).frame(width: 64, alignment: .leading)
                    Text(value).font(.system(size: 13.5)).foregroundStyle(p.ink).lineLimit(1)
                    Spacer()
                    QuietButton(title: "Unmute") { model.unmute(kind, value) }
                }
            }
        }
    }

    var rows: [(FeedMutes.Kind, String)] {
        model.feedMutes.creators.map { (.creator, $0) } + model.feedMutes.domains.map { (.domain, $0) } + model.feedMutes.keywords.map { (.keyword, $0) }
    }

    func label(_ k: FeedMutes.Kind) -> String {
        switch k {
        case .creator: "Creator"
        case .domain: "Site"
        case .keyword: "Word"
        }
    }
}
