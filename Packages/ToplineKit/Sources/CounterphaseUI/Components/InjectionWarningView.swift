// Slice G: calm, short-label warning badge and banner for items flagged by `InjectionDetector`,
// plus the environment channel for recording content-free `SecurityAuditEntry` rows.

import SwiftUI
import CounterphaseCore

private struct RecordSecurityAuditKey: EnvironmentKey {
    static let defaultValue: @Sendable (SecurityAuditEntry) -> Void = { _ in }
}

extension EnvironmentValues {
    /// Records one content-free security audit entry off the main thread.
    public var recordSecurityAudit: @Sendable (SecurityAuditEntry) -> Void {
        get { self[RecordSecurityAuditKey.self] }
        set { self[RecordSecurityAuditKey.self] = newValue }
    }
}

/// Calm inline badge in a reader's sender or source line when local heuristics flag an item (7 December 2026): a small
/// neutral outline with a shield, dim text and a hairline, so it informs without alarming. Short label on screen; the
/// signal categories and the hand-over note appear on hover. The amber banner stays on the hand-over surfaces.
public struct InjectionWarningBadge: View {
    @Environment(\.apPalette) private var p
    public var assessment: InjectionAssessment

    public init(assessment: InjectionAssessment) {
        self.assessment = assessment
    }

    public var body: some View {
        if assessment.isFlagged {
            HStack(spacing: 4) {
                Image(systemName: "shield")
                    .font(.system(size: 9.5, weight: .semibold))
                Text(assessment.badgeLabel)
                    .font(.system(size: 11, weight: .medium))
                    .lineLimit(1)
            }
            .foregroundStyle(p.dim)
            .padding(.horizontal, 7)
            .padding(.vertical, 1)
            .overlay(Capsule().strokeBorder(p.line, lineWidth: 1))
            .fixedSize()
            .apHelp(assessment.badgeHelp)
            .accessibilityLabel("\(assessment.badgeLabel). \(assessment.badgeHelp)")
        }
    }
}

/// Calm one-line banner for hand-over surfaces (the inline composer and the sheet) when an item is flagged: a short
/// label and a short line on screen, the detected categories and why one-click and folder hand-over are off on hover.
public struct InjectionWarningBanner: View {
    @Environment(\.apPalette) private var p
    public var assessment: InjectionAssessment
    /// The short line beside the label; defaults to `defaultLine`.
    public var line: String?

    public static let defaultLine = "Check what goes before sending."

    public init(assessment: InjectionAssessment, line: String? = nil) {
        self.assessment = assessment
        self.line = line
    }

    public var body: some View {
        if assessment.isFlagged {
            let tint = ChipHue.amber.color(p)
            let help = [assessment.handoverWarning, assessment.badgeHelp].compactMap { $0 }.filter { !$0.isEmpty }
                .joined(separator: "\n\n")
            HStack(alignment: .firstTextBaseline, spacing: 7) {
                Image(systemName: "exclamationmark.shield")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(tint)
                Text(assessment.badgeLabel)
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(p.ink)
                    .fixedSize()
                Text(line ?? Self.defaultLine)
                    .font(.system(size: 12))
                    .foregroundStyle(p.dim)
                    .lineLimit(1).truncationMode(.tail)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(tint.opacity(0.08), in: RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(tint.opacity(0.25), lineWidth: 1))
            .apHelp(help)
            .accessibilityElement(children: .combine)
            .accessibilityHint(Text(help))
        }
    }
}
