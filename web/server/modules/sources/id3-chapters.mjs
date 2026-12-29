import { podcastSource } from '../../../src/player/playable.js';
import { MAX_OPENED_REDIRECTS } from '../../safe-fetch.mjs';

/** ID3v2.3 and v2.4 chapter titles from the leading tag of an MP3. */
const HEADER_BYTES = 10;
const MAX_TAG_BYTES = 2 * 1024 * 1024;
const MAX_CHAPTERS = 200;
const MAX_POSITION_SEC = 48 * 3600;

function syncsafe(bytes, offset) {
  const value = bytes.readUInt32BE(offset);
  if (value & 0x80808080) return -1;
  return ((value >>> 24) << 21) | (((value >>> 16) & 127) << 14) | (((value >>> 8) & 127) << 7) | (value & 127);
}

function tagLength(bytes) {
  if (bytes.length < HEADER_BYTES || bytes.toString('ascii', 0, 3) !== 'ID3' || ![3, 4].includes(bytes[3])) return 0;
  const size = syncsafe(bytes, 6);
  return size > 0 && size <= MAX_TAG_BYTES ? HEADER_BYTES + size : 0;
}

function deUnsynchronise(bytes) {
  const clean = Buffer.allocUnsafe(bytes.length);
  let length = 0;
  for (let i = 0; i < bytes.length; i += 1) {
    clean[length++] = bytes[i];
    if (bytes[i] === 0xff && bytes[i + 1] === 0) i += 1;
  }
  return clean.subarray(0, length);
}

function* frames(bytes, at, version, tagUnsynchronised) {
  while (at + HEADER_BYTES <= bytes.length) {
    const id = bytes.toString('latin1', at, at + 4);
    if (!/^[A-Z0-9]{4}$/.test(id)) break;
    const length = version === 4 ? syncsafe(bytes, at + 4) : bytes.readUInt32BE(at + 4);
    const flags = bytes[at + 9];
    const start = at + HEADER_BYTES;
    if (length < 0 || start + length > bytes.length) break;
    at = start + length;
    if (!length || (flags & (version === 4 ? 0x0c : 0xc0))) continue; // Compressed or encrypted.
    let data = bytes.subarray(start, at);
    if (version === 4 && (tagUnsynchronised || (flags & 0x02))) data = deUnsynchronise(data);
    if (flags & (version === 4 ? 0x40 : 0x20)) data = data.subarray(1); // Group identifier.
    if (version === 4 && (flags & 0x01)) data = data.subarray(4); // Data length indicator.
    yield { id, data };
  }
}

function titleOf(bytes) {
  const text = bytes.subarray(1);
  let title;
  switch (bytes[0]) {
    case 0: title = text.toString('latin1'); break;
    case 1:
      if (text[0] === 0xff && text[1] === 0xfe) title = text.subarray(2).toString('utf16le');
      else if (text[0] === 0xfe && text[1] === 0xff) title = new TextDecoder('utf-16be').decode(text.subarray(2));
      break;
    case 2: title = new TextDecoder('utf-16be').decode(text); break;
    case 3: title = text.toString('utf8'); break;
  }
  return title?.split('\0', 1)[0].replace(/[\x01-\x1f\x7f]/g, ' ').trim().slice(0, 160);
}

export function parseId3Chapters(bytes) {
  const length = tagLength(bytes);
  if (!length || length > bytes.length) return [];
  const version = bytes[3];
  const unsynchronised = Boolean(bytes[5] & 0x80);
  let tag = bytes.subarray(HEADER_BYTES, length);
  if (version === 3 && unsynchronised) tag = deUnsynchronise(tag);
  let offset = 0;
  if (bytes[5] & 0x40) {
    if (tag.length < 4) return [];
    offset = version === 4 ? syncsafe(tag, 0) : 4 + tag.readUInt32BE(0);
    if (offset < 6 || offset > tag.length) return [];
  }

  const chapters = new Map();
  for (const { id, data } of frames(tag, offset, version, unsynchronised)) {
    if (id !== 'CHAP') continue;
    const start = data.indexOf(0) + 1; // Null-terminated element ID.
    if (!start || start + 16 > data.length) continue;
    const startSec = data.readUInt32BE(start) / 1000;
    if (startSec > MAX_POSITION_SEC || chapters.has(startSec)) continue;
    for (const frame of frames(data, start + 16, version, false)) {
      if (frame.id !== 'TIT2') continue;
      const title = titleOf(frame.data);
      if (title) chapters.set(startSec, { startSec, title });
      break;
    }
    if (chapters.size >= MAX_CHAPTERS) break;
  }
  return [...chapters.values()].sort((a, b) => a.startSec - b.startSec);
}

/** Read the tag length first so a file without a tag costs at most ten bytes. */
export async function readId3Chapters(url, fetchFn) {
  const target = podcastSource(url) || url;
  const prefix = (prefixBytes) => fetchFn(target, { prefixBytes, maxBytes: prefixBytes, timeoutMs: 8000, maxRedirects: MAX_OPENED_REDIRECTS });
  const first = await prefix(HEADER_BYTES);
  const length = first.status === 206 && first.body.length === HEADER_BYTES ? tagLength(first.body) : 0;
  if (!length) return [];
  const tag = await prefix(length);
  if (tag.status !== 206 || tag.body.length !== length || !tag.body.subarray(0, HEADER_BYTES).equals(first.body)) return [];
  return parseId3Chapters(tag.body);
}
