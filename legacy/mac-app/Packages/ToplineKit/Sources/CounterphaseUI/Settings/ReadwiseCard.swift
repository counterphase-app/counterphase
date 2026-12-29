// Settings → Accounts → Readwise Reader (9 December 2026): one calm card. The token is pasted once, checked with
// Readwise and kept in the Keychain; it is never shown again. One switch for syncing, Sync now and a quiet status line.

#if os(macOS)
import SwiftUI
import CounterphaseCore

struct ReadwiseCard: View {
    @Environment(\.apPalette) private var p
    @Environment(\.openURL) private var openURL
    @Bindable var sync: ReadwiseSync
    var tint: Color

    var body: some View {
        GuidedCard {
            HStack(spacing: 8) {
                InfoHeading(ReadwiseCopy.name,
                            info: "Brings what you save in Readwise Reader (Later) into your Reading list, sends pages you save here with Q to Reader, and archives them there when you mark them Done. Your token stays in the Keychain and goes only to readwise.io.",
                            tint: tint)
                Spacer(minLength: 0)
                if sync.connected {
                    GuidedSwitch("Sync Reading list with Readwise Reader", on: Binding(get: { sync.settings.enabled }, set: { sync.setEnabled($0) }))
                        .help(sync.settings.enabled ? "Sync Reading list with Readwise Reader: on" : "Sync Reading list with Readwise Reader: off")
                }
            }
            if sync.connected {
                HStack(spacing: 10) {
                    Text("Sync direction").font(.system(size: 12.5)).foregroundStyle(p.text)
                    Spacer(minLength: 0)
                    Picker("", selection: Binding(get: { sync.settings.direction }, set: { sync.setDirection($0) })) {
                        ForEach(ReadwiseSyncDirection.allCases, id: \.self) { dir in
                            Text(dir.label).tag(dir)
                        }
                    }
                    .pickerStyle(.segmented).labelsHidden().controlSize(.small)
                    .frame(maxWidth: 240)
                    .disabled(!sync.settings.enabled)
                }
                HStack(spacing: 10) {
                    if sync.syncing {
                        ProgressView().controlSize(.small)
                        Text("Syncing…").font(.system(size: 12)).foregroundStyle(p.dim)
                    } else {
                        let line = sync.settings.direction == .pushOnly && sync.state.lastError == nil
                            ? "Pushing Read later saves to Reader"
                            : sync.statusLine
                        Text(line).font(.system(size: 12))
                            .foregroundStyle(sync.state.lastError == nil ? p.faint : p.overdue)
                            .lineLimit(1).truncationMode(.tail).help(line)
                    }
                    Spacer(minLength: 0)
                    if sync.settings.direction.pulls {
                        QuietButton(title: "Sync now") { Task { await sync.syncNow() } }
                            .disabled(!sync.canPull || sync.syncing)
                            .help("Fetches new items from Reader's Later now")
                    }
                    QuietButton(title: "Disconnect", color: p.overdue) { sync.disconnect() }
                        .help("Removes the token from the Keychain. Items already here stay.")
                }
            } else {
                GuidedNote("Paste your Readwise access token to keep your Reading list and Reader's Later in step.")
                HStack(alignment: .bottom, spacing: 10) {
                    GuidedField(label: "Access token", placeholder: "Paste your token", text: $sync.tokenDraft, secure: true)
                    PillButton(sync.testing ? "Testing…" : "Test & Connect", primary: tint) { Task { await sync.connect() } }
                        .disabled(sync.tokenDraft.trimmingCharacters(in: .whitespaces).isEmpty || sync.testing)
                }
                Button("Get your token at readwise.io/access_token ↗") { openURL(ReadwiseAPI.tokenPage) }
                    .buttonStyle(.plain).font(.system(size: 12.5, weight: .medium)).foregroundStyle(tint)
            }
            if let n = sync.notice { GuidedNote(n) }
        }
        .onAppear { sync.reload() }
    }
}
#endif
