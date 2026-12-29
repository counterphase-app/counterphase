// The bonsai's sky and weather: a crescent moon and a few stars as the light goes, and the Brief's own weather around
// the tree for as long as it lasts (rain, snow, wind). Nothing is fetched for it: the weather is the reading the Brief
// already has for its weather chip (BonsaiWeather, BonsaiSection), and with no reading the tree has a fair, calm sky,
// so the moon and stars still come out at night.
//
// Two parts of the picture (BonsaiPart):
// - `.sky`, behind everything, holds still: the moon, the stars, and a faint cool wash in rain or snow. It changes
//   with the light (every ten minutes) and the sky, like the ground, so it is not drawn again for the breeze.
// - `.weather`, between the pot and the tree, is what moves: falling rain or snow, wind wisps, and a slow twinkle on
//   three stars. It exists only while one of those is there. Rain, snow and wind tick it at `BonsaiMotion.atmosphere`
//   (24 a second) while motion is allowed; the twinkle alone needs no more than the breeze's six. Held still (Reduce
//   Motion, Low Power Mode, an inactive window), it is one still frame with no timer: rain and snow stay where they
//   fell, the wisps rest, the stars do not twinkle.

import Foundation
import SwiftUI

public enum BonsaiAtmosphere {
    /// Wind (0…1) from which the air shows it: wisps drift across.
    public static let windy = 0.3

    /// How much of the night sky shows: 0 by day, easing in through dusk to 1 in full night (and out through dawn).
    public static func night(_ light: BonsaiLight) -> Double {
        BonsaiLight.smooth(0.2, 0.9, 1 - light.day)
    }

    /// How much of the stars the sky lets through: all on a clear (or unknown) night, a few through cloud, none in
    /// rain or snow.
    public static func stars(_ sky: BonsaiSky?) -> Double {
        switch sky {
        case nil, .clear?: 1
        case .cloudy?: 0.3
        case .mist?, .drizzle?: 0.15
        case .rain?, .snow?: 0
        }
    }

    /// How much of the moon shows: faint behind cloud and falling weather, never quite gone.
    public static func moon(_ sky: BonsaiSky?) -> Double {
        switch sky {
        case nil, .clear?: 1
        case .cloudy?: 0.5
        case .mist?, .drizzle?: 0.35
        case .rain?, .snow?: 0.2
        }
    }

    /// Whether the weather moves the air on its own: rain or snow falling, or wind.
    public static func animates(_ weather: BonsaiWeather?) -> Bool {
        guard let weather else { return false }
        return weather.sky.falls || weather.wind >= windy
    }

    /// Whether a scene has anything in its `.weather` part. `ambient` nil (held still) leaves out the twinkle, which is
    /// nothing but movement.
    public static func hasWeather(_ scene: BonsaiScene) -> Bool {
        if scene.sky?.falls == true || scene.wind >= windy { return true }
        return scene.ambient != nil && stars(scene.sky) * night(scene.light) > 0.02
    }

    /// The stars, in tile space, with their radius: a loose band in the upper sky, clear of the crown.
    static let starField: [(x: CGFloat, y: CGFloat, r: CGFloat)] = [
        (8, 9, 0.55), (17, 4.5, 0.4), (24, 15, 0.7), (33, 6, 0.45), (41, 11.5, 0.35), (49, 3.8, 0.6),
        (57, 13, 0.4), (64, 6.5, 0.5), (73, 20, 0.45), (80, 8, 0.65), (12, 24, 0.35), (78, 29, 0.4),
    ]
    /// The stars that twinkle (indices into `starField`), and their slow periods in seconds.
    static let twinklers: [(index: Int, period: Double)] = [(2, 5.3), (5, 7.1), (9, 6.2)]
}

extension BonsaiArt.Builder {
    /// The moon's centre: it hangs opposite the sun's side, so in the evening (the sun in the west, right) it is in
    /// the east (left), and before dawn in the west.
    var moonCentre: CGPoint { CGPoint(x: scene.light.sun > 0 ? 17 : 71, y: 13) }

    // MARK: Sky (still)

    mutating func skyBackdrop() {
        // A faint cool wash in the upper sky when the weather is grey: three stacked layers, so it fades out at the edge.
        let wash: BonsaiColor?
        switch scene.sky {
        case .rain?, .drizzle?: wash = BonsaiColor(scene.dark ? 0x6E8FB0 : 0x5E7A96, (scene.dark ? 0.06 : 0.05) * (scene.sky == .rain ? 1 : 0.75))
        case .snow?: wash = BonsaiColor(scene.dark ? 0xDCE8F4 : 0xA9BFD6, scene.dark ? 0.04 : 0.07)
        case .cloudy?, .mist?: wash = BonsaiColor(0x8E9AA8, 0.035)
        case .clear?, nil: wash = nil
        }
        if let wash {
            for rect in [CGRect(x: 0, y: 0, width: 88, height: 56), CGRect(x: 7, y: 2, width: 74, height: 40), CGRect(x: 15, y: 4, width: 58, height: 26)] {
                fill(Path(ellipseIn: rect), wash.alpha(0.36))
            }
        }

        let n = BonsaiAtmosphere.night(scene.light)
        guard n > 0.02 else { return }

        // The moon: a soft glow and a crisp crescent.
        let m = BonsaiAtmosphere.moon(scene.sky) * n
        let c = moonCentre
        let glow = BonsaiColor(scene.dark ? 0xFFF1C9 : 0xF3D48A)
        fill(Path(ellipseIn: CGRect(x: c.x - 10, y: c.y - 10, width: 20, height: 20)), glow.alpha((scene.dark ? 0.035 : 0.07) * m))
        fill(Path(ellipseIn: CGRect(x: c.x - 7, y: c.y - 7, width: 14, height: 14)), glow.alpha((scene.dark ? 0.09 : 0.14) * m))
        let r: CGFloat = 5
        let disc = Path(ellipseIn: CGRect(x: c.x - r, y: c.y - r, width: r * 2, height: r * 2))
        let side: CGFloat = scene.light.sun > 0 ? -1 : 1   // the bite on the side away from the sun
        let bite = Path(ellipseIn: CGRect(x: c.x - r * 0.92 + 2.6 * side, y: c.y - r * 0.92 - 1.5, width: r * 1.84, height: r * 1.84))
        fill(disc.subtracting(bite), BonsaiColor(scene.dark ? 0xF4E9C8 : 0xE0B655, 0.92 * m))

        // The stars.
        let s = BonsaiAtmosphere.stars(scene.sky) * n
        guard s > 0.02 else { return }
        var dots = Path()
        for star in BonsaiAtmosphere.starField where hypot(star.x - c.x, star.y - c.y) > 10 {
            dots.addEllipse(in: CGRect(x: star.x - star.r, y: star.y - star.r, width: star.r * 2, height: star.r * 2))
        }
        fill(dots, starColour.alpha((scene.dark ? 0.8 : 0.6) * s))
    }

    var starColour: BonsaiColor { BonsaiColor(scene.dark ? 0xFFF4D6 : 0x7C84AE) }

    // MARK: Weather (moves)

    mutating func weather() {
        let t = scene.ambient ?? 0
        if scene.sky == .rain || scene.sky == .drizzle { steadyRain(t) }
        if scene.sky == .snow { steadySnow(t) }
        if scene.wind >= BonsaiAtmosphere.windy { wisps(t) }
        if let time = scene.ambient { twinkle(time) }
    }

    /// Rain falling gently the whole time it rains, softer than a passing shower (BonsaiEvents), with a few drops
    /// ringing on the stand.
    mutating func steadyRain(_ t: Double) {
        let heavy = scene.sky == .rain
        let count = heavy ? 11 : 7
        let speed: Double = heavy ? 70 : 48
        let length: CGFloat = heavy ? 4 : 3
        let slant: CGFloat = 3 + CGFloat(scene.wind) * 12
        let dx = slant / 104 * length
        let span = 110.0
        var drops = Path()
        for i in 0..<count {
            let hx = BonsaiArt.hash(i, 311), hy = BonsaiArt.hash(i, 337), hs = BonsaiArt.hash(i, 353)
            let y = CGFloat((t * speed * (0.85 + 0.3 * Double(hs)) + Double(hy) * span).truncatingRemainder(dividingBy: span)) - 6
            guard y > length + 1, y < 93 else { continue }
            let x = 4 + (hx * 80 + (y / 104) * slant).truncatingRemainder(dividingBy: 80)
            drops.move(to: CGPoint(x: min(85, max(3, x)), y: y))
            drops.addLine(to: CGPoint(x: min(85, max(3, x - dx)), y: y - length))
        }
        stroke(drops, BonsaiColor(scene.dark ? 0xA9CDEE : 0x6F9CC4, heavy ? 0.5 : 0.42), heavy ? 0.5 : 0.42)

        // A drop or two rings on the stand.
        var rings = Path()
        let spots: [(x: CGFloat, phase: Double)] = [(28, 0.1), (47, 0.55), (61, 0.8)]
        for spot in spots.prefix(heavy ? 3 : 2) {
            let u = CGFloat((t / 1.6 + spot.phase).truncatingRemainder(dividingBy: 1))
            guard u > 0.05, u < 0.7 else { continue }
            let radius = 0.8 + 2.4 * u
            rings.addEllipse(in: CGRect(x: spot.x - radius, y: 93.9 - radius * 0.22, width: radius * 2, height: radius * 0.44))
        }
        if !rings.isEmpty { stroke(rings, BonsaiColor(scene.dark ? 0xC6E2FA : 0x6F9CC4, 0.3), 0.36) }
    }

    /// Snow drifting down slowly, in two depths, carried by the wind.
    mutating func steadySnow(_ t: Double) {
        let span = 104.0
        let drift = 1.5 + 12 * scene.wind
        var far = Path(), near = Path()
        for i in 0..<12 {
            let hx = BonsaiArt.hash(i, 419), hy = BonsaiArt.hash(i, 433), hs = BonsaiArt.hash(i, 449)
            let y = CGFloat((t * (4.5 + 3.5 * Double(hs)) + Double(hy) * span).truncatingRemainder(dividingBy: span)) - 3
            guard y > 2, y < 93 else { continue }
            let carried = (Double(hx) * 78 + t * drift * (0.7 + 0.5 * Double(hs))).truncatingRemainder(dividingBy: 78)
            let x = min(84, max(4, 5 + CGFloat(carried) + 2.2 * sin(CGFloat(t) * 0.7 + CGFloat(i) * 1.9)))
            let r = 0.45 + 0.6 * hs
            let rect = CGRect(x: x - r, y: y - r, width: r * 2, height: r * 2)
            if i % 3 == 0 { near.addEllipse(in: rect) } else { far.addEllipse(in: rect) }
        }
        let base = scene.dark ? BonsaiColor(0xFFFFFF) : BonsaiColor(0x9FB4CB)
        fill(far, base.alpha(0.45))
        fill(near, base.alpha(0.75))
    }

    /// Two or three curved wisps drifting across with the wind, each fading in and out as it crosses.
    mutating func wisps(_ t: Double) {
        let w = CGFloat(min(1, scene.wind))
        let count = w > 0.7 ? 3 : 2
        let tone = BonsaiColor(scene.dark ? 0xD5E2EE : 0x8DA3B5)
        for i in 0..<count {
            let length: CGFloat = 16 + 6 * BonsaiArt.hash(i, 503)
            let travel = 80 - length - 4      // from x 4 to 84 − its length − the curl
            let speed = 10 + 18 * Double(w)
            let u = CGFloat(((t * speed / Double(travel)) + Double(BonsaiArt.hash(i, 521))).truncatingRemainder(dividingBy: 1))
            let x = 4 + travel * u
            let y: CGFloat = [24, 46, 34][i] + 2 * sin(CGFloat(t) * 0.6 + CGFloat(i))
            var path = Path()
            path.move(to: CGPoint(x: x, y: y))
            path.addQuadCurve(to: CGPoint(x: x + length, y: y - 1.5), control: CGPoint(x: x + length / 2, y: y + 2.4))
            path.addQuadCurve(to: CGPoint(x: x + length + 2.6, y: y - 4.2), control: CGPoint(x: x + length + 3.2, y: y - 1.2))
            let fade = Double(sin(.pi * u))
            stroke(path, tone.alpha((scene.dark ? 0.4 : 0.5) * Double(0.55 + 0.45 * w) * fade), 0.5)
        }
    }

    /// Three stars brighten and fade, slowly, as a small four-pointed glint over the dot.
    mutating func twinkle(_ t: Double) {
        let s = BonsaiAtmosphere.stars(scene.sky) * BonsaiAtmosphere.night(scene.light)
        guard s > 0.02 else { return }
        let c = moonCentre
        var glints = Path()
        for tw in BonsaiAtmosphere.twinklers {
            let star = BonsaiAtmosphere.starField[tw.index]
            guard hypot(star.x - c.x, star.y - c.y) > 10 else { continue }
            let pulse = pow(sin(.pi * (t / tw.period + Double(tw.index) * 0.37)), 2)
            let r = star.r + 1.3 * CGFloat(pulse)
            BonsaiArt.Builder.star(&glints, at: CGPoint(x: star.x, y: star.y), r: r)
        }
        if !glints.isEmpty { fill(glints, starColour.alpha((scene.dark ? 0.7 : 0.5) * s)) }
    }
}
