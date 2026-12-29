/** What moves around the tree: weather, and now and then a leaf, a gust or a visitor. */
import { starsOf } from './backdrop.js';
import { addDot, addOval, addStar, bar, clamp, colour, dot, hash, leafShape, matrix, modulo, moved, PI, smooth, thin } from './shapes.js';

/** How long each visit takes, in seconds. */
export const VISITS = { leaf: 9, gust: 6, butterfly: 11, bird: 10, firefly: 14 };

/** Who can come now: fireflies on a summer night, no insects in the cold. */
export function visitorsFor(light, year) {
  const isWarm = year > 0.2 && year < 0.75;
  if (light.day < 0.4) return isWarm ? ['firefly'] : ['leaf', 'gust'];
  return isWarm ? ['butterfly', 'bird', 'leaf', 'gust'] : ['bird', 'leaf', 'gust'];
}

export function drawWeather(scene) {
  const { sky, wind } = scene;
  if (sky === 'rain' || sky === 'drizzle') drawRain(scene);
  if (sky === 'snow') drawSnow(scene);
  if (wind >= 0.3) drawWind(scene);
  if (scene.time !== null) drawTwinkle(scene);
}

function drawRain({ sky, wind, water, stroke, time }) {
  const t = time ?? 0;
  const isHeavy = sky === 'rain';
  const length = isHeavy ? 4 : 3;
  const slant = 3 + wind * 12;
  const inside = (x) => clamp(x, 3, 85);
  const path = new Path2D();
  for (let n = 0; n < (isHeavy ? 11 : 7); n += 1) {
    const y = modulo(t * (isHeavy ? 70 : 48) * (0.85 + 0.3 * hash(n, 353)) + hash(n, 337) * 110, 110) - 6;
    if (y <= length + 1 || y >= 93) continue;
    const x = 4 + modulo(hash(n, 311) * 80 + (y / 104) * slant, 80);
    path.moveTo(inside(x), y);
    path.lineTo(inside(x - (slant / 104) * length), y - length);
  }
  stroke(path, thin(water, isHeavy ? 0.5 : 0.42), isHeavy ? 0.5 : 0.42);
  const rings = new Path2D();
  for (const [x, phase] of [[28, 0.1], [47, 0.55], [61, 0.8]].slice(0, isHeavy ? 3 : 2)) {
    const part = modulo(t / 1.6 + phase, 1);
    if (part > 0.05 && part < 0.7) addDot(rings, x, 93.9, 0.8 + 2.4 * part, (0.8 + 2.4 * part) * 0.22);
  }
  stroke(rings, thin(water, 0.3), 0.36);
}

function drawSnow({ wind, isDark, fill, time }) {
  const t = time ?? 0;
  const [near, far] = [new Path2D(), new Path2D()];
  for (let n = 0; n < 12; n += 1) {
    const size = hash(n, 449);
    const y = modulo(t * (4.5 + 3.5 * size) + hash(n, 433) * 104, 104) - 3;
    if (y <= 2 || y >= 93) continue;
    const x = 5 + modulo(hash(n, 419) * 78 + t * (1.5 + 12 * wind) * (0.7 + 0.5 * size), 78) + 2.2 * Math.sin(t * 0.7 + n * 1.9);
    addDot(n % 3 === 0 ? near : far, clamp(x, 4, 84), y, 0.45 + 0.6 * size);
  }
  const white = colour(isDark ? 0xffffff : 0x9fb4cb);
  fill(far, thin(white, 0.45));
  fill(near, thin(white, 0.75));
}

function drawWind({ wind, isDark, stroke, time }) {
  const t = time ?? 0;
  for (let n = 0; n < (wind > 0.7 ? 3 : 2); n += 1) {
    const length = 16 + 6 * hash(n, 503);
    const way = 76 - length;
    const part = modulo((t * (10 + 18 * wind)) / way + hash(n, 521), 1);
    const [x, y] = [4 + way * part, [24, 46, 34][n] + 2 * Math.sin(t * 0.6 + n)];
    const path = new Path2D();
    path.moveTo(x, y);
    path.quadraticCurveTo(x + length / 2, y + 2.4, x + length, y - 1.5);
    path.quadraticCurveTo(x + length + 3.2, y - 1.2, x + length + 2.6, y - 4.2);
    stroke(path, colour(isDark ? 0xd5e2ee : 0x8da3b5, (isDark ? 0.4 : 0.5) * (0.55 + 0.45 * wind) * Math.sin(PI * part)), 0.5);
  }
}

function drawTwinkle(scene) {
  const { stars, strength, colour: ofStars } = starsOf(scene);
  if (strength <= 0.02) return;
  const path = new Path2D();
  for (const [index, seconds] of [[2, 5.3], [5, 7.1], [9, 6.2]]) {
    const star = stars.find((one) => one.index === index);
    if (star) addStar(path, star.x, star.y, star.radius + 1.3 * Math.sin(PI * (scene.time / seconds + index * 0.37)) ** 2);
  }
  scene.fill(path, thin(ofStars, (scene.isDark ? 0.7 : 0.5) * strength));
}

const DRAW = { leaf: drawFallingLeaf, gust: drawGust, firefly: drawFirefly, bird: drawBird, butterfly: drawButterfly };

/** A visitor comes and goes without a jump. */
export function drawVisit(scene) {
  if (!scene.air) return;
  const { kind, seed, time } = scene.air;
  const length = VISITS[kind];
  DRAW[kind](scene, { seed, t: time, part: clamp(time / length), length, shown: (rise, fall) => clamp(time / rise) * clamp((length - time) / fall) });
}

function drawFallingLeaf({ root, scale, wind, fill, ownLeaf }, { seed, t }) {
  const chance = hash(seed, 11);
  const part = Math.min(1, t / 6.5);
  const start = [root[0] + (chance * 2 - 1) * 17 * scale, root[1] - 34 * scale];
  const x = start[0] + 6 * Math.sin(part * 8.2 + chance * 6) * (1 - part * 0.4) + (chance - 0.5) * 8 * part + wind * 18 * part;
  const tilt = part < 1 ? Math.sin(part * 11 + chance * 3) * 0.9 + wind * 0.4 : 0.1;
  fill(moved(leafShape(), matrix(clamp(x, 5, 83), start[1] + (93.2 - start[1]) * part ** 1.12, tilt)), thin(ownLeaf(), t < 6.5 ? Math.min(1, t / 0.7) : Math.max(0, 1 - (t - 6.5) / 2.5)));
}

function drawGust({ tree, root, scale, wind, fill, ownLeaf }, { seed, part, shown }) {
  if (tree === 'juniper') return;
  const path = new Path2D();
  for (let n = 0; n < 2; n += 1) {
    const [chance, height] = [hash(seed + n, 41), hash(seed + n, 43)];
    const own = clamp(part * 1.25 - n * 0.2);
    const x = root[0] + (chance * 2 - 1) * 12 * scale + (34 + 18 * wind) * own ** 1.2;
    const y = root[1] - (24 + 16 * height) * scale + 9 * Math.sin(own * 2.6) + 10 * own;
    path.addPath(leafShape(), matrix(clamp(x, 5, 83), clamp(y, 6, 96), own * 13 + chance * 4));
  }
  fill(path, thin(ownLeaf(), shown(0.4, 1.4)));
}

function drawFirefly({ fill }, { seed, t, shown }) {
  const own = seed % 7;
  const glow = shown(1.5, 2.5) * (0.55 + 0.45 * Math.sin(t * 2.6 + own));
  if (glow <= 0.02) return;
  const [x, y] = [44 + 27 * Math.sin(t * 0.31 + own), 46 + 17 * Math.sin(t * 0.43 + own * 1.3)];
  fill(dot(x, y, 3.4), colour(0xf7e9a0, 0.14 * glow));
  fill(dot(x, y, 1.1), colour(0xfbf2b8, 0.95 * glow));
}

/** It comes, sits on a branch for a while, and leaves. */
function drawBird({ perches, fill, lit }, { seed, t, length, shown }) {
  const chance = hash(seed, 61);
  const places = perches();
  const seat = [clamp(places[seed % places.length][0], 8, 80), clamp(places[seed % places.length][1] - 3, 10, 80)];
  const fromLeft = chance < 0.5;
  const leaves = length - 2.2;
  const isFlying = t < 2 || t >= leaves;
  const fly = (from, to, part, arch) => [from[0] + (to[0] - from[0]) * part, from[1] + (to[1] - from[1]) * part - arch * Math.sin(PI * part)];
  const [x, y] = t < 2 ? fly([fromLeft ? 4 : 84, 8 + 8 * hash(seed, 67)], seat, smooth(0, 1, t / 2), 6)
    : t < leaves ? [seat[0], seat[1] - (Math.sin((t - 2) * 2.4) > 0.92 ? 0.9 : 0)]
      : fly(seat, [fromLeft ? 84 : 4, 6], smooth(0, 1, (t - leaves) / 2.2), 4);
  const place = new DOMMatrix().translate(clamp(x, 8, 80), clamp(y, 8, 86)).scale((fromLeft ? 1.35 : -1.35), 1.35).rotate(isFlying ? 0 : 10 * Math.sin(t * 1.3 + seed));
  const flap = isFlying ? Math.sin(t * 22) : 0;
  const strength = shown(0.4, 0.5);
  const body = new Path2D();
  addOval(body, -2.4, -1.6, 4.6, 3.2);
  addOval(body, 1.1, -3.1, 2.6, 2.6);
  for (const [a, b, c] of [[[-2, -0.4], [-4.6, -1.6], [-4.2, 0.4]], [[-0.8, -0.8], [-2.6, -2.2 - 2.4 * flap], [0.9, -1]]]) {
    body.moveTo(...a);
    body.lineTo(...b);
    body.lineTo(...c);
    body.closePath();
  }
  fill(moved(body, place), thin(lit(colour(0x7b6352)), strength));
  const breast = new Path2D();
  addOval(breast, 0.2, -0.9, 2.3, 2.1);
  fill(moved(breast, place), thin(lit(colour(0xe28a4f)), strength));
  const face = new Path2D();
  addOval(face, 2.4, -2.4, 0.75, 0.75);
  face.moveTo(3.6, -2);
  face.lineTo(4.8, -1.6);
  face.lineTo(3.6, -1.3);
  face.closePath();
  fill(moved(face, place), colour(0x231c18, 0.9 * strength));
}

const BUTTERFLIES = [[0xe8933a, 0x5a3a22], [0xc9a3d9, 0x6e4e86], [0x7fa8e0, 0x3d5e96], [0xf2d35b, 0xa8822a]];

function drawButterfly({ perches, fill, lit }, { seed, t, part, shown }) {
  const [chance, height] = [hash(seed, 31), hash(seed, 57)];
  const enter = [chance < 0.5 ? 8 : 80, 20 + 14 * height];
  const exit = [chance < 0.5 ? 80 : 8, 12 + 12 * chance];
  const places = perches();
  const seat = places[seed % places.length];
  const drift = 5 * Math.sin(t * 2.3 + chance * 6);
  let [x, y] = seat;
  let flap = 0.3 + 0.7 * Math.abs(Math.sin(t * 15));
  if (part < 0.42) {
    const way = smooth(0, 0.42, part);
    x = enter[0] + (seat[0] - enter[0]) * way + drift * (1 - way);
    y = enter[1] + (seat[1] - enter[1]) * way - 9 * Math.sin(PI * way) + 3.5 * Math.sin(t * 3.1) * (1 - way);
  } else if (part < 0.62) flap = 0.4 + 0.6 * Math.abs(Math.sin(t * 2.2));
  else {
    const way = smooth(0.62, 1, part);
    x = seat[0] + (exit[0] - seat[0]) * way + drift * Math.sin(PI * way);
    y = seat[1] + (exit[1] - seat[1]) * way - 6 * Math.sin(PI * way);
  }
  const place = matrix(clamp(x, 8, 80), clamp(y, 8, 95), 0.25 * Math.sin(t * 1.7 + chance * 3));
  const wings = new Path2D();
  for (const way of [-1, 1]) {
    const [upper, lower] = [4.4 * flap + 0.5, 3.2 * flap + 0.4];
    addOval(wings, way * (upper / 2 + 0.2) - upper / 2, -3.1, upper, 4.2);
    addOval(wings, way * (lower / 2 + 0.2) - lower / 2, 0.4, lower, 3);
  }
  const [wing, body] = BUTTERFLIES[Math.floor(seed / 7) % BUTTERFLIES.length];
  fill(moved(wings, place), thin(lit(colour(wing)), shown(0.8, 0.9)));
  fill(moved(bar(-0.45, -2.6, 0.9, 5.2, 0.45), place), thin(lit(colour(body)), shown(0.8, 0.9)));
}
