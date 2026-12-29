/**
 * Layers 2, 3 and 4 for HTML mail iframes in the browser.
 *
 * Scripts stay OFF inside the `<iframe sandbox="allow-same-origin" srcdoc="...">` (NO `allow-scripts`).
 * The parent page owns:
 * - Fail-closed location check (`about:srcdoc` only);
 * - Link interception (opens `http:`/`https:` in a new tab with `noopener,noreferrer`; cancels everything else);
 * - Autosize to content height (no inner scrollbar), ported from Mac `MessageBodyView.swift`;
 * - Luminance-aware dark mode, ported from Mac `ReaderDarkMode.swift` (never black on black, preserves dark
 *   newsletters and coloured CTA buttons, never inverts photos).
 */
import { followsVideoLink, MAIL_VIDEO_LINK } from '../../player/links.js';
import { openReaderLink } from '../../reader/linkReader.js';
import { escapeHtml, isSafeExternalHref } from '../../shared/html.js';
import { kindOfTheme, shownTheme } from '../../shared/themes.js';
import { earlierMessageText, foldFrameQuote } from './quotes.js';

const DARK_STYLE_ID = 'counterphase-reader-dark-base';
const EMBED_STYLE_ID = 'cp-embed-scroll';
const MIN_CONTRAST = 4.6;
const MAX_NODES = 6000;
const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'META', 'LINK', 'TITLE', 'HEAD', 'BASE', 'TEMPLATE', 'BR', 'WBR', 'COL', 'COLGROUP']);
const MEDIA_TAGS = new Set(['IMG', 'PICTURE', 'VIDEO', 'AUDIO', 'CANVAS', 'IFRAME', 'OBJECT', 'EMBED']);
const BUTTON_TAGS = new Set(['BUTTON', 'SUMMARY']);

const PALETTES = Object.freeze({
  black: {
    bg: [23, 25, 29], card: [33, 36, 41], card2: [41, 45, 52], line: [44, 48, 54],
    ink: [243, 243, 245], text: [216, 218, 223], dim: [166, 169, 178], link: [126, 182, 255], visited: [184, 157, 255],
    bgHex: '#17191d', cardHex: '#212429', card2Hex: '#292d34', lineHex: '#2c3036',
    inkHex: '#f3f3f5', textHex: '#d8dadf', dimHex: '#a6a9b2', linkHex: '#7eb6ff', visitedHex: '#b89dff',
  },
  mocha: {
    bg: [37, 37, 54], card: [46, 46, 66], card2: [54, 54, 78], line: [56, 57, 79],
    ink: [230, 234, 251], text: [205, 213, 242], dim: [163, 169, 200], link: [137, 180, 250], visited: [203, 166, 247],
    bgHex: '#252536', cardHex: '#2e2e42', card2Hex: '#36364e', lineHex: '#38394f',
    inkHex: '#e6eafb', textHex: '#cdd5f2', dimHex: '#a3a9c8', linkHex: '#89b4fa', visitedHex: '#cba6f7',
  },
  macchiato: {
    bg: [36, 39, 58], card: [48, 52, 70], card2: [57, 61, 88], line: [73, 77, 100],
    ink: [240, 242, 255], text: [202, 211, 245], dim: [184, 192, 224], link: [138, 173, 244], visited: [198, 160, 246],
    bgHex: '#24273a', cardHex: '#303446', card2Hex: '#393d58', lineHex: '#494d64',
    inkHex: '#f0f2ff', textHex: '#cad3f5', dimHex: '#b8c0e0', linkHex: '#8aadf4', visitedHex: '#c6a0f6',
  },
  graphite: {
    bg: [45, 48, 57], card: [52, 56, 67], card2: [61, 66, 77], line: [61, 66, 77],
    ink: [237, 239, 243], text: [213, 216, 223], dim: [162, 168, 179], link: [130, 184, 255], visited: [194, 173, 255],
    bgHex: '#2d3039', cardHex: '#343843', card2Hex: '#3d424d', lineHex: '#3d424d',
    inkHex: '#edeff3', textHex: '#d5d8df', dimHex: '#a2a8b3', linkHex: '#82b8ff', visitedHex: '#c2adff',
  },
});

// ---- WCAG 2.1 Colour Math (ported from ReaderDarkMode.swift) --------------------------------------

const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);

function linearize(c) {
  const s = clamp(c / 255, 0, 1);
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function relLum(rgb) {
  return 0.2126 * linearize(rgb[0]) + 0.7152 * linearize(rgb[1]) + 0.0722 * linearize(rgb[2]);
}

function contrast(a, b) {
  const la = relLum(a);
  const lb = relLum(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function composite(fg, a, bg) {
  const alpha = clamp(a, 0, 1);
  return [
    fg[0] * alpha + bg[0] * (1 - alpha),
    fg[1] * alpha + bg[1] * (1 - alpha),
    fg[2] * alpha + bg[2] * (1 - alpha),
  ];
}

function rgbToHsl(rgb) {
  const r = clamp(rgb[0] / 255, 0, 1);
  const g = clamp(rgb[1] / 255, 0, 1);
  const b = clamp(rgb[2] / 255, 0, 1);
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  const l = (mx + mn) / 2;
  const d = mx - mn;
  if (d < 1e-6) return [0, 0, l];
  const s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
  let h;
  if (mx === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (mx === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [h * 60, s, l];
}

function hslToRgb(h, s, l) {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const hp = (((h % 360) + 360) % 360) / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let r = 0; let g = 0; let b = 0;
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
  return a !== undefined && a < 0.995 ? `rgba(${r}, ${g}, ${b}, ${Number(a.toFixed(3))})` : `rgb(${r}, ${g}, ${b})`;
}

function parseColor(str) {
  if (!str || str === 'transparent' || str === 'none') return null;
  let m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i.exec(str);
  if (m) {
    let a = 1;
    if (m[4] !== undefined) a = m[4].endsWith('%') ? Number.parseFloat(m[4]) / 100 : Number.parseFloat(m[4]);
    return { rgb: [Number.parseFloat(m[1]), Number.parseFloat(m[2]), Number.parseFloat(m[3])], a: clamp(a, 0, 1) };
  }
  m = /^color\(\s*(?:srgb|display-p3)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+%?))?\s*\)$/i.exec(str);
  if (m) {
    let a = 1;
    if (m[4] !== undefined) a = m[4].endsWith('%') ? Number.parseFloat(m[4]) / 100 : Number.parseFloat(m[4]);
    return { rgb: [Number.parseFloat(m[1]) * 255, Number.parseFloat(m[2]) * 255, Number.parseFloat(m[3]) * 255], a: clamp(a, 0, 1) };
  }
  return null;
}

// ---- Luminance-Aware Dark Mode Controller (runs from parent, zero scripts in iframe) --------------

function createDarkController(doc, win) {
  const state = {
    active: false,
    saved: new WeakMap(),
    modified: new Set(),
    canvas: null,
    ctx: null,
  };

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
    doc.getElementById(DARK_STYLE_ID)?.remove();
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
    if (BUTTON_TAGS.has(tag) || el.getAttribute('role') === 'button' || tag === 'A') return true;
    if (tag === 'TD' || tag === 'TH' || tag === 'DIV' || tag === 'SPAN' || tag === 'P') {
      const txt = (el.textContent || '').trim();
      if (txt.length > 0 && txt.length <= 72 && el.children.length <= 3) {
        const hasLink = Boolean(el.querySelector('a'));
        const radius = Number.parseFloat(cs.borderTopLeftRadius) || 0;
        if (hasLink || radius >= 3 || cs.display === 'inline-block' || cs.display === 'inline-flex') return true;
      }
    }
    return false;
  }

  function deepenAccentForWhiteText(rgb) {
    const white = [255, 255, 255];
    if (contrast(white, rgb) >= MIN_CONTRAST) return rgb;
    const [h, s, l] = rgbToHsl(rgb);
    let lo = 0.14; let hi = l; let best = hslToRgb(h, s, 0.24);
    for (let i = 0; i < 14; i += 1) {
      const mid = (lo + hi) * 0.5;
      const c = hslToRgb(h, clamp(s * 1.04, 0, 1), mid);
      if (contrast(white, c) >= MIN_CONTRAST) { best = c; lo = mid; } else hi = mid;
    }
    return best;
  }

  function liftContrastText(fgRgb, bgRgb, p, isLink, isStyledButton = false) {
    const bgLum = relLum(bgRgb);
    if (contrast(fgRgb, bgRgb) >= MIN_CONTRAST) return null;
    const [h, s, l] = rgbToHsl(fgRgb);
    if (bgLum < 0.22) {
      if (s < 0.16) {
        if (isLink && !isStyledButton && contrast(p.link, bgRgb) >= MIN_CONTRAST) return p.link;
        const candidate = l < 0.24 ? p.ink : l < 0.42 ? p.text : p.dim;
        if (contrast(candidate, bgRgb) >= MIN_CONTRAST) return candidate;
        let lo = 0.55; let hi = 0.98; let best = p.ink;
        for (let i = 0; i < 12; i += 1) {
          const mid = (lo + hi) * 0.5;
          const c = hslToRgb(h, 0.04, mid);
          if (contrast(c, bgRgb) >= MIN_CONTRAST) { best = c; hi = mid; } else lo = mid;
        }
        return best;
      }
      const targetS = clamp(Math.max(s, isLink ? 0.65 : 0.48), 0.35, 0.92);
      let lo = Math.max(l, 0.42); let hi = 0.96; let best = p.ink;
      for (let i = 0; i < 14; i += 1) {
        const mid = (lo + hi) * 0.5;
        const effS = mid > 0.8 ? targetS * (1 - (mid - 0.8) * 1.4) : targetS;
        const c = hslToRgb(h, clamp(effS, 0.2, 0.92), mid);
        if (contrast(c, bgRgb) >= MIN_CONTRAST) { best = c; hi = mid; } else lo = mid;
      }
      return contrast(best, bgRgb) >= MIN_CONTRAST ? best : [245, 247, 250];
    }
    const darkInk = [16, 18, 22];
    const lightInk = [255, 255, 255];
    if (s >= 0.25 && l < 0.45) {
      let lo = 0.04; let hi = l; let best = null;
      for (let i = 0; i < 12; i += 1) {
        const mid = (lo + hi) * 0.5;
        const c = hslToRgb(h, s, mid);
        if (contrast(c, bgRgb) >= MIN_CONTRAST) { best = c; lo = mid; } else hi = mid;
      }
      if (best) return best;
    }
    return contrast(darkInk, bgRgb) >= contrast(lightInk, bgRgb) ? darkInk : lightInk;
  }

  function remapBackground(rgb, a, origParentBg, parentDarkBg, el, cs, p, isRoot) {
    const intended = a < 0.995 ? composite(rgb, a, origParentBg) : rgb;
    const lum = relLum(intended);
    const [h, s, l] = rgbToHsl(intended);
    const button = !isRoot && isButtonLike(el, cs);

    if (lum < 0.175) {
      return { css: null, effective: a < 0.995 ? composite(rgb, a, parentDarkBg) : rgb };
    }

    const saturatedButton = button && s >= 0.3 && l <= 0.78;
    const saturatedMidAccent = !isRoot && s >= 0.36 && l <= 0.58 && lum <= 0.38;
    if (saturatedButton || saturatedMidAccent) {
      const textCol = parseColor(cs.color);
      const childLink = button && el.tagName !== 'A' ? el.querySelector('a') : null;
      const refCol = childLink ? parseColor(win.getComputedStyle(childLink).color) : textCol;
      const refLum = refCol ? relLum(refCol.rgb) : 0;
      const wantsWhite = lum <= 0.42 && (refLum >= 0.55 || (l <= 0.56 && contrast([255, 255, 255], intended) >= 2.5));
      if (wantsWhite && contrast([255, 255, 255], intended) < MIN_CONTRAST) {
        const deepened = deepenAccentForWhiteText(intended);
        return { css: toCssRgb(deepened, a >= 0.995 ? 1 : a), effective: deepened };
      }
      return { css: null, effective: intended };
    }

    if (!isRoot && s >= 0.22 && l > 0.58) {
      const mapped = hslToRgb(h, clamp(s * 0.55, 0.18, 0.48), clamp(0.13 + (1 - l) * 0.18, 0.13, 0.2));
      return { css: toCssRgb(mapped, a >= 0.995 ? 1 : a), effective: mapped };
    }

    if (isRoot) return { css: p.bgHex, effective: p.bg };

    let target;
    if (l >= 0.97) {
      const hasBorder = (Number.parseFloat(cs.borderTopWidth) || 0) >= 0.5 || (Number.parseFloat(cs.borderLeftWidth) || 0) >= 0.5;
      const parentDiff = Math.abs(relLum(parentDarkBg) - relLum(p.bg)) > 0.004;
      target = hasBorder || parentDiff ? p.card : p.bg;
    } else if (l >= 0.89) {
      target = p.card;
    } else if (l >= 0.72) {
      target = p.card2;
    } else {
      target = hslToRgb(h, Math.min(s, 0.12), clamp(0.2 + (0.72 - l) * 0.18, 0.18, 0.28));
    }
    return { css: toCssRgb(target, a >= 0.995 ? 1 : a), effective: a < 0.995 ? composite(target, a, parentDarkBg) : target };
  }

  function remapBorders(el, cs, effectiveBg, p) {
    for (const side of ['Top', 'Right', 'Bottom', 'Left']) {
      const w = Number.parseFloat(cs[`border${side}Width`]) || 0;
      if (w <= 0) continue;
      const style = cs[`border${side}Style`];
      if (!style || style === 'none' || style === 'hidden') continue;
      const c = parseColor(cs[`border${side}Color`]);
      if (!c || c.a < 0.05) continue;
      const lum = relLum(c.rgb);
      const [h, s, l] = rgbToHsl(c.rgb);
      if (s < 0.22) {
        if (lum > 0.4 || lum < 0.03) setProp(el, `border-${side.toLowerCase()}-color`, p.lineHex);
      } else if (lum > 0.65 && l > 0.72) {
        setProp(el, `border-${side.toLowerCase()}-color`, toCssRgb(hslToRgb(h, clamp(s * 0.55, 0.2, 0.5), 0.34), c.a));
      } else if (contrast(c.rgb, effectiveBg) < 2.2) {
        setProp(el, `border-${side.toLowerCase()}-color`, toCssRgb(hslToRgb(h, clamp(s, 0.35, 0.8), 0.52), c.a));
      }
    }
  }

  function protectImage(img, effectiveBg) {
    if (relLum(effectiveBg) >= 0.35 || !img.complete || (img.naturalWidth || 0) <= 2 || (img.naturalHeight || 0) <= 2) return;
    try {
      if (!state.canvas) {
        state.canvas = document.createElement('canvas');
        state.canvas.width = 24;
        state.canvas.height = 24;
        state.ctx = state.canvas.getContext('2d', { willReadFrequently: true });
      }
      const ctx = state.ctx;
      if (!ctx) return;
      ctx.clearRect(0, 0, 24, 24);
      ctx.drawImage(img, 0, 0, 24, 24);
      const data = ctx.getImageData(0, 0, 24, 24).data;
      let transparent = 0; let opaque = 0; let darkOpaque = 0; let lumSum = 0;
      for (let i = 0; i < data.length; i += 4) {
        const a = data[i + 3];
        if (a < 32) transparent += 1;
        else if (a >= 128) {
          opaque += 1;
          const lum = relLum([data[i], data[i + 1], data[i + 2]]);
          lumSum += lum;
          if (lum < 0.22) darkOpaque += 1;
        }
      }
      if (opaque > 0 && transparent / (24 * 24) >= 0.12 && lumSum / opaque < 0.24 && darkOpaque / opaque >= 0.55) {
        setProp(img, 'background-color', 'rgba(244, 246, 250, 0.92)');
        setProp(img, 'border-radius', '6px');
        setProp(img, 'padding', '3px 6px');
        setProp(img, 'box-sizing', 'content-box');
      }
    } catch {
      // Never fail if canvas readback is unavailable.
    }
  }

  /** Detect whether the newsletter already paints its own dark surface, so we leave its dark design intact. */
  function detectNativeDarkBg() {
    const candidates = [
      doc.querySelector('.cp-mail-body'),
      doc.querySelector('.cp-mail-wrap > div'),
      doc.querySelector('.cp-mail-wrap > table'),
      doc.body,
      doc.documentElement,
    ].filter(Boolean);
    for (const el of candidates) {
      const bg = parseColor(win.getComputedStyle(el).backgroundColor);
      if (bg && bg.a >= 0.5 && relLum(bg.rgb) < 0.16) return toCssRgb(bg.rgb);
    }
    return null;
  }

  function injectBaseCss(p, nativeBg = null) {
    let el = doc.getElementById(DARK_STYLE_ID);
    if (!el) {
      el = doc.createElement('style');
      el.id = DARK_STYLE_ID;
      (doc.head || doc.documentElement).appendChild(el);
    }
    if (nativeBg) {
      el.textContent = `:root{color-scheme:dark}html,body{background-color:${nativeBg} !important}`;
      return;
    }
    el.textContent = [
      ':root{color-scheme:dark}',
      `html,body{background-color:${p.bgHex};color:${p.textHex}}`,
      `a,a:link{color:${p.linkHex}}`,
      `a:visited{color:${p.visitedHex}}`,
      `hr{border-color:${p.lineHex} !important;background-color:${p.lineHex} !important}`,
      `blockquote{border-color:${p.lineHex}}`,
      `code,pre,kbd{background-color:${p.card2Hex};color:${p.inkHex}}`,
      `.ap-blocked{background:${p.card2Hex} !important}`,
      `.ap-alt{color:${p.dimHex} !important}`,
      'img,picture,video,canvas{filter:none}',
    ].join('');
  }

  function apply(themeId) {
    restoreAll();
    state.active = true;
    if (!doc.documentElement || !doc.body) return;
    const p = PALETTES[themeId] || PALETTES.black;
    const nativeDarkBg = detectNativeDarkBg();
    if (nativeDarkBg) {
      injectBaseCss(p, nativeDarkBg);
      return;
    }
    injectBaseCss(p);
    const stack = [[doc.documentElement, p.bg, [255, 255, 255]]];
    let visited = 0;
    while (stack.length > 0 && visited < MAX_NODES) {
      const [el, parentBg, origParentBg] = stack.pop();
      if (!el || el.nodeType !== 1) continue;
      const tag = (el.tagName || '').toUpperCase();
      if (SKIP_TAGS.has(tag)) continue;
      visited += 1;

      const cs = win.getComputedStyle(el);
      if (cs.display === 'none') continue;
      if (tag === 'IMG') { protectImage(el, parentBg); continue; }
      if (MEDIA_TAGS.has(tag)) continue;

      const isRoot = el === doc.documentElement || el === doc.body;
      let effectiveBg = parentBg;
      let origEffectiveBg = origParentBg;
      const bg = parseColor(cs.backgroundColor);
      if (bg && bg.a >= 0.05) {
        origEffectiveBg = bg.a < 0.995 ? composite(bg.rgb, bg.a, origParentBg) : bg.rgb;
        const remapped = remapBackground(bg.rgb, bg.a, origParentBg, parentBg, el, cs, p, isRoot);
        if (remapped.css !== null) setProp(el, 'background-color', remapped.css);
        effectiveBg = remapped.effective;
      }
      if (!isRoot) remapBorders(el, cs, effectiveBg, p);

      const fg = parseColor(cs.color);
      if (fg) {
        const fgComp = fg.a < 0.995 ? composite(fg.rgb, fg.a, effectiveBg) : fg.rgb;
        const isStyledButton = tag === 'A' && (
          (Number.parseFloat(cs.borderTopWidth) || 0) >= 0.5
          || (Number.parseFloat(cs.borderTopLeftRadius) || 0) >= 3
          || (bg && bg.a >= 0.1)
        );
        const lifted = liftContrastText(fgComp, effectiveBg, p, tag === 'A', isStyledButton);
        if (lifted) setProp(el, 'color', toCssRgb(lifted));
      }

      for (let i = el.children.length - 1; i >= 0; i -= 1) {
        stack.push([el.children[i], effectiveBg, origEffectiveBg]);
      }
    }
  }

  function disable() {
    state.active = false;
    restoreAll();
  }

  return { apply, disable };
}

// ---- Autosize (ported from Mac MessageBodyView.swift embeddedHeightScript) ------------------------

function installEmbedScrollStyle(doc) {
  if (doc.getElementById(EMBED_STYLE_ID)) return;
  const st = doc.createElement('style');
  st.id = EMBED_STYLE_ID;
  st.textContent = 'html:root, html:root > body { height: auto !important; min-height: 0 !important; max-height: none !important; overflow-y: visible !important; position: static !important; }';
  (doc.head || doc.documentElement).appendChild(st);
}

const FITTED_CONTAINERS = new WeakMap();
const FIT_PROPERTIES = { width: '100%', 'max-width': '100%', 'min-width': '0' };

function fitNarrowContainers(doc, win) {
  const vw = doc.documentElement?.clientWidth || 0;
  if (vw <= 0 || !doc.body) return;
  let fit = FITTED_CONTAINERS.get(doc);
  if (fit?.width !== vw) {
    for (const [element, properties] of fit?.originals || []) {
      for (const [name, value, priority] of properties) element.style.setProperty(name, value, priority);
    }
    fit = { width: vw, originals: new Map() };
    FITTED_CONTAINERS.set(doc, fit);
  }
  const bodyCs = win.getComputedStyle(doc.body);
  const avail = Math.max(200, vw - (Number.parseFloat(bodyCs.paddingLeft) || 0) - (Number.parseFloat(bodyCs.paddingRight) || 0));
  for (const el of doc.body.querySelectorAll('table, div')) {
    if (el.classList.contains('cp-mail-wrap')) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width > avail + 2) {
      const properties = Object.entries(FIT_PROPERTIES);
      if (!fit.originals.has(el)) fit.originals.set(el, properties.map(([name]) =>
        [name, el.style.getPropertyValue(name), el.style.getPropertyPriority(name)]));
      for (const [name, value] of properties) el.style.setProperty(name, value, 'important');
    }
  }
}

function measureContentHeight(doc, win) {
  fitNarrowContainers(doc, win);
  const body = doc.body;
  const de = doc.documentElement;
  if (!body) return 60;
  const csBody = win.getComputedStyle(body);
  const padTop = Number.parseFloat(csBody.paddingTop) || 0;
  const padBottom = Number.parseFloat(csBody.paddingBottom) || 0;
  const bodyTop = body.getBoundingClientRect().top;
  const vh = win.innerHeight || 0;
  const bodyContentH = Math.max(body.scrollHeight, body.offsetHeight) - padTop - padBottom;
  if (vh > 0) {
    for (const el of body.querySelectorAll('*')) {
      if (el.clientHeight <= 0 || el.scrollHeight <= el.clientHeight + 2) continue;
      const cs = win.getComputedStyle(el);
      if (cs.overflowY !== 'auto' && cs.overflowY !== 'scroll') continue;
      const viewportSized = el.clientHeight >= vh - 4;
      const trappedWrapper = bodyContentH <= vh + 20 && el.clientHeight >= vh - 40;
      if (cs.position === 'fixed' || viewportSized || trappedWrapper) {
        el.style.setProperty('height', 'auto', 'important');
        el.style.setProperty('max-height', 'none', 'important');
        el.style.setProperty('overflow-y', 'visible', 'important');
        if (cs.position === 'fixed') el.style.setProperty('position', 'static', 'important');
      }
    }
  }
  let h = Math.max(body.scrollHeight, body.offsetHeight);
  for (const el of body.children) {
    const tag = el.tagName;
    if (tag === 'STYLE' || tag === 'SCRIPT' || tag === 'LINK') continue;
    if (win.getComputedStyle(el).display === 'none') continue;
    const bottom = (el.getBoundingClientRect().bottom - bodyTop) + padBottom;
    if (bottom > h) h = bottom;
  }
  if (de && vh > 0 && de.scrollHeight > vh + 1) h = Math.max(h, de.scrollHeight);
  return clamp(Math.ceil(h), 60, 24_000);
}

/**
 * The width occupied by a sender's text, pictures and fixed-width boxes.
 * Measure with the iframe at the wrapper's full width so fixed layouts have room to render.
 */
function naturalMailWidth(doc, iframe) {
  const wrap = doc.querySelector('.cp-mail-wrap') || doc.body;
  if (!wrap) return null;
  const box = wrap.getBoundingClientRect();
  if (box.width < 1) return null;
  let left = Infinity;
  let right = -Infinity;
  const cover = (rect) => {
    if (rect.width < 1 || rect.height < 1) return;
    left = Math.min(left, rect.left);
    right = Math.max(right, rect.right);
  };
  const walker = doc.createTreeWalker(wrap, NodeFilter.SHOW_TEXT);
  const range = doc.createRange();
  for (let node = walker.nextNode(), count = 0; node && count < 4000; node = walker.nextNode(), count += 1) {
    if (!node.textContent.trim()) continue;
    range.selectNodeContents(node);
    for (const rect of range.getClientRects()) cover(rect);
  }
  const fixed = [];
  for (const el of wrap.querySelectorAll('img, table, [width], [style*="width"], .ap-blocked')) {
    const rect = el.getBoundingClientRect();
    if (rect.width >= box.width - 1) continue;
    cover(rect);
    // Measure how much room the enclosing cells or padded containers need as well.
    if (/^\d+(?:\.\d+)?$/.test(el.getAttribute('width')) || el.style.width?.endsWith('px')) {
      fixed.push({ el, width: rect.width });
    }
  }
  if (!Number.isFinite(left)) return null;
  const width = Math.ceil(Math.min(box.width, right - left));
  iframe.style.width = `${width}px`;
  const inset = Math.max(0, ...fixed.map(({ el, width }) => width - el.getBoundingClientRect().width));
  return Math.min(Math.ceil(box.width), width + Math.ceil(inset));
}

/** Measured widths by mail, so that a new drawing of the reader gets the same sheet at once. */
const NATURAL = new Map();

function applyNaturalWidth(iframe) {
  const width = NATURAL.get(iframe.dataset.mailFrame);
  const sheet = iframe.closest('.rd.m-news');
  if (!sheet) return;
  if (width) sheet.style.setProperty('--mail-natural', `${Math.max(width, 320)}px`);
  else sheet.style.removeProperty('--mail-natural');
}

// ---- Frame Lifecycle & Link Interception ----------------------------------------------------------

/** @type {WeakMap<HTMLIFrameElement, { themeKey: string, dark: ReturnType<typeof createDarkController> | null, measure: () => void, cleanup: () => void, earlier: Set<string>, foldQuote?: () => void }>} */
const ATTACHED = new WeakMap();

/** Fail closed: replace an iframe with escaped plain text if its origin/sandbox check ever fails. */
function failClosed(iframe) {
  const fallbackText = iframe.dataset.fallback || '';
  const box = document.createElement('div');
  box.className = 'prose mail-text';
  box.innerHTML = `<pre>${escapeHtml(fallbackText)}</pre>`;
  iframe.replaceWith(box);
}

function attachFrame(iframe, themeId, isDark, earlier) {
  const entry = { themeKey: '', dark: null, measure: () => {}, cleanup: () => {}, earlier };
  ATTACHED.set(iframe, entry);

  const wireDocument = () => {
    entry.cleanup();
    const sandboxTokens = (iframe.getAttribute('sandbox') || '').split(/\s+/).filter(Boolean);
    if (sandboxTokens.includes('allow-scripts')) return failClosed(iframe);
    let doc;
    let win;
    try {
      doc = iframe.contentDocument;
      win = iframe.contentWindow;
      if (!doc || !win || !doc.body) return;
      // Only `about:srcdoc` is ever allowed inside a mail iframe.
      if (win.location.href !== 'about:srcdoc') return failClosed(iframe);
    } catch {
      return failClosed(iframe);
    }

    foldFrameQuote(doc, entry.earlier);
    entry.foldQuote = () => {
      if (foldFrameQuote(doc, entry.earlier)) entry.measure();
    };
    installEmbedScrollStyle(doc);
    entry.dark = createDarkController(doc, win);

    const onLinkEvent = (event) => {
      const link = event.target?.closest?.('a');
      if (!link) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.type === 'auxclick' && event.button !== 1) return;
      const href = (link.getAttribute('href') || '').trim();
      if (isSafeExternalHref(href)) {
        if (followsVideoLink(event) && !iframe.dispatchEvent(new CustomEvent(MAIL_VIDEO_LINK, {
          bubbles: true, cancelable: true, detail: link,
        }))) return;
        // Back from the page returns to this very link.
        openReaderLink(href, { newTab: event.metaKey || event.ctrlKey || event.shiftKey || event.button === 1, from: link });
      }
    };
    const onSubmit = (event) => {
      event.preventDefault();
      event.stopPropagation();
    };
    doc.addEventListener('click', onLinkEvent, true);
    doc.addEventListener('auxclick', onLinkEvent, true);
    doc.addEventListener('submit', onSubmit, true);

    const measure = () => {
      if (!iframe.isConnected || !doc.body) return;
      if (iframe.closest('.rd.m-news') && !FITTED_CONTAINERS.has(doc)) {
        const wrap = doc.querySelector('.cp-mail-wrap');
        if (wrap) {
          // Measure desktop markup before fitting the iframe to the pane, including when opened on a phone.
          const measureWidth = '1000px';
          wrap.style.maxWidth = measureWidth;
          iframe.style.width = measureWidth;
          let width;
          try {
            width = naturalMailWidth(doc, iframe);
          } finally {
            iframe.style.removeProperty('width');
          }
          if (width) NATURAL.set(iframe.dataset.mailFrame, width);
          applyNaturalWidth(iframe);
        }
      }
      const h = measureContentHeight(doc, win);
      if (iframe.style.height !== `${h}px`) iframe.style.height = `${h}px`;
    };
    entry.measure = measure;

    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    if (ro) {
      if (doc.body) ro.observe(doc.body);
      if (doc.documentElement) ro.observe(doc.documentElement);
      if (iframe.parentElement) ro.observe(iframe.parentElement);
    }
    doc.addEventListener('toggle', measure, true);
    doc.addEventListener('load', measure, true);

    entry.cleanup = () => {
      ro?.disconnect();
      doc.removeEventListener('click', onLinkEvent, true);
      doc.removeEventListener('auxclick', onLinkEvent, true);
      doc.removeEventListener('submit', onSubmit, true);
      doc.removeEventListener('toggle', measure, true);
      doc.removeEventListener('load', measure, true);
    };

    applyThemeToEntry(entry, themeId, isDark);
    measure();
    requestAnimationFrame(measure);
  };

  iframe.addEventListener('load', wireDocument);
  if (iframe.contentDocument?.readyState === 'complete' && iframe.contentDocument.body?.childNodes.length) {
    wireDocument();
  }
}

function applyThemeToEntry(entry, themeId, isDark) {
  const key = isDark ? `dark:${themeId}` : 'light';
  if (entry.themeKey === key || !entry.dark) return;
  entry.themeKey = key;
  if (isDark) entry.dark.apply(themeId);
  else entry.dark.disable();
  entry.measure();
}

/** Sync every mounted mail HTML iframe in `root` with link interception, autosize, and dark mode. */
export function syncMailFrames(root, state) {
  if (!root || typeof document === 'undefined') return;
  const themeId = shownTheme(state);
  const isDark = kindOfTheme(themeId) === 'dark';
  for (const iframe of root.querySelectorAll('iframe.mail-frame')) {
    applyNaturalWidth(iframe);
    const existing = ATTACHED.get(iframe);
    const earlier = earlierMessageText(state, iframe.dataset.mailFrame);
    if (!existing) attachFrame(iframe, themeId, isDark, earlier);
    else {
      if (earlier.size && [...earlier].some((text) => !existing.earlier.has(text))) {
        existing.earlier = earlier;
        existing.foldQuote?.();
      }
      applyThemeToEntry(existing, themeId, isDark);
    }
  }
}
