/**
 * Transcript, Summarise, and Save or export for an episode or a video: one row on the Now playing card and in the reader.
 * The choices open in the row itself. A menu over an embedded video would pause it, so there is none here.
 */
import { openItem } from '../places/ask/screen.js';
import { renderMomentList } from '../shared/moments.js';
import { downloadText } from '../shared/download.js';
import { aiMark } from '../shared/aiMark.js';
import { escapeHtml, formatTime } from '../shared/html.js';
import { iconSvg } from '../shared/icons.js';
import { aboutItem, documentFileName, documentMarkdown, documentText, inertMarkdown } from '../shared/noteDocument.js';
import { longerParagraphs, writtenSummary } from '../reader/aiSummary.js';
import { summaryIsPrivate } from '../reader/openedSummary.js';
import { playerItem } from './playable.js';
import { ACTIVE, canGetCaptions, canTranscribe, CAPTIONS_LABEL, renderTranscribing, TRANSCRIBE_LABEL } from './transcribe.js';
import { cuesOf, hasDeclaredTranscript } from './transcript.js';

const REPEAT_MS = 1500;
const PENDING = ['waiting', 'working', 'busy'];
export const NO_TRANSCRIPT = 'No transcript is available for this one.';
const LINES = {
  no_transcript: NO_TRANSCRIPT,
  transcript_failed: 'The transcript could not be loaded. Try again.',
  private: 'This item is private, so it is not sent to the AI.',
  off: 'Summaries need an AI. Choose one in Settings.',
  paused: 'Summaries are paused for now.',
  none: 'There is too little text to summarise.',
  unavailable: 'This item is no longer here.',
  failed: 'The summary could not be written. Try again.',
};
const itemOf = (state, id) => (state.selectedItem?.id === id ? state.selectedItem : playerItem(state, id)) || null;

export function mediaActsSlice(core) {
  const { state, own } = core;
  /** The part of the row that is open, and the line under it. `place` says which row: on the card, in the reader or in Context. */
  state.mediaAct = /** @type {null | { id: string, place: string, part?: string, line?: string, isBusy?: boolean }} */ (null);
  /** The summary that was asked for on the card. It stands in Context. */
  state.mediaSummary = /** @type {null | { id: string, detail: boolean, state: string, line?: string }} */ (null);
  const viewer = globalThis.crypto.randomUUID();
  return {
    setMediaAct(act) {
      state.mediaAct = act;
      core.notify();
    },
    setMediaSummary(summary) {
      state.mediaSummary = summary;
      core.notify();
    },
    /** In the reader the summary stands at the top already. It opens there at the length that was asked for. */
    showSummaryAt(id, detail) {
      Object.assign(state, { summaryShown: id, summaryExpanded: detail ? id : null });
      core.notify();
    },
    askFromTranscript(id, depth, retry = false) {
      const isNote = depth === 'note';
      return own.activeAdapter.callFeature(isNote ? '/api/ai/note' : '/api/ai/summary', {
        id, fromTranscript: true, retry, ...(isNote ? {} : { viewer, itemSummary: true, detail: depth === 'longer' }),
      }).catch(() => ({ state: 'failed' }));
    },
    saveMediaText: (file) => own.activeAdapter.callFeature('/api/knowledge/save-text', { title: file.name, content: file.content, id: file.id }),
  };
}

/* ---- What is kept ---- */

const fileOf = (item, name, body, plain) => {
  const at = Date.now();
  const about = { title: item.title, ...aboutItem(item), at };
  return { id: item.id, name, at, content: documentMarkdown({ ...about, body }), text: documentText({ ...about, body: plain }) };
};

export function transcriptFile(state, item) {
  const cues = item && !item.private ? cuesOf(state, item) : [];
  if (!cues.length) return null;
  const time = ({ timeSec }) => (timeSec === undefined ? '' : formatTime(timeSec));
  const oneLine = (text) => inertMarkdown(String(text).replace(/\s+/g, ' ').trim());
  return fileOf(item, `${item.title} transcript`,
    `## Transcript\n\n${cues.map((cue) => [time(cue) && `**${time(cue)}**`, cue.speaker && `${oneLine(cue.speaker)}:`, oneLine(cue.text)].filter(Boolean).join(' ')).join('\n\n')}`,
    `Transcript\n\n${cues.map((cue) => [time(cue), cue.speaker && `${cue.speaker}:`, cue.text].filter(Boolean).join(' ')).join('\n')}`);
}

export function summaryFile(state, item) {
  const short = item && !item.private ? writtenSummary(state, item) : '';
  if (!short) return null;
  const { text = '', points = [] } = item.contextSummary || {};
  const by = `Written by ${item.overviewWriter?.by || 'your AI'} from ${item.overviewWriter?.from === 'transcript' ? 'the transcript' : 'the description'}.`;
  const make = (clean, heading) => [heading('Summary'), clean(short), clean(text), points.length && heading('Takeaways'), points.map((point) => `- ${clean(point)}`).join('\n'), by].filter(Boolean).join('\n\n');
  return fileOf(item, `${item.title} summary`, make(inertMarkdown, (words) => `## ${words}`), make(String, String));
}

/* ---- The row ---- */

const chip = (action, label, { id, place, more = '', icon = '', disabled = false }) =>
  `<button type="button" class="b compact now-chip media-act" data-action="${action}" data-id="${id}" data-place="${place}"${more}${disabled ? ' disabled' : ''}>${icon ? iconSvg(icon, 14) : ''}<span>${label}</span></button>`;

function choicesOf(state, item, act, about) {
  if (act?.part === 'summarise') {
    return `<div class="media-choices" role="group" aria-label="Length of the summary">${[['short', 'Short'], ['longer', 'Longer'], ['note', 'Detailed note']]
      .map(([depth, label]) => chip('media-summarise', label, { ...about, more: ` data-depth="${depth}"`, disabled: act.isBusy })).join('')}</div>`;
  }
  if (act?.part !== 'keep') return '';
  const kb = state.server?.knowledge;
  const group = (what, name) => `<div class="media-choices" role="group" aria-label="${name}"><span class="media-what">${name}</span>
    ${!kb ? '' : kb.folder ? chip('media-save', kb.isObsidian ? 'Save to Obsidian' : 'Save to notes', { ...about, more: ` data-what="${what}"`, disabled: act.isBusy }) : chip('note-choose-folder', 'Choose notes folder…', { ...about, more: ` data-what="${what}"` })}
    ${['md', 'txt'].map((ext) => chip('media-export', `.${ext}`, { ...about, more: ` data-what="${what}" data-ext="${ext}" aria-label="Export ${name.toLowerCase()} as .${ext}"`, disabled: act.isBusy })).join('')}</div>`;
  return (hasDeclaredTranscript(state, item) ? group('transcript', 'Transcript') : '') + (summaryFile(state, item) ? group('summary', 'Summary') : '');
}

/** @param {any} state @param {any} item @param {'card' | 'reader' | 'panel'} place */
export function renderMediaActs(state, item, place) {
  if (!state.isServerMode || state.isReadOnly || !item) return '';
  const about = { id: escapeHtml(item.id), place };
  const act = state.mediaAct?.id === item.id && state.mediaAct.place === place ? state.mediaAct : null;
  const part = (name, label, icon) => chip('media-act', label, { ...about, icon, more: ` data-part="${name}" aria-expanded="${act?.part === name}"` });
  // An episode without the publisher's transcript can be transcribed here instead, and a video has its captions.
  const isFetching = state.transcribing?.isCaptions && state.transcribing.id === item.id && !state.transcribing.problem;
  const isBusy = state.server?.speech?.job?.id === item.id && ACTIVE.includes(state.server.speech.job.state);
  const transcript = hasDeclaredTranscript(state, item)
    ? chip('pod-open-transcript', 'Transcript', { ...about, icon: 'transcript' })
    : canTranscribe(state, item)
      ? chip('pod-transcribe', isBusy ? 'Transcribing…' : TRANSCRIBE_LABEL, { ...about, icon: 'transcript', disabled: isBusy })
      : canGetCaptions(state, item)
        ? chip('pod-captions', isFetching ? 'Getting transcript…' : CAPTIONS_LABEL, { ...about, icon: 'transcript', disabled: isFetching })
        : chip('media-act', 'Transcript', { ...about, icon: 'transcript', more: ' data-part="transcript"' });
  // Each action is said once. The reader's toolbar has Summarise already, so its row only offers the transcript's own summary.
  const summarise = place !== 'reader' ? part('summarise', 'Summarise', 'summary')
    : hasDeclaredTranscript(state, item) ? part('summarise', 'Summarise transcript', 'summary') : '';
  const transcribing = renderTranscribing(state, item);
  const isOfferedBelow = transcribing.includes('data-action="pod-transcribe"');
  return `<div class="media-acts" data-key="media-acts-${place}">
    <div class="media-row" role="group" aria-label="Transcript, summary and export">${isOfferedBelow ? '' : transcript}${summarise}${part('keep', 'Save or export', 'download')}</div>
    ${transcribing}
    ${choicesOf(state, item, act, about)}
    ${place === 'card' ? '' : renderMomentList(item)}
    <p class="media-line" role="status"${act?.line ? '' : ' hidden'}>${escapeHtml(act?.line || '')}</p>
  </div>`;
}

/** The summary asked for on the card, in Context. `withPoints` when Context has no list of its own for them. */
export function renderMediaSummary(state, item, { withPoints = true } = {}) {
  const asked = state.mediaSummary?.id === item?.id ? state.mediaSummary : null;
  if (!asked || summaryIsPrivate(item)) return '';
  const mark = `${aiMark({ label: 'AI' })} `;
  const detail = asked.detail ? item.contextSummary : null;
  const text = detail?.text || writtenSummary(state, item);
  const body = PENDING.includes(asked.state) ? '<p class="sum mute" role="status">Writing from the transcript…</p>'
    : asked.state === 'done' && text ? longerParagraphs(text, 'sum', mark)
      + (withPoints && detail?.points?.length ? `<ul>${detail.points.map((point) => `<li dir="auto">${escapeHtml(point)}</li>`).join('')}</ul>` : '')
      + `<p class="sm mute">Written by ${escapeHtml(item.overviewWriter?.by || 'your AI')} from the transcript.</p>`
      : `<p class="sum mute" role="status">${escapeHtml(asked.line || LINES.failed)}</p>`;
  return `<section class="media-summary" aria-label="Summary"><h3>Summary</h3>${body}</section>`;
}

/* ---- What the buttons do ---- */

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let round = 0;

/** Asks. When the server does not have the transcript, it is loaded from the publisher once, and asked again. */
async function ask(store, id, depth, retry) {
  const first = await store.askFromTranscript(id, depth, retry);
  if (first.state !== 'no_transcript') return first;
  return await store.loadPublisherTranscript(id, { again: true }) ? store.askFromTranscript(id, depth, retry) : { state: 'transcript_failed' };
}

async function summarise(store, id, depth, place) {
  const mine = ++round;
  const detail = depth === 'longer';
  const say = (line, isBusy = false) => {
    const act = store.getState().mediaAct;
    if (act?.id === id && act.place === place) store.setMediaAct({ ...act, line, isBusy });
  };
  say('Asking for the summary…', true);
  let answer = await ask(store, id, depth, true);
  if (mine !== round) return say('');
  const lineOf = () => answer.message || LINES[answer.state] || LINES.failed;
  if (!PENDING.includes(answer.state) && answer.state !== 'done') return say(lineOf());
  if (depth === 'note') {
    say('');
    store.openNote(id, { fromTranscript: true });
    return;
  }
  const inReader = place === 'reader';
  if (inReader) say('Writing from the transcript…', true);
  else {
    say('');
    store.setMediaSummary({ id, detail, state: answer.state });
    store.openTranscriptPanel(id);
  }
  while (PENDING.includes(answer.state)) {
    await pause(REPEAT_MS);
    if (mine !== round) return say('');
    answer = await store.askFromTranscript(id, depth);
  }
  if (answer.state === 'done') await store.syncServer();
  if (mine !== round) return say('');
  if (!inReader) {
    // Open in the reader, it is on the card there, and Context does not say it again.
    if (answer.state === 'done' && openItem(store.getState())?.id === id) store.showSummaryAt(id, detail);
    return store.setMediaSummary({ id, detail, state: answer.state, line: lineOf() });
  }
  say(answer.state === 'done' ? '' : lineOf());
  if (answer.state === 'done') store.showSummaryAt(id, detail);
}

/** Makes the file, after loading the transcript when it is not here yet. */
async function fileFor(store, id, what) {
  const make = () => (what === 'summary' ? summaryFile : transcriptFile)(store.getState(), itemOf(store.getState(), id));
  return make() || (what === 'transcript' && await store.loadPublisherTranscript(id) ? make() : null);
}

async function keep(store, el, id, use) {
  const { what, place } = el.dataset;
  const say = (line, isBusy = false) => {
    const act = store.getState().mediaAct;
    if (act?.id === id && act.place === place) store.setMediaAct({ ...act, line, isBusy });
  };
  say(what === 'transcript' ? 'Getting the transcript…' : '', true);
  const file = await fileFor(store, id, what);
  if (!file) return say(LINES.transcript_failed);
  try {
    say(await use(file));
  } catch (err) {
    say(err.message || 'It could not be saved. Try again.');
  }
}

/** "Choose notes folder…" under an episode or a video: the file is saved once there is a folder. */
export function chooseForMedia(store, id, what) {
  const item = itemOf(store.getState(), id);
  store.chooseNotesFolder({ id, title: item?.title, run: async () => {
    const file = await fileFor(store, id, what);
    return file ? `Saved as ${(await store.saveMediaText(file)).fileName}` : false;
  } });
}

export const mediaActions = {
  'media-act'({ store, el, id }) {
    const { part, place } = el.dataset;
    const state = store.getState();
    const item = itemOf(state, id);
    if (!item) return;
    const isSame = state.mediaAct?.id === id && state.mediaAct.place === place && state.mediaAct.part.replace('-off', '') === part;
    if (isSame) return store.setMediaAct(null);
    const isPrivate = part === 'summarise' && summaryIsPrivate(item);
    const hasNone = !hasDeclaredTranscript(state, item);
    // A closed choice has its reason instead: nothing is offered that cannot be done.
    const line = isPrivate ? LINES.private : hasNone ? item.private ? 'This item is private, so no transcript is loaded for it.' : NO_TRANSCRIPT : '';
    store.setMediaAct({ id, place, part: line && part === 'summarise' ? 'summarise-off' : part, line });
  },
  'media-summarise': ({ store, el, id, event }) => (event?.isTrusted === false ? undefined : void summarise(store, id, el.dataset.depth, el.dataset.place)),
  'media-export': ({ store, el, id, event }) => (event?.isTrusted === false ? undefined : void keep(store, el, id, (file) => {
    const extension = el.dataset.ext === 'txt' ? 'txt' : 'md';
    const fileName = documentFileName(file.name, file.at, extension);
    downloadText({ fileName, content: extension === 'txt' ? file.text : file.content });
    return `Exported as ${fileName}`;
  })),
  'media-save': ({ store, el, id, event }) => (event?.isTrusted === false ? undefined : void keep(store, el, id, async (file) => `Saved as ${(await store.saveMediaText(file)).fileName}`)),
};
