// The iPhone companion on the runtime (phase 0, docs/ios-companion.md). Nothing happens unless the developer flag and
// the setting are both on: then the Brief publishes each compose to the folder transport and the phone's intents are
// applied through Mail. Live app only; tests build the bridge themselves.

import Foundation
import SystemConfiguration
import CounterphaseSync
import ToplineSecrets

extension CounterphaseRuntime {
    func configureCompanion() {
        guard deps.liveMail != nil, CompanionSettings.isVisible() else { return }
        companionObserver = NotificationCenter.default.addObserver(forName: CompanionSettings.changed, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.companionSettingChanged() }
        }
        companionSettingChanged()
    }

    func companionSettingChanged() {
        guard CompanionSettings.isEnabled() else { stopCompanion(); return }
        let mode = CompanionSettings.connection()
        if let running = companion, (running.transport as? CompositeSyncTransport)?.mode == mode { return }
        stopCompanion()
        do {
            let ring = try CompanionSettings.keyring()
            let device = DeviceInfo(id: CompanionSettings.deviceID(), name: (SCDynamicStoreCopyComputerName(nil, nil) as String?) ?? "your Mac",
                                    platform: .mac, appVersion: Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "",
                                    lastSeen: deps.now(), publishes: true)
            let journal = CompanionSettings.journalStore(owner: device.id)
            // Phase 0: the folder stands in for iCloud, and the direct path is not built (CounterphaseSyncDirect is a
            // stub the app does not link), so Direct alone reports that it is not connected.
            let folder = FolderSyncTransport(root: CompanionSettings.folder())
            let transport = CompositeSyncTransport(mode: mode, direct: nil, cloud: folder, cloudName: CompanionSettings.previewCloudName)
            let bridge = CompanionBridge(transport: transport, ring: ring, device: device, handler: CompanionIntentHandler.mail(shell.mail),
                                         journal: journal, now: { [deps] in deps.now() })
            companion = bridge
            bridge.watch()
            Task {
                try? await transport.publish(device, ring: ring)
                await bridge.refreshStatus()
            }
            shell.brief.onComposed = { [weak self] content in self?.publishBrief(content) }
            publishBrief(shell.brief.content)
        } catch {
            companion = nil
        }
    }

    func stopCompanion() {
        companion?.stop()
        companion = nil
        CompanionStatus.shared.line = "Off"
        shell.brief.onComposed = nil
    }

    /// Mail's store was read for the first time this launch: intents that waited for it run now.
    func companionMailLoaded() {
        companion?.mailLoaded()
    }

    private func publishBrief(_ content: BriefContent) {
        guard let companion else { return }
        let at = deps.now()
        // Lane moves already shown (a rule taught on a mail, a drag), so Triage agrees with the Brief and Mail. Mailbox
        // actions stay as the mailbox has them (amendment 2).
        let agents = shell.mail.agentMailIDs     // an agent's mail never reaches Triage (RuntimeAttribution.swift)
        let mail = shell.mail.overlay.applyLanes(agents.isEmpty ? shell.mail.storeItems : shell.mail.storeItems.filter { !agents.contains($0.id) })
        companion.composed(CompanionSnapshots.brief(content, greeting: shell.brief.greetingTitle(at: at), mail: mail,
                                                    device: companion.device.id, at: at))
    }
}
