/**
 * YouTube's own embedded player, with the same few methods and events as an audio or video element, so that the rest
 * of the player does not know the difference. It is made when the person presses play and not before: until then
 * YouTube hears nothing.
 *
 * Counterphase loads no script of YouTube. It sends the messages that YouTube's player understands with `enablejsapi`.
 */
export const YOUTUBE_ORIGIN = 'https://www.youtube-nocookie.com';
const ANSWER_WITHIN_MS = 15_000;
const CALL_EVERY_MS = 250;

/**
 * YouTube refuses many videos to a page at a numbered address, so at 127.0.0.1 its player stands inside a small page of
 * the same server under localhost (server/youtube-frame.mjs), with the same address and the same messages.
 */
export function playerFrameUrl(embed, { protocol, hostname, port } = {}) {
  if (protocol !== 'http:' || hostname !== '127.0.0.1') return embed;
  return new URL(`${embed.pathname.replace('/embed/', '/youtube-frame/')}${embed.search}`, `http://localhost:${port}`);
}

export function youtubeEmbedUrl(id, { origin, position = 0 } = {}) {
  if (!/^[\w-]{11}$/.test(id || '')) return null;
  const address = new URL(`/embed/${id}`, YOUTUBE_ORIGIN);
  address.search = new URLSearchParams({
    enablejsapi: '1', autoplay: '1', playsinline: '1', rel: '0',
    start: String(Number.isFinite(position) ? Math.max(0, Math.floor(position)) : 0),
    ...(origin && { origin }),
  });
  return address;
}
const STATES = { ended: 0, playing: 1, paused: 2, loading: 3 };
const MAX_CHAPTERS = 200;
const MAX_DURATION_SEC = 48 * 3600;

/**
 * Extracts ascending chapter markers when YouTube's embed `infoDelivery` includes them.
 * Accepts `{ chapters: [{ startSec|startTime|timeSec|startMs|timeRangeStartMillis, title }] }`,
 * `{ videoData: { chapters } }`, or `multiMarkersPlayerBarRenderer.markersMap` chapter arrays.
 */
export function parseYouTubeChapters(info, durationSec = 0) {
  if (!info || typeof info !== 'object') return [];
  const raw = Array.isArray(info.chapters) ? info.chapters
    : Array.isArray(info.videoData?.chapters) ? info.videoData.chapters
      : Array.isArray(info.multiMarkersPlayerBarRenderer?.markersMap)
        ? info.multiMarkersPlayerBarRenderer.markersMap.flatMap((entry) => entry?.value?.chapters || [])
        : [];
  if (!raw.length) return [];
  const limit = durationSec > 0 ? Math.min(durationSec, MAX_DURATION_SEC) : MAX_DURATION_SEC;
  const out = [];
  for (const entry of raw) {
    const chapter = entry?.chapterRenderer || entry;
    if (!chapter || typeof chapter !== 'object') continue;
    const ms = Number(chapter.timeRangeStartMillis ?? chapter.startMs);
    const sec = Number.isFinite(ms) ? Math.floor(ms / 1000)
      : Number(chapter.startSec ?? chapter.startTime ?? chapter.timeSec);
    const titleText = typeof chapter.title === 'string'
      ? chapter.title
      : typeof chapter.title?.simpleText === 'string'
        ? chapter.title.simpleText
        : Array.isArray(chapter.title?.runs)
          ? chapter.title.runs.map((r) => r?.text || '').join('')
          : '';
    const title = titleText.replace(/\s+/g, ' ').trim().slice(0, 160);
    if (!title || !Number.isFinite(sec) || sec < 0 || sec >= limit) continue;
    out.push({ startSec: Math.floor(sec), title });
    if (out.length >= MAX_CHAPTERS) break;
  }
  out.sort((a, b) => a.startSec - b.startSec);
  const deduped = [];
  for (const ch of out) {
    if (!deduped.length || ch.startSec > deduped.at(-1).startSec) deduped.push(ch);
  }
  return deduped;
}

export class YouTubeMedia extends EventTarget {
  #host;
  #id = null;
  #frame = null;
  /** Where messages go to and come from: YouTube, or the frame of this server that holds it. */
  #origin = YOUTUBE_ORIGIN;
  #calls = null;
  #isReady = false;
  #time = 0;
  #queuedSeek = null;
  #rate = 1;
  /** YouTube reports that it plays for a moment after it was asked to stop. */
  #isStopping = false;

  paused = true;
  ended = false;
  seeking = false;
  readyState = 0;
  duration = NaN;
  defaultPlaybackRate = 1;
  error = null;
  chapters = [];

  constructor(host) {
    super();
    this.#host = host;
    window.addEventListener('message', (event) => this.#hear(event));
    // Such as a page that does not allow this player.
    document.addEventListener('securitypolicyviolation', ({ blockedURI }) => this.#frame && blockedURI === this.#origin && this.#send('error'));
  }

  get src() { return this.#id; }
  set src(id) {
    this.load();
    this.#id = id;
  }
  getAttribute() { return this.#id; }
  removeAttribute() { this.#id = null; }

  /** Takes the player away. */
  load() {
    clearInterval(this.#calls);
    this.#frame?.remove();
    Object.assign(this, { paused: true, ended: false, readyState: 0, duration: NaN });
    this.#frame = null;
    this.#isReady = false;
    this.#time = 0;
    this.error = null;
    this.#isStopping = false;
    this.#queuedSeek = null;
    this.chapters = [];
  }

  get currentTime() { return this.#time; }
  set currentTime(seconds) {
    this.#time = seconds;
    if (this.#isReady) this.#command('seekTo', seconds, true);
    else if (this.#frame) this.#queuedSeek = seconds;
  }

  get playbackRate() { return this.#rate; }
  set playbackRate(rate) {
    this.#rate = rate;
    if (this.#isReady) this.#command('setPlaybackRate', rate);
  }

  async play() {
    if (this.ended) this.currentTime = 0;
    this.paused = false;
    this.ended = false;
    this.#isStopping = false;
    if (this.#frame) return this.#command('playVideo');
    const embed = youtubeEmbedUrl(this.#id, { origin: window.location.origin, position: this.#time });
    if (!embed) throw new Error('Invalid YouTube video ID');
    const address = playerFrameUrl(embed, window.location);
    this.#origin = address.origin;
    const frame = document.createElement('iframe');
    Object.assign(frame, { src: address.href, title: 'YouTube video player', allow: 'autoplay; encrypted-media; fullscreen; picture-in-picture', allowFullscreen: true });
    // YouTube asks to know which page plays its videos. It gets the address of this server, and never the place in it.
    frame.referrerPolicy = 'strict-origin-when-cross-origin';
    this.#frame = frame;
    this.#host.append(frame);
    const started = Date.now();
    this.#calls = setInterval(() => {
      if (Date.now() - started > ANSWER_WITHIN_MS) {
        clearInterval(this.#calls);
        this.#send('error');
      } else this.#post({ event: 'listening', id: 1, channel: 'widget' });
    }, CALL_EVERY_MS);
  }

  pause() {
    if (this.paused) return;
    this.#command('pauseVideo');
    this.#isStopping = true;
    this.#stopped();
  }

  #post(message) {
    this.#frame?.contentWindow?.postMessage(JSON.stringify(message), this.#origin);
  }
  #command(func, ...args) {
    this.#post({ event: 'command', func, args, id: 1, channel: 'widget' });
  }
  #send(name) {
    this.dispatchEvent(new Event(name));
  }
  #stopped() {
    if (this.paused) return;
    this.paused = true;
    this.#send('pause');
  }

  #hear({ origin, source, data }) {
    if (origin !== this.#origin || !this.#frame || source !== this.#frame.contentWindow) return;
    let message;
    try {
      message = JSON.parse(data);
    } catch {
      return;
    }
    if (!message || typeof message !== 'object') return;
    const info = message.event === 'onStateChange' ? { playerState: message.info } : message.info;
    if (message.event === 'onError') {
      this.error = { code: Number(message.info) };
      return this.#send('error');
    }
    if (!this.#isReady && (message.event === 'onReady' || (info && typeof info === 'object'))) {
      this.#isReady = true;
      clearInterval(this.#calls);
      for (const name of ['onStateChange', 'onError', 'onAutoplayBlocked']) this.#command('addEventListener', name);
      if (this.#rate !== 1) this.#command('setPlaybackRate', this.#rate);
    }
    if (message.event === 'onAutoplayBlocked') return this.#stopped();
    if (info && typeof info === 'object') this.#follow(info);
    // A seek after the embed was created is newer than its initial start parameter.
    if (this.#queuedSeek !== null) {
      const seconds = this.#queuedSeek;
      this.#queuedSeek = null;
      this.currentTime = seconds;
    }
  }

  #follow(info) {
    const { playerState, currentTime, duration } = info;
    if (Number.isFinite(duration) && duration > 0 && duration !== this.duration) {
      this.duration = duration;
      this.#send('durationchange');
    }
    const parsed = parseYouTubeChapters(info, this.duration);
    if (parsed.length && JSON.stringify(parsed) !== JSON.stringify(this.chapters)) {
      this.chapters = parsed;
      this.#send('chapterschange');
    }
    if (playerState === STATES.ended && !this.ended) {
      Object.assign(this, { ended: true, paused: true });
      this.#send('ended');
      return;
    }
    if (playerState === STATES.playing) {
      if (this.#isStopping) {
        this.#command('pauseVideo');
        return;
      }
      const changed = this.paused || this.readyState < 4;
      Object.assign(this, { paused: false, ended: false, readyState: 4 });
      if (changed) this.#send('playing');
    } else if (playerState === STATES.paused) {
      this.#isStopping = false;
      this.#stopped();
    }
    else if (playerState === STATES.loading && !this.paused) {
      this.readyState = Math.min(this.readyState, 2);
      this.#send('waiting');
    }
    if (Number.isFinite(currentTime) && this.readyState && this.#queuedSeek === null) {
      this.#time = currentTime;
      this.#send('timeupdate');
    }
  }
}
