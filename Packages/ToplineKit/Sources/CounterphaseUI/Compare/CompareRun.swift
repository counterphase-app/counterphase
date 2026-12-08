// R2-D Compare / re-run: a second model (B) answers for the same mail in shadow — nothing on screen changes — and the
// answers are set side by side with what the reader sees now (A): gist, why, tier, differences only by default.
// This file is the pure part: the types and the diff maths behind "4 moved up, 7 moved down, 1.9 s vs 0.6 s".

import Foundation
import CounterphaseCore
import CounterphaseModels

/// Which mail to re-run.
public enum CompareScope: Sendable, Hashable {
    case mail(Int64)
    case onScreen
    case lastImportant

    public var title: String {
        switch self {
        case .mail: "This mail"
        case .onScreen: "What is on screen"
        case .lastImportant: "Last 50 important"
        }
    }
}

/// What B replaces: the summary model (gist) or the classifier (tier and why).
public enum CompareKind: String, Sendable, Hashable, CaseIterable {
    case summaries, classification
    public var title: String { self == .summaries ? "Assistant model" : "Sorting model" }
}

/// One side's answer for one mail.
public struct CompareSide: Sendable, Hashable {
    public var gist: String
    public var why: String
    public var tier: Tier
    /// How long this side took for this mail, when known.
    public var ms: Int?

    public init(gist: String, why: String, tier: Tier, ms: Int? = nil) {
        self.gist = gist; self.why = why; self.tier = tier; self.ms = ms
    }
}

/// A mail in scope with what the screen shows now (A).
public struct CompareMail: Sendable, Hashable, Identifiable {
    public var id: Int64
    public var from: String
    public var subject: String
    public var a: CompareSide

    public init(id: Int64, from: String, subject: String, a: CompareSide) {
        self.id = id; self.from = from; self.subject = subject; self.a = a
    }
}

public struct CompareDiffRow: Sendable, Hashable, Identifiable {
    public var id: Int64 { mail.id }
    public var mail: CompareMail
    public var b: CompareSide
    public var gistChanged: Bool
    public var whyChanged: Bool
    /// Positive when B ranks it higher (closer to New for you).
    public var movement: Int

    public var differs: Bool { gistChanged || whyChanged || movement != 0 }
}

public struct CompareOutcome: Sendable, Hashable {
    public var kind: CompareKind
    public var rows: [CompareDiffRow]
    public var up: Int
    public var down: Int
    public var gistsDiffer: Int
    /// Mail B could not answer for.
    public var failed: Int
    /// Mean seconds a mail, per side, when known.
    public var aSeconds: Double?
    public var bSeconds: Double?

    public var differences: [CompareDiffRow] { rows.filter(\.differs) }

    /// "4 moved up, 7 moved down, 1.9 s vs 0.6 s" (B first, then A); for summaries "5 of 12 gists differ, …".
    public var header: String {
        var parts: [String]
        switch kind {
        case .classification: parts = ["\(up) moved up", "\(down) moved down"]
        case .summaries: parts = ["\(gistsDiffer) of \(rows.count) gists differ"]
        }
        if let b = bSeconds, let a = aSeconds { parts.append(Self.seconds(b) + " vs " + Self.seconds(a)) }
        else if let b = bSeconds { parts.append(Self.seconds(b) + " a mail") }
        if failed > 0 { parts.append("\(failed) not answered") }
        return parts.joined(separator: ", ")
    }

    static func seconds(_ s: Double) -> String { String(format: "%.1f s", s) }
}

public enum CompareDiff {
    /// New for you ranks highest; held back that is older than a week lowest.
    public static func rank(_ t: Tier) -> Int {
        switch t {
        case .new: 4
        case .recent: 3
        case .earlier: 2
        case .held: 1
        case .heldOld: 0
        }
    }

    static func same(_ a: String, _ b: String) -> Bool {
        a.split(whereSeparator: \.isWhitespace).joined(separator: " ").lowercased()
            == b.split(whereSeparator: \.isWhitespace).joined(separator: " ").lowercased()
    }

    /// Mail B did not answer for counts as failed and has no row.
    public static func compute(kind: CompareKind, mails: [CompareMail], b: [Int64: CompareSide]) -> CompareOutcome {
        var rows: [CompareDiffRow] = []
        for m in mails {
            guard let side = b[m.id] else { continue }
            rows.append(CompareDiffRow(mail: m, b: side, gistChanged: kind == .summaries && !same(m.a.gist, side.gist),
                                       whyChanged: kind == .classification && !same(m.a.why, side.why),
                                       movement: kind == .classification ? rank(side.tier) - rank(m.a.tier) : 0))
        }
        func mean(_ xs: [Int]) -> Double? { xs.isEmpty ? nil : Double(xs.reduce(0, +)) / Double(xs.count) / 1000 }
        return CompareOutcome(kind: kind, rows: rows, up: rows.filter { $0.movement > 0 }.count, down: rows.filter { $0.movement < 0 }.count,
                              gistsDiffer: rows.filter(\.gistChanged).count, failed: mails.count - rows.count,
                              aSeconds: mean(rows.compactMap(\.mail.a.ms)), bSeconds: mean(rows.compactMap(\.b.ms)))
    }
}

/// B: a summary route or a classifier choice.
public struct CompareOption: Sendable, Hashable, Identifiable {
    public enum Target: Sendable, Hashable {
        case summary(ModelRoute)
        case classifier(ClassifierSetting.Choice)
    }

    public var target: Target
    public var title: String

    public init(target: Target, title: String) { self.target = target; self.title = title }

    public var id: String {
        switch target {
        case .summary(let r): "s:\(r.kind.rawValue):\(r.model):\(r.endpoint?.absoluteString ?? "")"
        case .classifier(let c): "c:\(c.rawValue)"
        }
    }

    public var kind: CompareKind {
        if case .summary = target { return .summaries }
        return .classification
    }

    /// The provider mail would be sent to, nil when B runs on this Mac.
    public var provider: String? {
        switch target {
        case .summary(let r): r.isLocal ? nil : r.providerName
        case .classifier(let c): c.hosted?.displayName
        }
    }

    public var host: String? {
        switch target {
        case .summary(let r): r.isLocal ? nil : (r.host ?? r.providerName)
        case .classifier(let c): c.host
        }
    }

    /// "Sends 12 mails to OpenAI." — the box a hosted B needs ticked before it runs.
    public func consentLine(count: Int) -> String? {
        provider.map { "Sends \(count) mail\(count == 1 ? "" : "s") to \($0)." }
    }

    /// The one-off consent for this run: the standard "Items are sent to <provider>." statement, for B's exact origin.
    public func consent(at date: Date) -> CloudConsent? {
        guard let provider else { return nil }
        let endpoint: URL?
        switch target {
        case .summary(let r): endpoint = r.endpoint
        case .classifier(let c): endpoint = c.hosted?.endpoint
        }
        if let endpoint { return CloudConsent(provider: provider, endpoint: endpoint, acceptedStatement: CloudConsent.statement(for: provider), at: date) }
        guard let host else { return nil }
        return CloudConsent(provider: provider, host: host, acceptedStatement: CloudConsent.statement(for: provider), at: date)
    }
}

/// "A better" or "B better" on one row, kept as evaluation feedback (feedback kind `eval_compare`).
public struct CompareVerdict: Codable, Sendable, Hashable {
    public var kind: String
    public var a: String
    public var b: String
    public var pick: String
    /// What differed: any of gist, why, tier.
    public var fields: [String]

    public static let feedbackKind = "eval_compare"
}
