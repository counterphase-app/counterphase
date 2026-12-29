import { isAgentAction } from '../../shared/agentAction.js';
import { createPrefetchRows } from '../../shared/prefetchRows.js';
/** Fetches what the open list and the open mail need. Every answer goes through the state, so the page only draws it. */
import { isInboxView } from './grouping.js';
import { inboxLookOf } from './highlights.js';
import { listQuery, mailSearch } from './list.js';

const STAY_MS = 250;
const MAX_PREFETCHED = 12;
const PREFETCH_LIMIT = 3;
/** A list of results is asked for when the person stops typing. */
const TYPING_MS = 180;
const isSearch = (key) => key.startsWith('words=');
const pathOf = (key) => `/api/mail/${isSearch(key) ? 'search' : 'list'}?${key}`;
function nextPage({ items, nextCursor }) {
  if (nextCursor) return `&cursor=${encodeURIComponent(nextCursor)}`;
  const last = items.at(-1);
  return last ? `&before=${last.publishedAt}&beforeId=${encodeURIComponent(last.id)}` : '';
}
/** A folder refreshes in the background when opened; subsequent stamp updates read cached rows with refresh=0. */
const FOLDER_POLL_MS = 450;

/**
 * @param {{ store: any, call: (path: string, payload?: unknown) => Promise<any>, isCover: (state: any) => boolean, stayMs?: number }} options
 *   `isCover` is true when the open item covers the list, and so is only read when it is open
 */
export function followMail({ store, call, isCover, stayMs = STAY_MS }) {
  const peek = store.peek || store.getState;
  const asked = new Map();
  const prefetched = new Map();
  const prefetchRows = createPrefetchRows();
  let inFlight = 0;
  const messageOf = (id) => call(`/api/mail/message?id=${encodeURIComponent(id)}`);
  const isFresh = (name, stamp) => asked.get(name) === stamp;
  let folderPollTimer = null;

  async function loadList(key, stamp, { forceRefresh = false, cacheOnly = false, fromPoll = false, lists = peek().mail.lists } = {}) {
    const name = `list:${key}`;
    const isFolder = key.startsWith('box=folder');
    if (!forceRefresh && !fromPoll && isFresh(name, stamp) && lists[key]) return;
    asked.set(name, stamp);
    const hadList = Boolean(lists[key]);
    if (!hadList) store.setMailList(key, { isLoading: true });
    else if (forceRefresh || lists[key].pagesLoaded > 1) store.setMailList(key, { isLoading: true, refreshing: true });
    const suffix = isFolder ? (forceRefresh ? '&refresh=1' : cacheOnly ? '&refresh=0' : '') : '';
    try {
      let answer = await call(`${pathOf(key)}${suffix}`);
      if (peek().mail.stamp !== stamp) return;
      // Keep the loaded range on screen until the same range has been checked against the updated mailbox.
      const count = peek().mail.lists[key]?.pagesLoaded ?? 1;
      let pagesLoaded = 1;
      while (pagesLoaded < count && answer.hasMore && !answer.refreshing) {
        const paging = nextPage(answer);
        if (!paging) break;
        const more = await call(`${pathOf(key)}${paging}${isFolder ? '&refresh=0' : ''}`);
        if (peek().mail.stamp !== stamp) return;
        answer = { ...answer, ...more, items: [...answer.items, ...more.items], nextCursor: more.nextCursor ?? null };
        pagesLoaded += 1;
      }
      if (answer.refreshing && count > 1) {
        store.setMailList(key, { message: '', refreshing: true, isLoading: false, isAnswered: true });
      } else {
        store.setMailList(key, { message: '', nextCursor: null, ...answer, pagesLoaded, isLoading: false, isAnswered: true });
      }
      if (isFolder && answer.refreshing) {
        clearTimeout(folderPollTimer);
        folderPollTimer = setTimeout(() => {
          const current = store.getState();
          if (listQuery(current) === key) void loadList(key, current.mail.stamp, { cacheOnly: true, fromPoll: true });
        }, FOLDER_POLL_MS);
      } else if (isFolder && !answer.refreshing && !isFresh(`folder-meta:${key}`, stamp)) {
        asked.set(`folder-meta:${key}`, stamp);
        void loadFolders(store.getState().mail.stamp);
      }
    } catch (err) {
      if (peek().mail.stamp === stamp) store.setMailList(key, { isLoading: false, refreshing: false, message: err.message });
    }
  }

  function prefetchDetails(state, selectedId, stamp) {
    if (!state.isServerMode || state.isReadOnly || !isInboxView(state) || inFlight >= PREFETCH_LIMIT) return;
    for (const item of prefetchRows(state.visibleItems || [], selectedId)) {
      if (inFlight >= PREFETCH_LIMIT) break;
      const id = item.id;
      if (item.mail?.box !== 'inbox' || state.mail.details[id]?.isLoaded || isFresh(`mail:${id}`, stamp)
        || prefetched.get(id)?.stamp === stamp) continue;
      inFlight += 1;
      const promise = messageOf(id).catch(() => null).finally(() => { inFlight -= 1; });
      prefetched.delete(id);
      prefetched.set(id, { stamp, promise });
      if (prefetched.size > MAX_PREFETCHED) prefetched.delete(prefetched.keys().next().value);
    }
  }

  async function loadDetail(id, stamp, retry = false) {
    const name = `mail:${id}`;
    const known = peek().mail.details[id];
    if (isFresh(name, stamp) && (!retry || !known?.message)) return;
    asked.set(name, stamp);
    if (!known?.isLoaded) store.setMailDetail(id, { message: '' });
    try {
      // Tracking already read this message to resolve its mailbox and select it.
      const warm = prefetched.get(id);
      const detail = !retry && known?.openedAtStamp === stamp
        ? known
        : (!retry && warm?.stamp === stamp ? await warm.promise : null) || await messageOf(id);
      if (!isFresh(name, stamp)) return;
      // The whole text that was fetched from the mailbox is not kept by the server, so it stays here.
      if (known?.isLoaded && !known.hasRest && detail.hasRest) return store.setMailDetail(id, { conversation: detail.conversation, box: detail.box, folder: detail.folder });
      store.setMailDetail(id, { ...detail, isLoaded: true, message: '', openedAtStamp: null });
      const { server, mail } = peek();
      if (server.mail?.settings?.asksPictures === false && detail.pictures && !mail.pictures[id]) void loadPictures(id);
      if (detail.hasRest) await loadRest(id);
    } catch (err) {
      if (isFresh(name, stamp)) store.setMailDetail(id, { message: err.message || 'Could not load the message.' });
    }
  }

  async function loadRest(id) {
    store.setMailDetail(id, { isLoading: true, restMessage: '' });
    try {
      store.setMailDetail(id, { ...(await call('/api/mail/rest', { id })), hasRest: false, isLoading: false });
    } catch (err) {
      store.setMailDetail(id, { isLoading: false, restMessage: err.message });
    }
  }

  async function loadPictures(id) {
    // Trying again keeps the pictures that are here, on the page and in what the server is asked for.
    const before = peek().mail.pictures[id];
    const here = before?.found ? before : null;
    store.setMailPictures(id, { ...here, message: '', isLoading: true });
    try {
      const { pictures: found, missing, failures, canRetry, html } = await call('/api/mail/pictures', { id, ...(here?.canRetry ? { retry: true } : {}) });
      store.setMailPictures(id, { found, missing, failures, canRetry, html });
    } catch (err) {
      store.setMailPictures(id, { ...here, message: err.message || 'The pictures could not be loaded.' });
    }
  }

  async function loadFolders(stamp) {
    asked.set('folders', stamp);
    const { accounts } = await call('/api/mail/folders').catch(() => ({ accounts: [] }));
    store.setMailFolders(accounts);
  }

  let typing = null;
  let timer = null;
  let waitingFor = '';
  let visit = null;
  function update(state) {
    if (!state.mail.isOn || !state.ready) return;
    const { stamp, unfolded } = state.mail;
    const key = listQuery(state);
    clearTimeout(typing);
    if (key && isSearch(key) && !state.mail.lists[key]) typing = setTimeout(() => void loadList(key, stamp), TYPING_MS);
    else if (key) {
      const hadFolder = key.startsWith('box=folder') && Boolean(state.mail.lists[key]);
      void loadList(key, stamp, { cacheOnly: hadFolder, lists: state.mail.lists });
    }
    if (state.section === 'mail' && !state.isReadOnly && !isFresh('follow-ups', stamp)) {
      asked.set('follow-ups', stamp);
      void store.loadMailFollowUps();
    }
    if (state.section === 'mail' && !isFresh('folders', stamp)) void loadFolders(stamp);
    const item = state.selectedItem;
    const isOpen = item?.kind === 'mail' && (!isCover(state) || state.mobileDetailOpen);
    const isOwn = Boolean(item?.mail?.writing);
    const wanted = !isOpen ? [] : isOwn ? unfolded : [item.id, ...unfolded];
    openDrafts(state, isOpen ? item : null);
    const isPassiveInbox = isInboxView(state) && inboxLookOf(state) !== 'inbox' && state.openedId !== item?.id;
    const canMarkRead = isOpen && !isPassiveInbox && state.mail.replyPreviewId !== item.id;
    const openingInboxMail = isOpen && !isOwn && state.openedId === item.id && isInboxView(state);
    if (openingInboxMail) void loadDetail(item.id, stamp);
    prefetchDetails(state, openingInboxMail ? item.id : null, stamp);
    const next = JSON.stringify([wanted, stamp, canMarkRead]);
    if (next === waitingFor && visit === state.mailReadVisit) return;
    visit = state.mailReadVisit;
    waitingFor = next;
    clearTimeout(timer);
    // Keep the origin of this visit when a later mailbox update schedules another load.
    const openedByAgent = isAgentAction() || visit?.byAgent;
    timer = setTimeout(() => {
      wanted.forEach((id) => void loadDetail(id, stamp));
      if (!openedByAgent && canMarkRead && item.id !== opened) markRead(item, state);
    }, stayMs);
  }

  /** A draft of the person, and the one that answers the open mail. */
  let draft = '';
  function openDrafts({ mail }, item) {
    const id = item?.mail?.writing ? item.id : mail.details[item?.id]?.answer || '';
    if (id === draft) return;
    draft = id;
    if (id) void store.openDraft(id);
  }

  /** Once for each time it is opened, so that the person can mark it as unread again. */
  let opened = '';
  function markRead(item, state) {
    opened = item.id;
    const isOwn = ['drafts', 'sent'].includes(item.mail?.box);
    if (state.server.mail?.settings?.marksRead && !item.read && !isOwn) void store.markMail(item.id, true, { isQuiet: true });
  }

  const unsubscribe = store.subscribe(update);
  return {
    rest: loadRest,
    retrySearch() {
      const state = store.getState();
      const key = listQuery(state);
      if (key && isSearch(key)) return loadList(key, state.mail.stamp, { forceRefresh: true });
    },
    retryDetail: (id) => loadDetail(id, store.getState().mail.stamp, true),
    async more(key) {
      const { stamp, lists } = peek().mail;
      const before = lists[key];
      if (!before || before.isLoading) return;
      store.setMailList(key, { isLoading: true });
      try {
        const answer = await call(`${pathOf(key)}${nextPage(before)}`);
        if (peek().mail.stamp !== stamp) return;
        store.setMailList(key, {
          items: [...before.items, ...answer.items], hasMore: answer.hasMore, nextCursor: answer.nextCursor ?? null,
          pagesLoaded: (before.pagesLoaded ?? 1) + 1, isLoading: false, message: '',
        });
      } catch (err) {
        if (peek().mail.stamp === stamp) store.setMailList(key, { isLoading: false, message: err.message });
      }
    },
    /** Older mail, which only the provider has. */
    async find() {
      const state = store.getState();
      const key = listQuery(state);
      const search = mailSearch(state);
      if (!key || !search || state.mail.lists[key]?.isFinding) return;
      store.setMailList(key, { isFinding: true, message: '' });
      try {
        const answer = await call('/api/mail/search', search);
        if (peek().mail.stamp !== state.mail.stamp) return;
        store.setMailList(key, { nextCursor: null, ...answer, pagesLoaded: 1, isFinding: false, isAnswered: true });
      } catch (err) {
        if (peek().mail.stamp === state.mail.stamp) store.setMailList(key, { isFinding: false, message: err.message });
      }
    },
    pictures: loadPictures,
    async summarise(id) {
      store.setMailSumming({ id });
      try {
        await call('/api/mail/summary', { id });
        await store.syncServer();
        store.setMailSumming(null);
      } catch (err) {
        store.setMailSumming({ id, message: err.message });
      }
    },
    refreshFolder() {
      const state = store.getState();
      const key = listQuery(state);
      if (key && !state.sectionRefresh?.mail?.busy) return loadList(key, state.mail.stamp, { forceRefresh: true });
      return undefined;
    },
    file: (id, n, toSave) => call('/api/mail/file', { id, n, toSave }),
    stop() {
      unsubscribe();
      clearTimeout(timer);
      clearTimeout(typing);
      clearTimeout(folderPollTimer);
    },
  };
}
