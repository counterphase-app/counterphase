// Consent and recovery, moved forward from slice 11 (amendment 6), so slices 0–3 can be tried from a clean install.
//
// - WelcomeScreen: the first run, once. Three plain lines (what travels, that it is sealed, that the Mac does the
//   work) and one line on Calendar, then Continue. The draft copy is plan §6.3's, for the owner to edit.
// - ConnectCard: on the Brief while the Mac's key has not arrived. What to check, in order, "Check again", and the
//   demo one tap away. The demo is only ever chosen, never a silent fallback.

import SwiftUI
import CounterphaseMobileCore

public struct WelcomeScreen: View {
    @Environment(\.companionPalette) private var p
    let done: () -> Void

    public init(done: @escaping () -> Void) { self.done = done }

    public var body: some View {
        ScrollView { WelcomeContent() }
        .scrollBounceBehavior(.basedOnSize)
        .safeAreaInset(edge: .bottom) {
            Button(action: done) {
                Text("Continue").font(CompanionType.button).frame(maxWidth: .infinity, minHeight: 34)
            }
            .prominentGlassButton(p.voice)
            .controlSize(.large)
            .padding(.horizontal, 24)
            .padding(.bottom, 12)
        }
        .ambientBackground(bloom: nil)
    }

}

/// The first run's words, apart from the scroll view, so snapshots can draw them.
struct WelcomeContent: View {
    @Environment(\.companionPalette) private var p

    var body: some View {
            VStack(alignment: .leading, spacing: 0) {
                Image(systemName: "circle.lefthalf.filled.inverse")
                    .font(.system(size: 44, weight: .medium))
                    .foregroundStyle(p.voice)
                    .padding(.top, 40)
                Text("Counterphase\non your iPhone")
                    .font(CompanionType.hero)
                    .foregroundStyle(p.ink)
                    .padding(.top, 18)
                    .fixedSize(horizontal: false, vertical: true)
                Text("Your Mac does the reading. Your iPhone shows what matters, and sends back what you choose.")
                    .font(CompanionType.headline)
                    .foregroundStyle(p.dim)
                    .padding(.top, 8)
                    .fixedSize(horizontal: false, vertical: true)
                VStack(alignment: .leading, spacing: 22) {
                    line("macbook.and.iphone", p.today, "What travels",
                         "Your Brief, mail lines, agent questions and reading list go through your own iCloud, so this iPhone can show them.")
                    line("lock.icloud", p.voice, "Sealed on the way",
                         "Your Mac seals them with a key only your devices hold. Apple stores them and cannot read them.")
                    line("cpu", p.agents, "Your Mac does the work",
                         "This iPhone never signs in to your mailbox and holds no model key. Mail, models and agents stay on your Mac.")
                    line("calendar", p.mail, "Calendar stays here",
                         "Calendar and Reminders are read on this iPhone itself, only once you allow it.")
                }
                .padding(.top, 34)
            }
            .padding(.horizontal, 24)
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func line(_ symbol: String, _ tint: Color, _ title: String, _ detail: String) -> some View {
        HStack(alignment: .top, spacing: 14) {
            Image(systemName: symbol)
                .font(CompanionType.section)
                .foregroundStyle(tint)
                .frame(width: 40, height: 40)
                .background(tint.opacity(0.12), in: RoundedRectangle(cornerRadius: 11, style: .continuous))
            VStack(alignment: .leading, spacing: 3) {
                Text(title).font(CompanionType.name).foregroundStyle(p.ink)
                Text(detail).font(CompanionType.voice).foregroundStyle(p.dim).fixedSize(horizontal: false, vertical: true)
            }
        }
        .accessibilityElement(children: .combine)
    }
}

/// Waiting for the Mac's key: the honest sentence, what to check, and the demo.
struct ConnectCard: View {
    @Environment(\.companionPalette) private var p
    let model: CompanionModel
    @State private var checking = false
    @State private var notYet = false

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 10) {
                Image(systemName: "key.icloud").font(CompanionType.section).foregroundStyle(p.voice)
                Text("Connect your Mac").font(CompanionType.section).foregroundStyle(p.ink)
            }
            Text(CompanionMode.waitingForKey.line).font(CompanionType.voice).foregroundStyle(p.voice)
                .fixedSize(horizontal: false, vertical: true)
            VStack(alignment: .leading, spacing: 10) {
                step(1, "The same Apple Account on both, with iCloud Keychain on.")
                step(2, "On your Mac, in Counterphase's Settings, switch iPhone on.")
                step(3, "Keep Counterphase open on the Mac for a minute. The key arrives on its own.")
            }
            if notYet {
                Text("Not here yet. It can take a few minutes after the switch goes on.")
                    .font(CompanionType.meta).foregroundStyle(p.dim)
                    .transition(.opacity)
            }
            ChipRow {
                Button {
                    checking = true
                    Task {
                        let found = await model.checkAgain()
                        withAnimation(.smooth) { notYet = !found; checking = false }
                    }
                } label: {
                    HStack(spacing: 6) {
                        if checking { ProgressView().controlSize(.mini) }
                        Text("Check again")
                    }
                    .cardChip(p.voice, strong: true)
                }
                .buttonStyle(.plain)
                .disabled(checking)
                Button { model.startDemo() } label: { Text("Try the demo").quietChip(p) }
                    .buttonStyle(.plain)
                    .accessibilityHint("Sample data only; nothing is sent")
            }
        }
        .companionCard(p, padding: 16)
    }

    private func step(_ n: Int, _ text: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text("\(n)").font(CompanionType.tiny).foregroundStyle(p.voice)
                .frame(width: 20, height: 20)
                .background(p.voice.opacity(0.12), in: Circle())
            Text(text).font(CompanionType.voice).foregroundStyle(p.text).fixedSize(horizontal: false, vertical: true)
        }
    }
}
