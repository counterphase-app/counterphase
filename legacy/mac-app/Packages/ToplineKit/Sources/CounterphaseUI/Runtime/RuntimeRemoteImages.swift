// Settings → Mail → Remote images in the runtime: whether a mail's pictures load when it opens (in the reader and in
// focus reading), and the reader's "Load" and "Always for this sender" when the setting is Ask first.

import Foundation
import CounterphaseCore
import CounterphaseMail

/// The reader's document for one mail and how many remote pictures it hides.
public struct BodyDocument: Sendable, Equatable {
    public var html: String
    public var hidden: Int
}

extension CounterphaseRuntime {
    /// The setting and the remembered senders, as one decision per mail.
    /// Ask first until the owner has chosen (`MailPreferences.remoteImagesChosen`).
    var imagePolicy: RemoteImagePolicy { imageSenders.policy(mailPreferences.effectiveRemoteImages) }

    /// True when this mail's remote pictures load: the setting is Load automatically, the sender is always allowed, or
    /// Load was clicked for this mail this session.
    func remoteImagesLoad(for item: MailItem) -> Bool {
        imagesLoaded.contains(item.id) || imagePolicy.loads(sender: item.addr)
    }

    func wireRemoteImages() {
        shell.mail.imagesHidden = { [weak self] item in self?.hiddenImages[item.id] ?? 0 }
        shell.mail.loadImages = { [weak self] item, always in self?.loadImages(item, always: always) }
        shell.mail.imagesUnchosen = { [weak self] in !(self?.mailPreferences.remoteImagesChosen ?? true) }
        shell.mail.chooseImages = { [weak self] item, mode in self?.chooseImages(mode, showing: item) }
        shell.focus.loadsImages = { [weak self] item in self?.remoteImagesLoad(for: item) ?? false }
    }

    /// The owner's one-time answer in the reader: saved as the setting; Load automatically also loads this mail's.
    func chooseImages(_ mode: RemoteImageMode, showing item: MailItem) {
        var prefs = mailPreferences
        prefs.remoteImages = mode
        prefs.remoteImagesChosen = true
        guard (try? store.setSetting(MailPreferences.key, json: prefs)) != nil else {
            shell.mail.status = "Couldn't save that; pictures stay hidden"
            return
        }
        mailPreferences = prefs
        if mode == .load { loadImages(item, always: false) } else { bodies[item.id] = bodies[item.id] }
    }

    /// Loads this mail's pictures now; `always` also remembers the sender (Settings → Mail lists and forgets them).
    func loadImages(_ item: MailItem, always: Bool) {
        if always {
            var senders = imageSenders
            if senders.add(item.addr), (try? store.setSetting(MailImageSenders.key, json: senders)) != nil { imageSenders = senders }
        }
        imagesLoaded.insert(item.id)
        let data = data, id = item.id
        track { [weak self] in
            let doc = try? await Task.detached { try data.bodyDocument(id, remoteImages: true) }.value
            guard let self, let doc = doc ?? nil else { return }
            self.bodies[id] = doc.html
            self.hiddenImages[id] = doc.hidden
        }
    }
}
