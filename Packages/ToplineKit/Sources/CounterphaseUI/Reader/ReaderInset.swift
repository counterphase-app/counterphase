// A small reading inset for full articles whose text runs edge to edge (3 December 2026: a Hacker News item opening
// a site whose text touched both sides of the pane). A script in the client content world measures where the page's
// text sits once the page has loaded; `ReaderInset.css` decides; only then does a style go in. Pages with their own
// margins are left exactly as they were. The page's JavaScript setting is unchanged, and the page cannot see or call
// the measuring script or its message handler.

import Foundation

public enum ReaderInset {
    /// Text closer than this to either edge of the viewport counts as edge to edge.
    public static let edgeThreshold: Double = 12
    /// The message handler's name, in the client content world only.
    static let handlerName = "counterphaseReaderInset"
    /// The style element's id, so it goes in once.
    static let styleID = "counterphase-reader-inset"

    /// Where the page's text sits, in CSS pixels: the gap from the viewport's left edge to each sampled text block,
    /// and from each block to the right edge. `body` is the body's content box, used when no text block was found.
    public struct Measure: Equatable, Sendable, Decodable {
        public var lefts: [Double]
        public var rights: [Double]
        public var viewport: Double
        public var bodyLeft: Double?
        public var bodyRight: Double?

        public init(lefts: [Double], rights: [Double], viewport: Double, bodyLeft: Double? = nil, bodyRight: Double? = nil) {
            self.lefts = lefts; self.rights = rights; self.viewport = viewport; self.bodyLeft = bodyLeft; self.bodyRight = bodyRight
        }
    }

    /// The inset: side padding of max(20px, 4vw) on the body, and text blocks capped at 72ch and centred. Media,
    /// tables and anything else wider than a text column keep the page's own sizing.
    public static let css = """
    html body { padding-left: max(20px, 4vw) !important; padding-right: max(20px, 4vw) !important; box-sizing: border-box !important; }
    html body :is(p, ul, ol, dl, blockquote, pre, h1, h2, h3, h4, h5, h6, figcaption):not(:is(p, ul, ol, dl, blockquote, pre, table, figure) *) {
      max-width: 72ch !important; margin-left: auto !important; margin-right: auto !important; box-sizing: border-box !important;
    }
    """

    /// The style to add, or nil to leave the page as it is. The typical text block (the median of those sampled,
    /// so one full-width banner or caption does not decide) must start or end within `edgeThreshold` of an edge.
    public static func css(for m: Measure) -> String? {
        guard m.viewport.isFinite, m.viewport > 0 else { return nil }
        let left: Double?, right: Double?
        if !m.lefts.isEmpty, !m.rights.isEmpty {
            left = median(m.lefts); right = median(m.rights)
        } else {
            left = m.bodyLeft; right = m.bodyRight
        }
        guard let left, let right, left.isFinite, right.isFinite else { return nil }
        return min(left, right) < edgeThreshold ? css : nil
    }

    static func median(_ xs: [Double]) -> Double {
        let s = xs.filter(\.isFinite).sorted()
        guard !s.isEmpty else { return .nan }
        let mid = s.count / 2
        return s.count % 2 == 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2
    }

    /// The measuring script: once the page has loaded (its own styles applied), up to 40 visible text blocks with some
    /// words in them, and the body's content box, against the viewport's width without the scroll bar.
    static let measureScript = """
    (() => {
      const measure = () => {
        const w = document.documentElement.clientWidth || window.innerWidth;
        if (!w || !document.body) return;
        const lefts = [], rights = [];
        for (const el of document.body.querySelectorAll('p, li, h1, h2, h3, blockquote, dd')) {
          if (lefts.length >= 40) break;
          if ((el.textContent || '').trim().length < 40) continue;
          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) continue;
          const s = getComputedStyle(el);
          if (s.visibility === 'hidden' || s.display === 'none' || s.position === 'fixed') continue;
          lefts.push(r.left + (parseFloat(s.paddingLeft) || 0));
          rights.push(w - r.right + (parseFloat(s.paddingRight) || 0));
        }
        const b = document.body.getBoundingClientRect(), bs = getComputedStyle(document.body);
        window.webkit.messageHandlers.\(handlerName).postMessage({
          lefts, rights, viewport: w,
          bodyLeft: b.left + (parseFloat(bs.paddingLeft) || 0) + (parseFloat(bs.borderLeftWidth) || 0),
          bodyRight: w - b.right + (parseFloat(bs.paddingRight) || 0) + (parseFloat(bs.borderRightWidth) || 0)
        });
      };
      const later = () => requestAnimationFrame(() => requestAnimationFrame(measure));
      if (document.readyState === 'complete') later(); else window.addEventListener('load', later, { once: true });
    })();
    """

    /// Adds `css` once, as a style element at the end of the head (or the document), in the client world.
    static func applyScript(_ css: String) -> String {
        let quoted = String(data: try! JSONEncoder().encode(css), encoding: .utf8)!
        return """
        (() => {
          if (document.getElementById('\(styleID)')) return;
          const s = document.createElement('style');
          s.id = '\(styleID)';
          s.textContent = \(quoted);
          (document.head || document.documentElement).appendChild(s);
        })();
        """
    }
}
