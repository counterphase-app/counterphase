import AppKit
import Charts
import CounterphaseCore
import SwiftUI

struct StatsSection: View {
    @Environment(\.apPalette) private var palette
    @State private var snapshot = StatsSnapshot()
    @State private var today = Date()
    @State private var loadFailed = false
    let shell: ShellModel

    private var tint: Color { ChipHue.blue.color(palette) }
    private var calendar: Calendar { shell.readingStats.calendar }

    var body: some View {
        let folded = shell.extras.isFolded(.stats)
        let day = ReadingStats.day(today, calendar: calendar)
        let seconds = snapshot.reading.filter { $0.day == day }.reduce(0) { $0 + $1.seconds }
        VStack(alignment: .leading, spacing: 8) {
            ExtrasSectionHeader(section: .stats, count: nil, tint: tint, folded: folded,
                                toggle: { shell.extras.toggleFold(.stats) }) {
                if folded, seconds > 0 { SectionTag(text: StatsCard.duration(seconds), tint: tint) }
            }
            if !folded {
                if loadFailed {
                    Text("Stats are unavailable right now.")
                        .font(APType.meta).foregroundStyle(palette.dim)
                } else {
                    StatsCard(snapshot: snapshot, today: today, calendar: calendar)
                }
            }
        }
        .task(id: day) {
            guard let store = shell.readingStats.store,
                  let first = ReadingStats.lastDays(30, endingAt: today, calendar: calendar).first else { return }
            do {
                for try await value in store.observeStats(from: first, through: day) {
                    snapshot = value
                    loadFailed = false
                }
            } catch {
                if !Task.isCancelled { loadFailed = true }
            }
        }
        .onAppear { today = Date() }
        .onReceive(NotificationCenter.default.publisher(for: .NSCalendarDayChanged)) { _ in today = Date() }
        .onReceive(NotificationCenter.default.publisher(for: .NSSystemTimeZoneDidChange)) { _ in today = Date() }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in today = Date() }
    }
}

private struct StatsCard: View {
    @Environment(\.apPalette) private var palette
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var expanded = false
    @State private var period = 7
    let snapshot: StatsSnapshot
    let today: Date
    let calendar: Calendar

    private var tint: Color { ChipHue.blue.color(palette) }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            summary
            if expanded {
                let days = ReadingStats.lastDays(period, endingAt: today, calendar: calendar)
                let first = days.first ?? ""
                let reading = snapshot.reading.filter { $0.day >= first }
                let mail = snapshot.mail.filter { $0.day >= first }
                Picker("Period", selection: $period) {
                    Text("7 days").tag(7)
                    Text("30 days").tag(30)
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                readingTrend(reading, days: days)
                breakdown(reading)
                mailTrend(mail, days: days)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(tint.opacity(palette.isDark ? 0.09 : 0.055), in: RoundedRectangle(cornerRadius: APRadius.group))
        .overlay {
            RoundedRectangle(cornerRadius: APRadius.group).strokeBorder(tint.opacity(0.24))
                .allowsHitTesting(false)
        }
    }

    private var summary: some View {
        let day = ReadingStats.day(today, calendar: calendar)
        let seconds = snapshot.reading.filter { $0.day == day }.reduce(0) { $0 + $1.seconds }
        let mail = snapshot.mail.filter { $0.day == day }
        return Button {
            withAnimation(reduceMotion ? nil : .snappy(duration: 0.2)) { expanded.toggle() }
        } label: {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                metric("Read today", Self.duration(seconds))
                metric("Sent today", "\(total(.sent, in: mail))")
                metric("Archived today", "\(total(.archived, in: mail))")
                Image(systemName: expanded ? "chevron.down" : "chevron.right")
                    .font(.system(size: 9, weight: .semibold)).foregroundStyle(palette.dim)
                    .accessibilityHidden(true)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityHint(expanded ? "Hide trends and breakdowns" : "Show trends and breakdowns")
        .apHelp("Reading time and mail actions on this Mac.")
    }

    private func metric(_ label: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(value).font(.system(size: 15, weight: .semibold).monospacedDigit())
                .foregroundStyle(palette.ink).lineLimit(1).minimumScaleFactor(0.7)
            Text(label).font(.system(size: 10)).foregroundStyle(palette.dim)
                .lineLimit(2)
        }
        .frame(maxWidth: .infinity, alignment: .topLeading)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(label), \(value)")
    }

    private func readingTrend(_ stats: [ReadingStat], days: [String]) -> some View {
        let points = zip(days, ReadingStats.series(stats, days: days)).map { DayValue(day: $0, value: $1) }
        return VStack(alignment: .leading, spacing: 6) {
            heading("Reading time (minutes)")
            if stats.isEmpty {
                Text("Reading time appears after you spend time on an item.")
                    .font(APType.meta).foregroundStyle(palette.dim)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                Chart(points) { point in
                    BarMark(x: .value("Day", point.day), y: .value("Minutes", Double(point.value) / 60))
                        .foregroundStyle(tint.opacity(0.85))
                        .cornerRadius(2)
                }
                .chartXAxis { dayAxis(days) }
                .chartYAxis { valueAxis() }
                .frame(height: 82)
                .accessibilityLabel("Daily reading time")
            }
        }
    }

    @ViewBuilder private func breakdown(_ stats: [ReadingStat]) -> some View {
        let areas = ReadingStats.byArea(stats)
        let categories = ReadingStats.byCategory(stats)
        if !areas.isEmpty {
            rows("By area", entries: areas.map {
                BreakdownRow(label: $0.key.title, seconds: $0.value, tint: areaTint($0.key))
            })
        }
        if !categories.isEmpty {
            rows("By category", entries: categories.map {
                BreakdownRow(label: categoryTitle($0.key), seconds: $0.value, tint: tint)
            })
        }
    }

    private func rows(_ title: String, entries: [BreakdownRow]) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            heading(title)
            ForEach(entries.sorted { ($1.seconds, $0.label) < ($0.seconds, $1.label) }) { entry in
                HStack(spacing: 6) {
                    Circle().fill(entry.tint).frame(width: 5, height: 5).accessibilityHidden(true)
                    Text(entry.label)
                    Spacer(minLength: 4)
                    Text(Self.duration(entry.seconds)).monospacedDigit()
                }
                .font(APType.meta).foregroundStyle(palette.text)
                .accessibilityElement(children: .combine)
            }
        }
    }

    private func mailTrend(_ stats: [MailActionStat], days: [String]) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            heading("Mail activity")
            HStack(alignment: .top, spacing: 8) {
                ForEach(StatsMailAction.allCases, id: \.self) { action in
                    metric(action.title, "\(total(action, in: stats))")
                }
            }
            if !stats.isEmpty {
                Chart {
                    ForEach(StatsMailAction.allCases, id: \.self) { action in
                        let counts = Dictionary(uniqueKeysWithValues: stats.filter { $0.action == action }.map { ($0.day, $0.count) })
                        ForEach(days, id: \.self) { day in
                            BarMark(x: .value("Day", day), y: .value("Messages", counts[day, default: 0]))
                                .foregroundStyle(by: .value("Action", action.title))
                        }
                    }
                }
                .chartForegroundStyleScale(["Sent": palette.mail, "Archived": palette.today, "Deleted": palette.dim])
                .chartXAxis { dayAxis(days) }
                .chartYAxis { valueAxis(integersOnly: true) }
                .chartLegend(position: .bottom)
                .frame(height: 108)
                .accessibilityLabel("Daily mail activity")
            }
        }
    }

    private func dayAxis(_ days: [String]) -> some AxisContent {
        let stride = period == 7 ? 3 : 7
        let labels = days.enumerated().compactMap { $0.offset.isMultiple(of: stride) && $0.offset < days.count - 2 ? $0.element : nil }
        return AxisMarks(values: labels + days.suffix(1)) { value in
            AxisValueLabel {
                if let day = value.as(String.self) {
                    let parts = day.split(separator: "-")
                    if parts.count == 3, let month = Int(parts[1]), let date = Int(parts[2]) {
                        Text("\(date)/\(month)").font(.system(size: 9)).foregroundStyle(palette.dim)
                    }
                }
            }
        }
    }

    private func valueAxis(integersOnly: Bool = false) -> some AxisContent {
        let values: AxisMarkValues = integersOnly ? .automatic(minimumStride: 1, desiredCount: 3) : .automatic(desiredCount: 3)
        return AxisMarks(position: .leading, values: values) {
            AxisGridLine().foregroundStyle(palette.line)
            AxisValueLabel().foregroundStyle(palette.dim)
        }
    }

    private func heading(_ label: String) -> some View {
        Text(label).font(.system(size: 11, weight: .semibold)).foregroundStyle(palette.ink)
    }

    private func total(_ action: StatsMailAction, in stats: [MailActionStat]) -> Int {
        stats.lazy.filter { $0.action == action }.reduce(0) { $0 + $1.count }
    }

    private func areaTint(_ area: ReadingArea) -> Color {
        switch area {
        case .brief: ShellTab.brief.tint(palette)
        case .mail: ShellTab.mail.tint(palette)
        case .agenda: ShellTab.reminders.tint(palette)
        case .feeds: ShellTab.social.tint(palette)
        case .agents: ShellTab.agents.tint(palette)
        case .readingList: ShellTab.saved.tint(palette)
        }
    }

    private func categoryTitle(_ raw: String) -> String {
        switch MailCategory(rawValue: raw) {
        case .newsletter: "Newsletters"
        case .receipt: "Receipts"
        case .delivery: "Deliveries"
        case .notification: "Notifications"
        case .promotion: "Promotions"
        case .other: "Other mail"
        case nil: raw.capitalized
        }
    }

    static func duration(_ seconds: Int) -> String {
        if seconds == 0 { return "0m" }
        if seconds < 60 { return "<1m" }
        let minutes = seconds / 60
        if minutes < 60 { return "\(minutes)m" }
        let remainder = minutes % 60
        return remainder == 0 ? "\(minutes / 60)h" : "\(minutes / 60)h \(remainder)m"
    }
}

private struct DayValue: Identifiable {
    var id: String { day }
    let day: String
    let value: Int
}

private struct BreakdownRow: Identifiable {
    var id: String { label }
    let label: String
    let seconds: Int
    let tint: Color
}

private extension StatsMailAction {
    var title: String {
        switch self {
        case .sent: "Sent"
        case .archived: "Archived"
        case .deleted: "Deleted"
        }
    }
}
