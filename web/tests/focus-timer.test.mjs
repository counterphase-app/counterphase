import assert from 'node:assert/strict';
import test from 'node:test';

import { focusSlice, sessionsToday } from '../src/reader/focus/state.js';
import { NO_BROWSER } from './browser.mjs';
import { openPaperPages } from './server-reading-helpers.mjs';

function setup(values = new Map()) {
  const notices = [];
  const state = { podcast: {}, selectedId: 'invented-article' };
  const store = focusSlice({
    state,
    prefs: { get: (key, fallback) => values.get(key) ?? fallback, set: (key, value) => values.set(key, value) },
    notify() {}, markRead() {}, setToast: (message) => notices.push(message),
  });
  return { state, store, notices };
}

test('count-up pauses, resumes and persists as a choice while a new page starts idle', (t) => {
  const values = new Map([['focusMinutes', 45]]);
  const { store } = setup(values);
  const date = t.mock.method(Date, 'now', () => 1000);
  store.toggleFocus(true);
  assert.equal(store.tickFocus(), 2700);
  store.setFocusMinutes(0);
  store.toggleFocusTimer();
  date.mock.mockImplementation(() => 4300);
  store.toggleFocusTimer();
  date.mock.mockImplementation(() => 8000);
  assert.equal(store.tickFocus(), 3);
  store.toggleFocusTimer();
  date.mock.mockImplementation(() => 8800);
  assert.equal(store.tickFocus(), 4);
  assert.equal(setup(values).store.tickFocus(), 0);
  // Leaving pauses it where it stands; coming back carries on from there.
  date.mock.mockImplementation(() => 10_800);
  store.toggleFocus(false);
  date.mock.mockImplementation(() => 60_000);
  assert.equal(store.tickFocus(), 6);
  store.toggleFocus(true);
  assert.equal(store.tickFocus(), 6);
});

test('a 25-minute session counts for today, its 5-minute break starts by itself, and the next session waits', (t) => {
  const values = new Map();
  const { store, state, notices } = setup(values);
  let now = new Date(2026, 11, 22, 9, 0).getTime();
  t.mock.method(Date, 'now', () => now);
  store.toggleFocus(true);
  assert.deepEqual([state.focus.minutes, state.focus.breakMinutes, state.focus.phase, state.focus.chime], [25, 5, 'focus', true]);
  assert.equal(store.tickFocus(), 25 * 60);
  store.toggleFocusTimer();
  now += 10 * 60_000;
  assert.equal(store.tickFocus(), 15 * 60);
  // Moving to the next item does not stop it.
  state.items = [];
  now += 15 * 60_000;
  assert.equal(store.tickFocus(), 5 * 60, 'the break, counting down');
  assert.equal(state.focus.phase, 'break');
  assert.notEqual(state.focus.runningSince, null, 'the break starts by itself');
  assert.equal(sessionsToday(state.focus, now), 1);
  assert.deepEqual(values.get('focusSessions'), { day: '2026-12-22', count: 1 });
  assert.equal(notices.at(-1), 'Nice work. Time for a 5-minute break.');
  now += 5 * 60_000;
  assert.equal(store.tickFocus(), 25 * 60);
  assert.deepEqual([state.focus.phase, state.focus.runningSince], ['focus', null], 'the next session waits for the person');
  assert.equal(notices.at(-1), 'Break’s over. Ready when you are.');

  // Adjustable, and Reset goes back to a fresh focus; the count belongs to the day.
  store.setFocusBreak(10);
  store.setFocusMinutes(45);
  store.toggleFocusTimer();
  now += 60_000;
  store.resetFocusTimer();
  assert.deepEqual([store.tickFocus(), state.focus.runningSince, values.get('focusBreak'), values.get('focusMinutes')], [45 * 60, null, 10, 45]);
  assert.equal(sessionsToday(state.focus, now + 24 * 3_600_000), 0, 'a new day starts at none');
  assert.equal(setup(values).state.focus.sessions.count, 1, 'remembered on this computer');
});

test('Focus audio requires a choice, chimes once and cancels pending ambient playback', async (t) => {
  const calls = [];
  let finishResume;
  const gain = {
    setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {},
    setTargetAtTime: (volume) => calls.push(volume),
  };
  const node = {
    gain, frequency: {}, connect: (next) => next, disconnect() {},
  };
  class SilentAudio {
    state = 'suspended';
    sampleRate = 1000;
    destination = {};
    constructor() { calls.push('open'); }
    resume() {
      return new Promise((resolve) => {
        finishResume = () => { this.state = 'running'; resolve(); };
      });
    }
    async close() { calls.push('close'); }
    createGain() { return { ...node }; }
    createOscillator() { return { ...node, start: () => calls.push('chime'), stop() {} }; }
    createBuffer(channels, length) { const data = new Float32Array(length); return { getChannelData: () => data }; }
    createBufferSource() { return { ...node, start: () => calls.push('ambient'), stop: () => calls.push('stop') }; }
  }
  const previous = globalThis.AudioContext;
  globalThis.AudioContext = SilentAudio;
  t.after(() => { globalThis.AudioContext = previous; });
  // The chime is on by default; here the person turned it off first, as this checks that only a choice opens audio.
  const { store, state, notices } = setup(new Map([['focusChime', false]]));
  let now = 1000;
  t.mock.method(Date, 'now', () => now);
  store.toggleFocus(true);
  store.setFocusMinutes(10);
  store.toggleFocusTimer();
  now += 600_000;
  store.tickFocus();
  assert.deepEqual(calls, []);
  // The session ended and its break runs by itself: the chime, turned on now, sounds at the end of the break.
  store.toggleFocusChime();
  finishResume();
  await Promise.resolve();
  now += 300_000;
  store.tickFocus();
  store.tickFocus();
  assert.deepEqual(calls, ['open', 'chime']);
  assert.equal(notices.length, 2);

  await store.toggleFocusAmbient();
  store.setFocusVolume(0.5);
  await store.toggleFocusAmbient();
  store.silenceFocus();
  assert.deepEqual(calls.slice(2), [0.3, 'ambient', 0.3, 0, 'stop', 'close']);

  const pending = store.toggleFocusAmbient();
  state.podcast.playingId = 'invented-episode';
  store.silenceFocus();
  finishResume();
  await pending;
  await store.toggleFocusAmbient();
  assert.equal(state.focus.ambient, false);
  assert.deepEqual(calls.slice(8), ['open', 'close']);
  state.podcast.playingId = null;
  store.tickFocus();
  assert.equal(calls.at(-1), 'close');
});

test('the Timer menu is keyboard accessible and retains count-up after reload', { skip: NO_BROWSER }, async (t) => {
  const { page } = await openPaperPages(t, { entries: [{ id: 'boat' }] });
  const tab = await page('/feed', { width: 1200, height: 800 });
  const enterFocus = async () => {
    await tab.click('[data-part="list"] [data-action="select-item"]');
    await tab.press('f');
    await tab.until(() => document.querySelector('[data-focus-clock]'));
    await tab.run(() => document.querySelector('.focus-length').focus());
    await tab.press('Enter');
    await tab.until(() => document.activeElement.getAttribute('role') === 'menuitemradio');
  };
  await enterFocus();
  for (let n = 0; n < 12 && (await tab.run(() => document.activeElement.textContent.trim())) !== 'Count up'; n += 1) await tab.press('ArrowUp');
  assert.equal(await tab.run(() => document.activeElement.textContent.trim()), 'Count up');
  await tab.press('Enter');
  await tab.until(() => document.querySelector('[data-focus-clock]').textContent === '0:00');
  await tab.press('t');
  await tab.until(() => document.querySelector('[data-focus-clock]').textContent === '0:01');
  await tab.press('t');
  await tab.press('Escape');
  await tab.reload();
  await tab.until(() => document.querySelector('[data-part="list"] [data-action="select-item"]'));
  await enterFocus();
  assert.equal(await tab.run(() => document.activeElement.textContent.trim()), 'Count up');
  await tab.press('Escape');
  assert.equal(await tab.run(() => document.activeElement.dataset.menu), 'focus-timer');
  assert.equal(await tab.run(async () => (await fetch(location.pathname)).headers.get('Permissions-Policy')),
    'autoplay=(self "https://www.youtube-nocookie.com")');
});

test('white, pink, grey and brown are made in the page; grey goes through its loudness filters; Off and media stop them', async (t) => {
  const made = [];
  class GraphAudio {
    state = 'running';
    sampleRate = 8000;
    currentTime = 0;
    destination = { name: 'speakers' };
    async resume() {}
    async close() { made.push({ kind: 'closed' }); }
    node(kind, more = {}) {
      const one = { kind, to: [], disconnected: false, gain: { value: 1, setTargetAtTime() {} }, frequency: { value: 0 }, Q: { value: 0 }, ...more,
        connect(next) { one.to.push(next); return next; }, disconnect() { one.disconnected = true; } };
      made.push(one);
      return one;
    }
    createGain() { return this.node('gain'); }
    createBiquadFilter() { return this.node('filter'); }
    createBuffer(channels, length) { const data = new Float32Array(length); return { length, getChannelData: () => data, data }; }
    createBufferSource() { return this.node('source', { started: false, stopped: false, start() { this.started = true; }, stop() { this.stopped = true; this.onended?.(); } }); }
  }
  const previous = globalThis.AudioContext;
  globalThis.AudioContext = GraphAudio;
  t.after(() => { globalThis.AudioContext = previous; });
  const values = new Map();
  const { store, state } = setup(values);
  store.toggleFocus(true);
  assert.equal(state.focus.noise, 'pink');

  await store.setFocusNoise('grey');
  const source = made.find((one) => one.kind === 'source');
  const filters = made.filter((one) => one.kind === 'filter');
  assert.deepEqual(filters.map(({ type, frequency, gain }) => [type, frequency.value, gain.value]), [['lowshelf', 160, 10], ['peaking', 3500, -7], ['highshelf', 9000, 4]]);
  assert.equal(source.to[0], filters[0]);
  assert.equal(filters[2].to[0].kind, 'gain');
  assert.equal(filters[2].to[0].to[0].name, 'speakers');
  assert.ok(source.started && source.loop);
  const samples = source.buffer.data;
  assert.equal(samples.length, 8000 * 4, 'four seconds, looped');
  assert.ok(samples.some((value) => value !== 0) && samples.every((value) => Math.abs(value) <= 1));
  assert.deepEqual([state.focus.ambient, values.get('focusNoise')], [true, 'grey']);

  // Another noise replaces it; Off stops it and takes the graph apart.
  await store.setFocusNoise('brown');
  assert.ok(source.stopped && source.disconnected && filters.every((one) => one.disconnected));
  const brown = made.filter((one) => one.kind === 'source').at(-1);
  assert.equal(made.filter((one) => one.kind === 'filter').length, 3, 'brown has no filters');
  await store.setFocusNoise('off');
  assert.ok(brown.stopped && brown.disconnected);
  assert.equal(state.focus.ambient, false);
  assert.equal(values.get('focusNoise'), 'brown', 'the last noise is remembered for next time');

  // Media playing stops it, and leaving Focus releases the audio altogether.
  await store.setFocusNoise('white');
  const white = made.filter((one) => one.kind === 'source').at(-1);
  state.podcast.playingId = 'invented-episode';
  store.silenceFocus();
  assert.equal(state.focus.ambient, false);
  assert.ok(made.some((one) => one.kind === 'closed'));
  assert.equal(white.started, true);
  state.podcast.playingId = null;
  await store.setFocusNoise('pink');
  store.toggleFocus(false);
  assert.equal(made.filter((one) => one.kind === 'closed').length, 1, 'it fades out first');
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.equal(made.filter((one) => one.kind === 'closed').length, 2);
});
