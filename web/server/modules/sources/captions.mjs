/**
 * "Get transcript" on a YouTube video. The captions are fetched when the person asks (youtube-captions.mjs) and kept as a
 * transcript that was made here is kept: the same file, the same 30 days and 20 MB, the same "Clear" in Settings.
 *
 * All of it stands behind one switch of Labs, off by default. While it is off nothing here can reach YouTube.
 */
import { youtubeId, youtubeWatchUrl } from '../../../src/player/playable.js';
import { CounterphaseError } from '../../errors.mjs';
import { summariseFromTranscript } from '../ai/from-transcript.mjs';
import { fetchCaptions } from './youtube-captions.mjs';
import { directionTo } from '../../../src/places/settings/table.js';

const MAX_AT_ONCE = 2;
const OFF = `YouTube captions are off. You can turn them on in ${directionTo('labs.youtubeCaptions')}.`;
/** Videos that YouTube had no captions for, as long as the server runs. */
const MAX_REMEMBERED = 500;

/** The address a video's captions are kept under, or '' for anything that is not a YouTube video. A stored item has its page as `url`, a listed one as `sourceUrl`. */
export function captionedUrl(item) {
  if (item?.kind !== 'video') return '';
  const videoId = youtubeId(item.media?.url) || youtubeId(item.sourceUrl || item.url);
  return videoId ? youtubeWatchUrl(videoId) : '';
}

/**
 * @param {import('../../contract.mjs').ModuleContext} ctx
 * @param {Awaited<ReturnType<typeof import('./made-transcripts.mjs').openMadeTranscripts>>} made
 * @param {() => boolean} isOn   The person's setting, read at each use
 */
export function createCaptions(ctx, made, isOn) {
  /** @type {Map<string, Promise<void>>} By item */
  const running = new Map();
  const without = new Set();
  const abort = new AbortController();
  let isStopped = false;

  /** Every request for captions goes through this, each redirect too, so switching off stops the next one. */
  const fetchFn = (...args) => {
    if (!isOn()) throw new CounterphaseError(OFF, 'conflict');
    return ctx.fetchFn(...args);
  };

  /** The video's address, when its captions may be asked for now: never of a private item, or one that an agent can't see. */
  function urlFor(door, id) {
    if (ctx.store.privacy.isPrivate(id) || !ctx.doors.agents.getItem(id)) return '';
    return captionedUrl(door.getItem(id));
  }

  async function run(door, id, url) {
    let cues;
    try {
      cues = await fetchCaptions(fetchFn, youtubeId(url), { signal: abort.signal });
    } catch (err) {
      // Switched off while YouTube was asked: say that, not that something is broken.
      if (!isOn()) throw new CounterphaseError(OFF, 'conflict');
      if (err.code === 'no_captions') {
        without.delete(id);
        without.add(id);
        if (without.size > MAX_REMEMBERED) without.delete(without.values().next().value);
        ctx.store.touch();
      }
      throw err;
    }
    // It can have become private or gone while YouTube was asked.
    if (!isOn()) throw new CounterphaseError(OFF, 'conflict');
    if (isStopped || urlFor(door, id) !== url) throw new CounterphaseError('This video can no longer have a transcript.', 'conflict');
    without.delete(id);
    await made.keep(id, url, cues);
    ctx.store.touch();
    void summariseFromTranscript(ctx.request, id, { isStopped: () => isStopped }).catch(() => {});
  }

  return {
    /** The person pressed "Get transcript", or "Get the transcript and answer". @param {any} door */
    async fetch(id, door) {
      if (typeof id !== 'string' || !id || id.length > 100) throw new CounterphaseError('Choose a video.', 'invalid_request');
      if (ctx.store.privacy.isPrivate(id)) throw new CounterphaseError('This item is private, so no transcript is made for it.', 'conflict');
      const url = urlFor(door, id);
      if (!url) throw new CounterphaseError('That is not a YouTube video.', 'conflict');
      if (made.about(id, url)) return;
      if (!isOn()) throw new CounterphaseError(OFF, 'conflict');
      let job = running.get(id);
      if (!job) {
        if (running.size >= MAX_AT_ONCE) throw new CounterphaseError('Captions for other videos are being fetched. Try again in a moment.', 'conflict');
        job = run(door, id, url).finally(() => running.delete(id));
        running.set(id, job);
      }
      await job;
    },
    /** Whether to offer it: a public YouTube video that YouTube has not already had nothing for. */
    canFetch: (id) => isOn() && !without.has(id) && Boolean(urlFor(ctx.doors.agents, id)),
    stop() {
      isStopped = true;
      abort.abort();
    },
  };
}
