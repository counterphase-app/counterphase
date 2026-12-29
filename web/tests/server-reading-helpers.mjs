/** A server with the reading feature, one invented feed, and a pretend internet that also has pictures. */
import zlib from 'node:zlib';

import reading from '../server/modules/reading/index.mjs';
import sources from '../server/modules/sources/index.mjs';
import { startServer } from '../server/run-server.mjs';
import { openBrowser } from './browser.mjs';
import { openReaders } from './server-readers-helpers.mjs';

export const FEED = { url: 'https://paper.example/feed', title: 'The Invented Paper' };
export const PICTURE = 'https://pics.example/boat.png';

const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type), data]);
  const size = Buffer.alloc(4);
  const sum = Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  sum.writeUInt32BE(zlib.crc32(body));
  return Buffer.concat([size, body, sum]);
};

/** A real PNG in one colour. `claim` only changes the size that it says it has. */
export function png(width = 640, height = 400, claim = [width, height], colours = [[120, 120, 120]]) {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(claim[0], 0);
  head.writeUInt32BE(claim[1], 4);
  head.set([8, 2, 0, 0, 0], 8);
  const rows = colours.map(colour => Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, Buffer.from(colour))]));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(Buffer.concat(Array.from({ length: height }, (_, y) => rows[Math.floor(y * rows.length / height)])))), chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** @param {{ id: string, title?: string, more?: string, text?: string, hoursAgo?: number }[]} entries */
export const paper = (entries) => `<rss version="2.0" xmlns:media="m" xmlns:itunes="i"><channel><title>${FEED.title}</title><link>https://paper.example/</link>${entries
  .map(({ id, title = `About ${id}`, text = `A short text about ${id}.`, more = '', hoursAgo = 1 }) =>
    `<item><guid>${id}</guid><title>${title}</title><link>https://paper.example/${id}</link><pubDate>${new Date(Date.now() - hoursAgo * 3600_000).toUTCString()}</pubDate><description>${text}</description>${more}</item>`)
  .join('')}</channel></rss>`;

/** Bytes as they are. The other helper only sends text. */
const answerWith = (body, headers = {}) => ({ status: 200, headers, body });

/** @param {any} t @param {{ entries?: any[], pages?: Record<string, any>, modules?: any[], feeds?: any[] }} [options] */
export async function openPaper(t, { entries = [{ id: 'boat', more: `<media:content medium="image" url="${PICTURE}"/>` }], pages = {}, modules = [], feeds = [FEED], ...options } = {}) {
  const readers = await openReaders(t, {
    accounts: [], feeds, modules: [sources, reading, ...modules],
    pages: { [FEED.url]: paper(entries), [PICTURE]: () => answerWith(png(), { 'content-type': 'image/png' }), ...pages },
    ...options,
  });
  await readers.refresh();
  const asked = (url) => readers.internet.requests.filter((request) => request.url.split('?')[0] === url).length;
  return { ...readers, asked };
}

/** The same server in a real browser. `page` opens a new tab with a link of its own. */
export async function openPaperPages(t, options) {
  const readers = await openPaper(t, options);
  const browser = await openBrowser();
  t.after(() => browser.close());
  return {
    ...readers,
    async page(path = '/feed', size) {
      // A second start finds the running server, and gets a link to it.
      const { url } = await startServer({ dataDir: readers.dataDir });
      const { origin, hash } = new URL(url);
      const page = await browser.page(`${origin}${path}${hash}`, size);
      await page.until(() => document.querySelector('[data-action="select-item"], [data-action="brief-row-open"], .item-card, .story-perspective'));
      return page;
    },
  };
}
