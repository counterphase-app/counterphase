// The views onboarding's Feeds card and Settings → Feeds share for "sign in or type your handle": Mastodon's sign-in
// block, Bluesky's handle row, and the picker of who you follow. Short titles, explanations on hover, pills that
// never wrap. Pressing the button is the consent; what is fetched is in its hover help.

import SwiftUI

// MARK: - Mastodon

/// Signed out: the address, "Sign in with Mastodon…", the disclosure, and the two quiet ways round it (public
/// follows, a file). Signed in: who, how many follows were imported, Read again and Sign out.
struct MastodonSignInBlock: View {
    @Environment(\.apPalette) private var p
    @Bindable var social: SocialSignIn
    var tint: Color
    var signIn: () -> Void
    var readAgain: () -> Void
    var publicFollows: () -> Void
    var signOut: () -> Void
    var useFile: () -> Void

    var body: some View {
        if let c = social.connection {
            HStack(spacing: 8) {
                Image(systemName: "checkmark.circle.fill").font(.system(size: 13, weight: .semibold)).foregroundStyle(ChipHue.green.color(p))
                Text("Signed in as \(c.handle)").font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink).lineLimit(1)
                    .truncationMode(.middle)
                if c.imported > 0 {
                    Text("· \(c.imported) \(c.imported == 1 ? "follow" : "follows") imported").font(.system(size: 12.5)).foregroundStyle(p.dim)
                        .lineLimit(1).fixedSize()
                }
                Spacer(minLength: 6)
                if social.mastodon.isWorking {
                    WorkingDots(tint: tint)
                } else {
                    PillButton("Read again", primary: tint, compact: true,
                               help: "Reads who you follow again, with your sign-in. Accounts you already follow are left out.", action: readAgain)
                    PillButton("Sign out", compact: true,
                               help: "Revokes Counterphase's access on \(c.instance) and deletes the sign-in from this Mac. Feeds you follow stay.",
                               action: signOut)
                }
            }
            .help(c.displayName.isEmpty ? c.handle : "\(c.displayName) (\(c.handle)), following \(c.followingCount)")
        } else {
            HStack(alignment: .bottom, spacing: 10) {
                GuidedField(label: "Your address", placeholder: "@name@social.example.org", text: $social.mastodonDraft)
                    .onSubmit { if social.canSignIn && social.signInAvailable { signIn() } }
                if social.mastodon.isWorking {
                    WorkingDots(tint: tint).frame(minWidth: 60).padding(.bottom, 8)
                } else {
                    PillButton("Sign in with Mastodon…", primary: tint,
                               help: social.signInAvailable
                                   ? "Opens your server's sign-in page, which shows what Counterphase asks for: your account and who you follow. The sign-in stays in your Keychain."
                                   : MastodonSignInError.unavailable.description,
                               action: signIn)
                        .disabled(!social.canSignIn || !social.signInAvailable)
                        .padding(.bottom, 3)
                }
            }
            if let hint = social.mastodonHint {
                GuidedNote(hint)
            }
            HStack(spacing: 14) {
                QuietButton(title: "or just use my public follows", color: tint, action: publicFollows)
                    .disabled(social.mastodonAccount == nil || social.mastodon.isWorking)
                    .help("Reads the public list without signing in. Some servers hide it.")
                    .fixedSize()
                QuietButton(title: "Use a file instead", action: useFile)
                    .help("On Mastodon: Preferences → Import and export → Data exports → Follows (CSV).")
                    .fixedSize()
                Spacer(minLength: 0)
            }
        }
        phaseLine(social.mastodon)
    }

    @ViewBuilder func phaseLine(_ phase: SocialSignIn.Phase) -> some View {
        switch phase {
        case .working(let what):
            HStack(spacing: 8) { WorkingDots(tint: tint); GuidedNote(what); Spacer(minLength: 0) }
        case .failed(let why): GuidedNote(why, color: p.overdue)
        case .idle: EmptyView()
        }
    }
}

// MARK: - Bluesky

/// The handle, Look up, and the disclosure. Bluesky's follows are public: no sign-in.
struct BlueskyHandleBlock: View {
    @Environment(\.apPalette) private var p
    @Bindable var social: SocialSignIn
    var tint: Color
    var lookUp: () -> Void

    var body: some View {
        HStack(alignment: .bottom, spacing: 10) {
            GuidedField(label: "Your handle", placeholder: "@you.bsky.social", text: $social.blueskyDraft)
                .onSubmit { if social.canLookUpBluesky { lookUp() } }
            if social.bluesky.isWorking {
                WorkingDots(tint: tint).frame(minWidth: 60).padding(.bottom, 8)
            } else {
                PillButton("Look up", primary: tint, help: "Reads who you follow from Bluesky's public API. No sign-in.", action: lookUp)
                    .disabled(!social.canLookUpBluesky)
                    .padding(.bottom, 3)
            }
        }
        if let hint = social.blueskyHint {
            GuidedNote(hint)
        }
        switch social.bluesky {
        case .working(let what): HStack(spacing: 8) { WorkingDots(tint: tint); GuidedNote(what); Spacer(minLength: 0) }
        case .failed(let why): GuidedNote(why, color: p.overdue)
        case .idle: EmptyView()
        }
    }
}

// MARK: - The picker

/// The candidates with a tick each, grouped by folder when there are several: Settings' import card and onboarding's
/// expander both draw this.
struct SourceImportList: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var i: SourceImport
    var tint: Color
    var update: ((inout SourceImport) -> Void) -> Void
    @State private var open: Set<String> = []

    var body: some View {
        let groups = i.groups
        let rows = LazyVStack(alignment: .leading, spacing: 2) {
            if groups.count == 1 {
                ForEach(groups[0].items) { c in row(c) }
            } else {
                ForEach(groups, id: \.label) { g in
                    groupRow(g.label, g.items)
                    if open.contains(g.label) { ForEach(g.items) { c in row(c).padding(.leading, 22) } }
                }
            }
        }
        .padding(.vertical, 4)
        Group {
            if staticRendering {
                rows   // snapshots cannot draw a scroll view's content
            } else {
                ScrollView { rows }.frame(maxHeight: min(CGFloat(max(i.candidates.count, groups.count)) * 30 + 10, 300))
            }
        }
        .background(RoundedRectangle(cornerRadius: 10).fill(p.card2))
    }

    func groupRow(_ label: String, _ items: [SourceCandidate]) -> some View {
        let picked = items.filter { i.selected.contains($0.id) }.count
        let pickable = items.filter { $0.url != nil }.count
        return HStack(spacing: 8) {
            Button { update { $0.setGroup(label, picked < pickable) } } label: { CheckMark(on: picked > 0, tint: tint) }
                .buttonStyle(.plain)
                .accessibilityLabel(Text(label.isEmpty ? "No folder" : label))
            Button {
                if open.contains(label) { open.remove(label) } else { open.insert(label) }
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: open.contains(label) ? "chevron.down" : "chevron.right").font(.system(size: 10, weight: .semibold)).foregroundStyle(p.faint)
                    Text(label.isEmpty ? "No folder" : label).font(.system(size: 13, weight: .semibold)).foregroundStyle(p.ink).lineLimit(1)
                    Text("\(picked) of \(items.count)").font(.system(size: 12)).foregroundStyle(p.faint).fixedSize()
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
        .padding(.horizontal, 10).frame(height: 28)
    }

    func row(_ c: SourceCandidate) -> some View {
        let on = i.selected.contains(c.id)
        return Button { update { $0.toggle(c.id) } } label: {
            HStack(spacing: 8) {
                CheckMark(on: on, tint: tint).opacity(c.url == nil ? 0.35 : 1)
                Text(c.title).font(.system(size: 13)).foregroundStyle(c.url == nil ? p.faint : p.text).lineLimit(1)
                Spacer(minLength: 6)
                Text(c.problem ?? c.detail).font(.system(size: 12)).foregroundStyle(p.faint).lineLimit(1).truncationMode(.middle)
            }
            .padding(.horizontal, 10).frame(height: 28)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(c.url == nil)
        .help(c.url?.absoluteString ?? (c.problem ?? ""))
    }
}

/// Onboarding's picker: the heading with All and None, the count, the list, and Add or Cancel. Sites are agreed by the
/// card's one batch consent below it.
struct FollowsPicker: View {
    @Environment(\.apPalette) private var p
    var i: SourceImport
    var tint: Color
    var update: ((inout SourceImport) -> Void) -> Void
    var add: () -> Void
    var cancel: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Text(i.heading).font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink).lineLimit(1).truncationMode(.middle)
                InfoHover(text: "Nothing is followed until you choose Add. Accounts you already follow are left out.")
                Spacer(minLength: 8)
                QuietButton(title: "All") { update { $0.setAll(true) } }.fixedSize()
                QuietButton(title: "None") { update { $0.setAll(false) } }.fixedSize()
            }
            Text(i.summary).font(.system(size: 12.5)).foregroundStyle(p.dim).lineLimit(1)
            SourceImportList(i: i, tint: tint, update: update)
            HStack(spacing: 8) {
                let n = i.chosen.count
                PillButton("Add \(n) \(n == 1 ? "account" : "accounts")", primary: tint, action: add).disabled(n == 0)
                PillButton("Cancel", action: cancel)
                Spacer(minLength: 0)
            }
        }
    }
}
