/**
 * Search X from Find, for a person with X through Grok on. Nothing goes to xAI while they type: one press is one search.
 * The last search stays in this page's memory, for the same words, so that opening a result does not mean paying twice.
 * Only the person can press these rows, never an agent.
 */
import { openReaderLink } from '../../reader/linkReader.js';
import { isAgentAction } from '../../shared/agentAction.js';

/** The most that X through Grok follows. The server cuts a longer list without a word. */
const MAX_PEOPLE = 100;
const ACTS = ['x-search', 'x-wait', 'x-open', 'x-follow'];
const row = (act, title, sub, more = {}) => ({ act, title, sub, mark: 'x', ...more });
const day = (at) => new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' });

/** `isAgain` under results that are already there: small, and still the one press that costs a search. */
function searchRow(x, query, isAgain = false) {
  const left = x.searchesLeft;
  const title = isAgain ? 'Search again' : `Search X for “${query}”`;
  const look = isAgain ? { mark: '', icon: 'reset', tone: 'ink', isSmall: true } : {};
  if (left > 0) return row('x-search', title, `Uses 1 of about ${left} X ${left === 1 ? 'search' : 'searches'} left this month`, look);
  // Shown as off. A press opens the setting, where the limit is.
  const again = x.budget?.resetsAt ? ` It starts again on ${day(x.budget.resetsAt)}.` : '';
  return row('open-setting', title, `Not enough is left of this month’s X allowance.${again} Open the X setting.`, { ...look, id: 'feed.x', isOff: true });
}

/** The posts, and after the first one of each account the row that follows it. */
function postRows(x, { results }) {
  const known = new Set((x.people || []).map((handle) => handle.toLowerCase()));
  const isFull = (x.people || []).length >= MAX_PEOPLE;
  return results.flatMap(({ url, handle, author, text, at, isExact }) => {
    const post = row('x-open', text, [author, !isExact && 'Grok’s wording'].filter(Boolean).join(' · '), { id: url, at });
    if (!handle || known.has(handle.toLowerCase())) return [post];
    known.add(handle.toLowerCase());
    return [post, row('x-follow', `Follow @${handle}`, isFull ? `You already follow ${MAX_PEOPLE} accounts on X` : 'Adds them to the people you follow on X',
      { id: handle, isOff: isFull })];
  });
}

/** The group of rows about X for what was asked last: none, or one. */
export function xGroups(state, query) {
  const x = state.server?.x;
  if (!query || !state.isServerMode || state.isReadOnly || !x?.canSearch || !x.hasKey) return [];
  const found = state.xFound?.query === query ? state.xFound : null;
  const group = (results, note) => [{ title: 'On X', results, note }];
  if (found?.state === 'loading') return group([row('x-wait', 'Searching X…', 'This can take a minute', { isBusy: true })]);
  if (found?.state === 'done') {
    return group([...postRows(x, found), searchRow(x, query, true)], found.note || (found.results.length ? '' : 'X returned no posts for this.'));
  }
  return group([searchRow(x, query)], found?.message);
}

/** For a screen reader. '' when X has nothing to say. */
export function xAnnounce({ xFound: x, find }) {
  if (!x || x.query !== find.answer?.query) return '';
  if (x.state === 'loading') return 'Searching X';
  if (x.state !== 'done') return x.message || '';
  return x.note || `${x.results.length} from X`;
}

export function xSlice(core) {
  const { state, own } = core;
  const call = (path, payload) => own.activeAdapter.callFeature(path, payload);
  /** Changes what was found, only while it is still the last search. Find can be shut in the meantime. */
  const update = (search, patch) => {
    if (state.xFound?.search !== search) return;
    state.xFound = { ...state.xFound, ...patch };
    core.notify();
  };
  /** One follow at a time: each sends the whole list, and a name that is left out loses its posts. */
  let following = Promise.resolve();

  return {
    async searchX() {
      const query = state.find.answer?.query;
      const before = state.xFound?.query === query ? state.xFound : null;
      if (isAgentAction() || !query || before?.state === 'loading') return;
      const search = Symbol(query);
      state.xFound = { search, query, state: 'loading', results: [] };
      core.notify();
      const answer = await call('/api/x/search', { query }).catch((err) => ({ state: 'failed', message: err.message }));
      // What was paid for before stays when the new search fails.
      if (answer.state !== 'done' && before?.state === 'done') update(search, { state: 'done', results: before.results, note: answer.message });
      else update(search, { state: answer.state, results: answer.results || [], message: answer.message || '' });
    },
    followOnX(handle) {
      if (isAgentAction() || !state.xFound) return following;
      const { search } = state.xFound;
      following = following.then(async () => {
        try {
          const { people } = await call('/api/x/status');
          if (people.length >= MAX_PEOPLE) throw new Error(`You already follow ${MAX_PEOPLE} accounts on X.`);
          const status = await call('/api/x/people', { handles: [...people, handle] });
          if (state.server?.x) state.server.x = { ...state.server.x, people: status.people };
          update(search, { note: `You now follow @${handle} on X.` });
        } catch (err) {
          update(search, { note: err.message });
        }
      });
      return following;
    },
  };
}

/** @returns {boolean} Whether it was a row about X */
export function takeXRow({ store, act, id, root }) {
  if (!ACTS.includes(act)) return false;
  if (act === 'x-open') {
    store.closeFind();
    openReaderLink(id, { from: root });
    return true;
  }
  if (act === 'x-search') void store.searchX();
  else if (act === 'x-follow') void store.followOnX(id);
  root?.querySelector('#find-input')?.focus();
  return true;
}
