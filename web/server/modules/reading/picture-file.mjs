/** What the bytes of a picture from outside really are. What a site says about them does not count. */
import { whyNotDrawn, whyOfStatus } from '../mail/pictures.mjs';

/** Drawn as more than this, a small file can fill the memory of a computer. */
const MAX_PIXELS = 60_000_000;
const MIN_SIDE = 48;

/** @typedef {{ mimeType: string, extension: string, width: number, height: number, hasAlpha: boolean }} PictureFile   Sizes are 0 when they are not known */

const READERS = [
  { mimeType: 'image/png', extension: 'png', is: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), read: readPng },
  { mimeType: 'image/jpeg', extension: 'jpg', is: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff, read: readJpeg },
  { mimeType: 'image/gif', extension: 'gif', is: (b) => /^GIF8[79]a$/.test(b.toString('latin1', 0, 6)), read: (b) => ({ width: b.readUInt16LE(6), height: b.readUInt16LE(8), hasAlpha: false }) },
  { mimeType: 'image/webp', extension: 'webp', is: (b) => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP', read: readWebp },
  { mimeType: 'image/avif', extension: 'avif', is: (b) => b.toString('latin1', 4, 8) === 'ftyp' && /avi[fs]/.test(b.toString('latin1', 8, 32)), read: readAvif },
];

/** Null for everything that is not a real picture, is far too large, or is too small to be one. SVG is a program, so it is none. @param {Buffer} bytes @returns {PictureFile | null} */
export const describePicture = (bytes, { minSide = MIN_SIDE } = {}) => lookAt(bytes, minSide).file || null;

/** The same for a whole answer of a site, with the reason when there is no picture. The reasons are those of a mail. */
export function pictureOfAnswer({ status, body }) {
  const why = whyOfStatus(status);
  return why ? { why } : lookAt(body);
}

/** @returns {{ file?: PictureFile, why?: import('../mail/pictures.mjs').PictureFailure }} */
function lookAt(bytes, minSide = MIN_SIDE) {
  if (!bytes || bytes.length < 32) return { why: whyNotDrawn(bytes || Buffer.alloc(0)) };
  const reader = READERS.find(({ is }) => is(bytes));
  if (!reader) return { why: whyNotDrawn(bytes) };
  let size;
  try {
    size = reader.read(bytes);
  } catch {
    return { why: 'format' };
  }
  const { width, height, hasAlpha } = size;
  if (width * height > MAX_PIXELS) return { why: 'large' };
  if ((width && width < minSide) || (height && height < minSide)) return { why: 'dot' };
  return { file: { mimeType: reader.mimeType, extension: reader.extension, width, height, hasAlpha } };
}

function readPng(bytes) {
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), hasAlpha: [4, 6].includes(bytes[25]) || bytes.subarray(0, 2048).includes('tRNS') };
}

/** Walks the segments until the one with the size. */
function readJpeg(bytes) {
  let at = 2;
  while (at + 9 < bytes.length) {
    if (bytes[at] !== 0xff) break;
    const marker = bytes[at + 1];
    if (marker === 0xff) at += 1;
    else if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: bytes.readUInt16BE(at + 5), width: bytes.readUInt16BE(at + 7), hasAlpha: false };
    } else at += 2 + bytes.readUInt16BE(at + 2);
  }
  throw new Error('No size.');
}

function readWebp(bytes) {
  const kind = bytes.toString('latin1', 12, 16);
  if (kind === 'VP8X') return { width: 1 + bytes.readUIntLE(24, 3), height: 1 + bytes.readUIntLE(27, 3), hasAlpha: Boolean(bytes[20] & 0x10) };
  if (kind === 'VP8 ') return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff, hasAlpha: false };
  if (kind !== 'VP8L') throw new Error('Unknown kind.');
  const bits = bytes.readUInt32LE(21);
  return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff), hasAlpha: true };
}

function readAvif(bytes) {
  const at = bytes.subarray(0, 4096).indexOf('ispe');
  if (at === -1) throw new Error('No size.');
  return { width: bytes.readUInt32BE(at + 8), height: bytes.readUInt32BE(at + 12), hasAlpha: false };
}
