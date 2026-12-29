/** L4: Focus reading ratios, distinct audio/video playback intervals, server caps, and phone visit reports. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { CONFIG_FORMAT } from '../server/config.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { algorithm } from '../server/modules/ai/algorithm.mjs';
import { createAiModule } from '../server/modules/ai/index.mjs';
import { addVisit, evidenceOf, judgeVisit } from '../server/modules/ai/learning.mjs';
import { createPhoneActions } from '../server/modules/phone/actions.mjs';
import { ACTION_HANDLERS } from '../server/modules/phone/domains.mjs';
import { JsonFile } from '../server/storage.mjs';
import { createDemoAdapter } from '../src/adapter/demoAdapter.js';
import { createVisits, mergeInterval, spanOf } from '../src/places/algorithm/visits.js';
import { createStore } from '../src/state/store.js';
import { startFeature } from './server-door-helpers.mjs';

const T0 = Date.UTC(2026, 11, 15, 10, 0);
const ALPHA = { url: 'https://ratios.example/feed', title: 'Ratios', topic: 'Design' };
const OK_FETCH = { lastAttemptAt: T0, lastSuccessAt: T0, nextAttemptAt: T0 + 1, failures: 0, error: null };
const words = (count) => 'word '.repeat(count).trim();

function makeTab(t, { items, clock = { at: 0 }, focus = false, articles = {}, range = { start: 0, end: 1 } } = {}) {
  const state = {
    server: { ai: { measure: { idleSeconds: 60, seenShare: 0.5, seenSeconds: 1 } } },
    frontPage: null,
    podcast: { playingId: null, playOrigin: null, seekSeq: 0, speed: 1 },
    focus: { isOpen: focus },
    articles,
    mobileDetailOpen: false,
    items,
    selectedItem: null,
    openedId: null,
  };
  let notify;
  let handlers;
  const view = {
    inUse: true,
    range,
    narrow: false,
    isNarrow: () => view.narrow,
    isInUse: () => view.inUse,
    seenRange: () => view.range,
    cards: () => [],
    listen: (given) => { handlers = given; },
    stopListening() {},
  };
  const sent = [];
  const visits = createVisits({
    store: { getState: () => state, subscribe: (listener) => { notify = listener; return () => {}; } },
    send: (report) => sent.push(report),
    view,
    now: () => clock.at,
  });
  t.after(() => visits.stop());
  return {
    sent,
    view,
    state,
    visits,
    handlers: () => handlers,
    pass(seconds, { isActive = true } = {}) {
      for (let n = 0; n < seconds; n += 1) {
        clock.at += 1000;
        if (isActive) handlers.onInput();
        t.mock.timers.tick(1000);
      }
    },
    select(id, { inFocus = state.focus.isOpen, opened = true } = {}) {
      handlers.onInput();
      state.selectedItem = items.find((item) => item.id === id) || null;
      if (opened) state.openedId = id;
      state.focus = { isOpen: inFocus };
      notify(state);
    },
    setFocus(isOpen) {
      handlers.onInput();
      state.focus = { isOpen };
      notify(state);
    },
    notify: () => notify(state),
  };
}

// ---- Reading thresholds & Focus vs Pane -----------------------------------------------------------

test('L4 reading thresholds at 29/30/79/80% in Focus (230 wpm) with seen text and end reached', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  // 2300 words at 230 wpm = 600 seconds (10 min): 29%=174s, 30%=180s, 79%=474s, 80%=480s.
  const article = { id: 'art-1', kind: 'reading', status: 'active', body: words(2300) };

  const runReading = (seconds, range) => {
    const tab = makeTab(t, { items: [article], focus: true, range });
    tab.select('art-1', { inFocus: true });
    tab.pass(seconds);
    tab.setFocus(false);
    const report = tab.sent.at(-1);
    assert.equal('seconds' in report, false, 'never sends seconds');
    assert.equal('minutes' in report, false, 'never sends minutes');
    assert.equal('depth' in report, false, 'never sends raw depth');
    return { report, judged: judgeVisit(addVisit(undefined, report, article), article) };
  };

  assert.equal(runReading(174, { start: 0, end: 1 }).judged, 'glanced', '29% earns nothing positive');
  assert.equal(runReading(180, { start: 0, end: 0.29 }).judged, 'glanced', '30% time with only 29% text seen earns nothing');
  assert.equal(runReading(180, { start: 0, end: 0.3 }).judged, 'read', '30% time with 30% text seen earns read (+1.5)');
  assert.equal(runReading(474, { start: 0, end: 1 }).judged, 'read', '79% time stays at read (+1.5)');
  assert.equal(runReading(480, { start: 0, end: 0.9 }).judged, 'read', '80% time without reaching end stays at read');
  assert.equal(runReading(480, { start: 0, end: 1 }).judged, 'finished', '80% time with end reached earns finished (+2)');

  // Jumping straight to the end without seeing the middle cannot prove finished.
  const jumpTab = makeTab(t, { items: [article], focus: true, range: { start: 0, end: 0.2 } });
  jumpTab.select('art-1', { inFocus: true });
  jumpTab.pass(240);
  jumpTab.view.range = { start: 0.85, end: 1 };
  jumpTab.handlers().onScroll();
  jumpTab.pass(240);
  jumpTab.setFocus(false);
  const jumpReport = jumpTab.sent.at(-1);
  assert.equal(jumpReport.readRatio, 0.8);
  assert.equal(jumpReport.seenRatio, 0.35);
  assert.equal(jumpReport.endReached, true);
  assert.equal(judgeVisit(addVisit(undefined, jumpReport, article), article), 'read', 'saw only 35%, so read not finished');

  // Verify evidence weights match spec (+1.5 read, +2 finished).
  assert.equal(algorithm().evidence.read, 1.5);
  assert.equal(algorithm().evidence.finished, 2);
});

test('a deliberate reader can prove completion while the preview earns zero', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const article = { id: 'art-pane', kind: 'reading', status: 'active', body: words(460) };
  const tab = makeTab(t, { items: [article], focus: false, range: { start: 0, end: 1 } });
  tab.select('art-pane', { opened: false });
  tab.pass(300);
  tab.handlers().onHide();
  assert.deepEqual(tab.sent, []);
  tab.select('art-pane', { inFocus: false });
  tab.pass(300);
  tab.handlers().onHide();
  assert.equal(tab.sent.length, 3, 'at "read", at "finished" and at the end');
  assert.equal(tab.sent.at(-1).reader, true);
  const judged = judgeVisit(addVisit(undefined, tab.sent.at(-1), article), article);
  assert.equal(judged, 'finished');

  // Even if a client spoofed high ratios without focus: true, server caps pane-only to zero.
  const spoofed = addVisit(undefined, { opened: true, readRatio: 1, seenRatio: 1, endReached: true }, article);
  assert.equal(spoofed.readRatio, 0);
  assert.equal(algorithm().evidence[judgeVisit(spoofed, article)] ?? 0, 0);
});

test('L4 idle (60 s) and hidden stop counting reading time and seen text', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  // 460 words = 120 s expected; 30% = 36 s, 80% = 96 s.
  const article = { id: 'art-idle', kind: 'reading', status: 'active', body: words(460) };
  const tab = makeTab(t, { items: [article], focus: true, range: { start: 0, end: 0.2 } });
  tab.select('art-idle', { inFocus: true });
  tab.pass(20);
  // Go idle for 5 minutes: only 60 s after last input counts (total 80 s), and seen text stops recording once idle.
  tab.pass(65, { isActive: false });
  tab.view.range = { start: 0, end: 1 };
  tab.pass(235, { isActive: false });
  // Now hide the tab for 5 minutes.
  tab.view.inUse = false;
  tab.handlers().onHide();
  tab.pass(300, { isActive: false });
  tab.setFocus(false);

  const report = tab.sent.at(-1);
  assert.ok(Math.abs(report.readRatio - 80 / 120) < 0.02, `expected ~80/120, got ${report.readRatio}`);
  assert.equal(report.seenRatio, 0.2, 'range change while idle is not counted as seen');
  assert.equal(report.endReached, false);
  assert.equal(judgeVisit(addVisit(undefined, report, article), article), 'glanced');
});

// ---- Short posts & Teasers ------------------------------------------------------------------------

test('L4 short posts need deliberate expansion plus time to read, and respect content warnings', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  // 25 words at 230 wpm = 6.52 s expected (30% ≈ 1.96 s, 80% ≈ 5.22 s).
  const post = { id: 'soc-1', kind: 'social', status: 'active', body: words(25) };

  // An unopened preview earns zero.
  const pane = makeTab(t, { items: [post], focus: false });
  pane.select('soc-1', { inFocus: false, opened: false });
  pane.pass(30);
  pane.handlers().onHide();
  assert.deepEqual(pane.sent, []);

  // Deliberate expansion (Focus) with 1 s (< 30%) -> zero.
  const brief = makeTab(t, { items: [post], focus: true });
  brief.select('soc-1', { inFocus: true });
  brief.pass(1);
  brief.setFocus(false);
  assert.equal(brief.sent[0].expanded, true);
  assert.ok(brief.sent[0].readRatio < 0.3);
  assert.equal(judgeVisit(addVisit(undefined, brief.sent[0], post), post), 'left');

  // Deliberate expansion with 3 s (~46%) -> read (+1.5).
  const read = makeTab(t, { items: [post], focus: true });
  read.select('soc-1', { inFocus: true });
  read.pass(3);
  read.setFocus(false);
  assert.equal(judgeVisit(addVisit(undefined, read.sent[0], post), post), 'read');

  // Deliberate expansion with 6 s (~92%) -> finished (+2).
  const done = makeTab(t, { items: [post], focus: true });
  done.select('soc-1', { inFocus: true });
  done.pass(6);
  done.setFocus(false);
  assert.equal(judgeVisit(addVisit(undefined, done.sent.at(-1), post), post), 'finished');

  // Very short post (5 words) is floored at leftSeconds (5 s), so 1 s does not hit 30%.
  const tiny = { id: 'soc-tiny', kind: 'social', status: 'active', body: words(5) };
  const tinyQuick = makeTab(t, { items: [tiny], focus: true });
  tinyQuick.select('soc-tiny', { inFocus: true });
  tinyQuick.pass(1);
  tinyQuick.setFocus(false);
  assert.ok(tinyQuick.sent[0].readRatio <= 0.2);
  assert.notEqual(judgeVisit(addVisit(undefined, tinyQuick.sent[0], tiny), tiny), 'read');

  // Content-warned post: closed <details> gives seenRange() === null, so time does not count until opened.
  const warned = { id: 'soc-warn', kind: 'social', status: 'active', body: words(25), extra: { warning: 'Spoiler' } };
  const warnTab = makeTab(t, { items: [warned], focus: true, range: null });
  warnTab.select('soc-warn', { inFocus: true });
  warnTab.pass(10);
  warnTab.setFocus(false);
  assert.equal(warnTab.sent[0].readRatio, 0);
  assert.equal(warnTab.sent[0].seenRatio, 0);
  assert.equal(judgeVisit(addVisit(undefined, warnTab.sent[0], warned), warned), 'glanced');

  // Empty social post earns zero even when expanded.
  const emptyPost = { id: 'soc-empty', kind: 'social', status: 'active', body: '' };
  assert.equal(judgeVisit(addVisit(undefined, { expanded: true, readRatio: 1, seenRatio: 1, endReached: true }, emptyPost), emptyPost), 'glanced');
});

test('L4 teaser/excerpt cannot prove completion; full fetched article can and resets teaser progress', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const teaser = { id: 'art-teaser', kind: 'reading', status: 'active', body: `${words(100)}…` };
  const tab = makeTab(t, { items: [teaser], focus: true });
  tab.select('art-teaser', { inFocus: true });
  tab.pass(60);
  tab.setFocus(false);
  assert.equal(tab.sent[0].teaser, true);
  assert.equal(tab.sent[0].fullText, undefined);
  assert.equal(judgeVisit(addVisit(undefined, tab.sent[0], teaser), teaser), 'read', 'teaser caps at read, never finished');

  // When the whole fetched article arrives while in Focus, teaser progress resets before measuring the real text.
  const full = { id: 'art-full', kind: 'reading', status: 'active', body: words(30) };
  const fullTab = makeTab(t, { items: [full], focus: true });
  fullTab.select('art-full', { inFocus: true });
  fullTab.pass(40);
  // 460-word full article loads (120 s expected).
  fullTab.state.articles['art-full'] = { state: 'ready', blocks: [{ type: 'p', runs: [{ text: words(460) }] }] };
  fullTab.notify();
  fullTab.pass(10);
  fullTab.setFocus(false);
  assert.equal(fullTab.sent.at(-1).fullText, true);
  assert.ok(fullTab.sent.at(-1).readRatio < 0.15, 'teaser time did not carry over into the full article');
  assert.equal(judgeVisit(addVisit(undefined, fullTab.sent.at(-1), full), full), 'glanced');

  // Continuing to 80% (96 s total on the full article) proves completion.
  fullTab.setFocus(true);
  fullTab.pass(86);
  fullTab.setFocus(false);
  assert.equal(fullTab.sent.at(-1).readRatio, 0.8);
  assert.equal(judgeVisit(addVisit(undefined, fullTab.sent.at(-1), full), full), 'finished');
});

// ---- Audio/Video playback ratios ------------------------------------------------------------------

test('L4 playback: 29/30/79/80% thresholds, merged intervals (replay adds nothing), 2x speed, background audio', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });

  // Pure interval merging sanity checks.
  let spans = [];
  spans = mergeInterval(spans, 0, 100);
  spans = mergeInterval(spans, 50, 150);
  spans = mergeInterval(spans, 0, 100);
  spans = mergeInterval(spans, 200, 300);
  assert.deepEqual(spans, [[0, 150], [200, 300]]);
  assert.equal(spanOf(spans, 1000), 250);

  // 20-minute (1200 s) episode: 29%=348s, 30%=360s, 79%=948s, 80%=960s.
  const ep = { id: 'pod-1', kind: 'podcast', status: 'active', durationSec: 1200, positionSec: 0 };
  const playOnce = (seconds, { speed = 1, hidden = false } = {}) => {
    const clock = { at: 0 };
    const tab = makeTab(t, { items: [{ ...ep }], clock });
    tab.state.podcast = { playingId: 'pod-1', playOrigin: 'person', seekSeq: 0, speed };
    tab.notify();
    if (hidden) tab.view.inUse = false;
    for (let n = 1; n <= seconds; n += 1) {
      clock.at += 1000;
      tab.visits.onProgress('pod-1', n * speed, { durationSec: 1200, rate: speed });
    }
    tab.state.podcast = { playingId: null, playOrigin: null, seekSeq: 0, speed };
    tab.notify();
    return tab.sent.at(-1);
  };

  assert.equal(judgeVisit(addVisit(undefined, playOnce(348), ep), ep), 'glanced', '29% earns zero');
  assert.equal(judgeVisit(addVisit(undefined, playOnce(360), ep), ep), 'read', '30% earns read (+1.5)');
  assert.equal(judgeVisit(addVisit(undefined, playOnce(948), ep), ep), 'read', '79% stays read');

  // 16 of 20 min at 2x speed = 8 wall-clock minutes (480 real seconds) = 80% -> finished (+2), even in background!
  const fastBg = playOnce(480, { speed: 2, hidden: true });
  assert.deepEqual(fastBg, { id: 'pod-1', playedRatio: 0.8, userInitiated: true });
  assert.equal(judgeVisit(addVisit(undefined, fastBg, ep), ep), 'finished', '16 of 20 min at 2x in background = 80% finished');

  // Seek back and replay adds zero extra credit.
  const clock = { at: 0 };
  const replayTab = makeTab(t, { items: [{ ...ep }], clock });
  replayTab.state.podcast = { playingId: 'pod-1', playOrigin: 'person', seekSeq: 0, speed: 1 };
  replayTab.notify();
  for (let round = 0; round < 3; round += 1) {
    replayTab.visits.onProgress('pod-1', 0, { seeked: true, durationSec: 1200, rate: 1 });
    for (let n = 1; n <= 480; n += 1) {
      clock.at += 1000;
      replayTab.visits.onProgress('pod-1', n, { durationSec: 1200, rate: 1 });
    }
  }
  replayTab.state.podcast = { playingId: null, playOrigin: null, seekSeq: 0, speed: 1 };
  replayTab.notify();
  // Played [0, 480] three times -> still 480 / 1200 = 0.40 (read, NOT finished).
  assert.deepEqual(replayTab.sent, [{ id: 'pod-1', playedRatio: 0.4, userInitiated: true }]);
  assert.equal(judgeVisit(addVisit(undefined, replayTab.sent[0], ep), ep), 'read');
});

test('L4 playback: unknown duration earns zero; autoplay without a person play earns zero', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });

  // Unknown duration (missing, 0, NaN, Infinity): client sends nothing, server awards zero.
  for (const durationSec of [undefined, 0, NaN, Infinity]) {
    const clock = { at: 0 };
    const item = { id: 'pod-u', kind: 'podcast', status: 'active', positionSec: 0 };
    const tab = makeTab(t, { items: [item], clock });
    tab.state.podcast = { playingId: 'pod-u', playOrigin: 'person', seekSeq: 0, speed: 1 };
    tab.notify();
    for (let n = 1; n <= 600; n += 1) {
      clock.at += 1000;
      tab.visits.onProgress('pod-u', n, { durationSec, rate: 1 });
    }
    tab.state.podcast = { playingId: null, playOrigin: null, seekSeq: 0, speed: 1 };
    tab.notify();
    assert.deepEqual(tab.sent, [], `unknown duration ${String(durationSec)} sends nothing`);
  }
  assert.equal(judgeVisit(addVisit(undefined, { playedRatio: 0.9, userInitiated: true, durationKnown: false }, { kind: 'podcast' }), { kind: 'podcast' }), null);

  // Autoplay: playOrigin 'auto' or unset earns zero in client.
  for (const playOrigin of ['auto', null, undefined]) {
    const clock = { at: 0 };
    const item = { id: 'vid-a', kind: 'video', status: 'active', durationSec: 600, positionSec: 0 };
    const tab = makeTab(t, { items: [item], clock });
    tab.state.podcast = { playingId: 'vid-a', playOrigin, seekSeq: 0, speed: 1 };
    tab.notify();
    for (let n = 1; n <= 540; n += 1) {
      clock.at += 1000;
      tab.visits.onProgress('vid-a', n, { durationSec: 600, rate: 1 });
    }
    tab.state.podcast = { playingId: null, playOrigin: null, seekSeq: 0, speed: 1 };
    tab.notify();
    assert.deepEqual(tab.sent, [], `playOrigin=${String(playOrigin)} earns zero`);
  }

  const legacyVideo = { id: 'old-video', kind: 'reading', sourceUrl: 'https://youtu.be/a1B2-c3_D4e', durationSec: 120 };
  const clock = { at: 0 };
  const tab = makeTab(t, { items: [legacyVideo], clock });
  tab.state.podcast = { playingId: legacyVideo.id, playOrigin: 'person', seekSeq: 0, speed: 1 };
  tab.notify();
  for (let position = 1; position <= 100; position += 1) {
    clock.at += 1000;
    tab.visits.onProgress(legacyVideo.id, position, { durationSec: 120, rate: 1 });
  }
  tab.state.podcast = { playingId: null, playOrigin: null, seekSeq: 0, speed: 1 };
  tab.notify();
  assert.equal(tab.sent.length, 1);
  assert.equal(judgeVisit(addVisit(undefined, { ...tab.sent[0], durationKnown: true }, legacyVideo), legacyVideo), 'finished');

  // Real store queue auto-advance via endedPlaying() marks playOrigin as 'auto' (not 'person').
  const store = createStore(createDemoAdapter(), { themeStorage: null, interestStorage: null, customizationStorage: null, proposalSessionStorage: null });
  await store.init();
  const podcasts = store.getState().items.filter((item) => item.kind === 'podcast');
  assert.ok(podcasts.length >= 2, 'demo adapter provides playable podcasts');
  const [a, b] = podcasts;
  store.togglePodcastPlay(a.id);
  assert.equal(store.getState().podcast.playOrigin, 'person');
  store.queuePodcast(b.id);
  store.endedPlaying();
  assert.equal(store.getState().podcast.playingId, b.id);
  assert.equal(store.getState().podcast.playOrigin, 'auto', 'queue auto-advance is autoplay, not a person play');

  // Server also enforces autoplay zero.
  const ep = { kind: 'podcast', media: { durationSec: 600 } };
  assert.equal(judgeVisit(addVisit(undefined, { playedRatio: 0.9 }, ep), ep), null, 'missing userInitiated earns zero');
  assert.equal(judgeVisit(addVisit(undefined, { playedRatio: 0.9, userInitiated: false }, ep), ep), null);
  assert.equal(judgeVisit(addVisit(undefined, { playedRatio: 0.9, userInitiated: true, autoplay: true }, ep), ep), null);
});

// ---- Server validation, caps, strongest signal once per item --------------------------------------

test('L4 server validation, cross-mode caps, and strongest signal once per item', () => {
  const article = { kind: 'reading', body: words(460), state: { status: 'active', read: false, saved: false, pinned: false } };
  const episode = { kind: 'podcast', body: words(500), media: { durationSec: 1200 }, state: { status: 'active', read: false, saved: false, pinned: false } };

  // Validation rejects out-of-range ratios, non-finite numbers, raw seconds/minutes, and unknown keys.
  for (const bad of [
    { readRatio: -0.01 }, { readRatio: 1.01 }, { readRatio: NaN }, { readRatio: Infinity }, { readRatio: '0.5' },
    { seenRatio: -0.1 }, { seenRatio: 1.5 }, { playedRatio: -1 }, { playedRatio: 2 },
    { seconds: 30 }, { minutes: 5 }, { played: 120 }, { position: 120 }, { depth: 0.8 },
    { focus: 'yes' }, { expanded: 1 }, { endReached: 'true' }, { userInitiated: 1 }, { idle: -1 },
  ]) {
    assert.throws(() => addVisit(undefined, bad, article), { code: 'invalid_request' }, JSON.stringify(bad));
  }

  // Pane ratio never leaks into a subsequent Focus visit.
  const afterPane = addVisit(undefined, { opened: true, readRatio: 0.95, seenRatio: 1, endReached: true }, article);
  const afterShortFocus = addVisit(afterPane, { focus: true, readRatio: 0.1, seenRatio: 0.1, endReached: false }, article);
  assert.equal(afterShortFocus.readRatio, 0.1);
  assert.equal(judgeVisit(afterShortFocus, article), 'glanced');

  // Teaser ratio never promotes a later fullText visit to finished.
  const afterTeaser = addVisit(undefined, { focus: true, teaser: true, readRatio: 0.95, seenRatio: 1, endReached: true }, article);
  assert.equal(judgeVisit(afterTeaser, article), 'read');
  const afterFullStart = addVisit(afterTeaser, { focus: true, fullText: true, readRatio: 0.15, seenRatio: 0.2, endReached: false }, article);
  assert.equal(afterFullStart.readRatio, 0.15);
  assert.equal(judgeVisit(afterFullStart, article), 'glanced');

  // Autoplay ratio never leaks into a subsequent user-initiated play.
  const afterAuto = addVisit(undefined, { playedRatio: 0.95, autoplay: true, userInitiated: true }, episode);
  const afterShortPlay = addVisit(afterAuto, { playedRatio: 0.1, userInitiated: true }, episode);
  assert.equal(afterShortPlay.playedRatio, 0.1);
  assert.equal(judgeVisit(afterShortPlay, episode), 'glanced');
  assert.equal(algorithm().evidence[judgeVisit(afterShortPlay, episode)] ?? 0, 0);

  // Strongest signal once per item: mattered (+3) > finished/saved (+2) > read (+1.5) > later (+1).
  const readVisit = addVisit(undefined, { focus: true, fullText: true, readRatio: 0.4, seenRatio: 0.5, endReached: false }, article);
  assert.equal(evidenceOf(article, { visit: readVisit }), 'read');
  assert.equal(evidenceOf({ ...article, state: { ...article.state, status: 'later' } }, { visit: readVisit }), 'read');
  assert.equal(evidenceOf({ ...article, state: { ...article.state, saved: true } }, { visit: readVisit }), 'saved');
  assert.equal(evidenceOf(article, { visit: readVisit, mattered: true }), 'mattered');
});

// ---- Phone API & Swift documentation parity -------------------------------------------------------

test('L4 phone.act visit accepts ratio reports for feed/saved/playback, respects privacy and matches docs', async (t) => {
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cp-l4-phone-')));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));

  let stopped = false;
  const stopRunning = async () => {
    if (stopped) return;
    stopped = true;
    await running.stop();
  };
  const store = await openFeedStore({ dataDir, now: () => T0 });
  let running;
  t.after(async () => {
    if (running) await stopRunning();
    await store.close();
  });

  await store.recordFetch(ALPHA.url, [
    { guid: 'a1', url: 'https://ratios.example/1', title: 'Full Essay', author: 'Ada', excerpt: '', body: words(500), publishedAt: T0 - 1000 },
    { guid: 'p1', url: 'https://ratios.example/2', title: 'Podcast Ep', author: 'Ada', excerpt: '', body: words(80), publishedAt: T0 - 2000, kind: 'podcast', media: { url: 'https://cdn.example/ep.mp3', mimeType: 'audio/mpeg', durationSec: 1200 } },
    { guid: 's1', url: 'https://ratios.example/3', title: 'Short Post', author: 'Ada', excerpt: '', body: words(25), publishedAt: T0 - 3000, kind: 'social' },
    { guid: 'priv1', url: 'https://ratios.example/4', title: 'Private Essay', author: 'Ada', excerpt: '', body: words(500), publishedAt: T0 - 4000 },
  ], OK_FETCH);

  const allItems = store.listItems([ALPHA]);
  const byTitle = (title) => allItems.find((item) => item.title === title);
  const essay = byTitle('Full Essay');
  const podcast = byTitle('Podcast Ep');
  const social = byTitle('Short Post');
  const privateItem = byTitle('Private Essay');
  await store.choose([['mark', privateItem.id, { at: T0, by: 'person' }]]);
  assert.equal(store.privacy.isPrivate(privateItem.id), true);

  const config = { format: CONFIG_FORMAT, ai: { type: 'none' }, interests: null, accounts: null, feeds: [ALPHA] };
  running = await startFeature(createAiModule({ tickMs: 60_000, settleMs: 0 }), {
    dataDir,
    store,
    readConfig: async () => config,
    getFeeds: async () => [ALPHA],
    now: () => T0,
    settings: new JsonFile(path.join(dataDir, 'ai.json')),
    onWarning: assert.fail,
  });

  const visitRoute = running.routes.find((r) => r.method === 'POST' && r.path === '/api/ai/visit');
  const phoneState = { actJournal: {} };
  const { act } = createPhoneActions({
    ctx: /** @type {any} */ ({
      now: () => T0,
      request: async (method, url, body, by) => {
        assert.equal(method, 'POST');
        assert.equal(url, '/api/ai/visit');
        return (await visitRoute.handle({ body, by })).body;
      },
    }),
    state: phoneState,
    save: async () => {},
    requireAbility: () => /** @type {any} */ ({
      abilities: ['private', 'feed', 'saved', 'playback'],
      door: { getItem: (id) => store.getItem(id) },
    }),
    handlers: ACTION_HANDLERS,
    onMutated() {},
  });

  const send = (msg) => act(Buffer.from(JSON.stringify(msg)), 'iphone-1');

  // 1. Reading in Focus via kind: "feed", action: "visit".
  const res1 = await send({
    id: 'visit-feed-0001',
    kind: 'feed',
    action: 'visit',
    payload: { id: essay.id, opened: true, focus: true, fullText: true, readRatio: 0.85, seenRatio: 1, endReached: true },
  });
  assert.deepEqual(res1, { ok: true, result: { ok: true } });

  // Idempotent retry with same phone.act id.
  const retry1 = await send({
    id: 'visit-feed-0001',
    kind: 'feed',
    action: 'visit',
    payload: { id: essay.id, opened: true, focus: true, fullText: true, readRatio: 0.85, seenRatio: 1, endReached: true },
  });
  assert.deepEqual(retry1, { ok: true, result: { ok: true }, duplicate: true });

  // 2. Podcast playback at 2x (16 of 20 min = 0.8) via kind: "playback", action: "visit".
  const res2 = await send({
    id: 'visit-play-0001',
    kind: 'playback',
    action: 'visit',
    payload: { id: podcast.id, playedRatio: 0.8, userInitiated: true },
  });
  assert.deepEqual(res2, { ok: true, result: { ok: true } });

  // 3. Expanded short post via kind: "saved", action: "visit".
  const res3 = await send({
    id: 'visit-saved-0001',
    kind: 'saved',
    action: 'visit',
    payload: { id: social.id, opened: true, expanded: true, readRatio: 0.45, seenRatio: 1, endReached: true },
  });
  assert.deepEqual(res3, { ok: true, result: { ok: true } });

  // 4. Private item is silently accepted and never recorded.
  const resPriv = await send({
    id: 'visit-priv-0001',
    kind: 'feed',
    action: 'visit',
    payload: { id: privateItem.id, opened: true, focus: true, fullText: true, readRatio: 1, seenRatio: 1, endReached: true },
  });
  assert.deepEqual(resPriv, { ok: true, result: { ok: true } });

  // 5. Out-of-range ratio and raw minutes are rejected with invalid_request.
  const badRatio = await send({
    id: 'visit-bad-0001',
    kind: 'playback',
    action: 'visit',
    payload: { id: podcast.id, playedRatio: 1.2, userInitiated: true },
  });
  assert.equal(badRatio.ok, false);
  assert.equal(badRatio.code, 'invalid_request');

  const rawMinutes = await send({
    id: 'visit-bad-0002',
    kind: 'feed',
    action: 'visit',
    payload: { id: essay.id, minutes: 10 },
  });
  assert.equal(rawMinutes.ok, false);
  assert.equal(rawMinutes.code, 'invalid_request');

  // 6. Missing item returns not_found.
  const missing = await send({
    id: 'visit-miss-0001',
    kind: 'feed',
    action: 'visit',
    payload: { id: `feed-${'0'.repeat(24)}`, focus: true, readRatio: 0.5, seenRatio: 0.5 },
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'not_found');

  await stopRunning();
  const saved = store.readRecords('ai_signals');
  assert.equal(saved[essay.id]?.did, 'finished');
  assert.equal(saved[podcast.id]?.did, 'finished');
  assert.equal(saved[social.id]?.did, 'read');
  assert.equal(saved[privateItem.id], undefined, 'private item leaves no learning record');

  // 7. Verify all JSON examples in docs/phone-learning-signals.md parse and match the request/response contract.
  const doc = await fs.readFile(path.resolve(import.meta.dirname, '../../docs/phone-learning-signals.md'), 'utf8');
  const blocks = [...doc.matchAll(/```json\n([\s\S]*?)\n```/g)].map((m) => JSON.parse(m[1]));
  assert.ok(blocks.length >= 4, 'expected documented request/response JSON examples');
  const requestExamples = blocks.filter((b) => b.action === 'visit');
  assert.equal(requestExamples.length, 4, 'expected envelope + 3 visit request examples');
  for (const ex of requestExamples) {
    assert.ok(['feed', 'saved', 'playback'].includes(ex.kind));
    assert.equal(typeof ex.payload?.id, 'string');
  }
});
