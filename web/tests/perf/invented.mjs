/** An invented internet for measuring: feeds, podcasts, videos, posts, article pages and pictures. Nothing here is real. */
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';

const run = promisify(execFile);
const HOUR = 3_600_000;
const WORDS = 'harbour ferry library garden canal bridge lantern orchard winter council timetable workshop museum tide pepper choir kiln archive meadow signal bakery compass gravel thicket lighthouse pottery rowing beacon saffron ledger quarry timber walnut heron estuary parish violin copper meadowlark ironwork seedling causeway barrel windmill terrace furnace hedgerow almanac cartographer'.split(' ');
const SMALL = 'the a of and to in for with near after before under along beside without through over'.split(' ');

/** The same numbers every time. */
export function dice(seed) {
  let state = seed >>> 0 || 1;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}
const pick = (roll, list) => list[Math.floor(roll() * list.length)];
export const sentence = (roll, length = 12) => {
  const words = Array.from({ length }, (_, n) => pick(roll, n % 3 === 1 ? SMALL : WORDS));
  return `${words[0][0].toUpperCase()}${words[0].slice(1)} ${words.slice(1).join(' ')}.`;
};
export const paragraph = (roll, sentences = 5) => Array.from({ length: sentences }, () => sentence(roll, 8 + Math.floor(roll() * 9))).join(' ');
const title = (roll) => sentence(roll, 6 + Math.floor(roll() * 5)).slice(0, -1);

const crc = (bytes) => zlib.crc32(bytes);
function png(width, height, seed) {
  const roll = dice(seed);
  const [r, g, b, s, t] = Array.from({ length: 5 }, roll);
  const row = width * 3 + 1;
  const raw = Buffer.alloc(row * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = y * row + 1 + x * 3;
      const wave = Math.sin(x / (20 + 80 * s)) * 40 + Math.cos(y / (20 + 60 * t)) * 40 + (roll() - 0.5) * 34;
      raw[at] = Math.max(0, Math.min(255, 60 + 150 * r * (x / width) + wave));
      raw[at + 1] = Math.max(0, Math.min(255, 60 + 150 * g * (y / height) + wave));
      raw[at + 2] = Math.max(0, Math.min(255, 60 + 150 * b + wave));
    }
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw, { level: 1 })), chunk('IEND', Buffer.alloc(0))]);
}

/** Photographs of the sizes that publishers send, made once and kept in `dir`. @param {string} dir */
export async function makePictures(dir, count = 260) {
  await fs.mkdir(dir, { recursive: true });
  const names = Array.from({ length: count }, (_, n) => path.join(dir, `p${n}.jpg`));
  const missing = [];
  for (const [n, file] of names.entries()) if (!await fs.stat(file).catch(() => null)) missing.push([n, file]);
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let next = missing.pop(); next; next = missing.pop()) {
      const [n, file] = next;
      const [width, height] = [[1200, 675], [1600, 900], [1400, 1400], [2000, 1333]][n % 4];
      await fs.writeFile(`${file}.png`, png(width, height, n + 7));
      await run('/usr/bin/sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '80', `${file}.png`, '--out', file]);
      await fs.rm(`${file}.png`);
    }
  }));
  return names;
}

export const FEEDS = [
  ...Array.from({ length: 24 }, (_, n) => ({ kind: 'article', n, count: 80, url: `https://paper${n}.example/feed`, title: `The ${WORDS[n]} Paper` })),
  ...Array.from({ length: 8 }, (_, n) => ({ kind: 'podcast', n, count: 40, url: `https://radio${n}.example/feed`, title: `${WORDS[n + 24]} Radio` })),
  ...Array.from({ length: 8 }, (_, n) => ({ kind: 'video', n, count: 40, url: `https://www.youtube.com/feeds/videos.xml?channel_id=UC${String(n).padStart(22, 'k')}`, title: `${WORDS[n + 32]} Films` })),
];
export const PEOPLE = Array.from({ length: 12 }, (_, n) => ({
  id: `social:mastodon:field${n}.example:${WORDS[n]}`, type: 'mastodon', host: `field${n}.example`, accountId: String(n + 1), handle: `@${WORDS[n]}@field${n}.example`, title: `${WORDS[n]} vale`,
}));

const spread = (n, count, days) => Date.now() - (n / count) * days * 24 * HOUR - HOUR;
const escaped = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;');

/** How many of the newest a publisher lists. The older ones are only in the profile. */
const LISTED = 20;
const POSTS = 100;
/** @param {number} [listed] */
export function feedOf({ kind, n, count, title: name }, listed = LISTED) {
  const roll = dice(n * 97 + kind.length);
  const entries = Array.from({ length: count }, (_, m) => {
    const at = new Date(spread(m, count, 28));
    const words = title(roll);
    if (kind === 'video') {
      const id = `v${String(n).padStart(2, '0')}x${String(m).padStart(7, '0')}`;
      return `<entry><id>yt:video:${id}</id><yt:videoId>${id}</yt:videoId><title>${words}</title><link rel="alternate" href="https://www.youtube.com/watch?v=${id}"/><published>${at.toISOString()}</published>
        <media:group><media:thumbnail url="https://i.ytimg.com/vi/${id}/hqdefault.jpg" width="480" height="360"/><media:description>${paragraph(roll, 8)}</media:description></media:group></entry>`;
    }
    const url = `https://${kind === 'podcast' ? 'radio' : 'paper'}${n}.example/${kind}/${m}`;
    const body = Array.from({ length: kind === 'podcast' ? 6 : 7 }, () => `<p>${paragraph(roll)}</p>`).join('');
    return `<item><guid>${url}</guid><link>${url}</link><title>${words}</title><pubDate>${at.toUTCString()}</pubDate><dc:creator>${pick(roll, WORDS)} writer</dc:creator>
      <description>${escaped(paragraph(roll, 2))}</description><content:encoded><![CDATA[${body}]]></content:encoded>
      ${kind === 'podcast' ? `<enclosure url="${url}.mp3" type="audio/mpeg" length="1000"/><itunes:duration>${1200 + m * 60}</itunes:duration><itunes:image href="${url}/cover.jpg"/>` : `<media:content url="${url}/lead.jpg" medium="image" width="1600"/>`}</item>`;
  }).slice(0, listed);
  return kind === 'video'
    ? `<feed xmlns:yt="y" xmlns:media="m" xmlns="http://www.w3.org/2005/Atom"><title>${name}</title>${entries.join('')}</feed>`
    : `<rss version="2.0" xmlns:itunes="i" xmlns:media="m" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>${name}</title><link>https://site${n}.example/</link>${entries.join('')}</channel></rss>`;
}

export function postsOf(person, n, listed = LISTED) {
  const roll = dice(n * 31 + 5);
  const account = { username: person.id.split(':')[3], acct: person.id.split(':')[3], display_name: person.title, avatar: `https://${person.host}/avatar.jpg` };
  return Array.from({ length: POSTS }, (_, m) => ({
    id: String(m + 1), created_at: new Date(spread(m, POSTS, 28)).toISOString(), url: `https://${person.host}/@x/${m + 1}`, content: `<p>${paragraph(roll, 1 + (m % 3))}</p>`, account,
    media_attachments: m % 2 ? [] : Array.from({ length: 1 + (m % 3) }, (_, k) => ({ type: 'image', url: `https://${person.host}/${m}/${k}.jpg`, preview_url: `https://${person.host}/${m}/${k}-small.jpg`, description: 'A drawing' })),
  })).slice(0, listed);
}

function page(url) {
  const roll = dice([...url].reduce((sum, one) => sum * 31 + one.charCodeAt(0), 7));
  const parts = Array.from({ length: 22 }, (_, n) => `${n % 7 === 3 ? `<figure><img src="${url}/in-${n}.jpg" width="1600" height="900" alt="A view"><figcaption>${sentence(roll)}</figcaption></figure>` : ''}<p>${paragraph(roll, 6)}</p>`);
  return `<!doctype html><html><head><title>${title(roll)}</title></head><body><nav>${'<a href="/">Home</a>'.repeat(20)}</nav><article><h1>${title(roll)}</h1>${parts.join('')}</article></body></html>`;
}

/** @param {(n: number) => Promise<Buffer>} pictureAt   Each address gets its own bytes, as on a real internet */
export function inventedInternet(pictureAt, pictureCount) {
  const feeds = new Map(FEEDS.map((feed) => [feed.url, feed]));
  const count = { requests: 0, bytes: 0 };
  async function fetchFn(input) {
    const url = new URL(input).href;
    const answer = (type, body, status = 200) => {
      const bytes = Buffer.isBuffer(body) ? body : Buffer.from(body);
      count.requests += 1;
      count.bytes += bytes.length;
      return { status, url, headers: { 'content-type': type }, body: bytes };
    };
    if (feeds.has(url)) return answer('application/xml', feedOf(feeds.get(url)));
    const { hostname, pathname } = new URL(url);
    const person = PEOPLE.findIndex(({ host }) => host === hostname);
    if (person >= 0 && pathname.endsWith('/statuses')) return answer('application/json', JSON.stringify(postsOf(PEOPLE[person], person)));
    if (/\.(?:jpg|png)$/.test(pathname)) {
      const n = [...url].reduce((sum, one) => (sum * 33 + one.charCodeAt(0)) >>> 0, 11);
      // A comment in the file makes the bytes of each address its own.
      const file = await pictureAt(n % pictureCount);
      const note = Buffer.from(url);
      const mark = Buffer.concat([Buffer.from([0xff, 0xfe, 0, note.length + 2]), note]);
      return answer('image/jpeg', Buffer.concat([file.subarray(0, 2), mark, file.subarray(2)]));
    }
    if (/^(?:paper|radio)\d+\.example$/.test(hostname) && pathname.length > 1) return answer('text/html', page(url));
    return answer('text/plain', '', 404);
  }
  return { fetchFn, count };
}

/** Letters with HTML, tables and inline pictures, as newsletters and shops send them. */
export function invented(box, count, { days = 14, from = 0 } = {}) {
  const roll = dice(box * 1000 + from + 3);
  return Array.from({ length: count }, (_, n) => {
    const isNews = n % 3 === 0;
    const words = title(roll);
    const name = `${pick(roll, WORDS)} ${pick(roll, WORDS)}`;
    const rows = Array.from({ length: isNews ? 14 : 3 }, (_, m) => `<tr><td style="padding:12px;font-family:Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5;color:#33${m}a44"><h2 style="margin:0">${title(roll)}</h2>${isNews ? `<img src="https://post${box}.example/${from + n}/${m}.jpg" width="600" height="338" alt="">` : ''}<p>${paragraph(roll)}</p><p><a href="https://post${box}.example/read/${n}/${m}">Read on</a></p></td></tr>`);
    return {
      from: `${name} <${name.split(' ')[0]}${n % 40}@post${box}.example>`, subject: `${words} ${from + n}`, ago: (n / count) * days * 24 + 0.5, seen: n % 4 === 0,
      html: `<html><head><style>${`.c${n}{margin:0;padding:0} `.repeat(isNews ? 60 : 5)}</style></head><body><table width="640" align="center">${rows.join('')}</table></body></html>`,
      ...(isNews ? { headers: { 'List-Id': `<news${n % 20}.post${box}.example>`, 'List-Unsubscribe': `<https://post${box}.example/off/${n}>` } } : {}),
    };
  });
}

/** Conversations with Ask, as the feature keeps them. */
export const conversations = (count = 30) => Object.fromEntries(Array.from({ length: count }, (_, n) => {
  const roll = dice(n + 400);
  const at = Date.now() - n * 7 * HOUR;
  const id = `c${String(n).padStart(15, '0')}`;
  return [id, {
    id, at, changedAt: at, title: title(roll), refs: [], names: {}, dropped: [],
    turns: Array.from({ length: 6 }, (_, m) => ({ id: `t${n}x${m}`, at: at + m * 60_000, viewer: 'v', text: sentence(roll), state: 'done', answer: Array.from({ length: 5 }, () => paragraph(roll)).join('\n\n'), receipts: [], cards: [], sources: [], changed: 0, endedAt: at + m * 60_000 + 5000 })),
  }];
}));
