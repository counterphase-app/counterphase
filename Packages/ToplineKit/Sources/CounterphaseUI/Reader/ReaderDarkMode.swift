// Reader dark mode (5 December 2026): a small, discreet moon/sun toggle in the Mail, Feeds and Reading list readers
// that darkens HTML mails and web pages whose background is white or light, while keeping every piece of content
// readable: WCAG AA text contrast, uninverted photos, visible logos, meaningful coloured buttons and remapped inline
// styles. The global choice is kept in UserDefaults (defaulting to following the app/system appearance), with cheap
// per-item overrides via ⌥-click or the button's menu.

import Foundation
import SwiftUI
import Observation
import CounterphaseDesign
#if os(macOS)
import AppKit
import WebKit
#endif

/// Global reader dark mode preference. `.system` follows the app's current colour scheme (which itself follows macOS
/// unless overridden in Settings → Appearance).
public enum ReaderDarkMode: String, Codable, Sendable, CaseIterable, Identifiable {
    case system
    case dark
    case light

    public var id: String { rawValue }

    public var label: String {
        switch self {
        case .system: "Follow appearance"
        case .dark: "Always dark"
        case .light: "Always light"
        }
    }
}

/// Remembers the global reader dark mode choice in UserDefaults and keeps cheap, bounded per-item overrides in memory.
@MainActor @Observable
public final class ReaderDarkModeStore {
    public static let shared = ReaderDarkModeStore()
    public static let key = "counterphase.reader.darkMode"
    static let maxOverrides = 200

    @ObservationIgnored private let defaults: UserDefaults

    public var mode: ReaderDarkMode {
        didSet {
            if mode != oldValue {
                defaults.set(mode.rawValue, forKey: Self.key)
            }
        }
    }

    /// Per-item overrides (`itemKey -> dark`), kept in insertion/update order so the oldest evicts past `maxOverrides`.
    public private(set) var overrides: [String: Bool] = [:]
    @ObservationIgnored private var overrideOrder: [String] = []

    public init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        if let raw = defaults.string(forKey: Self.key), let parsed = ReaderDarkMode(rawValue: raw) {
            self.mode = parsed
        } else {
            self.mode = .system
        }
    }

    /// Whether reader dark mode is active for `itemKey` under the current system/app appearance.
    public func isDark(for itemKey: String?, systemIsDark: Bool) -> Bool {
        if let itemKey, let override = overrides[itemKey] {
            return override
        }
        switch mode {
        case .system: return systemIsDark
        case .dark: return true
        case .light: return false
        }
    }

    /// True when `itemKey` currently has an explicit per-item override.
    public func hasOverride(for itemKey: String?) -> Bool {
        guard let itemKey else { return false }
        return overrides[itemKey] != nil
    }

    /// Normal click: flips the global preference relative to what is currently shown and clears any override on this item
    /// so the click takes effect at once and sticks for subsequent items.
    public func toggleGlobal(for itemKey: String?, systemIsDark: Bool) {
        let next = !isDark(for: itemKey, systemIsDark: systemIsDark)
        if let itemKey {
            clearOverride(for: itemKey)
        }
        mode = next ? .dark : .light
    }

    /// ⌥-click or menu action: flips only this item without changing the global preference.
    public func toggleOverride(for itemKey: String, systemIsDark: Bool) {
        let next = !isDark(for: itemKey, systemIsDark: systemIsDark)
        let globalValue: Bool = switch mode {
        case .system: systemIsDark
        case .dark: true
        case .light: false
        }
        if next == globalValue {
            clearOverride(for: itemKey)
        } else {
            setOverride(next, for: itemKey)
        }
    }

    public func setOverride(_ dark: Bool, for itemKey: String) {
        overrides[itemKey] = dark
        overrideOrder.removeAll { $0 == itemKey }
        overrideOrder.append(itemKey)
        while overrideOrder.count > Self.maxOverrides {
            let oldest = overrideOrder.removeFirst()
            overrides.removeValue(forKey: oldest)
        }
    }

    public func clearOverride(for itemKey: String) {
        overrides.removeValue(forKey: itemKey)
        overrideOrder.removeAll { $0 == itemKey }
    }

    public func setGlobal(_ newMode: ReaderDarkMode, clearing itemKey: String? = nil) {
        if let itemKey { clearOverride(for: itemKey) }
        mode = newMode
    }
}

// MARK: - Colour Math (WCAG 2.1)

/// Pure sRGB relative luminance and WCAG 2.1 contrast helpers (shared by palette design and contrast tests).
public enum ReaderDarkColorMath {
    public struct RGB: Equatable, Sendable {
        public var r: Double
        public var g: Double
        public var b: Double

        public init(r: Double, g: Double, b: Double) {
            self.r = r; self.g = g; self.b = b
        }

        public init(hex: UInt32) {
            self.r = Double((hex >> 16) & 0xFF)
            self.g = Double((hex >> 8) & 0xFF)
            self.b = Double(hex & 0xFF)
        }

        public var cssHex: String {
            String(format: "#%02x%02x%02x",
                   Int(max(0, min(255, r.rounded()))),
                   Int(max(0, min(255, g.rounded()))),
                   Int(max(0, min(255, b.rounded()))))
        }
    }

    /// WCAG 2.1 relative luminance in `[0, 1]` for 0…255 sRGB channels.
    public static func relativeLuminance(_ c: RGB) -> Double {
        func linear(_ channel: Double) -> Double {
            let s = max(0, min(1, channel / 255.0))
            return s <= 0.04045 ? s / 12.92 : pow((s + 0.055) / 1.055, 2.4)
        }
        return 0.2126 * linear(c.r) + 0.7152 * linear(c.g) + 0.0722 * linear(c.b)
    }

    /// WCAG 2.1 contrast ratio in `[1, 21]`.
    public static func contrastRatio(_ a: RGB, _ b: RGB) -> Double {
        let la = relativeLuminance(a)
        let lb = relativeLuminance(b)
        let hi = max(la, lb), lo = min(la, lb)
        return (hi + 0.05) / (lo + 0.05)
    }

    /// Porter-Duff source-over alpha composite of `fg` (alpha `a` in 0…1) onto opaque `bg`.
    public static func composite(_ fg: RGB, alpha: Double, over bg: RGB) -> RGB {
        let a = max(0, min(1, alpha))
        return RGB(
            r: fg.r * a + bg.r * (1 - a),
            g: fg.g * a + bg.g * (1 - a),
            b: fg.b * a + bg.b * (1 - a)
        )
    }
}

// MARK: - Reader Dark Palette

/// Dark surface & text tokens for darkened HTML documents, aligned with Counterphase's three dark styles.
public struct ReaderDarkPalette: Equatable, Sendable {
    public var bg: UInt32
    public var card: UInt32
    public var card2: UInt32
    public var line: UInt32
    public var ink: UInt32
    public var text: UInt32
    public var dim: UInt32
    public var link: UInt32
    public var visitedLink: UInt32

    public static func forStyle(_ style: DarkStyle) -> ReaderDarkPalette {
        switch style {
        case .black:
            // Slightly lifted above pure #050506 so long-form reading stays gentle while matching Black cards.
            ReaderDarkPalette(
                bg: 0x101114, card: 0x181A1F, card2: 0x22252C, line: 0x31343D,
                ink: 0xF1F2F4, text: 0xDCDEE3, dim: 0xA6AAB4,
                link: 0x7EB6FF, visitedLink: 0xB89DFF
            )
        case .mocha:
            ReaderDarkPalette(
                bg: 0x1E1E2E, card: 0x262638, card2: 0x303046, line: 0x41435C,
                ink: 0xEAEDFC, text: 0xD3DAF4, dim: 0xA9B0CE,
                link: 0x89B4FA, visitedLink: 0xCBA6F7
            )
        case .graphite:
            ReaderDarkPalette(
                bg: 0x22252C, card: 0x2B2F38, card2: 0x343945, line: 0x454B59,
                ink: 0xEFF1F5, text: 0xD9DCE3, dim: 0xABB1BC,
                link: 0x82B8FF, visitedLink: 0xC2ADFF
            )
        }
    }

    public var swiftUIBackground: Color { Color(hex: bg) }
    public var swiftUIText: Color { Color(hex: text) }

    #if os(macOS)
    public var nsBackground: NSColor {
        let c = srgbComponents(bg)
        return NSColor(srgbRed: c.red, green: c.green, blue: c.blue, alpha: 1)
    }
    #endif

    fileprivate var jsObjectLiteral: String {
        func rgb(_ hex: UInt32) -> String {
            "[\((hex >> 16) & 0xFF),\((hex >> 8) & 0xFF),\(hex & 0xFF)]"
        }
        func css(_ hex: UInt32) -> String {
            ReaderDarkColorMath.RGB(hex: hex).cssHex
        }
        return """
        {bg:\(rgb(bg)),card:\(rgb(card)),card2:\(rgb(card2)),line:\(rgb(line)),\
        ink:\(rgb(ink)),text:\(rgb(text)),dim:\(rgb(dim)),link:\(rgb(link)),visited:\(rgb(visitedLink)),\
        bgHex:'\(css(bg))',cardHex:'\(css(card))',card2Hex:'\(css(card2))',lineHex:'\(css(line))',\
        inkHex:'\(css(ink))',textHex:'\(css(text))',dimHex:'\(css(dim))',linkHex:'\(css(link))',visitedHex:'\(css(visitedLink))'}
        """
    }
}

// MARK: - Luminance-Aware Dark Mode Engine (WKWebView client world)

/// Generates the self-contained script executed inside WebKit's `.defaultClient` content world.
///
/// Key guarantees:
/// - Runs purely in `.defaultClient`, so `allowsContentJavaScript = false` stays enforced for HTML mail.
/// - Detects whether the document is already dark before remapping (leaving native dark themes intact).
/// - Remaps light neutral backgrounds to the active dark palette and pale tinted boxes to hue-preserving dark tints.
/// - Preserves saturated coloured buttons/badges and deepens them slightly only if needed so their text meets WCAG AA.
/// - Enforces WCAG AA contrast (>= 4.6:1 margin) on every text element against its true resolved background.
/// - Never inverts `<img>`, `<picture>`, `<video>` or `<canvas>`.
/// - Protects dark transparent logos with a crisp light backing plate (or subtle halo when cross-origin), and lifts
///   dark monochrome inline `<svg>` paths on web pages.
/// - Saves original inline styles in a `WeakMap` so toggling dark mode off restores the page instantly without reload.
/// - Stays light on CPU: one top-down iterative walk with memoised colour math, no polling, and an optional debounced
///   child-list observer for dynamic web pages only.
public enum ReaderDarkEngine {
    static let styleID = "counterphase-reader-dark-base"

    /// One-time helper library injected into `.defaultClient` (safe to re-evaluate idempotently).
    static let engineScript: String = #"""
    (() => {
      if (window.__cpReaderDark && window.__cpReaderDark.v === 1) return;

      const STYLE_ID = 'counterphase-reader-dark-base';
      const MIN_CONTRAST = 4.6;
      const MAX_NODES = 6000;
      const SKIP_TAGS = new Set(['SCRIPT','STYLE','NOSCRIPT','META','LINK','TITLE','HEAD','BASE','TEMPLATE','BR','WBR','COL','COLGROUP']);
      const MEDIA_TAGS = new Set(['IMG','PICTURE','VIDEO','AUDIO','CANVAS','IFRAME','OBJECT','EMBED']);
      const BUTTON_TAGS = new Set(['BUTTON','SUMMARY']);
      const LOGO_RE = /\b(logo|wordmark|brand|emblem|mark|signature|masthead|logotype)\b/i;

      const state = {
        v: 1,
        active: false,
        observe: false,
        palette: null,
        saved: new WeakMap(),
        modified: new Set(),
        listeners: [],
        observer: null,
        pending: new Set(),
        timer: 0,
        raf: 0,
        canvas: null,
        ctx: null
      };

      const clamp = (x, lo, hi) => x < lo ? lo : (x > hi ? hi : x);

      function linearize(c) {
        const s = clamp(c / 255, 0, 1);
        return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      }

      function relLum(rgb) {
        return 0.2126 * linearize(rgb[0]) + 0.7152 * linearize(rgb[1]) + 0.0722 * linearize(rgb[2]);
      }

      function contrast(a, b) {
        const la = relLum(a), lb = relLum(b);
        return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
      }

      function composite(fg, a, bg) {
        const alpha = clamp(a, 0, 1);
        return [
          fg[0] * alpha + bg[0] * (1 - alpha),
          fg[1] * alpha + bg[1] * (1 - alpha),
          fg[2] * alpha + bg[2] * (1 - alpha)
        ];
      }

      function rgbToHsl(rgb) {
        const r = clamp(rgb[0] / 255, 0, 1);
        const g = clamp(rgb[1] / 255, 0, 1);
        const b = clamp(rgb[2] / 255, 0, 1);
        const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
        const l = (mx + mn) / 2;
        const d = mx - mn;
        if (d < 1e-6) return [0, 0, l];
        const s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
        let h;
        if (mx === r) h = ((g - b) / d + (g < b ? 6 : 0));
        else if (mx === g) h = ((b - r) / d + 2);
        else h = ((r - g) / d + 4);
        return [h * 60, s, l];
      }

      function hslToRgb(h, s, l) {
        const c = (1 - Math.abs(2 * l - 1)) * s;
        const hp = ((h % 360) + 360) % 360 / 60;
        const x = c * (1 - Math.abs((hp % 2) - 1));
        let r = 0, g = 0, b = 0;
        if (hp < 1) { r = c; g = x; }
        else if (hp < 2) { r = x; g = c; }
        else if (hp < 3) { g = c; b = x; }
        else if (hp < 4) { g = x; b = c; }
        else if (hp < 5) { r = x; b = c; }
        else { r = c; b = x; }
        const m = l - c / 2;
        return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
      }

      function toCssRgb(rgb, a) {
        const r = Math.round(clamp(rgb[0], 0, 255));
        const g = Math.round(clamp(rgb[1], 0, 255));
        const b = Math.round(clamp(rgb[2], 0, 255));
        return (a !== undefined && a < 0.995) ? `rgba(${r}, ${g}, ${b}, ${Number(a.toFixed(3))})` : `rgb(${r}, ${g}, ${b})`;
      }

      function parseColor(str) {
        if (!str || str === 'transparent' || str === 'none') return null;
        let m = str.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,\/]\s*([\d.]+%?))?\s*\)$/i);
        if (m) {
          let a = 1;
          if (m[4] !== undefined) a = m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
          return { rgb: [parseFloat(m[1]), parseFloat(m[2]), parseFloat(m[3])], a: clamp(a, 0, 1) };
        }
        m = str.match(/^color\(\s*(?:srgb|display-p3)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+%?))?\s*\)$/i);
        if (m) {
          let a = 1;
          if (m[4] !== undefined) a = m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
          return {
            rgb: [parseFloat(m[1]) * 255, parseFloat(m[2]) * 255, parseFloat(m[3]) * 255],
            a: clamp(a, 0, 1)
          };
        }
        return null;
      }

      function setProp(el, prop, value) {
        let rec = state.saved.get(el);
        if (!rec) {
          rec = Object.create(null);
          state.saved.set(el, rec);
          state.modified.add(el);
        }
        if (!(prop in rec)) {
          rec[prop] = [el.style.getPropertyValue(prop), el.style.getPropertyPriority(prop)];
        }
        el.style.setProperty(prop, value, 'important');
      }

      function restoreAll() {
        if (state.observer) {
          state.observer.disconnect();
          state.observer = null;
        }
        if (state.timer) { clearTimeout(state.timer); state.timer = 0; }
        if (state.raf) { cancelAnimationFrame(state.raf); state.raf = 0; }
        state.pending.clear();
        for (const [el, fn] of state.listeners) {
          el.removeEventListener('load', fn);
        }
        state.listeners = [];
        const styleEl = document.getElementById(STYLE_ID);
        if (styleEl) styleEl.remove();
        for (const el of state.modified) {
          const rec = state.saved.get(el);
          if (!rec) continue;
          for (const prop of Object.keys(rec)) {
            const [val, prio] = rec[prop];
            if (val) el.style.setProperty(prop, val, prio || '');
            else el.style.removeProperty(prop);
          }
          state.saved.delete(el);
        }
        state.modified.clear();
      }

      function isButtonLike(el, cs) {
        const tag = (el.tagName || '').toUpperCase();
        if (BUTTON_TAGS.has(tag)) return true;
        if (tag === 'INPUT') {
          const t = (el.getAttribute('type') || '').toLowerCase();
          return t === 'button' || t === 'submit' || t === 'reset';
        }
        if (el.getAttribute('role') === 'button') return true;
        if (tag === 'A') {
          // A link with a visible background box is an email/web CTA button.
          return true;
        }
        // Email table-cell / div CTA button: short text, small subtree, often wrapping an <a> or rounded.
        if (tag === 'TD' || tag === 'TH' || tag === 'DIV' || tag === 'SPAN' || tag === 'P') {
          const txt = (el.textContent || '').trim();
          if (txt.length > 0 && txt.length <= 72 && el.children.length <= 3) {
            const hasLink = !!el.querySelector('a');
            const radius = parseFloat(cs.borderTopLeftRadius) || 0;
            const disp = cs.display;
            if (hasLink || radius >= 3 || disp === 'inline-block' || disp === 'inline-flex') return true;
          }
        }
        return false;
      }

      function liftContrastText(fgRgb, bgRgb, p, isLink) {
        const bgLum = relLum(bgRgb);
        if (contrast(fgRgb, bgRgb) >= MIN_CONTRAST) return null;

        const [h, s, l] = rgbToHsl(fgRgb);
        const darkBg = bgLum < 0.22;

        if (darkBg) {
          // Neutral / near-neutral text -> Counterphase ink/text/dim hierarchy.
          if (s < 0.16 && !isLink) {
            const candidate = l < 0.24 ? p.ink : (l < 0.42 ? p.text : p.dim);
            if (contrast(candidate, bgRgb) >= MIN_CONTRAST) return candidate;
            // Fallback binary search towards bright white.
            let lo = 0.55, hi = 0.98, best = p.ink;
            for (let i = 0; i < 12; i++) {
              const mid = (lo + hi) * 0.5;
              const c = hslToRgb(h, 0.04, mid);
              if (contrast(c, bgRgb) >= MIN_CONTRAST) { best = c; hi = mid; } else { lo = mid; }
            }
            return best;
          }
          // Coloured text or link: preserve hue, boost lightness until WCAG AA holds.
          const targetS = clamp(Math.max(s, isLink ? 0.65 : 0.48), 0.35, 0.92);
          let lo = Math.max(l, 0.42), hi = 0.96, best = p.ink;
          for (let i = 0; i < 14; i++) {
            const mid = (lo + hi) * 0.5;
            // Slightly soften saturation near very high lightness to avoid neon clipping.
            const effS = mid > 0.80 ? targetS * (1 - (mid - 0.80) * 1.4) : targetS;
            const c = hslToRgb(h, clamp(effS, 0.2, 0.92), mid);
            if (contrast(c, bgRgb) >= MIN_CONTRAST) { best = c; hi = mid; } else { lo = mid; }
          }
          if (contrast(best, bgRgb) >= MIN_CONTRAST) return best;
          return [245, 247, 250];
        } else {
          // Light preserved surface (e.g. bright yellow CTA button): pick highest-contrast dark or white ink.
          const darkInk = [16, 18, 22];
          const lightInk = [255, 255, 255];
          if (s >= 0.25 && l < 0.45) {
            // Try darkening along the same hue first.
            let lo = 0.04, hi = l, best = null;
            for (let i = 0; i < 12; i++) {
              const mid = (lo + hi) * 0.5;
              const c = hslToRgb(h, s, mid);
              if (contrast(c, bgRgb) >= MIN_CONTRAST) { best = c; lo = mid; } else { hi = mid; }
            }
            if (best) return best;
          }
          return contrast(darkInk, bgRgb) >= contrast(lightInk, bgRgb) ? darkInk : lightInk;
        }
      }

      // Deepen a saturated coloured CTA surface along its exact hue so white text meets WCAG AA.
      function deepenAccentForWhiteText(rgb) {
        const white = [255, 255, 255];
        if (contrast(white, rgb) >= MIN_CONTRAST) return rgb;
        const [h, s, l] = rgbToHsl(rgb);
        let lo = 0.14, hi = l, best = hslToRgb(h, s, 0.24);
        for (let i = 0; i < 14; i++) {
          const mid = (lo + hi) * 0.5;
          const c = hslToRgb(h, clamp(s * 1.04, 0, 1), mid);
          if (contrast(white, c) >= MIN_CONTRAST) { best = c; lo = mid; } else { hi = mid; }
        }
        return best;
      }

      function remapBackground(rgb, a, origParentBg, parentDarkBg, el, cs, p, isRoot) {
        const intended = a < 0.995 ? composite(rgb, a, origParentBg) : rgb;
        const lum = relLum(intended);
        const [h, s, l] = rgbToHsl(intended);
        const button = !isRoot && isButtonLike(el, cs);

        // Already genuinely dark surface: keep as-is!
        if (lum < 0.175) {
          return { css: null, effective: a < 0.995 ? composite(rgb, a, parentDarkBg) : rgb, preservedAccent: s >= 0.28 };
        }

        // Coloured button / badge / meaningful saturated brand surface: keep hue and meaning!
        const saturatedButton = button && s >= 0.30 && l <= 0.78;
        const saturatedMidAccent = !isRoot && s >= 0.36 && l <= 0.58 && lum <= 0.38;
        if (saturatedButton || saturatedMidAccent) {
          // Check whether this coloured button carries light text (most CTAs) or dark text (e.g. yellow CTAs).
          const textCol = parseColor(cs.color);
          const childLink = button && el.tagName !== 'A' ? el.querySelector('a') : null;
          const refCol = childLink ? parseColor(getComputedStyle(childLink).color) : textCol;
          const refLum = refCol ? relLum(refCol.rgb) : 0;
          const wantsWhiteText = (lum <= 0.42) && (refLum >= 0.55 || (l <= 0.56 && contrast([255,255,255], intended) >= 2.5));
          if (wantsWhiteText && contrast([255,255,255], intended) < MIN_CONTRAST) {
            const deepened = deepenAccentForWhiteText(intended);
            return { css: toCssRgb(deepened, a >= 0.995 ? 1 : a), effective: deepened, preservedAccent: true };
          }
          // Keep button colour faithfully!
          return { css: null, effective: intended, preservedAccent: true };
        }

        // Light pastel tinted callout / alert box (e.g. pale blue #eff6ff, pale yellow #fef9c3, pale red #fee2e2):
        if (!isRoot && s >= 0.22 && l > 0.58) {
          const newS = clamp(s * 0.55, 0.18, 0.48);
          const newL = clamp(0.13 + (1 - l) * 0.18, 0.13, 0.20);
          const mapped = hslToRgb(h, newS, newL);
          return { css: toCssRgb(mapped, a >= 0.995 ? 1 : a), effective: mapped, preservedAccent: false };
        }

        // Root html/body light background -> base dark surface.
        if (isRoot) {
          return { css: p.bgHex, effective: p.bg, preservedAccent: false };
        }

        // Neutral / near-neutral light surfaces: preserve card/table/zebra hierarchy without harshness.
        let target;
        if (l >= 0.97) {
          // Pure white card inside a tinted/grey wrapper keeps subtle lift if bordered, else blends with bg.
          const hasBorder = (parseFloat(cs.borderTopWidth) || 0) >= 0.5 || (parseFloat(cs.borderLeftWidth) || 0) >= 0.5;
          const parentIsDifferent = Math.abs(relLum(parentDarkBg) - relLum(p.bg)) > 0.004;
          target = (hasBorder || parentIsDifferent) ? p.card : p.bg;
        } else if (l >= 0.89) {
          target = p.card;
        } else if (l >= 0.72) {
          target = p.card2;
        } else {
          // Medium-light grey (0.45..0.72 lightness): remap to a muted dark grey.
          const mappedL = clamp(0.20 + (0.72 - l) * 0.18, 0.18, 0.28);
          target = hslToRgb(h, Math.min(s, 0.12), mappedL);
        }
        const eff = a < 0.995 ? composite(target, a, parentDarkBg) : target;
        return { css: toCssRgb(target, a >= 0.995 ? 1 : a), effective: eff, preservedAccent: false };
      }

      function remapLightGradient(bgImage, p) {
        if (!bgImage || bgImage === 'none' || !bgImage.includes('gradient(') || bgImage.includes('url(')) return null;
        const matches = bgImage.match(/rgba?\([^)]+\)|color\([^)]+\)/gi);
        if (!matches || matches.length === 0) return null;
        let sumLum = 0, count = 0, maxSat = 0;
        for (const m of matches) {
          const c = parseColor(m);
          if (!c || c.a < 0.1) continue;
          sumLum += relLum(c.rgb);
          maxSat = Math.max(maxSat, rgbToHsl(c.rgb)[1]);
          count++;
        }
        if (count === 0) return null;
        const avgLum = sumLum / count;
        if (avgLum >= 0.40 && maxSat < 0.45) {
          return p.card;
        }
        return null;
      }

      function remapBorders(el, cs, effectiveBg, p) {
        const sides = ['Top', 'Right', 'Bottom', 'Left'];
        for (const side of sides) {
          const w = parseFloat(cs['border' + side + 'Width']) || 0;
          if (w <= 0) continue;
          const style = cs['border' + side + 'Style'];
          if (!style || style === 'none' || style === 'hidden') continue;
          const c = parseColor(cs['border' + side + 'Color']);
          if (!c || c.a < 0.05) continue;
          const lum = relLum(c.rgb);
          const [h, s, l] = rgbToHsl(c.rgb);
          if (s < 0.22) {
            if (lum > 0.40 || lum < 0.03) {
              setProp(el, 'border-' + side.toLowerCase() + '-color', p.lineHex);
            }
          } else if (lum > 0.65 && l > 0.72) {
            // Very pale pastel border -> subtle dark tinted border.
            const mapped = hslToRgb(h, clamp(s * 0.55, 0.2, 0.5), 0.34);
            setProp(el, 'border-' + side.toLowerCase() + '-color', toCssRgb(mapped, c.a));
          } else if (contrast(c.rgb, effectiveBg) < 2.2) {
            const mapped = hslToRgb(h, clamp(s, 0.35, 0.8), 0.52);
            setProp(el, 'border-' + side.toLowerCase() + '-color', toCssRgb(mapped, c.a));
          }
        }
      }

      function analyzeImagePixels(img) {
        try {
          if (!state.canvas) {
            state.canvas = document.createElement('canvas');
            state.canvas.width = 24;
            state.canvas.height = 24;
            state.ctx = state.canvas.getContext('2d', { willReadFrequently: true });
          }
          const ctx = state.ctx;
          if (!ctx) return null;
          ctx.clearRect(0, 0, 24, 24);
          ctx.drawImage(img, 0, 0, 24, 24);
          const data = ctx.getImageData(0, 0, 24, 24).data;
          let transparent = 0, opaque = 0, darkOpaque = 0, lumSum = 0;
          const total = 24 * 24;
          for (let i = 0; i < data.length; i += 4) {
            const a = data[i + 3];
            if (a < 32) {
              transparent++;
            } else if (a >= 128) {
              opaque++;
              const lum = relLum([data[i], data[i + 1], data[i + 2]]);
              lumSum += lum;
              if (lum < 0.22) darkOpaque++;
            }
          }
          if (opaque === 0) return { kind: 'empty' };
          const transparentFrac = transparent / total;
          const meanOpaqueLum = lumSum / opaque;
          const darkFrac = darkOpaque / opaque;
          if (transparentFrac >= 0.12 && meanOpaqueLum < 0.24 && darkFrac >= 0.55) {
            return { kind: 'dark-transparent-logo' };
          }
          return { kind: 'ok' };
        } catch (e) {
          return { kind: 'tainted' };
        }
      }

      function looksLikeLogo(img) {
        const src = (img.getAttribute('src') || '').toLowerCase();
        if (src.startsWith('data:image/jpeg') || /\.(jpe?g)(\?|$)/i.test(src)) return false;
        const meta = [img.getAttribute('alt'), img.className, img.id, src, img.getAttribute('title')].filter(Boolean).join(' ');
        if (LOGO_RE.test(meta)) return true;
        const nw = img.naturalWidth || parseFloat(img.getAttribute('width')) || 0;
        const nh = img.naturalHeight || parseFloat(img.getAttribute('height')) || 0;
        if (nw > 2 && nh > 2 && nh <= 88 && nw <= 340 && img.closest('header, nav')) return true;
        return false;
      }

      function protectImage(img, effectiveBg) {
        // Never invert photos or images!
        if (relLum(effectiveBg) >= 0.35) return;
        const apply = () => {
          if (!state.active) return;
          const nw = img.naturalWidth || 0, nh = img.naturalHeight || 0;
          if (nw <= 2 || nh <= 2) return;
          const res = analyzeImagePixels(img);
          if (!res) return;
          if (res.kind === 'dark-transparent-logo') {
            setProp(img, 'background-color', 'rgba(244, 246, 250, 0.92)');
            setProp(img, 'border-radius', '6px');
            setProp(img, 'padding', '3px 6px');
            setProp(img, 'box-sizing', 'content-box');
          } else if (res.kind === 'tainted' && looksLikeLogo(img)) {
            setProp(img, 'filter', 'drop-shadow(0 0 1px rgba(255,255,255,0.85)) drop-shadow(0 0 3px rgba(255,255,255,0.38))');
          }
        };
        if (img.complete && img.naturalWidth > 0) {
          apply();
        } else {
          const onLoad = () => apply();
          img.addEventListener('load', onLoad, { once: true });
          state.listeners.push([img, onLoad]);
        }
      }

      function protectSVG(svg, effectiveBg, p) {
        if (relLum(effectiveBg) >= 0.35) return;
        const shapes = svg.querySelectorAll('path, circle, rect, polygon, polyline, line, ellipse, text');
        if (shapes.length === 0 || shapes.length > 60) return;
        // Skip SVGs that already paint their own light backdrop rectangle.
        for (const r of svg.querySelectorAll('rect')) {
          const fc = parseColor(getComputedStyle(r).fill);
          if (fc && fc.a > 0.6 && relLum(fc.rgb) > 0.65) return;
        }
        for (const sh of shapes) {
          const scs = getComputedStyle(sh);
          const f = parseColor(scs.fill);
          if (f && f.a > 0.2 && relLum(f.rgb) < 0.16 && rgbToHsl(f.rgb)[1] < 0.25) {
            setProp(sh, 'fill', p.inkHex);
          }
          const st = parseColor(scs.stroke);
          if (st && st.a > 0.2 && relLum(st.rgb) < 0.16 && rgbToHsl(st.rgb)[1] < 0.25) {
            setProp(sh, 'stroke', p.inkHex);
          }
        }
      }

      function injectBaseCSS(p) {
        let el = document.getElementById(STYLE_ID);
        if (!el) {
          el = document.createElement('style');
          el.id = STYLE_ID;
          (document.head || document.documentElement).appendChild(el);
        }
        el.textContent = `
          :root { color-scheme: dark; }
          html, body { background-color: ${p.bgHex}; color: ${p.textHex}; }
          a, a:link { color: ${p.linkHex}; }
          a:visited { color: ${p.visitedHex}; }
          hr { border-color: ${p.lineHex} !important; background-color: ${p.lineHex} !important; }
          blockquote { border-color: ${p.lineHex}; }
          code, pre, kbd { background-color: ${p.card2Hex}; color: ${p.inkHex}; }
          details.ap-quote > summary { background: ${p.card2Hex} !important; color: ${p.dimHex} !important; }
          .ap-blocked { background: ${p.card2Hex} !important; }
          .ap-alt { color: ${p.dimHex} !important; }
          img, picture, video, canvas { filter: none; }
        `;
      }

      function detectNativeDark() {
        const html = document.documentElement;
        const body = document.body;
        if (!html || !body) return false;
        const hbg = parseColor(getComputedStyle(html).backgroundColor);
        const bbg = parseColor(getComputedStyle(body).backgroundColor);
        const bodyDark = bbg && bbg.a >= 0.5 && relLum(bbg.rgb) < 0.16;
        const htmlDark = hbg && hbg.a >= 0.5 && relLum(hbg.rgb) < 0.16;
        if (bodyDark) {
          // If html was left white (e.g. MessageRender base) around a dark body, let the pass darken html only.
          return htmlDark || !hbg || hbg.a < 0.5;
        }
        if (htmlDark && (!bbg || bbg.a < 0.1)) return true;
        return false;
      }

      function processSubtree(root, initParentBg, initOrigBg, p, budget) {
        const stack = [[root, initParentBg, initOrigBg]];
        while (stack.length > 0 && budget.n < MAX_NODES) {
          const [el, parentBg, origParentBg] = stack.pop();
          if (!el || el.nodeType !== 1) continue;
          const tag = (el.tagName || '').toUpperCase();
          if (SKIP_TAGS.has(tag)) continue;
          budget.n++;

          const cs = getComputedStyle(el);
          if (cs.display === 'none') continue;

          if (tag === 'IMG') {
            protectImage(el, parentBg);
            continue;
          }
          if (MEDIA_TAGS.has(tag)) continue;
          if (tag === 'SVG') {
            protectSVG(el, parentBg, p);
            continue;
          }

          const isRoot = (el === document.documentElement || el === document.body);
          let effectiveBg = parentBg;
          let origEffectiveBg = origParentBg;

          const bg = parseColor(cs.backgroundColor);
          if (bg && bg.a >= 0.05) {
            origEffectiveBg = bg.a < 0.995 ? composite(bg.rgb, bg.a, origParentBg) : bg.rgb;
            const remapped = remapBackground(bg.rgb, bg.a, origParentBg, parentBg, el, cs, p, isRoot);
            if (remapped.css !== null) {
              setProp(el, 'background-color', remapped.css);
            }
            effectiveBg = remapped.effective;
          } else {
            const gradTarget = remapLightGradient(cs.backgroundImage, p);
            if (gradTarget) {
              setProp(el, 'background-image', 'none');
              setProp(el, 'background-color', toCssRgb(gradTarget));
              effectiveBg = gradTarget;
            }
          }

          if (!isRoot) {
            remapBorders(el, cs, effectiveBg, p);
          }

          // Check and fix text contrast against the exact final resolved background.
          const fg = parseColor(cs.color);
          if (fg) {
            const fgComp = fg.a < 0.995 ? composite(fg.rgb, fg.a, effectiveBg) : fg.rgb;
            const lifted = liftContrastText(fgComp, effectiveBg, p, tag === 'A');
            if (lifted) {
              setProp(el, 'color', toCssRgb(lifted));
            }
          }

          // Push children in reverse so document order is preserved (top-down).
          const children = el.children;
          for (let i = children.length - 1; i >= 0; i--) {
            stack.push([children[i], effectiveBg, origEffectiveBg]);
          }
        }
      }

      function effectiveBgOfAncestors(el, p) {
        const chain = [];
        let cur = el.parentElement;
        while (cur) { chain.push(cur); cur = cur.parentElement; }
        let bg = p.bg;
        for (let i = chain.length - 1; i >= 0; i--) {
          const c = parseColor(getComputedStyle(chain[i]).backgroundColor);
          if (c && c.a >= 0.05) bg = c.a < 0.995 ? composite(c.rgb, c.a, bg) : c.rgb;
        }
        return bg;
      }

      function schedulePending() {
        if (!state.active || state.pending.size === 0) return;
        if (state.timer) return;
        state.timer = setTimeout(() => {
          state.timer = 0;
          state.raf = requestAnimationFrame(() => {
            state.raf = 0;
            if (!state.active || !state.palette) return;
            const nodes = Array.from(state.pending);
            state.pending.clear();
            const budget = { n: 0 };
            for (const node of nodes) {
              if (!node.isConnected) continue;
              const parentBg = effectiveBgOfAncestors(node, state.palette);
              processSubtree(node, parentBg, [255, 255, 255], state.palette, budget);
            }
          });
        }, 120);
      }

      function apply(palette, observeDynamic) {
        restoreAll();
        state.active = true;
        state.palette = palette;
        state.observe = !!observeDynamic;
        if (!document.documentElement || !document.body) return 'not-ready';

        // If the page already natively supports dark mode (under .darkAqua), leave its dark design alone.
        if (detectNativeDark()) {
          return 'native-dark';
        }

        injectBaseCSS(palette);
        const budget = { n: 0 };
        processSubtree(document.documentElement, palette.bg, [255, 255, 255], palette, budget);

        // For live web pages (not static HTML mail), watch only added DOM nodes (never attributes) with debouncing.
        if (state.observe && typeof MutationObserver !== 'undefined') {
          state.observer = new MutationObserver((mutations) => {
            if (!state.active) return;
            for (const m of mutations) {
              for (const n of m.addedNodes) {
                if (n.nodeType === 1 && n.id !== STYLE_ID) state.pending.add(n);
              }
            }
            if (state.pending.size > 0) schedulePending();
          });
          state.observer.observe(document.body, { childList: true, subtree: true });
        }
        return 'applied:' + budget.n;
      }

      function disable() {
        state.active = false;
        state.palette = null;
        restoreAll();
        return 'disabled';
      }

      window.__cpReaderDark = {
        v: 1,
        apply,
        disable,
        // Diagnostic audit helper used by automated contrast tests (never exposed to page world).
        auditContrast() {
          const issues = [];
          const samples = [];
          const root = document.body;
          if (!root) return JSON.stringify({ issues, samples });
          const defaultBg = parseColor(getComputedStyle(document.documentElement).backgroundColor)?.rgb || [255,255,255];
          function walk(el, parentBg) {
            if (!el || el.nodeType !== 1 || SKIP_TAGS.has((el.tagName || '').toUpperCase())) return;
            const cs = getComputedStyle(el);
            if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return;
            let bg = parentBg;
            const parsedBg = parseColor(cs.backgroundColor);
            if (parsedBg && parsedBg.a >= 0.05) {
              bg = parsedBg.a < 0.995 ? composite(parsedBg.rgb, parsedBg.a, parentBg) : parsedBg.rgb;
            }
            let hasDirectText = false;
            for (const ch of el.childNodes) {
              if (ch.nodeType === 3 && ch.nodeValue.trim().length > 0) { hasDirectText = true; break; }
            }
            if (hasDirectText) {
              const fg = parseColor(cs.color);
              if (fg) {
                const fgRgb = fg.a < 0.995 ? composite(fg.rgb, fg.a, bg) : fg.rgb;
                const cr = contrast(fgRgb, bg);
                const fontSize = parseFloat(cs.fontSize) || 14;
                const weight = parseInt(cs.fontWeight, 10) || 400;
                const isLarge = fontSize >= 24 || (fontSize >= 18.67 && weight >= 700);
                const req = isLarge ? 3.0 : 4.5;
                const info = {
                  tag: el.tagName.toLowerCase(),
                  id: el.id || '',
                  fg: toCssRgb(fgRgb),
                  bg: toCssRgb(bg),
                  fgLum: Number(relLum(fgRgb).toFixed(4)),
                  bgLum: Number(relLum(bg).toFixed(4)),
                  contrast: Number(cr.toFixed(2)),
                  required: req
                };
                samples.push(info);
                if (cr < req) issues.push(info);
              }
            }
            for (const ch of el.children) walk(ch, bg);
          }
          walk(root, defaultBg);
          return JSON.stringify({ issues, samples });
        }
      };
    })();
    """#

    /// Script to enable dark mode with `palette` (installing the helper engine first if needed).
    public static func applyScript(palette: ReaderDarkPalette, observeDynamic: Bool) -> String {
        "\(engineScript)\nwindow.__cpReaderDark.apply(\(palette.jsObjectLiteral), \(observeDynamic ? "true" : "false"));"
    }

    /// Script to disable dark mode and instantaneously restore all original inline styles.
    public static let disableScript: String =
        "window.__cpReaderDark ? window.__cpReaderDark.disable() : 'idle';"

    /// Message handler name in `.defaultClient` so live web pages apply dark mode at `DOMContentLoaded` as well as `didFinish`.
    static let readyHandlerName = "counterphaseReaderDarkReady"

    /// Tiny `.atDocumentEnd` script in `.defaultClient` that notifies the native coordinator when the DOM is ready.
    static let domReadyScript = """
    (() => {
      try { window.webkit.messageHandlers.\(readyHandlerName).postMessage('ready'); } catch (_) {}
    })();
    """

    #if os(macOS)
    /// Updates `webView`'s appearance and under-page colour, and optionally applies or disables the client-world
    /// luminance remapper immediately without reloading the document.
    @MainActor
    static func update(_ webView: WKWebView, dark: Bool, style: DarkStyle, observeDynamic: Bool, evaluateNow: Bool = true) {
        let palette = ReaderDarkPalette.forStyle(style)
        webView.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
        webView.underPageBackgroundColor = dark ? palette.nsBackground : .white
        guard evaluateNow else { return }
        let script = dark ? applyScript(palette: palette, observeDynamic: observeDynamic) : disableScript
        webView.evaluateJavaScript(script, in: nil, in: .defaultClient) { _ in }
    }
    #endif
}

// MARK: - Discreet Moon / Sun Toggle Button

/// A small, discreet moon/sun toggle for HTML mail and web-page readers.
/// - Click: toggles global reader dark mode and clears any per-item override on this item.
/// - ⌥-click or right-click menu: toggles a per-item override, or switches back to Follow appearance.
struct ReaderDarkToggle: View {
    @Environment(\.apPalette) private var p
    @Environment(\.colorScheme) private var scheme
    var store: ReaderDarkModeStore = .shared
    /// Optional stable item identifier (e.g. `"mail:42"`, `"feed:7"`, `"web:https://..."`) for per-item overrides.
    var itemKey: String?
    /// Compact size for thin web-pane bars; regular matches `ReaderCloseButton` (28 pt).
    var compact = false
    @State private var hover = false

    private var systemIsDark: Bool { scheme == .dark }
    private var isDark: Bool { store.isDark(for: itemKey, systemIsDark: systemIsDark) }
    private var overridden: Bool { store.hasOverride(for: itemKey) }

    private var symbol: String { isDark ? "sun.max" : "moon" }

    private var helpText: String {
        if overridden {
            let state = isDark ? "dark" : "light"
            return "This item is set to \(state). Click to switch all items; ⌥-click to follow your default"
        }
        if isDark {
            return "Show original light background (⌥-click for this item only)"
        }
        return "Darken light background for reading (⌥-click for this item only)"
    }

    private var accessibilityLabelText: String {
        isDark ? "Show light background" : "Darken reader background"
    }

    var body: some View {
        let side: CGFloat = compact ? 24 : 28
        Button {
            #if os(macOS)
            let optionHeld = NSEvent.modifierFlags.contains(.option)
            #else
            let optionHeld = false
            #endif
            if optionHeld, let itemKey {
                store.toggleOverride(for: itemKey, systemIsDark: systemIsDark)
            } else {
                store.toggleGlobal(for: itemKey, systemIsDark: systemIsDark)
            }
        } label: {
            ZStack(alignment: .topTrailing) {
                Image(systemName: symbol)
                    .font(.system(size: compact ? 10.5 : 11.5, weight: .semibold))
                    .foregroundStyle(hover ? p.ink : p.dim)
                    .frame(width: side, height: side)
                    .background(Circle().fill(hover ? p.card2 : p.card))
                    .overlay(Circle().strokeBorder(overridden ? p.voice.opacity(0.6) : p.line))
                    .contentShape(Circle())
                if overridden {
                    Circle()
                        .fill(p.voice)
                        .frame(width: 5, height: 5)
                        .offset(x: 0.5, y: -0.5)
                        .accessibilityHidden(true)
                }
            }
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .apHelp(helpText)
        .accessibilityLabel(Text(accessibilityLabelText))
        .accessibilityValue(Text(isDark ? "Dark" : "Light"))
        .contextMenu {
            if let itemKey {
                Button(isDark ? "Light for this item only" : "Dark for this item only") {
                    store.toggleOverride(for: itemKey, systemIsDark: systemIsDark)
                }
                if overridden {
                    Button("Use default for this item") {
                        store.clearOverride(for: itemKey)
                    }
                }
                Divider()
            }
            ForEach(ReaderDarkMode.allCases) { m in
                Button {
                    store.setGlobal(m, clearing: itemKey)
                } label: {
                    if store.mode == m && !overridden {
                        Label(m.label, systemImage: "checkmark")
                    } else {
                        Text(m.label)
                    }
                }
            }
        }
    }
}
