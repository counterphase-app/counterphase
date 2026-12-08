// Optional Mini Calendar widget in the Extras side panel (8 December 2026): a compact month grid for checking
// dates and weekdays at a glance (e.g. "is 18 Feb a Thursday?"), with previous/next month arrows and click-month to
// return to today. Reacts to system timezone and day changes automatically.

import SwiftUI

struct MiniCalendarSection: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var extras: ExtrasModel
    @State private var displayedMonthOffset = 0
    @State private var today = Date()

    private var calendar: Calendar { Calendar.autoupdatingCurrent }

    private var displayedMonth: Date {
        let start = calendar.date(from: calendar.dateComponents([.year, .month], from: today)) ?? today
        return calendar.date(byAdding: .month, value: displayedMonthOffset, to: start) ?? start
    }

    var body: some View {
        let folded = extras.isFolded(.calendar)
        VStack(alignment: .leading, spacing: 8) {
            ExtrasSectionHeader(section: .calendar, count: nil, tint: p.today, folded: folded,
                                toggle: { extras.toggleFold(.calendar) })
            if !folded {
                VStack(alignment: .leading, spacing: 8) {
                    header
                    weekdayRow
                    daysGrid
                }
                .padding(10)
                .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(p.card))
                .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(p.line))
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: .NSSystemTimeZoneDidChange)) { _ in
            guard !staticRendering else { return }
            today = Date()
        }
        .onReceive(NotificationCenter.default.publisher(for: .NSCalendarDayChanged)) { _ in
            guard !staticRendering else { return }
            today = Date()
        }
    }

    private var header: some View {
        HStack(spacing: 6) {
            Button {
                displayedMonthOffset = 0
            } label: {
                Text(monthTitle)
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(p.ink)
            }
            .buttonStyle(.plain)
            .apHelp(displayedMonthOffset == 0 ? "Current month" : "Click to return to this month")
            Spacer(minLength: 4)
            Button { displayedMonthOffset -= 1 } label: {
                Image(systemName: "chevron.left")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(p.dim)
                    .frame(width: 20, height: 20)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text("Previous month"))
            Button { displayedMonthOffset += 1 } label: {
                Image(systemName: "chevron.right")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(p.dim)
                    .frame(width: 20, height: 20)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text("Next month"))
        }
    }

    private var weekdayRow: some View {
        let symbols = orderedWeekdaySymbols
        return LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 2), count: 7), spacing: 2) {
            ForEach(Array(symbols.enumerated()), id: \.offset) { _, s in
                Text(s)
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(p.faint)
                    .frame(maxWidth: .infinity)
            }
        }
    }

    private var daysGrid: some View {
        let cells = monthCells
        return LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 2), count: 7), spacing: 3) {
            ForEach(Array(cells.enumerated()), id: \.offset) { _, day in
                if let day {
                    let isToday = calendar.isDate(day, inSameDayAs: today)
                    let isWeekend = calendar.isDateInWeekend(day)
                    let num = calendar.component(.day, from: day)
                    Text("\(num)")
                        .font(.system(size: 11, weight: isToday ? .bold : .regular).monospacedDigit())
                        .foregroundStyle(isToday ? Color.white : (isWeekend ? p.dim : p.ink))
                        .frame(maxWidth: .infinity, minHeight: 20)
                        .background {
                            if isToday {
                                Circle().fill(p.today).frame(width: 20, height: 20)
                            }
                        }
                } else {
                    Color.clear.frame(height: 20)
                }
            }
        }
    }

    private var monthTitle: String {
        let f = DateFormatter()
        f.calendar = calendar
        f.timeZone = calendar.timeZone
        f.locale = Locale(identifier: "en_GB")
        f.dateFormat = "MMMM yyyy"
        return f.string(from: displayedMonth)
    }

    private var orderedWeekdaySymbols: [String] {
        // Start on Monday (ISO / UK standard) unless the user's locale prefers Sunday.
        let base = calendar.veryShortStandaloneWeekdaySymbols // 0 = Sun ... 6 = Sat
        let first = max(0, min(6, calendar.firstWeekday - 1))
        return Array(base[first...]) + Array(base[..<first])
    }

    private var monthCells: [Date?] {
        guard let range = calendar.range(of: .day, in: .month, for: displayedMonth),
              let firstOfMonth = calendar.date(from: calendar.dateComponents([.year, .month], from: displayedMonth)) else {
            return []
        }
        let weekday = calendar.component(.weekday, from: firstOfMonth) // 1 = Sun ... 7 = Sat
        let leading = (weekday - calendar.firstWeekday + 7) % 7
        var out: [Date?] = Array(repeating: nil, count: leading)
        for day in range {
            if let d = calendar.date(byAdding: .day, value: day - 1, to: firstOfMonth) {
                out.append(d)
            }
        }
        return out
    }
}
