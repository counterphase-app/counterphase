/**
 * Ask in the one bar that finds and asks. Return on a question asks it at once, Shift with Return only puts it in the box
 * of a new conversation, and what has its words stands below it.
 */
import { keyCap } from '../../shared/shortcuts.js';
import { openItem } from './screen.js';
import { hasAi, kindName } from './words.js';

const MAX_RECENT = 3;
const row = (act, title, sub, more = {}) => ({ act, title, sub, icon: 'ask', tone: 'voice', ...more });

/** What the list shows of them is what the agent may look at. Private results are shown to the person only. */
const askable = (results) => results.filter(({ isHere = true, isPrivate, kind }) => isHere && !isPrivate && !['reminder', 'highlight'].includes(kind)).map(({ id }) => id);

/** Before anything is typed. */
export function askBefore(state) {
  if (!hasAi(state)) return [];
  const item = openItem(state);
  const recent = state.ask.list.slice(0, MAX_RECENT).map(({ id, title }) => row('ask-open', title, '', { id }));
  return [
    // First, so that Return in an empty bar opens Ask.
    { title: 'Ask', results: [row('ask-blank', 'Open Ask', ''), ...(item && !item.private ? [row('open-ask', `Ask about this ${kindName(item)}`, item.title, { id: item.id, key: 'A' })] : [])] },
    ...(recent.length ? [{ title: 'Recent conversations', results: recent }] : []),
  ];
}

/** @param {any} state @param {string} query @param {any[]} found   What is in view, for “these results” @returns {{ group: any, isFirst: boolean } | null} */
export function askFor(state, query, found) {
  if (!hasAi(state)) return null;
  const ids = askable(found);
  const results = [row('ask-draft', `Ask: ${query}`, `${keyCap('↵')} asks now · ${keyCap('⇧↵')} only fills the box`), ...(ids.length > 1 ? [row('ask-results', `Ask about these ${ids.length} results`, '')] : [])];
  return { isFirst: true, group: { title: 'Ask', results } };
}

/** A question from the bar, in a conversation of its own. When it could not be sent it stands in the box. */
async function askNow(store, text) {
  store.openAsk(undefined, { isNew: true });
  if (!await store.sendQuestion(text)) store.keepAskDraft(text);
}

/**
 * @param {{ store: any, act: string, id: string, focus: () => void, send?: boolean }} row   `send` when a person chose it, without Shift
 * @returns {boolean} Whether it was a row of Ask
 */
export function takeAskRow({ store, act, id, focus, send = false }) {
  const { find } = store.getState();
  if (act === 'ask-draft') {
    const typed = String(find.query || find.answer?.query || '').trim();
    if (!typed) store.openAsk();
    else if (send) void askNow(store, typed);
    else store.openAsk(undefined, { isNew: true, draft: typed });
  } else if (act === 'ask-blank') store.openAsk();
  else if (act === 'ask-open') store.showConversation(id);
  else if (act === 'open-ask') store.openAsk(id);
  else if (act === 'ask-results') store.askAboutResults({ label: `“${find.answer.query}”`, ids: askable(find.answer.results) });
  else return false;
  focus();
  return true;
}
