// Settings → Feeds → "Keep items for" and the categories Feeds shows; Settings → Mail → "Show mail in Counterphase's
// lists for" (Retention, 3 December 2026). Both save at once and reach the runtime through `preferencesChanged`.

import SwiftUI
import CounterphaseStore

struct FeedListSettingsCard: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel
    var tint: Color
    @State private var days = FeedRetention.defaultDays
    @State private var hidden: Set<FeedCategory> = []
    @State private var loaded = false

    var body: some View {
        GuidedCard {
            InfoHeading("Keep items for", info: "Older items leave Feeds and are deleted from this Mac \(FeedRetention.graceDays) days later. Items you saved or put in your Reading list stay. After a long absence, your assistant model may keep up to \(FeedRetention.awayCap) items it rated highly for one more round, marked \"Kept while you were away\".", tint: tint).settingAnchor("social.keepItems")
            ChipPicker(options: FeedRetention.choices.map { ($0, FeedRetention.label($0)) },
                       selection: Binding(get: { days }, set: { set(days: $0) }), tint: tint)
            Rectangle().fill(p.line).frame(height: 1).padding(.vertical, 2)
            InfoHeading("Show in Feeds", info: "Switch a kind off to hide it from Feeds entirely. It is still fetched, so switching it on again brings it back.", tint: tint).settingAnchor("social.feedKinds")
            LazyVGrid(columns: [GridItem(.flexible(), spacing: 24), GridItem(.flexible(), spacing: 24)], alignment: .leading, spacing: 8) {
                ForEach(FeedCategory.kinds) { c in
                    GuidedSwitchRow(c.title, on: Binding(get: { !hidden.contains(c) }, set: { show(c, $0) }))
                        .help(c.help)
                }
            }
        }
        .onAppear(perform: load)
    }

    private var defaults: UserDefaults { model.feedListDefaults }

    private func load() {
        guard !loaded else { return }
        loaded = true
        days = FeedRetention.days(model.store)
        hidden = FeedCategorySettings.hidden(defaults)
    }

    private func set(days new: Int) {
        days = new
        try? FeedRetention.set(new, in: model.store)
        model.services.preferencesChanged()
    }

    private func show(_ c: FeedCategory, _ on: Bool) {
        if on { hidden.remove(c) } else { hidden.insert(c) }
        FeedCategorySettings.setHidden(hidden, defaults)
        model.services.preferencesChanged()
    }
}

struct MailListSettingsCard: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel
    var tint: Color
    @State private var days = MailRetention.defaultDays
    @State private var loaded = false

    var body: some View {
        GuidedCard {
            InfoHeading("Show mail in Counterphase's lists for", info: "Older mail you have read, and older mail that does not need you, leaves Counterphase's lists. Nothing is deleted or moved in your mailbox, and search still finds it. Pinned mail, Still to do, mail you put off and unread mail that needs you always stay.", tint: tint)
            ChipPicker(options: MailRetention.choices.map { ($0, FeedRetention.label($0)) },
                       selection: Binding(get: { days }, set: { set(days: $0) }), tint: tint)
            GuidedNote("Only Counterphase's lists change; your mailbox keeps everything.")
        }
        .onAppear {
            guard !loaded else { return }
            loaded = true
            days = MailRetention.days(model.store)
        }
    }

    private func set(days new: Int) {
        days = new
        try? MailRetention.set(new, in: model.store)
        model.services.preferencesChanged()
    }
}
