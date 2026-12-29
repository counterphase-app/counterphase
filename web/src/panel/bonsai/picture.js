/** Draws the tree on the page, and keeps it alive while someone can see it. */
import { kindOfTheme } from '../../shared/themes.js';
import { drawVisit, drawWeather, visitorsFor, VISITS } from './air.js';
import { drawBackdrop } from './backdrop.js';
import { careOf, POUR_MS, stageOf } from './care.js';
import { createScene, lightAt, SOIL } from './scene.js';
import { PI } from './shapes.js';
import { drawTree } from './tree.js';
import { drawWatering } from './water.js';

const [WIDTH, HEIGHT] = [88, 104];
/** A breeze needs no more pictures than this. */
const FRAME_MS = 45;
const SKIES = { clear: 'clear', partly: null, cloudy: 'cloudy', fog: 'mist', drizzle: 'drizzle', rain: 'rain', storm: 'rain', snow: 'snow' };
const PHASE = { juniper: 0, maple: 1.9, cherry: 3.8 };

/** How far the year is, 0 to 1. South of the equator the seasons are the other way round. */
export function yearAt(now, latitude = 0) {
  const start = new Date(now.getFullYear(), 0, 1);
  const year = (now.getTime() - start.getTime()) / (366 * 86_400_000);
  return latitude < 0 ? (year + 0.5) % 1 : year;
}

/** Before one is planted, the trees to choose from have some branches. */
const sample = (now) => ({ wateredAt: now, tended: 24 });

/** @param {any} state @param {Date} [now] @returns {import('./scene.js').Look} */
export function lookOf(state, now = new Date()) {
  const { bonsai, weather, choices } = state.server.brief;
  const hour = weather?.hours[0];
  return {
    tree: choices.tree || 'maple', ...careOf(bonsai || sample(now.getTime()), now.getTime()), light: lightAt(now.getHours() + now.getMinutes() / 60), year: yearAt(now, choices.place?.latitude),
    isDark: kindOfTheme(document.documentElement.dataset.theme) === 'dark', sky: SKIES[hour?.sky] ?? null, wind: hour?.isWindy ? 0.6 : 0.18, pour: null, hasGrown: false, time: null, air: null,
  };
}

function sizeTo(canvas) {
  const { width } = canvas.getBoundingClientRect();
  if (!width) return false;
  const sharp = Math.min(3, window.devicePixelRatio || 1);
  const [wide, high] = [Math.round(width * sharp), Math.round(((width * HEIGHT) / WIDTH) * sharp)];
  if (canvas.width !== wide || canvas.height !== high) Object.assign(canvas, { width: wide, height: high });
  return true;
}

/** The tree and what is behind it only change with the hour, so they are drawn once and kept. */
const kept = new WeakMap();
function layersOf(canvas, look) {
  const key = JSON.stringify([look.tree, look.growth, look.droop.toFixed(2), look.wet.toFixed(1), look.light, look.year.toFixed(3), look.isDark, look.sky, look.pour?.toFixed(3), look.hasGrown, canvas.width]);
  if (kept.get(canvas)?.key === key) return kept.get(canvas);
  const layers = { key };
  for (const [name, draw] of [['back', drawBackdrop], ['tree', drawTree]]) {
    layers[name] = Object.assign(document.createElement('canvas'), { width: canvas.width, height: canvas.height });
    const pen = layers[name].getContext('2d');
    pen.scale(canvas.width / WIDTH, canvas.width / WIDTH);
    draw(createScene(pen, look));
  }
  kept.set(canvas, layers);
  return layers;
}

/** The whole tree leans a little from the soil up, and breathes. */
function lean(pen, { tree, time, light, wind, droop, air }) {
  const night = 1 - light.day;
  const pace = 1 + 0.35 * wind;
  const gust = air?.kind === 'gust' ? Math.sin((PI * air.time) / VISITS.gust) ** 2 : 0;
  const calm = (1 - 0.55 * night) * (1 + 1.4 * wind);
  const slant = calm * (0.02 * Math.sin(time * 0.83 * pace + PHASE[tree]) + 0.006 * Math.sin(time * 2.1 * pace + PHASE[tree] * 1.7 + 1.3)) + 0.03 * gust;
  const breath = 0.014 * (1 - 0.55 * droop) * (1 - 0.45 * night) * Math.sin(time * 0.55 + PHASE[tree] * 1.1 + 0.7);
  pen.translate(...SOIL);
  pen.transform(1 + breath * 0.45, 0, -slant, 1 + breath, 0, 0);
  pen.translate(-SOIL[0], -SOIL[1]);
}

export function paint(canvas, look) {
  if (!sizeTo(canvas)) return;
  const pen = canvas.getContext('2d');
  const scale = canvas.width / WIDTH;
  const { back, tree } = layersOf(canvas, look);
  pen.setTransform(scale, 0, 0, scale, 0, 0);
  pen.clearRect(0, 0, WIDTH, HEIGHT);
  const scene = createScene(pen, look);
  pen.drawImage(back, 0, 0, WIDTH, HEIGHT);
  drawWeather(scene);
  pen.save();
  if (look.time !== null) lean(pen, look);
  pen.drawImage(tree, 0, 0, WIDTH, HEIGHT);
  pen.restore();
  drawVisit(scene);
  drawWatering(scene);
}

let pouring = null;
const isStill = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Shows the drink from how the tree was before it. Answers whether it can be seen. @param {any} state */
export function startPouring(state) {
  if (pouring) return false;
  const { bonsai } = state.server.brief;
  const tended = bonsai.tended + Math.min(1, (Date.now() - bonsai.wateredAt) / 86_400_000);
  if (!isStill()) pouring = { at: performance.now(), before: careOf(bonsai, Date.now()), after: careOf({ wateredAt: Date.now(), tended }, Date.now()), hasGrown: stageOf(tended) > stageOf(bonsai.tended) };
  return true;
}

function pourInto(look, now) {
  const part = (now - pouring.at) / POUR_MS;
  if (part >= 1) {
    pouring = null;
    return look;
  }
  const { before, after, hasGrown } = pouring;
  const drunk = Math.max(0, (part - 0.4) / 0.6);
  return { ...look, pour: part, hasGrown, growth: before.growth + (after.growth - before.growth) * drunk, droop: before.droop * (1 - drunk), wet: Math.max(before.wet, Math.max(0, part - 0.3) / 0.7) };
}

/** Finds the tree on the page after every change of it. It stands still when nobody looks, or who asked for less motion. */
export function keepBonsai(root, store) {
  let frame = 0;
  let last = 0;
  let air = null;
  let nextAir = 6;
  const read = store.peek || store.getState;
  const seen = () => [...root.querySelectorAll('canvas[data-bonsai]')].filter((canvas) => canvas.getClientRects().length);

  function airAt(time, look) {
    if (air && time - air.at > VISITS[air.kind]) {
      air = null;
      nextAir = time + 14 + Math.random() * 16;
    }
    if (!air && !pouring && time > nextAir) {
      const kinds = visitorsFor(look.light, look.year);
      air = { kind: kinds[Math.floor(Math.random() * kinds.length)], seed: Math.floor(Math.random() * 900), at: time };
    }
    return air && { kind: air.kind, seed: air.seed, time: time - air.at };
  }

  function drawAll(now) {
    const all = seen();
    if (!all.length) return false;
    const state = read();
    if (!state.server?.brief) return false;
    let look = lookOf(state);
    if (!isStill()) look = { ...look, time: now / 1000, air: airAt(now / 1000, look) };
    if (pouring) look = pourInto(look, now);
    for (const canvas of all) {
      const choice = canvas.dataset.bonsai;
      paint(canvas, choice ? { ...look, tree: choice, droop: 0, time: null, air: null, pour: null } : look);
    }
    return all.some((canvas) => !canvas.dataset.bonsai);
  }

  function tick(now) {
    frame = 0;
    if (document.hidden) return;
    if (now - last >= FRAME_MS || pouring) {
      last = now;
      if (!drawAll(now)) return;
    }
    frame = requestAnimationFrame(tick);
  }
  function wake() {
    if (frame || document.hidden) return;
    if (drawAll(performance.now()) && !isStill()) frame = requestAnimationFrame(tick);
  }
  store.subscribe(wake);
  document.addEventListener('visibilitychange', wake);
  window.addEventListener('resize', wake);
}
