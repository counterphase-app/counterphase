/**
 * Under an answer about an episode or a video that nobody has the words of: one button that makes the transcript and asks
 * the same question again in the same conversation. The server says when there is one to offer (modules/ask/offer.mjs).
 */
import { ACTIVE, CAPTIONS_BUSY, openVideoLink, progressLine } from '../../player/transcribe.js';
import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';

export const NEEDS_MODEL = 'Transcribing needs the speech model. Choose “Transcribe on this computer” on the episode to download it.';
export const ASK_LATER = 'The transcript is ready. Open that conversation to get the answer.';
const NOT_TRANSCRIBED = 'It could not be transcribed. Try again.';
const LABELS = { captions: 'Get the transcript and answer', speech: 'Transcribe and answer' };

const itemOf = (state, id) => [...state.items, state.selectedItem].find((item) => item?.id === id);

export function renderTranscriptOffer(turn, state, { isLast }) {
  if (!isLast || !turn.offer || state.isReadOnly) return '';
  const { item: id, way } = turn.offer;
  const item = itemOf(state, id);
  const asked = state.askTranscript?.turn === turn.id ? state.askTranscript : null;
  // Another page pressed the button, or this one before it was closed, and the episode is still being transcribed.
  const job = state.server?.speech?.job;
  const isUnderWay = !asked && turn.later && job?.id === id && ACTIVE.includes(job.state);
  if (isUnderWay) return `<div class="ask-progress"><i></i><span role="status">${escapeHtml(progressLine(job))}</span></div>`;
  if (asked?.problem) {
    return `<p class="ask-line" role="status">${escapeHtml(asked.problem)}</p>${way === 'captions' && item ? `<div class="context-actions">${openVideoLink(item, 'btn compact')}</div>` : ''}`;
  }
  if (asked) {
    const isMine = way === 'speech' && job?.id === id && ACTIVE.includes(job.state);
    const line = way === 'captions' ? CAPTIONS_BUSY : progressLine(isMine ? job : { state: 'fetching' });
    return `<div class="ask-progress"><i></i><span role="status">${escapeHtml(line)}</span>${isMine ? `<button type="button" data-action="pod-transcribe-cancel" data-id="${escapeHtml(id)}">${iconSvg('stop', 14)}Cancel</button>` : ''}</div>`;
  }
  // It has one by now, made from the reader or the player.
  if (item?.transcriptRevision) return '';
  return `<div class="context-actions"><button type="button" class="btn compact" data-action="ask-transcript" data-id="${escapeHtml(turn.id)}">${iconSvg('transcript', 14)}${LABELS[way]}</button></div>`;
}

/** Transcribes, and waits for the server to be done with it. @returns {Promise<{ problem?: string }>} */
async function transcribe(store, id) {
  if (store.getState().server?.speech?.state !== 'ready') return { problem: NEEDS_MODEL };
  await store.transcribeEpisode(id);
  const refused = store.getState().transcribing;
  if (refused?.id === id && (refused.problem || refused.needsModel)) return { problem: refused.problem || NEEDS_MODEL };
  return new Promise((resolve) => {
    let stop = () => {};
    let isOver = false;
    const look = () => {
      if (isOver) return;
      const state = store.getState();
      const job = state.server?.speech?.job;
      const isMine = job?.id === id;
      if (isMine && ACTIVE.includes(job.state)) return;
      isOver = true;
      stop();
      const isMade = itemOf(state, id)?.transcriptMadeAt || (isMine && job.state === 'done');
      resolve(isMade ? {} : { problem: (isMine && job.message) || NOT_TRANSCRIBED });
    };
    stop = store.subscribe(look);
    look();
  });
}

/** The question that waited, with the transcript. The server asks it once, whichever page gets there first. */
async function askNow(store, turn, item) {
  store.addToAsk(item);
  await store.sendQuestion(turn.text, { after: turn.id });
}

/** Questions that this page already sent, so that one the server refused is not sent again and again. */
const tried = new WeakMap();

/**
 * A question that waited for its transcript while no page saw it through: asked when its conversation is open here and
 * the transcript is there. Looked at after every change, so it has to be quick.
 */
export function resumeWaitingQuestion(store) {
  if (!store.peek().ask?.conversation?.turns?.at(-1)?.later) return;
  const state = store.getState();
  const { ask, panel, askTranscript } = state;
  const conversation = ask.conversation;
  const turn = conversation.turns.at(-1);
  if (state.isReadOnly || !panel?.isOpen || panel.tab !== 'ask' || conversation.id !== ask.id) return;
  if (ask.isSending || conversation.isWorking || (askTranscript && !askTranscript.problem)) return;
  if (!itemOf(state, turn.later.item)?.transcriptRevision) return;
  const done = tried.get(store) || new Set();
  if (done.has(turn.id)) return;
  tried.set(store, done.add(turn.id));
  queueMicrotask(() => void askNow(store, turn, turn.later.item));
}

export const transcriptOfferActions = {
  async 'ask-transcript'({ store, id, event }) {
    const state = store.getState();
    const turn = state.ask.conversation?.turns.find((one) => one.id === id);
    const conversation = state.ask.id;
    const running = state.askTranscript;
    if (!event?.isTrusted || !turn?.offer || (running && !running.problem)) return;
    const { item, way } = turn.offer;
    const about = { turn: id, item, way };
    store.setAskTranscript(about);
    // From here on the question is not lost when this page closes.
    const marked = store.markAskLater(conversation, id);
    const { problem } = way === 'captions' ? await store.getCaptions(item) : await transcribe(store, item);
    await marked;
    if (problem) {
      store.setAskTranscript({ ...about, problem });
      return void store.markAskLater(conversation, id, { drop: true });
    }
    await store.syncServer?.();
    store.setAskTranscript(null);
    // Another conversation is open by now: the question is not put into that one. It is asked when its own is opened,
    // and there is nothing to say when that one was deleted.
    const now = store.getState().ask;
    if (now.id !== conversation) return now.list?.some((one) => one.id === conversation) ? store.say(ASK_LATER) : undefined;
    if (await marked) return askNow(store, turn, item);
    store.addToAsk(item);
    await store.sendQuestion(turn.text);
  },
};
