/** What every part of the picture needs: the plant, the light of the hour, the colours of the season, and the pen. */
import { along, bell, bright, clamp, colour, css, mix, pale, PI, smooth } from './shapes.js';

/** Each branch: where it leaves the trunk, its tip, its bow, its width, the stage it comes at, and the size of its leaves. */
const branch = ([at, x, y, bow, width, stage, padWidth, padHeight]) => ({ at, tip: [x, y], bow, width, stage, padWidth, padHeight });
const PLANTS = {
  juniper: {
    trunk: [[0, 0], [-11, -17], [13, -30], [1, -50]], girth: [7.4, 2], crown: [12.5, 6.4], lean: 1, offset: -1, bark: [0x6c4b3a, 0x94705a],
    branches: [[0.46, 21, -29, 3.5, 2.6, 0, 11.5, 5.6], [0.62, -17, -40, 3, 2.2, 1, 10.5, 5.2], [0.3, -23, -19, 3.5, 2.4, 2, 10.5, 5.2], [0.78, 16, -45, 2, 1.8, 3, 8.5, 4.6], [0.86, -9, -53, 1.5, 1.5, 4, 7.5, 4.2], [0.24, 27, -15, 3, 2, 5, 9.5, 4.8], [0.94, 9, -58, 1, 1.3, 6, 7, 4]].map(branch),
  },
  maple: {
    trunk: [[0, 0], [6, -13], [-7, -25], [-1, -39]], girth: [6.2, 2], crown: [13, 9.5], lean: -1, offset: 0, bark: [0x776257, 0xa08b7c],
    branches: [[0.55, 15, -37, 2.5, 2.2, 0, 11.5, 8.5], [0.62, -16, -39, 2.5, 2.2, 1, 11.5, 8.5], [0.38, 22, -25, 3, 2, 2, 9.5, 6.8], [0.42, -23, -26, 3, 2, 3, 9.5, 6.8], [0.82, 10, -53, 1.5, 1.5, 4, 9.5, 7.5], [0.84, -12, -54, 1.5, 1.5, 5, 9.5, 7.5], [0.96, -1, -60, 0.5, 1.2, 6, 10, 6.5]].map(branch),
  },
  cherry: {
    trunk: [[0, 0], [-9, -11], [-11, -27], [4, -42]], girth: [5.6, 1.7], crown: [11.5, 7.5], lean: 1, offset: -3, bark: [0x4b3737, 0x735856],
    branches: [[0.7, 23, -33, 4.5, 1.9, 0, 10.5, 6.6], [0.58, -19, -36, 2.5, 1.9, 1, 10.5, 6.6], [0.48, 28, -16, 7, 1.7, 2, 8.5, 6.4], [0.34, -22, -21, 3, 1.7, 3, 8.5, 5.8], [0.86, -8, -52, 1.5, 1.3, 4, 8.5, 6.4], [0.9, 17, -49, 1.5, 1.3, 5, 8.5, 5.8], [0.97, 3, -57, 0.5, 1.1, 6, 8.5, 5.6]].map(branch),
  },
};
/** Where the plant stands in the pot. */
export const SOIL = [44, 79.5];
export const FULL_GROWN = 6;

/** The light of an hour: where the sun is (-1 in the east, 1 in the west), how much day it is, and how warm. */
export function lightAt(hour) {
  const day = smooth(5.5, 7.5, hour) * (1 - smooth(18.5, 21, hour));
  return { sun: clamp((hour - 13) / 7, -1, 1), day, warmth: Math.max(bell(hour, 7, 1.6), bell(hour, 19, 1.9)) * (0.35 + 0.65 * day) };
}

const MAPLE_YEAR = [[0, 0xa04a3c], [0.17, 0xb0584a], [0.23, 0x9dbf57], [0.4, 0x6fa451], [0.7, 0x669a4c], [0.77, 0xe39a3b], [0.86, 0xd9532f], [0.93, 0xc2402f], [1, 0xa04a3c]];
export function mapleLeaf(year) {
  const index = MAPLE_YEAR.findIndex(([from]) => from >= year);
  if (index < 1) return colour(MAPLE_YEAR[0][1]);
  const [[from, before], [to, after]] = [MAPLE_YEAR[index - 1], MAPLE_YEAR[index]];
  return mix(colour(before), colour(after), (year - from) / (to - from));
}

/**
 * @typedef {Object} Look
 * @property {'maple' | 'juniper' | 'cherry'} tree
 * @property {number} growth   0 to 6 @property {number} droop  0 to 1 @property {number} wet  Of the soil, 0 to 1
 * @property {ReturnType<typeof lightAt>} light @property {number} year  0 to 1 @property {boolean} isDark
 * @property {'clear' | 'cloudy' | 'mist' | 'drizzle' | 'rain' | 'snow' | null} sky @property {number} wind
 * @property {number | null} pour   How far the watering is, 0 to 1 @property {boolean} hasGrown  With this drink
 * @property {number | null} time   In seconds, or null when nothing may move
 * @property {{ kind: string, seed: number, time: number } | null} air
 */

/** @param {CanvasRenderingContext2D} pen @param {Look} look */
export function createScene(pen, look) {
  const { tree, growth, light, isDark, pour, droop, year } = look;
  const plant = PLANTS[tree];
  const night = 1 - light.day;
  let scale = 0.72 + (0.28 * growth) / FULL_GROWN;
  if (pour !== null) scale *= 1 + (look.hasGrown ? 0.065 : 0.048) * Math.sin(PI * clamp((pour - 0.25) / 0.65));
  const root = [SOIL[0] + plant.offset, SOIL[1]];
  const at = ([x, y]) => [root[0] + x * scale, root[1] + y * scale];

  const lit = (of) => {
    const warm = mix(of, colour(0xffb25a, of.a), 0.16 * light.warmth);
    const shaded = bright(mix(warm, colour(0x55628f, of.a), 0.3 * night), 1 - 0.2 * night);
    return isDark ? bright(pale(shaded, 0.06), 1.1) : shaded;
  };
  const leaf = (of) => lit(pale(mix(mix(of, colour(0xc4ae58), 0.32 * Math.min(1, droop * 1.4)), colour(0x8c683b), 0.44 * Math.max(0, (droop - 0.35) / 0.65)), 0.28 * droop));

  return {
    ...look, plant, night, scale, root, at, lit, leaf,
    /** Leaves that lie on the ground or fly. */
    ownLeaf: () => (tree === 'cherry' ? lit(colour(0xf6b9cc)) : leaf(tree === 'maple' ? mapleLeaf(year) : colour(0x8dbb80))),
    side: light.sun * (light.day < 0.5 ? 0.4 : 1),
    snow: lit(colour(isDark ? 0xf2f6fa : 0xe9eff6)),
    water: colour(isDark ? 0xa9cdee : 0x6f9cc4),
    fill(path, of) {
      pen.fillStyle = css(of);
      pen.fill(path);
    },
    stroke(path, of, width) {
      pen.strokeStyle = css(of);
      pen.lineWidth = width;
      pen.lineCap = 'round';
      pen.stroke(path);
    },
    pen,
    /** Where something can sit. The first is the crown. */
    perches() {
      const top = along(plant.trunk, 1);
      const open = plant.branches.filter(({ stage }) => stage === 0 || stage + 1 <= growth);
      return [at([top[0], top[1] - plant.crown[1] * 0.5]), ...open.map(({ tip, padHeight }) => at([tip[0], tip[1] - padHeight * 0.6]))];
    },
  };
}
