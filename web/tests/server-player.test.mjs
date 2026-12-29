/** The player of the person is the same on all their devices: the queue, the speed of each podcast and the position. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { forgetMarks } from '../server/modules/reading/marks.mjs';
import { playerSlice } from '../src/player/state.js';
import { followPlayerOnServer } from '../src/player/sync.js';
import { NO_BROWSER } from './browser.mjs';
import { clickMediaTarget } from './media-click.mjs';
import { openPanelTab } from './page-helpers.mjs';
import { until } from './server-edition-helpers.mjs';
import { openPaper, openPaperPages } from './server-reading-helpers.mjs';

const CASTS = ['Slow Radio', 'Night Desk'].map((title) => ({ title, module: 'podcasts', url: `https://${title.split(' ')[0].toLowerCase()}.example/feed` }));
const NOTES = '0:00 The quay&lt;br&gt;10:00 The ferry&lt;br&gt;20:00 The lamp';
const cast = ({ title, url }, names) => `<rss version="2.0" xmlns:itunes="i"><channel><title>${title}</title>${names.map((name, n) =>
  `<item><guid>${name}</guid><title>${name}</title><description>${NOTES}</description><pubDate>${new Date(Date.now() - (n + 1) * 3600_000).toUTCString()}</pubDate><itunes:duration>1800</itunes:duration><enclosure url="${new URL(`/${n}.mp3`, url)}" type="audio/mpeg"/></item>`).join('')}</channel></rss>`;
const options = { feeds: CASTS, pages: { [CASTS[0].url]: cast(CASTS[0], ['One', 'Two']), [CASTS[1].url]: cast(CASTS[1], ['Three']) } };
/** No sound is fetched or heard: the element only says that it plays. */
const SILENT = `Object.defineProperties(HTMLMediaElement.prototype, {
  src: { set() {}, get() { return ''; } },
  readyState: { get() { return 4; } },
  currentTime: { get() { return this.at || 0; }, set(value) { this.at = value; } },
  paused: { get() { return !this.on; } }, ended: { get() { return Boolean(this.over); } },
  load: { value() { this.on = false; } },
  play: { value() { this.on = true; this.over = false; setTimeout(() => this.dispatchEvent(new Event('playing'))); window.sound = this; return Promise.resolve(); } },
  pause: { value() { this.on = false; this.dispatchEvent(new Event('pause')); } },
});`;
const queueOf = async (person) => (await person('/api/items')).body.modules.reading.queue;
const openEpisode = (tab, id) => tab.click(`.feed-col [data-action="select-item"][data-id="${id}"]`);

test('the queue and the speeds are on the server, only for the person', async (t) => {
  const { person, agent, idOf, dataDir } = await openPaper(t, options);
  const [one, two, three] = await Promise.all(['One', 'Two', 'Three'].map(idOf));
  for (const id of [one, two, one]) assert.equal((await person('/api/reading/queue', { add: id })).status, 200);
  assert.deepEqual(await queueOf(person), [two, one], 'once, and at the end');
  assert.deepEqual((await person('/api/reading/queue', { add: three, isNext: true })).body.queue, [three, two, one]);
  assert.deepEqual((await person('/api/reading/queue', { remove: [two, 'feed-gone'] })).body.queue, [three, one]);
  for (const wrong of [{}, { add: 'feed-gone' }, { add: { a: 1 } }, { remove: 'x' }, { remove: [1] }]) assert.ok((await person('/api/reading/queue', wrong)).status >= 400, JSON.stringify(wrong));

  assert.equal((await person('/api/reading/speed', { id: one, speed: 1.5 })).status, 200);
  for (const speed of [0, 9, '2', null]) assert.ok((await person('/api/reading/speed', { id: one, speed })).status >= 400);
  const speeds = (await person('/api/items')).body.items.map(({ title, playSpeed }) => [title, playSpeed]);
  assert.deepEqual(Object.fromEntries(speeds), { One: 1.5, Two: 1.5, Three: undefined }, 'of the whole podcast, and of no other');

  assert.equal((await agent('/api/reading/queue', { add: two })).status, 403);
  assert.equal((await agent('/api/reading/speed', { id: one, speed: 2 })).status, 403);
  assert.equal((await agent('/api/items')).body.modules?.reading?.queue, undefined);

  const file = async () => JSON.parse(await fs.readFile(path.join(dataDir, 'modules', 'reading.json'), 'utf8'));
  assert.deepEqual([(await file()).queue, Object.values((await file()).speeds)], [[three, one], [1.5]]);
  await person('/api/sources/remove', { id: CASTS[0].url });
  await until(async () => !Object.keys((await file()).speeds).length, 'a podcast that is gone leaves no speed');
  assert.deepEqual(forgetMarks({ places: {}, highlights: [], queue: ['b', 'a'] }, new Set(['a'])).queue, ['b']);
});

test('speed, chapters, queue and sleep timer on the page, and on another page of the same person', { skip: NO_BROWSER }, async (t) => {
  const { page: openPage, person, idOf } = await openPaperPages(t, options);
  const size = { before: SILENT };
  const tab = await openPage('/feed', size);
  const [one, two, three] = await Promise.all(['One', 'Two', 'Three'].map(idOf));
  const isAt = (seconds) => tab.until((sec) => Number(document.querySelector('.pod-scrubber').value) === sec, seconds);
  await openEpisode(tab, one);
  await tab.until(() => document.querySelectorAll('.pod-chapters .cue-row').length === 3 && document.querySelectorAll('.pod-ticks rect').length === 2);
  await tab.press('ArrowRight', { shift: true });
  await isAt(600);
  await tab.press('ArrowRight', { shift: true });
  await isAt(1200);
  await tab.press('ArrowRight', { shift: true });
  await isAt(1200); // There is no next one
  await tab.press('ArrowRight');
  await tab.press('ArrowLeft', { shift: true });
  await isAt(1200); // First to the start of this one
  await tab.press('ArrowLeft', { shift: true });
  await isAt(600);
  await tab.until(() => document.querySelector('.item-progress')?.value === 600);

  // Move focus off the reader’s Back button before using the playback shortcut.
  await tab.click('.detail-title');
  await tab.press(' ');
  await tab.until(() => document.querySelector('.dkp, .play-round')?.ariaLabel === 'Pause');
  await tab.press(']');
  assert.deepEqual(await tab.run(() => [window.sound.playbackRate, document.querySelector('#pod-speed').textContent]), [1.25, '1.25×']);

  for (const [id, title] of [[two, 'Two'], [three, 'Three']]) {
    await openEpisode(tab, id);
    await tab.until((name) => document.querySelector('.detail-title').textContent === name, title);
    await tab.click('[data-action="queue-add"]');
    await tab.until(() => document.querySelector('[data-action="queue-remove"]'));
  }
  assert.equal(await tab.run(() => document.querySelector('#pod-speed').textContent), '1×', 'another podcast has its own speed');
  for (let i = 0; i < 1000 && (await queueOf(person)).length < 2; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(await queueOf(person), [two, three]);

  const other = await openPage('/feed', size);
  await openEpisode(other, two);
  await other.until(() => document.querySelector('[data-action="queue-remove"]') && document.querySelector('#pod-speed').textContent === '1.25×');

  // At the end of the episode it stops, because the person wants to sleep. Without that the next one starts.
  const end = () => {
    window.sound.over = true;
    window.sound.on = false;
    window.sound.dispatchEvent(new Event('ended'));
  };
  await tab.click('.now-sleep');
  await tab.run(() => [...document.querySelectorAll('.pop button')].find((button) => button.textContent.includes('End of this episode')).click());
  await tab.until(() => document.querySelector('.now-sleep.is-on'));
  await tab.run(end);
  const miniPlay = '.now-playing [data-action="pod-play"], .now-card [data-action="pod-play"]';
  await tab.until((css) => document.querySelector(css)?.ariaLabel === 'Play', miniPlay);
  assert.deepEqual(await queueOf(person), [two, three]);
  await tab.click(miniPlay);
  await tab.until((css) => document.querySelector(css)?.ariaLabel === 'Pause', miniPlay);
  await tab.run(end);
  await tab.until(() => document.querySelector('.now-title b, .now-title strong')?.textContent === 'Two');
  for (let i = 0; i < 1000 && (await queueOf(person)).length > 1; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(await queueOf(person), [three]);

  await tab.click('[data-action="open-queue"]');
  await tab.until(() => document.querySelector('.queue-pop').textContent.includes('Three'));
  await tab.click('.queue-pop [data-do="remove"]');
  await tab.until(() => !document.querySelector('.queue-pop') && !document.querySelector('[data-action="open-queue"]'));
  assert.ok((await person('/api/items')).body.items.some(({ id }) => id === one));
  assert.deepEqual(tab.problems.filter((problem) => !problem.includes('/api/ai/')), []);
});

test('the sleep timer counts in minutes, stops once, and can be switched off', async () => {
  const { sleepSlice } = await import('../src/player/sleep.js');
  const state = { podcast: { playingId: 'a' } };
  let stops = 0;
  const core = { state, isReadOnly: () => false, notify() {}, setToast() {} };
  const slice = { ...sleepSlice(core), togglePodcastPlay() { stops += 1; state.podcast.playingId = null; }, playNext() {} };
  slice.setSleep(10, 0);
  slice.tickSleep(61_000);
  assert.equal(state.podcast.sleep.left, 9);
  slice.setSleep(null);
  slice.tickSleep(999_000);
  assert.equal(stops, 0);
  slice.setSleep(10, 0);
  slice.tickSleep(600_000);
  slice.tickSleep(601_000);
  assert.deepEqual([stops, state.podcast.sleep], [1, null]);
});

test('who listened on elsewhere goes on from there, and not from what this page had', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const state = { podcast: { playingId: null, queue: [] }, items: [] };
  const player = followPlayerOnServer({ state, prefs: { get: (_, other) => other, set() {} }, setToast() {}, notify() {} });
  player.savedPosition('a', 100.4);
  assert.equal(player.wentOnElsewhere({ id: 'a', positionSec: 40 }), false, 'an answer from before the save');
  t.mock.timers.tick(11_000);
  assert.equal(player.wentOnElsewhere({ id: 'a', positionSec: 100 }), false);
  assert.equal(player.wentOnElsewhere({ id: 'a', positionSec: 900 }), true);
  state.podcast.playingId = 'a';
  assert.equal(player.wentOnElsewhere({ id: 'a', positionSec: 900 }), false, 'what plays here counts');
});

test('an answer from before the last key does not put back an episode that is only open', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const state = /** @type {any} */ ({ items: [] });
  const core = /** @type {any} */ ({ state, isServer: true, isReadOnly: () => false, prefs: { get: (_, other) => other, set() {} }, setToast() {}, notify() {} });
  const store = playerSlice(core);
  store.savedPosition('a', 1230);
  const answer = (positionSec) => core.recallPlayed([{ id: 'a', kind: 'podcast', positionSec }, { id: 'b', kind: 'podcast', positionSec: 7 }]).map((item) => item.positionSec);
  assert.deepEqual(answer(1200), [1230, 7]);
  t.mock.timers.tick(11_000);
  assert.deepEqual(answer(300), [300, 7], 'later it is another device of the person');
});

test('the mini-player keeps transport, seek and menus across sections', { skip: NO_BROWSER }, async (t) => {
  const { page: openPage, idOf } = await openPaperPages(t, options);
  const one = await idOf('One');
  for (const size of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
    const tab = await openPage('/feed', { ...size, before: SILENT });
    const phone = size.width === 390;
    const player = phone ? '.now-playing' : '.now-card';
    const hasBar = () => Boolean(document.querySelector('.now-playing')?.getClientRects().length);
    await openEpisode(tab, one);
    await tab.until(() => document.querySelector('.episode-panel [data-action="pod-play"]'));
    await tab.click('.pod-chapters [data-sec="600"]');
    await tab.until(() => document.querySelector('.episode-panel [data-action="pod-play"]').ariaLabel === 'Pause');
    assert.equal(await tab.run(hasBar), false, 'the open episode has its own buttons');
    if (phone) {
      await tab.click('[data-action="close-detail"]');
      await tab.until(hasBar);
    }
    await tab.press('1');
    await tab.until((css) => document.querySelector(`${css} [data-action="pod-play"]`)?.ariaLabel === 'Pause' && document.querySelector(css).getClientRects().length, player);
    if (!phone) {
      // The Glance card keeps the same transport buttons, scrubber and menus on desktop.
      await tab.click(`${player} [data-action="pod-skip"][data-delta="-15"]`);
      await tab.until(() => window.sound.currentTime === 585);
      await tab.click(`${player} .now-speed`);
      await tab.until(() => document.querySelector('.pop'));
      await tab.press('Escape');
      await tab.click(`${player} .now-sleep`);
      await tab.until(() => document.querySelector('.pop'));
      await tab.press('Escape');
      await tab.run((css) => document.querySelector(`${css} .pod-scrubber`).focus(), player);
      await tab.press('ArrowRight');
      await tab.until(() => window.sound.currentTime === 586);
    }
    const at = await tab.run(() => window.sound.currentTime);
    await tab.click(`${player} [data-action="pod-play"]`);
    await tab.until(() => window.sound.paused);
    await tab.click(`${player} [data-action="pod-play"]`);
    await tab.until((time) => !window.sound.paused && window.sound.currentTime === time, at);
    if (phone) {
      // The phone's bar is the design's short one: the title opens the episode with every control.
      await tab.click(`${player} [data-action="back-to-playing"]`);
      await tab.until(() => document.querySelector('.episode-panel [data-action="pod-skip"][data-delta="-15"]')?.getClientRects().length);
    }
  }
});


test('a supplied transcript stays in sync when searched or used to seek', { skip: NO_BROWSER }, async (t) => {
  const { page: openPage, idOf } = await openPaperPages(t, options);
  const one = await idOf('One');
  const tab = await openPage('/feed', { before: `${SILENT}
    const request = window.fetch;
    window.fetch = async (...args) => {
      const response = await request(...args);
      if (new URL(response.url).pathname === '/api/items') {
        const parse = response.json.bind(response);
        response.json = async () => {
          const snapshot = await parse();
          // Also in a later update, which would otherwise take the transcript away again.
          const episode = [...(snapshot.items || []), ...(snapshot.itemsDelta?.upserted || [])].find(({ title }) => title === 'One');
          if (episode) episode.transcript = [
            { timeSec: 0, speaker: 'Host', text: 'The quay' },
            { timeSec: 20, speaker: 'Guest', text: 'The ferry' },
            { timeSec: 40, speaker: 'Host', text: 'The lamp' },
          ];
          return snapshot;
        };
      }
      return response;
    };
  ` });
  await openEpisode(tab, one);
  const current = '.transcript-list [aria-current="true"]';
  await tab.until((selector) => document.querySelector(selector)?.dataset.sec === '0', current);
  await clickMediaTarget(tab, '.transcript-list [data-sec="20"]');
  await tab.until((selector) => window.sound.currentTime === 20 && document.querySelector(selector)?.dataset.sec === '20', current);
  await tab.run(() => {
    window.sound.currentTime = 45;
    window.sound.dispatchEvent(new Event('timeupdate'));
  });
  await tab.until((selector) => document.querySelector(selector)?.dataset.sec === '40', current);
  await tab.click('#transcript-search-input');
  await tab.type('FERRY');
  await tab.until(() => document.querySelectorAll('.transcript-list .cue-row').length === 1);
  assert.equal(await tab.run((selector) => Boolean(document.querySelector(selector)), current), false);
  await clickMediaTarget(tab, '.transcript-list [data-sec="20"]');
  await tab.until((selector) => document.querySelector(selector)?.dataset.sec === '20', current);
});

test('note from mini-player uses the moment capture started and seeks back after reload', {skip:NO_BROWSER}, async t => {
  const {aiStandIn} = await import('./mail-page-helpers.mjs');
  const {origin, token, idOf, person} = await openPaper(t,{...options,modules:[aiStandIn()]});
  const browser = await (await import('./browser.mjs')).openBrowser();
  t.after(() => browser.close());
  const id = await idOf('One');
  const tab = await browser.page(origin+'/feed?item='+encodeURIComponent(id),{width:1280,height:850,before:SILENT+`sessionStorage.setItem('counterphase.web.server.token.v1','${token}')`});
  await tab.until(() => document.querySelector('.pod-chapters [data-sec="600"]'));
  await clickMediaTarget(tab, '.pod-chapters [data-sec="600"]');
  await tab.until(() => window.sound?.currentTime === 600);
  await tab.press('1');
  await openPanelTab(tab, 'glance');
  await tab.click('.now-card [data-action="add-item-note"][data-timed]');
  await tab.until(() => document.querySelector('.passage-note [data-mic]'));
  await tab.run(() => {window.sound.currentTime=630;window.sound.dispatchEvent(new Event('timeupdate'));});
  await tab.type('Compare ferry schedules');
  await tab.click('.passage-note [type=submit]');
  await until(async () => (await person('/api/items')).body.items.find(row=>row.id===id)?.userNote === '[10:00] Compare ferry schedules','saved timestamp');
  assert.equal(await tab.run(() => window.sound.paused),false);
  await tab.goTo(origin+'/feed?item='+encodeURIComponent(id));
  await tab.until(() => document.querySelector('.item-notes [data-action=pod-seek]'));
  await tab.run(() => document.querySelector('.item-notes [data-action=pod-seek]').scrollIntoView({ block: 'center' }));
  await clickMediaTarget(tab, '.item-notes [data-action=pod-seek]');
  await tab.until(() => window.sound?.currentTime === 600);
  assert.deepEqual(tab.problems,[]);
});
