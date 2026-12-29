/** What the person looks at in this window, so that “this” and “these” mean something. Only ids go with a question. */
import { withoutSignature } from '../mail/signature.js';
import { isForAgent } from '../mail/voice.js';
import { PLACE_NAMES } from './words.js';

const MAX_LISTED = 500;
const MAX_EXCLUDED = 100;
const isPhone = () => typeof window !== 'undefined' && window.matchMedia('(max-width: 760px)').matches;

/** The conversation is in view: in the side panel, or beside the text in Focus. */
export const isAskShown = ({ focus, panel }) => Boolean(focus?.isOpen ? focus.isAsking : panel.isOpen && panel.tab === 'ask');

export const isDropped = (ask, id) => Boolean(id) && Boolean(ask?.dropped?.includes(id) || ask?.conversation?.dropped?.includes(id));

/** Filters dropped items out of a list so removed chips never re-enter through the visible list. */
function filterList(ask, list) {
  if (!list) return null;
  const ids = list.ids.filter((id) => !isDropped(ask, id));
  return ids.length ? { ...list, ids } : null;
}

/**
 * The item in the reader: opened, or only shown beside the wide Feed. Summarise and Context open the shown one first,
 * as a click on it would, so they never answer "open an item first" while an item is on screen.
 */
export function readerItem(state) {
  return openItem(state) || (state.section === 'feed' && !isPhone() && state.selectedItem) || null;
}

/** Opens the item shown beside the Feed, if that is what is in the reader. @returns {any} the opened item or null */
export function openReaderItem(store) {
  const state = store.getState();
  const opened = openItem(state);
  if (opened) return opened;
  const shown = readerItem(state);
  if (!shown) return null;
  store.selectItem(shown.id);
  return openItem(store.getState()) || shown;
}

/** The item that is in view. In the Brief and on a phone that is only so after the person opened it. */
export function openItem(state) {
  // Focus holds one item in front of everything else.
  if (state.focus?.isOpen) return state.selectedItem || null;
  if (state.section === 'settings') return null;
  if (state.section === 'event') {
    const { card } = state.calendar;
    return card?.kind === 'entry' ? state.items.find(({ extra }) => extra?.event && extra.event === card.id) || null : null;
  }
  if ((state.section === 'today' || isPhone()) && !state.mobileDetailOpen) return null;
  if (state.section === 'feed' && state.openedId !== state.selectedId) return null;
  return state.selectedItem || null;
}

/** The list in view, with its name. The Brief and the calendar are more than a list. */
function openList(state) {
  if (['settings', 'event'].includes(state.section) || !state.visibleItems.length) return null;
  const status = { later: ', kept for later', done: ', done', hidden: ', hidden' }[state.statusFilter] || '';
  return { label: `${state.place.label}${status}`, ids: state.visibleItems.slice(0, MAX_LISTED).map(({ id }) => id) };
}

/** What the agent would see with the next question. */
export function seenNow(state) {
  const { ask } = state;
  const item = openItem(state);
  const dropped = Boolean(item) && isDropped(ask, item.id);
  if (!ask.seesScreen) return { place: '', item: null, list: null, filter: '', passage: null };
  const passage = ask.selected && ask.selected.item === item?.id && !dropped ? ask.selected : null;
  return { place: PLACE_NAMES[state.place.id] || state.place.label, item: dropped ? null : item, list: filterList(ask, ask.results || openList(state)), filter: ask.results ? '' : state.query.trim(), passage };
}

/** The mail that the person is writing, as it stands there now. */
function writingNow(state, item) {
  const { ask, mail } = state;
  if (ask.context?.chat) {
    const source = state.items.find(i => i.id === ask.context.id);
    if (!source || source.hiddenBy || source.localLabel?.localOnly || !isForAgent(state,source) || isDropped(ask, source.id)) return null;
  }
  const id = ask.context?.chat ? mail.details[ask.context.id]?.answer : mail.writing || mail.details[item?.id]?.answer;
  const one = ask.seesScreen && mail.drafts[id];
  if (!one || !['draft', 'refused'].includes(one.draft.state) || isDropped(ask, one.draft.reply?.id)) return null;
  const { account, to, cc, subject } = one.fields;
  return { account: account || one.draft.account, to, cc, subject: subject || '', text: withoutSignature(state, one), ...(one.draft.reply ? { reply: one.draft.reply.id } : {}) };
}

/** The same, as the server wants it. */
export function screenFor(state) {
  const { ask } = state;
  const { place, item, list, filter, passage } = seenNow(state);
  const rawSelection = ask.passage || passage;
  const selection = rawSelection && !isDropped(ask, rawSelection.item) ? rawSelection : null;
  const writing = writingNow(state, item);
  const added = ask.added.map(({ id }) => id);
  const excluded = [...new Set([...(ask.dropped || []), ...(ask.conversation?.dropped || [])])].filter((id) => !added.includes(id)).slice(-MAX_EXCLUDED);
  const listed = list || filterList(ask, ask.results);
  return {
    zone: Intl.DateTimeFormat().resolvedOptions().timeZone, added, isOnly: ask.isOnly,
    ...(excluded.length ? { excluded } : {}),
    ...(place ? { place } : {}), ...(filter ? { filter } : {}), ...(item ? { open: item.id } : {}),
    ...(writing ? { writing } : {}),
    ...(selection ? { selection: { item: selection.item, text: selection.text } } : {}),
    ...(listed ? { list: { label: listed.label, ids: listed.ids } } : {}),
  };
}

/** Strips controls and references belonging to removed items from the page snapshot sent to Ask. */
export function pageForAsk(page, ask) {
  if (!page) return undefined;
  const things = (page.things || []).filter(({ item, draft }) => !isDropped(ask, item) && !isDropped(ask, draft?.reply));
  const cursor = page.cursor && things.some(({ ref }) => ref === page.cursor.ref) ? page.cursor : undefined;
  return {
    ...page,
    ...(isDropped(ask, page.open) ? { open: undefined } : {}),
    ...(isDropped(ask, page.row) ? { row: undefined } : {}),
    ...(isDropped(ask, page.selected?.item) ? { selected: undefined } : {}),
    ...(cursor ? { cursor } : { cursor: undefined }),
    things,
  };
}

/** What is brought in and shown above the box: what the server has, and what goes with the next question. */
export function sourcesOf({ ask }) {
  const known = (ask.conversation?.added || []).filter(({ id }) => !ask.added.some((one) => one.id === id));
  return [...known, ...ask.added];
}
