// Onboarding's Connect step (the one screen that needs input, for mail; Reminders and Calendar are one switch each)
// and the Ready step (the first pull and its three counts). Folders per account, feeds, task apps and agents are in
// Settings.

import SwiftUI
import AppKit
import CounterphaseCore
import CounterphaseMail
import CounterphaseModels

// MARK: - Shared pieces

/// A row with a tinted icon tile, a title, one line under it, and a control at the right; more can open below it.
struct SetupRow<Trailing: View, Extra: View>: View {
    @Environment(\.apPalette) private var p
    var symbol: String
    var title: String
    var detail: String
    var tint: Color
    var on: Bool
    @ViewBuilder var trailing: Trailing
    @ViewBuilder var extra: Extra

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: APRadius.card, style: .continuous)
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 12) {
                Image(systemName: symbol).font(.system(size: 15, weight: .semibold)).foregroundStyle(tint)
                    .frame(width: 34, height: 34)
                    .background(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).fill(tint.opacity(0.15)))
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).font(.system(size: 14.5, weight: .semibold)).foregroundStyle(p.ink).lineLimit(1)
                    Text(detail).font(.system(size: 12.5)).foregroundStyle(p.dim).lineLimit(1).minimumScaleFactor(0.9)
                }
                Spacer(minLength: 8)
                trailing
            }
            extra
        }
        .padding(.horizontal, 14).padding(.vertical, 11)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(shape.fill(on ? tint.opacity(p.isDark ? 0.07 : 0.04) : p.card))
        .overlay(shape.strokeBorder(on ? tint.opacity(0.40) : p.line, lineWidth: 1))
        .apShadow(p)
    }
}

// MARK: - Connect

struct ConnectStep: View {
    @Environment(\.apPalette) private var p
    @Environment(\.openURL) private var openURL
    @Bindable var flow: OnboardingFlow
    var tint: Color

    static let providers: [(MailAccount.Provider, String)] = [(.icloud, "iCloud"), (.gmail, "Gmail"), (.outlook, "Outlook / Hotmail")]

    var body: some View {
        GuidedTitle(symbol: "envelope", title: "Connect your mail", subtitle: "Read-only to start. Nothing is changed.", tint: tint)
        GuidedCard(tint: tint) {
            ForEach(flow.accounts) { a in accountLine(a) }
            if flow.accounts.isEmpty || flow.addingAccount {
                accountForm
            } else {
                HStack(spacing: 6) {
                    Image(systemName: "plus.circle").font(.system(size: 12.5, weight: .semibold)).foregroundStyle(tint)
                    QuietButton(title: "Add another", color: tint) { flow.addingAccount = true }
                    Spacer(minLength: 0)
                }
            }
        }
        HStack(alignment: .top, spacing: 12) {
            SetupRow(symbol: "checkmark.circle", title: "Reminders", detail: "What is due", tint: p.today, on: flow.sources.reminders) {
                permission(flow.reminders, on: flow.sources.reminders)
                GuidedSwitch("Reminders", on: Binding(get: { flow.sources.reminders }, set: { v in Task { await flow.setReminders(v) } }))
            } extra: { EmptyView() }
            SetupRow(symbol: "calendar", title: "Calendar", detail: "Today and tomorrow", tint: ChipHue.blue.color(p), on: flow.sources.calendar) {
                permission(flow.calendar, on: flow.sources.calendar)
                GuidedSwitch("Calendar", on: Binding(get: { flow.sources.calendar }, set: { v in Task { await flow.setCalendar(v) } }))
            } extra: { EmptyView() }
        }
        .fixedSize(horizontal: false, vertical: true)
        .help("macOS asks once. Change it later in System Settings → Privacy & Security.")
    }

    @ViewBuilder private func permission(_ state: EventKitPermission?, on: Bool) -> some View {
        if on {
            switch state {
            case .granted: StatusPill(text: "Allowed", color: p.today)
            case .denied: StatusPill(text: "Off in System Settings", color: p.overdue)
            default: EmptyView()
            }
        }
    }

    /// "ada@example.org · Connected". Its folders are in Settings → Accounts (new accounts read all of them).
    private func accountLine(_ a: MailAccount) -> some View {
        HStack(spacing: 10) {
            Image(systemName: "checkmark.circle.fill").foregroundStyle(p.today)
            ProviderMark(provider: a.provider, size: 15)
            Text(a.username).font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink).lineLimit(1).truncationMode(.middle)
            Text("·").foregroundStyle(p.faint)
            Text(flow.isReplay && flow.addedAccounts.contains(a.id) ? "Added at the end" : "Connected")
                .font(.system(size: 12.5)).foregroundStyle(p.dim).lineLimit(1).fixedSize()
            Spacer(minLength: 6)
        }
        .help("\(AccountCard.providerName(a.provider)). Choose its folders in Settings → Accounts.")
    }

    @ViewBuilder private var accountForm: some View {
        ChipPicker(options: Self.providers, selection: $flow.form.provider, tint: tint,
                   mark: { AnyView(ProviderMark(provider: $0, size: 14)) })
            .frame(maxWidth: 380, alignment: .leading)
        let outlook = flow.form.provider == .outlook
        HStack(alignment: .bottom, spacing: 10) {
            GuidedField(label: "Address", placeholder: placeholder, text: $flow.form.address)
            if !outlook {
                GuidedField(label: "App password", placeholder: "xxxx-xxxx-xxxx-xxxx", text: $flow.form.password, secure: true)
                    .help("A separate password just for Counterphase, which you can revoke at any time")
            }
            if !outlook || flow.form.outlookClientID != nil {
                PillButton(buttonTitle, primary: tint,
                           help: outlook ? "Opens Microsoft's sign-in page. No password is kept." : "Logs in and lists your folders. Nothing is changed.") {
                    Task { await flow.connect() }
                }
                .disabled(!flow.form.canTest || flow.formIsConnected)
                .padding(.bottom, 3)
            }
        }
        HStack(spacing: 6) {
            if flow.formIsConnected {
                GuidedNote("That account is already connected.", color: p.dim)
            } else {
                switch flow.form.test {
                case .testing:
                    WorkingDots(tint: tint)
                    GuidedNote(outlook ? "Waiting for Microsoft's sign-in." : "Logging in. Nothing is changed.")
                case .failed(let why):
                    GuidedNote("That did not work: \(why).", color: p.overdue)
                    if !outlook { QuietButton(title: "Add anyway", color: tint) { flow.addWithoutTest() }.fixedSize() }
                default:
                    let help = flow.form.passwordHelp
                    GuidedNote(help.text)
                    if let link = help.link {
                        Button(link.title) { openURL(link.url) }
                            .buttonStyle(.plain).font(.system(size: 12.5, weight: .medium)).foregroundStyle(tint).fixedSize()
                    }
                }
            }
            Spacer(minLength: 0)
        }
    }

    private var placeholder: String {
        switch flow.form.provider {
        case .gmail: "you@example.com"
        case .outlook: "you@example.net"
        case .icloud, .other: "you@example.org"
        }
    }

    private var buttonTitle: String {
        if flow.form.test == .testing { return flow.form.provider == .outlook ? "Signing in…" : "Connecting…" }
        return flow.form.provider == .outlook ? "Sign in with Microsoft" : "Connect"
    }
}

// MARK: - Ready

struct ReadyStep: View {
    @Environment(\.apPalette) private var p
    @Bindable var flow: OnboardingFlow
    var tint: Color

    private var done: Bool { flow.canContinue }

    var body: some View {
        Group {
            if flow.accounts.isEmpty {
                // No mailbox: nothing was pulled, so no "0 sorted" card.
                GuidedTitle(symbol: "checkmark.circle", title: "Your Brief is ready",
                            subtitle: "Add mail any time in Settings → Accounts.", tint: tint)
            } else {
                GuidedTitle(symbol: done ? "checkmark.circle" : "arrow.down.circle", title: done ? "Your Brief is ready" : "Sorting your mail",
                            subtitle: "The last 90 days. Nothing was changed.", tint: tint)
                GuidedCard {
                    HStack(spacing: 10) {
                        Text(count(flow.pull.messages) + " sorted")
                            .font(.system(size: 20, weight: .semibold)).foregroundStyle(p.ink).monospacedDigit()
                        if !done { WorkingDots(tint: tint, size: 6) }
                        Spacer()
                        if done { StatusPill(text: "Done", color: p.today) }
                    }
                    GuidedProgress(value: done ? 1 : nil, tint: tint)
                    if let e = flow.pull.error { GuidedNote("Sync problem: \(e)", color: p.overdue) }
                }
            }
            if done, let look = flow.look, look.total > 0 {
                HStack(alignment: .top, spacing: 12) {
                    stat(look.needsYou, "Need you", "A person or a deadline is waiting on you. These are at the top of the Brief.", p.mail)
                    stat(look.worthReading, "Worth reading", "Writers and newsletters you tend to open. Shown, never counted as needing you.", p.world)
                    stat(look.held, "Held back", "Judged able to wait. One click away in Mail, under Held back. Each item says why.", p.agents)
                }
                .fixedSize(horizontal: false, vertical: true)
            }
            VoiceCallout(summary: "Use More and Less on any item to teach me. See what I learnt in Settings → Learning & You.", why: nil)
            HStack(spacing: 6) {
                GuidedNote("Feeds, podcasts, task apps, agents and more are in Settings.")
                QuietButton(title: "Open Settings", color: tint) { flow.openSettings() }.fixedSize()
                Spacer(minLength: 0)
            }
            if flow.isReplay { replayNote }
            HStack(spacing: 8) {
                Image(systemName: "sparkle.magnifyingglass").font(.system(size: 11.5, weight: .semibold)).foregroundStyle(p.voice)
                Text("Follow RSS, podcasts (**Import podcasts…**), Readwise, YouTube, Mastodon, Bluesky, or **X (via Grok)** anytime in Settings → Feeds & Podcasts.")
                    .font(.system(size: 12)).foregroundStyle(p.dim)
            }
            BetaNoticeLine()
        }
        .task {
            while !Task.isCancelled {
                flow.poll()
                try? await Task.sleep(for: .milliseconds(500))
            }
        }
    }

    private func stat(_ n: Int, _ title: String, _ help: String, _ color: Color) -> some View {
        let shape = RoundedRectangle(cornerRadius: APRadius.card, style: .continuous)
        return VStack(alignment: .leading, spacing: 2) {
            Text(n.formatted()).font(.system(size: 26, weight: .bold)).foregroundStyle(p.ink).monospacedDigit()
            HStack(spacing: 6) {
                Circle().fill(color).frame(width: 8, height: 8)
                Text(title).font(.system(size: 13, weight: .semibold)).foregroundStyle(p.text).lineLimit(1).fixedSize()
                InfoHover(text: help)
            }
        }
        .padding(.horizontal, 16).padding(.vertical, 12)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(shape.fill(color.opacity(p.isDark ? 0.08 : 0.05)))
        .overlay(shape.strokeBorder(color.opacity(0.35), lineWidth: 1))
        .apShadow(p)
        .help(help)
    }

    /// What finishing the replay will save, or that there is nothing to save.
    @ViewBuilder private var replayNote: some View {
        let changes = flow.pendingChanges
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: "arrow.counterclockwise").font(.system(size: 12, weight: .semibold)).foregroundStyle(p.mail).frame(width: 18)
            VStack(alignment: .leading, spacing: 4) {
                Text(changes.isEmpty ? "Replay: nothing was changed, and there is nothing to save." : "Replay: nothing is changed yet. Finishing will:")
                    .font(.system(size: 12.5, weight: .medium)).foregroundStyle(p.text)
                ForEach(changes, id: \.self) { change in
                    Text("•  " + change).font(.system(size: 12.5)).foregroundStyle(p.dim).lineLimit(1).truncationMode(.middle)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 12).padding(.vertical, 9)
        .background(RoundedRectangle(cornerRadius: APRadius.group, style: .continuous).fill(p.mail.opacity(0.08)))
        .overlay(RoundedRectangle(cornerRadius: APRadius.group, style: .continuous).strokeBorder(p.mail.opacity(0.30), lineWidth: 1))
    }

    private func count(_ n: Int) -> String { n == 1 ? "1 email" : "\(n.formatted()) emails" }
}
