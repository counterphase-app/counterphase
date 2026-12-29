import { playableOf, playerItem } from './playable.js';
import { speedOf } from './state.js';

/**
 * Real playback in `counterphase serve`.
 *
 * What plays lives outside the redrawn page and follows the store: what should play, where and how fast. It plays
 * straight from the publisher, and contacts them only after the person presses play. There is one player at a time: an
 * audio element, a video element, or something that behaves like one.
 */
const SAVE_EVERY_MS = 15_000;
const RESOLVED_TTL_MS = 10 * 60 * 1000;
const MAX_RESOLVED_CACHE = 20;
const PROBLEM = 'This episode could not be played. The publisher may have moved it. Try again later or open the episode page.';
export const INSECURE_AUDIO_PROBLEM = "This episode's audio is not served securely, so Counterphase did not load it.";
export const PRESS_PLAY_AGAIN = 'Press play again to start this episode.';
const LOST = 'The connection to this episode was lost. Press play to go on from here.';
/** A publisher closes a connection that was quiet for long, and its address can be good for an hour only. Then the episode is asked for again. */
const AGAIN_MS = [300, 2000, 6000];
const VIDEO_PROBLEM = 'This video is unavailable.';
export const EMBED_PROBLEM = 'This video only plays on YouTube.';
const OFFLINE_PROBLEM = 'You’re offline. Reconnect to play this video.';

function videoProblem(media) {
  if (globalThis.navigator?.onLine === false) return OFFLINE_PROBLEM;
  if ([101, 150].includes(media.error?.code)) return EMBED_PROBLEM;
  return VIDEO_PROBLEM;
}

function isInsecureRemoteAudio(src) {
  try {
    const url = new URL(src);
    if (url.protocol !== 'http:') return false;
    return !globalThis.location?.origin || url.origin !== globalThis.location.origin;
  } catch {
    return false;
  }
}

/**
 * @param {{
 *   store: ReturnType<import('../state/store.js').createStore>,
 *   savePosition: (id: string, positionSec: number, details?: { watched?: boolean, linkedVideo?: any }) => void,
 *   onProgress?: (id: string, positionSec: number, details?: { durationSec?: number, rate?: number, seeked?: boolean, ended?: boolean, endPositionSec?: number }) => void,
 *   audio?: HTMLAudioElement, mediaFor?: (playable: { by: string }) => any, mediaSession?: MediaSession, policyTarget?: EventTarget, resolveAudio?: (id: string) => Promise<{ url?: string | null, insecure?: boolean } | null>, now?: () => number, againMs?: number[],
 * }} options
 */
export function createAudioPlayer({
  store, savePosition, onProgress = () => {}, others = null, audio = new Audio(), mediaFor = () => null, mediaSession = globalThis.navigator?.mediaSession, policyTarget = globalThis.document, resolveAudio = null, now = Date.now, againMs = AGAIN_MS,
}) {
  let loadedId = null;
  let loadedLink = null;
  let watched = false;
  let seekSeq = store.getState().podcast.seekSeq;
  let savedAt = 0;
  let tries = 0;
  let waiting = null;
  let playAttempt = 0;
  let attemptStart = 0;
  let previousPosition = 0;
  let interruptedId = null;
  let retryPausedVideo = false;
  let insecureBlockedId = null;
  let lastAudioAttempt = null;
  let resolving = false;
  let resolvedThisAttempt = false;
  let usingResolved = false;
  let hasPlayed = false;
  let lastPlayErrorName = null;
  /** @type {Map<string, { url: string, at: number }>} */
  const resolvedUrls = new Map();
  /** The attempt that waits to hear how far another tab came. */
  let catching = 0;

  let media = audio;
  const heard = new Set();

  audio.preload = 'none';

  function cachedResolvedUrl(id) {
    const entry = resolvedUrls.get(id);
    if (!entry) return null;
    if (now() - entry.at > RESOLVED_TTL_MS) {
      resolvedUrls.delete(id);
      return null;
    }
    return entry.url;
  }

  function rememberResolvedUrl(id, url) {
    resolvedUrls.delete(id);
    if (resolvedUrls.size >= MAX_RESOLVED_CACHE) resolvedUrls.delete(resolvedUrls.keys().next().value);
    resolvedUrls.set(id, { url, at: now() });
  }

  const position = () => (media.ended ? 0 : media.currentTime || 0);
  function saveAt(seconds, extra = {}) {
    savedAt = now();
    const durationSec = Number.isFinite(media.duration) && media.duration > 0 ? Math.round(media.duration) : 0;
    const details = {
      ...(watched && { watched }),
      ...(loadedLink && { linkedVideo: loadedLink }),
      ...(durationSec && { durationSec }),
      ...extra,
    };
    if (Object.keys(details).length) savePosition(loadedId, seconds, details);
    else savePosition(loadedId, seconds);
  }

  function save() {
    // After another tab took over, the place of this one is older than that tab's.
    if (!loadedId || media.readyState < 1 || others?.isBehind(loadedId)) return;
    saveAt(position());
  }

  function unload() {
    loadedId = null;
    loadedLink = null;
    retryPausedVideo = false;
    insecureBlockedId = null;
    resolving = false;
    resolvedThisAttempt = false;
    usingResolved = false;
    hasPlayed = false;
    lastPlayErrorName = null;
    playAttempt += 1;
    if (!media.paused) media.pause();
    if (globalThis.document?.pictureInPictureElement === media) void document.exitPictureInPicture().catch(() => {});
    if (media.webkitPresentationMode === 'picture-in-picture') media.webkitSetPresentationMode?.('inline');
    media.removeAttribute('src');
    media.load();
  }

  function applyAudioSettings(item, { resuming = false } = {}) {
    const speed = speedOf(store.getState(), item);
    media.defaultPlaybackRate = speed;
    media.playbackRate = speed;
    const atEnd = item.durationSec && item.positionSec >= item.durationSec;
    const start = atEnd && !resuming ? 0 : item.positionSec || 0;
    media.currentTime = start;
  }

  function load(item, playable, { resuming = false, skipResolve = false } = {}) {
    if (loadedId && !resuming) save();
    unload();
    media = mediaFor(playable) || audio;
    listenTo(media);
    loadedId = item.id;
    loadedLink = store.getState().podcast.linkedVideo?.id === item.id ? item : null;
    watched = Boolean(item.watched);
    savedAt = now();
    resolvedThisAttempt = skipResolve;
    const cached = media === audio ? cachedResolvedUrl(item.id) : null;
    usingResolved = Boolean(cached && cached !== playable.src);
    media.src = cached || playable.src;
    applyAudioSettings(item, { resuming });
    if (mediaSession && globalThis.MediaMetadata) {
      mediaSession.metadata = new MediaMetadata({ title: item.title, artist: item.sourceLabel });
    }
  }

  /** Replace audio.src in place without unloading so browsers keep element playback activation. */
  function switchAudioSrc(item, src, { resuming = false } = {}) {
    usingResolved = true;
    savedAt = now();
    media.src = src;
    applyAudioSettings(item, { resuming });
  }

  function moveTo(id, positionSec) {
    if (id !== loadedId) return;
    media.currentTime = positionSec;
    attemptStart = previousPosition = positionSec;
    savedAt = now();
  }

  /** Where another tab came further with it, that place is taken before anything sounds. */
  function play(id) {
    const newest = others?.catchUp(id) ?? null;
    if (typeof newest === 'number') moveTo(id, newest);
    if (!newest?.then) return sound(id);
    const attempt = ++playAttempt;
    catching = attempt;
    store.reportPodcast(id, { loading: true });
    return newest.then((positionSec) => {
      if (catching === attempt) catching = 0;
      if (id !== loadedId) return;
      // Kept also when the person paused while it was asked for.
      if (Number.isFinite(positionSec)) {
        moveTo(id, positionSec);
        store.reportPodcast(id, { positionSec });
      }
      if (attempt === playAttempt && store.getState().podcast.playingId === id) sound(id);
    });
  }

  function sound(id) {
    const attempt = ++playAttempt;
    lastPlayErrorName = null;
    attemptStart = previousPosition = media.currentTime;
    if (media === audio) lastAudioAttempt = { id, at: now() };
    if (media === audio && isInsecureRemoteAudio(audio.src)) {
      insecureBlockedId = id;
      return fail(INSECURE_AUDIO_PROBLEM);
    }
    if (media !== audio && globalThis.navigator?.onLine === false) return fail(OFFLINE_PROBLEM);
    store.reportPodcast(id, { loading: true });
    media.play().catch((err) => {
      // Pausing or choosing another episode while loading is not a problem.
      if (err?.name === 'AbortError' || attempt !== playAttempt || id !== loadedId || store.getState().podcast.playingId !== id) return;
      lastPlayErrorName = err?.name || null;
      lost();
    });
  }

  function retryOrFail(id, resuming) {
    const retryLimit = resuming ? againMs.length : Math.min(1, againMs.length);
    if (tries >= retryLimit) return fail(resuming ? LOST : PROBLEM);
    const skipResolve = resolvedThisAttempt;
    waiting = setTimeout(() => {
      waiting = null;
      const state = store.getState();
      const now_ = playerItem(state, id);
      const playable = playableOf(now_, state);
      if (loadedId !== id || state.podcast.playingId !== id || !playable?.src) return;
      load(now_, playable, { resuming: true, skipResolve });
      play(id);
    }, againMs[tries]);
    tries += 1;
    store.reportPodcast(id, { loading: true });
  }

  /** Retry a failed media request from the enclosure, which may issue a fresh redirect. */
  function lost() {
    // The element and its promise both tell of the same thing.
    if (waiting || resolving) return;
    const id = loadedId;
    const item = playerItem(store.getState(), id);
    if (media === audio && insecureBlockedId === id) return fail(INSECURE_AUDIO_PROBLEM);
    if (media !== audio) {
      if (store.getState().podcast.playingId !== id) {
        // A publisher can close a quiet stream. Keep the paused controls and reload on Play.
        retryPausedVideo = true;
        return;
      }
      return fail(videoProblem(media));
    }
    if (store.getState().podcast.playingId !== id) return fail();
    if (usingResolved && lastPlayErrorName === 'NotAllowedError' && !media.error) {
      return fail(PRESS_PLAY_AGAIN);
    }
    const resuming = item?.positionSec > 0;
    const code = media.error?.code;
    // A failed media request at startup can surface as NETWORK or SRC_NOT_SUPPORTED (or NotSupportedError before media.error is populated).
    const canRetryStartup = code === 2 || code === 4;
    const canResolveStartup = canRetryStartup || (code === undefined && lastPlayErrorName === 'NotSupportedError');
    if (!resuming && !canRetryStartup && !(resolveAudio && canResolveStartup)) return fail();
    if (resuming) interruptedId = id;
    if (usingResolved) resolvedUrls.delete(id);
    // When direct browser playback fails (e.g. a tracker redirector is blocked), ask the server for the final HTTPS audio URL.
    if (resolveAudio && !resolvedThisAttempt && (!hasPlayed || usingResolved)) {
      resolvedThisAttempt = true;
      resolving = true;
      const attempt = ++playAttempt;
      const failedSrc = audio.src;
      store.reportPodcast(id, { loading: true });
      Promise.resolve(resolveAudio(id)).then((answer) => {
        if (attempt !== playAttempt) return;
        resolving = false;
        const state = store.getState();
        const current = playerItem(state, id);
        if (loadedId !== id || state.podcast.playingId !== id || !current) return;
        if (answer?.insecure) {
          insecureBlockedId = id;
          return fail(INSECURE_AUDIO_PROBLEM);
        }
        const nextUrl = typeof answer?.url === 'string' && /^https:\/\//i.test(answer.url) ? answer.url : null;
        if (nextUrl && nextUrl !== failedSrc) {
          rememberResolvedUrl(id, nextUrl);
          switchAudioSrc(current, nextUrl, { resuming });
          sound(id);
          return;
        }
        if (!resuming && !canRetryStartup) return fail();
        retryOrFail(id, resuming);
      }, () => {
        if (attempt !== playAttempt) return;
        resolving = false;
        if (loadedId !== id || store.getState().podcast.playingId !== id) return;
        if (!resuming && !canRetryStartup) return fail();
        retryOrFail(id, resuming);
      });
      return;
    }
    if (!resuming && !canRetryStartup) return fail();
    retryOrFail(id, resuming);
  }

  function fail(words = PROBLEM) {
    const id = loadedId;
    if (id && id === interruptedId) {
      const item = store.getState().items.find((one) => one.id === id);
      if (item?.positionSec > 0) savePosition(id, item.positionSec);
    }
    // Keep the last position if a video stream failed after it opened.
    if (media !== audio) {
      save();
      unload();
    } else loadedId = null;
    if (id) store.reportPodcast(id, { stopped: true, loading: false, problem: words });
  }

  function follow(state) {
    const { playingId, currentId } = state.podcast;
    if ((waiting || resolving) && playingId !== loadedId) {
      if (waiting) {
        clearTimeout(waiting);
        waiting = null;
      }
      resolving = false;
      unload();
    }
    const speed = speedOf(state, playerItem(state, loadedId));
    if (media.defaultPlaybackRate !== speed) {
      media.defaultPlaybackRate = speed;
      media.playbackRate = speed;
    }
    if (state.podcast.seekSeq !== seekSeq) {
      seekSeq = state.podcast.seekSeq;
      const { seekId } = state.podcast;
      const target = playerItem(state, seekId)?.positionSec || 0;
      if (seekId === loadedId) {
        media.currentTime = target;
        attemptStart = previousPosition = target;
        savedAt = now();
      }
      const linked = state.podcast.linkedVideo;
      others?.chose(seekId, target);
      if (linked?.id === seekId) savePosition(seekId, target, { linkedVideo: linked });
      else savePosition(seekId, target);
    }
    if (playingId && (playingId !== loadedId || retryPausedVideo)) {
      const item = playerItem(state, playingId);
      const playable = playableOf(item, state);
      if (!playable?.src) return;
      tries = 0;
      load(item, playable, { resuming: interruptedId === playingId || (retryPausedVideo && loadedId === playingId) });
      play(playingId);
    } else if (playingId && !waiting && !resolving && !(catching && catching === playAttempt) && (media.paused || media.ended) && !state.podcast.loading) {
      play(playingId);
    } else if (loadedId && currentId !== loadedId) {
      save();
      unload();
    } else if (!playingId && loadedId && !media.paused) {
      media.pause();
    }
  }

  function listenTo(source) {
    if (heard.has(source)) return;
    heard.add(source);
    // What played before can still have something to say.
    const on = (name, tell) => source.addEventListener(name, () => source === media && tell());
    on('timeupdate', () => {
      if (!loadedId || waiting || media.seeking || media.readyState < 1 || media.ended) return;
      store.reportPodcast(loadedId, { positionSec: media.currentTime });
      onProgress(loadedId, media.currentTime, { durationSec: media.duration, rate: media.playbackRate });
      const advanced = media.currentTime - previousPosition;
      previousPosition = media.currentTime;
      if (!watched && media !== audio && !media.paused && advanced > 0 && advanced <= 2 * media.playbackRate && media.duration > 0
          && media.duration - media.currentTime <= Math.min(30, media.duration * 0.05)) {
        watched = true;
        save();
        store.reportPodcast(loadedId, { watched });
      }
      // It really goes on.
      if (!media.paused && media.currentTime > attemptStart) {
        tries = 0;
        interruptedId = null;
        resolvedThisAttempt = false;
      }
      if (!media.paused && now() - savedAt >= SAVE_EVERY_MS) save();
    });
    on('seeked', () => {
      if (!loadedId || waiting || media.readyState < 1 || media.ended) return;
      onProgress(loadedId, media.currentTime, { seeked: true, durationSec: media.duration, rate: media.playbackRate });
    });
    on('durationchange', () => {
      if (loadedId) store.reportPodcast(loadedId, { durationSec: media.duration });
    });
    on('chapterschange', () => {
      if (loadedId && Array.isArray(media.chapters) && media.chapters.length) {
        store.setEmbedChapters?.(loadedId, media.chapters);
      }
    });
    on('waiting', () => {
      if (loadedId && store.getState().podcast.playingId === loadedId) store.reportPodcast(loadedId, { loading: true });
    });
    on('playing', () => {
      if (!loadedId || waiting || resolving || media.paused) return;
      hasPlayed = true;
      // Started with the buttons of the video itself.
      if (store.getState().podcast.playingId !== loadedId && !media.paused) store.togglePodcastPlay(loadedId);
      store.reportPodcast(loadedId, { loading: false, problem: null });
    });
    // Also when headphones are unplugged or the keyboard's media key is used.
    on('pause', () => {
      if (!loadedId || waiting || resolving || !media.paused || media.ended) return;
      if (media.error && store.getState().podcast.playingId === loadedId) return lost();
      save();
      store.reportPodcast(loadedId, { stopped: true, loading: false, positionSec: media.readyState >= 1 ? position() : undefined });
    });
    on('ended', () => {
      if (!loadedId || waiting || resolving) return;
      const id = loadedId;
      interruptedId = null;
      const endPositionSec = Number.isFinite(media.duration) && media.duration > 0 ? media.duration : media.currentTime || 0;
      watched ||= media !== audio;
      saveAt(0);
      // Report the final interval before stopping and resetting the saved position.
      onProgress(id, 0, { ended: true, endPositionSec, durationSec: media.duration, rate: media.playbackRate });
      if (media === audio) loadedId = null;
      store.reportPodcast(id, { stopped: true, loading: false, positionSec: 0, watched, finished: true });
      store.endedPlaying();
    });
    on('error', () => {
      if (loadedId && media.getAttribute('src')) lost();
    });
  }
  listenTo(audio);

  // CSP `media-src 'self' blob: data: https:` blocks any episode that redirects to plain http://.
  policyTarget?.addEventListener?.('securitypolicyviolation', (event) => {
    const directive = String(event?.effectiveDirective || event?.violatedDirective || '').toLowerCase();
    if (!directive.startsWith('media-src')) return;
    if (media === audio && loadedId && audio.getAttribute('src')) {
      insecureBlockedId = loadedId;
      if (waiting) {
        clearTimeout(waiting);
        waiting = null;
      }
      resolving = false;
      fail(INSECURE_AUDIO_PROBLEM);
      return;
    }
    if (lastAudioAttempt && now() - lastAudioAttempt.at <= 2000) {
      const { currentId, problem } = store.getState().podcast;
      if (currentId === lastAudioAttempt.id && problem !== INSECURE_AUDIO_PROBLEM) {
        store.reportPodcast(lastAudioAttempt.id, { stopped: true, loading: false, problem: INSECURE_AUDIO_PROBLEM });
      }
    }
  });

  for (const [action, run] of Object.entries({
    play: () => loadedId && store.getState().podcast.playingId !== loadedId && store.togglePodcastPlay(loadedId),
    pause: () => media.pause(),
    seekbackward: () => loadedId && store.skipPodcast(loadedId, -15),
    seekforward: () => loadedId && store.skipPodcast(loadedId, 30),
    seekto: ({ seekTime }) => loadedId && store.seekPodcast(loadedId, seekTime),
    nexttrack: () => store.playNext(),
  })) {
    try {
      mediaSession?.setActionHandler(action, run);
    } catch {
      // This browser has no such media key.
    }
  }

  store.subscribe(follow);
  return {
    /** Before the page goes away, and before another tab takes over. */
    saveNow() {
      if (!waiting && !resolving && !media.paused) save();
    },
    positionOf: (id) => (id === loadedId && media.readyState >= 1 ? position() : undefined),
    moveTo,
  };
}
