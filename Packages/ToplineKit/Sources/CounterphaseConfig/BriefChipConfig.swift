// The chips in counterphase.toml: `[[brief.chips]]`, or `[[side.items]]` (the same fields; the preferred spelling since
// the top bar moved to the side panel on 4 December 2026; both are read, `brief.chips` for good). When the file lists
// chips, its list is the record (in file order, or by `order`); Settings' list returns when the file drops them. Where
// each shows is the app's rule: the first weather chip on the Brief, the local clock as the time on the date line, the
// rest in the side panel's Clocks, Weather, Markets, Countdowns and Trips. The file cannot pin anything to the Brief. A chip that fetches still waits for its
// site's OK in the app; keys never go in this file (a keyed source reads its key from the Keychain).

import Foundation
import CounterphaseCore

extension ConfigCatalogue {
    public static let maxBriefChips = 12

    public static let briefChipFields: [SettingSpec] = {
        var out = [
            SettingSpec(["brief", "chips", "kind"], .choice(BriefChipKind.allCases.map(\.rawValue)), nil,
                        "Required. " + BriefChipKind.allCases.map { "\($0.rawValue) (\($0.blurb.dropLast()))" }.joined(separator: "; ") + "."),
            SettingSpec(["brief", "chips", "order"], .integer(0...99), nil, "Position within its side-panel section (Clocks, Weather, Markets, Countdowns, Trips), lowest first; unset, file order."),
        ]
        for f in BriefChipField.allCases {
            let kind: SettingKind = f == .since ? .boolean : .text(maxLength: f == .label ? 24 : 60)
            out.append(SettingSpec(["brief", "chips", f.rawValue], kind, nil, f.help))
        }
        return out
    }()
}

enum BriefChipConfigParser {
    static let fieldNames = ConfigCatalogue.briefChipFields.map { $0.path[2] }
    static let secretWords: Set<String> = ["key", "api_key", "apikey", "secret", "token", "password", "client_secret"]

    /// The chips of a `brief.chips` node, in bar order, and every issue found.
    static func parse(_ node: TOMLNode, keyPosition: TOMLPosition, name table: String = "brief.chips") -> ([BriefChipSpec], [ConfigIssue]) {
        var issues: [ConfigIssue] = []
        func err(_ m: String, _ key: String, _ at: TOMLPosition) { issues.append(ConfigIssue(.error, m, key: key, at: at)) }
        guard case .array(let list) = node.value else {
            err("expected one or more [[\(table)]] tables, found \(node.value.typeName)", table, keyPosition)
            return ([], issues)
        }
        if list.count > ConfigCatalogue.maxBriefChips {
            err("at most \(ConfigCatalogue.maxBriefChips) chips, found \(list.count)", table, keyPosition)
        }
        var found: [(order: Int, n: Int, spec: BriefChipSpec)] = []
        var seen: [String: Int] = [:]
        for (n, entry) in list.enumerated() {
            let key = "\(table)[\(n + 1)]"
            guard case .table(let t) = entry.value else {
                err("each chip is a table ([[\(table)]] with kind = …), found \(entry.value.typeName)", key, entry.position)
                continue
            }
            let before = issues.count
            var spec = BriefChipSpec(.clock)
            var kindSet = false
            var order = 100 + n
            for name in t.keys {
                let v = t[name]!, at = t.keyPositions[name] ?? v.position, k = "\(key).\(name)"
                if secretWords.contains(name.lowercased()) {
                    err("keys never go in this file. Add a source's key from the chip's form; it is kept in the Keychain", k, at)
                    continue
                }
                switch name {
                case "kind":
                    guard case .string(let s) = v.value, let kind = BriefChipKind(rawValue: s) else {
                        err("kind is one of " + BriefChipKind.allCases.map(\.rawValue).joined(separator: ", "), k, at); continue
                    }
                    spec.kind = kind; kindSet = true
                case "order":
                    guard case .integer(let i) = v.value, (0...99).contains(i) else { err("expected an integer 0–99", k, at); continue }
                    order = Int(i)
                case "since":
                    guard case .bool(let b) = v.value else { err("expected true or false, found \(v.value.typeName)", k, at); continue }
                    spec.since = b
                default:
                    guard let field = BriefChipField(rawValue: name) else {
                        let hint = ConfigValidator.suggestion(for: name, among: fieldNames).map { " Did you mean '\($0)'?" } ?? ""
                        err("unknown key in [[\(table)]].\(hint)", k, at); continue
                    }
                    guard case .string(let s) = v.value else { err("expected a string, found \(v.value.typeName)", k, at); continue }
                    let clean = s.trimmingCharacters(in: .whitespaces)
                    if clean.count > (field == .label ? 24 : 60) || clean.unicodeScalars.contains(where: { $0.value < 0x20 || $0.value == 0x7F }) {
                        err("must be one short line (at most \(field == .label ? 24 : 60) characters)", k, at); continue
                    }
                    if field == .provider, FlightProvider(rawValue: clean.lowercased())?.selectable != true {
                        err("provider is one of " + FlightProvider.offered.map(\.rawValue).joined(separator: ", "), k, at); continue
                    }
                    spec.set(field, clean)
                }
            }
            if !kindSet && !t.keys.contains("kind") { err("every chip needs a kind", key, entry.position) }
            guard issues.count == before || !issues[before...].contains(where: { $0.severity == .error }) else { continue }
            // Settings that do not belong to this kind are ignored, with a warning.
            for name in t.keys {
                if let f = BriefChipField(rawValue: name), !spec.kind.fields.contains(f) {
                    issues.append(ConfigIssue(.warning, "\(spec.kind.rawValue) chips ignore '\(name)'", key: "\(key).\(name)",
                                              at: t.keyPositions[name] ?? entry.position))
                    spec.set(f, nil)
                }
            }
            if let problem = spec.problem { err(problem, key, entry.position); continue }
            if let first = seen[spec.id] { err("the same chip as line \(first); list each chip once", key, entry.position); continue }
            seen[spec.id] = entry.position.line
            found.append((order, n, spec))
        }
        if found.filter({ $0.spec.kind == .clock }).count > 1 { err("one local clock at most", table, keyPosition) }
        return (found.sorted { ($0.order, $0.n) < ($1.order, $1.n) }.map(\.spec), issues)
    }

    /// `[[brief.chips]]` then `[[side.items]]`, each item once, at most twelve.
    static func merged(_ first: [BriefChipSpec], _ second: [BriefChipSpec]?) -> [BriefChipSpec] {
        var seen = Set<String>()
        let all = (first + (second ?? [])).filter { seen.insert($0.id).inserted }
        return Array(all.prefix(ConfigCatalogue.maxBriefChips))
    }

    // MARK: Generated files

    static var example: String {
        """

        # Clocks, weather, rates, countdowns and flights: repeat [[side.items]] (or the older [[brief.chips]]) for each.
        # The first weather item is the Brief's; the rest show in the side panel. When the file lists items, this list
        # wins; remove them all to go back to Settings. An item that fetches still asks for your OK in the app. Never keys.
        # [[brief.chips]]
        # kind = "clock"
        # [[brief.chips]]
        # kind = "world_clock"
        # zone = "America/New_York"
        # [[brief.chips]]
        # kind = "countdown"
        # label = "Holiday"
        # date = "2026-12-24"
        # [[brief.chips]]
        # kind = "currency"
        # from = "GBP"
        # to = "EUR"

        """
    }

    static var schema: [String: Any] {
        var props: [String: Any] = [:]
        for spec in ConfigCatalogue.briefChipFields {
            let name = spec.path[2]
            var leaf: [String: Any] = ["description": spec.help]
            switch spec.kind {
            case .choice(let options): leaf["enum"] = options
            case .boolean: leaf["type"] = "boolean"
            case .integer(let r): leaf["type"] = "integer"; leaf["minimum"] = r.lowerBound; leaf["maximum"] = r.upperBound
            default: leaf["type"] = "string"; leaf["maxLength"] = name == "label" ? 24 : 60
            }
            if name == "provider" { leaf["enum"] = FlightProvider.offered.map(\.rawValue) }
            props[name] = leaf
        }
        return [
            "description": "Clocks, weather, rates, countdowns and flights, as [[brief.chips]] or [[side.items]] tables. When present, this list wins. Never keys.",
            "type": "array", "maxItems": ConfigCatalogue.maxBriefChips,
            "items": ["type": "object", "additionalProperties": false, "required": ["kind"], "properties": props] as [String: Any],
        ]
    }

    static var markdown: String {
        var out = """

            ## Side panel items (`[[side.items]]`, or `[[brief.chips]]`)

            Clocks, weather, rates, countdowns and flights. `[[side.items]]` is the preferred spelling since 4 December 2026; `[[brief.chips]]` keeps working and both lists are read. The first weather item is the Brief's weather and the local clock is the time on the Brief's date line; every other item shows in its side-panel section (Clocks, Weather, Markets, Countdowns, Trips), in file order (or by `order`). Nothing can be pinned to the Brief: a flight or a countdown joins Today by itself on its day. When the file lists items, its list wins; remove them all and what you set up in the app returns. Precedence: file > Settings > defaults (the local clock only). A chip that fetches (weather, currency, crypto, stock, a live flight) still needs its site's OK in the app before anything is sent; keys for keyed sources stay in the Keychain and never go in this file.

            | Key | Type | What it does |
            | --- | --- | --- |

            """
        for spec in ConfigCatalogue.briefChipFields {
            out += "| `\(spec.path[2])` | \(spec.kind.typeLabel) | \(spec.help) |\n"
        }
        out += """

            Which keys each kind reads: \(BriefChipKind.allCases.map { "`\($0.rawValue)`: " + ($0.fields.isEmpty ? "none" : $0.fields.map { "`\($0.rawValue)`" }.joined(separator: ", ")) }.joined(separator: "; ")).

            ```toml
            [[brief.chips]]
            kind = "clock"

            [[brief.chips]]
            kind = "world_clock"
            zone = "Asia/Tokyo"

            [[brief.chips]]
            kind = "countdown"
            label = "Holiday"
            date = "2026-12-24"

            [[brief.chips]]
            kind = "flight"
            flight = "BA117"
            date = "2026-12-20"
            time = "08:25"
            ```

            """
        return out
    }
}
