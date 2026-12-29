import { openItem } from '../places/ask/screen.js';
import { isLongOrLinkedSocialPost, isSocialPost } from '../shared/socialSummary.js';

const PENDING = ['waiting', 'working'];
export const canAutoSummary = (item) => ['reading', 'podcast', 'video', 'mail'].includes(item?.kind) && !item.mail?.signInCode;
export const canShowSummary = (item) => Boolean(item) && (canAutoSummary(item) || isLongOrLinkedSocialPost(item));
export const summaryIsPrivate = item => item.private || item.noAi || item.localLabel?.localOnly || item.mail?.sortState === 'private';

/** Prioritise the open item after a short stay. An explicit request also asks for takeaways. */
export function createOpenedSummaries({ store, call, refresh, viewer = globalThis.crypto.randomUUID(), stayMs = 900, repeatMs = 1500 }) {
  let current = null;
  let direct = null;
  /** A retry of the short summary counts once: coming back to the item later does not ask for it again. */
  let retried = null;
  let evidenceState = null;
  let available = false;
  let asked = false;
  let timer;
  let generation = 0;

  const ask = (id, detail = false, retry = false) => call('/api/ai/summary', { id, viewer, itemSummary: true, detail, retry });

  async function step(id, version, detail, retry) {
    asked = true;
    let answer;
    try {
      answer = await ask(id, detail, retry);
      if (version === generation && (answer.state === 'done' || detail && answer.state === 'none')) await refresh();
    } catch {
      answer = { state: 'failed' };
    }
    if (version !== generation) return;
    store.setSummaryWait({ id, state: answer.state, detail, message: answer.message, ...(answer.reason ? { reason: answer.reason } : {}) });
    if (PENDING.includes(answer.state)) timer = setTimeout(() => void step(id, version, detail, false), repeatMs);
  }

  function update(state) {
    // In Library, going from tab to tab only shows what is kept here: the row that is selected by itself asks for nothing.
    const item = state.section === 'saved' && state.openedId !== state.selectedId ? null : openItem(state);
    const id = state.isServerMode && !state.isReadOnly && canShowSummary(item) ? item.id : null;
    const requested = id && state.summaryRequest?.id === id ? state.summaryRequest : null;
    const text = id ? (item.kind === 'mail' ? state.mail.details[id]?.hasRest : state.articles[id]?.state) : null;
    const hasApi = Boolean(state.server?.ai);
    if (id === current && requested === direct && text === evidenceState && hasApi === available) return;
    const moved = id !== current;
    const explicit = Boolean(requested && requested !== direct && requested !== retried);
    if (requested?.detail === false) retried = requested;
    if (moved && asked) {
      void ask(null).catch(() => {});
      asked = false;
    }
    const detail = Boolean(requested && requested.detail !== false && (explicit || !moved && direct));
    current = id;
    direct = requested;
    evidenceState = text;
    available = hasApi;
    const version = ++generation;
    clearTimeout(timer);
    if (!id || summaryIsPrivate(item) || (detail && item.contextSummary && text !== 'ready' && text !== false)) {
      store.setSummaryWait(null);
      return;
    }
    // Social posts never trigger automatic summaries on open; long/linked posts summarise only when the person presses Summarise.
    if (isSocialPost(item) && !detail) {
      store.setSummaryWait(null);
      return;
    }
    if (!hasApi) {
      store.setSummaryWait(detail ? { id, state: 'off', detail } : null);
      return;
    }
    if (explicit || detail || (moved && !item.overview && !item.mail?.summary)) store.setSummaryWait({ id, state: 'waiting', detail });
    else if (moved) store.setSummaryWait(null);
    timer = setTimeout(() => void step(id, version, detail, explicit), explicit || moved ? 0 : stayMs);
  }

  const unsubscribe = store.subscribe(update);
  return () => {
    unsubscribe();
    clearTimeout(timer);
    generation += 1;
    if (asked) void ask(null).catch(() => {});
  };
}
