/**
 * "Transcribe on this computer", for a podcast episode that the publisher has no transcript of, and "Get transcript",
 * for a YouTube video, from its captions. The work is done by the server and goes on when the page closes. Only the
 * person can start either.
 */
import { megabytes, renderBar } from '../shared/dictation/views.js';
import { escapeHtml } from '../shared/html.js';
import { isLabOn } from '../shared/labs.js';
import { youtubeId, youtubeWatchUrl } from './playable.js';
import { NO_DECODER } from './transcript-request.js';

export const ACTIVE = ['fetching', 'decoding', 'transcribing', 'waiting'];
export const TRANSCRIBE_LABEL = 'Transcribe on this computer';
export const CAPTIONS_LABEL = 'Get transcript';
export const CAPTIONS_BUSY = 'Getting the captions from YouTube…';
/** Whether the page has to look again soon. @param {any} speech   What the server says of speech */
export const isTranscribing = (speech) => ACTIVE.includes(speech?.job?.state) || speech?.job?.summary === 'writing';

export function canTranscribe(state, item) {
  const speech = state.server?.speech;
  return Boolean(state.isServerMode && !state.isReadOnly && speech && speech.state !== 'unsupported' && item?.kind === 'podcast'
    && !item.private && !item.transcriptRevision && !item.transcript?.length && /^https:/.test(item.media?.url || ''));
}

const videoIdOf = (item) => youtubeId(item?.media?.url) || youtubeId(item?.sourceUrl);

/** A public YouTube video that the server has, without a transcript yet. A video opened from a link in a mail is not one. */
export function canGetCaptions(state, item) {
  if (!state.isServerMode || state.isReadOnly || !item || item.private || item.transcriptRevision || item.transcript?.length) return false;
  if (!isLabOn(state, 'youtubeCaptions')) return false;
  // Older Feed items are shown as videos and are not ones to the server.
  const kind = (state.items?.find((one) => one.id === item.id) || item).kind;
  return kind === 'video' && !String(item.id).startsWith('linked-youtube-') && Boolean(videoIdOf(item));
}

export function transcribeSlice(core) {
  const { state, own } = core;
  /** The episode or video the person pressed the button of, while there is something to tell them about it. */
  state.transcribing = /** @type {null | { id: string, needsModel?: boolean, needsDecoder?: boolean, problem?: string, isCaptions?: boolean }} */ (null);
  /** @type {Map<string, Promise<{ problem?: string }>>} Captions on their way, by video */
  const fetching = new Map();
  const say = (next) => {
    state.transcribing = next;
    core.notify();
  };
  async function ask(name, id) {
    // Each press looks for the decoder again. When it was just installed, this one starts the work.
    const isCheckingAgain = state.transcribing?.id === id && state.transcribing.needsDecoder;
    try {
      const speech = await own.activeAdapter.callFeature(`/api/speech/${name}`, { id });
      state.server = { ...state.server, speech };
      core.followSpeech?.();
      say(null);
    } catch (err) {
      if (err.message === NO_DECODER) say({ id, needsDecoder: true, problem: isCheckingAgain ? `ffmpeg was not found yet. ${NO_DECODER}` : NO_DECODER });
      else say({ id, problem: err.message || 'It could not be started. Try again.' });
    }
  }
  return {
    transcribeEpisode(id) {
      if (state.server?.speech?.state !== 'ready') return void say({ id, needsModel: true });
      return ask('transcribe', id);
    },
    cancelTranscribing: (id) => ask('transcribe/cancel', id),
    /** A video's captions, as its transcript. Answers what went wrong, when something did. @returns {Promise<{ problem?: string }>} */
    getCaptions(id) {
      const running = fetching.get(id);
      if (running) return running;
      /** Only while the line is still this video's. */
      const tell = (next) => (state.transcribing?.id === id ? say(next) : core.notify());
      say({ id, isCaptions: true });
      const job = own.activeAdapter.callFeature('/api/sources/captions', { id }).then(async () => {
        await core.syncServer?.();
        fetching.delete(id);
        tell(null);
        return {};
      }, (err) => {
        const problem = err.message || 'The captions could not be fetched. YouTube may have changed something.';
        fetching.delete(id);
        tell({ id, isCaptions: true, problem });
        return { problem };
      });
      fetching.set(id, job);
      core.notify();
      return job;
    },
    isGettingCaptions: (id) => fetching.has(id),
    /** "Transcribe new episodes" of one show. `id` is the episode it was pressed on, when it was. */
    async setAutoShow(feed, on, id = '') {
      try {
        const speech = await own.activeAdapter.callFeature('/api/speech/shows', { id: feed, on });
        state.server = { ...state.server, speech };
        say(null);
      } catch (err) {
        say(id ? { id, problem: err.message || 'It could not be changed. Try again.' } : null);
      }
    },
    closeTranscribing: () => say(null),
  };
}

const button = (action, id, label, isFirst = false) => `<button type="button" class="b compact now-chip${isFirst ? ' is-first' : ''}" data-action="${action}" data-id="${id}">${label}</button>`;
const line = (text) => `<p class="media-line">${escapeHtml(text)}</p>`;
const minutes = (count) => `${count} ${count === 1 ? 'minute' : 'minutes'}`;

/** How far it is, in words. An estimate of the time left is only there once the server has one. */
export function progressLine({ state, done = 0, of = 0, leftSec }) {
  if (state === 'fetching') return of ? `Getting the sound from the publisher: ${megabytes(done)} of ${megabytes(of)}.` : 'Getting the sound from the publisher…';
  if (state === 'decoding') return 'Reading the sound…';
  if (state === 'waiting') return 'Paused while you dictate.';
  // The server says how long is left once it has worked for a minute, from the speed it measured.
  const left = leftSec === undefined ? 'working out the time left' : leftSec < 60 ? 'less than a minute left' : `about ${minutes(Math.round(leftSec / 60))} left`;
  return `Transcribed ${Math.floor(done / 60)} of ${minutes(Math.max(1, Math.round(of / 60)))} · ${left}`;
}

function renderModel(speech, id, name) {
  if (speech.state === 'fetching') {
    return `${line('Downloading the speech model…')}${renderBar(speech)}<div class="media-choices"><span class="media-line num">${megabytes(speech.done || 0)} of ${megabytes(speech.bytes)}</span>${button('stop-speech-model', id, 'Stop')}</div>`;
  }
  if (speech.state === 'ready') return `${line('The speech model is ready.')}<div class="media-choices">${button('pod-transcribe', id, TRANSCRIBE_LABEL, true)}${button('pod-transcribe-close', id, 'Not now')}</div>`;
  return `${line(`Transcribing needs the speech model. One download, ${megabytes(speech.bytes)}, from Hugging Face: NVIDIA Parakeet TDT 0.6B v3.`)}
    ${speech.problem ? line(speech.problem) : ''}
    <div class="media-choices" role="group" aria-label="${name}">${button('get-speech-model', id, speech.problem ? 'Try again' : 'Download model', true)}${button('pod-transcribe-close', id, 'Not now')}</div>`;
}

/** "Open in browser", for a video that gave no captions. */
export function openVideoLink(item, className) {
  const url = youtubeWatchUrl(videoIdOf(item));
  return url ? `<a class="${className}" data-open-browser href="${url}" target="_blank" rel="noopener noreferrer">Open in browser</a>` : '';
}

function renderCaptions(item, asked) {
  const body = asked.problem
    ? `<p class="media-line" role="status">${escapeHtml(asked.problem)}</p><div class="media-choices">${openVideoLink(item, 'b compact now-chip')}</div>`
    : `<p class="media-line" role="status">${CAPTIONS_BUSY}</p>`;
  return `<div class="transcribe" data-key="transcribe-${escapeHtml(item.id)}">${body}</div>`;
}

/** What stands under the buttons of an episode: the download it needs first, how far it is, or why it did not work. */
export function renderTranscribing(state, item) {
  if (item && !state.isReadOnly && state.transcribing?.isCaptions && state.transcribing.id === item.id && !item.transcriptRevision) return renderCaptions(item, state.transcribing);
  const speech = state.server?.speech;
  if (!item || !speech || state.isReadOnly) return '';
  const id = escapeHtml(item.id);
  const job = speech.job?.id === item.id ? speech.job : null;
  const asked = state.transcribing?.id === item.id ? state.transcribing : null;
  let body = '';
  if (job && ACTIVE.includes(job.state)) {
    const share = job.of ? Math.min(100, Math.round((job.done / job.of) * 1000) / 10) : 0;
    body = `<p class="media-line" role="status">${escapeHtml(progressLine(job))}</p>
      <svg class="dictation-bar" viewBox="0 0 100 1" preserveAspectRatio="none" role="progressbar" aria-label="Transcribing" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(share)}"><rect class="is-rest" width="100" height="1"/><rect width="${share}" height="1"/></svg>
      <div class="media-choices">${button('pod-transcribe-cancel', id, 'Cancel')}<span class="media-line">Goes on if you close this page. Stops if Counterphase restarts.</span></div>`;
  } else if (!canTranscribe(state, item)) {
    if (asked?.problem) body = `<p class="media-line" role="status">${escapeHtml(asked.problem)}</p>`;
    else if (item.transcriptMadeAt && !item.private && item.showFeed && speech.auto && !speech.auto.shows.some((show) => show.id === item.showFeed)) {
      body = `<div class="media-choices"><button type="button" class="b compact now-chip" data-action="pod-auto-on" data-id="${id}" data-feed="${escapeHtml(item.showFeed)}">Always transcribe this show</button></div>`;
    } else return '';
  }
  else if (asked?.needsModel) body = renderModel(speech, id, 'Speech model');
  else if (asked?.needsDecoder || (!asked && job?.message === NO_DECODER)) {
    body = `<p class="media-line" role="status">${escapeHtml(asked?.problem || NO_DECODER)}</p>
      <div class="media-choices">${button('pod-transcribe', id, 'Check again', true)}${button('pod-transcribe-close', id, 'Not now')}</div>`;
  } else if (asked?.problem) body = `<p class="media-line" role="status">${escapeHtml(asked.problem)}</p>`;
  else if (job?.state === 'failed') body = `<p class="media-line" role="status">${escapeHtml(job.message)}</p>`;
  return body ? `<div class="transcribe" data-key="transcribe-${id}">${body}</div>` : '';
}

/** Under the heading of a transcript that was made here: when, and what the summary is from. */
export function renderMadeHere(state, item) {
  if (!item.transcriptMadeAt) return '';
  const day = new Date(item.transcriptMadeAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' });
  if (item.kind === 'video') {
    const still = item.overviewWriter?.from === 'transcript' ? '' : ' Summary is still from the description.';
    return `<p class="muted-small transcript-made">From YouTube’s captions, ${day}.${still}</p>`;
  }
  const job = state.server?.speech?.job;
  const summary = job?.id === item.id && job.summary === 'writing' ? 'Writing the summary from the transcript…'
    : item.overviewWriter?.from === 'transcript' ? '' : 'Summary is still from the show notes.';
  return `<p class="muted-small transcript-made">Transcribed on this computer, ${day}.${summary ? ` ${summary}` : ''}</p>`;
}

/** When it is done while this page is open, the transcript is shown without another press. */
function showWhenDone(store, id) {
  waiting.get(store)?.();
  let hasStarted = false;
  const stop = store.subscribe(() => {
    const state = store.getState();
    const job = state.server?.speech?.job;
    const isMine = job?.id === id;
    hasStarted ||= isMine && ACTIVE.includes(job.state);
    if (state.items.find((item) => item.id === id)?.transcriptMadeAt) {
      stop();
      void store.loadPublisherTranscript(id);
    } else if (hasStarted && (!isMine || ['failed', 'cancelled'].includes(job.state))) stop();
  });
  waiting.set(store, stop);
}
const waiting = new WeakMap();

export const transcribeActions = {
  'pod-transcribe'({ store, id, event }) {
    if (event?.isTrusted === false) return;
    void store.transcribeEpisode(id);
    showWhenDone(store, id);
  },
  async 'pod-captions'({ store, id, event }) {
    if (event?.isTrusted === false) return;
    const { problem } = await store.getCaptions(id);
    if (!problem) void store.loadPublisherTranscript(id);
  },
  'pod-transcribe-cancel': ({ store, id }) => void store.cancelTranscribing(id),
  'pod-transcribe-close': ({ store }) => store.closeTranscribing(),
  'pod-auto-on': ({ store, el, id, event }) => (event?.isTrusted === false ? undefined : void store.setAutoShow(el.dataset.feed, true, id)),
  'pod-auto-off': ({ store, el, event }) => (event?.isTrusted === false ? undefined : void store.setAutoShow(el.dataset.feed, false)),
};
