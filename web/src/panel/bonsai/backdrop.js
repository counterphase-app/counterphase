/** Behind the tree: the sky, the light, the stand and the pot. */
import { addDot, addOval, bar, bright, clamp, colour, dot, mix, oval, smooth, thin } from './shapes.js';
import { mapleLeaf } from './scene.js';

const STARS = [[8, 9, 0.55], [17, 4.5, 0.4], [24, 15, 0.7], [33, 6, 0.45], [41, 11.5, 0.35], [49, 3.8, 0.6], [57, 13, 0.4], [64, 6.5, 0.5], [73, 20, 0.45], [80, 8, 0.65], [12, 24, 0.35], [78, 29, 0.4]];
const STARS_THROUGH = { cloudy: 0.3, mist: 0.15, drizzle: 0.15, rain: 0, snow: 0 };
const MOON_THROUGH = { cloudy: 0.5, mist: 0.35, drizzle: 0.35, rain: 0.2, snow: 0.2 };
const POTS = {
  juniper: { body: 0x8c5a44, rim: 0xa87058, top: 81.5, half: 22, foot: 18.5, round: 1.2 },
  maple: { body: 0x3e6187, rim: 0x5c82ab, top: 82, half: 21, foot: 15.5, round: 4.5 },
  cherry: { body: 0x94b8a9, rim: 0xb7d3c7, top: 80.5, half: 17, foot: 12.5, round: 5 },
};
const BASE = 94.2;
const MIDDLE = 44;

export const potTop = (tree) => POTS[tree];
/** The stars that can be seen, with how strong they are. Never over the moon. */
export function starsOf({ light, sky, night, isDark }) {
  const moonX = light.sun > 0 ? 17 : 71;
  return {
    moonX, stars: STARS.map(([x, y, radius], index) => ({ x, y, radius, index })).filter(({ x, y }) => Math.hypot(x - moonX, y - 13) > 10),
    strength: (STARS_THROUGH[sky] ?? 1) * smooth(0.2, 0.9, night), colour: colour(isDark ? 0xfff4d6 : 0x7c84ae),
  };
}

export function drawBackdrop(scene) {
  drawSky(scene);
  if (scene.sky === 'clear' && scene.light.day > 0.25) drawBeams(scene);
  drawStand(scene);
  drawPot(scene);
  if (scene.droop > 0.4) drawFallenLeaves(scene);
}

function drawSky(scene) {
  const { sky, isDark, fill, night, light, pen } = scene;
  const wash = {
    rain: colour(isDark ? 0x6e8fb0 : 0x5e7a96, 0.055), drizzle: colour(isDark ? 0x6e8fb0 : 0x5e7a96, 0.04), snow: colour(isDark ? 0xdce8f4 : 0xa9bfd6, isDark ? 0.04 : 0.07),
    cloudy: colour(0x8e9aa8, 0.035), mist: colour(0x8e9aa8, 0.035),
  }[sky];
  if (wash) for (const place of [[0, 0, 88, 56], [7, 2, 74, 40], [15, 4, 58, 26]]) fill(oval(...place), thin(wash, 0.36));

  const strength = smooth(0.2, 0.9, night);
  if (strength <= 0.02) return;
  const { moonX, stars, strength: starlight, colour: ofStars } = starsOf(scene);
  const moon = (MOON_THROUGH[sky] ?? 1) * strength;
  const glow = colour(isDark ? 0xfff1c9 : 0xf3d48a);
  fill(dot(moonX, 13, 10), thin(glow, (isDark ? 0.035 : 0.07) * moon));
  fill(dot(moonX, 13, 7), thin(glow, (isDark ? 0.09 : 0.14) * moon));
  pen.save();
  const shadow = new Path2D();
  shadow.rect(-20, -20, 130, 150);
  addDot(shadow, moonX + (light.sun > 0 ? -2.6 : 2.6), 11.5, 4.6);
  pen.clip(shadow, 'evenodd');
  fill(dot(moonX, 13, 5), colour(isDark ? 0xf4e9c8 : 0xe0b655, 0.92 * moon));
  pen.restore();
  const path = new Path2D();
  for (const { x, y, radius } of stars) addDot(path, x, y, radius);
  fill(path, thin(ofStars, (isDark ? 0.8 : 0.6) * starlight));
}

function drawBeams({ side, light, isDark, fill }) {
  const from = side > 0.15 ? 70 : 18;
  const to = side > 0.15 ? -1 : 1;
  const gold = mix(colour(0xffe6a8), colour(0xffc470), 0.45 * light.warmth);
  const strength = (isDark ? 0.055 : 0.075) * light.day * (1 + 0.35 * light.warmth);
  fill(oval(from - 16, 2, 32, 28), thin(gold, strength * 0.7));
  fill(oval(from - 9, 5, 18, 16), thin(gold, strength));
  const path = new Path2D();
  const inside = (x) => clamp(x, 4, 84);
  for (const [start, top, bottom, reach, low] of [[from + to * 2, 7, 15, 28, 76], [from + to * 13, 5, 11, 24, 68]]) {
    path.moveTo(inside(start), 4);
    path.lineTo(inside(start + top * to), 4);
    path.lineTo(inside(start + (reach + bottom) * to), low);
    path.lineTo(inside(start + reach * to), low);
    path.closePath();
  }
  fill(path, thin(gold, strength * 0.65));
}

function drawStand({ side, light, isDark, fill, lit, sky, snow }) {
  const x = MIDDLE - side * 7;
  const half = 25 + 8 * Math.abs(side);
  const shade = (0.07 + 0.09 * light.day) * (isDark ? 2.2 : 1);
  fill(oval(x - half, 96.6, half * 2, 6.4), colour(0x10141a, shade * 0.55));
  fill(oval(x - half * 0.72, 97.2, half * 1.44, 4.6), colour(0x10141a, shade));
  const wood = lit(colour(isDark ? 0x6b5546 : 0x52402f));
  fill(bar(17, BASE, 54, 3, 1.2), wood);
  fill(bar(21, 97, 5, 2.4, 0.8), bright(wood, 0.82));
  fill(bar(62, 97, 5, 2.4, 0.8), bright(wood, 0.82));
  fill(bar(18.5, BASE, 51, 0.9, 0.45), bright(wood, 1.22));
  if (sky === 'snow') fill(bar(17.6, 93.3, 52.8, 1.5, 0.75), snow);
}

function drawPot(scene) {
  const { tree, droop, wet, fill, lit, leaf, side, night, light, sky, snow, isDark } = scene;
  const { body, rim, top, half, foot, round } = POTS[tree];
  const dry = Math.max(0, (droop - 0.25) / 0.75) * (1 - clamp(wet));
  fill(oval(MIDDLE - half + 2, top - 3.2, (half - 2) * 2, 6), lit(mix(mix(colour(0x4e3d31), colour(0x8b755e), 0.65 * dry), colour(0x2b211a), 0.75 * wet)));
  const moss = leaf(colour(0x7a9a54));
  fill(oval(MIDDLE - half * 0.62, top - 3.3, 9, 3.4), moss);
  fill(oval(MIDDLE + half * 0.25, top - 3, 7, 2.8), bright(moss, 0.9));

  const path = new Path2D();
  path.moveTo(MIDDLE - half, top);
  path.lineTo(MIDDLE + half, top);
  path.lineTo(MIDDLE + foot + round * 0.4, BASE - round);
  path.quadraticCurveTo(MIDDLE + foot, BASE, MIDDLE + foot - round * 0.6, BASE);
  path.lineTo(MIDDLE - foot + round * 0.6, BASE);
  path.quadraticCurveTo(MIDDLE - foot, BASE, MIDDLE - foot - round * 0.4, BASE - round);
  path.closePath();
  fill(path, lit(colour(body)));

  const away = side > 0 ? -1 : 1;
  const edge = MIDDLE + away * half * 0.35;
  const shade = new Path2D();
  shade.moveTo(edge, top + 2.4);
  shade.lineTo(MIDDLE + away * (half - 0.4), top + 2.4);
  shade.lineTo(MIDDLE + away * (foot + round * 0.2), BASE - round);
  shade.quadraticCurveTo(MIDDLE + away * foot, BASE, MIDDLE + away * (foot - round * 0.6), BASE);
  shade.lineTo(edge - away * 2, BASE);
  shade.closePath();
  fill(shade, colour(0x10141a, 0.13 + 0.06 * night));
  fill(bar(MIDDLE - away * (half - 4.5) - 1.1, top + 4, 2.2, 5.4, 1.1), colour(0xffffff, 0.16 * light.day + 0.04));
  fill(bar(MIDDLE - half - 1.4, top - 1.1, (half + 1.4) * 2, 3.3, 1.3), lit(colour(rim)));
  if (tree === 'juniper') for (const x of [MIDDLE - foot + 1, MIDDLE + foot - 6]) fill(bar(x, BASE - 0.4, 5, 1.2, 0), lit(bright(colour(body), 0.7)));

  if (sky === 'snow') {
    fill(oval(MIDDLE - half * 0.2, top - 3.4, 8, 2.6), snow);
    fill(oval(MIDDLE - half * 0.8, top - 3, 6, 2.2), snow);
    fill(bar(MIDDLE - half - 1.4, top - 1.9, (half + 1.4) * 2, 1.5, 0.75), snow);
  }
  if (sky === 'rain' || sky === 'drizzle') {
    const drops = new Path2D();
    for (const [x, y, radius] of [[MIDDLE - half * 0.68, top - 0.5, 1], [MIDDLE + half * 0.55, top - 0.4, 0.9], [22.5, 93.7, 0.95], [65, 93.8, 0.85]]) addDot(drops, x, y, radius, radius * 0.55);
    fill(drops, colour(isDark ? 0xa9cdee : 0x6f9cc4, sky === 'rain' ? 0.48 : 0.34));
  }
}

function drawFallenLeaves({ tree, droop, year, fill, lit, leaf }) {
  const of = { juniper: () => lit(colour(0x9c7d46)), cherry: () => lit(mix(colour(0xc99e9a), colour(0x9a7b56), 0.45 * droop)), maple: () => leaf(mapleLeaf(year)) }[tree]();
  const [width, height] = tree === 'juniper' ? [3.2, 1.1] : [3.6, 1.9];
  const path = new Path2D();
  const places = droop > 0.75 ? [[21.5, 93.4], [67.5, 93.6], [27.5, 93.5], [61.5, 93.4], [36, 93.6]] : [[22, 93.4], [67.5, 93.6], [27.5, 93.5]];
  for (const [x, y] of places) addOval(path, x - width / 2, y - height / 2, width, height);
  fill(path, of);
}
