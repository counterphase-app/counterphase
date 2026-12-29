/** The tree itself: trunk, branches, and leaves in the colours of the season. */
import { FULL_GROWN, mapleLeaf } from './scene.js';
import { addDot, addOval, along, bell, bent, bright, clamp, colour, hash, limb, mix, pale, PI, randomFrom, thin, turn } from './shapes.js';

/** Places for leaves in a round of 1, always the same ones. */
const LEAVES = (() => {
  const next = randomFrom(0xb0a5a1n);
  const list = [];
  while (list.length < 240) {
    const [x, y] = [next() * 2 - 1, next() * 2 - 1];
    if (x * x + y * y <= 1) list.push({ x, y, size: next(), tone: Math.floor(next() * 3) });
  }
  return list;
})();
const blossomIn = (year) => 0.34 + 0.66 * bell(year, 0.27, 0.09);
/** A maple has fewer leaves in winter. */
const mapleCover = (year) => 1 - 0.24 * Math.max(bell(year, 0.03, 0.1), bell(year, 1, 0.08));

export function drawTree(scene) {
  const { plant, droop, growth, at } = scene;
  const trunk = plant.trunk.map((point) => [...point]);
  trunk[3] = turn(trunk[3], trunk[1], plant.lean * 0.16 * droop);
  trunk[2] = turn(trunk[2], trunk[1], plant.lean * 0.08 * droop);

  const pads = drawWood(scene, trunk);
  const top = along(trunk, 1);
  const size = 0.8 + (0.2 * growth) / FULL_GROWN;
  pads.unshift({ middle: at([top[0] + plant.lean * 2.4 * droop, top[1] - plant.crown[1] * 0.35 + 2.4 * droop]), width: plant.crown[0] * size * (1 - 0.06 * droop), height: plant.crown[1] * size * (1 - 0.22 * droop), index: 0 });
  if (scene.tree === 'juniper') drawNeedles(scene, pads);
  else drawLeaves(scene, pads);
  if (scene.tree !== 'cherry') drawBuds(scene, pads);
}

/** @returns {{ middle: number[], width: number, height: number, index: number }[]}   Where the leaves go */
function drawWood({ plant, growth, droop, scale, at, root, side, light, tree, fill, lit }, trunk) {
  const [bark, shine] = plant.bark.map((hex) => lit(colour(hex)));
  const pads = [];
  const wood = new Path2D();
  plant.branches.forEach((branch, index) => {
    if (branch.stage > growth) return;
    const grown = branch.stage === 0 ? 1 : Math.min(1, 0.58 + 0.42 * (growth - branch.stage));
    const start = along(trunk, branch.at);
    const end = [start[0] + (branch.tip[0] - start[0]) * grown, start[1] + (branch.tip[1] - start[1]) * grown];
    const sag = (branch.tip[0] >= start[0] ? 1 : -1) * 0.4 * droop;
    const tip = turn(end, start, sag);
    const middle = turn([(start[0] + end[0]) / 2, (start[1] + end[1]) / 2 - branch.bow * grown], start, sag * 0.65);
    wood.addPath(limb(Array.from({ length: 8 }, (_, step) => at(bent(start, middle, tip, step / 7))), branch.width * scale, 0.5 * scale));
    const full = branch.stage === 0 ? 1 : 0.72 + (0.28 * (grown - 0.58)) / 0.42;
    pads.push({ middle: at([tip[0], tip[1] - branch.padHeight * 0.35 + 2.8 * droop]), width: branch.padWidth * full * (1 - 0.08 * droop), height: branch.padHeight * full * (1 - 0.24 * droop), index: index + 1 });
  });
  const spine = Array.from({ length: 13 }, (_, step) => at(along(trunk, step / 12)));
  const [wide, narrow] = plant.girth.map((width) => width * scale);
  fill(wood, bark);
  fill(limb(spine, wide, narrow), bark);
  fill(limb(spine, wide * 0.36, narrow * 0.3, (side > 0 ? -1 : 1) * wide * 0.2), thin(shine, 0.55 + 0.35 * light.day));
  const roots = new Path2D();
  for (const way of [-1, 1]) {
    roots.moveTo(root[0] + way * wide * 0.2, root[1] - 3.5 * scale);
    roots.quadraticCurveTo(root[0] + way * wide * 0.55, root[1] + 0.2, root[0] + way * wide * 1.25, root[1] + 0.9);
    roots.lineTo(root[0], root[1] + 0.9);
    roots.closePath();
  }
  fill(roots, bark);
  if (tree === 'juniper') {
    const start = along(trunk, 0.52);
    fill(limb(Array.from({ length: 5 }, (_, step) => at([start[0] - 10.5 * (step / 4), start[1] - 8.5 * (step / 4) - 2.2 * Math.sin((PI * step) / 4)])), 1.7 * scale, 0.25), lit(colour(0xd9cfc0)));
  }
  return pads;
}

function drawNeedles({ scale, droop, side, light, fill, leaf }, pads) {
  const [under, body, top] = [new Path2D(), new Path2D(), new Path2D()];
  for (const { middle: [x, y], width, height } of pads) {
    const [rx, ry] = [width * scale, height * scale];
    addOval(under, x - rx * 0.92, y - ry * 0.05, rx * 1.84, ry * 1.1);
    for (let index = 0; index < 5; index += 1) {
      const t = index / 4;
      const arch = Math.sin(PI * t) * (1 - 0.35 * droop);
      const radius = ry * (0.62 + 0.34 * arch);
      const cx = x - rx * 0.66 + t * rx * 1.32;
      const cy = y - ry * 0.3 * arch + droop * 1.1 * Math.abs(t - 0.5);
      addDot(body, cx, cy, radius);
      const small = radius * 0.56;
      addOval(top, cx - small + side * radius * 0.42, cy - radius * 0.82, small * 2, small * 1.5);
    }
  }
  fill(under, leaf(colour(0x2b5741)));
  fill(body, leaf(colour(0x4a8160)));
  fill(top, thin(leaf(colour(0x8dbb80)), 0.35 + 0.6 * light.day));
}

function drawLeaves({ tree, year, droop, growth, scale, side, light, fill, lit, leaf }, pads) {
  const isCherry = tree === 'cherry';
  const filled = 0.8 + 0.2 * (growth >= FULL_GROWN ? 1 : growth - Math.floor(growth));
  const cover = (isCherry ? 1 : mapleCover(year)) * filled * (1 - 0.34 * droop);
  const bloom = isCherry ? blossomIn(year) * (1 - 0.5 * droop) : 0;
  const tones = [new Path2D(), new Path2D(), new Path2D()];
  const [petals, litPetals, hearts] = [new Path2D(), new Path2D(), new Path2D()];
  for (const { middle, width, height, index } of pads) {
    const count = Math.min(60, Math.round(width * height * 0.42 * cover));
    for (let n = 0; n < count; n += 1) {
      const one = LEAVES[(index * 29 + n) % LEAVES.length];
      const x = middle[0] + one.x * width * scale;
      const y = middle[1] + one.y * height * scale + droop * 0.8 * (one.y + 1);
      const radius = (1.45 + one.size * 1.25) * (0.9 + 0.1 * scale);
      const facing = one.x * side * 0.8 - one.y;
      if (isCherry && (n % 10) / 10 < bloom) {
        addDot(facing > 0.1 ? litPetals : petals, x, y, radius * 1.06);
        if (n % 3 === 0) addDot(hearts, x, y, 0.55);
      } else {
        const tone = facing > 0.45 ? 2 : facing < -0.45 || one.tone === 0 ? 0 : 1;
        addDot(tones[tone], x, y, radius, radius * 0.88);
      }
    }
  }
  const green = isCherry ? mix(colour(0x6b9a5c), colour(0xc7a651), 0.5 * bell(year, 0.82, 0.07)) : mapleLeaf(year);
  fill(tones[0], leaf(bright(green, 0.74)));
  fill(tones[1], leaf(green));
  fill(tones[2], thin(leaf(bright(green, 1.24)), 0.6 + 0.4 * light.day));
  if (!isCherry) return;
  fill(petals, lit(pale(mix(colour(0xf0a3bc), colour(0xb49786), 0.45 * droop), 0.3 * droop)));
  fill(litPetals, lit(pale(mix(colour(0xfbd5e1), colour(0xc8b09e), 0.42 * droop), 0.28 * droop)));
  fill(hearts, lit(mix(colour(0xd75f88), colour(0x8c6848), 0.45 * droop)));
}

/** New shoots in spring. */
function drawBuds({ tree, year, droop, scale, fill, lit }, pads) {
  const spring = bell(year, 0.27, 0.07) * (1 - 0.7 * droop);
  if (spring <= 0.08) return;
  const path = new Path2D();
  for (const { middle, width, height, index } of pads) {
    for (let n = 0; n < 2; n += 1) {
      const chance = hash(index * 2 + n, 0xb0d);
      addDot(path, clamp(middle[0] + (chance * 2 - 1) * width * scale * 0.7, 3, 85), clamp(middle[1] - height * scale * (0.55 + 0.25 * hash(index * 2 + n, 0xb0e)), 3, 90), tree === 'juniper' ? 0.95 : 0.85 + 0.25 * chance);
    }
  }
  fill(path, thin(lit(colour(tree === 'juniper' ? 0xc9e39a : 0xe07f86)), 0.85 * spring));
}
