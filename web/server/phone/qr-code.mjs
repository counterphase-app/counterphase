/**
 * A QR code for a short text, drawn here so that a pairing link never leaves this computer.
 * Byte mode, error correction level L, versions 1 to 20 (up to 858 bytes). ISO/IEC 18004.
 */
const ECC_PER_BLOCK = [7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28];
const BLOCKS = [1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8];

// ---- Reed-Solomon over GF(256) ----

const EXP = new Uint8Array(510);
const LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i += 1) {
  EXP[i] = x;
  EXP[i + 255] = x;
  LOG[x] = i;
  x = (x << 1) ^ (x & 0x80 ? 0x11d : 0);
}
const multiply = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

function errorCorrection(data, count) {
  let generator = [1];
  for (let i = 0; i < count; i += 1) {
    const next = [...generator, 0];
    generator.forEach((value, j) => { next[j + 1] ^= multiply(value, EXP[i]); });
    generator = next;
  }
  const rest = [...data, ...new Array(count).fill(0)];
  for (let i = 0; i < data.length; i += 1) {
    const factor = rest[i];
    if (factor) generator.forEach((value, j) => { rest[i + j] ^= multiply(value, factor); });
  }
  return rest.slice(data.length);
}

// ---- Layout ----

function alignmentCentres(version) {
  if (version === 1) return [];
  const count = Math.floor(version / 7) + 2;
  const size = version * 4 + 17;
  const step = Math.floor((version * 8 + count * 3 + 5) / (count * 4 - 4)) * 2;
  return [6, ...Array.from({ length: count - 1 }, (_, i) => size - 7 - i * step).reverse()];
}

/** All codewords that fit, data and error correction together. */
function totalCodewords(version) {
  let bits = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const count = Math.floor(version / 7) + 2;
    bits -= (25 * count - 10) * count - 55;
    if (version >= 7) bits -= 36;
  }
  return Math.floor(bits / 8);
}

function codewords(bytes, version) {
  const ecc = ECC_PER_BLOCK[version - 1];
  const blockCount = BLOCKS[version - 1];
  const capacity = totalCodewords(version) - ecc * blockCount;
  const bits = `0100${bytes.length.toString(2).padStart(version < 10 ? 8 : 16, '0')}${[...bytes].map((b) => b.toString(2).padStart(8, '0')).join('')}`;
  const filled = bits + '0'.repeat(Math.min(4, capacity * 8 - bits.length));
  const data = filled.padEnd(Math.ceil(filled.length / 8) * 8, '0').match(/.{8}/g).map((byte) => Number.parseInt(byte, 2));
  for (let pad = 0xec; data.length < capacity; pad ^= 0xec ^ 0x11) data.push(pad);

  // The last blocks are one byte longer when the data does not divide evenly. Blocks are then interleaved.
  const short = Math.floor(capacity / blockCount);
  const firstLong = blockCount - (capacity % blockCount);
  let offset = 0;
  const blocks = Array.from({ length: blockCount }, (_, i) => {
    const block = data.slice(offset, (offset += short + (i >= firstLong ? 1 : 0)));
    return { block, check: errorCorrection(block, ecc) };
  });
  const result = [];
  for (let i = 0; i <= short; i += 1) for (const { block } of blocks) if (i < block.length) result.push(block[i]);
  for (let i = 0; i < ecc; i += 1) for (const { check } of blocks) result.push(check[i]);
  return result;
}

const MASKS = [
  (x, y) => (x + y) % 2 === 0,
  (x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

/** `value` followed by its remainder after division by `polynomial`, which has `length` check bits. */
function withCheckBits(value, polynomial, length) {
  let rest = value;
  for (let i = 0; i < length; i += 1) rest = (rest << 1) ^ ((rest >>> (length - 1)) * polynomial);
  return (value << length) | rest;
}

/** Lower is easier to scan: long runs, solid squares, finder-like stripes and a colour imbalance count against a mask. */
function penalty(grid) {
  const size = grid.length;
  const columns = grid[0].map((_, x) => grid.map((row) => row[x]));
  let score = 0;
  for (const line of [...grid, ...columns].map((cells) => cells.map(Number).join(''))) {
    for (const run of line.match(/0{5,}|1{5,}/g) || []) score += run.length - 2;
    score += 40 * (line.match(/(?=00001011101|10111010000)/g) || []).length;
  }
  let dark = 0;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      dark += Number(grid[y][x]);
      if (x && y && grid[y][x] === grid[y - 1][x] && grid[y][x] === grid[y][x - 1] && grid[y][x] === grid[y - 1][x - 1]) score += 3;
    }
  }
  return score + 10 * Math.floor(Math.abs((dark * 20) / (size * size) - 10));
}

/**
 * @param {string | Buffer | Uint8Array} input  A string is encoded as UTF-8; a Buffer or Uint8Array is used as the exact bytes.
 * @returns {boolean[][]} rows of modules, true is dark, without the quiet zone of four modules that a reader needs
 */
export function qrCode(input) {
  const bytes = (Buffer.isBuffer(input) || input instanceof Uint8Array) ? Buffer.from(input) : Buffer.from(String(input), 'utf8');
  const version = ECC_PER_BLOCK.findIndex((ecc, i) =>
    Math.floor((4 + (i + 1 < 10 ? 8 : 16) + bytes.length * 8 + 7) / 8) <= totalCodewords(i + 1) - ecc * BLOCKS[i]) + 1;
  if (!version) throw new Error('Too long for a QR code.');

  const size = version * 4 + 17;
  const grid = Array.from({ length: size }, () => new Array(size).fill(false));
  const fixed = Array.from({ length: size }, () => new Array(size).fill(false));
  const set = (x, y, dark) => { grid[y][x] = Boolean(dark); fixed[y][x] = true; };

  for (let i = 0; i < size; i += 1) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
    for (let dy = -4; dy <= 4; dy += 1) {
      for (let dx = -4; dx <= 4; dx += 1) {
        const x = cx + dx; const y = cy + dy;
        if (x >= 0 && y >= 0 && x < size && y < size) set(x, y, ![2, 4].includes(Math.max(Math.abs(dx), Math.abs(dy))));
      }
    }
  }
  const centres = alignmentCentres(version);
  for (const cy of centres) {
    for (const cx of centres) {
      if ((cx === 6 && cy === 6) || (cx === 6 && cy === size - 7) || (cx === size - 7 && cy === 6)) continue;
      for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }
  }
  if (version >= 7) {
    const bits = withCheckBits(version, 0x1f25, 12);
    for (let i = 0; i < 18; i += 1) {
      const a = size - 11 + (i % 3); const b = Math.floor(i / 3);
      set(a, b, (bits >>> i) & 1);
      set(b, a, (bits >>> i) & 1);
    }
  }
  const drawFormat = (mask) => {
    const bits = withCheckBits((1 << 3) | mask, 0x537, 10) ^ 0x5412;       // 01 is level L
    const bit = (i) => (bits >>> i) & 1;
    for (let i = 0; i <= 5; i += 1) set(8, i, bit(i));
    set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
    for (let i = 9; i < 15; i += 1) set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i += 1) set(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i += 1) set(8, size - 15 + i, bit(i));
    set(8, size - 8, true);
  };
  drawFormat(0);

  // Data runs in two-module columns from the bottom right, up and down in turn, around everything fixed.
  const stream = codewords(bytes, version).flatMap((byte) => Array.from({ length: 8 }, (_, i) => Boolean((byte >>> (7 - i)) & 1)));
  let next = 0;
  for (let right = size - 1, up = true; right >= 1; right -= 2, up = !up) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step += 1) {
      const y = up ? size - 1 - step : step;
      for (const x of [right, right - 1]) if (!fixed[y][x]) grid[y][x] = stream[next++] ?? false;
    }
  }

  let best = null;
  for (let mask = 0; mask < MASKS.length; mask += 1) {
    drawFormat(mask);
    const masked = grid.map((row, y) => row.map((dark, x) => (fixed[y][x] ? dark : dark !== MASKS[mask](x, y))));
    const score = penalty(masked);
    if (!best || score < best.score) best = { score, masked };
  }
  return best.masked;
}

/** For a terminal: two rows of modules per line, light on dark blocks so that it scans on any colour theme. */
export function qrForTerminal(rows) {
  const size = rows.length;
  const dark = (x, y) => Boolean(rows[y]?.[x]);
  const lines = [];
  for (let y = -4; y < size + 4; y += 2) {
    let line = '';
    for (let x = -4; x < size + 4; x += 1) line += [' ', '▄', '▀', '█'][(dark(x, y) ? 0 : 2) + (dark(x, y + 1) ? 0 : 1)];
    lines.push(`\x1b[97;40m${line}\x1b[0m`);
  }
  return lines.join('\n');
}
