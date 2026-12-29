/**
 * Ask, as this window has it: which conversation is open, what goes with the next question, and what came back. The
 * conversations are on the server, so every window shows the same ones and they are still there tomorrow.
 */
import { isNarrow } from '../../shared/widths.js';
import { isAskShown, pageForAsk, screenFor, seenNow } from './screen.js';
import { UNREACHED } from './words.js';

const FRESH = { problems: {}, kept: {}, saving: '', context: null, queueEdits: {}, dropped: [], wanted: '', model: '', models: null, modelsKey: '', conversation: null, added: [], passage: null, results: null, isOnly: false, problem: '', prompt: '', draft: '', exampleLabel: false };
const SESSION_KEY = 'counterphase.web.ask.v1';
/** How long “Undo” can bring a deleted conversation back. The server is told after that. */
const UNDO_MS = 8000;

/** Which conversation this tab had open, for a reload. Two tabs can each have their own. */
function openSession() {
  try {
    const storage = window.sessionStorage;
    return {
      read: () => JSON.parse(storage.getItem(SESSION_KEY)) || {},
      write: (value) => storage.setItem(SESSION_KEY, JSON.stringify(value)),
    };
  } catch {
    return { read: () => ({}), write: () => {} };
  }
}

const toSource = ({ id, title, kind }) => ({ id, title, kind });
const newKey = () => [...crypto.getRandomValues(new Uint8Array(8))].map((byte) => byte.toString(16).padStart(2, '0')).join('');

export function askSlice(core) {
  const { state, own, prefs, isServer } = core;
  const session = isServer ? openSession() : { read: () => ({}), write: () => {} };
  Object.assign(state, {
    askTranscript: null,
    /** The item whose further suggestions are open. */
    askMore: '',
    ask: {
      ...FRESH, id: '', list: [], selected: null, viewer: isServer ? newKey() : '', seesScreen: prefs.get('ask.screen', true), isWide: false, isSending: false, isLost: false, hasNews: false, isFromBar: false, asked: 0, awaits: '', draftSeq: 0, ideasWait: null,
    },
  });
  const set = (patch) => {
    state.ask = { ...state.ask, ...patch };
    core.notify();
  };
  /** What the person did here shows at once, so the line looks again after it. */
  const call = async (name, body) => {
    try {
      return await own.activeAdapter.callFeature(`/api/ask/${name}`, body);
    } finally {
      set({ asked: state.ask.asked + 1 });
    }
  };
  /** What agents can do on this page. See agent/page.js. @type {any} */
  let agentPage = null;
  /** The same question gets the same key, so that one whose answer got lost is not asked twice. */
  let sending = { text: '', key: '' };
  /** The conversation that was deleted here and not yet on the server. @type {null | { id: string, summary: any, conversation: any, timer: any }} */
  let deleting = null;
  /** Tells the server, through the delete that only the person can ask for. */
  function deleteNow() {
    if (!deleting) return;
    const { id, timer } = deleting;
    clearTimeout(timer);
    deleting = null;
    void call('remove', { conversation: id }).catch((err) => {
      core.setToast(err.message || UNREACHED);
      core.notify();
    });
  }
  /** While the notice with “Undo” is still there, as when the pointer rests on it, the delete waits. */
  function deleteLater(ms) {
    deleting.timer = setTimeout(() => {
      if (state.toast?.offer?.action === 'ask-restore') deleteLater(1000);
      else deleteNow();
    }, ms);
    deleting.timer.unref?.();
  }
  /** Questions said to the bar. Their answer is in the bar, so the Ask tab gets no dot for them (Design, 16 Dec 2026). */
  const barTurns = new Set();
  const isShown = () => isAskShown(state);
  // After a reload there is no Focus, so only the side panel comes back.
  const remember = () => session.write({ id: state.ask.id, isOpen: state.panel.isOpen && state.panel.tab === 'ask' });
  /** Mail of another folder is only in its own list. */
  const itemNow = (id) => [...state.items, core.getState().selectedItem].find((item) => item?.id === id);

  /** Another conversation, or a new one with `id` left out. What was not sent stays with the one it was for. */
  function show(id = '', patch = {}) {
    // A model picked before the first question stays for it, until another conversation is opened.
    const model = !id && !state.ask.id ? state.ask.model : '';
    state.ask = { ...state.ask, ...FRESH, model, id, hasNews: false, ...patch };
    core.actions.openPanel('ask');
    remember();
  }

  async function press(name, body) {
    try {
      return await call(name, { conversation: state.ask.id, ...body });
    } catch (err) {
      core.setToast(err.message || UNREACHED);
      core.notify();
      return null;
    }
  }

  const noteProblem = (id, message) => {
    const { [id]: _before, ...problems } = state.ask.problems;
    set({ problems: message ? { ...problems, [id]: message } : problems });
  };
  /** Why a save failed stands beside it, in one line. The text above it stays. */
  async function answerSave(card, accept, extra) {
    noteProblem(card, '');
    const send = (more = {}) => call('card', { conversation: state.ask.id, card, accept, ...extra, ...more });
    try {
      const res = await send();
      if (!res?.needsPrivateWarning) return true;
      const ok = typeof window !== 'undefined' && typeof window.confirm === 'function' ? window.confirm(res.message) : false;
      return ok ? Boolean(await send({ confirmPrivate: true })) : false;
    } catch (err) {
      noteProblem(card, err.message || UNREACHED);
      return false;
    }
  }

  return {
    /** The person pressed Save under a text. @param {string} turn @param {{ title: string, content: string, id?: string }} file */
    async saveAskText(turn, { title, content, id }) {
      if (state.ask.saving || core.isReadOnly?.()) return false;
      noteProblem(turn, '');
      set({ saving: turn });
      try {
        const { fileName } = await own.activeAdapter.callFeature('/api/knowledge/save-text', { title, content, ...(id ? { id } : {}) });
        set({ kept: { ...state.ask.kept, [turn]: fileName } });
        return true;
      } catch (err) {
        noteProblem(turn, err.message || UNREACHED);
        return false;
      } finally {
        set({ saving: '' });
      }
    },
    /** After a reload. */
    startAsk() {
      const { id, isOpen } = session.read();
      if (!id || !state.server.ask) return;
      state.ask = { ...state.ask, id };
      if (isOpen && !isNarrow()) core.actions.openPanel('ask');
    },
    rememberAsk: remember,

    reviewReplyHere(id) {
      if (!isShown() || state.isReadOnly || state.mail.writing || state.ask.context?.busy) return false;
      const item = state.items.find(i => i.id === id);
      if (!item || item.private || item.hiddenBy || item.lowered || item.localLabel?.localOnly || item.mail?.box !== 'inbox') return false;
      if (!state.server.mail?.list?.some(a => a.source === item.mail.account && a.ai === 'agent')) return false;
      set({ context: {id,kind:'reply',chat:true} });
      return true;
    },
    attachToAsk(id) {
      core.actions.addToAsk(id);
      core.actions.openPanel('ask');
    },
    setAskContext: context => set({ context }),
    /** Suggestions being written for this item, see ideas.js. @param {null | { id: string, state: string }} ideasWait */
    setAskIdeasWait(ideasWait) {
      if (JSON.stringify(ideasWait) !== JSON.stringify(state.ask.ideasWait)) set({ ideasWait });
    },
    /** On an item: its latest conversation, or a new one about it. @param {string} [itemId] */
    openAsk(itemId, { isNew = false, prompt = '', draft = '', exampleLabel = false } = {}) {
      const item = itemId ? itemNow(itemId) : null;
      const earlier = !isNew && item && state.ask.list.find(({ about }) => about === item.id);
      if (earlier) return show(earlier.id);
      if (!itemId && !isNew && state.ask.id && !prompt && !draft) return show(state.ask.id, { conversation: state.ask.conversation, added: state.ask.added, isOnly: state.ask.isOnly });
      // Another window can have asked about it since this one last looked.
      return show('', {
        added: item && !item.private ? [toSource(item)] : [],
        wanted: isNew ? '' : item?.id || '',
        prompt,
        ...(draft ? { draft, draftSeq: (state.ask.draftSeq || 0) + 1, exampleLabel: Boolean(exampleLabel) } : {}),
      });
    },
    /** A question that could not be sent goes into the box of the conversation that is open. */
    keepAskDraft: (draft) => set({ draft, draftSeq: (state.ask.draftSeq || 0) + 1 }),
    setAskExampleLabel: (exampleLabel) => {
      const next = Boolean(exampleLabel);
      if (state.ask.exampleLabel !== next) set({ exampleLabel: next });
    },
    showConversation: (id) => show(id),
    /** The models that this conversation can use, and the one that it uses. @returns {Promise<any>} Nothing when it could not be read */
    async loadAskModels() {
      const { id, model } = state.ask;
      const about = id ? `conversation=${encodeURIComponent(id)}` : `model=${encodeURIComponent(model)}`;
      let found = null;
      try {
        found = await own.activeAdapter.callFeature(`/api/ask/models?${about}`);
      } catch {
        return null;
      }
      if (state.ask.id !== id || state.ask.model !== model) return null;
      const before = state.ask.models;
      if (JSON.stringify(before) !== JSON.stringify(found)) set({ models: found });
      return found;
    },
    /** From the next question on. @param {{ id: string, isDefault?: boolean }} model */
    async chooseAskModel({ id, isDefault }) {
      // Before the first question there is no conversation to keep it in, so it goes with that question.
      if (state.ask.id) await press('model', { model: id });
      else set({ model: isDefault ? '' : id });
      await core.actions.loadAskModels();
    },
    /** “More” under the suggested questions of an item. */
    showAllSuggestions(id) {
      state.askMore = id;
      core.notify();
    },
    /** Getting a transcript for a question, see transcriptOffer.js. @param {null | { turn: string, item: string, way: string, problem?: string }} next */
    setAskTranscript(next) {
      state.askTranscript = next;
      core.notify();
    },
    /** The last question waits for a transcript, or with `drop` no longer does. The server keeps that, for any page. */
    async markAskLater(conversation, turn, { drop = false } = {}) {
      try {
        const answer = await own.activeAdapter.callFeature('/api/ask/later', { conversation, turn, ...(drop ? { drop } : {}) });
        return Boolean(answer?.ok);
      } catch {
        return false;
      }
    },
    /** @param {{ label: string, ids: string[] }} results   What Find found */
    askAboutResults: (results) => show('', { results }),

    /** Adds to what is open. Without a conversation it starts one. */
    addToAsk(itemId) {
      const item = itemNow(itemId);
      if (item && !item.private && !item.localLabel?.localOnly) {
        set({
          added: [...state.ask.added.filter(({ id }) => id !== item.id), toSource(item)],
          dropped: state.ask.dropped.filter((id) => id !== item.id),
        });
      }
    },
    /** @param {{ item: string, text: string }} passage */
    askAboutPassage(passage) {
      const item = itemNow(passage.item);
      if (!item || item.private) return;
      const isOpen = isShown() && state.ask.id;
      if (!isOpen) show('', { added: [toSource(item)], passage });
      else set({
        passage,
        added: state.ask.added.some(({ id }) => id === item.id) ? state.ask.added : [...state.ask.added, toSource(item)],
        dropped: state.ask.dropped.filter((id) => id !== item.id),
      });
    },
    dismissAskOpen(id) {
      return core.actions.dropSource(id);
    },
    dropPassage: () => set({ passage: null }),
    dropResults: () => set({ results: null }),
    async dropSource(id) {
      if (!id) return;
      const { conversation, added, dropped, passage } = state.ask;
      const wasInConversation = Boolean(conversation?.added.some((one) => one.id === id));
      const nextDropped = dropped.includes(id) ? dropped : [...dropped, id];
      const patch = {
        dropped: nextDropped,
        ...(added.some((one) => one.id === id) ? { added: added.filter((one) => one.id !== id) } : {}),
        ...(passage?.item === id ? { passage: null } : {}),
        ...(conversation ? {
          conversation: {
            ...conversation,
            added: conversation.added.filter((one) => one.id !== id),
            dropped: conversation.dropped.includes(id) ? conversation.dropped : [...conversation.dropped, id],
          },
        } : {}),
      };
      set(patch);
      if (conversation) {
        const wasRead = conversation.turns.some(({ sources }) => sources.some((one) => one.id === id));
        if (await press('drop', { id }) && (wasInConversation || wasRead)) {
          core.setToast(wasRead ? 'Taken out. Your agent already read it, and what it wrote stays.' : 'Taken out.');
          core.notify();
        }
      }
    },
    /** What is selected in the text, so that “this sentence” means something. Not drawn for every letter. */
    noteSelected(selected) {
      if (JSON.stringify(selected) === JSON.stringify(state.ask.selected)) return;
      if (isShown()) set({ selected });
      else state.ask = { ...state.ask, selected };
    },
    setAskOnly: (isOnly) => set({ isOnly }),
    setAskWide: (isWide) => set({ isWide }),
    setAskScreen(seesScreen) {
      prefs.set('ask.screen', seesScreen);
      set({ seesScreen });
    },

    connectAgentPage: (page) => void (agentPage = page),
    /** From the small bar, where no panel opens. @param {string} text @returns {Promise<string>} The turn, or nothing when it could not be asked */
    async askFromBar(text) {
      // The turn itself: a quick answer is over before the question returns.
      const sent = await core.actions.sendQuestion(text, { isFromBar: true });
      return typeof sent === 'string' ? sent : '';
    },
    /** Everything that came of one question, on the page and on the server. @param {string} id */
    async undoTurn(id) {
      const turn = state.ask.conversation?.turns.find((one) => one.id === id);
      for (const receipt of [...(turn?.receipts || [])].reverse()) if (receipt.canUndo && !receipt.undone) await core.actions.undoReceipt(receipt.id);
    },

    /** @returns {Promise<string | boolean>} The turn, or true, when it was sent. What was typed stays until it is */
    async sendQuestion(text, { isNew = false, isFromBar = false, after = '' } = {}) {
      const startsNew = isNew || (isFromBar && !isShown());
      const { conversation } = state.ask;
      const isBusy = conversation?.isWorking || conversation?.turns.some(({ state }) => state === 'held');
      if (!text.trim() || state.ask.isSending || (!startsNew && isBusy)) return false;
      if (isNew) show('');
      // What was asked about something else before is no help for what is here now.
      if (isFromBar && !isShown()) state.ask = { ...state.ask, ...FRESH, id: '' };
      const item = seenNow(core.getState()).item;
      const { id, prompt } = state.ask;
      const isAbout = !id && item && !item.private && !state.ask.added.length && !state.ask.results;
      // What the person had open when they began is what it is about.
      // The open item remains a fallback. Only an explicit attachment becomes a source chip.
      set({ isSending: true, problem: '', exampleLabel: false });
      if (sending.text !== text) sending = { text, key: newKey() };
      try {
        const about = state.ask.added.length === 1 ? state.ask.added[0].id : isAbout ? item.id : undefined;
        const page = state.ask.seesScreen && agentPage ? pageForAsk(agentPage.describe(), state.ask) : undefined;
        const answer = await call('question', { text, ...(after ? { after } : {}), key: sending.key, viewer: state.ask.viewer, screen: { ...screenFor(core.getState()), ...(page ? { page } : {}) }, ...(id ? { conversation: id } : about ? { about } : {}), ...(!id && prompt ? { prompt } : {}), ...(!id && state.ask.model ? { model: state.ask.model } : {}) });
        sending = { text: '', key: '' };
        if (isFromBar && answer.turn) barTurns.add(answer.turn);
        // The sources are with the conversation now, and the selection was for this question.
        if (state.ask.id === id) set({ id: answer.conversation, model: '', isSending: false, passage: null, results: null, prompt: '', awaits: answer.turn, isFromBar });
        else set({ isSending: false, isFromBar });
        remember();
        return answer.turn || true;
      } catch (err) {
        set({ isSending: false, problem: err.code === 'unreachable' || !err.message ? UNREACHED : err.message });
        return false;
      }
    },
    stopAnswer: () => press('stop'),
    async undoReceipt(id) {
      const turn = state.ask.conversation?.turns.find(({ receipts }) => receipts.some((one) => one.id === id));
      const { onPage } = turn?.receipts.find((one) => one.id === id) || {};
      if (onPage && !agentPage?.undo(`ask:${turn.id}`)) {
        core.setToast('This was done in another window, or before the page was loaded again. It can only be undone there.');
        core.notify();
        return false;
      }
      return Boolean(await press('undo', { receipt: id }));
    },
    editAskQueue(card, ids) {
      set({ queueEdits: { ...state.ask.queueEdits, [card]: ids } });
    },
    acceptAskQueue: (card, ids) => press('card', { card, accept: true, fields: { ids } }),
    acceptAskChoice: (card, choice) => press('card', { card, choice, accept: true }),
    async answerCard(card, accept, extra = {}) {
      const kind = state.ask.conversation?.turns.flatMap(({ cards }) => cards).find((one) => one.id === card)?.kind;
      if (kind === 'save-notes') return answerSave(card, accept, extra);
      const res = await press('card', { card, accept, ...extra });
      if (res?.needsPrivateWarning) {
        const ok = typeof window !== 'undefined' && typeof window.confirm === 'function' ? window.confirm(res.message) : false;
        if (ok) return Boolean(await press('card', { card, accept, ...extra, confirmPrivate: true }));
        return false;
      }
      return Boolean(res);
    },
    briefForAgent: async () => (state.ask.id ? (await press('brief'))?.text : ''),
    /** The bin in the head of the panel. A new conversation at once, and “Undo” for a few seconds. */
    deleteConversationSoon() {
      const { id, list, conversation } = state.ask;
      if (!id || core.isReadOnly()) return;
      deleteNow();
      deleting = { id, conversation, summary: list.find((one) => one.id === id), timer: null };
      show('', { list: list.filter((one) => one.id !== id) });
      core.setToast('Conversation deleted.');
      state.toast.note = 'What was done in it stays as it is.';
      state.toast.offer = { action: 'ask-restore', id, label: 'Undo' };
      deleteLater(UNDO_MS);
      core.notify();
    },
    restoreConversation(id) {
      if (deleting?.id !== id) return;
      const { summary, conversation, timer } = deleting;
      clearTimeout(timer);
      deleting = null;
      state.toast = null;
      show(id, { conversation, list: summary ? [summary, ...state.ask.list] : state.ask.list });
    },
    /** When the page closes, “Undo” is over. */
    finishDeletingConversation: deleteNow,
    async setAskMemory(memory) {
      state.server.ask = { ...state.server.ask, memory };
      core.notify();
      await press('settings', { memory });
    },

    // ---- What the link brings ----
    setAskLost: (isLost) => isLost !== state.ask.isLost && set({ isLost }),
    /** @param {any} answer   Of `/api/ask/wait` @returns {{ hasChanged: boolean }} */
    takeAsk({ list, conversation }) {
      const { ask } = state;
      const shown = list && deleting ? list.filter((one) => one.id !== deleting.id) : list;
      list = shown;
      const patch = { isLost: false, ...(list ? { list } : {}), ...(conversation?.turns?.some((turn) => turn.id === ask.awaits && turn.state !== 'working') || (conversation?.isGone && conversation.id === ask.id) ? { awaits: '' } : {}) };
      const earlier = list && !ask.id && ask.wanted && !ask.isSending && list.find(({ about }) => about === ask.wanted);
      if (earlier) {
        state.ask = { ...ask, ...patch };
        show(earlier.id);
        return { hasChanged: false };
      }
      if (!conversation || conversation.id !== ask.id) {
        if (list || ask.isLost) set(patch);
        return { hasChanged: false };
      }
      if (conversation.isGone) {
        state.ask = { ...ask, ...FRESH, ...patch, id: '', problem: 'That conversation is gone. Something in it was made private, or it was deleted.' };
        remember();
        core.notify();
        return { hasChanged: true };
      }
      const before = ask.conversation;
      const turns = new Map([...(before?.turns || []), ...conversation.turns].map((turn) => [turn.id, turn]));
      const next = { ...conversation, turns: conversation.order.flatMap((id) => turns.get(id) || []) };
      const sent = new Set(next.added.map(({ id }) => id));
      if (!conversation.turns.length && before && JSON.stringify({ ...before, turns: 0 }) === JSON.stringify({ ...next, turns: 0 }) && !list && !ask.isLost) return { hasChanged: false };
      const last = next.turns.at(-1);
      const was = before?.turns.find(({ id }) => id === last?.id);
      const isFinished = was?.state === 'working' && last.state !== 'working';
      if (isFinished && last.leftAlone) {
        core.setToast(`${last.leftAlone} private ${last.leftAlone === 1 ? 'item was' : 'items were'} left alone`);
        state.toast = { ...state.toast, icon: 'lock' };
      }
      set({ ...patch, conversation: next, added: state.ask.added.filter(({ id }) => !sent.has(id)), dropped: state.ask.dropped.filter((id) => !sent.has(id)), hasNews: isFinished ? !isShown() && !barTurns.has(last.id) : ask.hasNews && !isShown() });
      const done = (one) => JSON.stringify(one?.turns.map(({ receipts, cards }) => [receipts.map(({ id, undone }) => [id, undone]), cards.map((card) => card.state)]));
      return { hasChanged: before ? done(before) !== done(next) : next.turns.some(({ receipts }) => receipts.length) };
    },
    seeAskNews: () => state.ask.hasNews && set({ hasNews: false }),
  };
}
