import { canAskAbout } from '../../places/ask/dock.js';
import { computeVisibleItems } from '../../shared/lists.js';

import { FOCUS_BREAK_OPTIONS, FOCUS_TIMER_OPTIONS } from '../../state/viewSettings.js';
import { holdFocusPlace } from './place.js';
import { createFocusSound, NOISES } from './sound.js';
import { focusReadAloud } from './readAloud.js';

/** The Mac app's text sizes in points, one step at a time. */
export const TEXT_SIZES = Object.freeze({ min: 14, max: 26, first: 19, large: 23 });
const isSize = (value) => Number.isInteger(value) && value >= TEXT_SIZES.min && value <= TEXT_SIZES.max;
/** The person's own size in Focus. Until they choose, 19, or larger where the reader is set to large text. */
export const focusSize = ({ focus, readerScale }) => focus.size || (readerScale === 'large' ? TEXT_SIZES.large : TEXT_SIZES.first);
const isVolume = (value) => typeof value === 'number' && value >= 0 && value <= 1;
const isDuration = (value) => FOCUS_TIMER_OPTIONS.some(([minutes]) => value === minutes);
const isBreak = (value) => FOCUS_BREAK_OPTIONS.some(([minutes]) => value === minutes);
const isNoise = (value) => NOISES.some(([kind]) => kind === value);
/** The person's own day, for "N done today". */
export const localDay = (now = Date.now()) => {
  const at = new Date(now);
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;
};
/** Sessions finished today: a count kept on this computer only, as it begins again each day. */
export const sessionsToday = (focus, now = Date.now()) => (focus.sessions?.day === localDay(now) ? focus.sessions.count : 0);
const FOCUSED_KINDS = new Set(['reading', 'video', 'podcast', 'social', 'mail']);

export const canFocus = (state) => !state.isReadOnly && FOCUSED_KINDS.has(state.selectedItem?.kind);

/** Focus: only the text, or only the video, of the open item. */
export function focusSlice(core) {
  const { state, prefs } = core;
  const savedMinutes = prefs.get('focusMinutes', 25);
  const savedVolume = prefs.get('focusVolume', 0.5);
  const savedBreak = prefs.get('focusBreak', 5);
  const savedNoise = prefs.get('focusNoise', 'pink');
  const savedSize = prefs.get('focusSize', null);
  const savedSessions = prefs.get('focusSessions', null);
  const sound = createFocusSound();
  let ambientRequest = null;
  let soundUsed = false;
  Object.assign(state, {
    focus: {
      isOpen: false, minutes: isDuration(savedMinutes) ? savedMinutes : 25,
      elapsed: 0, runningSince: null, phase: 'focus',
      breakMinutes: isBreak(savedBreak) ? savedBreak : 5,
      sessions: savedSessions && typeof savedSessions.day === 'string' && Number.isInteger(savedSessions.count) ? savedSessions : { day: '', count: 0 },
      // A quiet chime ends a session unless the person turned it off.
      chime: prefs.get('focusChime', true) !== false,
      volume: isVolume(savedVolume) ? savedVolume : 0.5,
      size: isSize(savedSize) ? savedSize : null,
      noise: isNoise(savedNoise) ? savedNoise : 'pink',
      ambient: false,
      // Ask beside the text: whether it is open, the item it was last opened for, and whether it asks to leave.
      isAsking: false, askFor: null, isLeaving: false,
      readAloud: { mode: 'idle', rate: 1, problem: '' },
    },
  });
  const update = (next) => { state.focus = { ...state.focus, ...next }; };
  const change = (next) => {
    update(next);
    core.notify();
  };
  const reset = { elapsed: 0, runningSince: null };
  const elapsedNow = (focus, now) => focus.elapsed + (focus.runningSince === null ? 0 : Math.max(0, now - focus.runningSince));
  // A background sound and the chime go on while the person looks at another tab. Reading aloud does not.
  const soundAllowed = () => state.focus.isOpen && !state.podcast?.playingId && !state.podcast?.loading && ![...(globalThis.document?.querySelectorAll('audio, video') || [])].some((media) => !media.paused && !media.ended);
  const audioAllowed = () => soundAllowed() && !globalThis.document?.hidden;
  const focusSoundAllowed = () => soundAllowed() && state.focus.readAloud.mode === 'idle';
  const armChime = () => {
    if (state.focus.minutes && state.focus.chime && focusSoundAllowed()) {
      soundUsed = true;
      void sound.armChime();
    }
  };
  const releaseSound = (options) => {
    if (!soundUsed) return;
    soundUsed = false;
    ambientRequest = null;
    sound.release(options);
    update({ ambient: false });
  };
  const readAloud = focusReadAloud(core, { audioAllowed, releaseSound, update });
  /** Leaving pauses the timer where it stands; the sound stops. */
  core.closeFocus = () => {
    readAloud.stopReadAloud(false);
    releaseSound({ fades: true });
    const focus = state.focus;
    leaving = null;
    update({ isOpen: false, isAsking: false, askFor: null, isLeaving: false, runningSince: null, elapsed: elapsedNow(focus, Date.now()) });
  };
  /** What leaves Focus, once the person agrees. */
  let leaving = null;
  /** Ask in Focus: beside the text, so the timer, the sound and the place in the text go on as they were. */
  core.showFocusAsk = () => {
    if (!state.focus.isOpen) return;
    if (!state.focus.isAsking) holdFocusPlace();
    change({ isAsking: true, askFor: state.selectedId });
  };

  function setMinutes(value) {
    if (!isDuration(value) || value === state.focus.minutes) return;
    prefs.set('focusMinutes', value);
    sound.disarmChime();
    update({ ...reset, phase: 'focus', minutes: value, runningSince: value && state.focus.minutes && state.focus.runningSince !== null ? Date.now() : null });
  }
  core.showFocusView = ({ focusMinutes }) => setMinutes(focusMinutes);

  return {
    ...readAloud,
    toggleFocus(isOpen = !state.focus.isOpen) {
      if (isOpen) {
        // Reads the same as opening it.
        state.openedId = state.selectedId;
        core.markRead(state.selectedId);
        const wasOpen = state.focus.isOpen;
        update({ isOpen: true });
        // The sound that was on the last time comes back, where the browser lets it: only after a click or a key.
        if (!wasOpen && prefs.get('focusSoundOn', false) === true && globalThis.navigator?.userActivation?.isActive) void this.toggleFocusAmbient();
      } else core.closeFocus();
      core.notify();
    },

    closeFocusAsk() {
      if (!state.focus.isAsking) return;
      holdFocusPlace();
      leaving = null;
      change({ isAsking: false, isLeaving: false });
    },
    /** A new conversation about this item; closed and opened again, the one that was there. */
    toggleFocusAsk() {
      const item = core.getState().selectedItem;
      if (!state.focus.isOpen) return;
      if (state.focus.isAsking) this.closeFocusAsk();
      else if (!item || !canAskAbout(state, item)) return;
      else if (state.focus.askFor === item.id) core.showFocusAsk();
      else core.actions.openAsk(item.id, { isNew: true });
    },
    askToLeaveFocus(go) {
      leaving = go;
      change({ isLeaving: true });
    },
    stayInFocus() {
      leaving = null;
      change({ isLeaving: false });
    },
    leaveFocusFor() {
      const go = leaving;
      this.toggleFocus(false);
      go?.();
    },

    setFocusSize(size) {
      if (!isSize(size) || size === state.focus.size) return;
      prefs.set('focusSize', size);
      change({ size });
    },
    stepFocusSize(delta) {
      this.setFocusSize(Math.max(TEXT_SIZES.min, Math.min(TEXT_SIZES.max, focusSize(state) + delta)));
    },

    /** The summary that the person asks for here is made without opening the side panel behind Focus. */
    summariseInFocus() {
      const item = state.items.find(({ id }) => id === state.selectedId);
      if (!state.focus.isOpen || !item || core.isReadOnly()) return;
      state.openedId = item.id;
      // Asked for, so it shows at the length that was made.
      Object.assign(state, { summaryRequest: { id: item.id }, summaryExpanded: item.id });
      core.notify();
    },

    /** The next of the same list, or the one before. */
    stepFocus(delta) {
      const list = computeVisibleItems(core.withParts(state), core.currentMatches());
      const next = list[core.placeOfSelected(list) + delta];
      if (!next || next.id === state.selectedId) return;
      this.selectItem(next.id);
      if (!FOCUSED_KINDS.has(next.kind)) this.toggleFocus(false);
    },

    doneInFocus() {
      const before = state.selectedId;
      const wasDone = state.items.find((item) => item.id === before)?.status === 'done';
      this.toggleDone();
      // In a list that keeps finished items the next one has to be chosen.
      if (!wasDone && state.selectedId === before) this.stepFocus(1);
      const item = state.items.find((one) => one.id === state.selectedId);
      if (!item || !FOCUSED_KINDS.has(item.kind)) this.toggleFocus(false);
    },

    toggleFocusTimer() {
      const focus = state.focus;
      if (!focus.isOpen) return;
      const now = Date.now();
      if (focus.runningSince !== null) {
        sound.disarmChime();
        change({ runningSince: null, elapsed: elapsedNow(focus, now) });
        return;
      }
      armChime();
      const duration = phaseMs(focus);
      change({ runningSince: now, elapsed: duration && focus.elapsed >= duration ? 0 : focus.elapsed });
    },

    /** Back to the start of a focus session, stopped. */
    resetFocusTimer() {
      sound.disarmChime();
      change({ ...reset, phase: 'focus' });
    },

    setFocusBreak(value) {
      if (!isBreak(value)) return;
      prefs.set('focusBreak', value);
      change({ breakMinutes: value });
    },

    setFocusMinutes(value) {
      const previous = state.focus.minutes;
      setMinutes(value);
      if (previous !== state.focus.minutes && state.focus.runningSince !== null) armChime();
      core.notify();
    },

    toggleFocusChime() {
      if (!state.focus.isOpen || !state.focus.minutes) return;
      const chime = !state.focus.chime;
      prefs.set('focusChime', chime);
      update({ chime });
      if (!chime) sound.disarmChime();
      else if (state.focus.runningSince !== null) armChime();
      core.notify();
    },

    async toggleFocusAmbient() {
      if (state.focus.ambient) {
        prefs.set('focusSoundOn', false);
        ambientRequest = null;
        sound.stopAmbient();
        change({ ambient: false });
        return;
      }
      if (!focusSoundAllowed()) return;
      soundUsed = true;
      const request = Symbol();
      ambientRequest = request;
      const playing = sound.playAmbient(() => ambientRequest === request && focusSoundAllowed() ? state.focus.volume : null, state.focus.noise);
      change({ ambient: true });
      const started = await playing;
      if (started) prefs.set('focusSoundOn', true);
      if (!started && ambientRequest === request) change({ ambient: false });
    },

    /** Off, or one of the noises: remembered, and played at once when the person chose it. */
    async setFocusNoise(kind) {
      if (kind === 'off') {
        if (state.focus.ambient) await this.toggleFocusAmbient();
        return;
      }
      if (!isNoise(kind)) return;
      prefs.set('focusNoise', kind);
      if (state.focus.ambient) {
        ambientRequest = null;
        sound.stopAmbient();
        update({ ambient: false });
      }
      update({ noise: kind });
      await this.toggleFocusAmbient();
    },

    setFocusVolume(volume) {
      if (!isVolume(volume)) return;
      prefs.set('focusVolume', volume);
      sound.setVolume(volume);
      change({ volume });
    },

    silenceFocus() {
      if (!soundUsed) return;
      releaseSound();
      core.notify();
      return true;
    },

    /**
     * The end of a session: a focus session counts for today and its break starts by itself; at the end of the break the
     * next session waits for the person. A quiet chime and a line say so.
     */
    tickFocus() {
      const focus = state.focus;
      const now = Date.now();
      const elapsed = elapsedNow(focus, now);
      const duration = phaseMs(focus);
      if (focus.runningSince !== null && duration && elapsed >= duration) {
        if (focusSoundAllowed()) sound.chime();
        else sound.disarmChime();
        if (focus.phase === 'break') {
          update({ phase: 'focus', runningSince: null, elapsed: 0 });
          core.setToast('Break’s over. Ready when you are.', false);
        } else {
          const sessions = { day: localDay(now), count: sessionsToday(focus, now) + 1 };
          prefs.set('focusSessions', sessions);
          update({ phase: 'break', runningSince: now, elapsed: 0, sessions });
          armChime();
          core.setToast(`Nice work. Time for a ${focus.breakMinutes}-minute break.`, false);
        }
        core.notify();
        return focusSeconds(state.focus, 0);
      }
      return focusSeconds(state.focus, elapsed);
    },
  };
}

/** How long this part runs: the focus length, or the break; 0 when the timer counts up. */
export function phaseMs(focus) {
  if (!focus.minutes) return 0;
  return (focus.phase === 'break' ? focus.breakMinutes : focus.minutes) * 60_000;
}

export function focusSeconds(focus, elapsed = focus.elapsed) {
  const duration = phaseMs(focus);
  return duration ? Math.max(0, Math.ceil((duration - elapsed) / 1000)) : Math.floor(elapsed / 1000);
}

/** How much of a session or a break has passed, 0 to 1. Null when the timer counts up. */
export function focusTurn(focus, now = Date.now()) {
  const duration = phaseMs(focus);
  if (!duration) return null;
  const elapsed = focus.elapsed + (focus.runningSince === null ? 0 : Math.max(0, now - focus.runningSince));
  return Math.min(1, elapsed / duration);
}
