// The bonsai, drawn. Original artwork made of paths: a stand, a pot, a tapering trunk and branches, and foliage as
// cloud pads (juniper) or dabs of colour (maple leaves, cherry blossom). Nothing is loaded from disk and there are no
// images, blurs or gradients: a tree is about forty flat fills, so a frame costs next to nothing.
//
// `BonsaiArt.shapes` turns a scene (style, growth, droop, light, season) into shapes in a fixed 88 × 104 space; `draw`
// scales them into a Canvas. The same shapes can be filled into a bitmap, which is how the cost is measured
// (BonsaiCostTests).
//
// A picture is three parts, so that a breeze costs almost nothing. The ground (shadow, stand, pot) and the tree are
// drawn only when something about them changes: the light every ten minutes, a drink, growth. The breeze does not
// redraw the tree at all; it leans the finished picture a hair (`BonsaiMotion.lean`, a transform on its layer). Only
// the air is drawn as it moves, and only while something is in it: the watering can, or one of the rare events in
// BonsaiEvents.swift (a leaf, a butterfly, a bee, a firefly, a few drops of rain, snow, a glint, mist, a small bird
// that perches for a moment). Each is a handful of small shapes; the rest of the time that layer does not exist.
//
// The sky (moon and stars at night, a faint wash in grey weather) is a still part like the ground; steady rain, snow,
// wind wisps and twinkling stars are a `.weather` part that exists only while there is weather (BonsaiAtmosphere.swift).
//
// Seasonal life that stays put is drawn with the tree, so it costs nothing to keep: buds on the maple and fresh tips on
// the juniper in spring. In companion mode (BonsaiPet.swift) the pot has a small face and a happy tree a few sparkles,
// also drawn with the ground and the tree; its care reactions are the drink's short burst in the air layer.

import SwiftUI

/// Everything a picture of one tree depends on.
public struct BonsaiScene: Sendable, Hashable {
    public var style: BonsaiStyle
    /// `BonsaiCare.growth`: 0 a sapling … 6 full grown.
    public var growth: Double
    /// `BonsaiCare.droop`: 0 fresh … 1 a bit droopy.
    public var droop: Double
    public var light: BonsaiLight
    /// `BonsaiYear.phase`.
    public var year: Double
    /// Drawn for a dark background.
    public var dark: Bool
    /// The sky from the Brief's weather, for what stays put: snow lying on the pot and the stand. Nil: no reading.
    public var sky: BonsaiSky?
    /// What is in the air right now (BonsaiEvents); nil when nothing is, which is nearly always.
    public var air: BonsaiAir?
    /// Damp soil, 0…1.
    public var wet: Double
    /// A drink in progress, 0…1; nil when none.
    public var pour: Double?
    /// True during a drink that unlocked a new growth stage (for a short growth pulse).
    public var grew: Bool = false
    /// Companion mode (BonsaiPet.swift): the face on the pot and, when happy, a few sparkles. Nil: the calm tree.
    public var pet: BonsaiPetLook?
    /// During `pour`, what is being done when it is not a plain drink: a mist, a trim, some sun (companion mode).
    public var care: BonsaiCareAction?
    /// During `pour`, companion mode's heart or leaf popping up.
    public var carePop: Bool = false
    /// The wind from the Brief's weather, 0 calm … 1 strong, for the `.weather` part's wisps and slanting rain. The
    /// view sets it on that part's copy only, so the cached ground, sky and tree do not depend on it.
    public var wind: Double = 0
    /// Seconds (any steady clock) for the `.weather` part's falling rain and snow, wisps and twinkle; nil holds it as
    /// one still frame (Reduce Motion, Low Power Mode, an inactive window, a static render).
    public var ambient: Double?

    public init(style: BonsaiStyle, growth: Double = 4, droop: Double = 0, light: BonsaiLight = .noon, year: Double = 0.45,
                dark: Bool = false, sky: BonsaiSky? = nil, air: BonsaiAir? = nil, wet: Double = 0, pour: Double? = nil,
                grew: Bool = false, pet: BonsaiPetLook? = nil, care: BonsaiCareAction? = nil, carePop: Bool = false,
                wind: Double = 0, ambient: Double? = nil) {
        self.style = style; self.growth = growth; self.droop = droop; self.light = light; self.year = year
        self.dark = dark; self.sky = sky; self.air = air; self.wet = wet; self.pour = pour; self.grew = grew
        self.pet = pet; self.care = care; self.carePop = carePop
        self.wind = min(1, max(0, wind)); self.ambient = ambient
    }
}

/// One flat fill (or a thin line when `line` is set).
public struct BonsaiShape {
    public var path: Path
    public var color: BonsaiColor
    public var line: CGFloat?
}

/// The parts of a picture, back to front (see the note at the top, and BonsaiAtmosphere.swift for the sky and the
/// weather).
public enum BonsaiPart: Sendable, Hashable, CaseIterable {
    case sky, ground, weather, tree, air
}

public enum BonsaiArt {
    /// The space the shapes are built in: one tile at scale 1.
    public static let space = BonsaiLayout.tile

    /// How the 88 × 104 space sits in a view of `size`: scaled to fit, centred, standing on the bottom edge.
    public static func fit(_ size: CGSize) -> (scale: CGFloat, origin: CGPoint) {
        let k = min(size.width / space.width, size.height / space.height)
        return (k, CGPoint(x: (size.width - space.width * k) / 2, y: size.height - space.height * k))
    }

    /// The height of the soil line in a view of `size`: what the tree leans about.
    public static func rootLine(in size: CGSize) -> CGFloat {
        let f = fit(size)
        return f.origin.y + rootY * f.scale
    }

    static let rootY: CGFloat = 79.5

    /// Draws a scene (all of it, or one part) to fill `size`.
    public static func draw(_ scene: BonsaiScene, part: BonsaiPart? = nil, in context: inout GraphicsContext, size: CGSize) {
        let f = fit(size)
        context.translateBy(x: f.origin.x, y: f.origin.y)
        context.scaleBy(x: f.scale, y: f.scale)
        for s in shapes(scene, part: part) {
            if let w = s.line {
                context.stroke(s.path, with: .color(s.color.color), style: StrokeStyle(lineWidth: w, lineCap: .round))
            } else {
                context.fill(s.path, with: .color(s.color.color))
            }
        }
    }

    // MARK: The scene

    /// The shapes of one part, or of the whole picture back to front.
    public static func shapes(_ scene: BonsaiScene, part: BonsaiPart? = nil) -> [BonsaiShape] {
        var b = Builder(scene)
        if part == nil || part == .sky {
            b.skyBackdrop()
        }
        if part == nil || part == .ground {
            b.sunlight()
            b.shadow()
            b.stand()
            b.pot()
            b.fallen()
        }
        if part == nil || part == .weather {
            b.weather()
        }
        if part == nil || part == .tree {
            b.tree()
        }
        if part == nil || part == .air {
            b.air()
            b.pouring()
        }
        return b.out
    }

    /// Whether anything is in the air: when not, that part is not drawn at all.
    public static func hasAir(_ scene: BonsaiScene) -> Bool { scene.air != nil || scene.pour != nil }

    /// Whether the weather part has anything in it: when not, it is not drawn at all.
    public static func hasWeather(_ scene: BonsaiScene) -> Bool { BonsaiAtmosphere.hasWeather(scene) }

    // MARK: Plans

    /// A branch in tree space: the root is the origin, up is negative y.
    struct Branch {
        /// Where it leaves the trunk, 0 the root … 1 the tip.
        var at: CGFloat
        var tip: CGPoint
        /// How far the middle bows off the straight line (positive bows upward).
        var bow: CGFloat
        var width: CGFloat
        /// The growth stage it arrives at.
        var stage: Int
        /// The foliage at its tip, as half-width and half-height.
        var pad: CGSize
    }

    struct Plan {
        var trunk: [CGPoint]          // four Bézier points
        var girth: (CGFloat, CGFloat) // width at the root and at the tip
        var apex: CGSize
        var branches: [Branch]
        var lean: CGFloat             // which way the top nods when it droops
    }

    static func plan(_ style: BonsaiStyle) -> Plan {
        switch style {
        case .juniper:
            Plan(trunk: [p(0, 0), p(-11, -17), p(13, -30), p(1, -50)], girth: (7.4, 2.0), apex: CGSize(width: 12.5, height: 6.4),
                 branches: [
                    Branch(at: 0.46, tip: p(21, -29), bow: 3.5, width: 2.6, stage: 0, pad: CGSize(width: 11.5, height: 5.6)),
                    Branch(at: 0.62, tip: p(-17, -40), bow: 3, width: 2.2, stage: 1, pad: CGSize(width: 10.5, height: 5.2)),
                    Branch(at: 0.30, tip: p(-23, -19), bow: 3.5, width: 2.4, stage: 2, pad: CGSize(width: 10.5, height: 5.2)),
                    Branch(at: 0.78, tip: p(16, -45), bow: 2, width: 1.8, stage: 3, pad: CGSize(width: 8.5, height: 4.6)),
                    Branch(at: 0.86, tip: p(-9, -53), bow: 1.5, width: 1.5, stage: 4, pad: CGSize(width: 7.5, height: 4.2)),
                    Branch(at: 0.24, tip: p(27, -15), bow: 3, width: 2.0, stage: 5, pad: CGSize(width: 9.5, height: 4.8)),
                    Branch(at: 0.94, tip: p(9, -58), bow: 1, width: 1.3, stage: 6, pad: CGSize(width: 7, height: 4)),
                 ], lean: 1)
        case .maple:
            Plan(trunk: [p(0, 0), p(6, -13), p(-7, -25), p(-1, -39)], girth: (6.2, 2.0), apex: CGSize(width: 13, height: 9.5),
                 branches: [
                    Branch(at: 0.55, tip: p(15, -37), bow: 2.5, width: 2.2, stage: 0, pad: CGSize(width: 11.5, height: 8.5)),
                    Branch(at: 0.62, tip: p(-16, -39), bow: 2.5, width: 2.2, stage: 1, pad: CGSize(width: 11.5, height: 8.5)),
                    Branch(at: 0.38, tip: p(22, -25), bow: 3, width: 2.0, stage: 2, pad: CGSize(width: 9.5, height: 6.8)),
                    Branch(at: 0.42, tip: p(-23, -26), bow: 3, width: 2.0, stage: 3, pad: CGSize(width: 9.5, height: 6.8)),
                    Branch(at: 0.82, tip: p(10, -53), bow: 1.5, width: 1.5, stage: 4, pad: CGSize(width: 9.5, height: 7.5)),
                    Branch(at: 0.84, tip: p(-12, -54), bow: 1.5, width: 1.5, stage: 5, pad: CGSize(width: 9.5, height: 7.5)),
                    Branch(at: 0.96, tip: p(-1, -60), bow: 0.5, width: 1.2, stage: 6, pad: CGSize(width: 10, height: 6.5)),
                 ], lean: -1)
        case .cherry:
            Plan(trunk: [p(0, 0), p(-9, -11), p(-11, -27), p(4, -42)], girth: (5.6, 1.7), apex: CGSize(width: 11.5, height: 7.5),
                 branches: [
                    Branch(at: 0.70, tip: p(23, -33), bow: 4.5, width: 1.9, stage: 0, pad: CGSize(width: 10.5, height: 6.6)),
                    Branch(at: 0.58, tip: p(-19, -36), bow: 2.5, width: 1.9, stage: 1, pad: CGSize(width: 10.5, height: 6.6)),
                    Branch(at: 0.48, tip: p(28, -16), bow: 7, width: 1.7, stage: 2, pad: CGSize(width: 8.5, height: 6.4)),
                    Branch(at: 0.34, tip: p(-22, -21), bow: 3, width: 1.7, stage: 3, pad: CGSize(width: 8.5, height: 5.8)),
                    Branch(at: 0.86, tip: p(-8, -52), bow: 1.5, width: 1.3, stage: 4, pad: CGSize(width: 8.5, height: 6.4)),
                    Branch(at: 0.90, tip: p(17, -49), bow: 1.5, width: 1.3, stage: 5, pad: CGSize(width: 8.5, height: 5.8)),
                    Branch(at: 0.97, tip: p(3, -57), bow: 0.5, width: 1.1, stage: 6, pad: CGSize(width: 8.5, height: 5.6)),
                 ], lean: 1)
        }
    }

    private static func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: x, y: y) }

    /// How many branches a tree of this growth carries (the plan's, not counting the trunk and its crown).
    public static func branchCount(_ style: BonsaiStyle, growth: Double) -> Int {
        plan(style).branches.filter { Double($0.stage) <= growth }.count
    }

    // MARK: Scatter

    /// Points in a unit disc with a size and a tone, the same every launch: where a pad's leaves sit.
    struct Dab { var x: CGFloat; var y: CGFloat; var r: CGFloat; var tone: Int }

    static let dabs: [Dab] = {
        var rng = SplitMix(seed: 0xB0A5A1)
        var out: [Dab] = []
        while out.count < 240 {
            let x = rng.unit() * 2 - 1, y = rng.unit() * 2 - 1
            guard x * x + y * y <= 1 else { continue }
            out.append(Dab(x: x, y: y, r: rng.unit(), tone: Int(rng.unit() * 3)))
        }
        return out
    }()

    struct SplitMix {
        var state: UInt64
        init(seed: UInt64) { state = seed }
        mutating func next() -> UInt64 {
            state &+= 0x9E37_79B9_7F4A_7C15
            var z = state
            z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
            z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
            return z ^ (z >> 31)
        }
        mutating func unit() -> CGFloat { CGFloat(next() >> 11) / CGFloat(1 << 53) }
    }

    /// A number in 0…1 from a whole one, for "which leaf falls this time".
    static func hash(_ n: Int, _ salt: UInt64) -> CGFloat {
        var rng = SplitMix(seed: UInt64(bitPattern: Int64(n)) &* 0x2545_F491_4F6C_DD1D &+ salt)
        return rng.unit()
    }
}

// MARK: - Builder

extension BonsaiArt {
    struct Builder {
        let scene: BonsaiScene
        let plan: Plan
        var out: [BonsaiShape] = []
        /// Where the trunk meets the soil.
        let root: CGPoint
        let scale: CGFloat
        let lightX: CGFloat      // the lit side, −1 left … 1 right
        let night: Double

        init(_ scene: BonsaiScene) {
            self.scene = scene
            plan = BonsaiArt.plan(scene.style)
            let g = CGFloat(min(6, max(0, scene.growth)) / 6)
            var s = 0.72 + 0.28 * g
            if let w = scene.pour {   // it perks up as the water lands (a little taller when a new branch arrives)
                let lift: CGFloat = scene.grew ? 0.065 : 0.048
                s *= 1 + lift * sin(.pi * min(1, max(0, (CGFloat(w) - 0.25) / 0.65)))
            }
            scale = s
            root = CGPoint(x: 44 + (scene.style == .cherry ? -3 : scene.style == .juniper ? -1 : 0), y: BonsaiArt.rootY)
            night = 1 - scene.light.day
            lightX = CGFloat(scene.light.sun) * (scene.light.isNight ? 0.4 : 1)
        }

        mutating func fill(_ path: Path, _ color: BonsaiColor) { out.append(BonsaiShape(path: path, color: color, line: nil)) }
        mutating func stroke(_ path: Path, _ color: BonsaiColor, _ width: CGFloat) { out.append(BonsaiShape(path: path, color: color, line: width)) }

        // MARK: Light and colour

        /// A colour as the hour's light leaves it: gold early and late, cooler and dimmer at night, lifted a little on
        /// a dark background so the dark tones do not sink into it.
        func lit(_ c: BonsaiColor) -> BonsaiColor {
            var c = c.mixed(BonsaiColor(0xFFB25A, c.a), 0.16 * scene.light.warmth)
            c = c.mixed(BonsaiColor(0x55628F, c.a), 0.30 * night).lit(1 - 0.20 * night)
            if scene.dark { c = c.faded(0.06).lit(1.10) }
            return c
        }

        /// Foliage when thirsty or neglected: yellows visibly as thirst builds, then warms into dry amber-brown
        /// when droopy so withering is immediately recognisable (and a drink restores it).
        func leaf(_ c: BonsaiColor) -> BonsaiColor {
            let d = min(1, max(0, scene.droop))
            let yellow = min(1, d * 1.4)
            let brown = max(0, (d - 0.35) / 0.65)
            let shifted = c
                .mixed(BonsaiColor(0xC4AE58), 0.32 * yellow)
                .mixed(BonsaiColor(0x8C683B), 0.44 * brown)
                .faded(0.28 * d)
            return lit(shifted)
        }

        // MARK: Geometry

        /// Tree space to the tile: scaled about the root.
        func place(_ q: CGPoint) -> CGPoint { CGPoint(x: root.x + q.x * scale, y: root.y + q.y * scale) }

        static func bezier(_ b: [CGPoint], _ t: CGFloat) -> CGPoint {
            let u = 1 - t
            let a = u * u * u, c = 3 * u * u * t, d = 3 * u * t * t, e = t * t * t
            return CGPoint(x: a * b[0].x + c * b[1].x + d * b[2].x + e * b[3].x, y: a * b[0].y + c * b[1].y + d * b[2].y + e * b[3].y)
        }

        static func rotate(_ q: CGPoint, about o: CGPoint, by angle: CGFloat) -> CGPoint {
            let dx = q.x - o.x, dy = q.y - o.y, c = cos(angle), s = sin(angle)
            return CGPoint(x: o.x + dx * c - dy * s, y: o.y + dx * s + dy * c)
        }

        /// A tapering limb along a line of points.
        static func limb(_ pts: [CGPoint], from w0: CGFloat, to w1: CGFloat, shift: CGFloat = 0) -> Path {
            guard pts.count > 1 else { return Path() }
            var left: [CGPoint] = [], right: [CGPoint] = []
            for i in pts.indices {
                let a = pts[max(0, i - 1)], b = pts[min(pts.count - 1, i + 1)]
                var nx = -(b.y - a.y), ny = b.x - a.x
                let len = max(0.0001, hypot(nx, ny))
                nx /= len; ny /= len
                let t = CGFloat(i) / CGFloat(pts.count - 1)
                let w = (w0 + (w1 - w0) * t) / 2
                let c = CGPoint(x: pts[i].x + nx * shift * (1 - t), y: pts[i].y + ny * shift * (1 - t))
                left.append(CGPoint(x: c.x + nx * w, y: c.y + ny * w))
                right.append(CGPoint(x: c.x - nx * w, y: c.y - ny * w))
            }
            var path = Path()
            path.move(to: left[0])
            for q in left.dropFirst() { path.addLine(to: q) }
            for q in right.reversed() { path.addLine(to: q) }
            path.closeSubpath()
            return path
        }

        // MARK: Ground

        /// Soft warm sunlight glow and gentle diagonal sunbeams behind the tree on a clear day. Drawn as flat
        /// translucent fills in `.ground`, so it costs zero extra CPU during animation and stays visible in Reduce Motion.
        mutating func sunlight() {
            guard scene.sky == .clear, scene.light.day > 0.25 else { return }
            let day = scene.light.day
            let warm = scene.light.warmth
            let sunSide: CGFloat = lightX > 0.15 ? 1 : -1
            let anchorX: CGFloat = sunSide < 0 ? 18 : 70
            let glowColor = BonsaiColor(0xFFE6A8).mixed(BonsaiColor(0xFFC470), 0.45 * warm)
            let baseAlpha = (scene.dark ? 0.055 : 0.075) * day * (1 + 0.35 * warm)

            // Soft layered glow near the sun's upper corner (stays strictly inside the 88 × 104 tile).
            fill(Path(ellipseIn: CGRect(x: anchorX - 16, y: 2, width: 32, height: 28)), glowColor.alpha(baseAlpha * 0.7))
            fill(Path(ellipseIn: CGRect(x: anchorX - 9, y: 5, width: 18, height: 16)), glowColor.alpha(baseAlpha))

            // Two delicate diagonal sunbeam ribbons slanting across the upper canopy.
            let dir: CGFloat = -sunSide
            var beams = Path()
            let rays: [(startX: CGFloat, topW: CGFloat, botW: CGFloat, reach: CGFloat, bottomY: CGFloat)] = [
                (anchorX + dir * 2, 7, 15, 28, 76),
                (anchorX + dir * 13, 5, 11, 24, 68),
            ]
            for r in rays {
                let x0 = min(84, max(4, r.startX))
                let x1 = min(84, max(4, r.startX + r.topW * dir))
                let x2 = min(84, max(4, r.startX + (r.reach + r.botW) * dir))
                let x3 = min(84, max(4, r.startX + r.reach * dir))
                beams.move(to: CGPoint(x: x0, y: 4))
                beams.addLine(to: CGPoint(x: x1, y: 4))
                beams.addLine(to: CGPoint(x: x2, y: r.bottomY))
                beams.addLine(to: CGPoint(x: x3, y: r.bottomY))
                beams.closeSubpath()
            }
            fill(beams, glowColor.alpha(baseAlpha * 0.65))
        }

        mutating func shadow() {
            let day = scene.light.day
            let cx = 44 - lightX * 7
            let rx: CGFloat = 25 + 8 * abs(lightX)
            let alpha = (0.07 + 0.09 * day) * (scene.dark ? 2.2 : 1)
            fill(Path(ellipseIn: CGRect(x: cx - rx, y: 96.6, width: rx * 2, height: 6.4)), BonsaiColor(0x10141A, alpha * 0.55))
            fill(Path(ellipseIn: CGRect(x: cx - rx * 0.72, y: 97.2, width: rx * 1.44, height: 4.6)), BonsaiColor(0x10141A, alpha))
        }

        /// The thin wooden stand a bonsai is shown on.
        mutating func stand() {
            let wood = lit(BonsaiColor(scene.dark ? 0x6B5546 : 0x52402F))
            fill(Path(roundedRect: CGRect(x: 17, y: 94.2, width: 54, height: 3), cornerRadius: 1.2), wood)
            fill(Path(roundedRect: CGRect(x: 21, y: 97, width: 5, height: 2.4), cornerRadius: 0.8), wood.lit(0.82))
            fill(Path(roundedRect: CGRect(x: 62, y: 97, width: 5, height: 2.4), cornerRadius: 0.8), wood.lit(0.82))
            fill(Path(roundedRect: CGRect(x: 18.5, y: 94.2, width: 51, height: 0.9), cornerRadius: 0.45), wood.lit(1.22))
            if scene.sky == .snow {   // a little lying on it
                fill(Path(roundedRect: CGRect(x: 17.6, y: 93.3, width: 52.8, height: 1.5), cornerRadius: 0.75), snow)
            }
        }

        /// Lying snow: white, a touch blue so it shows on a light background.
        var snow: BonsaiColor { lit(BonsaiColor(scene.dark ? 0xF2F6FA : 0xE9EFF6)) }

        // MARK: Pot

        mutating func pot() {
            let body: BonsaiColor, rim: BonsaiColor
            let top: CGFloat, halfTop: CGFloat, halfBase: CGFloat, corner: CGFloat
            switch scene.style {
            case .juniper: (body, rim, top, halfTop, halfBase, corner) = (BonsaiColor(0x8C5A44), BonsaiColor(0xA87058), 81.5, 22, 18.5, 1.2)
            case .maple: (body, rim, top, halfTop, halfBase, corner) = (BonsaiColor(0x3E6187), BonsaiColor(0x5C82AB), 82, 21, 15.5, 4.5)
            case .cherry: (body, rim, top, halfTop, halfBase, corner) = (BonsaiColor(0x94B8A9), BonsaiColor(0xB7D3C7), 80.5, 17, 12.5, 5)
            }
            let base: CGFloat = 94.2, cx: CGFloat = 44
            // Soil and moss first, so the rim sits over them. Parched dry soil pales when neglected.
            let parched = max(0, (min(1, max(0, scene.droop)) - 0.25) / 0.75) * (1 - min(1, max(0, scene.wet)))
            let drySoil = BonsaiColor(0x4E3D31).mixed(BonsaiColor(0x8B755E), 0.65 * parched)
            let soil = lit(drySoil.mixed(BonsaiColor(0x2B211A), 0.75 * scene.wet))
            fill(Path(ellipseIn: CGRect(x: cx - halfTop + 2, y: top - 3.2, width: (halfTop - 2) * 2, height: 6)), soil)
            let moss = leaf(BonsaiColor(0x7A9A54))
            fill(Path(ellipseIn: CGRect(x: cx - halfTop * 0.62, y: top - 3.3, width: 9, height: 3.4)), moss)
            fill(Path(ellipseIn: CGRect(x: cx + halfTop * 0.25, y: top - 3.0, width: 7, height: 2.8)), moss.lit(0.9))

            var pot = Path()
            pot.move(to: CGPoint(x: cx - halfTop, y: top))
            pot.addLine(to: CGPoint(x: cx + halfTop, y: top))
            pot.addLine(to: CGPoint(x: cx + halfBase + corner * 0.4, y: base - corner))
            pot.addQuadCurve(to: CGPoint(x: cx + halfBase - corner * 0.6, y: base), control: CGPoint(x: cx + halfBase, y: base))
            pot.addLine(to: CGPoint(x: cx - halfBase + corner * 0.6, y: base))
            pot.addQuadCurve(to: CGPoint(x: cx - halfBase - corner * 0.4, y: base - corner), control: CGPoint(x: cx - halfBase, y: base))
            pot.closeSubpath()
            fill(pot, lit(body))

            // The side away from the light is darker; a thin gleam on the lit side.
            let away: CGFloat = lightX > 0 ? -1 : 1
            var shade = Path()
            let sx = cx + away * halfTop * 0.35
            shade.move(to: CGPoint(x: sx, y: top + 2.4))
            shade.addLine(to: CGPoint(x: cx + away * (halfTop - 0.4), y: top + 2.4))
            shade.addLine(to: CGPoint(x: cx + away * (halfBase + corner * 0.2), y: base - corner))
            shade.addQuadCurve(to: CGPoint(x: cx + away * (halfBase - corner * 0.6), y: base), control: CGPoint(x: cx + away * halfBase, y: base))
            shade.addLine(to: CGPoint(x: sx - away * 2, y: base))
            shade.closeSubpath()
            fill(shade, BonsaiColor(0x10141A, 0.13 + 0.06 * night))
            fill(Path(roundedRect: CGRect(x: cx - away * (halfTop - 4.5) - 1.1, y: top + 4, width: 2.2, height: 5.4), cornerRadius: 1.1),
                 BonsaiColor(0xFFFFFF, 0.16 * scene.light.day + 0.04))

            fill(Path(roundedRect: CGRect(x: cx - halfTop - 1.4, y: top - 1.1, width: (halfTop + 1.4) * 2, height: 3.3), cornerRadius: 1.3), lit(rim))
            if scene.style == .juniper {   // little feet
                fill(Path(CGRect(x: cx - halfBase + 1, y: base - 0.4, width: 5, height: 1.2)), lit(body.lit(0.7)))
                fill(Path(CGRect(x: cx + halfBase - 6, y: base - 0.4, width: 5, height: 1.2)), lit(body.lit(0.7)))
            }
            if scene.sky == .snow {   // snow along the rim and in two small drifts on the soil
                fill(Path(ellipseIn: CGRect(x: cx - halfTop * 0.2, y: top - 3.4, width: 8, height: 2.6)), snow)
                fill(Path(ellipseIn: CGRect(x: cx - halfTop * 0.8, y: top - 3.0, width: 6, height: 2.2)), snow)
                fill(Path(roundedRect: CGRect(x: cx - halfTop - 1.4, y: top - 1.9, width: (halfTop + 1.4) * 2, height: 1.5), cornerRadius: 0.75), snow)
            }
            if scene.sky == .rain || scene.sky == .drizzle {   // subtle resting rain beads on the rim and stand (also visible in Reduce Motion)
                var beads = Path()
                let spots: [(CGFloat, CGFloat, CGFloat)] = [
                    (cx - halfTop * 0.68, top - 0.5, 1.0),
                    (cx + halfTop * 0.55, top - 0.4, 0.9),
                    (22.5, 93.7, 0.95),
                    (65.0, 93.8, 0.85),
                ]
                for (bx, by, br) in spots {
                    beads.addEllipse(in: CGRect(x: bx - br, y: by - br * 0.55, width: br * 2, height: br * 1.1))
                }
                fill(beads, BonsaiColor(scene.dark ? 0xA9CDEE : 0x6F9CC4, scene.sky == .rain ? 0.48 : 0.34))
            }
            face(top: top, base: base, cx: cx, potIsDark: scene.style == .maple)
            if let w = scene.pour, scene.care == nil || scene.care == .water {   // delicate rings where the water lands
                var rings = Path()
                var strongest: CGFloat = 0
                for i in 0..<3 {
                    let u = (CGFloat(w) - 0.42 - CGFloat(i) * 0.12) / 0.4
                    guard u > 0, u < 1 else { continue }
                    let rx = min(halfTop - 2.5, 3 + 9.5 * u)
                    rings.addEllipse(in: CGRect(x: root.x - rx, y: top - 1.6 - rx * 0.16, width: rx * 2, height: rx * 0.32))
                    strongest = max(strongest, (1 - u) * (1 - 0.25 * CGFloat(i)))
                }
                if !rings.isEmpty { stroke(rings, BonsaiColor(0xBFE3FA, Double(strongest) * 0.9), 0.6) }
            }
        }

        /// Companion mode: a small face on the front of the pot, by its mood. Still, drawn with the ground.
        mutating func face(top: CGFloat, base: CGFloat, cx: CGFloat, potIsDark: Bool) {
            guard let pet = scene.pet else { return }
            let ink = BonsaiColor(potIsDark || scene.dark ? 0xF4ECDF : 0x2B201A, potIsDark ? 0.82 : 0.72)
            let eyeY = top + (base - top) * 0.36, mouthY = top + (base - top) * 0.6
            let gap: CGFloat = 3.4
            var eyes = Path(), mouth = Path()
            if pet.mood == .sleepy {
                for side: CGFloat in [-1, 1] {
                    eyes.move(to: CGPoint(x: cx + side * gap - 1.1, y: eyeY))
                    eyes.addQuadCurve(to: CGPoint(x: cx + side * gap + 1.1, y: eyeY), control: CGPoint(x: cx + side * gap, y: eyeY + 1.1))
                }
                stroke(eyes, ink, 0.55)
            } else {
                for side: CGFloat in [-1, 1] {
                    eyes.addEllipse(in: CGRect(x: cx + side * gap - 0.8, y: eyeY - 0.9, width: 1.6, height: 1.8))
                }
                fill(eyes, ink)
            }
            switch pet.mood {
            case .happy:
                mouth.move(to: CGPoint(x: cx - 1.9, y: mouthY - 0.4))
                mouth.addQuadCurve(to: CGPoint(x: cx + 1.9, y: mouthY - 0.4), control: CGPoint(x: cx, y: mouthY + 1.9))
                var blush = Path()
                for side: CGFloat in [-1, 1] { blush.addEllipse(in: CGRect(x: cx + side * 5.6 - 1.2, y: mouthY - 1.3, width: 2.4, height: 1.3)) }
                fill(blush, BonsaiColor(0xF08C9A, 0.42))
            case .content, .sleepy:
                mouth.move(to: CGPoint(x: cx - 1.3, y: mouthY))
                mouth.addQuadCurve(to: CGPoint(x: cx + 1.3, y: mouthY), control: CGPoint(x: cx, y: mouthY + 0.9))
            case .thirsty:
                mouth.addEllipse(in: CGRect(x: cx - 0.75, y: mouthY - 0.5, width: 1.5, height: 1.5))
            case .wanting:
                mouth.move(to: CGPoint(x: cx - 1.3, y: mouthY + 0.3)); mouth.addLine(to: CGPoint(x: cx + 1.3, y: mouthY + 0.3))
            }
            stroke(mouth, ink, 0.6)
        }

        // MARK: Tree

        mutating func tree() {
            let d = CGFloat(min(1, max(0, scene.droop)))
            let growth = min(6, max(0, scene.growth))
            let bark: BonsaiColor, barkLit: BonsaiColor
            switch scene.style {
            case .juniper: (bark, barkLit) = (BonsaiColor(0x6C4B3A), BonsaiColor(0x94705A))
            case .maple: (bark, barkLit) = (BonsaiColor(0x776257), BonsaiColor(0xA08B7C))
            case .cherry: (bark, barkLit) = (BonsaiColor(0x4B3737), BonsaiColor(0x735856))
            }

            // The trunk, its top nodding visibly when thirsty or neglected.
            var trunk = plan.trunk
            trunk[3] = Builder.rotate(trunk[3], about: trunk[1], by: plan.lean * 0.16 * d)
            trunk[2] = Builder.rotate(trunk[2], about: trunk[1], by: plan.lean * 0.08 * d)
            let n = 12
            let spine = (0...n).map { place(Builder.bezier(trunk, CGFloat($0) / CGFloat(n))) }

            // Branches behind the trunk first.
            var pads: [(centre: CGPoint, size: CGSize, index: Int)] = []
            var limbs: [Path] = []
            for (i, br) in plan.branches.enumerated() where Double(br.stage) <= growth {
                // A new branch arrives short and fills out over the next stage.
                let grown = br.stage == 0 ? 1 : CGFloat(min(1, 0.58 + 0.42 * (growth - Double(br.stage))))
                let a = Builder.bezier(trunk, br.at)
                var tip = CGPoint(x: a.x + (br.tip.x - a.x) * grown, y: a.y + (br.tip.y - a.y) * grown)
                let side: CGFloat = br.tip.x >= a.x ? 1 : -1
                var mid = CGPoint(x: (a.x + tip.x) / 2, y: (a.y + tip.y) / 2 - br.bow * grown)
                let sag = side * (0.40 * d)
                tip = Builder.rotate(tip, about: a, by: sag)
                mid = Builder.rotate(mid, about: a, by: sag * 0.65)
                let line = (0...7).map { k -> CGPoint in
                    let t = CGFloat(k) / 7, u = 1 - t
                    return place(CGPoint(x: u * u * a.x + 2 * u * t * mid.x + t * t * tip.x, y: u * u * a.y + 2 * u * t * mid.y + t * t * tip.y))
                }
                limbs.append(Builder.limb(line, from: br.width * scale, to: 0.5 * scale))
                let fill = 0.72 + 0.28 * (grown - 0.58) / 0.42
                pads.append((place(CGPoint(x: tip.x, y: tip.y - br.pad.height * 0.35 + 2.8 * d)),
                             CGSize(width: br.pad.width * (br.stage == 0 ? 1 : fill) * (1 - 0.08 * d),
                                    height: br.pad.height * (br.stage == 0 ? 1 : fill) * (1 - 0.24 * d)), i + 1))
            }
            var wood = Path()
            for l in limbs { wood.addPath(l) }
            fill(wood, lit(bark))

            fill(Builder.limb(spine, from: plan.girth.0 * scale, to: plan.girth.1 * scale), lit(bark))
            // Light along the lit side of the trunk.
            fill(Builder.limb(spine, from: plan.girth.0 * scale * 0.36, to: plan.girth.1 * scale * 0.3, shift: (lightX > 0 ? -1 : 1) * plan.girth.0 * scale * 0.2),
                 lit(barkLit).alpha(0.55 + 0.35 * scene.light.day))
            // Roots gripping the soil.
            var roots = Path()
            let g0 = plan.girth.0 * scale
            for side: CGFloat in [-1, 1] {
                roots.move(to: CGPoint(x: root.x + side * g0 * 0.2, y: root.y - 3.5 * scale))
                roots.addQuadCurve(to: CGPoint(x: root.x + side * g0 * 1.25, y: root.y + 0.9), control: CGPoint(x: root.x + side * g0 * 0.55, y: root.y + 0.2))
                roots.addLine(to: CGPoint(x: root.x, y: root.y + 0.9))
                roots.closeSubpath()
            }
            fill(roots, lit(bark))

            if scene.style == .juniper {
                // Jin: a bare, weathered spur, the mark of an old juniper.
                let a = Builder.bezier(trunk, 0.52)
                let spur = (0...4).map { k -> CGPoint in
                    let t = CGFloat(k) / 4
                    return place(CGPoint(x: a.x - 10.5 * t, y: a.y - 8.5 * t - 2.2 * sin(.pi * t)))
                }
                fill(Builder.limb(spur, from: 1.7 * scale, to: 0.25), lit(BonsaiColor(0xD9CFC0)))
            }

            // The crown, then the pads in front.
            let g = CGFloat(growth / 6)
            let top = Builder.bezier(trunk, 1)
            let crown = (place(CGPoint(x: top.x + plan.lean * 2.4 * d, y: top.y - plan.apex.height * 0.35 + 2.4 * d)),
                         CGSize(width: plan.apex.width * (0.8 + 0.2 * g) * (1 - 0.06 * d),
                                height: plan.apex.height * (0.8 + 0.2 * g) * (1 - 0.22 * d)), 0)
            foliage([crown] + pads, growth: growth)
            buds([crown] + pads)
            sparkles(crown.0)
        }

        /// Spring: a few buds on the maple and pale new tips on the juniper (the cherry already flowers). Flat dots
        /// drawn with the tree, so they cost nothing once drawn.
        mutating func buds(_ pads: [(centre: CGPoint, size: CGSize, index: Int)]) {
            guard scene.style != .cherry else { return }
            let spring = BonsaiLight.bell(scene.year, centre: 0.27, width: 0.07) * (1 - 0.7 * min(1, max(0, scene.droop)))
            guard spring > 0.08 else { return }
            var path = Path()
            for pad in pads {
                let rx = pad.size.width * scale, ry = pad.size.height * scale
                for k in 0..<2 {
                    let h = BonsaiArt.hash(pad.index * 2 + k, 0xB0D)
                    let x = pad.centre.x + (h * 2 - 1) * rx * 0.7
                    let y = pad.centre.y - ry * (0.55 + 0.25 * BonsaiArt.hash(pad.index * 2 + k, 0xB0E))
                    let r: CGFloat = scene.style == .juniper ? 0.95 : 0.85 + 0.25 * h
                    path.addEllipse(in: CGRect(x: min(85, max(3, x)) - r, y: min(90, max(3, y)) - r, width: r * 2, height: r * 2))
                }
            }
            let tone = scene.style == .juniper ? BonsaiColor(0xC9E39A) : BonsaiColor(0xE07F86)
            fill(path, lit(tone).alpha(0.85 * spring))
        }

        /// Companion mode, a happy tree: three small sparkles about the crown. Still, drawn with the tree.
        mutating func sparkles(_ crown: CGPoint) {
            guard let pet = scene.pet, pet.mood == .happy else { return }
            var stars = Path()
            let spots: [(CGFloat, CGFloat, CGFloat)] = [(-17, -6, 1.9), (15, -11, 1.6), (6, 7, 1.25)]
            for (dx, dy, r0) in spots {
                let r = r0 * (0.8 + 0.4 * CGFloat(pet.vitality))
                Builder.star(&stars, at: CGPoint(x: min(84, max(4, crown.x + dx)), y: min(84, max(4, crown.y + dy))), r: r)
            }
            fill(stars, BonsaiColor(scene.dark ? 0xFFF2BE : 0xF5C84C, 0.55 + 0.35 * pet.vitality))
        }

        /// A four-pointed sparkle.
        static func star(_ path: inout Path, at c: CGPoint, r: CGFloat) {
            path.move(to: CGPoint(x: c.x, y: c.y - r)); path.addQuadCurve(to: CGPoint(x: c.x + r, y: c.y), control: c)
            path.addQuadCurve(to: CGPoint(x: c.x, y: c.y + r), control: c); path.addQuadCurve(to: CGPoint(x: c.x - r, y: c.y), control: c)
            path.addQuadCurve(to: CGPoint(x: c.x, y: c.y - r), control: c)
            path.closeSubpath()
        }

        /// A small heart centred on `c`.
        static func heart(at c: CGPoint, size w: CGFloat) -> Path {
            var p = Path()
            p.move(to: CGPoint(x: c.x, y: c.y + w * 0.45))
            p.addCurve(to: CGPoint(x: c.x - w * 0.5, y: c.y - w * 0.1), control1: CGPoint(x: c.x - w * 0.18, y: c.y + w * 0.25),
                       control2: CGPoint(x: c.x - w * 0.5, y: c.y + w * 0.12))
            p.addCurve(to: CGPoint(x: c.x, y: c.y - w * 0.18), control1: CGPoint(x: c.x - w * 0.5, y: c.y - w * 0.45),
                       control2: CGPoint(x: c.x - w * 0.08, y: c.y - w * 0.45))
            p.addCurve(to: CGPoint(x: c.x + w * 0.5, y: c.y - w * 0.1), control1: CGPoint(x: c.x + w * 0.08, y: c.y - w * 0.45),
                       control2: CGPoint(x: c.x + w * 0.5, y: c.y - w * 0.45))
            p.addCurve(to: CGPoint(x: c.x, y: c.y + w * 0.45), control1: CGPoint(x: c.x + w * 0.5, y: c.y + w * 0.12),
                       control2: CGPoint(x: c.x + w * 0.18, y: c.y + w * 0.25))
            p.closeSubpath()
            return p
        }

        mutating func foliage(_ pads: [(centre: CGPoint, size: CGSize, index: Int)], growth: Double) {
            let d = min(1, max(0, scene.droop))
            // Leaves fill in between branches: each stage starts a little sparse.
            let filled = 0.8 + 0.2 * (growth >= 6 ? 1 : growth - growth.rounded(.down))
            switch scene.style {
            case .juniper:
                var under = Path(), body = Path(), light = Path()
                for pad in pads {
                    let rx = pad.size.width * scale, ry = pad.size.height * scale
                    let c = pad.centre
                    under.addEllipse(in: CGRect(x: c.x - rx * 0.92, y: c.y - ry * 0.05, width: rx * 1.84, height: ry * 1.1))
                    let count = 5
                    for i in 0..<count {
                        let t = CGFloat(i) / CGFloat(count - 1)
                        let arch = sin(.pi * t) * (1 - 0.35 * CGFloat(d))
                        let r = ry * (0.62 + 0.34 * arch)
                        let x = c.x - rx * 0.66 + t * rx * 1.32
                        let y = c.y - ry * 0.30 * arch + CGFloat(d) * 1.1 * abs(t - 0.5)
                        body.addEllipse(in: CGRect(x: x - r, y: y - r, width: r * 2, height: r * 2))
                        let lr = r * 0.56
                        light.addEllipse(in: CGRect(x: x - lr + lightX * r * 0.42, y: y - r * 0.82, width: lr * 2, height: lr * 1.5))
                    }
                }
                fill(under, leaf(BonsaiColor(0x2B5741)))
                fill(body, leaf(BonsaiColor(0x4A8160)))
                fill(light, leaf(BonsaiColor(0x8DBB80)).alpha(0.35 + 0.6 * scene.light.day))

            case .maple, .cherry:
                let isCherry = scene.style == .cherry
                let cover = (isCherry ? 1.0 : BonsaiYear.mapleCover(scene.year)) * filled * (1 - 0.34 * d)
                let bloom = isCherry ? BonsaiYear.blossom(scene.year) * (1 - 0.50 * d) : 0
                var tones = [Path(), Path(), Path()]
                var petals = Path(), petalLight = Path(), hearts = Path()
                for pad in pads {
                    let rx = pad.size.width * scale, ry = pad.size.height * scale
                    let area = Double(pad.size.width * pad.size.height)
                    let count = min(60, Int((area * 0.42 * cover).rounded()))
                    let start = (pad.index * 29) % BonsaiArt.dabs.count
                    for k in 0..<count {
                        let dab = BonsaiArt.dabs[(start + k) % BonsaiArt.dabs.count]
                        let x = pad.centre.x + dab.x * rx
                        let y = pad.centre.y + dab.y * ry + CGFloat(d) * 0.8 * (dab.y + 1)
                        let r = (1.45 + dab.r * 1.25) * (0.9 + 0.1 * scale)
                        // Lit from above and from the sun's side.
                        let facing = dab.x * lightX * 0.8 - dab.y
                        if isCherry && Double(k % 10) / 10 < bloom {
                            let rr = r * 1.06
                            if facing > 0.1 { petalLight.addEllipse(in: CGRect(x: x - rr, y: y - rr, width: rr * 2, height: rr * 2)) }
                            else { petals.addEllipse(in: CGRect(x: x - rr, y: y - rr, width: rr * 2, height: rr * 2)) }
                            if k % 3 == 0 { hearts.addEllipse(in: CGRect(x: x - 0.55, y: y - 0.55, width: 1.1, height: 1.1)) }
                        } else {
                            let tone = facing > 0.45 ? 2 : facing < -0.45 ? 0 : (dab.tone == 0 ? 0 : 1)
                            tones[tone].addEllipse(in: CGRect(x: x - r, y: y - r * 0.88, width: r * 2, height: r * 1.76))
                        }
                    }
                }
                let base = isCherry ? BonsaiColor(0x6B9A5C).mixed(BonsaiColor(0xC7A651), 0.5 * BonsaiLight.bell(scene.year, centre: 0.82, width: 0.07))
                                    : BonsaiYear.mapleLeaf(scene.year)
                fill(tones[0], leaf(base.lit(0.74)))
                fill(tones[1], leaf(base))
                fill(tones[2], leaf(base.lit(1.24)).alpha(0.6 + 0.4 * scene.light.day))
                if isCherry {
                    let fadedPetal = BonsaiColor(0xF0A3BC).mixed(BonsaiColor(0xB49786), 0.45 * d).faded(0.30 * d)
                    let fadedLight = BonsaiColor(0xFBD5E1).mixed(BonsaiColor(0xC8B09E), 0.42 * d).faded(0.28 * d)
                    fill(petals, lit(fadedPetal))
                    fill(petalLight, lit(fadedLight))
                    fill(hearts, lit(BonsaiColor(0xD75F88).mixed(BonsaiColor(0x8C6848), 0.45 * d)))
                }
            }
        }

        // MARK: Small things

        /// Fallen withered leaves, petals or dry juniper needles on the stand once it has gone without water.
        mutating func fallen() {
            guard scene.droop > 0.40 else { return }
            let color: BonsaiColor = switch scene.style {
            case .juniper: lit(BonsaiColor(0x9C7D46))
            case .cherry: lit(BonsaiColor(0xC99E9A).mixed(BonsaiColor(0x9A7B56), 0.45 * scene.droop))
            case .maple: leaf(BonsaiYear.mapleLeaf(scene.year))
            }
            var path = Path()
            let spots: [(CGFloat, CGFloat)] = scene.droop > 0.75
                ? [(21.5, 93.4), (67.5, 93.6), (27.5, 93.5), (61.5, 93.4), (36, 93.6)]
                : [(22, 93.4), (67.5, 93.6), (27.5, 93.5)]
            let w: CGFloat = scene.style == .juniper ? 3.2 : 3.6
            let h: CGFloat = scene.style == .juniper ? 1.1 : 1.9
            for (x, y) in spots { path.addEllipse(in: CGRect(x: x - w / 2, y: y - h / 2, width: w, height: h)) }
            fill(path, color)
        }

        // MARK: In the air

        /// What is in the air (BonsaiEvents): one thing at a time, for a few seconds.
        mutating func air() {
            guard let air = scene.air else { return }
            switch air.kind {
            case .leaf: fallingLeaf(air)
            case .gust: blownLeaves(air)
            case .firefly: firefly(air)
            case .butterfly: butterfly(air)
            case .bee: bee(air)
            case .shower: shower(air)
            case .flurry: flurry(air)
            case .glint: glint(air)
            case .mist: mist(air)
            case .bird: bird(air)
            }
        }

        /// A small bird flies in, perches on the foliage for a few seconds with a hop and a tilt of its head, and is
        /// off again. Three fills: its body, its breast and its beak and eye.
        mutating func bird(_ air: BonsaiAir) {
            let spots = perches()
            guard !spots.isEmpty else { return }
            let h = BonsaiArt.hash(air.seed, 61)
            let perch = spots[air.seed % spots.count]
            let seat = CGPoint(x: min(80, max(8, perch.x)), y: min(80, max(10, perch.y - 3)))
            let fromLeft = h < 0.5
            let t = air.time, arrive = 2.0, leave = air.kind.length - 2.2
            let start = CGPoint(x: fromLeft ? 4 : 84, y: 8 + 8 * BonsaiArt.hash(air.seed, 67))
            let end = CGPoint(x: fromLeft ? 84 : 4, y: 6)
            var pos: CGPoint, flying: Bool
            if t < arrive {
                let u = CGFloat(BonsaiLight.smooth(0, 1, t / arrive))
                pos = CGPoint(x: start.x + (seat.x - start.x) * u, y: start.y + (seat.y - start.y) * u - 6 * sin(.pi * u))
                flying = true
            } else if t < leave {
                // A hop now and then.
                let hop = max(0, sin((t - arrive) * 2.4)) > 0.92 ? 0.9 : 0
                pos = CGPoint(x: seat.x, y: seat.y - CGFloat(hop))
                flying = false
            } else {
                let u = CGFloat(BonsaiLight.smooth(0, 1, (t - leave) / (air.kind.length - leave)))
                pos = CGPoint(x: seat.x + (end.x - seat.x) * u, y: seat.y + (end.y - seat.y) * u - 4 * sin(.pi * u))
                flying = true
            }
            pos = CGPoint(x: min(80, max(8, pos.x)), y: min(86, max(8, pos.y)))      // the whole bird stays in the tile
            let alpha = Builder.envelope(air, rise: 0.4, fall: 0.5)
            let facing: CGFloat = (t < leave) == fromLeft ? 1 : -1
            let tilt = flying ? 0 : CGFloat(0.18 * sin(t * 1.3 + Double(air.seed)))
            let move = CGAffineTransform(translationX: pos.x, y: pos.y).scaledBy(x: 1.35 * facing, y: 1.35).rotated(by: tilt)
            var body = Path()
            body.addEllipse(in: CGRect(x: -2.4, y: -1.6, width: 4.6, height: 3.2))
            body.addEllipse(in: CGRect(x: 1.1, y: -3.1, width: 2.6, height: 2.6))         // head
            body.move(to: CGPoint(x: -2.0, y: -0.4)); body.addLine(to: CGPoint(x: -4.6, y: -1.6)); body.addLine(to: CGPoint(x: -4.2, y: 0.4))
            body.closeSubpath()                                                             // tail
            let flap = flying ? CGFloat(sin(t * 22)) : 0
            body.move(to: CGPoint(x: -0.8, y: -0.8)); body.addLine(to: CGPoint(x: -2.6, y: -2.2 - 2.4 * flap)); body.addLine(to: CGPoint(x: 0.9, y: -1.0))
            body.closeSubpath()                                                             // wing
            fill(body.applying(move), lit(BonsaiColor(0x7B6352)).alpha(alpha))
            fill(Path(ellipseIn: CGRect(x: 0.2, y: -0.9, width: 2.3, height: 2.1)).applying(move), lit(BonsaiColor(0xE28A4F)).alpha(alpha))
            var face = Path()
            face.addEllipse(in: CGRect(x: 2.4, y: -2.4, width: 0.75, height: 0.75))
            face.move(to: CGPoint(x: 3.6, y: -2.0)); face.addLine(to: CGPoint(x: 4.8, y: -1.6)); face.addLine(to: CGPoint(x: 3.6, y: -1.3))
            face.closeSubpath()
            fill(face.applying(move), BonsaiColor(0x231C18, 0.9 * alpha))
        }

        /// In and out gently: 0 → 1 over the first `rise` seconds, back to 0 over the last `fall`.
        static func envelope(_ air: BonsaiAir, rise: Double, fall: Double) -> Double {
            min(1, max(0, air.time / rise)) * min(1, max(0, (air.kind.length - air.time) / fall))
        }

        /// Places on the foliage, in the tile: the crown, then the tips of the branches that have filled out.
        func perches() -> [CGPoint] {
            let top = Builder.bezier(plan.trunk, 1)
            var out = [place(CGPoint(x: top.x, y: top.y - plan.apex.height * 0.5))]
            for br in plan.branches where br.stage == 0 || Double(br.stage) + 1 <= scene.growth {
                out.append(place(CGPoint(x: br.tip.x, y: br.tip.y - br.pad.height * 0.6)))
            }
            return out
        }

        func leafColour(dry: Bool = false) -> BonsaiColor {
            if scene.style == .cherry {
                let base = BonsaiColor(0xF6B9CC)
                return lit(dry ? base.mixed(BonsaiColor(0xC9987A), 0.55) : base)
            }
            let seasonal = BonsaiYear.mapleLeaf(scene.year)
            if dry {
                return leaf(seasonal.mixed(BonsaiColor(0xB86A35), 0.6))
            }
            return leaf(seasonal)
        }

        /// Delicate tapered leaf silhouette centred at the origin.
        static func leafPath() -> Path {
            var p = Path()
            p.move(to: CGPoint(x: -2.0, y: 0))
            p.addQuadCurve(to: CGPoint(x: 2.0, y: 0), control: CGPoint(x: 0, y: -1.6))
            p.addQuadCurve(to: CGPoint(x: -2.0, y: 0), control: CGPoint(x: 0, y: 1.6))
            p.closeSubpath()
            return p
        }

        /// One leaf (or petal) lets go, drifts down with the wind, rests on the stand and fades.
        /// In autumn, when thirsty, or sparsely year-round it detaches with a warm dry/russet tint.
        mutating func fallingLeaf(_ air: BonsaiAir) {
            guard scene.style != .juniper else { return }
            let fall = 6.5, rest = air.kind.length - 6.5
            let u = air.time
            let h = BonsaiArt.hash(air.seed, scene.style == .maple ? 11 : 23)
            let p = CGFloat(min(1, u / fall))
            let windCarry = CGFloat(air.wind) * 18 * p
            let startX = root.x + (h * 2 - 1) * 17 * scale, startY = root.y - 34 * scale
            let x = startX + 6 * sin(p * 8.2 + h * 6) * (1 - p * 0.4) + (h - 0.5) * 8 * p + windCarry
            let y = startY + (93.2 - startY) * pow(p, 1.12)
            let alpha = u < fall ? min(1, u / 0.7) : max(0, 1 - (u - fall) / rest)
            let turn = p < 1 ? sin(p * 11 + h * 3) * 0.9 + CGFloat(air.wind) * 0.4 : 0.1
            let isDry = BonsaiEvents.autumn(scene.year) > 0.25 || scene.droop > 0.35 || h > 0.65
            let leaf = Builder.leafPath()
                .applying(CGAffineTransform(translationX: min(83, max(5, x)), y: y).rotated(by: turn))
            fill(leaf, leafColour(dry: isDry).alpha(alpha))
        }

        /// A gust: the tree leans (`BonsaiMotion.lean`), and a leaf or two go with the wind.
        mutating func blownLeaves(_ air: BonsaiAir) {
            guard scene.style != .juniper else { return }
            let p = CGFloat(air.progress)
            let alpha = Builder.envelope(air, rise: 0.4, fall: 1.4)
            let carry: CGFloat = 34 + 18 * CGFloat(air.wind)
            let shape = Builder.leafPath()
            var path = Path()
            for i in 0..<2 {
                let h = BonsaiArt.hash(air.seed &+ i, 41), h2 = BonsaiArt.hash(air.seed &+ i, 43)
                let u = min(1, max(0, p * 1.25 - CGFloat(i) * 0.2))
                let x = root.x + (h * 2 - 1) * 12 * scale + carry * pow(u, 1.2)
                let y = root.y - (24 + 16 * h2) * scale + 9 * sin(u * 2.6) + 10 * u
                path.addPath(shape
                    .applying(CGAffineTransform(translationX: min(83, max(5, x)), y: min(96, max(6, y))).rotated(by: u * 13 + h * 4)))
            }
            let isDry = BonsaiEvents.autumn(scene.year) > 0.25 || scene.droop > 0.35
            fill(path, leafColour(dry: isDry).alpha(alpha))
        }

        /// At night a single firefly wanders by.
        mutating func firefly(_ air: BonsaiAir) {
            let k = Double(air.seed % 7), t = air.time
            let glow = Builder.envelope(air, rise: 1.5, fall: 2.5) * (0.55 + 0.45 * sin(t * 2.6 + k))
            guard glow > 0.02 else { return }
            let x = 44 + 27 * sin(t * 0.31 + k), y = 46 + 17 * sin(t * 0.43 + k * 1.3)
            fill(Path(ellipseIn: CGRect(x: x - 3.4, y: y - 3.4, width: 6.8, height: 6.8)), BonsaiColor(0xF7E9A0, 0.14 * glow))
            fill(Path(ellipseIn: CGRect(x: x - 1.1, y: y - 1.1, width: 2.2, height: 2.2)), BonsaiColor(0xFBF2B8, 0.95 * glow))
        }

        /// A butterfly comes in from one side, settles on the foliage for a moment with its wings slowly opening and
        /// closing, and leaves by the other.
        mutating func butterfly(_ air: BonsaiAir) {
            let h = BonsaiArt.hash(air.seed, 31), h2 = BonsaiArt.hash(air.seed, 57)
            let t = CGFloat(air.time), p = CGFloat(air.progress)
            let fromLeft = h < 0.5
            let entry = CGPoint(x: fromLeft ? 8 : 80, y: 20 + 14 * h2)
            let exit = CGPoint(x: fromLeft ? 80 : 8, y: 12 + 12 * h)
            let spots = perches()
            let perch = spots[air.seed % spots.count]
            var pos: CGPoint
            var flap: CGFloat
            if p < 0.42 {
                let e = CGFloat(BonsaiLight.smooth(0, 0.42, Double(p)))
                pos = CGPoint(x: entry.x + (perch.x - entry.x) * e + 5 * sin(t * 2.3 + h * 6) * (1 - e),
                              y: entry.y + (perch.y - entry.y) * e - 9 * sin(.pi * e) + 3.5 * sin(t * 3.1) * (1 - e))
                flap = 0.3 + 0.7 * abs(sin(t * 15))
            } else if p < 0.62 {
                pos = perch
                flap = 0.4 + 0.6 * abs(sin(t * 2.2))
            } else {
                let e = CGFloat(BonsaiLight.smooth(0.62, 1, Double(p)))
                pos = CGPoint(x: perch.x + (exit.x - perch.x) * e + 5 * sin(t * 2.3 + h * 6) * sin(.pi * e),
                              y: perch.y + (exit.y - perch.y) * e - 6 * sin(.pi * e) + 3.5 * sin(t * 3.1) * sin(.pi * e))
                flap = 0.3 + 0.7 * abs(sin(t * 15))
            }
            pos = CGPoint(x: min(80, max(8, pos.x)), y: min(95, max(8, pos.y)))
            let alpha = Builder.envelope(air, rise: 0.8, fall: 0.9)
            let palette: [(UInt32, UInt32)] = [(0xE8933A, 0x5A3A22), (0xC9A3D9, 0x6E4E86), (0x7FA8E0, 0x3D5E96), (0xF2D35B, 0xA8822A)]
            let (wing, mark) = palette[(air.seed / 7) % palette.count]
            let turn = CGAffineTransform(translationX: pos.x, y: pos.y).rotated(by: 0.25 * sin(t * 1.7 + h * 3))
            var wings = Path(), marks = Path()
            for side: CGFloat in [-1, 1] {
                let upper = CGSize(width: 4.4 * flap + 0.5, height: 4.2), lower = CGSize(width: 3.2 * flap + 0.4, height: 3.0)
                wings.addEllipse(in: CGRect(x: side * (upper.width / 2 + 0.2) - upper.width / 2, y: -3.1, width: upper.width, height: upper.height))
                wings.addEllipse(in: CGRect(x: side * (lower.width / 2 + 0.2) - lower.width / 2, y: 0.4, width: lower.width, height: lower.height))
                if flap > 0.45 {
                    marks.addEllipse(in: CGRect(x: side * (upper.width * 0.74) - 0.7, y: -2.3, width: 1.4, height: 1.4))
                }
            }
            fill(wings.applying(turn), lit(BonsaiColor(wing)).alpha(alpha))
            fill(marks.applying(turn), lit(BonsaiColor(mark)).alpha(alpha))
            fill(Path(roundedRect: CGRect(x: -0.45, y: -2.6, width: 0.9, height: 5.2), cornerRadius: 0.45).applying(turn),
                 lit(BonsaiColor(0x3A2E2A)).alpha(alpha))
        }

        /// A bee looks the flowers and leaves over for a few seconds and goes.
        mutating func bee(_ air: BonsaiAir) {
            let h = BonsaiArt.hash(air.seed, 61)
            let t = CGFloat(air.time), p = CGFloat(air.progress)
            let spots = perches()
            let target = spots[air.seed % spots.count]
            let fromLeft = h < 0.5
            let edge = CGPoint(x: fromLeft ? 7 : 81, y: 16 + 10 * h)
            // In from the edge, a slow figure of eight by the foliage, out again.
            let near = CGFloat(BonsaiLight.smooth(0, 0.22, Double(p)) * (1 - BonsaiLight.smooth(0.8, 1, Double(p))))
            let hover = CGPoint(x: target.x + 5 * sin(t * 2.4) + 0.8 * sin(t * 13), y: target.y - 3 + 2.5 * sin(t * 4.8) + 0.6 * sin(t * 17))
            let pos = CGPoint(x: min(83, max(5, edge.x + (hover.x - edge.x) * near)), y: min(96, max(6, edge.y + (hover.y - edge.y) * near)))
            let alpha = Builder.envelope(air, rise: 0.6, fall: 0.7)
            let facing: CGFloat = near < 0.98 ? (p < 0.5 ? (fromLeft ? 1 : -1) : (fromLeft ? -1 : 1)) : (cos(t * 2.4) >= 0 ? 1 : -1)
            let turn = CGAffineTransform(translationX: pos.x, y: pos.y).scaledBy(x: facing, y: 1)
            // Wings first: two pale blurs, flickering.
            let beat = 0.7 + 0.3 * abs(sin(t * 40))
            var wings = Path()
            wings.addEllipse(in: CGRect(x: -1.6, y: -2.3 * beat, width: 1.8, height: 1.9 * beat))
            wings.addEllipse(in: CGRect(x: -0.3, y: -2.5 * beat, width: 1.8, height: 2.1 * beat))
            fill(wings.applying(turn), BonsaiColor(scene.dark ? 0xFFFFFF : 0xB8C6D6, 0.6 * alpha))
            fill(Path(ellipseIn: CGRect(x: -1.5, y: -0.9, width: 3.0, height: 1.8)).applying(turn), lit(BonsaiColor(0xF2C230)).alpha(alpha))
            var dark = Path()
            dark.addEllipse(in: CGRect(x: 1.0, y: -0.7, width: 1.3, height: 1.3))      // head
            dark.addRect(CGRect(x: -0.75, y: -0.85, width: 0.5, height: 1.7))
            dark.addRect(CGRect(x: 0.15, y: -0.85, width: 0.5, height: 1.7))
            fill(dark.applying(turn), lit(BonsaiColor(0x3A2E2A)).alpha(alpha))
        }

        /// Drizzle or rain: delicate thin diagonal drops (≤14) angled by wind, with tiny pot/stand ripples.
        mutating func shower(_ air: BonsaiAir) {
            let heavy = scene.sky == .rain
            let count = heavy ? 14 : 8
            let speed: Double = heavy ? 102 : 60
            let length: CGFloat = heavy ? 4.4 : 2.9
            let slant: CGFloat = 4 + CGFloat(air.wind) * 11
            let dx = slant / 104 * length
            let span = 112.0
            var drops = Path()
            for i in 0..<count {
                let hx = BonsaiArt.hash(i, 71 &+ UInt64(air.seed)), hy = BonsaiArt.hash(i, 97), hs = BonsaiArt.hash(i, 13)
                let y = CGFloat((air.time * speed * (0.85 + 0.3 * Double(hs)) + Double(hy) * span).truncatingRemainder(dividingBy: span)) - 6
                guard y > length + 1, y < 95 else { continue }
                let rawX = 4 + hx * 80 + (y / 104) * slant
                let x = 4 + rawX.truncatingRemainder(dividingBy: 80)
                let xTop = min(85, max(3, x - dx))
                let xBot = min(85, max(3, x))
                drops.move(to: CGPoint(x: xBot, y: y))
                drops.addLine(to: CGPoint(x: xTop, y: y - length))
            }
            let env = Builder.envelope(air, rise: 2, fall: 2.5)
            let alpha = (heavy ? 0.54 : 0.44) * env
            let tone = BonsaiColor(scene.dark ? 0xA9CDEE : 0x6F9CC4, alpha)
            stroke(drops, tone, heavy ? 0.48 : 0.38)

            // Tiny pot/ground ripples where drops land on the soil and wooden stand.
            var ripples = Path()
            let spots: [(CGFloat, CGFloat, Double)] = [(36, 79.8, 0.0), (52, 80.2, 0.42), (25, 94.0, 0.73)]
            let rippleCount = heavy ? 3 : 2
            let period = heavy ? 1.15 : 1.55
            for i in 0..<rippleCount {
                let (rx0, ry0, phase) = spots[i]
                let cycle = ((air.time / period) + phase + Double(BonsaiArt.hash(air.seed &+ i, 131))).truncatingRemainder(dividingBy: 1)
                let u = CGFloat(cycle)
                guard u > 0.04, u < 0.72 else { continue }
                let radius = 1.2 + 3.4 * u
                ripples.addEllipse(in: CGRect(x: rx0 - radius, y: ry0 - radius * 0.22, width: radius * 2, height: radius * 0.44))
            }
            if !ripples.isEmpty {
                stroke(ripples, BonsaiColor(scene.dark ? 0xC6E2FA : 0x6F9CC4, 0.36 * env), 0.42)
            }
        }

        /// Snow: slow, quiet drifting snowflakes (≤12) gently carried by wind, in two soft depth layers.
        mutating func flurry(_ air: BonsaiAir) {
            let span = 108.0
            let driftSpeed = 2.5 + 14.0 * air.wind
            var farFlakes = Path(), nearFlakes = Path()
            for i in 0..<11 {
                let hx = BonsaiArt.hash(i, 171 &+ UInt64(air.seed)), hy = BonsaiArt.hash(i, 197), hs = BonsaiArt.hash(i, 113)
                let y = CGFloat((air.time * (6.5 + 4.5 * Double(hs)) + Double(hy) * span).truncatingRemainder(dividingBy: span)) - 4
                guard y > 2, y < 96 else { continue }
                let carried = (Double(hx) * 78 + air.time * driftSpeed * (0.7 + 0.5 * Double(hs))).truncatingRemainder(dividingBy: 78)
                let sway = 2.6 * sin(CGFloat(air.time) * 0.85 + CGFloat(i) * 1.7)
                let x = min(84, max(4, 5 + CGFloat(carried) + sway))
                let r = 0.65 + 0.55 * hs
                let rect = CGRect(x: x - r, y: y - r, width: r * 2, height: r * 2)
                if i % 2 == 0 { nearFlakes.addEllipse(in: rect) } else { farFlakes.addEllipse(in: rect) }
            }
            let env = Builder.envelope(air, rise: 2.5, fall: 3)
            let base = scene.dark ? BonsaiColor(0xFFFFFF) : BonsaiColor(0x9FB4CB)
            fill(farFlakes, base.alpha(0.55 * env))
            fill(nearFlakes, base.alpha(0.86 * env))
        }

        /// The sun catches the leaves: a passing warm sunbeam shimmer and two or three small stars.
        mutating func glint(_ air: BonsaiAir) {
            let env = Builder.envelope(air, rise: 1.0, fall: 1.4)
            // Soft passing diagonal sunbeam shimmer across the foliage.
            let sunSide: CGFloat = lightX > 0.15 ? 1 : -1
            let dir: CGFloat = -sunSide
            let sweep = CGFloat(air.progress) * 14
            let topX = min(82, max(6, (sunSide < 0 ? 18 : 70) + dir * sweep))
            let topX2 = min(84, max(4, topX + dir * 10))
            let botX = min(84, max(4, topX + dir * 24))
            let botX2 = min(84, max(4, topX2 + dir * 28))
            var beam = Path()
            beam.move(to: CGPoint(x: topX, y: 4))
            beam.addLine(to: CGPoint(x: topX2, y: 4))
            beam.addLine(to: CGPoint(x: botX2, y: 74))
            beam.addLine(to: CGPoint(x: botX, y: 74))
            beam.closeSubpath()
            fill(beam, BonsaiColor(0xFFF0B4, (scene.dark ? 0.08 : 0.11) * env))

            let spots = perches()
            var stars = Path()
            var peak: Double = 0
            for i in 0..<min(3, spots.count) {
                let c = spots[(air.seed + i * 2) % spots.count]
                let u = (air.progress * 1.5 - Double(i) * 0.22) / 0.55
                guard u > 0, u < 1 else { continue }
                let a = sin(.pi * u)
                peak = max(peak, a)
                let r = CGFloat(1.6 + 1.6 * a), o = CGPoint(x: min(82, max(6, c.x + CGFloat(i - 1) * 2.5)), y: min(88, max(6, c.y)))
                stars.move(to: CGPoint(x: o.x, y: o.y - r)); stars.addQuadCurve(to: CGPoint(x: o.x + r, y: o.y), control: o)
                stars.addQuadCurve(to: CGPoint(x: o.x, y: o.y + r), control: o); stars.addQuadCurve(to: CGPoint(x: o.x - r, y: o.y), control: o)
                stars.addQuadCurve(to: CGPoint(x: o.x, y: o.y - r), control: o)
                stars.closeSubpath()
            }
            if !stars.isEmpty {
                fill(stars, BonsaiColor(0xFFF0B4, 0.92 * peak))
            }
        }

        /// Mist: a few long pale wisps drift slowly past the pot and the lower branches. Each is three flat layers,
        /// one inside the other, so its edge is soft without a blur.
        mutating func mist(_ air: BonsaiAir) {
            let p = CGFloat(air.progress)
            let alpha = 0.075 * Builder.envelope(air, rise: 5, fall: 6)
            let tone = BonsaiColor(scene.dark ? 0xDCE6F0 : 0x8494A6, alpha)
            let wisps: [(y: CGFloat, half: CGFloat, height: CGFloat)] = [(52, 24, 4.5), (66, 31, 5.5), (79, 27, 5), (90, 33, 6)]
            var layers = [Path(), Path(), Path()]
            for (i, wisp) in wisps.enumerated() {
                let way: CGFloat = i % 2 == 0 ? 1 : -1
                let cx = 44 + way * (-9 + 18 * p) + CGFloat(BonsaiArt.hash(air.seed &+ i, 83) - 0.5) * 4
                for (k, part) in [1, 0.72, 0.44].enumerated() {
                    let rx = wisp.half * part, ry = wisp.height / 2 * (0.55 + 0.45 * part)
                    layers[k].addEllipse(in: CGRect(x: cx - rx, y: wisp.y - ry, width: rx * 2, height: ry * 2))
                }
            }
            for layer in layers { fill(layer, tone) }
        }

        /// A drink: a small can tips in, water falls, the tree perks up (in `init`), a few glints, and it is gone.
        mutating func pouring() {
            guard let pour = scene.pour else { return }
            let w = CGFloat(min(1, max(0, pour)))
            if scene.carePop { pop(w) }
            switch scene.care {
            case .mist?: misting(w); return
            case .trim?: trimming(w); return
            case .sun?: sunning(w); return
            case .water?, nil: break
            }
            let presence = min(1, w / 0.1) * min(1, max(0, (0.9 - w) / 0.16))
            let tilt = -0.62 * min(1, max(0, (w - 0.06) / 0.16)) * min(1, max(0, (0.78 - w) / 0.14))
            let centre = CGPoint(x: 70, y: 13 - 3 * (1 - min(1, w / 0.12)))
            let turn = CGAffineTransform(translationX: centre.x, y: centre.y).rotated(by: tilt)
            if presence > 0.01 {
                let tin = lit(BonsaiColor(scene.dark ? 0x9DB4C4 : 0x7F9BAE)).alpha(Double(presence))
                var can = Path()
                can.addRoundedRect(in: CGRect(x: -6, y: -5, width: 12, height: 10), cornerSize: CGSize(width: 2, height: 2))
                // The spout, reaching out to the left.
                can.move(to: CGPoint(x: -5.5, y: 2.5)); can.addLine(to: CGPoint(x: -14, y: -4.6)); can.addLine(to: CGPoint(x: -12.6, y: -6))
                can.addLine(to: CGPoint(x: -5.5, y: -1)); can.closeSubpath()
                can.addEllipse(in: CGRect(x: -16, y: -7.6, width: 4.2, height: 4.2))
                fill(can.applying(turn), tin)
                var handle = Path()
                handle.move(to: CGPoint(x: 5.5, y: -3.2))
                handle.addQuadCurve(to: CGPoint(x: 5.5, y: 3.4), control: CGPoint(x: 11.5, y: 0))
                stroke(handle.applying(turn), tin, 1.5)
                fill(Path(roundedRect: CGRect(x: -4.2, y: -3.6, width: 2, height: 6.4), cornerRadius: 1).applying(turn),
                     BonsaiColor(0xFFFFFF, 0.25 * Double(presence)))
            }
            // Water, from the rose to the soil.
            let rose = CGPoint(x: -14, y: -5.5).applying(turn)
            var water = Path()
            for i in 0..<7 {
                let u = (w - 0.2 - CGFloat(i) * 0.055) / 0.26
                guard u > 0, u < 1 else { continue }
                let targetX = root.x + CGFloat(i % 3 - 1) * 3.2
                let x = rose.x + (targetX - rose.x) * u
                let y = rose.y + (78 - rose.y) * u * u
                water.addEllipse(in: CGRect(x: x - 1.15, y: y - 1.15, width: 2.3, height: 2.3))
                water.move(to: CGPoint(x: x - 0.95, y: y - 0.6)); water.addLine(to: CGPoint(x: x + 0.45, y: y - 3.4 - 2 * u)); water.addLine(to: CGPoint(x: x + 0.95, y: y - 0.6))
                water.closeSubpath()
            }
            fill(water, BonsaiColor(scene.dark ? 0x8CCBF4 : 0x5FB2E6, 0.9))
            // Glints as it perks up (richer warm-emerald sparkles when a new branch grows).
            let glint = BonsaiColor(scene.grew ? 0xD8F29B : 0xFFE9A8, Double(sin(.pi * min(1, max(0, (w - 0.50) / 0.46)))))
            if glint.a > 0.02 {
                var stars = Path()
                let points: [CGPoint] = scene.grew
                    ? [CGPoint(x: -15, y: -46), CGPoint(x: 16, y: -52), CGPoint(x: 5, y: -30), CGPoint(x: -8, y: -56), CGPoint(x: 12, y: -22)]
                    : [CGPoint(x: -15, y: -46), CGPoint(x: 16, y: -52), CGPoint(x: 5, y: -30)]
                for (i, q) in points.enumerated() {
                    let raw = place(q)
                    let c = CGPoint(x: min(82, max(6, raw.x)), y: min(88, max(6, raw.y)))
                    let r: CGFloat = (scene.grew ? 2.9 : 2.6) - CGFloat(i % 3) * 0.45
                    stars.move(to: CGPoint(x: c.x, y: c.y - r)); stars.addQuadCurve(to: CGPoint(x: c.x + r, y: c.y), control: c)
                    stars.addQuadCurve(to: CGPoint(x: c.x, y: c.y + r), control: c); stars.addQuadCurve(to: CGPoint(x: c.x - r, y: c.y), control: c)
                    stars.addQuadCurve(to: CGPoint(x: c.x, y: c.y - r), control: c)
                    stars.closeSubpath()
                }
                fill(stars, glint)
            }
            perk(w)
        }

        /// The leaves perk up at the end of a drink: two fresh little leaves rise from the crown and fade.
        mutating func perk(_ w: CGFloat) {
            let u = (w - 0.62) / 0.36
            guard u > 0, u < 1 else { return }
            let crown = perches()[0]
            var path = Path()
            for side: CGFloat in [-1, 1] {
                let c = CGPoint(x: min(84, max(4, crown.x + side * (3 + 3 * u))), y: min(86, max(4, crown.y - 4 - 6 * u)))
                path.addPath(Builder.leafPath().applying(CGAffineTransform(translationX: c.x, y: c.y).rotated(by: side * (0.7 + 0.5 * u)).scaledBy(x: 0.8, y: 0.8)))
            }
            fill(path, leaf(BonsaiColor(0x8CC46A)).alpha(Double(sin(.pi * u)) * 0.85))
        }

        /// Companion mode: a little heart (or, for a trim, a leaf) pops up from the crown.
        mutating func pop(_ w: CGFloat) {
            let u = (w - 0.45) / 0.5
            guard u > 0, u < 1 else { return }
            let crown = perches()[0]
            let c = CGPoint(x: min(82, max(6, crown.x + 6)), y: min(80, max(6, crown.y - 6 - 10 * u)))
            let a = Double(sin(.pi * u))
            if scene.care == .trim {
                fill(Builder.leafPath().applying(CGAffineTransform(translationX: c.x, y: c.y).rotated(by: -0.6).scaledBy(x: 1.3, y: 1.3)),
                     leaf(BonsaiColor(0x7FBF5E)).alpha(a))
            } else {
                fill(Builder.heart(at: c, size: 4.2 + 1.4 * sin(.pi * u)), BonsaiColor(0xF0728F, 0.9 * a))
            }
        }

        /// A mist: a small spray bottle at the top right, and a fan of fine droplets settling on the foliage.
        mutating func misting(_ w: CGFloat) {
            let presence = Double(min(1, w / 0.1) * min(1, max(0, (0.9 - w) / 0.16)))
            if presence > 0.01 {
                var bottle = Path()
                bottle.addRoundedRect(in: CGRect(x: 69, y: 9, width: 7, height: 10), cornerSize: CGSize(width: 2, height: 2))
                bottle.addRect(CGRect(x: 70.5, y: 6, width: 4, height: 3))
                bottle.addRect(CGRect(x: 67, y: 6.4, width: 4, height: 1.4))
                fill(bottle, lit(BonsaiColor(scene.dark ? 0xA9D3D9 : 0x7DB6BF)).alpha(presence))
            }
            var drops = Path()
            for i in 0..<12 {
                let u = (w - 0.12 - CGFloat(i % 4) * 0.05) / 0.5
                guard u > 0, u < 1 else { continue }
                let spread = CGFloat(i) / 11
                let x = 66 - (40 * spread + 10) * u
                let y = 7 + (14 + 30 * spread) * u
                drops.addEllipse(in: CGRect(x: max(3, x) - 0.6, y: min(88, y) - 0.6, width: 1.2, height: 1.2))
            }
            fill(drops, BonsaiColor(scene.dark ? 0xCDEBFA : 0x8CC7EA, 0.8))
        }

        /// A trim: small scissors snip at a pad and two clippings fall to the stand.
        mutating func trimming(_ w: CGFloat) {
            let spots = perches()
            let at = spots[min(spots.count - 1, 1)]
            let c = CGPoint(x: min(78, max(10, at.x + 5)), y: min(80, max(10, at.y)))
            let presence = Double(min(1, w / 0.1) * min(1, max(0, (0.85 - w) / 0.15)))
            if presence > 0.01 {
                let open = 0.25 + 0.25 * abs(sin(Double(w) * 18))
                var blades = Path()
                for side: Double in [-1, 1] {
                    let a = CGFloat(side * open)
                    let tip = CGPoint(x: c.x - 7 * cos(a), y: c.y - 7 * sin(a))
                    blades.move(to: c); blades.addLine(to: tip)
                    blades.addEllipse(in: CGRect(x: c.x + 2.2 * cos(a) - 1.2, y: c.y + 2.2 * sin(a) - 1.2, width: 2.4, height: 2.4))
                }
                stroke(blades, lit(BonsaiColor(0x9AA5AE)).alpha(presence), 0.8)
            }
            var clippings = Path()
            for i in 0..<2 {
                let u = (w - 0.3 - CGFloat(i) * 0.1) / 0.55
                guard u > 0, u < 1 else { continue }
                let x = c.x - 6 + CGFloat(i) * 4 + 3 * sin(u * 6)
                let y = c.y + (93 - c.y) * u * u
                clippings.addPath(Builder.leafPath().applying(CGAffineTransform(translationX: min(84, max(4, x)), y: min(93.5, y)).rotated(by: u * 5)))
            }
            fill(clippings, leafColour())
        }

        /// Some sun: a warm glow and a few short rays about the crown.
        mutating func sunning(_ w: CGFloat) {
            let a = Double(sin(.pi * min(1, max(0, w))))
            let crown = perches()[0]
            let c = CGPoint(x: min(70, max(18, crown.x)), y: min(60, max(18, crown.y)))
            let r: CGFloat = 13 + 4 * w
            fill(Path(ellipseIn: CGRect(x: c.x - r, y: c.y - r, width: r * 2, height: r * 2)), BonsaiColor(0xFFD98A, 0.18 * a))
            var rays = Path()
            for i in 0..<8 {
                let ang = CGFloat(i) * .pi / 4 + w * 0.6
                let r0 = r + 1, r1 = r + 4 + 2 * sin(w * .pi)
                rays.move(to: CGPoint(x: c.x + r0 * cos(ang), y: c.y + r0 * sin(ang)))
                rays.addLine(to: CGPoint(x: c.x + r1 * cos(ang), y: c.y + r1 * sin(ang)))
            }
            stroke(rays, BonsaiColor(0xF5B942, 0.7 * a), 0.9)
        }
    }
}
