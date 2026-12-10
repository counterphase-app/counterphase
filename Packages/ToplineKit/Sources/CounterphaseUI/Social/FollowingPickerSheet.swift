// "Choose who to follow in Counterphase" (9 December 2026): the sheet Settings → Feeds & Podcasts opens after a
// Mastodon or Bluesky following list is read. A search, Select all / Deselect all (for what the search shows), a tick
// per account, the accounts already followed in Counterphase shown ticked and greyed, the batch consent for new sites,
// and Add or Cancel. Nothing is followed or fetched until Add.

import SwiftUI

struct FollowingPickerSheet: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel
    var tint: Color
    @State private var query = ""

    var body: some View {
        if let i = model.outThere.pendingImport {
            let shown = i.visible(matching: query)
            let followed = i.visibleFollowed(matching: query)
            let hosts = i.newHosts(allowed: model.allowedHosts)
            VStack(alignment: .leading, spacing: 12) {
                VStack(alignment: .leading, spacing: 3) {
                    Text("Choose who to follow in Counterphase").font(.system(size: 17, weight: .semibold)).foregroundStyle(p.ink)
                    Text(i.heading).font(.system(size: 12.5)).foregroundStyle(p.dim).lineLimit(1).truncationMode(.middle)
                }
                HStack(spacing: 10) {
                    HStack(spacing: 6) {
                        Image(systemName: "magnifyingglass").font(.system(size: 12)).foregroundStyle(p.faint)
                        TextField("Search names and handles", text: $query).textFieldStyle(.plain).font(.system(size: 13))
                    }
                    .padding(.horizontal, 9).frame(height: 28)
                    .background(RoundedRectangle(cornerRadius: 8).fill(p.card2))
                    QuietButton(title: "Select all", color: tint) { model.updateImport { $0.setAll(true, matching: query) } }.fixedSize()
                    QuietButton(title: "Deselect all") { model.updateImport { $0.setAll(false, matching: query) } }.fixedSize()
                }
                Text(i.summary).font(.system(size: 12)).foregroundStyle(p.faint).lineLimit(1)
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 2) {
                        ForEach(shown) { c in row(c, on: i.selected.contains(c.id), followed: false) }
                        if !followed.isEmpty {
                            Text("Already in Counterphase").font(.system(size: 11.5, weight: .semibold)).foregroundStyle(p.faint)
                                .padding(.horizontal, 10).padding(.top, 8)
                            ForEach(followed) { c in row(c, on: true, followed: true) }
                        }
                        if shown.isEmpty && followed.isEmpty {
                            Text("Nobody matches “\(query)”.").font(.system(size: 12.5)).foregroundStyle(p.faint).padding(10)
                        }
                    }
                    .padding(.vertical, 4)
                }
                .frame(minHeight: 180, maxHeight: .infinity)
                .background(RoundedRectangle(cornerRadius: 10).fill(p.card2))
                if !hosts.isEmpty {
                    HostConsentList(hosts: hosts, ticked: Binding(get: { i.hostsTicked }, set: { v in model.updateImport { $0.hostsTicked = v } }))
                }
                HStack(spacing: 8) {
                    Spacer(minLength: 0)
                    PillButton("Cancel") { model.cancelImport() }
                        .keyboardShortcut(.cancelAction)
                    let n = i.chosen.count
                    PillButton("Add \(n) \(n == 1 ? "account" : "accounts")", primary: tint,
                               help: "Follows the ticked accounts' public posts in Feeds. Sites you do not allow wait under Waiting for your OK.") {
                        model.confirmImport()
                    }
                    .disabled(n == 0)
                    .keyboardShortcut(.defaultAction)
                }
            }
            .padding(20)
            .frame(width: 540, height: hosts.isEmpty ? 560 : 680)
            .background(p.background)
        }
    }

    func row(_ c: SourceCandidate, on: Bool, followed: Bool) -> some View {
        Button { model.updateImport { $0.toggle(c.id) } } label: {
            HStack(spacing: 8) {
                CheckMark(on: on, tint: followed ? p.faint : tint).opacity(c.url == nil ? 0.35 : 1)
                Text(c.title).font(.system(size: 13)).foregroundStyle(c.url == nil || followed ? p.faint : p.text).lineLimit(1)
                Text(c.detail).font(.system(size: 12)).foregroundStyle(p.faint).lineLimit(1).truncationMode(.middle)
                Spacer(minLength: 6)
                if followed {
                    Text("Following").font(.system(size: 11, weight: .medium)).foregroundStyle(p.faint).fixedSize()
                } else if let problem = c.problem {
                    Text(problem).font(.system(size: 11.5)).foregroundStyle(p.faint).lineLimit(1)
                }
            }
            .padding(.horizontal, 10).frame(height: 28)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(c.url == nil || followed)
        .help(followed ? "Already followed in Counterphase" : (c.url?.absoluteString ?? (c.problem ?? "")))
    }
}

extension View {
    /// Presents the picker while a Mastodon or Bluesky following list of `section` waits; closing it cancels.
    func followingPicker(model: SettingsModel, section: OutThereSection, tint: Color) -> some View {
        sheet(isPresented: Binding(
            get: { model.outThere.pendingImport.map { $0.isSocialFollowing && $0.section == section } ?? false },
            set: { if !$0, model.outThere.pendingImport?.isSocialFollowing == true { model.cancelImport() } })) {
            FollowingPickerSheet(model: model, tint: tint)
        }
    }
}
