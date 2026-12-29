/**
 * Pictures in a mail, only once the person allows them. The server fetches them and the page gets the bytes, never an
 * address, so the sender does not learn which browser is used. The server runs on the person's own computer, though: the
 * sender does see the person's internet address, and that the mail was opened.
 */
const MAX_PICTURES = 40;
const MAX_BYTES = 3 * 1024 * 1024;
const MAX_TOTAL = 12 * 1024 * 1024;
const AT_ONCE = 6;

const KINDS = [
  ['image/png', (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))],
  ['image/jpeg', (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
  ['image/gif', (b) => /^GIF8[79]a$/.test(b.toString('latin1', 0, 6))],
  ['image/webp', (b) => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP'],
  ['image/avif', (b) => /^ftypavi[fs]$/.test(b.toString('latin1', 4, 12))],
];
/** By its first bytes. What a sender or a site says about it does not count. SVG is a program, so it is none. @param {Buffer} bytes */
export const pictureKind = (bytes) => (bytes.length > 24 ? KINDS.find(([, is]) => is(bytes))?.[0] : undefined);

export const asDataUrl = (mime, bytes) => `data:${mime};base64,${bytes.toString('base64')}`;

/**
 * Why a picture is not shown. `program` (SVG) and `dot` (a tracking pixel or spacer) are nothing the person would miss,
 * so they are never reported. `absent` is a picture that the mail names but does not hold.
 * @typedef {'gone' | 'refused' | 'unsafe' | 'large' | 'slow' | 'unreachable' | 'many' | 'format' | 'absent' | 'program' | 'dot'} PictureFailure
 */
const NOT_REPORTED = new Set(['program', 'dot']);
const WORTH_RETRYING = new Set(['unreachable', 'slow']);
export const isReported = (reason) => Boolean(reason) && !NOT_REPORTED.has(reason);
export const isWorthRetrying = (reason) => WORTH_RETRYING.has(reason);

const isSvg = (bytes) => /^<svg[\s/>]/i.test(bytes.toString('utf8', 0, 4096).replace(/<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!doctype svg[^>]*>/gi, '').replace(/^\uFEFF/, '').trimStart());

/** One or two points in both directions, by the header of a PNG or GIF. Such a file can be too short to be drawn. */
function isDot(bytes) {
  const isGif = bytes.length >= 10 && /^GIF8[79]a$/.test(bytes.toString('latin1', 0, 6));
  const isPng = !isGif && bytes.length >= 24 && KINDS[0][1](bytes);
  if (!isGif && !isPng) return false;
  const sides = isGif ? [bytes.readUInt16LE(6), bytes.readUInt16LE(8)] : [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
  return sides.every((side) => side === 1 || side === 2);
}

/** Why these bytes are not drawn, when `pictureKind` does not know them. @param {Buffer} bytes @returns {PictureFailure} */
export function whyNotDrawn(bytes) {
  if (!bytes.length) return 'refused';
  return isSvg(bytes) ? 'program' : isDot(bytes) ? 'dot' : 'format';
}

/** @returns {PictureFailure | undefined} */
export function whyOfStatus(status = 200) {
  if (status === 200) return undefined;
  if (status === 404 || status === 410) return 'gone';
  return status >= 500 || status === 408 || status === 429 ? 'unreachable' : 'refused';
}

/** @type {Record<string, PictureFailure>} */
const WHY_OF_CODE = { too_large: 'large', timeout: 'slow', private_address: 'unsafe', invalid_url: 'unsafe', redirects: 'refused', bad_response: 'refused' };
/** @returns {PictureFailure} */
export const whyOfError = (err) => WHY_OF_CODE[err?.code] || 'unreachable';

/**
 * @param {string[]} urls   Of pictures that are in the mail, those that matter most first
 * @param {typeof import('../../safe-fetch.mjs').safeFetch} fetchFn
 * @param {number} [total]   Bytes that this mail already took
 * @returns {Promise<{ found: Record<string, string>, failed: Record<string, PictureFailure>, total: number }>}   Both by address, for the server only
 */
export async function fetchPictures(urls, fetchFn, total = 0) {
  const waiting = urls.slice(0, MAX_PICTURES);
  const found = {};
  /** @type {Record<string, PictureFailure>} */
  const failed = Object.fromEntries(urls.slice(MAX_PICTURES).map((url) => [url, 'many']));
  const one = async (url) => {
    let answer;
    try {
      answer = await fetchFn(url, { maxBytes: MAX_BYTES, headers: { Accept: 'image/*' } });
    } catch (err) {
      return whyOfError(err);
    }
    const why = whyOfStatus(answer.status);
    if (why) return why;
    const bytes = Buffer.from(answer.body);
    const kind = pictureKind(bytes);
    if (!kind) return whyNotDrawn(bytes);
    if (total + bytes.length > MAX_TOTAL) return isDot(bytes) ? 'dot' : 'many';
    total += bytes.length;
    found[url] = asDataUrl(kind, bytes);
    return undefined;
  };
  const work = async () => {
    for (let url = waiting.shift(); url; url = waiting.shift()) {
      const why = await one(url);
      if (why) failed[url] = why;
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
  return { found, failed, total };
}
