/** Numbers, colours and shapes for the drawing of the bonsai. The picture is 88 by 104 units. */
export const PI = Math.PI;
export const clamp = (value, low = 0, high = 1) => Math.min(high, Math.max(low, value));
export const bell = (value, centre, width) => Math.exp(-(((value - centre) / width) ** 2));
export const modulo = (value, by) => value - by * Math.floor(value / by);
export function smooth(from, to, value) {
  const t = clamp((value - from) / (to - from));
  return t * t * (3 - 2 * t);
}

const WORD = (1n << 64n) - 1n;
/** The same seed gives the same leaves, here and in the Mac app (SplitMix64). */
export function randomFrom(seed) {
  let state = BigInt.asUintN(64, seed);
  return () => {
    state = (state + 0x9e3779b97f4a7c15n) & WORD;
    let z = state;
    z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & WORD;
    z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & WORD;
    return Number((z ^ (z >> 31n)) >> 11n) / 2 ** 53;
  };
}
const hashes = new Map();
export function hash(number, salt) {
  const key = number * 4096 + salt;
  if (!hashes.has(key)) hashes.set(key, randomFrom(BigInt(number) * 0x2545f4914f6cdd1dn + BigInt(salt))());
  return hashes.get(key);
}

export const colour = (hex, a = 1) => ({ r: ((hex >> 16) & 255) / 255, g: ((hex >> 8) & 255) / 255, b: (hex & 255) / 255, a });
export function mix(from, to, part) {
  const t = clamp(part);
  return { r: from.r + (to.r - from.r) * t, g: from.g + (to.g - from.g) * t, b: from.b + (to.b - from.b) * t, a: from.a + (to.a - from.a) * t };
}
export const thin = (of, opacity) => ({ ...of, a: of.a * clamp(opacity) });
export const bright = (of, by) => (by >= 1 ? mix(of, colour(0xffffff, of.a), by - 1) : { r: of.r * by, g: of.g * by, b: of.b * by, a: of.a });
export function pale(of, part) {
  const grey = 0.3 * of.r + 0.59 * of.g + 0.11 * of.b;
  return mix(of, { r: grey, g: grey, b: grey, a: of.a }, part);
}
export const css = ({ r, g, b, a }) => `rgba(${[r, g, b].map((part) => Math.round(clamp(part) * 255)).join()},${a.toFixed(3)})`;

/** A point on a curve through four points. */
export function along([a, b, c, d], t) {
  const u = 1 - t;
  const parts = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
  return [0, 1].map((axis) => parts[0] * a[axis] + parts[1] * b[axis] + parts[2] * c[axis] + parts[3] * d[axis]);
}
/** A point on a curve from `a` to `c`, pulled by `b`. */
export const bent = (a, b, c, t) => [0, 1].map((axis) => (1 - t) ** 2 * a[axis] + 2 * (1 - t) * t * b[axis] + t * t * c[axis]);
export function turn(point, around, angle) {
  const [x, y] = [point[0] - around[0], point[1] - around[1]];
  return [around[0] + x * Math.cos(angle) - y * Math.sin(angle), around[1] + x * Math.sin(angle) + y * Math.cos(angle)];
}

export function addOval(path, x, y, width, height) {
  path.moveTo(x + width, y + height / 2);
  path.ellipse(x + width / 2, y + height / 2, Math.max(0, width / 2), Math.max(0, height / 2), 0, 0, PI * 2);
}
export function oval(x, y, width, height) {
  const path = new Path2D();
  addOval(path, x, y, width, height);
  return path;
}
export const addDot = (path, x, y, radius, height = radius) => addOval(path, x - radius, y - height, radius * 2, height * 2);
export const dot = (x, y, radius) => oval(x - radius, y - radius, radius * 2, radius * 2);
export function bar(x, y, width, height, radius) {
  const path = new Path2D();
  path.roundRect(x, y, width, height, radius);
  return path;
}
export function addStar(path, x, y, radius) {
  path.moveTo(x, y - radius);
  path.quadraticCurveTo(x, y, x + radius, y);
  path.quadraticCurveTo(x, y, x, y + radius);
  path.quadraticCurveTo(x, y, x - radius, y);
  path.quadraticCurveTo(x, y, x, y - radius);
  path.closePath();
}
export function leafShape() {
  const path = new Path2D();
  path.moveTo(-2, 0);
  path.quadraticCurveTo(0, -1.6, 2, 0);
  path.quadraticCurveTo(0, 1.6, -2, 0);
  path.closePath();
  return path;
}
export const matrix = (x, y, angle = 0, scale = 1) => new DOMMatrix().translate(x, y).rotate((angle * 180) / PI).scale(scale, scale);
export function moved(path, by) {
  const result = new Path2D();
  result.addPath(path, by);
  return result;
}

/** A trunk or branch along these points, from one width to the other. `shift` moves it to the side of the light. */
export function limb(points, startWidth, endWidth, shift = 0) {
  const left = [];
  const right = [];
  points.forEach(([x, y], index) => {
    const before = points[Math.max(0, index - 1)];
    const after = points[Math.min(points.length - 1, index + 1)];
    const length = Math.max(1e-4, Math.hypot(after[0] - before[0], after[1] - before[1]));
    const [nx, ny] = [-(after[1] - before[1]) / length, (after[0] - before[0]) / length];
    const t = index / (points.length - 1);
    const half = (startWidth + (endWidth - startWidth) * t) / 2;
    const [cx, cy] = [x + nx * shift * (1 - t), y + ny * shift * (1 - t)];
    left.push([cx + nx * half, cy + ny * half]);
    right.unshift([cx - nx * half, cy - ny * half]);
  });
  const path = new Path2D();
  [...left, ...right].forEach(([x, y], index) => (index ? path.lineTo(x, y) : path.moveTo(x, y)));
  path.closePath();
  return path;
}
