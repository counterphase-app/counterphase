/**
 * The captions that YouTube already has for a public video, with their times. No key, no sign-in, no cookie, and never
 * the video or its sound. Two requests, both to the one host below, both through safe-fetch.mjs:
 *
 * 1. `POST /youtubei/v1/player`: what YouTube's own player asks before it plays. It is asked as YouTube's Android
 *    client, because the addresses that the web client is given answer with nothing without a token from a browser.
 * 2. `GET /api/timedtext`: the captions of one track, at the address that the first answer gave.
 *
 * Neither is a published interface, so YouTube can change them on any day. What comes back is written by other people:
 * only text and times are taken from it.
 */
import { CounterphaseError } from '../../errors.mjs';
import { cleanLine } from '../../text.mjs';

/** Nothing else is asked for captions, also not after a redirect. */
export const CAPTION_HOSTS = Object.freeze(['www.youtube.com']);
export const PLAYER_URL = 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false';
const CAPTION_PATH = '/api/timedtext';
const CLIENT = Object.freeze({ clientName: 'ANDROID', clientVersion: '20.10.38', hl: 'en' });
/** Seen at about 200 KB. */
const MAX_PLAYER_BYTES = 3 * 1024 * 1024;
/** Automatic captions say the time of each word, so hours of talk come to a few MB. */
const MAX_CAPTION_BYTES = 5 * 1024 * 1024;
const TIMEOUT_MS = 15_000;
const MAX_LINES = 10_000;
const MAX_DURATION_SEC = 48 * 3600;
/** The short runs of automatic captions are joined up to a line of about this much. */
const LINE_CHARS = 120;
const LINE_SECONDS = 12;
const PAUSE_SECONDS = 3;
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

export const NO_CAPTIONS = 'YouTube gave no captions for this video.';
export const CAPTIONS_FAILED = 'The captions could not be fetched. YouTube may have changed something.';

const none = () => new CounterphaseError(NO_CAPTIONS, 'no_captions');
const failed = () => new CounterphaseError(CAPTIONS_FAILED, 'captions_failed');

const languageOf = (track) => String(track?.languageCode || '').toLowerCase().split('-')[0];
const isAutomatic = (track) => track?.kind === 'asr';

/**
 * The track to read: the video's own language, else English; captions that somebody wrote before automatic ones.
 * The video's own language is the one YouTube made automatic captions in. Translations are never asked for.
 * @param {any} list   `playerCaptionsTracklistRenderer`
 */
export function chooseTrack(list) {
  const tracks = list.captionTracks;
  const audio = list.audioTracks?.[list.defaultAudioTrackIndex ?? 0];
  const heard = (audio?.captionTrackIndices || []).map((index) => tracks[index]).find(isAutomatic) || tracks.find(isAutomatic);
  const own = languageOf(heard);
  const written = (language) => tracks.find((track) => !isAutomatic(track) && languageOf(track) === language);
  const made = (language) => tracks.find((track) => isAutomatic(track) && languageOf(track) === language);
  return (own && (written(own) || made(own))) || written('en') || made('en')
    // Neither: the one that YouTube shows first.
    || tracks[audio?.defaultCaptionTrackIndex] || tracks[0];
}

/** The lines of an answer in YouTube's `json3` form. Short runs that follow each other become one line. */
export function readCaptions(document) {
  const runs = [];
  for (const event of Array.isArray(document?.events) ? document.events : []) {
    if (!Array.isArray(event?.segs)) continue;
    const timeSec = Number(event.tStartMs) / 1000;
    const text = cleanLine(event.segs.map((one) => (typeof one?.utf8 === 'string' ? one.utf8 : '')).join(''), 2000);
    if (!text || !Number.isFinite(timeSec) || timeSec < 0 || timeSec >= MAX_DURATION_SEC) continue;
    const length = Number(event.dDurationMs) / 1000;
    runs.push({ timeSec, endSec: timeSec + (length > 0 ? length : 0), text });
  }
  runs.sort((a, b) => a.timeSec - b.timeSec);
  const lines = [];
  for (const run of runs) {
    const line = lines.at(-1);
    if (line && line.text.length + run.text.length < LINE_CHARS && run.endSec - line.timeSec <= LINE_SECONDS && run.timeSec - line.endSec < PAUSE_SECONDS) {
      line.text = `${line.text} ${run.text}`;
      line.endSec = Math.max(line.endSec, run.endSec);
    } else lines.push({ ...run });
    if (lines.length > MAX_LINES) throw failed();
  }
  return lines;
}

function addressOf(track) {
  let url;
  try {
    url = new URL(track.baseUrl);
  } catch {
    throw failed();
  }
  if (url.protocol !== 'https:' || url.port || !CAPTION_HOSTS.includes(url.hostname) || url.pathname !== CAPTION_PATH) throw failed();
  url.searchParams.set('fmt', 'json3');
  return url;
}

const isAllowedRedirect = (_from, to) => to.protocol === 'https:' && !to.port && CAPTION_HOSTS.includes(to.hostname);

/**
 * @param {typeof import('../../safe-fetch.mjs').safeFetch} fetchFn
 * @param {string} videoId
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<{ timeSec: number, endSec: number, text: string }[]>}   Throws `NO_CAPTIONS` when YouTube says that
 *   there are none, and `CAPTIONS_FAILED` for everything else: an answer that looks different is no proof of none.
 */
export async function fetchCaptions(fetchFn, videoId, { signal } = {}) {
  if (!VIDEO_ID.test(videoId)) throw failed();
  async function get(url, options) {
    try {
      const answer = await fetchFn(url, { httpsOnly: true, timeoutMs: TIMEOUT_MS, maxRedirects: 2, isAllowedRedirect, signal, ...options });
      if (answer.status !== 200) throw failed();
      return JSON.parse(answer.body.toString('utf8'));
    } catch {
      throw failed();
    }
  }
  const player = await get(PLAYER_URL, {
    json: JSON.stringify({ context: { client: CLIENT }, videoId }), headers: { Accept: 'application/json' }, maxBytes: MAX_PLAYER_BYTES,
  });
  // Also a video that is gone or for adults only, and a server that YouTube takes for a robot.
  if (player?.playabilityStatus?.status !== 'OK' || player.videoDetails?.videoId !== videoId) throw failed();
  const list = player.captions?.playerCaptionsTracklistRenderer;
  if (!player.captions || (Array.isArray(list?.captionTracks) && !list.captionTracks.length)) throw none();
  if (!Array.isArray(list?.captionTracks)) throw failed();
  const document = await get(addressOf(chooseTrack(list)).href, { maxBytes: MAX_CAPTION_BYTES });
  const lines = readCaptions(document);
  if (!lines.length) throw failed();
  return lines;
}
