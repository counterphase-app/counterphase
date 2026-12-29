/** Reading in place: pictures, the text of an article, where the person stopped, and what they highlighted. */
import crypto from 'node:crypto';

import { EVENTS } from '../../contract.mjs';
import { CounterphaseError } from '../../errors.mjs';
import { cleanLine, safeHttpUrl } from '../../text.mjs';
import { openArticles } from './articles.mjs';
import { createDestinations } from './destinations.mjs';
import { createFetchAhead } from './prefetch.mjs';
import { addressName, isAddressName, isSectionName, openIcons, siteOf } from './icons.mjs';
import { createSavedLinks } from './links.mjs';
import { ITEM_RE, openMarks } from './marks.mjs';
import { openPictures } from './pictures.mjs';
import { createPlayer } from './player.mjs';

const wordsOf = (runs) => runs.map(({ text }) => text).join('');
/** One block of an article as plain text. @param {import('./article.mjs').Block} block */
function readBlock(block) {
  if (block.type === 'quote') return block.parts.map(wordsOf).join('\n');
  if (block.type === 'list') return block.items.map((runs) => `- ${wordsOf(runs)}`).join('\n');
  if (block.type === 'code') return block.text;
  return block.type === 'picture' ? '' : wordsOf(block.runs);
}

const onlyAsk = (by) => {
  if (by !== 'ask') throw new CounterphaseError('Only the person can do this, on the page.', 'not_allowed');
};
const bare = (text) => String(text || '').replace(/\s+/g, '');

/** @type {import('../../contract.mjs').ServerModule} */
/** A picture inside a social post: `post-image-0`, the same one larger as `post-full-0`, or of what it quotes or links to. */
function postPicture(post, part) {
  const [, size, n] = /^post-(image|full)-([0-3])$/.exec(part) || [];
  const image = size && post?.images?.[n];
  if (image) return size === 'full' ? image.full || image.url : image.url;
  return { 'post-link': post?.linkPicture, 'post-quote': post?.quote?.picture, 'post-quote-avatar': post?.quote?.avatar }[part];
}

export default {
  id: 'reading',
  async start(ctx) {
    const [pictures, articles, marks, icons] = await Promise.all([openPictures(ctx), openArticles(ctx), openMarks(ctx), openIcons(ctx)]);
    /**
     * A feed whose title only names a part of its site ("International Homepage"), or that has none, is called by the
     * site's own name, and until that is known by its address. Initials and picture go with the name. Empty: keep the title.
     */
    const sourceName = (item, title) => {
      if (!isSectionName(title) && !isAddressName(title, item)) return '';
      const origin = siteOf(item);
      return origin ? icons.nameOf(origin) || addressName(origin) : '';
    };
    ctx.store.setSourceNames?.(sourceName);
    /** The site's picture, and with the same request its name. Only for a public source. */
    const iconOf = async (item) => {
      const source = item.feedUrl || item.sourceId;
      if (ctx.store.privacy.isPrivate(item.id) || (source && !ctx.store.privacy.isSourceOpen(source))) return null;
      const origin = siteOf(item);
      const before = origin ? icons.nameOf(origin) : '';
      const picture = await icons.get(item);
      if (origin && icons.nameOf(origin) !== before) {
        const title = await nameSource(item);
        const name = sourceName(item, title);
        if (name) ctx.store.events.emit(EVENTS.sourceNamed, { was: title, now: name });
        ctx.store.touch();
      }
      return picture;
    };
    /** Nothing is left of a source that was removed or made private. */
    const pruneIcons = async () => {
      const followed = new Set((await ctx.getFeeds()).map(({ url }) => url));
      await icons.prune((source) => (followed.has(source) || source.startsWith('saved:')) && ctx.store.privacy.isSourceOpen(source));
    };
    const onMadePrivate = () => void pruneIcons().catch(() => {});
    // Where the person stopped is theirs, so it stays with an item that they keep.
    const forget = ({ ids, kept }) => void Promise.all([pictures.forget(ids), articles.forget(ids), kept && marks.forget(ids.filter((id) => !kept.includes(id)))]).catch(() => {});
    /** A highlight on something of a removed account is the person's own, like a note. Where they stopped in it is not needed any more. */
    const forgetSource = async ({ ids, own = [] }) => {
      const stays = new Set(own);
      const lost = marks.forget(ids.filter((id) => !stays.has(id)));
      for (const { id, item } of marks.highlights()) if (stays.has(item)) ctx.store.setBasis('highlight', id, [item]);
      await Promise.all([lost, marks.forgetPlaces(own), pictures.forget(ids), articles.forget(ids)]);
    };
    const onSourceRemoved = (event) => void Promise.all([forgetSource(event), pruneIcons()]).catch(() => {});
    const forgetPlaces = ({ ids }) => void marks.forgetPlaces(ids).catch(() => {});
    const player = createPlayer(ctx, marks);
    const links = createSavedLinks(ctx);
    const destinations = createDestinations(ctx, articles.openPage);
    const fetchAhead = createFetchAhead(ctx, articles);
    const leave = (source) => void player.forgetSource(source).catch(() => {});
    ctx.store.events.on(EVENTS.sourceLeaving, leave);
    ctx.store.events.on(EVENTS.madePrivate, forget);
    ctx.store.events.on(EVENTS.madePrivate, onMadePrivate);
    ctx.store.events.on(EVENTS.sourceRemoved, onSourceRemoved);
    ctx.store.events.on(EVENTS.historyCleared, forgetPlaces);

    function find(id, door) {
      const item = typeof id === 'string' ? door.getItem(id) : null;
      if (!item) throw new CounterphaseError('That is no longer here.', 'not_found');
      return item;
    }

    /** Of an article, when its site gives it. Otherwise nothing, and the feed has what there is. Without `mayFetch` only what
     *  is here already: a site hears which of its articles are fetched, and a text must not decide that through the agent. */
    const wholeText = async (item, mayFetch) => {
      if (!mayFetch) return articles.evidenceOf({ id: item.id, sourceUrl: item.url })?.text || '';
      return articles.get(item).then(({ blocks = [] }) => blocks.map(readBlock).filter(Boolean).join('\n\n'), () => '');
    };

    /** Without `part` it is the picture above the article. `address` is for a file of the person's own. */
    const picturesOf = async (item) => {
      const kept = articles.minutesOf(item.id) === undefined ? {} : await articles.get(item).catch(() => ({}));
      const blocks = (kept.blocks || []).filter((block) => block.type === 'picture' && !block.duplicate);
      const lead = kept.hideLeadPicture ? '' : item.picture || '';
      return [
        ...(lead ? [{ words: '', address: lead }] : []),
        ...await Promise.all(blocks.map(async ({ n, alt, caption }) => ({ part: n, words: caption || alt || '', address: await articles.pictureOf(item.id, n) || '' }))),
      ];
    };

    const nameSource = async (item) => (await ctx.getFeeds()).find(({ url }) => url === item.feedUrl)?.title || item.sourceLabel || item.author || '';

    // All of these are only for the page. An agent has no use for them, and should not make this server fetch things.
    return {
      routes: [
        { method: 'GET', path: '/api/reading/picture', door: 'person', handle: async ({ query, door }) => {
          if (query.get('size') === 'icon') {
            // A row can ask for its icon just after the item went (Less, done, removed): then quietly no icon.
            const id = query.get('id');
            const item = typeof id === 'string' ? door.getItem(id) : null;
            return { body: { picture: item ? await iconOf(item) : null } };
          }
          const item = find(query.get('id'), door);
          const part = query.get('part');
          const address = part === 'avatar' ? item.extra?.avatar : part?.startsWith('post-') ? postPicture(item.extra?.post, part) : part === null ? item.picture || articles.leadOf(item.id) : await articles.pictureOf(item.id, Number(part));
          const { picture, needsConnection, reason } = await pictures.getWithStatus(item.id, address, query.get('size') === 'large' ? 'large' : 'small');
          return { body: { picture, ...(needsConnection ? { needsConnection: true } : {}),
            // `needsConnection` already says that the site could not be reached.
            ...(reason && !(needsConnection && reason === 'unreachable') ? { reason } : {}) } };
        } },
        { method: 'GET', path: '/api/reading/article', door: 'person', handle: async ({ query, door }) => {
          const item = find(query.get('id'), door);
          // An article, or a post that shares one. `get` knows which, and says `short` for anything else.
          if (!query.get('kept')) return { body: await articles.get(item) };
          // What is stored already, also as plain words for the person's own file.
          const kept = await articles.kept(item);
          return { body: kept.state === 'ready' ? { ...kept, text: kept.blocks.map(readBlock).filter(Boolean).join('\n\n') } : kept };
        } },
        { method: 'POST', path: '/api/reading/destination', door: 'person', onlyPage: true,
          handle: async ({ body, signal }) => ({ body: await destinations.get(body?.url, signal) }) },
        { method: 'POST', path: '/api/reading/destination-picture', door: 'person', onlyPage: true,
          handle: async ({ body }) => ({ body: await destinations.picture(body || {}) }) },
        { method: 'POST', path: '/api/reading/fetch-ahead', door: 'person', onlyPage: true,
          handle: async (request) => { await fetchAhead.tick(request); return { body: { ok: true } }; } },
        { method: 'POST', path: '/api/reading/place', door: 'person', handle: async ({ body, door }) => {
          const item = find(body?.id, door);
          const { block, progress } = body;
          if (!Number.isInteger(block) || block < 0 || block > 5000 || !(progress >= 0 && progress <= 1)) throw new CounterphaseError('That is not a place in a text.', 'invalid_request');
          await marks.setPlace(item.id, { block, progress: Math.round(progress * 1000) / 1000, at: ctx.now() });
          return { body: { ok: true } };
        } },
        { method: 'GET', path: '/api/reading/highlights', door: 'person', handle: async () => ({ body: { highlights: marks.highlights(), changes: marks.changes() } }) },
        { method: 'POST', path: '/api/reading/highlight', door: 'person', handle: async ({ body, door }) => {
          const item = typeof body?.item === 'string' ? door.getItem(body.item) : null;
          // Undo can bring one back when its item has gone from the feed. Then the page still knows what it was.
          const { title, source, url } = item ? { ...item, source: await nameSource(item) } : body || {};
          const link = safeHttpUrl(url);
          if (!ITEM_RE.test(body?.item || '') || !title) throw new CounterphaseError('That is no longer here.', 'not_found');
          await marks.putHighlight(body, { title: cleanLine(title, 500), source: cleanLine(source, 200), ...(link ? { url: link } : {}) });
          return { body: { changes: marks.changes() } };
        } },
        // These two are for the person, by Ask. Any other program is refused.
        { method: 'POST', path: '/api/reading/text', door: 'agents', handle: async ({ body, by, door }) => {
          onlyAsk(by);
          const item = find(body?.id, door);
          const mayFetch = body.mayFetch === true;
          if (!mayFetch) return { body: { text: await wholeText(item, false) } };
          const { blocks = [], state } = await articles.get(item).catch(() => ({ state: 'failed' }));
          // The site gave no more than a preview, or nothing: the agent hears that with what there is.
          const isPreview = ['preview', 'paid', 'refused', 'gone', 'browser', 'failed'].includes(state);
          return { body: { text: blocks.map(readBlock).filter(Boolean).join('\n\n'), ...(isPreview ? { isPreview } : {}) } };
        } },
        // The pictures of an article that is open, for an answer about it. Of one that is not here yet there are none.
        { method: 'POST', path: '/api/reading/pictures', door: 'agents', handle: async ({ body, by, door }) => {
          onlyAsk(by);
          const item = find(body?.id, door);
          if (ctx.store.privacy.isPrivate(item.id)) return { body: { pictures: [] } };
          return { body: { pictures: await picturesOf(item) } };
        } },
        // For a connected agent: only an article that is stored here. Nothing is fetched.
        { method: 'GET', path: '/api/reading/stored', door: 'agents', handle: async ({ query, door }) => ({ body: { text: await wholeText(find(query.get('id'), door), false) } }) },
        { method: 'POST', path: '/api/reading/asked', door: 'agents', handle: async ({ body, by, door }) => {
          onlyAsk(by);
          const item = find(body?.item, door);
          const quote = typeof body.quote === 'string' ? body.quote.trim() : '';
          const whole = await wholeText(item, body.mayFetch === true);
          if (!quote || ![item.body, item.excerpt, whole].some((text) => bare(text).includes(bare(quote)))) throw new CounterphaseError('Those words are not in the item. Use its exact words.', 'not_found');
          const id = `hl-${crypto.randomBytes(8).toString('hex')}`;
          const link = safeHttpUrl(item.url);
          await marks.putHighlight({ id, item: item.id, quote }, { title: cleanLine(item.title, 500), source: cleanLine(await nameSource(item), 200), ...(link ? { url: link } : {}) });
          const key = `highlight:${id}`;
          ctx.store.recordChange({ kind: 'highlighted', by, label: 'Highlighted', title: cleanLine(item.title, 200), before: { [key]: null }, after: { [key]: id }, undo: { path: '/api/reading/highlight/remove', body: { id, isUntouched: true } } });
          return { body: { id } };
        } },
        { method: 'POST', path: '/api/reading/highlight/remove', door: 'person', handle: async ({ body }) => {
          // Undo of what Ask did. A note that the person wrote on it since stays, and so does the highlight.
          if (body?.isUntouched && marks.highlights().some(({ id, note }) => id === body.id && note)) throw new CounterphaseError('You wrote a note on this highlight, so it stays. You can remove it in the text.', 'conflict');
          const from = marks.highlights().find(({ id }) => id === body?.id)?.item;
          await marks.removeHighlight(String(body?.id), { isWish: body?.isWish === true });
          // The last thing of theirs on an item of a removed account.
          if (from) ctx.store.changeOwn(from);
          return { body: { changes: marks.changes() } };
        } },
        { method: 'POST', path: '/api/reading/queue', door: 'person', handle: async ({ body, door }) => {
          await player.changeQueue(body || {}, door);
          return { body: { queue: player.queue(door) } };
        } },
        { method: 'POST', path: '/api/reading/speed', door: 'person', handle: async ({ body, door }) => {
          await player.saveSpeed(body || {}, door);
          return { body: { ok: true } };
        } },
        // Agents' door: save links from chat into Saved / Read later, or mark existing items consumed.
        { method: 'POST', path: '/api/reading/save-links', door: 'agents', handle: async (request) => ({ body: await links.saveLinks(request) }) },
        { method: 'POST', path: '/api/reading/mark-consumed', door: 'agents', handle: async (request) => ({ body: await links.markConsumed(request) }) },
      ],
      articleTextOf: (item) => articles.evidenceOf({ id: item.id, sourceUrl: item.url })?.text,
      caches: () => [
        { id: 'articles', name: 'Cached articles', note: 'Saved article text fetched for Reader view. Fetched again if you open them.', size: () => articles.size(), clear: () => articles.clear() },
        { id: 'site-icons', name: 'Cached site icons', note: 'The small pictures and names of the sites you follow. Fetched again if needed.', size: () => icons.size(), clear: async () => {
          await icons.clear();
          ctx.store.touch();
        } },
        { id: 'pictures', name: 'Cached pictures', note: 'Images stored locally for feeds and articles. Fetched again if needed.', size: () => pictures.size(), clear: () => pictures.clear() },
      ],
      // Only for the page. Of the highlights it is a number.
      status: (door) => (door.name === 'person' ? { highlights: marks.changes(), queue: player.queue(door) } : {}),
      findable: () => ({
        key: String(marks.changes()),
        list: () => marks.highlights().map(({ id, item, quote, note, title, source, at }) => ({ id, kind: 'highlight', title: cleanLine(quote, 200), note, text: `${quote} ${title} ${source}`, source: title, at, item })),
      }),
      decorate: (items) => items.map((item) => {
        const readMinutes = articles.minutesOf(item.id);
        const place = marks.placeOf(item.id);
        // When it was read is kept beside the place, for "In progress".
        const readPlace = place && { block: place.block, progress: place.progress };
        const readPlaceAt = Number.isFinite(place?.at) ? { readPlaceAt: place.at } : {};
        const playSpeed = player.speedOf(item);
        const storyText = articles.evidenceOf(item);
        // What a post links to, so that its row can name the article. Never the addresses of pictures.
        const { lead, ...linked } = (!ctx.store.privacy.isPrivate(item.id) && articles.linkOf(item.id)) || {};
        const linkedArticle = linked.url ? { linkedArticle: linked, ...(lead && !item.hasPicture ? { hasPicture: true, pictureIsLinked: true } : {}) } : null;
        return storyText || readMinutes || readPlace || playSpeed || linkedArticle ? { ...item, ...(storyText ? { storyText } : {}), ...(readMinutes ? { readMinutes } : {}), ...(readPlace ? { readPlace, ...readPlaceAt } : {}), ...(playSpeed ? { playSpeed } : {}), ...linkedArticle } : item;
      }),
      async stop() {
        await fetchAhead.stop();
        ctx.store.events.off(EVENTS.sourceLeaving, leave);
        ctx.store.events.off(EVENTS.madePrivate, forget);
        ctx.store.events.off(EVENTS.madePrivate, onMadePrivate);
        ctx.store.setSourceNames?.();
        ctx.store.events.off(EVENTS.sourceRemoved, onSourceRemoved);
        ctx.store.events.off(EVENTS.historyCleared, forgetPlaces);
      },
    };
  },
};
