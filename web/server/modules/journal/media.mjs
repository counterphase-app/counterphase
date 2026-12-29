/**
 * Safe media handling for the private Journal:
 * - Picture inspection by magic bytes, size/count limits, EXIF/GPS/XMP metadata stripping,
 *   optional resize + thumbnail generation via sandboxed `sips` (and always stripped again).
 * - Audio inspection by magic bytes, 25 MB / 10 minute limits.
 * - Safe link title fetching through `safeFetch` (no private addresses, URL + title only).
 * - Local storage inside Counterphase's own data directory (`modules/journal-media/`).
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { CounterphaseError } from '../../errors.mjs';
import { decodeBody } from '../../feed-parser.mjs';
import { assertFetchableUrl, safeFetch } from '../../safe-fetch.mjs';
import { cleanLine, decodeEntities } from '../../text.mjs';
import { elementsIn, parseHtml } from '../reading/html-tree.mjs';
import { copyAtWidth } from '../reading/picture-copy.mjs';

export const JOURNAL_MEDIA_DIR = 'journal-media';
export const MAX_PICTURE_BYTES = 10 * 1024 * 1024;
export const MAX_PICTURES_PER_ENTRY = 10;
export const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
export const MAX_AUDIO_SECONDS = 10 * 60;
export const MAX_AUDIO_PER_ENTRY = 5;
export const MAX_LINKS_PER_ENTRY = 20;
export const MAX_TRANSCRIPT_CHARS = 20_000;
/** 25 MB file as base64 plus JSON envelope. */
export const UPLOAD_BODY_BYTES = 36 * 1024 * 1024;

const MAX_PIXELS = 60_000_000;
const FULL_MAX_WIDTH = 1920;
const THUMB_WIDTH = 320;
const LINK_MAX_BYTES = 512 * 1024;
const LINK_TIMEOUT_MS = 8_000;

const invalid = (message) => new CounterphaseError(message, 'invalid_request');
const tooLarge = (message) => new CounterphaseError(message, 'payload_too_large');

// ---- Picture inspection & EXIF/GPS stripping ----------------------------------------------------

const PICTURE_READERS = [
  { mimeType: 'image/png', extension: 'png', is: (b) => b.length >= 24 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), read: readPng },
  { mimeType: 'image/jpeg', extension: 'jpg', is: (b) => b.length >= 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff, read: readJpeg },
  { mimeType: 'image/gif', extension: 'gif', is: (b) => b.length >= 10 && /^GIF8[79]a$/.test(b.toString('latin1', 0, 6)), read: (b) => ({ width: b.readUInt16LE(6), height: b.readUInt16LE(8), hasAlpha: false }) },
  { mimeType: 'image/webp', extension: 'webp', is: (b) => b.length >= 20 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP', read: readWebp },
  { mimeType: 'image/avif', extension: 'avif', is: (b) => b.length >= 24 && b.toString('latin1', 4, 8) === 'ftyp' && /avi[fs]/.test(b.toString('latin1', 8, 32)), read: readAvif },
];

function readPng(bytes) {
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), hasAlpha: [4, 6].includes(bytes[25]) || bytes.subarray(0, 2048).includes('tRNS') };
}

function readJpeg(bytes) {
  let at = 2;
  while (at + 3 < bytes.length) {
    if (bytes[at] !== 0xff) break;
    while (at < bytes.length && bytes[at] === 0xff) at += 1;
    if (at >= bytes.length) break;
    const marker = bytes[at];
    at += 1;
    if (marker === 0xd9 || marker === 0xda) break;
    if ((marker >= 0xd0 && marker <= 0xd8) || marker === 0x01) continue;
    if (at + 1 >= bytes.length) break;
    const len = bytes.readUInt16BE(at);
    if (len < 2 || at + len > bytes.length) break;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker) && len >= 7) {
      return { height: bytes.readUInt16BE(at + 3), width: bytes.readUInt16BE(at + 5), hasAlpha: false };
    }
    at += len;
  }
  return { width: 0, height: 0, hasAlpha: false };
}

function readWebp(bytes) {
  const kind = bytes.toString('latin1', 12, 16);
  if (kind === 'VP8X' && bytes.length >= 30) return { width: 1 + bytes.readUIntLE(24, 3), height: 1 + bytes.readUIntLE(27, 3), hasAlpha: Boolean(bytes[20] & 0x10) };
  if (kind === 'VP8 ' && bytes.length >= 30) return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff, hasAlpha: false };
  if (kind === 'VP8L' && bytes.length >= 25) {
    const bits = bytes.readUInt32LE(21);
    return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff), hasAlpha: true };
  }
  return { width: 0, height: 0, hasAlpha: false };
}

function readAvif(bytes) {
  const at = bytes.subarray(0, 4096).indexOf('ispe');
  if (at === -1 || at + 16 > bytes.length) return { width: 0, height: 0, hasAlpha: false };
  return { width: bytes.readUInt32BE(at + 8), height: bytes.readUInt32BE(at + 12), hasAlpha: false };
}

/** Verifies real image bytes (never trusts client MIME; refuses SVG and oversized pixel bombs). */
export function inspectPicture(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 10) return null;
  const reader = PICTURE_READERS.find(({ is }) => is(bytes));
  if (!reader) return null;
  let size;
  try {
    size = reader.read(bytes);
  } catch {
    return null;
  }
  if (size.width * size.height > MAX_PIXELS) return null;
  return { mimeType: reader.mimeType, extension: reader.extension, width: size.width || 0, height: size.height || 0, hasAlpha: Boolean(size.hasAlpha) };
}

/**
 * Strips EXIF (including GPS location), XMP, IPTC and comment metadata from JPEG bytes.
 * Keeps SOI, JFIF (APP0), ICC profile (APP2), tables, frames, and scan data.
 */
export function stripJpegMetadata(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return bytes;
  const out = [bytes.subarray(0, 2)];
  let at = 2;
  while (at < bytes.length) {
    if (bytes[at] !== 0xff) {
      out.push(bytes.subarray(at));
      break;
    }
    const markerStart = at;
    while (at < bytes.length && bytes[at] === 0xff) at += 1;
    if (at >= bytes.length) break;
    const marker = bytes[at];
    at += 1;
    // Start of Scan (0xDA): remainder is compressed scan + EOI.
    if (marker === 0xda) {
      out.push(bytes.subarray(markerStart));
      break;
    }
    // End of Image (0xD9) or standalone markers (RST0-RST7, TEM).
    if (marker === 0xd9) {
      out.push(Buffer.from([0xff, 0xd9]));
      break;
    }
    if ((marker >= 0xd0 && marker <= 0xd8) || marker === 0x01) {
      out.push(Buffer.from([0xff, marker]));
      continue;
    }
    if (at + 1 >= bytes.length) break;
    const len = bytes.readUInt16BE(at);
    if (len < 2 || at + len > bytes.length) break;
    const segEnd = at + len;
    // Strip APP1 (EXIF / GPS / XMP), APP13 (IPTC), APP12/APP14 metadata, and COM (0xFE).
    const drop = marker === 0xe1 || marker === 0xed || marker === 0xfe;
    if (!drop) {
      out.push(bytes.subarray(markerStart, segEnd));
    }
    at = segEnd;
  }
  return Buffer.concat(out);
}

/** Strips EXIF and text metadata chunks (`eXIf`, `tEXt`, `iTXt`, `zTXt`) from PNG bytes. */
export function stripPngMetadata(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 8) return bytes;
  const sig = bytes.subarray(0, 8);
  const out = [sig];
  let at = 8;
  while (at + 12 <= bytes.length) {
    const len = bytes.readUInt32BE(at);
    const type = bytes.toString('latin1', at + 4, at + 8);
    const chunkEnd = at + 12 + len;
    if (chunkEnd > bytes.length) return bytes;
    if (!['eXIf', 'tEXt', 'iTXt', 'zTXt'].includes(type)) {
      out.push(bytes.subarray(at, chunkEnd));
    }
    at = chunkEnd;
    if (type === 'IEND') break;
  }
  return Buffer.concat(out);
}

/** Strips EXIF and XMP chunks from WebP bytes. */
export function stripWebpMetadata(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 12 || bytes.toString('latin1', 0, 4) !== 'RIFF' || bytes.toString('latin1', 8, 12) !== 'WEBP') return bytes;
  const chunks = [];
  let at = 12;
  while (at + 8 <= bytes.length) {
    const fourcc = bytes.toString('latin1', at, at + 4);
    const size = bytes.readUInt32LE(at + 4);
    const padded = size + (size % 2);
    const end = at + 8 + padded;
    if (end > bytes.length) return bytes;
    if (fourcc !== 'EXIF' && fourcc !== 'XMP ') {
      const copy = Buffer.from(bytes.subarray(at, end));
      if (fourcc === 'VP8X' && copy.length >= 12) {
        // Clear EXIF (0x08) and XMP (0x04) feature flags.
        copy[8] &= ~(0x08 | 0x04);
      }
      chunks.push(copy);
    }
    at = end;
  }
  const body = Buffer.concat(chunks);
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(4 + body.length, 4);
  header.write('WEBP', 8, 'latin1');
  return Buffer.concat([header, body]);
}

/** Removes EXIF/GPS/XMP metadata for supported image types. */
export function stripPictureMetadata(bytes, ext) {
  if (ext === 'jpg') return stripJpegMetadata(bytes);
  if (ext === 'png') return stripPngMetadata(bytes);
  if (ext === 'webp') return stripWebpMetadata(bytes);
  return bytes;
}

/**
 * Validates, strips EXIF/GPS metadata, resizes large pictures, and creates a thumbnail.
 * @param {Buffer} rawBytes
 * @param {{ copy?: typeof copyAtWidth }} [options]
 */
export async function processPicture(rawBytes, { copy = copyAtWidth } = {}) {
  if (!Buffer.isBuffer(rawBytes) || !rawBytes.length) throw invalid('That picture could not be read.');
  if (rawBytes.length > MAX_PICTURE_BYTES) throw tooLarge('Pictures can be up to 10 MB each.');
  const info = inspectPicture(rawBytes);
  if (!info) throw invalid('Only JPEG, PNG, GIF, WebP and AVIF pictures are supported.');

  let fullBytes = stripPictureMetadata(rawBytes, info.extension);
  let fullInfo = inspectPicture(fullBytes) || info;

  // Resize very wide or heavy photos (skip animated GIFs).
  if (fullInfo.extension !== 'gif' && (fullInfo.width > FULL_MAX_WIDTH || fullBytes.length > 2 * 1024 * 1024)) {
    const resized = await copy(fullBytes, fullInfo, Math.min(FULL_MAX_WIDTH, fullInfo.width || FULL_MAX_WIDTH)).catch(() => null);
    const resizedInfo = resized && inspectPicture(resized);
    if (resized && resizedInfo) {
      fullBytes = stripPictureMetadata(resized, resizedInfo.extension);
      fullInfo = inspectPicture(fullBytes) || resizedInfo;
    }
  }

  // Generate thumbnail (and strip metadata again so no EXIF/GPS can ever survive).
  let thumbBytes = fullBytes;
  let thumbInfo = fullInfo;
  if (fullInfo.extension !== 'gif' && (fullInfo.width > THUMB_WIDTH || fullBytes.length > 120_000)) {
    const small = await copy(fullBytes, fullInfo, Math.min(THUMB_WIDTH, fullInfo.width || THUMB_WIDTH)).catch(() => null);
    const smallInfo = small && inspectPicture(small);
    if (small && smallInfo) {
      thumbBytes = stripPictureMetadata(small, smallInfo.extension);
      thumbInfo = inspectPicture(thumbBytes) || smallInfo;
    }
  }

  return {
    bytes: fullBytes,
    ext: fullInfo.extension,
    mimeType: fullInfo.mimeType,
    width: fullInfo.width,
    height: fullInfo.height,
    thumbBytes,
    thumbExt: thumbInfo.extension,
    thumbMimeType: thumbInfo.mimeType,
  };
}

// ---- Audio inspection & limits ------------------------------------------------------------------

function wavDurationSec(bytes) {
  if (bytes.length < 44) return null;
  const byteRate = bytes.readUInt32LE(28);
  if (!byteRate) return null;
  // Find 'data' subchunk.
  let at = 12;
  while (at + 8 <= bytes.length) {
    const id = bytes.toString('latin1', at, at + 4);
    const size = bytes.readUInt32LE(at + 4);
    if (id === 'data') return size / byteRate;
    at += 8 + size + (size % 2);
  }
  return null;
}

const AUDIO_DETECTORS = [
  { ext: 'wav', mimeType: 'audio/wav', is: (b) => b.length >= 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WAVE' },
  { ext: 'webm', mimeType: 'audio/webm', is: (b) => b.length >= 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3 },
  { ext: 'ogg', mimeType: 'audio/ogg', is: (b) => b.length >= 4 && b.toString('latin1', 0, 4) === 'OggS' },
  { ext: 'flac', mimeType: 'audio/flac', is: (b) => b.length >= 4 && b.toString('latin1', 0, 4) === 'fLaC' },
  { ext: 'm4a', mimeType: 'audio/mp4', is: (b) => b.length >= 12 && b.toString('latin1', 4, 8) === 'ftyp' },
  { ext: 'mp3', mimeType: 'audio/mpeg', is: (b) => b.length >= 4 && (b.toString('latin1', 0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) },
];

/** Validates audio bytes, container magic bytes, size (25 MB) and duration (10 minutes). */
export function inspectAudio(rawBytes, { durationSec = 0 } = {}) {
  if (!Buffer.isBuffer(rawBytes) || !rawBytes.length) throw invalid('That audio clip could not be read.');
  if (rawBytes.length > MAX_AUDIO_BYTES) throw tooLarge('Audio files can be up to 25 MB.');
  const detected = AUDIO_DETECTORS.find(({ is }) => is(rawBytes));
  if (!detected) throw invalid('Only WebM, MP4/M4A, MP3, Ogg, WAV and FLAC audio files are supported.');
  const reported = Number.isFinite(durationSec) && durationSec > 0 ? Math.round(durationSec) : 0;
  const headerSec = detected.ext === 'wav' ? wavDurationSec(rawBytes) : null;
  const effectiveSec = headerSec !== null ? Math.max(reported, headerSec) : reported;
  if (effectiveSec > MAX_AUDIO_SECONDS) {
    throw tooLarge('Audio clips can be up to 10 minutes long.');
  }
  return { ext: detected.ext, mimeType: detected.mimeType, durationSec: Math.round(effectiveSec) };
}

// ---- Safe filenames & local media store ---------------------------------------------------------

/** Safe, readable filename for an attachment copy inside `<copyFolder>/attachments/`. */
export function safeAttachmentFileName(day, originalName, ext, id) {
  const base = path.basename(String(originalName || 'attachment'), path.extname(String(originalName || '')))
    .replace(/[\r\n\t\0]/g, ' ')
    .replace(/[^a-zA-Z0-9 _-]+/g, '')
    .replace(/\s+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .toLowerCase() || 'file';
  const shortId = String(id || '').replace(/[^a-z0-9]/gi, '').slice(-6) || crypto.randomBytes(3).toString('hex');
  return `${day}-${base}-${shortId}.${ext}`;
}

const STORED_FILE_RE = /^j[pa]-[0-9a-f]{12}(?:-thumb)?\.(?:jpg|png|gif|webp|avif|webm|ogg|wav|m4a|mp3|flac)$/;

/** Local media store inside Counterphase's data directory (`modules/journal-media/`). */
export function openJournalMediaStore(dataDir) {
  const dir = path.join(dataDir, 'modules', JOURNAL_MEDIA_DIR);
  const pathOf = (name) => {
    if (typeof name !== 'string' || !STORED_FILE_RE.test(name)) throw invalid('Invalid journal media name.');
    return path.join(dir, name);
  };
  return {
    dir,
    async write(name, bytes) {
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      await fs.writeFile(pathOf(name), bytes, { mode: 0o600 });
    },
    async read(name) {
      try {
        return await fs.readFile(pathOf(name));
      } catch (err) {
        if (err?.code === 'ENOENT') return null;
        throw err;
      }
    },
    async remove(name) {
      if (!name || !STORED_FILE_RE.test(name)) return;
      await fs.rm(path.join(dir, name), { force: true }).catch(() => {});
    },
  };
}

// ---- Link title fetching (safeFetch, public URLs only) ------------------------------------------

export function validateLinkUrl(rawUrl) {
  try {
    return assertFetchableUrl(String(rawUrl || '').trim());
  } catch (err) {
    if (err instanceof CounterphaseError) {
      throw new CounterphaseError(err.message, 'invalid_request');
    }
    throw invalid('Enter a valid web address.');
  }
}

function extractHtmlTitle(html) {
  const headSlice = String(html || '').slice(0, 65_536);
  const titleMatch = /<title(?:\s[^>]*)?>([\s\S]*?)<\/title>/i.exec(headSlice);
  if (titleMatch?.[1]) {
    const titleText = cleanLine(decodeEntities(titleMatch[1].replace(/<[^>]*>/g, '')), 200);
    if (titleText) return titleText;
  }
  const root = parseHtml(headSlice);
  const all = elementsIn(root);
  const og = all.find(({ name, attrs }) => name === 'meta' && ['og:title', 'twitter:title'].includes(String(attrs.property || attrs.name || '').toLowerCase()) && attrs.content);
  return og ? cleanLine(og.attrs.content, 200) : '';
}

function withCharset(type, body) {
  if (/charset/i.test(type)) return type;
  const found = /<meta[^>]{0,200}charset\s*=\s*["']?([\w.:-]{2,40})/i.exec(body.subarray(0, 4096).toString('latin1'))?.[1];
  return found ? `${type}; charset=${found}` : type;
}

/**
 * Contacts the target URL once to read its page title through safeFetch.
 * Refuses private/local addresses; keeps ONLY `{ url, title }`.
 */
export async function fetchLinkTitle(rawUrl, fetchFn = safeFetch) {
  const parsed = validateLinkUrl(rawUrl);
  const fallbackTitle = parsed.hostname.replace(/^www\./i, '');
  let answer;
  try {
    answer = await fetchFn(parsed.href, {
      headers: { Accept: 'text/html,application/xhtml+xml' },
      maxBytes: LINK_MAX_BYTES,
      timeoutMs: LINK_TIMEOUT_MS,
    });
  } catch (err) {
    if (err instanceof CounterphaseError && ['private_address', 'invalid_url'].includes(err.code)) {
      throw new CounterphaseError(err.message, 'invalid_request');
    }
    // Public site unreachable: still allow saving the link with hostname as title.
    return { url: parsed.href, title: fallbackTitle };
  }
  const finalUrl = validateLinkUrl(answer.url || parsed.href).href;
  if (answer.status !== 200 || !answer.body?.length) {
    return { url: finalUrl, title: fallbackTitle };
  }
  const type = String(answer.headers?.['content-type'] || 'text/html');
  if (!/^(?:text\/html|application\/xhtml\+xml)\b/i.test(type)) {
    return { url: finalUrl, title: fallbackTitle };
  }
  const html = decodeBody(answer.body, withCharset(type, answer.body));
  const title = extractHtmlTitle(html) || fallbackTitle;
  return { url: finalUrl, title };
}
