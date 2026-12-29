/**
 * Dictation in the page: one microphone, one small window, for every text field. The button beside a field or its key starts
 * it, the words show while the person speaks, and go in where the cursor is when they are done.
 */
import { morph } from '../morph.js';
import { canAiPolishField, canWrite, micOfField, fieldOfMic, fieldWithCursor, followField, shouldTidyField } from './fieldName.js';
import { insertWords } from './insert.js';
import { moveTo } from './place.js';
import { canRecord, openMicrophone, whyNot } from './recorder.js';
import { createSending } from './sending.js';
import { levelOf } from './sound.js';
import { canDictate } from './state.js';
import { ASKS, clock, renderView, spokenOf } from './views.js';

const MAX_SECONDS = 5 * 60;
const QUIET_MS = 60_000;
const ADDED_MS = 7000;
const COPIED_MS = 2000;
const TICK_MS = 100;

const isKey = (event) => event.altKey && !event.ctrlKey && !event.metaKey && event.code === 'KeyD';
const isText = (element) => Boolean(element?.matches?.('input:not([type="checkbox"], [type="radio"], [type="range"]), textarea, mail-body-editor'));

/** @param {{ store: any, call: (path: string, payload?: any) => Promise<any>, limits?: { seconds?: number, quietMs?: number } }} options   `limits` is for tests */
export function followDictation({ store, call, limits = {} }) {
  const { seconds: maxSeconds = MAX_SECONDS, quietMs = QUIET_MS } = limits;
  const card = document.createElement('section');
  card.className = 'dictation';
  card.hidden = true;
  card.setAttribute('aria-label', 'Dictation');
  const spoken = document.createElement('p');
  spoken.className = 'sr-only';
  spoken.setAttribute('role', 'status');
  document.body.append(card, spoken);

  /** @type {any} */
  let view = null;
  /** One recording, from the click to the words. @type {any} */
  let take = null;
  /** The last field that was asked for, for "Try again". */
  let fieldNow = () => null;
  let added = null;
  let level = 0;
  let timer = null;
  let hideTimer = null;
  const visited = new WeakSet();

  const read = store.peek || store.getState;
  const speech = () => read().server.speech;
  const isOn = (state = read()) => canDictate(state);

  /** Everything outside an open dialog is out of reach, so there the window stands in the dialog of its field. */
  function stand() {
    const host = fieldNow()?.closest('dialog[open]') || document.body;
    if (card.parentElement === host) return;
    const hadFocus = card.contains(document.activeElement) && /** @type {HTMLElement} */ (document.activeElement);
    host.append(card);
    if (hadFocus) hadFocus.focus({ preventScroll: true });
  }

  function show(next) {
    clearTimeout(hideTimer);
    const before = view?.kind;
    view = next;
    const hadFocus = card.contains(document.activeElement);
    if (!view) {
      card.hidden = true;
      card.replaceChildren();
      clearInterval(timer);
      timer = null;
      mark(null);
      if (hadFocus) fieldNow()?.focus({ preventScroll: true });
      return;
    }
    stand();
    if (before !== view.kind) card.dataset.kind = view.kind;
    morph(card, renderView(view));
    card.hidden = false;
    timer ||= setInterval(tick, TICK_MS);
    tick();
    const words = spokenOf(view);
    if (spoken.textContent !== words) spoken.textContent = words;
    if (before !== view.kind && ASKS.has(view.kind)) card.querySelector('button')?.focus({ preventScroll: true });
    else if (hadFocus && !card.contains(document.activeElement)) fieldNow()?.focus({ preventScroll: true });
    if (view.kind === 'copied') hideTimer = setTimeout(() => show(null), COPIED_MS);
    if (view.kind === 'added' && !view.rest) hideTimer = setTimeout(() => show(null), ADDED_MS);
  }

  /** The button beside the field shows that it is listening, also after the page was drawn again. */
  function mark(field) {
    const own = micOfField(field);
    for (const mic of document.querySelectorAll('[data-mic][aria-pressed="true"]')) if (mic !== own) mic.setAttribute('aria-pressed', 'false');
    if (own && own.getAttribute('aria-pressed') !== 'true') own.setAttribute('aria-pressed', 'true');
  }

  function tick() {
    const field = fieldNow();
    const isListening = view.kind === 'listening';
    mark(isListening ? field : null);
    stand();
    moveTo(card, field);
    if (view.kind === 'added' && !view.rest && !added?.isUntouched()) return show(null);
    if (!isListening) return undefined;
    const seconds = take.sending.seconds();
    card.querySelector('.dictation-time').textContent = clock(seconds);
    card.querySelectorAll('.dictation-meter i').forEach((bar, at) => {
      const shape = [0.5, 0.8, 1, 0.8, 0.5][at];
      bar.style.transform = `scaleY(${Math.max(0.16, level * shape).toFixed(2)})`;
    });
    const words = card.querySelector('.dictation-words');
    words.scrollTop = words.scrollHeight;
    const left = Math.max(0, Math.ceil(maxSeconds - seconds));
    if (left <= 30 && left !== view.left) show({ ...view, left });
    if (seconds >= maxSeconds) return void finish('That was five minutes, the most at once. Press the microphone to go on.');
    if (!view.isCutOff && Date.now() - take.heardAt > quietMs) return void finish('It stopped, because nothing was said for a minute.');
    if (!field) return void finish();
    return undefined;
  }

  async function begin(field) {
    if (take) return void finish();
    if (!canWrite(field)) return show(null);
    fieldNow = followField(field);
    const { state } = speech();
    if (!window.isSecureContext) return show({ kind: 'problem', problem: 'insecure' });
    if (!canRecord()) return show({ kind: 'problem', problem: 'old' });
    if (state !== 'ready') return show({ kind: state === 'fetching' ? 'fetching' : 'offer', speech: speech() });
    const stateNow = store.getState();
    const tidy = shouldTidyField(field, stateNow);
    const allowAi = canAiPolishField(field, stateNow);
    const mine = { microphone: null, sending: null, heardAt: Date.now(), words: '', tidy, allowAi };
    take = mine;
    mine.sending = createSending({
      call, tidy,
      onWords(words) {
        if (words !== mine.words) mine.heardAt = Date.now();
        mine.words = words;
        if (take === mine && view?.kind === 'listening') show({ ...view, words });
      },
      onTrouble(isCutOff) {
        mine.heardAt = Date.now();
        if (take === mine && view?.kind === 'listening') show({ ...view, isCutOff });
      },
    });
    show({ kind: 'opening' });
    mine.sending.start();
    try {
      mine.microphone = await openMicrophone({
        onSound(sound) {
          if (take !== mine) return;
          level = Math.max(levelOf(sound), level * 0.6);
          mine.sending.add(sound);
        },
        onEnd: () => take === mine && void finish('The microphone was disconnected.'),
      });
    } catch (err) {
      mine.sending.drop();
      if (take !== mine) return;
      take = null;
      const problem = await whyNot(err);
      return show(problem === 'dismissed' ? null : { kind: 'problem', problem });
    }
    if (take !== mine) return mine.microphone.drop();
    mine.heardAt = Date.now();
    level = 0;
    return show({ kind: 'listening', words: '', left: Infinity, isCutOff: false });
  }

  async function finish(note = '') {
    const mine = take;
    if (!mine?.microphone || mine.isEnding) return;
    mine.isEnding = true;
    show({ kind: 'finishing', words: mine.words });
    if (!mine.isStopped) await mine.microphone.stop();
    mine.isStopped = true;
    try {
      const words = await mine.sending.finish();
      const raw = mine.sending.lastRaw();
      if (take !== mine) return;
      take = null;
      put(words, note, { raw, allowAi: mine.allowAi });
    } catch (err) {
      mine.isEnding = false;
      mine.note = note;
      if (take === mine) show({ kind: 'lost', message: err.message });
    }
  }

  function put(words, note, { raw = words, allowAi = false } = {}) {
    if (!words.trim()) return show({ kind: 'problem', problem: 'unheard' });
    const field = fieldNow();
    if (!canWrite(field)) return show({ kind: 'gone', words });
    const active = document.activeElement;
    const isElsewhere = active !== field && isText(active);
    const current = insertWords(field, words, { isAtEnd: !visited.has(field), takesFocus: !isElsewhere, raw });
    added = current;
    visited.add(field);
    if (current.rest && !current.didAdd) return show({ kind: 'full', words });
    if (allowAi && current.didAdd && !current.rest) {
      void call('/api/speech/polish', { text: words, allowAi: true }).then((result) => {
        if (added === current && result?.changed && result.text && current.isUntouched()) {
          current.replace(result.text);
        }
      }, () => {});
    }
    return show({ kind: 'added', words, note, rest: current.rest });
  }

  function cancel() {
    const mine = take;
    take = null;
    mine?.microphone?.drop();
    mine?.sending.drop();
    show(null);
  }

  const DO = {
    done: () => void finish(),
    cancel,
    retry: () => void finish(take?.note),
    close: () => show(null),
    again: () => void begin(fieldNow()),
    undo() {
      const { undo } = added;
      show(null);
      undo();
    },
    async copy() {
      await navigator.clipboard.writeText(view.rest || view.words).then(() => show({ kind: 'copied' }), () => {});
    },
    fetch: () => void store.getSpeechModel(),
    'stop-fetch'() {
      show(null);
      void store.stopSpeechModel();
    },
  };

  // The text keeps its cursor when the microphone, or a button of the window, is clicked.
  document.addEventListener('mousedown', (event) => {
    if (event.target.closest?.('[data-mic], .dictation button')) event.preventDefault();
  }, { capture: true });
  document.addEventListener('click', (event) => {
    const mic = event.target.closest?.('[data-mic]');
    if (!mic || !isOn()) return;
    event.preventDefault();
    void begin(fieldOfMic(mic));
  });
  card.addEventListener('click', (event) => DO[event.target.closest('[data-dictation]')?.dataset.dictation]?.());
  document.addEventListener('focusin', ({ target }) => isText(target) && visited.add(target));

  const stop = (event, act) => {
    event.preventDefault();
    event.stopPropagation();
    act();
  };
  // Before every other key of the page: while someone speaks, Enter and Escape are about their words.
  window.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    if (isKey(event) && isOn()) {
      const field = fieldWithCursor();
      if (take || field) stop(event, () => void begin(field));
      return;
    }
    if (!view || ['added', 'copied'].includes(view.kind)) return;
    if (event.key === 'Escape') return void stop(event, take ? cancel : DO.close);
    const isHere = event.target === fieldNow() || event.target === document.body || event.target.matches?.('[data-mic]');
    if (event.key === 'Enter' && view.kind === 'listening' && isHere) stop(event, DO.done);
  }, { capture: true });

  window.addEventListener('pagehide', () => take && cancel());

  store.subscribe((state = read()) => {
    document.documentElement.toggleAttribute('data-dictation', isOn(state));
    if (!['offer', 'fetching'].includes(view?.kind)) return;
    const now = state.server.speech;
    if (now === view.speech) return;
    const kind = now.state === 'ready' ? 'ready' : now.state === 'fetching' ? 'fetching' : 'offer';
    show({ kind, speech: now });
  });

  return { isBusy: () => Boolean(take) };
}
