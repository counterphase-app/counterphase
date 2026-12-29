// R4 Personal agents: `[[personal_agents]]` in counterphase.toml. Names, allowed kinds, daily limits and the times a
// series is expected; never keys (pairing in Settings creates the key and keeps it in the Keychain). An entry only
// applies to an agent already paired in Settings; the file cannot pair, allow or un-revoke anyone.

import Foundation
import CounterphaseCore

public struct PersonalAgentSpec: Sendable, Hashable, Codable {
    public var id: String
    public var name: String?
    public var kinds: [AgentPostKind]?
    public var dailyLimit: Int?
    /// Series id → "HH:MM" (expected daily by then).
    public var expected: [String: String]?
    public var line: Int

    public init(id: String, name: String? = nil, kinds: [AgentPostKind]? = nil, dailyLimit: Int? = nil, expected: [String: String]? = nil, line: Int = 0) {
        self.id = id; self.name = name; self.kinds = kinds; self.dailyLimit = dailyLimit; self.expected = expected; self.line = line
    }
}

extension ConfigCatalogue {
    public static let personalAgentFields: [SettingSpec] = [
        SettingSpec(["personal_agents", "id"], .text(maxLength: 40), nil,
                    "Required. The agent id from Settings → Agents → Personal agents (e.g. hermes). The agent must be paired there first."),
        SettingSpec(["personal_agents", "name"], .text(maxLength: 40), nil, "The name shown on its rows; unset, the name given when pairing."),
        SettingSpec(["personal_agents", "kinds"], .textList(maxItems: 5, maxLength: 10, pattern: nil), nil,
                    "Kinds it may post: " + AgentPostKind.allCases.map(\.rawValue).joined(separator: ", ") + ". Others are rejected."),
        SettingSpec(["personal_agents", "daily_limit"], .integer(1...50), .integer(AgentPostLimits.dailyBudget),
                    "Posts a day before the rest are held and counted."),
        SettingSpec(["personal_agents", "expected"], .text(maxLength: 2000), nil,
                    "Inline table of series → \"HH:MM\": expected daily by then, e.g. { morning-messages = \"08:00\" }."),
    ]
}

enum PersonalAgentConfigParser {
    static let fieldNames = ConfigCatalogue.personalAgentFields.map { $0.path[1] }
    static let secretWords: Set<String> = ["key", "secret", "token", "sig", "signature", "password", "hmac"]

    static func parse(_ node: TOMLNode, keyPosition: TOMLPosition) -> ([PersonalAgentSpec], [ConfigIssue]) {
        var issues: [ConfigIssue] = []
        func err(_ m: String, _ key: String, _ at: TOMLPosition) { issues.append(ConfigIssue(.error, m, key: key, at: at)) }
        guard case .array(let list) = node.value else {
            err("expected one or more [[personal_agents]] tables, found \(node.value.typeName)", "personal_agents", keyPosition)
            return ([], issues)
        }
        var specs: [PersonalAgentSpec] = []
        var seen: [String: Int] = [:]
        for (n, entry) in list.enumerated() {
            let key = "personal_agents[\(n + 1)]"
            guard case .table(let t) = entry.value else {
                err("each agent is a table ([[personal_agents]] with id = …), found \(entry.value.typeName)", key, entry.position)
                continue
            }
            let before = issues.count
            var spec = PersonalAgentSpec(id: "", line: entry.position.line)
            for name in t.keys {
                let v = t[name]!, at = t.keyPositions[name] ?? v.position, k = "\(key).\(name)"
                if secretWords.contains(name.lowercased()) {
                    err("keys never go in this file. Pairing in Settings → Agents creates the key and keeps it in the Keychain", k, at)
                    continue
                }
                switch name {
                case "id":
                    guard case .string(let s) = v.value else { err("expected a string, found \(v.value.typeName)", k, at); continue }
                    guard s.range(of: AgentPostLimits.agentPattern, options: .regularExpression) != nil else {
                        err("\"\(s)\" is not an agent id (lower-case letters, digits and dashes)", k, at); continue
                    }
                    spec.id = s
                case "name":
                    guard case .string(let s) = v.value else { err("expected a string, found \(v.value.typeName)", k, at); continue }
                    let s2 = s.trimmingCharacters(in: .whitespaces)
                    if s2.isEmpty || s2.count > 40 || s2.unicodeScalars.contains(where: { $0.value < 0x20 }) {
                        err("must be one line of 1–40 characters", k, at); continue
                    }
                    spec.name = s2
                case "kinds":
                    guard case .array(let words) = v.value else { err("expected a list of strings, found \(v.value.typeName)", k, at); continue }
                    var kinds: [AgentPostKind] = []
                    for w in words {
                        guard case .string(let s) = w.value, let kind = AgentPostKind(rawValue: s) else {
                            err("each kind is one of " + AgentPostKind.allCases.map(\.rawValue).joined(separator: ", "), k, w.position); break
                        }
                        if !kinds.contains(kind) { kinds.append(kind) }
                    }
                    spec.kinds = kinds
                case "daily_limit":
                    guard case .integer(let i) = v.value else { err("expected an integer, found \(v.value.typeName)", k, at); continue }
                    guard (1...50).contains(i) else { err("\(i) is outside 1–50", k, at); continue }
                    spec.dailyLimit = Int(i)
                case "expected":
                    guard case .table(let times) = v.value else {
                        err("expected an inline table such as { morning-messages = \"08:00\" }, found \(v.value.typeName)", k, at); continue
                    }
                    var out: [String: String] = [:]
                    for series in times.keys {
                        let tv = times[series]!
                        guard series.range(of: AgentPostLimits.idPattern, options: .regularExpression) != nil else {
                            err("\"\(series)\" is not a series id", "\(k).\(series)", tv.position); continue
                        }
                        guard case .string(let hhmm) = tv.value, hhmm.range(of: #"^([01]\d|2[0-3]):[0-5]\d$"#, options: .regularExpression) != nil else {
                            err("expected a time such as \"08:00\"", "\(k).\(series)", tv.position); continue
                        }
                        out[series] = hhmm
                    }
                    spec.expected = out
                default:
                    let hint = ConfigValidator.suggestion(for: name, among: fieldNames).map { " Did you mean '\($0)'?" } ?? ""
                    err("unknown key in [[personal_agents]].\(hint)", k, at)
                }
            }
            if spec.id.isEmpty && !t.keys.contains("id") { err("every agent needs an id", key, entry.position) }
            guard issues.count == before || !issues[before...].contains(where: { $0.severity == .error }) else { continue }
            if let first = seen[spec.id] { err("the same agent as line \(first); list each agent once", "\(key).id", t.keyPositions["id"] ?? entry.position); continue }
            seen[spec.id] = entry.position.line
            specs.append(spec)
        }
        return (specs, issues)
    }
}
