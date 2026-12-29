// Checks a whole counterphase.toml against the catalogue: unknown keys (with "did you mean"), types, ranges, the
// relationships between keys and `schema = 1`. Pure and synchronous, so the app, the tests and the v1b command-line
// tool all call the same function. The whole file passes or none of it applies.

import Foundation
import CryptoKit
import CounterphaseCore

public enum ConfigValidator {
    /// Parses and validates `text`. `snapshot` is set only when there are no errors.
    public static func evaluate(_ text: String, loadedAt: Date = Date()) -> ConfigEvaluation {
        evaluate(data: Data(text.utf8), loadedAt: loadedAt)
    }

    public static func evaluate(data: Data, loadedAt: Date = Date()) -> ConfigEvaluation {
        let rev = revision(data)
        let top = TOMLPosition(line: 1, column: 1)
        if data.count > ConfigCatalogue.maxFileBytes {
            return ConfigEvaluation(revision: rev, snapshot: nil, issues: [
                ConfigIssue(.error, "the file is larger than \(ConfigCatalogue.maxFileBytes / 1024) KB", at: top)])
        }
        guard let text = String(data: data, encoding: .utf8) else {
            return ConfigEvaluation(revision: rev, snapshot: nil, issues: [ConfigIssue(.error, "the file is not UTF-8 text", at: top)])
        }
        let table: TOMLTable
        do { table = try TOML.parse(text) } catch let e as TOMLError {
            return ConfigEvaluation(revision: rev, snapshot: nil, issues: [ConfigIssue(.error, e.message, at: e.position)])
        } catch {
            return ConfigEvaluation(revision: rev, snapshot: nil, issues: [ConfigIssue(.error, "\(error)", at: top)])
        }
        var v = Validation()
        v.walk(table, tree: KeyTree.root, prefix: [])
        v.relationships()
        let issues = v.issues.sorted { ($0.line, $0.column) < ($1.line, $1.column) }
        guard !issues.contains(where: { $0.severity == .error }) else {
            return ConfigEvaluation(revision: rev, snapshot: nil, issues: issues)
        }
        let snap = ConfigSnapshot(values: v.values, setKeys: Set(v.set.keys), revision: rev, loadedAt: loadedAt,
                                  warnings: issues.filter { $0.severity == .warning })
        return ConfigEvaluation(revision: rev, snapshot: snap, issues: issues)
    }

    /// Short SHA-256 of the bytes.
    public static func revision(_ data: Data) -> String {
        SHA256.hash(data: data).prefix(8).map { String(format: "%02x", $0) }.joined()
    }

    /// The closest name within two edits, for "did you mean".
    public static func suggestion(for key: String, among names: [String]) -> String? {
        let k = key.lowercased()
        let scored = names.map { ($0, distance(k, $0.lowercased())) }.filter { $0.1 <= max(2, k.count / 3) }
        return scored.min { $0.1 != $1.1 ? $0.1 < $1.1 : $0.0 < $1.0 }?.0
    }

    static func distance(_ a: String, _ b: String) -> Int {
        let a = Array(a), b = Array(b)
        if a.isEmpty { return b.count }
        if b.isEmpty { return a.count }
        var prev = Array(0...b.count)
        for i in 1...a.count {
            var cur = [i] + Array(repeating: 0, count: b.count)
            for j in 1...b.count {
                cur[j] = min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] == b[j - 1] ? 0 : 1))
            }
            prev = cur
        }
        return prev[b.count]
    }
}

/// The catalogue as a tree of names.
final class KeyTree: Sendable {
    let children: [String: KeyTree]
    let spec: SettingSpec?

    init(children: [String: KeyTree], spec: SettingSpec?) { self.children = children; self.spec = spec }

    static let root: KeyTree = build(ConfigCatalogue.settings.map { ($0.path[...], $0) })

    private static func build(_ items: [(ArraySlice<String>, SettingSpec)]) -> KeyTree {
        if items.count == 1, items[0].0.isEmpty { return KeyTree(children: [:], spec: items[0].1) }
        var groups: [String: [(ArraySlice<String>, SettingSpec)]] = [:]
        for (path, spec) in items where !path.isEmpty { groups[path.first!, default: []].append((path.dropFirst(), spec)) }
        return KeyTree(children: groups.mapValues(build), spec: nil)
    }
}

private struct Validation {
    var issues: [ConfigIssue] = []
    var values = ConfigValues.defaults
    /// Valid leaves the file set, with their positions.
    var set: [String: TOMLPosition] = [:]

    mutating func error(_ m: String, _ key: String?, _ at: TOMLPosition) { issues.append(ConfigIssue(.error, m, key: key, at: at)) }

    mutating func walk(_ table: TOMLTable, tree: KeyTree, prefix: [String]) {
        for name in table.keys {
            let node = table[name]!
            let path = prefix + [name]
            let key = path.joined(separator: ".")
            if prefix.isEmpty, let why = ConfigCatalogue.later[name] {
                issues.append(ConfigIssue(.warning, why + "; ignored for now.", key: key, at: table.keyPositions[name] ?? node.position))
                continue
            }
            if prefix.isEmpty, name == "feeds" {
                let (specs, found) = FeedConfigParser.parse(node, keyPosition: table.keyPositions[name] ?? node.position)
                issues += found
                values.feeds = specs
                set["feeds"] = table.keyPositions[name] ?? node.position
                continue
            }
            if prefix.isEmpty, name == "personal_agents" {   // R4
                let (specs, found) = PersonalAgentConfigParser.parse(node, keyPosition: table.keyPositions[name] ?? node.position)
                issues += found
                values.personalAgents = specs
                set["personal_agents"] = table.keyPositions[name] ?? node.position
                continue
            }
            if prefix == ["brief"], name == "chips" {     // [[brief.chips]]: clocks, weather, rates, countdowns, flights
                let (specs, found) = BriefChipConfigParser.parse(node, keyPosition: table.keyPositions[name] ?? node.position)
                issues += found
                values.briefChips = BriefChipConfigParser.merged(specs, values.briefChips)
                set["brief.chips"] = table.keyPositions[name] ?? node.position
                continue
            }
            if prefix.isEmpty, name == "side" {           // [[side.items]]: the same, the preferred spelling (4 December 2026)
                guard case .table(let side) = node.value else {
                    error("expected [[side.items]] tables, found \(node.value.typeName)", key, table.keyPositions[name] ?? node.position)
                    continue
                }
                for sub in side.keys {
                    let at = side.keyPositions[sub] ?? side[sub]!.position
                    guard sub == "items" else { error("unknown key in [side]. Did you mean 'items'?", "side." + sub, at); continue }
                    let (specs, found) = BriefChipConfigParser.parse(side[sub]!, keyPosition: at, name: "side.items")
                    issues += found
                    values.briefChips = BriefChipConfigParser.merged(values.briefChips ?? [], specs)
                    set["side.items"] = at
                }
                continue
            }
            if prefix.isEmpty, name == "grok" {          // [grok] and [[grok.topics]]: Grok research
                let (file, keys, found) = GrokConfigParser.parse(node, keyPosition: table.keyPositions[name] ?? node.position)
                issues += found
                values.grok = file
                for k in keys { set[k] = table.keyPositions[name] ?? node.position }
                set["grok"] = table.keyPositions[name] ?? node.position
                continue
            }
            if prefix.isEmpty, name == "handover" {      // R4: [[handover.presets]]
                let (specs, found) = HandoverConfigParser.parse(node, keyPosition: table.keyPositions[name] ?? node.position)
                issues += found
                values.handoverPresets = specs
                set["handover"] = table.keyPositions[name] ?? node.position
                continue
            }
            if prefix.isEmpty, let why = ConfigCatalogue.notConfigurable.first(where: { $0.0 == name })?.1 {
                error("not configurable. " + why, key, table.keyPositions[name] ?? node.position)
                continue
            }
            guard let sub = tree.children[name] else {
                let hint = ConfigValidator.suggestion(for: name, among: Array(tree.children.keys)).map { " Did you mean '\($0)'?" } ?? ""
                let place = prefix.isEmpty ? "at the top level" : "in [\(prefix.joined(separator: "."))]"
                error("unknown key \(place).\(hint)", key, table.keyPositions[name] ?? node.position)
                continue
            }
            if let spec = sub.spec {
                check(node, spec)
            } else if case .table(let t) = node.value {
                walk(t, tree: sub, prefix: path)
            } else {
                error("expected a table ([\(key)]), found \(node.value.typeName)", key, node.position)
            }
        }
    }

    mutating func check(_ node: TOMLNode, _ spec: SettingSpec) {
        let key = spec.key, at = node.position
        func wrongType(_ want: String) { error("expected \(want), found \(node.value.typeName)", key, at) }
        switch spec.kind {
        case .boolean:
            guard case .bool(let b) = node.value else { return wrongType("true or false") }
            apply(spec, .bool(b))
        case .choiceList(let options, let maxItems):
            guard case .array(let list) = node.value else { return wrongType("a list of strings") }
            var out: [String] = []
            for item in list {
                guard case .string(let s) = item.value else {
                    return error("every entry must be a string, found \(item.value.typeName)", key, item.position)
                }
                guard options.contains(s) else {
                    let hint = ConfigValidator.suggestion(for: s, among: options).map { " Did you mean \"\($0)\"?" } ?? ""
                    return error("\"\(s)\" is not one of " + options.joined(separator: ", ") + "." + hint, key, item.position)
                }
                if !out.contains(s) { out.append(s) }
            }
            guard !out.isEmpty else { return error("choose at least one", key, at) }
            guard out.count <= maxItems else { return error("at most \(maxItems) entries, found \(out.count)", key, at) }
            apply(spec, .list(out))
        case .schemaVersion:
            guard case .integer(let n) = node.value else { return wrongType("the integer 1") }
            guard n == Int64(ConfigCatalogue.schemaVersion) else {
                return error("this version of Counterphase reads schema 1; the file says \(n)", key, at)
            }
        case .choice(let options):
            guard case .string(let s) = node.value else { return wrongType("one of " + options.map { "\"\($0)\"" }.joined(separator: ", ")) }
            guard options.contains(s) else {
                let hint = ConfigValidator.suggestion(for: s, among: options).map { " Did you mean \"\($0)\"?" } ?? ""
                return error("\"\(s)\" is not one of " + options.joined(separator: ", ") + "." + hint, key, at)
            }
            apply(spec, .string(s))
        case .integer(let r):
            guard case .integer(let n) = node.value else { return wrongType("an integer") }
            guard n >= Int64(r.lowerBound), n <= Int64(r.upperBound) else {
                return error("\(n) is outside \(r.lowerBound)–\(r.upperBound)", key, at)
            }
            apply(spec, .integer(Int(n)))
        case .number(let r):
            let d: Double
            switch node.value {
            case .integer(let n): d = Double(n)
            case .float(let f): d = f
            default: return wrongType("a number")
            }
            guard d.isFinite, r.contains(d) else { return error("\(d) is outside \(KindFormat.number(r.lowerBound))–\(KindFormat.number(r.upperBound))", key, at) }
            apply(spec, .number(d))
        case .text(let max):
            guard case .string(let s) = node.value else { return wrongType("a string") }
            guard let s = text(s, max: max, key: key, at: at) else { return }
            apply(spec, .string(s))
        case .textList(let maxItems, let maxLength, let pattern):
            guard case .array(let list) = node.value else { return wrongType("a list of strings") }
            guard list.count <= maxItems else { return error("at most \(maxItems) entries, found \(list.count)", key, at) }
            var out: [String] = []
            for item in list {
                guard case .string(let s) = item.value else {
                    return error("every entry must be a string, found \(item.value.typeName)", key, item.position)
                }
                guard let s = text(s, max: maxLength, key: key, at: item.position) else { return }
                if let pattern, s.range(of: pattern, options: .regularExpression) == nil {
                    if spec.path.first == "knowledge" {
                        return error("\"\(s)\" is not one of " + KnowledgeDefaults.frontMatterFields.joined(separator: ", "), key, item.position)
                    }
                    return error("\"\(s)\" is not a language code such as \"en\" or \"pt-BR\"", key, item.position)
                }
                if !out.contains(s) { out.append(s) }
            }
            apply(spec, .list(out))
        case .colour:
            guard case .string(let s) = node.value else { return wrongType("a colour \"#rrggbb\"") }
            guard s.count == 7, s.hasPrefix("#"), let rgb = UInt32(s.dropFirst(), radix: 16) else {
                return error("\"\(s)\" is not a colour; write it as \"#rrggbb\"", key, at)
            }
            values.tokens[spec.path[2], default: [:]][spec.path[3]] = rgb
        }
        set[key] = at
    }

    /// One line, not empty, within `max` characters.
    mutating func text(_ raw: String, max: Int, key: String, at: TOMLPosition) -> String? {
        let s = raw.trimmingCharacters(in: .whitespaces)
        if s.isEmpty { error("cannot be empty", key, at); return nil }
        if s.unicodeScalars.contains(where: { $0.value < 0x20 || $0.value == 0x7F }) { error("must be one line of plain text", key, at); return nil }
        if s.count > max { error("longer than \(max) characters (\(s.count))", key, at); return nil }
        return s
    }

    mutating func apply(_ spec: SettingSpec, _ value: DefaultValue) {
        let p = spec.path
        switch (p.first, value) {
        case ("theme", .string(let s)) where p[1] == "appearance": values.appearance = s
        case ("theme", .string(let s)) where p[1] == "dark_style": values.darkStyle = s
        case ("theme", .string(let s)) where p[1] == "density": values.density = Density(rawValue: s) ?? .comfortable
        case ("theme", .number(let d)) where p[1] == "text_scale": values.textScale = d
        case ("sections", .string(let s)):
            guard let id = SectionID(rawValue: p[1]) else { return }
            var t = values.section(id)
            if p[2] == "title" { t.title = s } else { t.subtitle = s }
            values.sections[id] = t
        case ("brief", .integer(let n)): values.briefCaps[p[2]] = n
        case ("freshness", .integer(let n)):
            switch p[1] {
            case "new_hours": values.freshness.new = n * 3600
            case "recent_days": values.freshness.recent = n * Freshness.day
            case "todo_days": values.freshness.todo = n * Freshness.day
            case "overdue_days": values.freshness.overdue = n * Freshness.day
            default: break
            }
        case ("knowledge", .list(let l)):
            switch p[1] {
            case "auto_save_senders": values.knowledge.autoSaveSenders = l
            case "front_matter": values.knowledge.frontMatter = l
            case "tags": values.knowledge.tags = l
            default: break
            }
        case ("knowledge", .string(let s)) where p[1] == "filename_pattern": values.knowledge.filenamePattern = s
        case ("you", .list(let l)):
            switch p[1] {
            case "languages": values.languages = l
            case "interests": values.interests = l
            case "writers": values.writers = l
            default: break
            }
        case ("accounts", .string(let s)) where p.count == 3 && p[1] == "outlook" && p[2] == "client_id": values.outlookClientID = s
        case ("travel", .bool(let b)) where p[1] == "enabled": values.travelEnabled = b
        case ("travel", .list(let l)) where p[1] == "modes": values.travelModes = TravelMode.select(l)
        case ("travel", .string(let s)) where p[1] == "from": values.travelFrom = s
        default: break
        }
    }

    mutating func relationships() {
        if let at = set["knowledge.filename_pattern"], let why = KnowledgePattern.problem(values.knowledge.filenamePattern) {
            error("the file name pattern " + why, "knowledge.filename_pattern", at)
        }
        if let at = set["accounts.outlook.client_id"], let id = values.outlookClientID,
           id.wholeMatch(of: /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/) == nil {
            values.outlookClientID = nil
            error("\"\(id)\" is not an application (client) id; copy the GUID from the app's Overview page in Microsoft Entra",
                  "accounts.outlook.client_id", at)
        }
        let w = values.freshness
        if w.new > w.recent {
            let key = set["freshness.new_hours"] != nil ? "freshness.new_hours" : "freshness.recent_days"
            error("new_hours (\(w.new / 3600)) must be at most recent_days × 24 (\(w.recent / 3600)): New mail is a part of Recent",
                  key, set[key] ?? TOMLPosition(line: 1, column: 1))
        }
    }
}
