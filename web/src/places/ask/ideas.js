/**
 * When Ask opens on an item that has no suggested questions yet, the server is asked to put it at the front of the
 * Intelligence review. Never a request of its own: the next review writes them. It asks once for each item while the
 * panel shows it, and again every few seconds while the server says it is working, for at most half a minute.
 */
import { seenNow, sourcesOf } from './screen.js';
import { hasAi, suggestionsFor } from './words.js';

const FINAL = ['done', 'none', 'off'];

/** The one item the start of Ask is about, or null. */
export function askItem(state) {
  const { ask } = state;
  if (!state.panel?.isOpen || state.panel.tab !== 'ask' || ask.id || ask.conversation || ask.results || ask.prompt || !hasAi(state)) return null;
  const sources = sourcesOf(state);
  if (sources.length > 1) return null;
  const id = sources[0]?.id || seenNow(state).item?.id;
  const item = id && (state.items.find((one) => one.id === id) || (state.selectedItem?.id === id ? state.selectedItem : null));
  if (!item || item.private || item.localLabel?.localOnly || state.isReadOnly) return null;
  return ['mail', 'reading', 'podcast', 'video', 'social'].includes(item.kind) ? item : null;
}

/**
 * @param {{ store: any, call: (path: string, body: unknown) => Promise<any>, refresh?: () => unknown, repeatMs?: number, giveUpMs?: number }} options
 */
export function followAskIdeas({ store, call, refresh = () => {}, repeatMs = 3000, giveUpMs = 30_000 }) {
  let current = null;
  let timer = null;
  let since = 0;
  const asked = new Set();

  async function step(item) {
    let answer;
    try {
      answer = await call(item.kind === 'mail' ? '/api/mail/asks' : '/api/ai/asks', { id: item.id });
    } catch {
      answer = { state: 'none' };
    }
    if (current !== item.id) return;
    store.setAskIdeasWait({ id: item.id, state: answer?.state || 'none' });
    // The questions are written: fetch them now, not at the next regular look, which can be a minute away.
    if (answer?.state === 'done') void refresh();
    if (!FINAL.includes(answer?.state) && Date.now() - since < giveUpMs) timer = setTimeout(() => void step(item), repeatMs);
    else if (!FINAL.includes(answer?.state)) store.setAskIdeasWait({ id: item.id, state: 'none' });
  }

  function update(state) {
    const item = askItem(state);
    const wants = item && !suggestionsFor(item).length ? item : null;
    const id = wants?.id ?? null;
    if (id === current) return;
    clearTimeout(timer);
    current = id;
    if (!id) {
      if (state.ask.ideasWait) store.setAskIdeasWait(null);
      return;
    }
    // Once for each item in this window. A second look gets what the server has kept.
    if (asked.has(id)) return;
    asked.add(id);
    since = Date.now();
    void step(wants);
  }

  const unsubscribe = store.subscribe(update);
  return () => {
    unsubscribe();
    clearTimeout(timer);
  };
}
