/** A drink: the can tips, drops fall, rings in the pot, and a few stars when it is done. */
import { potTop } from './backdrop.js';
import { addDot, addStar, bar, clamp, colour, leafShape, matrix, moved, PI, thin } from './shapes.js';

export function drawWatering(scene) {
  if (scene.pour === null) return;
  const part = clamp(scene.pour);
  drawRings(scene, part);
  const shown = Math.min(1, part / 0.1) * clamp((0.9 - part) / 0.16);
  const tip = -0.62 * clamp((part - 0.06) / 0.16) * clamp((0.78 - part) / 0.14);
  const place = matrix(70, 13 - 3 * (1 - Math.min(1, part / 0.12)), tip);
  if (shown > 0.01) drawCan(scene, place, shown);
  drawDrops(scene, new DOMPoint(-14, -5.5).matrixTransform(place), part);
  drawJoy(scene, part);
}

function drawRings({ tree, root, stroke }, part) {
  const { top, half } = potTop(tree);
  const rings = new Path2D();
  let strength = 0;
  for (let n = 0; n < 3; n += 1) {
    const own = (part - 0.42 - n * 0.12) / 0.4;
    if (own <= 0 || own >= 1) continue;
    const radius = Math.min(half - 2.5, 3 + 9.5 * own);
    addDot(rings, root[0], top - 1.6, radius, radius * 0.16);
    strength = Math.max(strength, (1 - own) * (1 - 0.25 * n));
  }
  if (strength) stroke(rings, colour(0xbfe3fa, strength * 0.9), 0.6);
}

function drawCan({ isDark, lit, fill, stroke }, place, shown) {
  const tin = thin(lit(colour(isDark ? 0x9db4c4 : 0x7f9bae)), shown);
  const can = new Path2D();
  can.roundRect(-6, -5, 12, 10, 2);
  can.moveTo(-5.5, 2.5);
  can.lineTo(-14, -4.6);
  can.lineTo(-12.6, -6);
  can.lineTo(-5.5, -1);
  can.closePath();
  addDot(can, -13.9, -5.5, 2.1);
  fill(moved(can, place), tin);
  const handle = new Path2D();
  handle.moveTo(5.5, -3.2);
  handle.quadraticCurveTo(11.5, 0, 5.5, 3.4);
  stroke(moved(handle, place), tin, 1.5);
  fill(moved(bar(-4.2, -3.6, 2, 6.4, 1), place), colour(0xffffff, 0.25 * shown));
}

function drawDrops({ root, isDark, fill }, spout, part) {
  const path = new Path2D();
  for (let n = 0; n < 7; n += 1) {
    const own = (part - 0.2 - n * 0.055) / 0.26;
    if (own <= 0 || own >= 1) continue;
    const x = spout.x + (root[0] + ((n % 3) - 1) * 3.2 - spout.x) * own;
    const y = spout.y + (78 - spout.y) * own * own;
    addDot(path, x, y, 1.15);
    path.moveTo(x - 0.95, y - 0.6);
    path.lineTo(x + 0.45, y - 3.4 - 2 * own);
    path.lineTo(x + 0.95, y - 0.6);
    path.closePath();
  }
  fill(path, colour(isDark ? 0x8ccbf4 : 0x5fb2e6, 0.9));
}

function drawJoy({ at, hasGrown, perches, fill, leaf }, part) {
  const glow = Math.sin(PI * clamp((part - 0.5) / 0.46));
  if (glow > 0.02) {
    const stars = new Path2D();
    [[-15, -46], [16, -52], [5, -30], ...(hasGrown ? [[-8, -56], [12, -22]] : [])].forEach((place, index) => {
      const [x, y] = at(place);
      addStar(stars, clamp(x, 6, 82), clamp(y, 6, 88), (hasGrown ? 2.9 : 2.6) - (index % 3) * 0.45);
    });
    fill(stars, colour(hasGrown ? 0xd8f29b : 0xffe9a8, glow));
  }
  const own = (part - 0.62) / 0.36;
  if (own <= 0 || own >= 1) return;
  const [x, y] = perches()[0];
  const leaves = new Path2D();
  for (const way of [-1, 1]) leaves.addPath(leafShape(), matrix(clamp(x + way * (3 + 3 * own), 4, 84), clamp(y - 4 - 6 * own, 4, 86), way * (0.7 + 0.5 * own), 0.8));
  fill(leaves, thin(leaf(colour(0x8cc46a)), Math.sin(PI * own) * 0.85));
}
