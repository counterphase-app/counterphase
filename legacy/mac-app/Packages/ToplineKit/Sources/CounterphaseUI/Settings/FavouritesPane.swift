// Settings → Favourites (9 December 2026, docs/proposals/2026-12-09-favourites-and-settings-ux-fable.md §1.5): its own
// sidebar pane after Feeds & Podcasts, so Favourite people can be found. It holds Favourite people (each X handle with
// how it is doing and its first check) and Favourite writers, under one sentence that states the model. Learning & You
// keeps the rules and the profile.

import SwiftUI
import CounterphaseCore
import CounterphaseStore

struct FavouritesPane: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel
    var tint: Color
    @State private var writerName = ""
    @State private var writerMatch = ""

    /// The model in one sentence (the pane's subtitle and the star's hover).
    static let model = "Follow brings it in; Favourite ★ puts it first. X is read via Grok for favourite people only."

    var body: some View {
        GuidedTitle(symbol: "star", title: "Favourites", subtitle: Self.model, tint: tint).settingAnchor("pane.favourites")
        let services = model.services, store = model.store
        FavouritePeopleSection(
            store: store, tint: tint,
            onChange: { [model] in model.services.profileChanged(); model.services.sourcesChanged(.feeds()) },
            checkHandle: { handle in
                let file = services.config().grok
                let now = services.now()
                let runner = GrokResearchRunner(store: store, http: services.grokHTTP, secrets: services.secrets, file: file)
                let outcome = await Task.detached { await runner.firstCheck(handle, now: now) }.value
                if outcome.ran { services.sourcesChanged(.feeds()) }
                return outcome
            },
            loadChecks: {
                let runner = GrokResearchRunner(store: store, http: services.grokHTTP, secrets: services.secrets, file: services.config().grok)
                let status = runner.xStatus(now: services.now())
                return status.active ? status.checks : nil
            },
            acknowledge: { handle in
                GrokResearchRunner(store: store, http: services.grokHTTP, secrets: services.secrets, file: services.config().grok)
                    .acknowledgeQuiet(handle)
            })
        writers
    }

    private var writers: some View {
        GuidedCard {
            GuidedHeading("Favourite writers", tint: tint)
            GuidedNote("Newsletters and writers whose mail always reaches the Brief. Counterphase adds the ones you read; you can add your own or switch any off.")
            ForEach(model.favourites.creators, id: \.match) { c in
                HStack(spacing: 10) {
                    GuidedSwitch("Always send \(c.name ?? c.match) to the Brief", on: Binding(get: { c.on ?? true }, set: { model.setWriter(c.match, on: $0) }))
                    Text(c.name ?? c.match).font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink)
                    if c.name != nil { Text(c.match).font(.system(size: 12)).foregroundStyle(p.faint).lineLimit(1) }
                    CategoryChip(c.source == "manual" ? "yours" : c.source == "taught" ? "taught" : "noticed",
                                 hue: c.source == "manual" ? .violet : c.source == "taught" ? .blue : .teal)
                    Spacer()
                    if c.source == "manual" { QuietButton(title: "Remove") { model.removeWriter(c.match) } }
                }
            }
            HStack(alignment: .bottom, spacing: 10) {
                GuidedField(label: "Name", placeholder: "The Weekly Letter", text: $writerName)
                GuidedField(label: "Address or part of the name", placeholder: "letters@example.com", text: $writerMatch)
                PillButton("Add", primary: tint) {
                    model.addWriter(match: writerMatch, name: writerName); writerName = ""; writerMatch = ""
                }
                .disabled(writerMatch.trimmingCharacters(in: .whitespaces).isEmpty)
            }
        }
        .settingAnchor("taught.favouriteWriters")
    }
}

/// "Favourite people" as a link (9 December 2026): opens Settings → Favourites, where the old text sent the reader
/// to "Settings → Learning & You → Favourite people".
struct FavouritePeopleLink: View {
    @Environment(\.openSettingsPane) private var openSettingsPane
    @Environment(\.apPalette) private var p
    var title = "Favourite people"
    var color: Color?

    var body: some View {
        if let openSettingsPane {
            Button(title) { openSettingsPane(.favourites) }
                .buttonStyle(.plain)
                .font(.system(size: 12.5, weight: .medium)).foregroundStyle(color ?? p.world)
                .apHelp("Open Settings → Favourites")
        } else {
            Text("Settings → Favourites").font(.system(size: 12.5)).foregroundStyle(p.dim)
        }
    }
}
