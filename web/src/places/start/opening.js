/** First-launch opening: quiet stars, hyperspace jump in Counterphase lavender and pink, then the logo arrives and the Brief fades in. */
import { brandMarkSvg } from '../../shared/icons.js';

const DRIFT_END_MS = 900;
const JUMP_END_MS = 2400;
const REVEAL_END_MS = 3450;
const HOLD_MAX_MS = 2500;
/** First the logo goes, then the sky, so that the Brief comes in by itself. */
const FADE_MS = 1150;
/** The Brief is drawn completely before it is shown: nothing moves on it while it fades in. */
const QUIET_MS = 280;
const REDUCED_HOLD_MS = 900;
const MAX_DT_MS = 64;
const SKIP_KEYS = new Set(['Escape', 'Enter', ' ']);

// Matches the six bars of brandMarkSvg in src/shared/icons.js (viewBox 0 0 24 24).
const LOGO_BARS = [
  { cx: 4.5, cy: 12, halfH: 2.5, tone: 'voice' },
  { cx: 8.0, cy: 12, halfH: 5.0, tone: 'voice' },
  { cx: 11.5, cy: 12, halfH: 7.0, tone: 'voice' },
  { cx: 15.0, cy: 12, halfH: 7.0, tone: 'world' },
  { cx: 18.5, cy: 12, halfH: 5.0, tone: 'world' },
  { cx: 21.5, cy: 12, halfH: 2.5, tone: 'world' },
];

const BAR_START_MS = 2480;
const BAR_STAGGER_MS = 52;
/** The whole logo arrives from close by: large and faint at first, then smaller until it stands still in the middle. */
const ARRIVE_START_MS = 1980;
const ARRIVE_MS = 1400;
const ARRIVE_SCALE = 6;
const NAME_START_MS = 2860;
const NAME_DURATION_MS = 520;

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const lerp = (a, b, t) => a + (b - a) * t;
const easeInQuad = (t) => t * t;
const easeOutQuad = (t) => 1 - (1 - t) * (1 - t);
const easeOutCubic = (t) => 1 - (1 - t) ** 3;
const easeOutQuart = (t) => 1 - (1 - t) ** 4;
const easeInOutCubic = (t) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);

function parseRgb(color, fallback) {
  const hex = String(color || '').trim();
  const short = /^#([0-9a-f]{3})$/i.exec(hex);
  if (short) return [...short[1]].map((ch) => parseInt(ch + ch, 16));
  const full = /^#([0-9a-f]{6})$/i.exec(hex);
  if (full) return [0, 2, 4].map((at) => parseInt(full[1].slice(at, at + 2), 16));
  const rgb = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(hex);
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  return fallback;
}

const rgba = ([r, g, b], alpha) => `rgba(${r},${g},${b},${clamp(alpha, 0, 1).toFixed(3)})`;
const mixRgb = (a, b, t) => [Math.round(lerp(a[0], b[0], t)), Math.round(lerp(a[1], b[1], t)), Math.round(lerp(a[2], b[2], t))];

function quadPoint(x0, y0, cx, cy, x1, y1, t) {
  const mt = 1 - t;
  return [
    mt * mt * x0 + 2 * mt * t * cx + t * t * x1,
    mt * mt * y0 + 2 * mt * t * cy + t * t * y1,
  ];
}

function readPalette(overlay) {
  const style = window.getComputedStyle(overlay);
  const voice = parseRgb(style.getPropertyValue('--voice'), [184, 157, 255]);
  const world = parseRgb(style.getPropertyValue('--world'), [242, 122, 184]);
  const white = [244, 242, 255];
  return {
    voice,
    world,
    white,
    voiceDeep: mixRgb(voice, [88, 54, 224], 0.48),
    worldDeep: mixRgb(world, [214, 42, 134], 0.48),
    voiceTip: mixRgb(voice, white, 0.78),
    worldTip: mixRgb(world, white, 0.78),
  };
}

function starCountFor(width, height) {
  const area = width * height;
  if (width < 520) return clamp(Math.round(area / 1100), 240, 310);
  return clamp(Math.round(area / 2500), 440, 540);
}

function createStars(count, random) {
  const stars = [];
  for (let i = 0; i < count; i += 1) {
    const angle = random() * Math.PI * 2;
    const radial = 0.042 + random() ** 0.9 * 0.72;
    const nx = Math.cos(angle) * radial;
    const ny = Math.sin(angle) * radial;
    const pick = random();
    const isLeft = nx < 0;
    const tone = pick < 0.66 ? (isLeft ? 'voice' : 'world') : pick < 0.82 ? (isLeft ? 'world' : 'voice') : 'white';
    const barIndex = tone === 'voice'
      ? (random() < 0.2 ? 0 : random() < 0.56 ? 1 : 2)
      : tone === 'world'
        ? (random() < 0.2 ? 5 : random() < 0.56 ? 4 : 3)
        : (isLeft ? 2 : 3);
    stars.push({
      nx,
      ny,
      z: 0.16 + random() * 0.84,
      speedMul: 0.76 + random() * 0.56,
      size: 0.68 + random() ** 2.15 * 1.75,
      brightness: 0.58 + random() * 0.42,
      twinkle: random() * Math.PI * 2,
      tone,
      isRibbon: i % 5 === 0,
      barIndex,
      barYOffset: (random() * 2 - 1) * 0.9,
      collapseLag: random() * 0.22,
      curveBias: (random() * 2 - 1) * 0.28,
      snapX0: 0,
      snapY0: 0,
      snapX1: 0,
      snapY1: 0,
      snapAlpha: 0,
      snapWidth: 1,
    });
  }
  return stars;
}

function buildOverlay(isReduced) {
  const overlay = document.createElement('div');
  overlay.className = isReduced ? 'opening is-reduced' : 'opening';
  overlay.tabIndex = -1;

  const stage = document.createElement('div');
  stage.className = 'opening-stage';
  stage.setAttribute('role', 'img');
  stage.setAttribute('aria-label', 'Counterphase');

  let canvas = null;
  if (!isReduced) {
    canvas = document.createElement('canvas');
    canvas.className = 'opening-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    stage.appendChild(canvas);
  }

  const brand = document.createElement('div');
  brand.className = 'opening-brand';
  brand.setAttribute('aria-hidden', 'true');

  const mark = document.createElement('div');
  mark.className = 'opening-mark';
  mark.innerHTML = brandMarkSvg(88);

  const name = document.createElement('span');
  name.className = 'opening-name';
  name.textContent = 'Counterphase';

  brand.append(mark, name);
  stage.appendChild(brand);

  const skipButton = document.createElement('button');
  skipButton.type = 'button';
  skipButton.className = 'opening-skip';
  skipButton.textContent = 'Skip';

  overlay.append(stage, skipButton);

  const bars = [...mark.querySelectorAll('rect')];
  return { overlay, canvas, brand, mark, name, bars, skipButton };
}

function setLogoHidden(ui) {
  ui.brand.style.opacity = '0';
  ui.name.style.opacity = '0';
}

function updateLogoReveal(ui, elapsedMs, holdMs) {
  const arrived = clamp((elapsedMs - ARRIVE_START_MS) / ARRIVE_MS, 0, 1);
  if (arrived <= 0) return;
  ui.brand.style.opacity = easeOutQuad(clamp(arrived * 1.8, 0, 1)).toFixed(3);
  ui.mark.style.transform = `scale(${lerp(ARRIVE_SCALE, 1, easeOutQuart(arrived)).toFixed(4)})`;

  // While it waits for the Brief it breathes, and that begins from standing still.
  const breath = easeInOutCubic(clamp(holdMs / 900, 0, 1));
  for (let i = 0; i < ui.bars.length; i += 1) ui.bars[i].style.transform = `scaleY(${(1 + 0.045 * breath * Math.sin(holdMs * 0.0025 - i * 0.52)).toFixed(4)})`;

  const named = easeOutCubic(clamp((elapsedMs - NAME_START_MS) / NAME_DURATION_MS, 0, 1));
  ui.name.style.opacity = named.toFixed(3);
  ui.name.style.transform = `translateY(${((1 - named) * 8).toFixed(2)}px)`;
}

function restoreFocus(previousFocus) {
  if (previousFocus && previousFocus !== document.body && previousFocus.isConnected && typeof previousFocus.focus === 'function') {
    previousFocus.focus({ preventScroll: true });
    return;
  }
  const body = document.body;
  if (!body) return;
  const hadTabIndex = body.hasAttribute('tabindex');
  if (!hadTabIndex) body.setAttribute('tabindex', '-1');
  body.focus({ preventScroll: true });
  if (!hadTabIndex) body.removeAttribute('tabindex');
}

function createStarfield(canvas, mark, palette, random) {
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) return null;

  let width = 1;
  let height = 1;
  let cx = 0;
  let cy = 0;
  let scale = 1;
  let barPoints = [];
  let stars = [];
  let snappedCollapse = false;

  function measure() {
    const rect = canvas.getBoundingClientRect();
    width = Math.max(1, Math.round(rect.width || window.innerWidth || 1));
    height = Math.max(1, Math.round(rect.height || window.innerHeight || 1));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Where it will stand, also while it is still on its way.
    const { transform } = mark.style;
    mark.style.transform = 'none';
    const markRect = mark.getBoundingClientRect();
    mark.style.transform = transform;
    const markSize = markRect.width || 88;
    const markLeft = markRect.width ? markRect.left : width / 2 - markSize / 2;
    const markTop = markRect.height ? markRect.top : height / 2 - markSize / 2;
    cx = markLeft + (12.5 / 24) * markSize;
    cy = markTop + (12 / 24) * markSize;
    scale = Math.hypot(width, height) * 0.5;
    barPoints = LOGO_BARS.map((bar) => ({
      x: markLeft + (bar.cx / 24) * markSize,
      y: markTop + (bar.cy / 24) * markSize,
      halfH: (bar.halfH / 24) * markSize,
      tone: bar.tone,
    }));

    if (!stars.length) stars = createStars(starCountFor(width, height), random);
  }

  function toneColors(tone, mix) {
    if (tone === 'voice') {
      return {
        body: mixRgb(palette.white, palette.voice, mix),
        glow: mixRgb(palette.voice, palette.voiceDeep, 0.55),
        tip: mixRgb(palette.white, palette.voiceTip, mix * 0.6),
      };
    }
    if (tone === 'world') {
      return {
        body: mixRgb(palette.white, palette.world, mix),
        glow: mixRgb(palette.world, palette.worldDeep, 0.55),
        tip: mixRgb(palette.white, palette.worldTip, mix * 0.6),
      };
    }
    return {
      body: palette.white,
      glow: mixRgb(palette.voice, palette.white, 0.55),
      tip: [255, 255, 255],
    };
  }

  function drawBackdrop(elapsedMs) {
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = '#05050a';
    ctx.fillRect(0, 0, width, height);

    const sky = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(width, height) * 0.72);
    sky.addColorStop(0, '#0c0a1a');
    sky.addColorStop(0.55, '#070610');
    sky.addColorStop(1, '#040408');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, width, height);

    // One gentle rise into the logo reveal, then a calm settle so no large area ever flashes.
    let aura = 0;
    if (elapsedMs > 1250 && elapsedMs < 2700) {
      aura = easeInOutCubic(clamp((elapsedMs - 1250) / 1450, 0, 1)) * 0.21;
    } else if (elapsedMs >= 2700) {
      const settle = easeOutCubic(clamp((elapsedMs - 2700) / 600, 0, 1));
      aura = lerp(0.21, 0.11, settle);
    }
    if (aura <= 0.002) return;

    const minDim = Math.min(width, height);
    const radius = minDim * 0.34;
    const offset = minDim * 0.042;
    ctx.globalCompositeOperation = 'lighter';

    const leftGlow = ctx.createRadialGradient(cx - offset, cy, 0, cx - offset, cy, radius);
    leftGlow.addColorStop(0, rgba(palette.voice, aura));
    leftGlow.addColorStop(0.5, rgba(palette.voiceDeep, aura * 0.36));
    leftGlow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = leftGlow;
    ctx.fillRect(cx - offset - radius, cy - radius, radius * 2, radius * 2);

    const rightGlow = ctx.createRadialGradient(cx + offset, cy, 0, cx + offset, cy, radius);
    rightGlow.addColorStop(0, rgba(palette.world, aura * 0.92));
    rightGlow.addColorStop(0.5, rgba(palette.worldDeep, aura * 0.34));
    rightGlow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = rightGlow;
    ctx.fillRect(cx + offset - radius, cy - radius, radius * 2, radius * 2);
  }

  function drawStarDot(x, y, radius, alpha, colors) {
    if (radius > 0.85) {
      ctx.fillStyle = rgba(colors.glow, alpha * 0.22);
      ctx.beginPath();
      ctx.arc(x, y, radius * 2.9, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = rgba(colors.body, alpha);
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
    if (radius > 1.05) {
      ctx.fillStyle = rgba(colors.tip, alpha * 0.9);
      ctx.beginPath();
      ctx.arc(x, y, radius * 0.48, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function drawTaperedStreak(x0, y0, x1, y1, lineWidth, alpha, colors) {
    const dx = x1 - x0;
    const dy = y1 - y0;
    if (dx * dx + dy * dy < 4) {
      drawStarDot(x1, y1, Math.max(0.6, lineWidth * 0.72), alpha, colors);
      return;
    }

    ctx.lineCap = 'round';

    // Stepped soft bloom on the leading half gives glow without blur filters or blunt tails.
    ctx.strokeStyle = rgba(colors.glow, alpha * 0.085);
    ctx.lineWidth = lineWidth * 2.8;
    ctx.beginPath();
    ctx.moveTo(lerp(x0, x1, 0.32), lerp(y0, y1, 0.32));
    ctx.lineTo(x1, y1);
    ctx.stroke();

    ctx.strokeStyle = rgba(colors.glow, alpha * 0.18);
    ctx.lineWidth = lineWidth * 1.65;
    ctx.beginPath();
    ctx.moveTo(lerp(x0, x1, 0.48), lerp(y0, y1, 0.48));
    ctx.lineTo(x1, y1);
    ctx.stroke();

    // Thin faint tail widening into a bright colored shaft and white-hot leading tip.
    ctx.strokeStyle = rgba(colors.body, alpha * 0.36);
    ctx.lineWidth = Math.max(0.45, lineWidth * 0.44);
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(lerp(x0, x1, 0.56), lerp(y0, y1, 0.56));
    ctx.stroke();

    ctx.strokeStyle = rgba(colors.body, alpha * 0.82);
    ctx.lineWidth = Math.max(0.65, lineWidth * 0.94);
    ctx.beginPath();
    ctx.moveTo(lerp(x0, x1, 0.34), lerp(y0, y1, 0.34));
    ctx.lineTo(x1, y1);
    ctx.stroke();

    ctx.strokeStyle = rgba(colors.tip, alpha * 0.94);
    ctx.lineWidth = Math.max(0.5, lineWidth * 0.5);
    ctx.beginPath();
    ctx.moveTo(lerp(x0, x1, 0.72), lerp(y0, y1, 0.72));
    ctx.lineTo(x1, y1);
    ctx.stroke();

    if (lineWidth > 1.6) {
      ctx.fillStyle = rgba(colors.tip, alpha * 0.8);
      ctx.beginPath();
      ctx.arc(x1, y1, lineWidth * 0.72, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function drawBarBirthGlow(elapsedMs) {
    if (elapsedMs < BAR_START_MS - 60 || elapsedMs > BAR_START_MS + 920) return;
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < barPoints.length; i += 1) {
      const start = BAR_START_MS + i * BAR_STAGGER_MS;
      const p = clamp((elapsedMs - start) / 420, 0, 1);
      if (p <= 0 || p >= 1) continue;
      const intensity = Math.sin(p * Math.PI) * 0.24;
      const bar = barPoints[i];
      const color = bar.tone === 'voice' ? palette.voice : palette.world;
      const radius = Math.max(16, bar.halfH * 1.35);
      const grad = ctx.createRadialGradient(bar.x, bar.y, 0, bar.x, bar.y, radius);
      grad.addColorStop(0, rgba(color, intensity));
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = grad;
      ctx.fillRect(bar.x - radius, bar.y - radius, radius * 2, radius * 2);
    }
  }

  function stepStars(elapsedMs, dtSec) {
    let vel = 0.042;
    let lag = 0;
    let colorMix = 0.22;
    let warp = 0;

    if (elapsedMs < DRIFT_END_MS) {
      const lift = easeInQuad(clamp((elapsedMs - 780) / 120, 0, 1));
      vel = 0.042 + lift * 0.068;
      lag = lift * 0.008;
      colorMix = 0.22 + lift * 0.14;
    } else {
      const u = clamp((elapsedMs - DRIFT_END_MS) / (JUMP_END_MS - DRIFT_END_MS), 0, 1);
      warp = u;
      vel = 0.11 + u ** 1.95 * 2.75;
      lag = 0.008 + u ** 1.28 * 0.76;
      colorMix = 0.36 + easeOutQuad(u) * 0.64;
    }

    const margin = Math.max(width, height) * 0.24;
    const minX = -margin;
    const maxX = width + margin;
    const minY = -margin;
    const maxY = height + margin;

    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < stars.length; i += 1) {
      const star = stars[i];
      star.z -= vel * star.speedMul * dtSec;
      if (star.z < 0.042) {
        star.z = 0.86 + random() * 0.24;
      }
      const zHead = star.z;
      const x1 = cx + (star.nx / zHead) * scale;
      const y1 = cy + (star.ny / zHead) * scale;

      const depthIn = clamp((1.04 - zHead) / 0.22, 0, 1);
      const proximity = clamp(1 - zHead, 0, 1);
      const twinkle = 0.92 + 0.08 * Math.sin(elapsedMs * 0.0038 + star.twinkle);
      const alpha = clamp(star.brightness * depthIn * (0.48 + proximity * 0.52) * twinkle * (1 + warp * 0.2), 0, 1);

      if (lag <= 0.0005) {
        if (x1 < -12 || x1 > width + 12 || y1 < -12 || y1 > height + 12) continue;
        const radius = star.size * (0.58 + proximity * 0.72);
        const dotAlpha = clamp(star.brightness * depthIn * (0.64 + proximity * 0.36) * twinkle, 0, 1);
        drawStarDot(x1, y1, radius, dotAlpha, toneColors(star.tone, colorMix));
        continue;
      }

      const zTail = zHead + lag * star.speedMul;
      const x0 = cx + (star.nx / zTail) * scale;
      const y0 = cy + (star.ny / zTail) * scale;

      const visible =
        (x1 >= minX && x1 <= maxX && y1 >= minY && y1 <= maxY) ||
        (x0 >= minX && x0 <= maxX && y0 >= minY && y0 <= maxY);
      if (!visible) continue;

      const lineWidth = star.size * (0.52 + proximity * (0.86 + warp * 0.68));
      drawTaperedStreak(x0, y0, x1, y1, lineWidth, alpha, toneColors(star.tone, colorMix));
    }
  }

  function captureCollapse() {
    const lag = 0.008 + 0.76;
    const maxOffset = scale * 1.35;
    for (let i = 0; i < stars.length; i += 1) {
      const star = stars[i];
      const zHead = Math.max(0.06, star.z);
      const zTail = zHead + lag * star.speedMul;
      let ox1 = (star.nx / zHead) * scale;
      let oy1 = (star.ny / zHead) * scale;
      let ox0 = (star.nx / zTail) * scale;
      let oy0 = (star.ny / zTail) * scale;

      const dist1 = Math.hypot(ox1, oy1);
      if (dist1 > maxOffset) {
        const pull = maxOffset / dist1;
        ox1 *= pull;
        oy1 *= pull;
      }
      const dist0 = Math.hypot(ox0, oy0);
      if (dist0 > maxOffset * 0.68) {
        const pull = (maxOffset * 0.68) / dist0;
        ox0 *= pull;
        oy0 *= pull;
      }
      // Store offsets relative to scale so a window resize mid-collapse still targets the logo.
      star.snapX0 = ox0 / scale;
      star.snapY0 = oy0 / scale;
      star.snapX1 = ox1 / scale;
      star.snapY1 = oy1 / scale;
      const proximity = clamp(1 - zHead, 0, 1);
      star.snapAlpha = clamp(star.brightness * (0.52 + proximity * 0.48), 0.2, 1);
      star.snapWidth = star.size * (0.55 + proximity * 1.15);
    }
    snappedCollapse = true;
  }

  function drawCurvedRibbon(star, tx, ty, k) {
    const startX = cx + star.snapX1 * scale;
    const startY = cy + star.snapY1 * scale;
    // Bend the ribbon smoothly toward the vertical axis of its target bar.
    const cpx = lerp(startX, tx, 0.66) + (startY - ty) * star.curveBias;
    const cpy = lerp(startY, ty, 0.28);

    const sHead = easeOutCubic(clamp(k * 1.26, 0, 1));
    const sTail = easeInOutCubic(clamp((k - 0.06) / 0.94, 0, 1));
    if (sHead - sTail < 0.015) return;

    const fade = k < 0.58 ? 1 : 1 - easeOutQuad((k - 0.58) / 0.42);
    const alpha = star.snapAlpha * fade * 0.38;
    if (alpha < 0.012) return;

    const [tx0, ty0] = quadPoint(startX, startY, cpx, cpy, tx, ty, sTail);
    const [midX, midY] = quadPoint(startX, startY, cpx, cpy, tx, ty, lerp(sTail, sHead, 0.5));
    const [leadX, leadY] = quadPoint(startX, startY, cpx, cpy, tx, ty, lerp(sTail, sHead, 0.45));
    const [leadMidX, leadMidY] = quadPoint(startX, startY, cpx, cpy, tx, ty, lerp(sTail, sHead, 0.75));
    const [hx, hy] = quadPoint(startX, startY, cpx, cpy, tx, ty, sHead);

    const color = star.tone === 'world' ? palette.world : star.tone === 'voice' ? palette.voice : palette.white;
    const deep = star.tone === 'world' ? palette.worldDeep : palette.voiceDeep;
    const widthNow = Math.max(0.75, star.snapWidth * (0.9 - k * 0.35));

    ctx.lineCap = 'round';
    ctx.strokeStyle = rgba(deep, alpha * 0.28);
    ctx.lineWidth = widthNow * 2.4;
    ctx.beginPath();
    ctx.moveTo(leadX, leadY);
    ctx.quadraticCurveTo(leadMidX, leadMidY, hx, hy);
    ctx.stroke();

    ctx.strokeStyle = rgba(color, alpha * 0.52);
    ctx.lineWidth = widthNow * 0.6;
    ctx.beginPath();
    ctx.moveTo(tx0, ty0);
    ctx.quadraticCurveTo(midX, midY, hx, hy);
    ctx.stroke();

    ctx.strokeStyle = rgba(color, alpha * 1.3);
    ctx.lineWidth = widthNow * 1.05;
    ctx.beginPath();
    ctx.moveTo(leadX, leadY);
    ctx.quadraticCurveTo(leadMidX, leadMidY, hx, hy);
    ctx.stroke();
  }

  function drawCollapse(elapsedMs) {
    if (!snappedCollapse) captureCollapse();
    const collapseElapsed = elapsedMs - JUMP_END_MS;
    if (collapseElapsed > 740) return;

    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < stars.length; i += 1) {
      const star = stars[i];
      if (!star.isRibbon) {
        // Outer field decelerates and fades away cleanly so the logo rises out of clear light.
        const bk = clamp(collapseElapsed / 340, 0, 1);
        if (bk >= 1) continue;
        const pull = easeOutCubic(bk) * 0.32;
        const x0 = cx + star.snapX0 * scale * (1 - pull);
        const y0 = cy + star.snapY0 * scale * (1 - pull);
        const x1 = cx + star.snapX1 * scale * (1 - pull * 1.25);
        const y1 = cy + star.snapY1 * scale * (1 - pull * 1.25);
        const alpha = star.snapAlpha * (1 - easeOutQuad(bk)) * 0.72;
        if (alpha < 0.015) continue;
        drawTaperedStreak(x0, y0, x1, y1, star.snapWidth * (1 - bk * 0.4), alpha, toneColors(star.tone, 1));
        continue;
      }

      const k = clamp((collapseElapsed - star.collapseLag * 130) / 580, 0, 1);
      if (k >= 1) continue;
      const bar = barPoints[star.barIndex] || { x: cx, y: cy, halfH: 20 };
      drawCurvedRibbon(star, bar.x, bar.y + star.barYOffset * bar.halfH, k);
    }
  }

  function render(elapsedMs, dtMs) {
    drawBackdrop(elapsedMs);
    if (elapsedMs < JUMP_END_MS) {
      stepStars(elapsedMs, dtMs / 1000);
    } else {
      drawCollapse(elapsedMs);
      drawBarBirthGlow(elapsedMs);
    }
  }

  measure();
  return { measure, render };
}

/**
 * Play the first-launch Counterphase opening over the full window.
 *
 * @param {{
 *   root?: HTMLElement,
 *   onCovered?: () => void,
 *   isReady?: () => boolean,
 *   random?: () => number,
 * }} [options]
 * @returns {Promise<void>}
 */
export function playOpening({ root = document.body, onCovered, isReady, random = Math.random } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    let coveredCalled = false;
    let rafId = 0;
    let timerId = 0;
    let fadeTimerId = 0;
    let ui = null;
    let previousFocus = null;
    let listenersAttached = false;

    const cleanups = [];

    function notifyCovered() {
      if (coveredCalled) return;
      coveredCalled = true;
      if (typeof onCovered === 'function') {
        try {
          onCovered();
        } catch {
          finishImmediately();
        }
      }
    }

    function checkReady() {
      if (typeof isReady !== 'function') return true;
      try {
        return Boolean(isReady());
      } catch {
        return true;
      }
    }

    function teardown() {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      if (timerId) {
        clearTimeout(timerId);
        timerId = 0;
      }
      if (fadeTimerId) {
        clearTimeout(fadeTimerId);
        fadeTimerId = 0;
      }
      if (listenersAttached) {
        listenersAttached = false;
        while (cleanups.length) {
          try {
            cleanups.pop()();
          } catch {
            // Keep tearing down even if a cleanup handler fails.
          }
        }
      }
      if (ui?.overlay?.parentNode) {
        ui.overlay.remove();
      }
      restoreFocus(previousFocus);
    }

    function finishImmediately() {
      if (settled) return;
      settled = true;
      notifyCovered();
      teardown();
      resolve();
    }

    function listen(target, type, handler, options) {
      target.addEventListener(type, handler, options);
      cleanups.push(() => target.removeEventListener(type, handler, options));
    }

    try {
      if (!root || document.hidden || document.visibilityState === 'hidden') {
        finishImmediately();
        return;
      }

      const isReduced = Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
      previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;

      ui = buildOverlay(isReduced);
      if (!isReduced) setLogoHidden(ui);

      root.appendChild(ui.overlay);
      ui.overlay.focus({ preventScroll: true });

      const palette = readPalette(ui.overlay);
      const starfield = !isReduced && ui.canvas ? createStarfield(ui.canvas, ui.mark, palette, random) : null;
      if (!isReduced && !starfield) {
        finishImmediately();
        return;
      }

      let fadeStart = null;
      let holdStart = null;
      let changedAt = 0;
      const watcher = new MutationObserver((changes) => {
        if (changes.some(({ target }) => !ui.overlay.contains(target))) changedAt = performance.now();
      });
      watcher.observe(root, { childList: true, subtree: true });
      cleanups.push(() => watcher.disconnect());
      const isDrawn = (now) => checkReady() && now - changedAt >= QUIET_MS;

      function startFade(now) {
        if (settled || fadeStart !== null) return;
        fadeStart = now;
        // The browser does this by itself, so it stays smooth while the page behind it is busy.
        ui.overlay.classList.add('is-fading');
        fadeTimerId = setTimeout(finishImmediately, FADE_MS);
      }

      const onSkip = (event) => {
        event.preventDefault();
        event.stopPropagation();
        startFade(performance.now());
      };

      const onKeyDown = (event) => {
        if (!SKIP_KEYS.has(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        startFade(performance.now());
      };

      const onVisibilityChange = () => {
        if (document.hidden || document.visibilityState === 'hidden') finishImmediately();
      };

      const onResize = () => {
        try {
          starfield?.measure();
        } catch {
          finishImmediately();
        }
      };

      listenersAttached = true;
      listen(ui.overlay, 'click', onSkip);
      listen(ui.skipButton, 'click', onSkip);
      listen(window, 'keydown', onKeyDown, true);
      listen(document, 'visibilitychange', onVisibilityChange);
      if (starfield) listen(window, 'resize', onResize);

      // Paint frame 0 before calling onCovered so the screen is already covered.
      if (starfield) starfield.render(0, 16);

      const startAt = performance.now();
      let lastAt = startAt;

      function tick(now) {
        if (settled) return;
        try {
          if (document.hidden || document.visibilityState === 'hidden') {
            finishImmediately();
            return;
          }
          if (!coveredCalled) {
            notifyCovered();
            if (settled) return;
          }

          const elapsedMs = Math.max(0, now - startAt);
          const dtMs = clamp(now - lastAt, 0, MAX_DT_MS);
          lastAt = now;

          if (fadeStart !== null) return;

          if (isReduced) {
            if (elapsedMs >= REDUCED_HOLD_MS) {
              if (holdStart === null) holdStart = now;
              if (isDrawn(now) || now - holdStart >= HOLD_MAX_MS) {
                startFade(now);
              }
            }
            rafId = requestAnimationFrame(tick);
            return;
          }

          let holdMs = 0;
          if (elapsedMs >= REVEAL_END_MS) {
            if (holdStart === null) holdStart = now;
            holdMs = now - holdStart;
            if (isDrawn(now) || holdMs >= HOLD_MAX_MS) {
              startFade(now);
              return;
            }
          }

          starfield.render(elapsedMs, dtMs);
          updateLogoReveal(ui, elapsedMs, holdMs);
          rafId = requestAnimationFrame(tick);
        } catch {
          finishImmediately();
        }
      }

      // Hard safety ceiling so an inactive frame callback can never trap the page.
      timerId = setTimeout(finishImmediately, (isReduced ? REDUCED_HOLD_MS : REVEAL_END_MS) + HOLD_MAX_MS + FADE_MS + 1500);
      rafId = requestAnimationFrame(tick);
    } catch {
      finishImmediately();
    }
  });
}
