// Drawn marks for the personal agents (9 December 2026; docs/proposals/2026-12-09-agents-pane-redesign-fable.md):
// ChatGPT and its dots, Hermes and Muse had only initials, while the coding agents wear their apps' icons. Each mark is a
// few vector paths on a rounded tile, drawn by SwiftUI at any size: no image files, no fetches, no dependencies. Light
// and Dark follow the palette. They are stylised marks for telling agents apart, not copies of anyone's artwork.

import SwiftUI

/// An agent with a drawn mark.
public enum AgentBrand: String, Sendable, Hashable, CaseIterable {
    /// ChatGPT, its scheduled dots and any ChatGPT helper: a six-petal knot.
    case chatGPT
    /// Hermes: a winged staff, on emerald.
    case hermes
    /// Muse: a lyre-like wave under a star point, on slate blue.
    case muse

    /// The mark for an agent key (`AgentConnections.key`): ChatGPT for a ChatGPT helper or any "ChatGPT …" name, Hermes
    /// and Muse by name. Nil for everyone else, who keeps an app icon or initials.
    public static func of(key: String, chatGPT: Bool = false) -> AgentBrand? {
        if chatGPT || key.hasPrefix("chatgpt") { return .chatGPT }
        if key == KnownAgent.hermes.key { return .hermes }
        if key == "muse" { return .muse }
        return nil
    }
}

/// A brand mark on its tile, the size of any other agent face.
struct AgentBrandMark: View {
    @Environment(\.apPalette) private var p
    var brand: AgentBrand
    var size: CGFloat

    var body: some View {
        let tile = RoundedRectangle(cornerRadius: size * 0.3, style: .continuous)
        ZStack {
            tile.fill(background)
            mark.frame(width: size * 0.7, height: size * 0.7)
        }
        .frame(width: size, height: size)
        .overlay(tile.strokeBorder(p.line.opacity(brand == .chatGPT ? 0.6 : 0), lineWidth: 0.5))
    }

    private var background: Color {
        switch brand {
        case .chatGPT: p.ink
        case .hermes: AgentBrandMark.emerald(dark: p.isDark)
        case .muse: AgentBrandMark.slate(dark: p.isDark)
        }
    }

    @ViewBuilder private var mark: some View {
        let line = max(1, size * 0.055)
        switch brand {
        case .chatGPT:
            // Thinner than the other marks' lines: six links cross, and a heavy stroke fills the centre in at 20 pt.
            ChatGPTKnotShape().stroke(p.background, style: StrokeStyle(lineWidth: max(0.75, size * 0.034), lineCap: .round, lineJoin: .round))
        case .hermes:
            ZStack {
                HermesWingsShape().stroke(.white, style: StrokeStyle(lineWidth: line, lineCap: .round, lineJoin: .round))
                HermesHeadShape().fill(.white)
            }
        case .muse:
            ZStack {
                MuseWaveShape().stroke(.white, style: StrokeStyle(lineWidth: line * 1.15, lineCap: .round, lineJoin: .round))
                MuseStarShape().fill(.white)
            }
        }
    }

    /// Emerald, a little lighter on dark backgrounds.
    static func emerald(dark: Bool) -> Color {
        dark ? Color(red: 0.16, green: 0.68, blue: 0.50) : Color(red: 0.05, green: 0.56, blue: 0.40)
    }

    /// Slate blue, a little lighter on dark backgrounds.
    static func slate(dark: Bool) -> Color {
        dark ? Color(red: 0.47, green: 0.55, blue: 0.78) : Color(red: 0.35, green: 0.43, blue: 0.65)
    }
}

// MARK: - The shapes (unit square, scaled to the rect)

private extension CGRect {
    func at(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: minX + x * width, y: minY + y * height) }
}

/// Six rounded links turned 60° apart around an open hexagonal centre: the knot read as a blossom.
struct ChatGPTKnotShape: Shape {
    /// Link width, length and distance from the centre, as fractions of the side. Set so the links' inner ends stop
    /// `hole` short of the centre (an open hexagon, never a filled blob at 20–28 pt) and their outer ends stay inside.
    static let width: CGFloat = 0.20, length: CGFloat = 0.40, offset: CGFloat = 0.28

    /// How far the nearest edge of any link stays from the centre, as a fraction of the side.
    static var hole: CGFloat {
        // The inner end cap's centre, in the link's frame leaned 30°, then less the cap's radius.
        let axis = (length - width) / 2
        let x = axis * sin(.pi / 6), y = offset - axis * cos(.pi / 6)
        return (x * x + y * y).squareRoot() - width / 2
    }

    /// How far the farthest edge of any link reaches from the centre, as a fraction of the side.
    static var reach: CGFloat {
        let axis = (length - width) / 2
        let x = axis * sin(.pi / 6), y = offset + axis * cos(.pi / 6)
        return (x * x + y * y).squareRoot() + width / 2
    }

    func path(in rect: CGRect) -> Path {
        let side = min(rect.width, rect.height)
        let c = CGPoint(x: rect.midX, y: rect.midY)
        let w = side * Self.width, h = side * Self.length
        var path = Path()
        for k in 0..<6 {
            let angle = Double(k) * .pi / 3
            // Each link stands out from the centre, leaned 30°, so neighbours cross like woven loops around a hexagon.
            let link = Path(roundedRect: CGRect(x: -w / 2, y: -h / 2, width: w, height: h), cornerRadius: w / 2)
            let t = CGAffineTransform(translationX: c.x, y: c.y)
                .rotated(by: angle)
                .translatedBy(x: 0, y: -side * Self.offset)
                .rotated(by: .pi / 6)
            path.addPath(link, transform: t)
        }
        return path
    }
}

/// A staff with three feathers either side.
struct HermesWingsShape: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path()
        path.move(to: rect.at(0.5, 0.30))
        path.addLine(to: rect.at(0.5, 0.92))
        let feathers: [(start: CGFloat, end: (CGFloat, CGFloat), control: (CGFloat, CGFloat))] = [
            (0.38, (0.98, 0.16), (0.74, 0.40)),
            (0.50, (0.90, 0.36), (0.72, 0.52)),
            (0.62, (0.78, 0.56), (0.64, 0.64)),
        ]
        for f in feathers {
            for side in [1.0, -1.0] as [CGFloat] {
                let x = { (u: CGFloat) in 0.5 + side * (u - 0.5) }
                path.move(to: rect.at(x(0.56), f.start))
                path.addQuadCurve(to: rect.at(x(f.end.0), f.end.1), control: rect.at(x(f.control.0), f.control.1))
            }
        }
        return path
    }
}

/// The staff's round head.
struct HermesHeadShape: Shape {
    func path(in rect: CGRect) -> Path {
        let r = min(rect.width, rect.height) * 0.09
        let c = rect.at(0.5, 0.18)
        return Path(ellipseIn: CGRect(x: c.x - r, y: c.y - r, width: r * 2, height: r * 2))
    }
}

/// A rising and falling line, like a lyre's strings seen side on.
struct MuseWaveShape: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path()
        path.move(to: rect.at(0.06, 0.84))
        path.addCurve(to: rect.at(0.5, 0.62), control1: rect.at(0.18, 0.30), control2: rect.at(0.36, 0.30))
        path.addCurve(to: rect.at(0.94, 0.84), control1: rect.at(0.64, 0.30), control2: rect.at(0.82, 0.30))
        return path
    }
}

/// A four-point star above the wave.
struct MuseStarShape: Shape {
    func path(in rect: CGRect) -> Path {
        let c = rect.at(0.5, 0.18)
        let r = min(rect.width, rect.height) * 0.16, i = r * 0.28
        var path = Path()
        path.move(to: CGPoint(x: c.x, y: c.y - r))
        path.addQuadCurve(to: CGPoint(x: c.x + r, y: c.y), control: CGPoint(x: c.x + i, y: c.y - i))
        path.addQuadCurve(to: CGPoint(x: c.x, y: c.y + r), control: CGPoint(x: c.x + i, y: c.y + i))
        path.addQuadCurve(to: CGPoint(x: c.x - r, y: c.y), control: CGPoint(x: c.x - i, y: c.y + i))
        path.addQuadCurve(to: CGPoint(x: c.x, y: c.y - r), control: CGPoint(x: c.x - i, y: c.y - i))
        path.closeSubpath()
        return path
    }
}
