// R2-D Compare / re-run: the session behind Settings → Models → Compare and a mail card's "Re-run with…". Scope,
// B, consent for a hosted B, the shadow run, the differences, verdicts, and "Use for future mail" as a separate step.

import Foundation
import Observation
import CounterphaseCore
import CounterphaseModels

/// What the session needs from the app. The runtime supplies the live ones (`CompareServices.live`); tests fake them.
public struct CompareServices: Sendable {
    /// The mail in scope, with A as the screen shows it now.
    public var mails: @MainActor @Sendable (CompareScope, CompareKind) -> [CompareMail]
    /// The B choices for a kind (what is in use now is left out).
    public var options: @Sendable (CompareKind) async -> [CompareOption]
    /// Runs B on the mail. Nothing it writes reaches the screen. Calls `progress` with the number done.
    public var run: @Sendable (CompareOption, [CompareMail], CloudConsent?, @escaping @Sendable (Int) -> Void) async throws -> [Int64: CompareSide]
    /// Stores one verdict as evaluation feedback.
    public var judge: @MainActor @Sendable (Int64, CompareVerdict) -> Void
    /// "Use for future mail": B becomes the summary route or the classifier.
    public var adopt: @MainActor @Sendable (CompareOption, CloudConsent?) throws -> Void
    /// What A is called ("GLiNER on this Mac", "qwen3.5-9b").
    public var currentName: @MainActor @Sendable (CompareKind) -> String
    public var now: @Sendable () -> Date

    public init(mails: @escaping @MainActor @Sendable (CompareScope, CompareKind) -> [CompareMail],
                options: @escaping @Sendable (CompareKind) async -> [CompareOption],
                run: @escaping @Sendable (CompareOption, [CompareMail], CloudConsent?, @escaping @Sendable (Int) -> Void) async throws -> [Int64: CompareSide],
                judge: @escaping @MainActor @Sendable (Int64, CompareVerdict) -> Void,
                adopt: @escaping @MainActor @Sendable (CompareOption, CloudConsent?) throws -> Void,
                currentName: @escaping @MainActor @Sendable (CompareKind) -> String,
                now: @escaping @Sendable () -> Date = { Date() }) {
        self.mails = mails; self.options = options; self.run = run; self.judge = judge; self.adopt = adopt
        self.currentName = currentName; self.now = now
    }
}

@MainActor @Observable
public final class CompareSession {
    public enum Phase: Equatable, Sendable {
        case idle
        case running(done: Int, total: Int)
        case finished
        case failed(String)
    }

    public var scope: CompareScope = .onScreen
    public var kind: CompareKind = .summaries { didSet { if kind != oldValue { option = nil; Task { await loadOptions() } } } }
    public var option: CompareOption? { didSet { if option != oldValue { consentTicked = false } } }
    public var consentTicked = false
    public var showAll = false
    public private(set) var options: [CompareOption] = []
    public private(set) var phase: Phase = .idle
    public private(set) var outcome: CompareOutcome?
    /// Verdicts given this run: mail id → "a" or "b".
    public private(set) var verdicts: [Int64: String] = [:]
    public private(set) var notice: String?
    /// The scope's mail count, for the consent line.
    public private(set) var scopeCount = 0
    /// What A and B were called in the last run.
    public private(set) var names: (a: String, b: String) = ("", "")

    @ObservationIgnored let services: CompareServices
    @ObservationIgnored private var task: Task<Void, Never>?

    public init(services: CompareServices) { self.services = services }

    public func loadOptions() async {
        options = await services.options(kind)
        if let o = option, !options.contains(o) { option = nil }
    }

    /// Opens on one mail (a card's "Re-run with…").
    public func focus(mail id: Int64) {
        scope = .mail(id)
        outcome = nil
        phase = .idle
        refreshCount()
    }

    public func refreshCount() { scopeCount = services.mails(scope, kind).count }

    public var consentLine: String? { option?.consentLine(count: scopeCount) }

    /// Why Run is not available yet, in words, or nil.
    public var missing: String? {
        guard let option else { return "Choose a model to compare with." }
        if scopeCount == 0 { return "No mail in that scope." }
        if option.provider != nil && !consentTicked { return "Tick the box to send these mails to \(option.provider!)." }
        return nil
    }

    public func run() {
        refreshCount()
        guard missing == nil, let option else { return }
        let mails = services.mails(scope, option.kind)
        let consent = option.consent(at: services.now())
        if option.provider != nil, consent == nil { phase = .failed("The consent could not be recorded."); return }
        names = (services.currentName(option.kind), option.title)
        verdicts = [:]
        outcome = nil
        notice = nil
        phase = .running(done: 0, total: mails.count)
        let run = services.run, kind = option.kind
        let update: @MainActor @Sendable (Int) -> Void = { [weak self] n in
            if case .running(_, let total) = self?.phase { self?.phase = .running(done: n, total: total) }
        }
        task = Task { [weak self] in
            do {
                let b = try await run(option, mails, consent) { n in Task { @MainActor in update(n) } }
                guard let self else { return }
                self.outcome = CompareDiff.compute(kind: kind, mails: mails, b: b)
                self.phase = .finished
            } catch {
                self?.phase = .failed("The comparison stopped: \(String(String(describing: error).prefix(100))).")
            }
        }
    }

    public func cancel() {
        task?.cancel()
        task = nil
        phase = .idle
    }

    /// Waits for a running comparison (tests).
    public func wait() async { await task?.value }

    public var visibleRows: [CompareDiffRow] { showAll ? (outcome?.rows ?? []) : (outcome?.differences ?? []) }

    public func judge(_ row: CompareDiffRow, pick: String) {
        guard let outcome, let option else { return }
        var fields: [String] = []
        if row.gistChanged { fields.append("gist") }
        if row.whyChanged { fields.append("why") }
        if row.movement != 0 { fields.append("tier") }
        services.judge(row.id, CompareVerdict(kind: outcome.kind.rawValue, a: names.a, b: option.title, pick: pick, fields: fields))
        verdicts[row.id] = pick
    }

    /// B for new mail from now on. A hosted B keeps the consent ticked for this run.
    public func adopt() {
        guard let option else { return }
        do {
            try services.adopt(option, option.provider != nil && consentTicked ? option.consent(at: services.now()) : nil)
            notice = "\(option.title) is now used for new mail. Mail already sorted keeps its tags."
        } catch {
            notice = "That could not be saved: \(String(String(describing: error).prefix(80)))."
        }
    }
}

import SwiftUI

/// The mail card's right-click entry.
struct RerunMenuItem: View {
    var item: MailItem
    var rerun: (@MainActor (MailItem) -> Void)?
    var body: some View {
        if let rerun { Button("Re-run with…") { rerun(item) } }
    }
}
