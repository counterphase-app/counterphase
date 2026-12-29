import { podcastSource } from '../../../src/player/playable.js';
import { isVideoItem } from '../../../src/shared/itemType.js';
/** Podcast chapters, and the place where the person stopped listening or watching. */
import { CounterphaseError } from '../../errors.mjs';
import { EVENTS } from '../../contract.mjs';
import { parseChaptersJson } from '../../feed-parser.mjs';
import { MAX_OPENED_REDIRECTS } from '../../safe-fetch.mjs';
import { mayHaveId3Chapters } from '../../../src/player/chapter-media.js';
import { readId3Chapters } from './id3-chapters.mjs';

const MAX_POSITIONS = 500;
const MAX_CACHED_CHAPTERS = 100;
const WITH_POSITION = ['podcast', 'video'];
const MAX_POSITION_SEC = 48 * 3600;
const NON_AUDIO_CONTENT_TYPE = /^(?:text\/|application\/(?:json|xml|xhtml\+xml))/i;

function safeResolvedHttps(address) {
  try {
    const parsed = new URL(address);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password ? parsed.href : null;
  } catch {
    return null;
  }
}

/**
 * @param {import('../../contract.mjs').ModuleContext} ctx
 * @param {Awaited<ReturnType<typeof import('./settings.mjs').openSettings>>} settings
 */
export function createPlayback(ctx, settings) {
  /** @type {Map<string, Promise<{ startSec: number, title: string }[]>>} */
  const cache = new Map();
  /** @type {Map<string, Promise<{ url: string | null, insecure?: boolean }>>} */
  const resolvingAudio = new Map();

  const keepOnly = (record, ids) => Object.fromEntries(Object.entries(record || {}).filter(([id]) => ids.includes(id)));
  ctx.store.events.on(EVENTS.historyCleared, ({ ids }) => void settings.update((value) => {
    const left = Object.keys(value.positions).filter((id) => !ids.includes(id));
    const historyLeft = Object.keys(value.history || {}).filter((id) => !ids.includes(id));
    return {
      ...value,
      positions: keepOnly(value.positions, left),
      positionsAt: keepOnly(value.positionsAt, left),
      watched: value.watched.filter(id => !ids.includes(id)),
      history: keepOnly(value.history, historyLeft),
    };
  }).catch(() => {}));

  /** @param {import('../../door.mjs').Door} door */
  function playable(id, door, kinds) {
    const item = typeof id === 'string' ? door.getItem(id) : null;
    if (!kinds.includes(isVideoItem(item) ? 'video' : item?.kind)) throw new CounterphaseError('That episode is no longer in your feed.', 'not_found');
    return item;
  }

  async function loadChapters(url) {
    const answer = await ctx.fetchFn(url, { headers: { Accept: 'application/json+chapters, application/json' }, maxBytes: 1024 * 1024 });
    return answer.status === 200 ? parseChaptersJson(answer.body) : [];
  }

  function cached(key, load) {
    if (!cache.has(key)) {
      if (cache.size >= MAX_CACHED_CHAPTERS) cache.delete(cache.keys().next().value);
      const request = load().catch(() => {
        if (cache.get(key) === request) cache.delete(key);
        return [];
      });
      cache.set(key, request);
    }
    return cache.get(key);
  }

  const FINISHED_SHARE = 0.95;

  return {
    /** Feed chapters on opening. Only check the enclosure when playback has been requested. */
    async chapters(id, door, { embedded = false } = {}) {
      const { media } = playable(id, door, ['podcast']);
      if (media?.chaptersUrl) {
        const json = await cached(`json:${media.chaptersUrl}`, () => loadChapters(media.chaptersUrl));
        if (json.length) return json;
      }
      if (media?.chapters?.length) return media.chapters;
      if (embedded && mayHaveId3Chapters(media)) {
        return cached(`id3:${media.url}`, () => readId3Chapters(media.url, ctx.fetchFn));
      }
      return [];
    },

    /**
     * Follow a podcast enclosure's HTTPS redirect chain on the server (e.g. when a browser content blocker blocks an
     * intermediate tracking host like podtrac or mgln.ai). Never weakens HTTPS-only or downloads the audio body.
     */
    async resolveAudio(id, door) {
      const { media } = playable(id, door, ['podcast']);
      const startUrl = podcastSource(media?.url);
      if (!startUrl) return { url: null };
      if (!startUrl.startsWith('https://')) return { url: null, insecure: true };
      const existing = resolvingAudio.get(startUrl);
      if (existing) return existing;
      const run = (async () => {
        try {
          const answer = await ctx.fetchFn(startUrl, {
            prefixBytes: 1,
            maxBytes: 1,
            timeoutMs: 8000,
            maxRedirects: MAX_OPENED_REDIRECTS,
            httpsOnly: true,
          });
          if (answer.status !== 200 && answer.status !== 206) return { url: null };
          const contentType = String(answer.headers?.['content-type'] || '').trim();
          if (contentType && NON_AUDIO_CONTENT_TYPE.test(contentType)) return { url: null };
          const resolved = safeResolvedHttps(answer.url || startUrl);
          return { url: resolved };
        } catch (err) {
          if (err instanceof CounterphaseError && err.code === 'invalid_url') {
            return { url: null, insecure: true };
          }
          return { url: null };
        } finally {
          if (resolvingAudio.get(startUrl) === run) resolvingAudio.delete(startUrl);
        }
      })();
      resolvingAudio.set(startUrl, run);
      return run;
    },

    async savePosition({ id, positionSec, watched, finished, durationSec }, door, by = 'person') {
      const item = playable(id, door, WITH_POSITION);
      if (!Number.isFinite(positionSec) || positionSec < 0 || positionSec > MAX_POSITION_SEC) {
        throw new CounterphaseError('That is not a valid position.', 'invalid_request');
      }
      const now = ctx.now?.() ?? Date.now();
      await settings.update((value) => {
        const { [id]: _previous, ...others } = value.positions;
        const kept = Object.entries(others).slice(-(MAX_POSITIONS - 1));
        const position = Math.floor(positionSec);
        const prevHist = value.history?.[id];
        const dur = Number.isFinite(durationSec) && durationSec > 0
          ? Math.round(durationSec)
          : (item.durationSec || prevHist?.durationSec || 0);
        const isDone = Boolean(
          finished === true
          || (isVideoItem(item) && by !== 'agent' && watched === true)
          || (dur > 0 && position >= dur * FINISHED_SHARE),
        );
        const activePos = position >= 1 && finished !== true ? position : 0;
        const positions = Object.fromEntries(activePos ? [...kept, [id, activePos]] : kept);
        const positionsAt = { ...keepOnly(value.positionsAt, Object.keys(positions)), ...(activePos ? { [id]: now } : {}) };
        const completed = isVideoItem(item) && by !== 'agent' && isDone
          ? [...value.watched.filter(entry => entry !== id), id].slice(-MAX_POSITIONS)
          : value.watched;
        let history = value.history || {};
        if (by !== 'agent' && (activePos >= 1 || isDone || prevHist)) {
          const { [id]: _oldHist, ...restHist } = history;
          const keptHist = Object.entries(restHist).slice(-(MAX_POSITIONS - 1));
          const entry = {
            positionSec: isDone ? 0 : activePos,
            lastPlayedAt: now,
            finished: isDone,
            ...(isDone ? { finishedAt: now } : {}),
            ...(dur > 0 ? { durationSec: dur } : {}),
          };
          history = Object.fromEntries([...keptHist, [id, entry]]);
        }
        return { ...value, positions, positionsAt, watched: completed, history };
      });
      // Their other devices show it too.
      ctx.store.touch();
      if (by !== 'agent') ctx.store.noteUse(id, 'played', { positionSec });
    },

    /** `clear-position` forgets how far they were and keeps it in the history. `restore-position` is the Undo of that. */
    async updateHistory({ id, action, positionSec, positionAt }, door) {
      if (!['mark-played', 'remove', 'clear-position', 'restore-position'].includes(action)) {
        throw new CounterphaseError('Choose mark-played, remove, clear-position or restore-position.', 'invalid_request');
      }
      const item = playable(id, door, WITH_POSITION);
      const now = ctx.now?.() ?? Date.now();
      const isRestored = action === 'restore-position';
      if (isRestored && (!Number.isFinite(positionSec) || positionSec < 1 || positionSec > MAX_POSITION_SEC)) {
        throw new CounterphaseError('That is not a valid position.', 'invalid_request');
      }
      await settings.update((value) => {
        const { [id]: _pos, ...restPos } = value.positions;
        const positionsAt = keepOnly(value.positionsAt, Object.keys(restPos));
        const { [id]: prevHist, ...restHist } = value.history || {};
        if (action === 'remove') {
          return {
            ...value,
            positions: restPos,
            positionsAt,
            watched: value.watched.filter((entry) => entry !== id),
            history: restHist,
          };
        }
        if (action === 'clear-position' || isRestored) {
          const known = prevHist?.lastPlayedAt || value.positionsAt?.[id] || 0;
          const at = isRestored && Number.isFinite(positionAt) && positionAt > 0 ? Math.min(positionAt, now) : known || now;
          const sec = isRestored ? Math.floor(positionSec) : 0;
          return {
            ...value,
            positions: isRestored ? Object.fromEntries([...Object.entries(restPos).slice(-(MAX_POSITIONS - 1)), [id, sec]]) : restPos,
            positionsAt: isRestored ? { ...positionsAt, [id]: at } : positionsAt,
            history: { ...restHist, [id]: { ...prevHist, positionSec: sec, lastPlayedAt: known || at, finished: Boolean(prevHist?.finished) } },
          };
        }
        const dur = item.durationSec || prevHist?.durationSec || 0;
        const keptHist = Object.entries(restHist).slice(-(MAX_POSITIONS - 1));
        const entry = {
          positionSec: 0,
          lastPlayedAt: now,
          finished: true,
          finishedAt: now,
          ...(dur > 0 ? { durationSec: dur } : {}),
        };
        const watched = isVideoItem(item)
          ? [...value.watched.filter((entry) => entry !== id), id].slice(-MAX_POSITIONS)
          : value.watched;
        return {
          ...value,
          positions: restPos,
          positionsAt,
          watched,
          history: Object.fromEntries([...keptHist, [id, entry]]),
        };
      });
      if (action === 'mark-played') ctx.store.events?.emit?.('marked-played', { id, isVideo: isVideoItem(item) });
      ctx.store.touch();
    },

    decorate(items, door) {
      const isPerson = !door || door.name === 'person';
      const watched = new Set(settings.value.watched);
      const history = settings.value.history || {};
      return items.map((item) => {
        const isVideo = isVideoItem(item);
        if (!isVideo && item.kind !== 'podcast') return item;
        const hist = isPerson ? history[item.id] : null;
        const positionSec = settings.value.positions[item.id] || 0;
        const finished = Boolean(hist?.finished || (isVideo && watched.has(item.id)));
        const completed = isVideo && (watched.has(item.id) || finished);
        const positionAt = settings.value.positionsAt?.[item.id];
        const lastPlayedAt = hist?.lastPlayedAt || (Number.isFinite(positionAt) ? positionAt : 0);
        const finishedAt = hist?.finishedAt;
        const durationSec = !item.durationSec && hist?.durationSec ? hist.durationSec : 0;
        if (!positionSec && !completed && !finished && !lastPlayedAt) return item;
        return {
          ...item,
          ...(completed ? { watched: true } : {}),
          ...(positionSec ? { positionSec } : {}),
          ...(Number.isFinite(positionAt) ? { positionAt } : {}),
          ...(isPerson && lastPlayedAt > 0 ? { lastPlayedAt } : {}),
          ...(isPerson && finished ? { finished: true } : {}),
          ...(isPerson && Number.isFinite(finishedAt) ? { finishedAt } : {}),
          ...(durationSec ? { durationSec } : {}),
        };
      });
    },
  };
}
