/**
 * Who a site is: its small picture and its own name, in one record per site, so that the name, the initials and the
 * picture belong together. Only this server asks the site, and only for a public source. What it got is kept small in a
 * folder of its own and asked for again after 30 days; a site that gave nothing is left alone for 7.
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { folderSize } from '../keep/space.mjs';
import { isNetworkError } from '../../source-checks.mjs';
import { cleanLine, htmlToText } from '../../text.mjs';

import { copyAtWidth } from './picture-copy.mjs';
import { describePicture } from './picture-file.mjs';

export const SITES_DIR = 'site-icons';
const INDEX = 'sites.json';
const WIDTH = 96;
/** Smaller than a picture of an article may be: many sites only have a 32 px icon. */
const MIN_SIDE = 16;
const MAX_SIDE_AS_IS = 1024;
const MAX_SITES = 500;
const MAX_PAGE_BYTES = 3 * 1024 * 1024;
const MAX_ICON_BYTES = 1024 * 1024;
/** What one kept picture may weigh. With 500 sites the folder stays under 130 MB, and in practice far under. */
const MAX_KEPT_BYTES = 256 * 1024;
const MAX_DECLARED = 2;
const MAX_AT_ONCE = 4;
const MAX_NAME = 40;
const DAY_MS = 86_400_000;
const FRESH_MS = 30 * DAY_MS;
const FAILED_MS = 7 * DAY_MS;
/** Without a connection nothing is known about the site, so nothing is written down and it is soon tried again. */
const OFFLINE_MS = 3600_000;
const ACCEPT_ICONS = 'image/png,image/webp,image/jpeg,image/gif,image/x-icon';
const MIME = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif', ico: 'image/x-icon' };
const FILE_RE = /^[0-9a-f]{24}\.(?:png|jpg|webp|gif|avif|ico)$/;
/** These only pass feeds on. Their own picture says nothing about the source. */
const CARRIERS = /(?:^|\.)(?:news\.google\.com|mastodon\.social|feedburner\.com|feedpress\.me|feedproxy\.google\.com|rss\.app|openrss\.org|rsshub\.app)$/;

const hostOf = (address) => {
  try {
    const { protocol, hostname, host } = new URL(address);
    return /^https?:$/.test(protocol) ? { origin: `${protocol}//${host}`, name: hostname } : null;
  } catch {
    return null;
  }
};
const bare = (name) => name.replace(/^(?:www|feeds?|rss|xml)\./, '');

/** The site that a feed belongs to. A feed with links to many sites keeps its own picture. @param {{ url?: string, feedUrl?: string }} item */
export function siteOf({ url, feedUrl, publisher }) {
  const declared = hostOf(publisher);
  if (declared && !CARRIERS.test(declared.name)) return declared.origin;
  const page = hostOf(url);
  const feed = hostOf(feedUrl);
  if (page && CARRIERS.test(page.name)) return null;
  if (!feed) return page?.origin || null;
  const home = bare(feed.name);
  if (page && (CARRIERS.test(feed.name) || bare(page.name) === home || page.name.endsWith(`.${home}`))) return page.origin;
  if (CARRIERS.test(feed.name)) return null;
  return home === feed.name ? feed.origin : `https://${home}`;
}

/* Words of which a section or a page of a site is named, and never a publication alone. */
const PLAIN_SECTION = 'home homepage frontpage front latest top stories headlines news rss feed atom xml posts articles updates blog';
const WITH_THOSE = 'page recent all international world global uk us usa europe asia edition business technology tech opinion markets companies sport sports politics science culture main section most popular read and';
const PLAIN = new Set(PLAIN_SECTION.split(' '));
const SECTION = new Set([...PLAIN, ...WITH_THOSE.split(' ')]);

/** "International Homepage" or "Latest news": the title of a part of a site, which does not say whose. Also nothing at all. */
export function isSectionName(title) {
  const words = String(title || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  return !words.length || (words.every((word) => SECTION.has(word)) && words.some((word) => PLAIN.has(word)));
}

/** Where a source has no name of its own: the address as people say it. @param {string} origin */
export const addressName = (origin) => new URL(origin).hostname.replace(/^www\./, '');

/** Whether a title is only the feed's web address, which is what a feed without a title is given. */
export function isAddressName(title, { feedUrl }) {
  const host = hostOf(feedUrl)?.name;
  return Boolean(host) && [host, bare(host)].includes(String(title).trim().toLowerCase());
}

const attribute = (tag, name) => new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag)?.slice(1).find((value) => value !== undefined) || '';

/** The pictures that a page names for itself, the best first. @param {string} html @param {string} base */
export function iconsIn(html, base) {
  const found = [];
  for (const [tag] of html.slice(0, 400_000).matchAll(/<link\s[^>]*>/gi)) {
    const rel = attribute(tag, 'rel').toLowerCase().split(/\s+/);
    const isTouch = rel.some((one) => one.startsWith('apple-touch-icon'));
    if (!isTouch && !rel.includes('icon')) continue;
    const size = Number.parseInt(attribute(tag, 'sizes'), 10) || (isTouch ? 180 : 0);
    let address;
    try {
      address = new URL(attribute(tag, 'href').replace(/&amp;/g, '&'), base);
    } catch {
      continue;
    }
    // SVG is a program, so it is never taken.
    if (!/^https?:$/.test(address.protocol) || /\.svg$/i.test(address.pathname) || (size && size < 48)) continue;
    found.push({ address: address.href, size });
  }
  return found.sort((a, b) => Math.abs(a.size - 180) - Math.abs(b.size - 180)).map(({ address }) => address);
}

/** What a wall or an error page calls itself. */
const NOT_A_NAME = /^(?:just a moment|access denied|attention required|are you|verify|page not found|not found|403|404|error|sign in|log ?in|subscribe|before you continue|redirecting)/i;

function usableName(text) {
  const name = cleanLine(htmlToText(text || ''), 200);
  return name.length >= 2 && name.length <= MAX_NAME && !isSectionName(name) && !NOT_A_NAME.test(name) ? name : '';
}

/** The site's own name: og:site_name, else the part of the page's title that is a name. @param {string} html @param {string} host */
export function siteNameIn(html, host) {
  const head = html.slice(0, 400_000);
  for (const [tag] of head.matchAll(/<meta\s[^>]*>/gi)) {
    if (attribute(tag, 'property').toLowerCase() !== 'og:site_name') continue;
    const name = usableName(attribute(tag, 'content'));
    if (name) return name;
  }
  const title = htmlToText(/<title[^>]*>([^<]{1,300})<\/title>/i.exec(head)?.[1] || '');
  const parts = title.split(/\s+[|–—·-]\s+|:\s+/u).map(usableName).filter(Boolean);
  const label = bare(host).split('.')[0];
  // The part that looks like the address, else the last one: sites put their name at the end.
  return parts.find((part) => part.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '').includes(label)) || parts.at(-1) || '';
}

/** An .ico file whose entries all lie inside it. */
function isIco(bytes) {
  if (bytes.length < 22 || bytes.readUInt32LE(0) !== 0x00010000) return false;
  const count = bytes.readUInt16LE(4);
  if (!count || count > 30 || bytes.length < 6 + 16 * count) return false;
  return Array.from({ length: count }, (_, n) => 6 + 16 * n)
    .every((at) => bytes.readUInt32LE(at + 8) > 0 && bytes.readUInt32LE(at + 12) + bytes.readUInt32LE(at + 8) <= bytes.length);
}

const sameSite = (a, b) => {
  const [one, other] = [a, b].map((address) => bare(hostOf(address)?.name || ''));
  return Boolean(one && other) && (one === other || one.endsWith(`.${other}`) || other.endsWith(`.${one}`));
};

/**
 * @param {Pick<import('../../contract.mjs').ModuleContext, 'fetchFn' | 'now' | 'dataDir'>} ctx
 * @param {{ copy?: typeof copyAtWidth }} [options]   For tests
 */
export async function openIcons({ fetchFn, now, dataDir }, { copy = copyAtWidth } = {}) {
  const dir = path.join(dataDir, SITES_DIR);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  /** @type {Map<string, { name: string, file: string, until: number, of: string[] }>} by the site's origin */
  const records = new Map();
  try {
    for (const [origin, one] of Object.entries(JSON.parse(await fs.readFile(path.join(dir, INDEX), 'utf8')))) {
      if (!hostOf(origin) || !Number.isFinite(one?.until) || !Array.isArray(one.of)) continue;
      records.set(origin, { name: cleanLine(one.name || '', MAX_NAME), file: FILE_RE.test(one.file) ? one.file : '', until: one.until, of: one.of.filter((key) => typeof key === 'string') });
    }
  } catch {
    // Nothing kept yet, or unreadable: the sites are asked again.
  }
  const kept = new Set([INDEX, ...[...records.values()].map(({ file }) => file)]);
  for (const name of await fs.readdir(dir)) if (!kept.has(name)) await fs.rm(path.join(dir, name), { recursive: true, force: true });

  /** @type {Map<string, Promise<void>>} */
  const working = new Map();
  /** @type {Map<string, number>} origin -> when to try again. Only in memory */
  const offline = new Map();
  let running = 0;
  const waiting = [];
  let writing = Promise.resolve();

  const save = () => {
    writing = writing.then(async () => {
      const file = path.join(dir, INDEX);
      await fs.writeFile(`${file}.tmp`, JSON.stringify(Object.fromEntries(records)), { mode: 0o600 });
      await fs.rename(`${file}.tmp`, file);
    }).catch(() => {});
    return writing;
  };

  async function drop(origin) {
    const file = records.get(origin)?.file;
    records.delete(origin);
    if (file) await fs.rm(path.join(dir, file), { force: true });
  }

  /** The picture as it is kept, or null for what is not one. */
  async function keepable(bytes) {
    if (isIco(bytes)) return bytes.length <= MAX_KEPT_BYTES ? { bytes, extension: 'ico' } : null;
    const file = describePicture(bytes, { minSide: MIN_SIDE });
    if (!file) return null;
    const copied = file.width > WIDTH ? await copy(bytes, file, WIDTH) : null;
    const made = copied && describePicture(copied, { minSide: MIN_SIDE });
    if (made) return { bytes: copied, extension: made.extension };
    return bytes.length <= MAX_KEPT_BYTES && file.width <= MAX_SIDE_AS_IS ? { bytes, extension: file.extension } : null;
  }

  /** The home page, then the pictures it names, then /favicon.ico. Nothing else is asked. */
  async function ask(origin) {
    let isOffline = false;
    const get = (address, accept, maxBytes) => fetchFn(address, { headers: { Accept: accept }, maxBytes }).catch((err) => {
      isOffline ||= isNetworkError(err);
      return null;
    });
    const page = await get(`${origin}/`, 'text/html', MAX_PAGE_BYTES);
    // A page that sent us to another company's address (a consent or sign-in page) says nothing about this site.
    const html = page?.status === 200 && sameSite(page.url || origin, origin) ? page.body.toString('utf8') : '';
    const declared = html ? iconsIn(html, page.url || `${origin}/`).slice(0, MAX_DECLARED) : [];
    let icon = null;
    for (const address of new Set([...declared, `${origin}/favicon.ico`])) {
      const answer = await get(address, ACCEPT_ICONS, MAX_ICON_BYTES);
      icon = answer?.status === 200 ? await keepable(answer.body) : null;
      if (icon) break;
    }
    return { name: html ? siteNameIn(html, new URL(origin).hostname) : '', icon, isOffline: isOffline && !html && !icon };
  }

  async function load(origin, source) {
    if (running >= MAX_AT_ONCE) await new Promise((resolve) => waiting.push(resolve));
    running += 1;
    try {
      const { name, icon, isOffline } = await ask(origin);
      if (isOffline) return void offline.set(origin, now() + OFFLINE_MS);
      const before = records.get(origin);
      // What was there stays when the site now gives nothing.
      let file = before?.file || '';
      if (icon) {
        file = `${crypto.createHash('sha256').update(origin).digest('hex').slice(0, 24)}.${icon.extension}`;
        if (before?.file && before.file !== file) await fs.rm(path.join(dir, before.file), { force: true });
        await fs.writeFile(path.join(dir, file), icon.bytes, { mode: 0o600 });
      }
      records.delete(origin);
      records.set(origin, { name: name || before?.name || '', file, until: now() + (icon || name ? FRESH_MS : FAILED_MS), of: [...new Set([...(before?.of || []), source])] });
      while (records.size > MAX_SITES) await drop(records.keys().next().value);
      await save();
    } finally {
      running -= 1;
      waiting.shift()?.();
    }
  }

  async function pictureOf(origin) {
    const file = records.get(origin)?.file;
    if (!file) return null;
    const bytes = await fs.readFile(path.join(dir, file)).catch(() => null);
    return bytes && `data:${MIME[path.extname(file).slice(1)]};base64,${bytes.toString('base64')}`;
  }

  return {
    /** The name the site gave itself, as far as it is known. Never asks. @param {string} origin */
    nameOf: (origin) => records.get(origin)?.name || '',

    /**
     * Asks the site when it was not asked lately.
     * @param {{ url?: string, feedUrl?: string, publisher?: string, sourceId?: string }} item   Of a public source
     * @returns {Promise<string | null>}
     */
    async get(item) {
      let origin = siteOf(item);
      if (!origin && hostOf(item.url)?.name === 'news.google.com') {
        const result = await fetchFn(item.url, { headers: { Accept: 'text/html' }, maxBytes: MAX_PAGE_BYTES }).catch(() => null);
        const final = hostOf(result?.url);
        if (final && !CARRIERS.test(final.name)) origin = final.origin;
      }
      if (!origin) return null;
      const source = item.feedUrl || item.sourceId || item.url || '';
      const record = records.get(origin);
      if (record && !record.of.includes(source)) {
        record.of.push(source);
        await save();
      }
      if ((!record || record.until <= now()) && !(offline.get(origin) > now())) {
        if (!working.has(origin)) working.set(origin, load(origin, source).catch(() => {}).finally(() => working.delete(origin)));
        await working.get(origin);
      }
      return pictureOf(origin);
    },

    /** A site none of whose sources is still here and public goes. @param {(source: string) => boolean} isKept */
    async prune(isKept) {
      const gone = [...records].filter(([, { of }]) => !of.some(isKept)).map(([origin]) => origin);
      for (const origin of gone) await drop(origin);
      if (gone.length) await save();
    },
    size: () => folderSize(dir),
    async clear() {
      records.clear();
      offline.clear();
      await writing;
      for (const name of await fs.readdir(dir).catch(() => [])) await fs.rm(path.join(dir, name), { recursive: true, force: true }).catch(() => {});
    },
  };
}
