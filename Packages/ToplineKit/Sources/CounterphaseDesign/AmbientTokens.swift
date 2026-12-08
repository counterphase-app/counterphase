// The iPhone's ambient sky and its motion (docs/proposals/2026-12-06-iphone-liquid-glass-ux-fable.md §1.1, §5).
// Hex and numbers only, like PaletteTokens, so the Mac may read them too and this file has no platform imports.

import Foundation

/// The part of the day by the sun at the device's place: dawn is 30 minutes before sunrise to 90 after, dusk 90 minutes
/// before sunset to 30 after. `SolarPhase` in CounterphaseMobileCore decides which one is now.
public enum AmbientPhase: String, Sendable, CaseIterable, Codable {
    case dawn, day, dusk, night
}

/// The sky's colours: up to three stops a phase and appearance, each 0xRRGGBB, or nil for the palette's own ground.
public enum AmbientTokens {
    /// How far down the sky reaches before it has faded into the background.
    public static let height: Double = 280
    /// The one bloom of meaning (the section that most needs you) at this strength.
    public static let bloomStrength: Double = 0.14
    /// The drift loop, and the most frames a second it may draw.
    public static let driftPeriod: Double = 24
    public static let maxFramesPerSecond: Double = 20
    /// A change of phase crossfades over this long.
    public static let phaseCrossfade: Double = 1.2

    public static func stops(_ phase: AmbientPhase, dark: Bool) -> [UInt32?] {
        switch (phase, dark) {
        case (.dawn, false): [0xFFE3CF, 0xF9D5E2, 0xDDEBFA]     // peach, rose, sky
        case (.day, false): [0xDCEBFB, 0xDDF3EE, nil]          // sky, mint, ground
        case (.dusk, false): [0xFFDDBF, 0xE6DAFA, nil]         // apricot, lilac, ground
        case (.night, false): [0xE7E6F4, nil, nil]             // lilac-grey, ground
        case (.dawn, true): [0x2A1830, 0x3A1F1C, nil]          // plum, ember, ground
        case (.day, true): [0x0B2422, 0x0E1626, nil]           // deep teal, navy, ground
        case (.dusk, true): [0x33210F, 0x22183A, nil]          // amber-brown, violet, ground
        case (.night, true): [0x141433, nil, nil]              // indigo, ground
        }
    }
}

/// Timings and thresholds shared by every animated part of the phone.
public enum MotionTokens {
    /// Layout changes (`.smooth`) and commits (`.snappy`).
    public static let layout: Double = 0.35
    public static let commit: Double = 0.28
    /// How long Undo is offered after a choice.
    public static let undoWindow: Double = 5
    /// The triage deck: a drag commits past `deckCommit` points, or a fling predicted past `deckFling`; the card turns
    /// by its offset divided by `deckRotationDivisor` degrees.
    public static let deckCommit: Double = 110
    public static let deckFling: Double = 160
    public static let deckRotationDivisor: Double = 18
}
