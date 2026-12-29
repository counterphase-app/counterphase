/**
 * Find. The server looks at everything, and its answer takes the place of the one before in one go: what is on the screen
 * always belongs to one question. The help of an AI comes below that, so nothing moves under the pointer.
 */
import { findHere } from './local.js';
import { xSlice } from './x.js';

const TYPING_MS = 50;
/** After this the page looks in what it has itself. */
const PATIENCE_MS = 1500;
/** Nobody types for this long, so the question is ready for an AI. */
const PAUSE_MS = 900;
const NO_AI = ['none', 'unsupported', 'off'];
const IDLE = { state: 'idle', query: '', results: [] };
const CLOSED = { isOpen: false, query: '', index: 0, off: [], answer: null, help: IDLE };

/** Whether there is an AI to help at all. */
export const canHelp = (state) => Boolean(state.server?.ai) && !NO_AI.includes(state.server.ai.state);

export function findSlice(core) {
  const { state, own, prefs, isServer } = core;
  Object.assign(state, { find: { ...CLOSED, startsItself: prefs.get('find.help', true) } });
  const set = (patch) => {
    state.find = { ...state.find, ...patch };
    core.notify();
  };
  const run = `find-${globalThis.crypto?.randomUUID?.() || Date.now()}`;
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const ask = (name, payload) => own.activeAdapter.callFeature(`/api/search/${name}`, payload);
  const queryNow = () => state.find.query.trim();
  let typing;
  let pausing;
  /** Counts the questions, so that an answer that comes late is known. */
  let asked = 0;
  let waiters = [];

  function stopHelp() {
    clearTimeout(pausing);
    if (state.find.help.state === 'thinking') void ask('stop', { run }).catch(() => {});
    state.find = { ...state.find, help: IDLE };
  }

  function show(answer) {
    set({ answer, index: 0 });
    waiters.splice(0).forEach((resolve) => resolve(undefined));
    if (answer.isVague && state.find.startsItself && canHelp(state)) pausing = setTimeout(() => void help(), PAUSE_MS);
  }

  async function look() {
    const { off } = state.find;
    const query = queryNow();
    const mine = (asked += 1);
    if (!query) return show({ query: '', results: [], words: [], filters: [], isVague: false });
    if (!isServer) return show(findHere(state.items, query, off));
    const late = new Promise((resolve) => setTimeout(resolve, PATIENCE_MS, null));
    const answer = await Promise.race([ask('find', { query, off, zone }).catch(() => null), late]);
    if (mine === asked && state.find.isOpen) show(answer ? { ...answer, query } : findHere(state.items, query, off));
  }

  async function help() {
    const { off } = state.find;
    const query = queryNow();
    if (!query || !canHelp(state) || state.find.help.state === 'thinking') return;
    clearTimeout(pausing);
    const mine = asked;
    set({ help: { state: 'thinking', query, results: [] } });
    const answer = await ask('help', { query, off, zone, run }).catch((err) => ({ state: 'away', message: err.message, results: [] }));
    if (mine !== asked || state.find.help.state !== 'thinking') return;
    set({ help: { ...answer, query, results: answer.results || [] } });
  }

  return {
    ...xSlice(core),
    openFind(query = '') {
      state.find = { ...CLOSED, startsItself: state.find.startsItself, isOpen: true, query };
      if (isServer) void ask('open', { zone }).catch(() => {});
      if (query) void look();
      core.notify();
    },
    closeFind() {
      clearTimeout(typing);
      stopHelp();
      asked += 1;
      set({ isOpen: false });
    },
    typeInFind(query) {
      clearTimeout(typing);
      stopHelp();
      // Another question can mean another kind, so what was taken away counts again.
      set({ query, ...(query.trim() ? {} : { off: [] }) });
      if (isServer && query.trim()) typing = setTimeout(look, TYPING_MS);
      else void look();
    },
    chooseInFind: (index) => set({ index }),
    /** @param {string} id */
    dropFilter(id) {
      stopHelp();
      set({ off: [...state.find.off, id] });
      void look();
    },
    /** For Enter that comes before the answer. @returns {Promise<void> | null} */
    whenFound: () => ((state.find.answer?.query ?? '') === queryNow() ? null : new Promise((resolve) => waiters.push(resolve))),
    askForHelp: () => void help(),
    stopHelp() {
      stopHelp();
      core.notify();
    },
    setFindHelp(startsItself) {
      prefs.set('find.help', startsItself);
      set({ startsItself });
    },
    /** Mail of every folder, with these words. */
    findMailFor: ({ words, account }) => own.activeAdapter.callFeature(`/api/mail/search?${new URLSearchParams({ words, account })}`),
    findResult: (key) => [...(state.find.answer?.results || []), ...state.find.help.results].find((one) => keyOf(one) === key),
  };
}

/** The same thing can be among the ordinary matches and in what the AI chose. */
export const keyOf = ({ event, id }) => event || id;
