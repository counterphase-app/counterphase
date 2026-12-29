// Tracking on the runtime (docs/briefs/counterphase-side-panel.md): tracker mail with its category, its own tracking
// link and its ParcelDelivery markup; the model as referee for unsure trackers (one cached call per tracker key through
// the configured classifier; the rules floor means AI is off and unsure mail stays out); item names on the "Summaries
// and drafts" route; Track ↗ through the smart-action runner (first-use consent per site, content-free write log).

import Foundation
import CounterphaseCore
import CounterphaseMail
import CounterphaseModels
import CounterphaseStore

/// Link and markup per message, so a reload does not parse every raw message again. Bounded; cleared when full.
final class TrackerExtrasCache: @unchecked Sendable {
    struct Extras { var link: String?; var markup: ParcelMarkup? }
    static let shared = TrackerExtrasCache()
    private let lock = NSLock()
    private var entries: [Int64: Extras] = [:]

    func get(_ id: Int64) -> Extras? { lock.withLock { entries[id] } }
    func put(_ id: Int64, _ e: Extras) {
        lock.withLock {
            if entries.count > 600 { entries.removeAll() }
            entries[id] = e
        }
    }
    func clear() { lock.withLock { entries.removeAll() } }
}

extension TrackerMail {
    /// The mail's own tracking link: the first "track" link that matches the sender, else any "track" link, else a
    /// click-tracked one (its hover warns). Https only.
    static func trackLink(html: String?, text: String?, sender: String) -> String? {
        let links = LinkExtractor.links(html: html, text: text, senderAddress: sender)
        let track = (links.candidates + links.tracked).filter { $0.verb == "track" && $0.url.scheme == "https" }
        return (track.first { $0.matchesSender } ?? track.first)?.url.absoluteString
    }
}

extension RuntimeStore {
    /// The link and markup for one stored message, from its raw MIME (cached).
    func trackerExtras(_ id: Int64, sender: String, text: String?) -> TrackerExtrasCache.Extras {
        if let hit = TrackerExtrasCache.shared.get(id) { return hit }
        var html: String?
        if let raw = try? db.read({ try Data.fetchOne($0, sql: "SELECT raw FROM body WHERE msg_id = ?", arguments: [id]) }), !raw.isEmpty {
            html = MailMIME.extract(raw).html
        }
        let e = TrackerExtrasCache.Extras(link: TrackerMail.trackLink(html: html, text: html == nil ? text : nil, sender: sender),
                                          markup: html.flatMap { ParcelMarkup.parse(html: $0) })
        TrackerExtrasCache.shared.put(id, e)
        return e
    }
}

extension CounterphaseRuntime {
    /// Track ↗ and the referee. `primary` is the classifier in use now.
    func configureTracking(runner: SmartActionRunner, primary: any Classifier) {
        let mail = shell.mail
        shell.tracking.openTrack = { [weak runner, weak mail] t, url in
            let item = mail?.items.first { $0.id == t.msgId } ?? MailItem(id: t.msgId, from: t.merchant, subject: t.title, ts: t.ts)
            let action = SmartAction(.openLink(url), title: "Track", destination: url.host(percentEncoded: false),
                                     tracked: LinkExtractor.looksTracked(url))
            runner?.run(action, on: item)
        }
        updateTrackingReferee(primary)
    }

    /// The referee follows the model sheet: none with the rules floor (AI off), else the primary classifier, with item
    /// names from the summaries route when one is set up.
    func updateTrackingReferee(_ primary: any Classifier) {
        updateNoiseJudge(primary)
        guard !(primary is RulesClassifier) else { shell.tracking.referee = nil; return }
        let deps = deps, store = store
        shell.tracking.referee = .using(primary, name: { m in
            guard let model = (try? deps.summaries(store)) ?? nil else { return nil }
            return await TrackerNameEngine(model: model, database: store.db, now: deps.now).propose(m)
        })
    }

    /// After a reload: unsure trackers and missing names go to the model, once per tracker key.
    func consultTracking(_ mail: [TrackerMail]) {
        guard shell.tracking.referee != nil else { return }
        let tracking = shell.tracking
        track { await tracking.consult(mail) }
    }
}

extension TrackingReferee {
    /// The referee on a classifier: the tracker question only, the mail's short excerpt only.
    static func using(_ primary: any Classifier, name: (@Sendable (TrackerMail) async -> String?)? = nil) -> TrackingReferee {
        TrackingReferee(classify: { m in
            guard let c = try? await primary.classify(Trackers.refereeInput(m), Trackers.refereeQuestions) else { return nil }
            return Trackers.verdict(c)
        }, name: name)
    }
}

extension CounterphaseRuntime {
    /// Noise cancellation's sorting model follows the same model sheet: none with the rules floor (AI off), else the
    /// primary classifier, for agent posts and Telegram messages the rules leave unsure.
    func updateNoiseJudge(_ primary: any Classifier) {
        let judge: (any NoiseJudge)? = primary is RulesClassifier ? nil : ClassifierNoiseJudge(primary)
        shell.agents.noiseJudge = judge
        shell.agents.personal?.judge = judge
        telegram.judge = judge
    }
}
