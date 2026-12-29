/** Two tabs of one browser: one thing plays at a time, and what one has seen the other has seen. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { createOtherTabs } from '../src/player/otherTabs.js';
import { createPrefs, PREFS_KEY, readPref } from '../src/shared/prefs.js';
import { NO_BROWSER } from './browser.mjs';
import { openPaperPages } from './server-reading-helpers.mjs';

const FEED = { title: 'Slow Radio', module: 'podcasts', url: 'https://slow.example/feed' };
const rss = `<rss version="2.0" xmlns:itunes="i"><channel><title>Slow Radio</title>${['One', 'Two'].map((name, n) =>
  `<item><guid>${name}</guid><title>${name}</title><description>About the quay.</description><pubDate>${new Date(Date.now() - (n + 1) * 3600_000).toUTCString()}</pubDate><itunes:duration>1800</itunes:duration><enclosure url="https://slow.example/${n}.mp3" type="audio/mpeg"/></item>`).join('')}</channel></rss>`;
/** No sound is fetched or heard: the element only says that it plays. */
const SILENT = `Object.defineProperties(HTMLMediaElement.prototype, {
  src: { set() {}, get() { return ''; } },
  readyState: { get() { return 4; } },
  currentTime: { get() { return this.at || 0; }, set(value) { this.at = value; } },
  paused: { get() { return !this.on; } }, ended: { get() { return false; } },
  load: { value() { this.on = false; } },
  play: { value() { this.on = true; window.sound = this; setTimeout(() => this.dispatchEvent(new Event('playing'))); return Promise.resolve(); } },
  pause: { value() { this.on = false; this.dispatchEvent(new Event('pause')); } },
});`;

test('playing in one tab pauses the other where it was, and playing there takes over in turn', { skip: NO_BROWSER, timeout: 120_000 }, async (t) => {
  const { page: openPage, idOf } = await openPaperPages(t, { feeds: [FEED], pages: { [FEED.url]: rss } });
  const one = await idOf('One');
  const open = async () => {
    const tab = await openPage('/feed', { before: SILENT });
    await tab.click(`.feed-col [data-action="select-item"][data-id="${one}"]`);
    await tab.until((id) => document.querySelector(`[data-action="pod-play"][data-id="${id}"]`), one);
    return tab;
  };
  const press = (tab) => tab.click(`[data-action="pod-play"][data-id="${one}"]`);
  const isPlaying = (tab) => tab.until(() => window.sound && !window.sound.paused);
  const yielded = (tab) => tab.until(() => window.sound.paused && document.body.textContent.includes('Playing in another tab'));
  const first = await open();
  const second = await open();
  await press(first);
  await isPlaying(first);
  await first.run(() => { window.sound.currentTime = 90; window.sound.dispatchEvent(new Event('timeupdate')); });
  await press(second);
  await isPlaying(second);
  await yielded(first);
  const at = (tab, seconds) => tab.until((sec) => window.sound.currentTime === sec, seconds);
  const listen = (tab, seconds) => tab.run((sec) => { window.sound.currentTime = sec; window.sound.dispatchEvent(new Event('timeupdate')); }, seconds);
  assert.equal(await first.run(() => window.sound.currentTime), 90, 'the paused tab keeps its place');
  await at(second, 90);
  const bar = (tab) => tab.until(() => document.querySelector('.top-player-title')?.textContent === 'Playing in another tab');
  await bar(first);
  assert.equal(await second.run(() => window.sound.paused), false);
  assert.ok(!(await second.run(() => document.body.textContent.includes('Playing in another tab'))));
  // Closing the paused player must not write its older place over the tab that plays.
  await first.run(() => {
    window.saved = [];
    const request = window.fetch;
    window.fetch = (...args) => { if (String(args[0]).includes('/api/sources/position')) window.saved.push(args[1].body); return request(...args); };
  });
  // Nothing is saved in between: the place travels with the take-over, both ways.
  await listen(second, 96);
  await press(first);
  await isPlaying(first);
  await yielded(second);
  await at(first, 96);
  await listen(first, 120);
  await press(second);
  await yielded(first);
  await at(second, 120);
  // Paused by the person there, not taken over: this tab still goes on from where that one stopped.
  await listen(second, 150);
  await press(second);
  await first.until(() => !document.body.textContent.includes('Playing in another tab'));
  await press(first);
  await at(first, 150);
  await isPlaying(first);
  await press(second);
  await isPlaying(second);
  await yielded(first);
  // With another item open, the bar at the foot of a narrower window says it too.
  const two = await idOf('Two');
  await first.click(`.feed-col [data-action="select-item"][data-id="${two}"]`);
  await first.until((id) => document.querySelector(`[data-action="pod-play"][data-id="${id}"]`), two);
  await first.resize(800, 900, false);
  await first.until(() => [...document.querySelectorAll('.pb .open span')].some((line) => line.textContent === 'Playing in another tab' && line.getClientRects().length));
  await first.run(() => { window.saved = []; });
  await first.click('[data-action="pod-close"], [data-video-control="close"]');
  await first.until(() => !document.querySelector('.now-playing [data-action="pod-play"]'));
  assert.deepEqual(await first.run(() => window.saved), []);
  assert.deepEqual([...first.problems, ...second.problems], []);
});

test('one tab writing its view choices keeps what another tab wrote', () => {
  const kept = new Map();
  const storage = { getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => kept.set(key, value) };
  const first = createPrefs(storage);
  const second = createPrefs(storage);
  first.set('mailLookedAt', 500);
  second.set('mailInboxLook', 'list');
  assert.equal(createPrefs(storage).get('mailLookedAt'), 500);
  assert.equal(readPref(kept.get(PREFS_KEY), 'mailLookedAt'), 500);
  assert.equal(second.get('mailInboxLook'), 'list');
  assert.equal(readPref('not json', 'mailLookedAt'), undefined);
});

test('a tab whose other tab says nothing asks the server how far it came', async () => {
  const channel = { postMessage() {} };
  const state = { podcast: { playingId: null, currentId: 'e', elsewhere: null }, items: [] };
  const tabs = createOtherTabs({ getState: () => state, subscribe: () => () => {}, noteElsewhere() {}, takePosition() {} },
    { channel, latest: async (id) => (id === 'e' ? 66 : undefined), answerMs: 10 });
  assert.equal(tabs.catchUp('e'), null, 'nothing was heard: this tab has the newest place');
  channel.onmessage({ data: { type: 'playing', id: 'e', at: 1 } });
  assert.equal(tabs.isBehind('e'), true);
  assert.equal(await tabs.catchUp('e'), 66);
  assert.equal(tabs.isBehind('e'), false);
});
