/**
 * Pin everywhere & Add to today's Brief:
 * - Mac semantics (pin always wins over rules, less, agent lane, held, missed)
 * - Fixed-clock expiry of Add to today's Brief at next day's Brief (dayStartsHour = 4) + undo
 * - Export & Backup/Restore round trip of pins and adds
 * - Learning signals: strong Pin (+3) & Add (+2.5) for source & person, light Unpin (-0.3),
 *   zero-signal immediate undo, private & No AI staying strictly local (philosophy (b))
 * - Browser end-to-end across Mail, Feed, Saved, Reader, Calendar, Brief (button, menu, keyboard) at 1280 & 390
 * - Opt-in CDP screenshot capture (CAPTURE_PIN_SCREENSHOTS=1) at 1280 & 390
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { exportData } from '../server/commands/export.mjs';
import { CONFIG_FORMAT } from '../server/config.mjs';
import { agentItem } from '../server/contract.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { algorithm } from '../server/modules/ai/algorithm.mjs';
import { createAiModule } from '../server/modules/ai/index.mjs';
import { PIN_UNDO_WINDOW_MS } from '../server/modules/ai/learning.mjs';
import { openBackups } from '../server/modules/keep/backups.mjs';
import { finish, putInPlace } from '../server/modules/keep/restore.mjs';
import { loweredBy } from '../server/modules/layout/less.mjs';
import { createPeopleModule } from '../server/modules/people/index.mjs';
import { canMove } from '../server/modules/rules/items.mjs';
import { JsonFile } from '../server/storage.mjs';
import { SERVER_API } from '../src/adapter/serverAdapter.js';
import { briefDayNow, isAddedToday, isInBrief, splitPage } from '../src/places/brief/page.js';
import { groupMail } from '../src/places/mail/list.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { openMatrixServer } from './matrix/server.mjs';
import { startFeature } from './server-door-helpers.mjs';

const browser = { skip: NO_BROWSER, timeout: 180_000 };
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const FEED_A = { url: 'https://harbour.example/feed', title: 'Harbour Dispatch', topic: 'Maritime' };
const FEED_B = { url: 'https://meadow.example/feed', title: 'Meadow Review', topic: 'Botany' };
const OK = { lastAttemptAt: 1, lastSuccessAt: 1, nextAttemptAt: 2, failures: 0, error: null };

async function tempDir(t, prefix = 'cp-pin-') {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  return dir;
}

const mkEntry = (feed, n, extra = {}) => ({
  guid: `g-${feed.title}-${n}`,
  url: `${new URL(feed.url).origin}/post-${n}`,
  title: `${feed.title} note ${n}`,
  author: extra.author ?? 'Elena Harbour',
  excerpt: `Short summary for note ${n}.`,
  body: 'Synthetic body text '.repeat(40),
  publishedAt: extra.publishedAt ?? Date.UTC(2026, 11, 16, 9, 0) - n * HOUR,
  ...extra,
});

// ---- 1. Mac semantics: pin always wins ----------------------------------------------------------

test('Mac semantics: a pin always wins over rules, less, agent lane and held mail; answered pinned mail waits in Earlier and stays pinned in Brief', () => {
  const now = Date.UTC(2026, 11, 16, 12, 0);
  const today = briefDayNow(now);

  // Rules & less never move or lower pinned or today-added items.
  assert.equal(canMove({ status: 'active', pinned: true, saved: false }), false);
  assert.equal(canMove({ status: 'active', pinned: false, briefDay: today, saved: false }), false);
  assert.equal(loweredBy({ kind: 'reading', title: 'Sailing digest', pinned: true }, ['Sailing']), undefined);
  assert.equal(loweredBy({ kind: 'reading', title: 'Sailing digest', briefDay: today }, ['Sailing']), undefined);

  // Mail: pinned overrides held/news/lowered/agent lane into Worth knowing (recent); answered pinned mail waits in Earlier.
  const mailState = { mail: { isOn: true, account: '' }, server: { mail: { list: [{ source: 'mail:home', ai: 'agent' }] } } };
  const heldPinned = {
    id: 'm-pin-held', kind: 'mail', title: 'Weekly Boat Bulletin', author: 'Editor', status: 'active',
    pinned: true, lowered: true, publishedAt: now - 10 * DAY,
    mail: { account: 'mail:home', group: 'news', lane: 'held', category: 'newsletter', isAnswered: false },
  };
  const normalReply = {
    id: 'm-reply', kind: 'mail', title: 'Normal reply needed', author: 'Sam', status: 'active',
    pinned: false, publishedAt: now - HOUR,
    mail: { account: 'mail:home', group: 'reply', lane: 'matters', canFeatureReply: true, sourceQuestion: 'Could you reply?', isAnswered: false },
  };
  const answeredPinned = {
    id: 'm-pin-ans', kind: 'mail', title: 'Answered but still pinned', author: 'Clara', status: 'active',
    pinned: true, publishedAt: now - 2 * HOUR,
    mail: { account: 'mail:home', group: 'reply', lane: 'matters', isAnswered: true },
  };
  const groups = groupMail(mailState, [normalReply, heldPinned, answeredPinned], now);
  const matters = groups.find((g) => g.id === 'matters');
  const recent = groups.find((g) => g.id === 'recent');
  const earlier = groups.find((g) => g.id === 'earlier');
  assert.deepEqual(matters?.items.map((i) => i.id), ['m-reply'], 'featured reply stays in Needs a reply');
  assert.deepEqual(recent?.items.map((i) => i.id), ['m-pin-held'], 'pinned held mail overrides held/lowered into Worth knowing');
  assert.deepEqual(earlier?.items.map((i) => i.id), ['m-pin-ans'], 'answered pinned mail waits in Earlier');

  // Brief: pinned and today-added win over hiddenBy and sort pinned before today-only.
  const briefState = {
    frontPage: { top: ['f-top'], more: [] },
    items: [
      { id: 'm-pin-ans', kind: 'mail', title: 'Answered pinned', status: 'active', pinned: true, sortOrder: 5, hiddenBy: { id: 'r1', label: 'Rule' } },
      { id: 'f-add', kind: 'reading', title: 'Added for today', status: 'active', pinned: false, briefDay: today, sortOrder: 1, hiddenBy: { id: 'r1', label: 'Rule' } },
      { id: 'f-top', kind: 'reading', title: 'Top pick', status: 'active', pinned: false, sortOrder: 2 },
      { id: 'f-rest', kind: 'reading', title: 'Not in Brief', status: 'active', pinned: false, sortOrder: 3 },
    ],
    server: { needs: [] },
  };
  const split = splitPage(briefState, now);
  assert.deepEqual(split.pinned.map((i) => i.id), ['m-pin-ans', 'f-add'], 'permanent pins first, then today-only, winning over hiddenBy');
  assert.equal(isInBrief(briefState, briefState.items[2], now), true);
  assert.equal(isInBrief(briefState, briefState.items[3], now), false);
  assert.equal(isAddedToday(briefState.items[1], now), true);
});

// ---- 2. Fixed clock expiry + undo ---------------------------------------------------------------

test('Add to today’s Brief expires at next day’s Brief (fixed clock) while Pin stays, and Undo takes it back', async (t) => {
  const dataDir = await tempDir(t);
  // 2026-12-16 10:00 UTC
  const clock = { at: Date.UTC(2026, 11, 16, 10, 0) };
  const store = await openFeedStore({ dataDir, now: () => clock.at });
  t.after(() => store.close());
  store.setBriefTimeZone('UTC');

  await store.recordFetch(FEED_A.url, [mkEntry(FEED_A, 1), mkEntry(FEED_A, 2), mkEntry(FEED_A, 3)], OK);
  const [a, b, c] = store.listItems([FEED_A]);

  // Pin item a, Add item b to today's Brief, Add item c and immediately undo via Recently changed.
  await store.applyChanges({ changes: [{ id: a.id, pinned: true }, { id: b.id, briefDay: 'today' }, { id: c.id, briefDay: 'today' }] });

  const listedToday = new Map(store.listItems([FEED_A]).map((i) => [i.id, i]));
  assert.equal(listedToday.get(a.id).pinned, true);
  assert.equal(listedToday.get(b.id).briefDay, '2026-12-16');
  assert.equal(listedToday.get(c.id).briefDay, '2026-12-16');

  // Undo the journal entry for Added to today's Brief.
  const addedChange = store.listChanges().find((row) => row.label === 'Added to today’s Brief');
  assert.ok(addedChange, 'Added to today’s Brief recorded in Recently changed');
  await store.undoChange(addedChange.n, async () => {});
  const afterUndo = new Map(store.listItems([FEED_A]).map((i) => [i.id, i]));
  assert.equal(afterUndo.get(b.id).briefDay, undefined, 'undo removed briefDay');
  assert.equal(afterUndo.get(c.id).briefDay, undefined, 'undo removed briefDay');

  // Re-add item b for today.
  await store.applyChanges({ changes: [{ id: b.id, briefDay: 'today' }] });

  // Late night (2026-12-17 02:30 UTC, BEFORE dayStartsHour = 04:00): still belongs to 2026-12-16!
  clock.at = Date.UTC(2026, 11, 17, 2, 30);
  const lateNight = new Map(store.listItems([FEED_A]).map((i) => [i.id, i]));
  assert.equal(lateNight.get(a.id).pinned, true, 'pin stays late at night');
  assert.equal(lateNight.get(b.id).briefDay, '2026-12-16', 'add stays before 04:00 day boundary');

  // Next morning (2026-12-17 05:00 UTC, AFTER dayStartsHour = 04:00): Add expires, Pin stays!
  clock.at = Date.UTC(2026, 11, 17, 5, 0);
  const nextDay = new Map(store.listItems([FEED_A]).map((i) => [i.id, i]));
  assert.equal(nextDay.get(a.id).pinned, true, 'pin stays until unpinned');
  assert.equal(nextDay.get(b.id).briefDay, undefined, 'Add to today’s Brief expired at next day’s Brief');
});

// ---- 3. Export & Backup/Restore round trip of pins and adds -------------------------------------

test('export and backup/restore round trip preserve both pins and Add to today’s Brief on items and notes', async (t) => {
  const dataDir = await tempDir(t);
  const clock = { at: Date.UTC(2026, 11, 16, 11, 0) };
  let store = await openFeedStore({ dataDir, now: () => clock.at });
  t.after(async () => { await store?.close?.().catch(() => {}); });
  store.setBriefTimeZone('UTC');

  await store.recordFetch(FEED_A.url, [mkEntry(FEED_A, 1), mkEntry(FEED_A, 2)], OK);
  const [itemPin, itemAdd] = store.listItems([FEED_A]);
  await store.applyChanges({
    changes: [
      { id: itemPin.id, pinned: true },
      { id: itemAdd.id, briefDay: 'today' },
    ],
    notes: [
      { id: 'note-local-pin', title: 'Pinned Note', body: 'Stays pinned.', status: 'active', pinned: true },
      { id: 'note-local-add', title: 'Today Note', body: 'For today only.', status: 'active', briefDay: 'today' },
    ],
  });

  // Export check
  const exportDir = path.join(await tempDir(t, 'cp-exp-'), 'out');
  await exportData({ dataDir, folder: exportDir });
  const exported = JSON.parse(await fs.readFile(path.join(exportDir, 'counterphase.json'), 'utf8'));
  const expPin = exported.items.find((i) => i.id === itemPin.id);
  const expAdd = exported.items.find((i) => i.id === itemAdd.id);
  const expNotePin = exported.notes.find((n) => n.id === 'note-local-pin');
  const expNoteAdd = exported.notes.find((n) => n.id === 'note-local-add');
  assert.equal(expPin?.state?.pinned, true, 'exported item has pinned: true');
  assert.equal(expAdd?.state?.briefDay, '2026-12-16', 'exported item has briefDay');
  assert.equal(expNotePin?.pinned, true, 'exported note has pinned: true');
  assert.equal(expNoteAdd?.briefDay, '2026-12-16', 'exported note has briefDay');

  // Take backup, then clear pins and adds, then restore backup and verify round trip!
  const backups = await openBackups({ dataDir, store: { copyTo: (file) => store.copyTo(file) }, now: () => clock.at });
  assert.equal(await backups.daily(), true, 'daily backup taken');
  const [backup] = await backups.list();
  assert.ok(backup?.id, 'backup listed');

  await store.applyChanges({
    changes: [
      { id: itemPin.id, pinned: false },
      { id: itemAdd.id, briefDay: '' },
      { id: 'note-local-pin', pinned: false },
      { id: 'note-local-add', briefDay: '' },
    ],
  });
  const cleared = new Map(store.listItems([FEED_A]).map((i) => [i.id, i]));
  assert.equal(cleared.get(itemPin.id).pinned, false);
  assert.equal(cleared.get(itemAdd.id).briefDay, undefined);

  await store.close();
  store = null;

  await putInPlace({ dataDir, backup, at: clock.at });
  store = await openFeedStore({ dataDir, now: () => clock.at });
  await finish(dataDir);
  store.setBriefTimeZone('UTC');
  const restored = new Map(store.listItems([FEED_A]).map((i) => [i.id, i]));
  assert.equal(restored.get(itemPin.id)?.pinned, true, 'restored item pin');
  assert.equal(restored.get(itemAdd.id)?.briefDay, '2026-12-16', 'restored item briefDay');
  assert.equal(restored.get('note-local-pin')?.pinned, true, 'restored note pin');
  assert.equal(restored.get('note-local-add')?.briefDay, '2026-12-16', 'restored note briefDay');
});

// ---- 4. Learning signals, immediate undo, private/No AI staying local ---------------------------

test('learning signals: strong pin/add for source & person, light unpin, zero-signal immediate undo, and private/No AI staying strictly local', async (t) => {
  const dataDir = await tempDir(t);
  const clock = { at: Date.UTC(2026, 11, 16, 10, 0) };
  const now = () => clock.at;
  const store = await openFeedStore({ dataDir, now });
  store.setBriefTimeZone('UTC');

  const feeds = [FEED_A, FEED_B];
  const config = { format: CONFIG_FORMAT, ai: { type: 'none' }, interests: null, accounts: null, feeds };

  // Seed public feed items (multi-author so people feed lift applies cleanly), permitted mail, and No AI work mail + private feed item.
  await store.recordFetch(FEED_A.url, [
    mkEntry(FEED_A, 1, { author: 'Elena Harbour', publishedAt: clock.at - 1 * HOUR }),
    mkEntry(FEED_A, 2, { author: 'Tomas Pier', publishedAt: clock.at - 2 * HOUR }),
    mkEntry(FEED_A, 3, { author: 'Maren Quay', publishedAt: clock.at - 3 * HOUR }),
    mkEntry(FEED_A, 4, { author: 'Soren Lock', publishedAt: clock.at - 4 * HOUR }),
    mkEntry(FEED_A, 5, { author: 'Private Writer', title: 'Secret quillwort private article', publishedAt: clock.at - 5 * HOUR }),
  ], OK);
  await store.recordFetch(FEED_B.url, [
    mkEntry(FEED_B, 1, { author: 'Lina Meadow', publishedAt: clock.at - 1 * HOUR }),
  ], OK);

  const HOME_ACC = 'aaaaaaaaaaaa';
  const NOAI_ACC = 'bbbbbbbbbbbb';
  await store.choose([['account', `mail:${HOME_ACC}`, { ai: 'agent' }]]);
  await store.upsertItems(`mail:${HOME_ACC}`, [
    { externalId: 'm-open-1', kind: 'mail', sourceLabel: 'Home', title: 'Boat slip renewal', author: 'Nadia Quay <nadia@harbour.example>', sender: 'nadia@harbour.example', body: 'Slip ready.', publishedAt: clock.at - 30 * 60_000 },
  ]);
  await store.upsertItems(`mail:${NOAI_ACC}`, [
    { externalId: 'm-noai-1', kind: 'mail', sourceLabel: 'Work', title: 'Private quillwort rota', author: 'Henrik Maas <henrik@noai.example>', sender: 'henrik@noai.example', body: 'No AI mail.', publishedAt: clock.at - 20 * 60_000 },
    { externalId: 'm-noai-2', kind: 'mail', sourceLabel: 'Work', title: 'Another Henrik note', author: 'Henrik Maas <henrik@noai.example>', sender: 'henrik@noai.example', body: 'No AI second mail.', publishedAt: clock.at - 4 * HOUR },
  ]);

  const byTitle = (sub) => store.listItems(feeds).find((i) => i.title.includes(sub));
  const privArticle = byTitle('Secret quillwort');
  await store.choose([['mark', privArticle.id, { by: 'item' }]]);

  let peopleApi = null;
  const peopleMod = await startFeature(createPeopleModule({ onStart: (api) => { peopleApi = api; } }), {
    dataDir, store, readConfig: async () => config, getFeeds: async () => [...feeds], now,
    settings: new JsonFile(path.join(dataDir, 'people.json')), onWarning: assert.fail,
  });
  const aiMod = await startFeature(createAiModule({ tickMs: 60_000, settleMs: 0 }), {
    dataDir, store, readConfig: async () => config, getFeeds: async () => [...feeds], now,
    settings: new JsonFile(path.join(dataDir, 'ai.json')), onWarning: assert.fail,
  });
  let aiStopped = false;
  t.after(async () => {
    if (!aiStopped) await aiMod.stop();
    await peopleMod.stop();
    await store.close();
  });

  // Check weights in algorithm.jsonc
  const weights = algorithm();
  assert.equal(weights.evidence.pinned, 3);
  assert.equal(weights.evidence.addedToBrief, 2.5);
  assert.equal(weights.evidence.unpinned, -0.3);
  assert.ok(weights.evidence.unpinned < 0 && Math.abs(weights.evidence.unpinned) < Math.abs(weights.evidence.dismissed), 'unpin is light negative');
  assert.equal(weights.people.pinnedPoints, 3);
  assert.equal(weights.people.addedToBriefPoints, 2.5);
  assert.equal(weights.people.unpinnedPoints, -0.3);

  const elenaItem = byTitle('Harbour Dispatch note 1');
  const tomasItem = byTitle('Harbour Dispatch note 2');
  const marenItem = byTitle('Harbour Dispatch note 3');
  const sorenItem = byTitle('Harbour Dispatch note 4');
  const nadiaMail = byTitle('Boat slip renewal');
  const noaiMail1 = byTitle('Private quillwort rota');

  // 1) Pin Elena's article -> strong source signal (+3) AND person signal (+3)
  await store.applyChanges({ changes: [{ id: elenaItem.id, pinned: true }] });
  const elenaScore = peopleApi.scoreIdentity({ kind: 'byline', source: FEED_A.url, sourceLabel: FEED_A.title, name: 'Elena Harbour' }, clock.at);
  assert.ok(elenaScore, 'Elena Harbour recorded in people store');
  assert.equal(elenaScore.feed.counts.all.pinned, 1);
  assert.equal(elenaScore.feed.score, 3);
  assert.equal(elenaScore.why, 'You pinned 1 post by Elena Harbour.');

  // 2) Add Tomas's article to today's Brief -> strong source signal (+2.5) AND person signal (+2.5)
  await store.applyChanges({ changes: [{ id: tomasItem.id, briefDay: 'today' }] });
  const tomasScore = peopleApi.scoreIdentity({ kind: 'byline', source: FEED_A.url, sourceLabel: FEED_A.title, name: 'Tomas Pier' }, clock.at);
  assert.ok(tomasScore, 'Tomas Pier recorded in people store');
  assert.equal(tomasScore.feed.counts.all['added-to-brief'], 1);
  assert.equal(tomasScore.feed.score, 2.5);
  assert.equal(tomasScore.why, 'You added 1 post by Tomas Pier for today.');

  // 3) Pin Nadia's permitted mail -> person signal (+3) in mail place
  await store.applyChanges({ changes: [{ id: nadiaMail.id, pinned: true }] });
  const nadiaScore = peopleApi.scoreIdentity({ kind: 'email', address: 'nadia@harbour.example' }, clock.at);
  assert.ok(nadiaScore, 'Nadia Quay recorded in people store');
  assert.equal(nadiaScore.mail.counts.all.pinned, 1);
  assert.equal(nadiaScore.mail.score, 3);
  assert.equal(nadiaScore.why, 'You pinned 1 item from Nadia Quay.');

  // 4) Immediate undo of accidental pin (within toast window <= 15s) -> ZERO signal for both source and person!
  await store.applyChanges({ changes: [{ id: marenItem.id, pinned: true }] });
  clock.at += 3_000; // 3 seconds later (< PIN_UNDO_WINDOW_MS)
  await store.applyChanges({ changes: [{ id: marenItem.id, pinned: false }] });
  const marenScore = peopleApi.scoreIdentity({ kind: 'byline', source: FEED_A.url, sourceLabel: FEED_A.title, name: 'Maren Quay' }, clock.at);
  assert.equal(marenScore, null, 'immediate unpin leaves zero people signal');

  // 5) Deliberate unpin later (> PIN_UNDO_WINDOW_MS) -> light negative (-0.3) for both source and person!
  await store.applyChanges({ changes: [{ id: sorenItem.id, pinned: true }] });
  clock.at += PIN_UNDO_WINDOW_MS + 60_000; // well past undo window
  await store.applyChanges({ changes: [{ id: sorenItem.id, pinned: false }] });
  const sorenScore = peopleApi.scoreIdentity({ kind: 'byline', source: FEED_A.url, sourceLabel: FEED_A.title, name: 'Soren Lock' }, clock.at);
  assert.ok(sorenScore, 'Soren Lock has light unpinned evidence');
  assert.equal(sorenScore.feed.counts.all.unpinned, 1);
  assert.equal(sorenScore.feed.score, 0, 'people score stays non-negative');

  // 6) Private item & No AI account mail: pin + add stay strictly local, NEVER enter ai_signals or peopleStore or agents' door!
  await store.applyChanges({ changes: [{ id: privArticle.id, pinned: true }, { id: noaiMail1.id, briefDay: 'today' }] });
  const henrikScore = peopleApi.scoreIdentity({ kind: 'email', address: 'henrik@noai.example' }, clock.at);
  const privWriterScore = peopleApi.scoreIdentity({ kind: 'byline', source: FEED_A.url, sourceLabel: FEED_A.title, name: 'Private Writer' }, clock.at);
  assert.equal(henrikScore, null, 'No AI mail sender never enters people store');
  assert.equal(privWriterScore, null, 'private article author never enters people store');

  // Flush AI saved signals and people writes, then inspect ai_signals table directly.
  await peopleApi.flush();
  await aiMod.stop();
  aiStopped = true;
  const signals = store.readRecords('ai_signals');
  assert.equal(signals[elenaItem.id]?.did, 'pinned');
  assert.equal(signals[elenaItem.id]?.value, 3);
  assert.equal(signals[tomasItem.id]?.did, 'addedToBrief');
  assert.equal(signals[tomasItem.id]?.value, 2.5);
  assert.equal(signals[marenItem.id], undefined, 'immediate unpin leaves zero ai_signals entry');
  assert.equal(signals[sorenItem.id]?.did, 'unpinned');
  assert.equal(signals[sorenItem.id]?.value, -0.3);
  assert.equal(signals[privArticle.id], undefined, 'private item never enters ai_signals');
  assert.equal(signals[noaiMail1.id], undefined, 'No AI item never enters ai_signals');
  assert.doesNotMatch(JSON.stringify(signals), /quillwort|henrik@noai|Private Writer/i, 'zero private data in ai_signals');

  // Agent door & agentItem never see private/No AI pins or adds.
  const agentView = store.listItems(feeds).filter((i) => !i.private).map(agentItem);
  assert.doesNotMatch(JSON.stringify(agentView), /quillwort|henrik@noai/i);
});

// ---- 5. Browser end-to-end across every surface at 1280 and 390 ---------------------------------

async function openServerPage(browserInstance, server, route, { width, height, mobile, scale }) {
  const page = await browserInstance.page('about:blank', { width, height, isPhone: mobile, scale });
  await page.call('Page.addScriptToEvaluateOnNewDocument', {
    source: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(server.token)});`,
  });
  await page.goTo(`${server.origin}${route}`);
  await page.until(() => document.querySelector('.app-root') && !document.querySelector('.is-loading'));
  return page;
}

test('every surface (Mail, Feed, Saved, Reader, Calendar, Brief) reaches Pin/Unpin and Add to today’s Brief by button, menu & keyboard at 1280 and 390', browser, async (t) => {
  const server = await openMatrixServer();
  const br = await openBrowser();
  t.after(async () => {
    await br.close();
    await server.close();
  });

  const pinButton = '.detail-col .commands [data-action="pin"]';
  const itemMenu = '.detail-col .commands [data-menu="item"]';
  const findMenuEntry = (name) => {
    const button = [...document.querySelectorAll('.pop[role="menu"] button')]
      .find((entry) => entry.querySelector('b')?.textContent === name);
    return button?.dataset.index;
  };
  const choose = async (page, label) => {
    const index = await page.until(findMenuEntry, label);
    await page.click('.pop[role="menu"] [data-index="' + index + '"]');
  };
  // --- Desktop 1280 ---
  const desktop = await openServerPage(br, server, '/mail', { width: 1280, height: 900, mobile: false, scale: 1 });
  await desktop.until(() => document.querySelector('.detail-col .commands [data-action="pin"]'));
  assert.equal(await desktop.run(() => window.innerWidth), 1280);
  assert.equal(await desktop.run(() => document.querySelector('.app-root').dataset.panel), 'closed');

  // Mail: reader bar keeps Pin on ONE line (Add stays in “…” and ⇧B).
  const mailReader = await desktop.run(() => {
    const btns = [...document.querySelectorAll('.detail-col .commands button')].filter((b) => b.getClientRects().length);
    const tops = btns.map((b) => Math.round(b.getBoundingClientRect().top));
    return {
      acts: btns.map((b) => b.dataset.action),
      oneLine: tops.length > 0 && Math.max(...tops) - Math.min(...tops) <= 4,
    };
  });
  assert.ok(mailReader.acts.includes('pin'), `Mail reader bar has Pin (${mailReader.acts})`);
  assert.ok(!mailReader.acts.includes('add-to-brief'), `Add stays out of Mail reader bar (${mailReader.acts})`);
  assert.equal(mailReader.oneLine, true, 'Mail reader bar stays on one line at 1280');

  const firstMailRow = await desktop.run((selector) => '#item-' + CSS.escape(document.querySelector(selector).dataset.id) + ' .item', pinButton);
  await desktop.click(pinButton);
  await desktop.until(() => document.querySelector('.detail-col .commands [data-action="pin"][aria-pressed="true"]'));
  await desktop.press('p');
  await desktop.until(() => document.querySelector('.detail-col .commands [data-action="pin"][aria-pressed="false"]'));

  // Mail: open item menu and check Comms final strings + neutral Add glyph (never waveform).
  await desktop.click('.detail-col .commands [data-menu="item"]');
  await desktop.until(() => document.querySelector('.pop[role="menu"]'));
  const menuInfo = await desktop.run(() => {
    const menu = document.querySelector('.pop[role="menu"]');
    const addBtn = [...menu.querySelectorAll('button')].find((b) => /Add to today’s Brief/.test(b.textContent));
    return {
      text: menu?.textContent || '',
      addSvg: addBtn?.querySelector('svg')?.innerHTML || '',
    };
  });
  assert.match(menuInfo.text, /Pin to Brief/);
  assert.match(menuInfo.text, /Stays until you unpin it/);
  assert.match(menuInfo.text, /Add to today’s Brief/);
  assert.match(menuInfo.text, /Just for today/);
  assert.ok(menuInfo.addSvg.includes('<rect'), 'Add uses neutral square-plus glyph');
  assert.ok(!menuInfo.addSvg.includes('M4 10v4'), 'Add never uses the waveform icon');
  // Click Add to today’s Brief from the menu!
  await choose(desktop, 'Add to today’s Brief');
  await desktop.until(() => /Added to today’s Brief: “/.test(document.querySelector('.toast')?.textContent || ''));

  // Mail keyboard: press P on second mail item to Pin it.
  await desktop.press('j');
  await desktop.press('p');
  await desktop.until(() => /Pinned to Brief: “/.test(document.querySelector('.toast')?.textContent || ''));

  // Feed: feel rows cap tray at 5 actions (More, Less, This mattered, Later, Done) plus "…"; Save & Pin in "…" and Reader bar; Shift+B works!
  await desktop.click('.menu [data-section="feed"]');
  await desktop.click('[data-action="feed-look"][data-look="list"]');
  await desktop.click('.story-chronological [data-action="select-item"]');
  await desktop.until(() => document.querySelector('.detail-col .commands [data-action="pin"]'));
  await desktop.press('B', { shift: true });
  assert.match(await desktop.run(() => document.querySelector('.toast')?.textContent || ''), /(?:Already in|Added to) today’s Brief: “/);
  await desktop.click(pinButton);
  await desktop.until(() => document.querySelector('.detail-col .commands [data-action="pin"][aria-pressed="true"]'));
  const pinnedFeedId = await desktop.run((selector) => document.querySelector(selector).dataset.id, pinButton);
  await desktop.click('.feed-saved');
  await desktop.until(() => document.querySelector('.feed-saved[aria-pressed="true"]'));
  await desktop.click('.item-card .item');
  const savedMax = await desktop.run(() => Math.max(0, ...[...document.querySelectorAll('.item-card .tray')].map((el) => el.querySelectorAll('.tray-btn').length)));
  assert.deepEqual(await desktop.run(() => [...document.querySelectorAll('.item-card .tray')[0].querySelectorAll('.tray-btn')].map(b => b.dataset.action)), ['more', 'less', 'mattered', 'later', 'done']);
  assert.ok(savedMax <= 5, `Saved row tray never exceeds 5 actions (got ${savedMax})`);
  assert.ok(await desktop.run(() => Boolean(document.querySelector('.item-card .row-more[data-menu="item"]'))), 'Saved row has "…" menu');
  assert.ok(await desktop.run(() => Boolean(document.querySelector('.detail-col .commands [data-action="pin"]'))), 'Saved reader has Pin button');

  // Calendar: open future event ("Collect the bike") -> Pin button, Add to today's Brief button, menu & keyboard P!
  await desktop.click('.menu [data-section="event"]');
  await desktop.until(() => [...document.querySelectorAll('.cal [data-action="open-entry"]')].some((el) => /Collect the bike|Swimming lesson|Kitchen plans/.test(el.textContent)));
  // An event of today that is already over has no Pin, so this depends on the clock: open each until one has it.
  let openedCalEvent = false;
  for (let n = 0; n < 3 && !openedCalEvent; n += 1) {
    const isOpen = await desktop.run((at) => {
      const btn = [...document.querySelectorAll('.cal [data-action="open-entry"]')].filter((el) => /Collect the bike|Swimming lesson|Kitchen plans/.test(el.textContent))[at];
      if (!btn) return false;
      btn.click();
      return true;
    }, n);
    if (!isOpen) break;
    await desktop.until(() => document.querySelector('.cal-card.is-entry'));
    openedCalEvent = await desktop.run(() => Boolean(document.querySelector('.cal-card footer [data-action="pin"]')));
  }
  assert.equal(openedCalEvent, true, 'Calendar event found and opened');
  const calFooterActs = await desktop.run(() => [...document.querySelectorAll('.cal-card footer [data-action]')].map((b) => b.dataset.action));
  assert.ok(calFooterActs.includes('pin'), `Calendar card has Pin (${calFooterActs})`);
  assert.ok(calFooterActs.includes('open-menu'), `Calendar card has item menu (${calFooterActs})`);
  await desktop.press('p');
  await desktop.until(() => /Pinned to Brief: “/.test(document.querySelector('.toast')?.textContent || ''));

  // Brief: verify pinned mark (dim ink), Today only pill (neutral sunk fill, tooltip), Pinned section icon (dim),
  // normal meta without learning explanations, and Unpin from Brief!
  await desktop.click('.menu [data-section="today"]');
  await desktop.until(() => document.querySelector('#part-pinned'));
  const briefCheck = await desktop.run(() => {
    const section = document.querySelector('#part-pinned')?.closest('.brief-part');
    const pinMark = section?.querySelector('.brief-pin-mark');
    const todayMark = document.querySelector('#part-added')?.closest('.brief-part')?.querySelector('.brief-today-mark');
    const sectionIcon = section?.querySelector('.part-icon-dim');
    const voiceColor = getComputedStyle(document.documentElement).getPropertyValue('--voice').trim();
    const dimRgb = (() => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--dim)';
      document.body.append(probe);
      const val = getComputedStyle(probe).color;
      probe.remove();
      return val;
    })();
    const voiceRgb = (() => {
      const probe = document.createElement('span');
      probe.style.color = voiceColor;
      document.body.append(probe);
      const val = getComputedStyle(probe).color;
      probe.remove();
      return val;
    })();
    const subs = [...(section?.querySelectorAll('.day-sub') || [])].map((el) => el.textContent.trim());
    return {
      hasPinMark: Boolean(pinMark),
      hasTodayMark: Boolean(todayMark),
      todayTitle: todayMark?.getAttribute('title') || '',
      hasUnpinBtn: Boolean(section?.querySelector('[data-action="pin"]')),
      pinMarkIsDim: pinMark ? getComputedStyle(pinMark).color === dimRgb && getComputedStyle(pinMark).color !== voiceRgb : false,
      sectionIconIsDim: sectionIcon ? getComputedStyle(sectionIcon).color === dimRgb && getComputedStyle(sectionIcon).color !== voiceRgb : false,
      todayIsDim: todayMark ? getComputedStyle(todayMark).color === dimRgb && getComputedStyle(todayMark).color !== voiceRgb : false,
      hasLearningWhyInPinned: subs.some((s) => /You pinned|You added/i.test(s)),
    };
  });
  assert.equal(briefCheck.hasPinMark, true, 'Brief shows pinned mark');
  assert.equal(briefCheck.hasTodayMark, true, 'Brief shows Today only mark on added item');
  assert.equal(briefCheck.todayTitle, 'Leaves your Brief tomorrow.');
  assert.equal(briefCheck.hasUnpinBtn, true, 'Brief rows have Pin/Unpin button');
  assert.equal(briefCheck.pinMarkIsDim, true, 'Brief pin mark uses dim ink, not violet');
  assert.equal(briefCheck.sectionIconIsDim, true, 'Pinned section icon uses dim ink, not violet');
  assert.equal(briefCheck.todayIsDim, true, 'Today only pill uses dim text, not violet');
  assert.equal(briefCheck.hasLearningWhyInPinned, false, 'Brief Pinned/Today-only rows show normal meta, not learning explanations');

  await desktop.click('[data-action="toggle-pins"]');
  await desktop.until(() => document.querySelector('.brief h1')?.textContent === 'Pinned');
  assert.ok(await desktop.run((id) => document.getElementById('item-' + id)?.querySelector('.brief-pin-mark') != null, pinnedFeedId));
  await desktop.click('[data-action="toggle-pins"]');
  await desktop.until(() => document.querySelector('#part-pinned'));

  // Unpin directly from Brief row button.
  await desktop.run(() => document.querySelector('.brief-part [data-action="pin"].is-on')?.click());
  await desktop.until(() => /Unpinned: “/.test(document.querySelector('.toast')?.textContent || ''));
  assert.deepEqual(desktop.problems, []);
  await desktop.close();

  // --- Mobile 390×844 (CDP mobile: true, dpr: 2) ---
  const mobile = await openServerPage(br, server, '/brief', { width: 390, height: 844, mobile: true, scale: 2 });
  await mobile.until(() => document.querySelector('.brief'));
  const mobMetrics = await mobile.run(() => ({ innerWidth: window.innerWidth, scrollWidth: document.documentElement.scrollWidth }));
  assert.equal(mobMetrics.innerWidth, 390, 'mobile innerWidth is 390');
  assert.ok(mobMetrics.scrollWidth <= 391, `no sideways overflow on Brief at 390 (scrollWidth=${mobMetrics.scrollWidth})`);

  // Open an item reader on 390 and check reader bar stays on one line & no overflow.
  await mobile.click('.tabs [data-section="mail"]');
  await mobile.until(() => document.querySelector('.item-card .item'));
  await mobile.click(firstMailRow);
  await mobile.until(() => document.querySelector('.detail-col .commands [data-action="pin"]'));
  const mobReader = await mobile.run(() => {
    const btns = [...document.querySelectorAll('.detail-col .commands button')].filter((b) => b.getClientRects().length);
    const tops = btns.map((b) => Math.round(b.getBoundingClientRect().top));
    return {
      innerWidth: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      hasPin: Boolean(document.querySelector('.detail-col .commands [data-action="pin"]')),
      hasAdd: Boolean(document.querySelector('.detail-col .commands [data-action="add-to-brief"]')),
      hasMenu: Boolean(document.querySelector('.detail-col .commands [data-menu="item"]')),
      oneLine: tops.length > 0 && Math.max(...tops) - Math.min(...tops) <= 4,
    };
  });
  assert.equal(mobReader.innerWidth, 390);
  assert.ok(mobReader.scrollWidth <= 391, `no sideways overflow on Mail reader at 390 (scrollWidth=${mobReader.scrollWidth})`);
  assert.equal(mobReader.hasPin, true);
  assert.equal(mobReader.hasAdd, false, 'Add stays out of mobile reader bar');
  assert.equal(mobReader.hasMenu, true);
  assert.equal(mobReader.oneLine, true, 'Mobile reader bar stays on one line at 390');

  // Reach Pin by Tab, activate it, then reach and use the item menu with the keyboard.
  await mobile.run(() => document.querySelector('.detail-col .commands [data-menu="item"]').focus());
  await mobile.press('Tab', { shift: true });
  assert.equal(await mobile.run((selector) => document.activeElement.matches(selector), pinButton), true);
  await mobile.press('Enter');
  await mobile.until(() => /Pinned to Brief: “/.test(document.querySelector('.toast')?.textContent || ''));
  await mobile.press('Tab');
  assert.equal(await mobile.run((selector) => document.activeElement.matches(selector), itemMenu), true);
  await mobile.press('Enter');
  await choose(mobile, 'Unpin');
  await mobile.until(() => /Unpinned: “/.test(document.querySelector('.toast')?.textContent || ''));
  await mobile.press('B', { shift: true });
  assert.match(await mobile.run(() => document.querySelector('.toast')?.textContent || ''), /Added to today’s Brief: “/);
  await mobile.press('B', { shift: true });
  assert.match(await mobile.run(() => document.querySelector('.toast')?.textContent || ''), /Removed from today’s Brief: “/);

  // Mobile 390 Feed: check item type filter fits, tray has <= 5 actions, and Done tile uses ink (not teal).
  await mobile.click('.back-pill');
  await mobile.click('.tabs [data-section="feed"]');
  await mobile.click('[data-action="feed-look"][data-look="list"]');
  await mobile.until(() => document.querySelector('.feed-type'));
  const typeBox = await mobile.run(() => {
    const select = document.querySelector('.feed-type');
    const { left, right, width } = select.getBoundingClientRect();
    select.value = 'reading';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return { left, right, width };
  });
  assert.ok(typeBox.width > 0 && typeBox.left >= 0 && typeBox.right <= 390, 'Item type fits at 390');
  await mobile.until(() => document.querySelector('.feed-type')?.value === 'reading' && document.querySelector('.story-chronological'));
  await mobile.click('.feed-saved');

  await mobile.click('.item-card .dots');
  await mobile.until(() => document.querySelector('.is-trayed .tray-btn'));
  const mobTrayCheck = await mobile.run(() => {
    const trays = [...document.querySelectorAll('.item-card .tray')];
    const maxActions = Math.max(0, ...trays.map((el) => el.querySelectorAll('.tray-btn').length));
    const openBtns = [...document.querySelectorAll('.is-trayed .tray-btn')];
    const acts = openBtns.map((b) => b.dataset.action);
    const widths = openBtns.map((b) => Math.round(b.getBoundingClientRect().width));
    const doneEl = document.querySelector('.is-trayed .tray-btn.is-done');
    const inkProbe = document.createElement('span');
    inkProbe.style.backgroundColor = 'var(--ink)';
    document.body.append(inkProbe);
    const inkBg = getComputedStyle(inkProbe).backgroundColor;
    inkProbe.remove();
    const doneBg = doneEl ? getComputedStyle(doneEl).backgroundColor : '';
    return { maxActions, acts, widths, doneIsInk: doneBg === inkBg };
  });
  assert.ok(mobTrayCheck.maxActions <= 5, `Every tray on mobile Feed has <= 5 actions (got ${mobTrayCheck.maxActions})`);
  assert.deepEqual(mobTrayCheck.acts, ['more', 'less', 'mattered', 'later', 'done']);
  assert.ok(mobTrayCheck.widths.every((w) => w >= 44), `Every mobile tray button is >= 44px wide (${mobTrayCheck.widths})`);
  assert.equal(mobTrayCheck.doneIsInk, true, 'Done tile uses solid ink, not teal');
  assert.deepEqual(mobile.problems, []);
});

// ---- 6. Opt-in CDP screenshots behind CAPTURE_PIN_SCREENSHOTS=1 ---------------------------------

const skipScreenshots = NO_BROWSER || process.env.CAPTURE_PIN_SCREENSHOTS !== '1';

test('opt-in screenshots: item menu, reader bar, and Brief with one pinned and one added item at 1280 and 390', { skip: skipScreenshots, timeout: 180_000 }, async (t) => {
  const sha = process.env.PIN_SCREENSHOT_SHA || execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  const outDir = process.env.PIN_SCREENSHOT_DIR
    || path.join(os.homedir(), 'AI', 'ops', 'projects', 'counterphase', 'browser-matrix-2026-12-16', `pin-${sha}`);
  await fs.mkdir(outDir, { recursive: true });

  const server = await openMatrixServer();
  const br = await openBrowser();
  t.after(async () => {
    await br.close();
    await server.close();
  });

  // Prepare one pinned mail and one added-for-today mail, plus leave a third mail neither pinned nor in Brief for menu & reader shots.
  const snapRes = await fetch(`${server.origin}${SERVER_API.items}`, {
    headers: { Origin: server.origin, 'X-Counterphase-Token': server.token, Accept: 'application/json' },
  });
  const snap = await snapRes.json();
  const mails = (snap.items || []).filter((i) => i.kind === 'mail' && !i.private);
  const readings = (snap.items || []).filter((i) => i.kind === 'reading' && !i.private);
  assert.ok(mails.length >= 2 && readings.length >= 1, 'synthetic items present for screenshots');

  const pinnedItem = mails[0];
  const addedItem = mails[1];
  const menuTarget = mails[2] || readings[0];

  await fetch(`${server.origin}${SERVER_API.state}`, {
    method: 'POST',
    headers: { Origin: server.origin, 'X-Counterphase-Token': server.token, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      changes: [
        { id: pinnedItem.id, pinned: true },
        { id: addedItem.id, briefDay: 'today' },
      ],
    }),
  });

  const saveShot = async (page, name) => {
    await new Promise((r) => setTimeout(r, 200));
    const { data } = await page.call('Page.captureScreenshot', { format: 'png' });
    await fs.writeFile(path.join(outDir, name), Buffer.from(data, 'base64'));
  };

  for (const [label, opts] of [
    ['1280', { width: 1280, height: 900, mobile: false, scale: 1 }],
    ['390', { width: 390, height: 844, mobile: true, scale: 2 }],
  ]) {
    // 1) Brief with one pinned and one added item
    const briefPage = await openServerPage(br, server, '/brief', opts);
    await briefPage.until(() => document.querySelector('.brief-pin-mark') && document.querySelector('.brief-today-mark'));
    await briefPage.run(() => {
      const section = document.querySelector('#part-pinned')?.closest('.brief-part') || document.querySelector('#part-pinned');
      section?.scrollIntoView({ block: 'start', behavior: 'instant' });
    });
    assert.equal(await briefPage.run(() => window.innerWidth), opts.width, `Brief innerWidth === ${opts.width}`);
    await saveShot(briefPage, `brief-${label}.png`);
    await briefPage.close();

    // 2) Reader bar on an item not in the Brief (shows Pin + Add to today's Brief)
    const targetRoute = menuTarget.kind === 'mail' ? `/mail?item=${encodeURIComponent(menuTarget.id)}` : `/feed?item=${encodeURIComponent(menuTarget.id)}`;
    const readerPage = await openServerPage(br, server, targetRoute, opts);
    if (opts.mobile) {
      await readerPage.until(() => document.querySelector('.detail-col .commands [data-action="pin"]') || document.querySelector('.item-card .item'));
      await readerPage.run((id) => {
        if (document.querySelector('.detail-col .commands [data-action="pin"]')) return;
        const el = document.querySelector(`.item-card[data-id="${CSS.escape(id)}"] .item`) || document.querySelector('.item-card .item');
        el?.click();
      }, menuTarget.id);
    }
    await readerPage.until(() => document.querySelector('.detail-col .commands [data-action="pin"]'));
    assert.equal(await readerPage.run(() => window.innerWidth), opts.width, `Reader innerWidth === ${opts.width}`);
    await saveShot(readerPage, `reader-${label}.png`);

    // 3) Item menu open showing Pin to Brief and Add to today’s Brief
    await readerPage.click('.detail-col .commands [data-menu="item"]');
    await readerPage.until(() => /Pin to Brief/.test(document.querySelector('.pop[role="menu"]')?.textContent || ''));
    assert.equal(await readerPage.run(() => window.innerWidth), opts.width, `Menu innerWidth === ${opts.width}`);
    await saveShot(readerPage, `menu-${label}.png`);
    await readerPage.close();

    // 4) At 390: feed type selector unclipped (feed-types-390.png) + feed row tray open with 5 buttons (feed-tray-390.png)
    if (opts.mobile) {
      const feedPage = await openServerPage(br, server, '/feed/read', opts);
      await feedPage.click('[data-action="feed-look"][data-look="list"]');
      await feedPage.until(() => document.querySelector('.feed-type'));
      assert.equal(await feedPage.run(() => window.innerWidth), 390, 'Feed types innerWidth === 390');
      await saveShot(feedPage, 'feed-types-390.png');
      await feedPage.click('.feed-saved');
      await feedPage.click('.item-card .dots');
      await feedPage.until(() => document.querySelector('.is-trayed .tray-btn'));
      const trayCount = await feedPage.run(() => document.querySelectorAll('.is-trayed .tray-btn').length);
      assert.ok(trayCount <= 5, `Open feed tray at 390 has <= 5 actions (got ${trayCount})`);
      await saveShot(feedPage, 'feed-tray-390.png');
      await feedPage.close();
    } else if (readings[0]) {
      // At 1280x800: article reader bar staying on one line with icon-only Pin (even with Ask + This mattered + Original)
      const artPage = await openServerPage(br, server, `/feed?item=${encodeURIComponent(readings[0].id)}`, { width: 1280, height: 800, mobile: false, scale: 1 });
      await artPage.until(() => document.querySelector('.detail-col .commands [data-action="pin"]'));
      assert.equal(await artPage.run(() => window.innerWidth), 1280, 'Article reader innerWidth === 1280');
      const artRows = await artPage.run(() => {
        const items = [...document.querySelectorAll('.detail-col .commands .btn')].filter((b) => b.getClientRects().length);
        const tops = items.map((b) => Math.round(b.getBoundingClientRect().top));
        return Math.max(...tops) - Math.min(...tops);
      });
      assert.ok(artRows <= 4, `Article reader bar stays on one line at 1280x800 (delta=${artRows})`);
      await saveShot(artPage, 'article-reader-1280.png');
      await artPage.close();
    }
  }
});
