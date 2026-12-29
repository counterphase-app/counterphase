/**
 * The whole text of an article, fetched in advance or when the person opens it. Kept in a folder with a limit, because it can always
 * be fetched again. Never for a private item. A site that refuses or wants to be paid is left alone.
 *
 * A post that shares an article (Mastodon, Bluesky, X) has the text of the post itself. Then the article it links to is
 * fetched in the same way, and the answer also says what that article is: `link`.
 */
import fs from 'node:fs/promises';
import path from 'node:path';

import { sameImageUrl } from '../../../src/shared/imageIdentity.js';
import { folderSize } from '../keep/space.mjs';

import { linkedAddress, itemType, siteName } from '../../../src/shared/itemType.js';
import { EVENTS } from '../../contract.mjs';
import { isWallAddress } from '../../walls.mjs';
import { fetchPage, siteOf } from './page.mjs';

export const ARTICLES_DIR = 'articles';
const MAX_FOLDER_BYTES = 64 * 1024 * 1024;
const MAX_ARTICLES = 400;
const MAX_UNSTORED = 20;
const RETRY_AFTER_MS = 10 * 60_000;
const NAME_RE = /^((?:feed|src)-[0-9a-f]{24})\.json$/;
const FORMAT = 1;
/** Goes up when the extractor finds more. A site that says "unchanged" must not keep what an older one missed. */
const EXTRACTOR = 2;

/** A fetched text under this length, and under this many times the feed's preview, adds nothing to it. */
const PREVIEW_CHARS = 1200;
const PREVIEW_TIMES = 1.5;
/** The last words of a page that asks to be paid or signed in to before the rest. A newsletter's "Subscribe" is not one. */
const ASKS_TO_JOIN = /(?:(?:subscribe|sign[ -]?in|log[ -]?in|register|create (?:a )?(?:free )?account) to (?:continue|read|keep reading|unlock|view|see)\b|already (?:a )?subscriber\b|(?:article|story|content) is (?:only )?(?:for|available to) (?:paid |our )?(?:subscribers|members))[^\n]{0,80}$/i;

function wordsOfBlocks(blocks) {
  return blocks.flatMap((block) => {
    if (block.type === 'picture') return block.caption ? [block.caption] : [];
    if (block.type === 'code') return [block.text];
    const parts = block.parts || block.items || [block.runs];
    return parts.map((runs) => runs.map(({ text }) => text).join(''));
  }).join('\n');
}

/** Whether the page gave no more than a preview: barely longer than the feed's, or it ends by asking to subscribe. */
export function isOnlyPreview(blocks, preview) {
  const text = wordsOfBlocks(blocks).trim();
  const before = String(preview || '').replace(/https?:\/\/\S+/g, '').trim().length;
  return (text.length < PREVIEW_CHARS && text.length < before * PREVIEW_TIMES) || ASKS_TO_JOIN.test(text);
}

/**
 * @typedef {{ url: string, site: string, title?: string }} Link   The article that a post links to
 * @typedef {{ state: 'ready' | 'preview' | 'paid' | 'refused' | 'gone' | 'short' | 'browser' | 'failed', blocks?: import('./article.mjs').Block[], minutes?: number, link?: Link }} Answer
 */

/** Where the text of an item is: the article a post links to, or the item's own page. A post's own page has no more. */
export function addressOf(item) {
  const linked = linkedAddress(item);
  if (linked) return { address: linked, isLinked: true };
  const article = (item.kind || 'reading') === 'reading' && itemType(item) === 'article';
  return { address: article ? item.url || item.sourceUrl || '' : '', isLinked: false };
}

const linkOf = (address, value = {}) => ({ url: value.url || address, site: value.site || siteName(value.url || address), ...(value.title ? { title: value.title } : {}) });

// Publishers sometimes put desktop and mobile crops next to each other, or repeat the feed/og:image lead
// photo inside the opening blocks of the extracted body at a different crop or size.
// Preserve block numbers and reading positions, including for already cached articles.
export function dedupeArticlePictures({ blocks = [], pictures = [], leadUrl = '' } = {}) {
  let previous = null;
  let previousUrl = '';
  const collapsed = blocks.map((block) => {
    if (block.type !== 'picture' || !pictures?.[block.n]) {
      previous = null;
      previousUrl = '';
      return block;
    }
    const url = pictures[block.n];
    if (previous && sameImageUrl(previousUrl, url) && (!block.caption || block.caption === previous.caption)) {
      return { ...block, duplicate: true };
    }
    previous = block;
    previousUrl = url;
    return block;
  });

  let hideLeadPicture = false;
  if (!leadUrl) {
    hideLeadPicture = collapsed[0]?.type === 'picture' && !collapsed[0].duplicate;
    return { blocks: collapsed, hideLeadPicture };
  }

  // Inspect the opening section of the body: every block before the first paragraph, plus a figure
  // right after the first paragraph (and up to the first 5 non-duplicate blocks).
  let paragraphsSeen = 0;
  let visibleSeen = 0;
  let handledLeadMatch = false;
  const result = collapsed.map((block) => {
    if (block.duplicate) return block;
    if (block.type === 'p') {
      paragraphsSeen += 1;
      visibleSeen += 1;
      return block;
    }
    const inOpening = paragraphsSeen <= 1 && visibleSeen < 6;
    visibleSeen += 1;
    if (block.type !== 'picture' || !inOpening) return block;
    const url = pictures?.[block.n];
    if (!url || !sameImageUrl(leadUrl, url)) return block;

    if (handledLeadMatch) {
      return { ...block, duplicate: true };
    }
    handledLeadMatch = true;
    // When the body figure carries a caption, keep the body figure and drop the separate lead image;
    // when there is no caption to lose, keep the lead image at the top and drop the body copy.
    if (block.caption && block.caption.trim()) {
      hideLeadPicture = true;
      return block;
    }
    return { ...block, duplicate: true };
  });

  return { blocks: result, hideLeadPicture };
}

function readerBlocks(value, leadUrl = '') {
  return dedupeArticlePictures({ blocks: value.blocks, pictures: value.pictures, leadUrl });
}

/** @param {import('../../contract.mjs').ModuleContext} ctx */
export async function openArticles(ctx, { maxFolderBytes = MAX_FOLDER_BYTES } = {}) {
  const dir = path.join(ctx.dataDir, ARTICLES_DIR);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const known = new Map();
  const working = new Map();
  const hosts = new Map();
  const pauses = new Map();
  const evidence = new Map();
  /** Texts whose site says not to store them: held in memory while Counterphase runs, so that the summary reads what is on the screen. */
  const unstored = new Set();
  const linked = new Map();
  const failed = new Map();
  const backgroundChecked = new Map();
  const isOpen = (id) => ctx.store.hasItem(id) && !ctx.store.privacy.isPrivate(id);
  const remember = (id, value, bytes, { isStored = true } = {}) => {
    if (isStored) known.set(id, { minutes: value.minutes, at: value.at || 0, until: value.cache?.until ?? Infinity, address: value.from || value.url, bytes });
    const text = wordsOfBlocks(value.blocks);
    const record = { url: value.url, type: 'article', text,
      ...(value.final ? { finalUrl: value.final } : {}), ...value.story,
      ...(value.from ? { articleUrl: value.final || value.from } : {}) };
    evidence.set(id, record);
    if (!isStored) return;
    unstored.delete(id);
    const prose = value.blocks.filter(({ type }) => type === 'p').map(({ runs }) => runs.map(({ text }) => text).join('')).join('\n');
    ctx.store.rememberStoryArticle?.(id, { ...record, text: prose });
    if (value.link) linked.set(id, { ...value.link, lead: value.lead });
    else linked.delete(id);
  };

  const fileOf = (id) => path.join(dir, `${id}.json`);

  async function read(id) {
    try {
      const value = JSON.parse(await fs.readFile(path.join(dir, `${id}.json`), 'utf8'));
      return value.format === FORMAT && Array.isArray(value.blocks) ? value : null;
    } catch {
      return null;
    }
  }

  async function drop(id) {
    known.delete(id);
    unstored.delete(id);
    evidence.delete(id);
    ctx.store.rememberStoryArticle?.(id, null);
    linked.delete(id);
    await fs.rm(fileOf(id), { force: true });
  }

  async function trim(keep) {
    let bytes = [...known.values()].reduce((sum, value) => sum + value.bytes, 0);
    if (bytes <= maxFolderBytes && known.size <= MAX_ARTICLES) return;
    const oldest = [...known].filter(([id]) => id !== keep).map(([id, value]) => {
      const item = ctx.doors.person.getItem(id);
      return { id, bytes: value.bytes, saved: isSaved(item), read: Boolean(item?.state?.read), date: item?.publishedAt ?? value.at };
    // What the person saved goes last.
    }).sort((a, b) => Number(a.saved) - Number(b.saved) || Number(a.read) - Number(b.read) || a.date - b.date);
    for (const entry of oldest) {
      if (bytes <= maxFolderBytes && known.size <= MAX_ARTICLES) break;
      bytes -= entry.bytes;
      await drop(entry.id);
    }
  }

  for (const name of await fs.readdir(dir)) {
    const id = NAME_RE.exec(name)?.[1];
    const size = id && isOpen(id) ? (await fs.stat(fileOf(id)).catch(() => null))?.size : 0;
    const value = size && size <= maxFolderBytes ? await read(id) : null;
    if (value) remember(id, value, size);
    else await fs.rm(path.join(dir, name), { force: true });
  }
  await trim();

  const answerOf = (value, item = null) => {
    const leadUrl = item?.picture || value.lead || value.picture || '';
    const { blocks, hideLeadPicture } = readerBlocks(value, leadUrl);
    return {
      ...(value.frameBlocked ? { frameBlocked: true } : {}),
      ...(value.link ? { link: value.link } : {}),
      state: 'ready',
      blocks,
      hideLeadPicture,
      minutes: value.minutes,
    };
  };

  async function save(item, value, { changed }) {
    if (!isOpen(item.id)) return { state: 'failed' };
    const data = JSON.stringify(value);
    const bytes = Buffer.byteLength(data);
    if (value.cache.noStore || bytes > maxFolderBytes) {
      const before = evidence.get(item.id)?.text;
      if (known.has(item.id)) await drop(item.id);
      if (value.cache.noStore) {
        remember(item.id, value, bytes, { isStored: false });
        unstored.delete(item.id);
        unstored.add(item.id);
        if (unstored.size > MAX_UNSTORED) await drop(unstored.values().next().value);
        if (evidence.get(item.id)?.text !== before) {
          ctx.store.touch();
          try { ctx.store.events.emit(EVENTS.articleStored, { id: item.id }); } catch { /* The text is here. */ }
        }
      }
      return answerOf(value, item);
    }
    const temporary = fileOf(item.id) + '.tmp';
    try {
      await fs.writeFile(temporary, data, { mode: 0o600 });
      if (!isOpen(item.id)) return { state: 'failed' };
      await fs.rename(temporary, fileOf(item.id));
      if (!isOpen(item.id)) {
        await drop(item.id);
        return { state: 'failed' };
      }
      remember(item.id, value, bytes);
    } finally {
      await fs.rm(temporary, { force: true });
    }
    await trim(item.id);
    if (!isOpen(item.id)) return { state: 'failed' };
    if (changed && known.has(item.id)) {
      ctx.store.touch();
      try { ctx.store.events.emit(EVENTS.articleStored, { id: item.id }); } catch { /* The text is already stored. */ }
    }
    return answerOf(value, item);
  }

  function rememberRefusal(address, page) {
    const host = siteOf(address);
    if (page.pause || ['paid', 'refused'].includes(page.state)) {
      if (pauses.size >= 500 && !pauses.has(host)) pauses.delete(pauses.keys().next().value);
      pauses.set(host, { until: page.pause || ctx.now() + RETRY_AFTER_MS, required: Boolean(page.pause) });
    }
  }

  async function load(item, { address, isLinked }, previous, { signal }) {
    if (!isOpen(item.id) || signal?.aborted) return { state: 'failed' };
    const page = await fetchPage(ctx, address, { title: isLinked ? '' : item.title, previous: previous?.extractor === EXTRACTOR ? previous : undefined, signal });
    const { article, final, cache } = page;
    if (!isOpen(item.id) || signal?.aborted) return { state: 'failed' };
    rememberRefusal(address, page);
    if (page.state === 'unchanged') return save(item, { ...previous, cache }, { changed: false });
    const policy = page.frameBlocked && !isLinked ? { frameBlocked: true } : {};
    const link = isLinked ? linkOf(address, { url: final, title: article?.pageTitle, site: article?.site }) : undefined;
    const about = link ? { link } : {};
    if (page.state === 'failed' && previous && !/no-cache|must-revalidate/i.test(previous.cache?.control || '')) return answerOf(previous, item);
    const feedWords = isLinked ? 0 : String(item.body || '').split(/\s+/).length;
    if (['ready', 'short'].includes(page.state) && article?.blocks?.length && isOnlyPreview(article.blocks, isLinked ? '' : item.body)) {
      if (previous) await drop(item.id);
      // Shown only where it says more than the feed did: a longer text of the feed is never replaced by a shorter one.
      const isLonger = !isLinked && wordsOfBlocks(article.blocks).length > String(item.body || '').length;
      return { ...policy, ...about, state: 'preview', ...(isLonger ? { blocks: article.blocks.filter(({ type }) => type !== 'picture') } : {}) };
    }
    const state = page.state === 'ready' && article.words < feedWords * 0.6 ? 'short' : page.state;
    if (state !== 'ready') {
      if (previous && state !== 'failed') await drop(item.id);
      return { ...policy, ...about, state, ...(page.reason ? { reason: page.reason } : {}) };
    }
    const lead = isLinked && !item.picture && article.picture ? { lead: article.picture } : {};
    return save(item, { ...policy, ...about, ...lead, ...(article.picture ? { picture: article.picture } : {}), format: FORMAT, extractor: EXTRACTOR, url: item.url, final, cache,
      ...(article.canonical ? { story: { canonical: article.canonical } } : {}),
      ...(isLinked ? { from: address } : {}), at: ctx.now(), blocks: article.blocks,
      pictures: article.pictures, minutes: minutesOf(article.words) }, { changed: true });
  }

  async function inSiteTurn(address, options, work) {
    let host;
    try { host = siteOf(address); } catch { return { state: 'failed', reason: 'invalid_url' }; }
    while (hosts.has(host)) {
      if (options.background || options.signal?.aborted) return { state: 'failed' };
      await hosts.get(host);
    }
    if (options.signal?.aborted) return { state: 'failed' };
    const pause = pauses.get(host);
    if ((options.background || pause?.required) && pause?.until > ctx.now()) return { state: 'refused' };
    const turn = work();
    hosts.set(host, turn.catch(() => {}));
    try { return await turn; } finally { hosts.delete(host); }
  }

  function candidate(item, address) {
    if (!address || !isOpen(item.id) || item.state?.localLabel?.localOnly) return false;
    try {
      const host = siteOf(address);
      return !hosts.has(host) && !(pauses.get(host)?.until > ctx.now())
        && !working.has(item.id) && !(failed.get(item.id)?.until > ctx.now())
        && backgroundChecked.get(item.id) !== address
        && known.get(item.id)?.address !== address;
    } catch {
      return false;
    }
  }

  return {
    /** Whether it can be read without asking its site. @param {string} id */
    has: (id) => known.has(id),
    /** @param {any} item @returns {Promise<Answer>} */
    canPrefetch: (item) => candidate(item, addressOf(item).address),
    /** A link the person opened. */
    openPage: (address, signal) => inSiteTurn(address, { signal }, async () => {
      const page = await fetchPage(ctx, address, { signal, opened: true });
      // A tracker passes on to many sites: what one of them refused says nothing about the others.
      rememberRefusal(page.final || address, page);
      return page;
    }),
    async get(item, options = {}) {
      const where = addressOf(item);
      if (!where.address || !isOpen(item.id) || item.state?.localLabel?.localOnly) return { state: 'short' };
      if (working.has(item.id)) return working.get(item.id);
      async function get() {
        let previous = known.has(item.id) ? await read(item.id) : null;
        if (!isOpen(item.id)) return { state: 'short' };
        if (previous && (previous.url !== item.url || (previous.from || previous.url) !== where.address || isWallAddress(previous.final, where.address))) {
          await drop(item.id);
          previous = null;
        }
        // A saved item is read from here, so that its site is not needed again.
        if (previous && ((previous.cache?.until ?? Infinity) > ctx.now() || isSaved(item))) return answerOf(previous, item);
        const before = failed.get(item.id);
        if (before?.address === where.address && before.until > ctx.now()) return before.answer;
        return inSiteTurn(where.address, options, async () => {
          const answer = await load(item, where, previous, options);
          if (options.background && !options.signal?.aborted) backgroundChecked.set(item.id, where.address);
          if (!['ready', 'failed'].includes(answer.state)) {
            if (failed.size >= 500) failed.delete(failed.keys().next().value);
            failed.set(item.id, { address: where.address, answer, until: ctx.now() + RETRY_AFTER_MS });
          }
          return answer;
        });
      }
      const task = get().catch(() => ({ state: 'failed', reason: 'storage' })).finally(() => working.delete(item.id));
      working.set(item.id, task);
      return task;
    },

    /** What is stored here, or `none`. Nothing is asked of a site. @param {any} item @returns {Promise<Answer | { state: 'none' }>} */
    async kept(item) {
      const value = known.has(item.id) && isOpen(item.id) ? await read(item.id) : null;
      return value && value.url === item.url ? answerOf(value, item) : { state: 'none' };
    },

    /** The address of a picture in the text. It stays on the server. @param {string} id @param {number} n */
    pictureOf: async (id, n) => (known.has(id) ? (await read(id))?.pictures[n] : undefined),
    evidenceOf: ({ id, sourceUrl }) => isOpen(id) && evidence.get(id)?.url === sourceUrl ? evidence.get(id) : undefined,
    minutesOf: (id) => known.get(id)?.minutes,
    /** What the article that a post links to is, once it was fetched. @param {string} id */
    linkOf: (id) => linked.get(id),
    /** The picture of that article, for a post without one of its own. It stays on the server. @param {string} id */
    leadOf: (id) => linked.get(id)?.lead,
    /** @param {string[]} ids */
    async forget(ids) {
      for (const id of ids) {
        failed.delete(id);
        backgroundChecked.delete(id);
        linked.delete(id);
        if (known.has(id) || unstored.has(id)) await drop(id);
      }
    },
    /** Bytes currently stored in the on-disk article cache folder. */
    size: () => folderSize(dir),
    /** Clear all cached article files; items and saved text stay untouched. */
    async clear() {
      known.clear();
      unstored.clear();
      evidence.clear();
      linked.clear();
      failed.clear();
      backgroundChecked.clear();
      const names = await fs.readdir(dir).catch(() => []);
      for (const name of names) await fs.rm(path.join(dir, name), { recursive: true, force: true }).catch(() => {});
    },
  };
}

const isSaved = (item) => Boolean(item?.saved || item?.state?.saved);

export const minutesOf = (words) => Math.max(1, Math.round(words / 230));
