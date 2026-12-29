/**
 * "Transcribe new episodes": the shows that the person switched this on for, and the episodes that wait their turn. The
 * work itself is the same as for one that the person asks for (episodes.mjs), and theirs always goes first.
 */
import { CounterphaseError } from '../../errors.mjs';
import { NO_DECODER } from '../../../src/player/transcript-request.js';

/** A longer episode is left for the person to ask for. */
export const MAX_AUTO_EPISODE_SECONDS = 3 * 3600;
/** How much sound is transcribed without being asked, in one day. The rest waits for the next day. */
export const MAX_AUTO_SECONDS_A_DAY = 4 * 3600;
export const MAX_WAITING = 20;
const LOOK_EVERY_MS = 10 * 60_000;

/** @returns {{ shows: Record<string, { title: string, after: number }>, waiting: string[], day: string, seconds: number }} */
const readSaved = (saved) => ({
  shows: Object.fromEntries(Object.entries(saved?.shows || {}).filter(([, show]) => typeof show?.title === 'string' && Number.isFinite(show.after))),
  waiting: Array.isArray(saved?.waiting) ? saved.waiting.filter((id) => typeof id === 'string').slice(-MAX_WAITING) : [],
  day: typeof saved?.day === 'string' ? saved.day : '',
  seconds: Number.isFinite(saved?.seconds) ? saved.seconds : 0,
});

/**
 * @param {object} options
 * @param {{ read: () => Promise<any>, write: (value: any) => Promise<any> }} options.settings
 * @param {ReturnType<typeof import('./episodes.mjs').createEpisodeJobs>} options.jobs
 * @param {() => boolean} options.isModelReady   The model is never fetched from here
 * @param {() => Promise<unknown>} options.decoder
 * @param {(id: string) => any} options.getItem   From the person's door
 * @param {(feed: string) => Promise<{ title: string, items: any[] } | null>} options.podcast   A public podcast that is followed
 * @param {(feed: string) => boolean} options.isPublic   Not private
 * @param {(feed: string) => boolean} options.isSeen   Its part of Counterphase is on
 * @param {(item: any) => boolean} options.mayTranscribe   No publisher's transcript, none made yet, and not private
 * @param {() => void} options.onChange
 * @param {() => number} [options.now]
 */
export async function openAutoShows({ settings, jobs, isModelReady, decoder, getItem, podcast, isPublic, isSeen = () => true, mayTranscribe, onChange, now = Date.now }) {
  const saved = readSaved(await settings.read().catch(() => null));
  let isDecoderMissing = false;
  let isPumping = false;
  const save = () => settings.write(saved).catch(() => {});
  const today = () => new Date(now()).toDateString();
  const spent = () => (saved.day === today() ? saved.seconds : 0);

  function drop(ids) {
    const before = saved.waiting.length;
    saved.waiting = saved.waiting.filter((id) => !ids.includes(id));
    if (saved.waiting.length !== before) void save();
  }

  function queue(ids) {
    const fresh = ids.filter((id) => !saved.waiting.includes(id));
    if (!fresh.length) return;
    saved.waiting = [...saved.waiting, ...fresh].slice(-MAX_WAITING);
    void save();
  }

  async function lookForDecoder() {
    const isMissing = !await decoder();
    if (isMissing === isDecoderMissing) return;
    isDecoderMissing = isMissing;
    onChange();
  }

  /** Starts the next one that waits, when nothing else is being done. */
  async function pump() {
    if (isPumping) return;
    isPumping = true;
    try {
      if (!Object.keys(saved.shows).length) return;
      await lookForDecoder();
      if (isDecoderMissing || !isModelReady() || jobs.isBusy()) return;
      for (const id of [...saved.waiting]) {
        const item = getItem(id);
        const seconds = item?.media?.durationSec || 0;
        if (!item || !saved.shows[item.feedUrl] || !isPublic(item.feedUrl) || !mayTranscribe(item) || seconds > MAX_AUTO_EPISODE_SECONDS) {
          drop([id]);
          continue;
        }
        if (!isSeen(item.feedUrl)) continue;
        if (spent() >= MAX_AUTO_SECONDS_A_DAY || spent() + seconds > MAX_AUTO_SECONDS_A_DAY) continue;
        // A low battery, or one of the person's own that started just now: it waits.
        await jobs.start({ id, title: item.title, url: item.media.url, durationSec: seconds }, { isAuto: true }).catch(() => {});
        return;
      }
    } finally {
      isPumping = false;
    }
  }

  function off(feed) {
    if (!saved.shows[feed]) return;
    delete saved.shows[feed];
    const gone = saved.waiting.filter((id) => getItem(id)?.feedUrl === feed);
    drop(gone);
    for (const id of gone) jobs.cancelAuto(id);
    void save();
    onChange();
  }

  // Also soon after a start, for what waited when the server stopped. The other features are there by then.
  const timers = [setTimeout(() => void pump(), 30_000), setInterval(() => void pump(), LOOK_EVERY_MS)];
  for (const timer of timers) timer.unref();

  return {
    /** As the person's page shows it. */
    view: () => ({
      shows: Object.entries(saved.shows).map(([id, { title }]) => ({ id, title })),
      ...(isDecoderMissing && Object.keys(saved.shows).length ? { note: `New episodes are not being transcribed. ${NO_DECODER}` } : {}),
    }),
    /** @param {unknown} feed @param {unknown} on */
    async set(feed, on) {
      if (typeof feed !== 'string' || typeof on !== 'boolean') throw new CounterphaseError('Choose a podcast, and whether to transcribe its new episodes.', 'invalid_request');
      if (!on) return off(feed);
      if (saved.shows[feed]) return;
      const show = isPublic(feed) ? await podcast(feed) : null;
      if (!show) throw new CounterphaseError('Choose a public podcast you follow.', 'conflict');
      const newest = show.items.reduce((best, item) => ((item.publishedAt || 0) > (best?.publishedAt || 0) ? item : best), null);
      // Only what is published after the newest one there is now, and that one. Never the ones before it.
      saved.shows[feed] = { title: show.title, after: newest?.publishedAt || now() };
      if (newest && mayTranscribe(newest)) queue([newest.id]);
      await save();
      await lookForDecoder();
      onChange();
      void pump();
    },
    /** @param {string[]} ids   Items that are new */
    arrived(ids) {
      queue(ids.filter((id) => {
        const item = getItem(id);
        const show = item && saved.shows[item.feedUrl];
        return Boolean(show && item.kind === 'podcast' && item.publishedAt > show.after && mayTranscribe(item));
      }));
      void pump();
    },
    off,
    forget: drop,
    /** Takes away the switch of a show that is not public any more. */
    checkPrivate() {
      for (const feed of Object.keys(saved.shows)) if (!isPublic(feed)) off(feed);
    },
    /** How much sound of an automatic job is about to be transcribed. */
    spend(seconds) {
      Object.assign(saved, { day: today(), seconds: spent() + seconds });
      void save();
    },
    /** An automatic job came to an end that was not only to make way. */
    ended: (id) => drop([id]),
    pump,
    stop: () => timers.forEach(clearTimeout),
  };
}
