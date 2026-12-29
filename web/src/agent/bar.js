/**
 * The small bar: talk to the agent from anywhere. It shows what was heard, what is being done, and Undo. It also has the
 * cards that wait for a press of the person, and says when an agent outside Counterphase uses the page.
 */
import { withoutMarks } from '../shared/richText.js';
import { createSending } from '../shared/dictation/sending.js';
import { withMic } from '../shared/dictation/mic.js';
import { canRecord, openMicrophone } from '../shared/dictation/recorder.js';
import { levelOf } from '../shared/dictation/sound.js';
import { canDictate } from '../shared/dictation/state.js';
import { escapeHtml } from '../shared/html.js';
import { iconSvg } from '../shared/icons.js';
import { morph } from '../shared/morph.js';
import { hasAi } from '../places/ask/words.js';
import { settingsAskLine } from '../places/settings/askLine.js';

/** After that much quiet the person is done. */
const QUIET_MS = 1300;
/** Nothing was said at all. */
const SILENT_MS = 7000;
const LONGEST_MS = 60_000;
const LOUD = 0.09;
/** Design, 16 Dec: 6 s, longer while the pointer or the focus is on it. */
const SHOWN_MS = 6000;
/** How long the line after Undo stays. */
const UNDONE_MS = 2000;
/** A longer answer is read in the side panel. */
const SHORT = 160;
const isKey = (event) => event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.code === 'KeyA';

const button = (act, label, kind = '') => `<button type="button" class="btn ${kind}" data-do="${act}">${label}</button>`;
/** Undo is plain ink text, not a button shape (Design, 16 Dec). */
const textButton = (act, label) => `<button type="button" class="link tone-grey agent-text-btn" data-do="${act}">${label}</button>`;
const close = '<button type="button" class="icon-btn" data-do="close" aria-label="Close">' + iconSvg('close', 15) + '</button>';
const heard = (text) => (text ? `<p class="agent-heard">${escapeHtml(text)}</p>` : '');

function renderView(view) {
  switch (view?.kind) {
    case 'listening': return `<div class="agent-row"><span class="dictation-meter" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span><p class="agent-heard ${view.text ? '' : 'is-empty'}">${escapeHtml(view.text || 'Say what you want')}</p>${button('send', 'Done', 'is-first')}${close}</div>`;
    case 'typing': return `<form class="agent-row">${withMic(`<input class="field" id="agent-input" type="text" maxlength="4000" autocomplete="off" placeholder="Tell your agent what to do" aria-label="Tell your agent what to do" />`, { ai: false })}<button type="submit" class="btn is-first">Send instruction</button>${close}</form>${view.note ? `<p class="agent-note">${escapeHtml(view.note)}</p>` : ''}`;
    case 'working': return `${heard(view.text)}<div class="agent-row"><i class="agent-spin"></i><span class="agent-says" role="status">${escapeHtml(view.doing || 'On it')}</span>${button('stop', 'Stop')}</div>`;
    case 'done': return `${heard(view.text)}<div class="agent-row">${view.isProblem ? '' : iconSvg('check', 16)}<span class="agent-says ${view.isProblem ? 'is-problem' : ''}" role="status">${escapeHtml(view.says)}</span>${view.needsAi ? button('open-ai', 'AI settings', 'is-first') : ''}${view.canUndo ? textButton('undo', 'Undo') : ''}${view.canShow ? button('read', 'Show') : view.hasMore ? button('read', 'Open') : ''}${view.isBrief ? '' : close}</div>`;
    case 'outside': return `<div class="agent-row">${view.isWorking ? '<i class="agent-spin"></i>' : iconSvg('check', 16)}<span class="agent-says" role="status">${escapeHtml(view.by)} ${view.isWorking ? 'is using this page' : 'used this page'}</span>${view.canUndo && !view.isWorking ? button('undo', 'Undo') : ''}${button('halt', 'Stop')}</div>`;
    default: return '';
  }
}
function renderCard(card) {
  if (!card) return '';
  if (card.kind === 'person') return `<div class="agent-card" role="group" aria-label="Confirmation required"><b>${escapeHtml(card.label)}</b>${card.people.map((person, n) => `<button type="button" class="ask-choice" data-do="take" data-n="${n}">${escapeHtml(person)}</button>`).join('')}<div class="agent-row">${button('no', 'Nobody')}</div></div>`;
  if (card.kind === 'replace-draft') return `<div class="agent-card" role="group" aria-label="Confirmation required"><b>${escapeHtml(card.label)}</b><details><summary>Proposed text</summary><p>${escapeHtml(card.preview)}</p></details><div class="agent-row">${button('no', 'Keep mine', 'is-first')}${button('yes', 'Replace')}</div></div>`;
  if (card.kind === 'setting') return `<div class="agent-card" role="group" aria-label="Confirmation required"><b>${escapeHtml(card.label)}</b><div class="agent-row">${button('open-setting', escapeHtml(card.button || 'Open Settings'), 'is-first')}${button('no', 'Not now')}</div></div>`;
  return `<div class="agent-card" role="group" aria-label="Confirmation required"><b>${escapeHtml(card.by)} wants to press “${escapeHtml(card.label)}”</b><div class="agent-row">${button('yes', 'Press it', 'is-first')}${button('no', 'No')}</div></div>`;
}

/** @param {{ store: any, call: (path: string, body?: any) => Promise<any>, undo: (key: string) => boolean, halt: (agent: string, key: string) => Promise<any>, quick?: (text: string) => { says: string, undo?: () => void, isProblem?: boolean } | null, openAi?: () => void }} parts */
export function createBar({ store, call, undo, halt, quick = () => null, openAi }) {
  const bar = document.createElement('section');
  bar.className = 'agent-bar';
  bar.setAttribute('aria-label', 'Your agent');
  bar.innerHTML = '<div class="agent-box" hidden></div>';
  document.body.append(bar);
  const box = /** @type {HTMLElement} */ (bar.querySelector('.agent-box'));

  let view = /** @type {any} */ (null);
  /** @type {any[]} */
  let cards = [];
  let take = /** @type {any} */ (null);
  let timer = /** @type {any} */ (null);
  let before = /** @type {any} */ (null);

  const isOn = (state = store.getState()) => Boolean(state.server.ask) && !state.start?.isOpen;

  function isCardHere(card, state) {
    if (!['person', 'replace-draft'].includes(card.kind) || !card.draftId) return true;
    const one = state.mail?.drafts?.[card.draftId];
    if (!one || !['draft', 'refused'].includes(one.draft?.state)) return false;
    if (card.replyId && state.ask?.context?.id === card.replyId && state.panel.isOpen && state.panel.tab === 'ask') return true;
    if (card.replyId) return state.selectedId === card.replyId && (state.section === 'mail' || (state.section === 'today' && state.mobileDetailOpen));
    return state.section === 'mail' && (state.mail?.writing === card.draftId || state.selectedId === card.draftId);
  }

  function draw() {
    const html = `${renderCard(cards[0])}${renderView(view)}`;
    morph(box, html);
    box.hidden = !html.trim();
    bar.dataset.kind = view?.kind || '';
    // Design, 16 Dec: while the bar shows, the reading column gets room at its end, so the last lines can scroll clear of it.
    document.documentElement.style.setProperty('--agent-room', box.hidden ? '0px' : `${Math.ceil(box.getBoundingClientRect().height) + 24}px`);
  }
  function show(next) {
    clearTimeout(timer);
    view = next;
    draw();
    if (view?.kind === 'done' || (view?.kind === 'outside' && !view.isWorking)) timer = setTimeout(hideLater, view.isBrief ? UNDONE_MS : SHOWN_MS);
  }
  function hideLater() {
    if (bar.matches(':hover, :focus-within')) timer = setTimeout(hideLater, SHOWN_MS);
    else show(null);
  }
  /** Back to the field where the person was. */
  function giveBack() {
    const el = before;
    before = null;
    if (el?.isConnected && bar.contains(document.activeElement)) el.focus({ preventScroll: true });
  }

  // ---- Listening -----------------------------------------------------------------------------------

  function open() {
    if (!isOn()) return;
    if (take) return void finish();
    before = document.activeElement;
    const canSpeak = canDictate(store.getState()) && store.getState().server.speech?.state === 'ready' && canRecord();
    if (canSpeak) void listen();
    else type(canDictate(store.getState()) && store.getState().server.speech?.state !== 'ready' ? 'Get the voice model under Settings to speak instead.' : '');
  }
  function type(note = '') {
    show({ kind: 'typing', note });
    /** @type {HTMLElement | null} */ (box.querySelector('#agent-input'))?.focus({ preventScroll: true });
  }
  async function listen() {
    const mine = { startedAt: Date.now(), loudAt: 0, level: 0, words: '', microphone: /** @type {any} */ (null), sending: /** @type {any} */ (null), isEnding: false };
    take = mine;
    mine.sending = createSending({ call, onWords(words) {
      mine.words = words;
      if (take === mine && !mine.isEnding) show({ kind: 'listening', text: words });
    } });
    mine.sending.start();
    show({ kind: 'listening', text: '' });
    try {
      mine.microphone = await openMicrophone({
        onSound(sound) {
          if (take !== mine || mine.isEnding) return;
          mine.level = Math.max(levelOf(sound), mine.level * 0.6);
          if (levelOf(sound) > LOUD) mine.loudAt = Date.now();
          mine.sending.add(sound);
          box.querySelectorAll('.dictation-meter i').forEach((one, at) => void (/** @type {HTMLElement} */ (one).style.transform = `scaleY(${Math.max(0.16, mine.level * [0.5, 0.8, 1, 0.8, 0.5][at]).toFixed(2)})`));
          const at = Date.now();
          if (mine.loudAt ? at - mine.loudAt > QUIET_MS || at - mine.startedAt > LONGEST_MS : at - mine.startedAt > SILENT_MS) void finish();
        },
        onEnd: () => take === mine && void finish(),
      });
      if (take !== mine) mine.microphone.drop();
    } catch {
      mine.sending.drop();
      if (take !== mine) return;
      take = null;
      type('The microphone can’t be used now. You can type.');
    }
  }
  async function finish() {
    const mine = take;
    if (!mine?.microphone || mine.isEnding) return;
    mine.isEnding = true;
    const endedAt = performance.now();
    await mine.microphone.stop();
    const words = await mine.sending.finish().catch(() => '');
    if (take !== mine) return;
    take = null;
    if (words.trim()) return void act(words.trim(), endedAt);
    type('Nothing was heard. Try again, or type.');
  }
  function drop() {
    const mine = take;
    take = null;
    mine?.microphone?.drop();
    mine?.sending.drop();
  }

  // ---- Doing it ------------------------------------------------------------------------------------

  /** @param {string} text @param {number} [from]   When the person stopped talking */
  async function act(text, from = performance.now()) {
    // For the time from the end of the sentence to the first change on the page (agent:step in hands.js).
    performance.mark('agent:said', { startTime: from });
    const did = quick(text);
    if (did) {
      performance.measure('agent:quick', { start: from });
      giveBack();
      return show({ kind: 'done', text, says: did.says, isProblem: Boolean(did.isProblem), canUndo: Boolean(did.undo), undo: did.undo });
    }
    if (!hasAi(store.getState())) {
      giveBack();
      const says = store.getState().server.ai?.message || 'Counterphase needs an AI. Choose one in Settings.';
      return show({ kind: 'done', text, says, isProblem: true, needsAi: true });
    }
    show({ kind: 'working', text, from });
    giveBack();
    const turn = await store.askFromBar(text);
    if (view?.text !== text) return undefined;
    if (!turn) return show({ kind: 'done', text, says: store.getState().ask.problem || 'Your agent is still busy. Wait for it, or stop it.', isProblem: true });
    view = { ...view, turn };
    return follow(store.getState());
  }

  const wordsOf = ({ parts }) => withoutMarks(parts.map((part) => part.text ?? part.title ?? part.words ?? part.link ?? '').join('')).replace(/\s+/g, ' ').trim();
  function follow(state) {
    if (view?.kind !== 'working' || !view.turn) return undefined;
    const turn = state.ask.conversation?.turns.find(({ id }) => id === view.turn);
    if (!turn) return undefined;
    if (turn.state === 'working') {
      const doing = turn.receipts.at(-1)?.label || turn.doing || '';
      if (doing !== view.doing) show({ ...view, doing });
      return undefined;
    }
    const answer = wordsOf(turn);
    const done = turn.receipts.filter((one) => !one.undone);
    // Comms, 16 Dec: one line that names the change, or how many changes there were, never the steps.
    const did = done.length > 1 ? `${done.length} changes made.` : done.map(({ label, title, count }) => `${label}${count > 1 ? `: ${count} items` : title ? `: ${title}` : ''}`).join('. ');
    // “This needs Settings. Open it?” is asked in the bar itself; other cards wait in Ask.
    const askHere = turn.cards.find((card) => card.state === 'waiting' && card.kind === 'setting');
    if (askHere && !cards.some((one) => one.id === askHere.id)) {
      cards.unshift({ kind: 'setting', id: askHere.id, label: settingsAskLine(askHere.row), button: 'Open', open: () => { void store.answerCard(askHere.id, true); store.openSetting(askHere.row); }, no: () => void store.answerCard(askHere.id, false) });
      show(null);
      return undefined;
    }
    const hasCard = turn.cards.some((card) => card.state === 'waiting');
    const acted = turn.receipts.length > 0;
    const opensPanel = hasCard || (!acted && answer.length > SHORT);
    // When something changed, the line says what changed; the agent's own words are in Ask.
    const shortReply = acted ? did || `${answer.slice(0, SHORT - 1).trimEnd()}…` : answer || 'Done';
    show({
      kind: 'done',
      text: view.text,
      turn: view.turn,
      says: turn.state === 'done' ? (opensPanel ? did || 'The answer is beside the page' : shortReply) : turn.message || 'Stopped.',
      isProblem: turn.state === 'failed',
      canUndo: turn.receipts.some((one) => one.canUndo),
      // Open only when there is more to read than the line: a long answer or its sources.
      hasMore: !opensPanel && done.length <= 1 && answer.length > 0 && (answer.length > SHORT || turn.sources.length > 0),
      canShow: !opensPanel && done.length > 1,
      undoLines: done.map((one) => one.undoLabel).filter(Boolean),
    });
    if (opensPanel) store.openPanel('ask');
    else store.seeAskNews();
    return undefined;
  }

  const DO = {
    send: () => void finish(),
    close() {
      drop();
      giveBack();
      show(null);
    },
    stop: () => void store.stopAnswer(),
    async undo() {
      const was = view;
      const { turn, key, undo: own } = view;
      if (own && own() === false) return show({ kind: 'done', says: 'Nothing was undone.', isProblem: true });
      else if (turn) await store.undoTurn(turn);
      else undo(key);
      // Comms, 16 Dec: say what came back, for 2 s.
      const lines = was.undoLines || [];
      if (view === was) show({ kind: 'done', says: lines.length > 1 ? `${lines.length} changes undone.` : lines[0] || 'Change undone.', isBrief: true });
    },
    read() {
      store.openPanel('ask');
      show(null);
    },
    halt() {
      const { agent, key, by } = view;
      void halt(agent, key).catch(() => {});
      show({ kind: 'done', says: `${by} can’t use this page for 10 minutes. To block access for longer, turn off “Can use the page” in Settings.`, canUndo: view.canUndo, key });
    },
    take(el) {
      const card = cards.shift();
      card.take(card.people[Number(el.dataset.n)]);
      draw();
    },
    no() {
      const card = cards.shift();
      card?.no?.();
      draw();
    },
    yes() {
      const card = cards.shift();
      draw();
      card.press();
    },
    'open-setting'() {
      const card = cards.shift();
      draw();
      card?.open?.();
    },
    'open-ai'() {
      show(null);
      openAi?.();
    },
  };
  bar.addEventListener('click', (event) => {
    const target = /** @type {HTMLElement} */ (event.target);
    const el = /** @type {HTMLElement | null} */ (target.closest('[data-do]'));
    // A card needs the hand of the person. A script has none.
    if (el && event.isTrusted) void DO[el.dataset.do](el);
    return undefined;
  });
  // The text keeps its cursor and its selection.
  bar.addEventListener('mousedown', (event) => /** @type {HTMLElement} */ (event.target).closest('button') && event.preventDefault());
  bar.addEventListener('submit', (event) => {
    event.preventDefault();
    const text = /** @type {HTMLInputElement} */ (box.querySelector('#agent-input')).value.trim();
    if (text) void act(text);
  });
  bar.addEventListener('keydown', (event) => {
    event.stopPropagation();
    if (event.key === 'Escape') DO.close();
  });
  document.addEventListener('keydown', (event) => {
    if (isKey(event) && isOn()) {
      event.preventDefault();
      event.stopPropagation();
      open();
    } else if (event.key === 'Escape' && take) {
      event.preventDefault();
      event.stopPropagation();
      DO.close();
    }
  }, { capture: true });
  store.subscribe((state) => {
    follow(state);
    const kept = cards.filter((card) => isCardHere(card, state));
    const dropped = kept.length !== cards.length;
    if (dropped) cards = kept;
    if (dropped) draw();
  });
  draw();

  return {
    act,
    isBusy: () => ['listening', 'typing', 'working'].includes(view?.kind),
    addCard(card) {
      cards = [...cards, card].slice(-5);
      draw();
    },
    /** @param {{ key: string, by: string, agent: string, state: string, didChange?: boolean }} about */
    outside({ key, by, agent, state, didChange }) {
      if (['listening', 'typing', 'working'].includes(view?.kind)) return;
      show({ kind: 'outside', key, by, agent, isWorking: state === 'working', canUndo: Boolean(didChange) });
    },
  };
}
