/** The Brief: what needs the person, what is on the page, and opening something in its own place. Invented data only. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { createServerAdapter, SERVER_API } from '../src/adapter/serverAdapter.js';
import { activityJobs } from '../src/design/production.js';
import { profileRecovery } from '../src/frame/profile.js';
import { renderAppHtml } from '../src/frame/app.js';
import { handleKeydown } from '../src/frame/keyboard.js';
import { editionName, orderWaiting, renderBoardBrief, renderBrief } from '../src/places/brief/views.js';
import { createStore } from '../src/state/store.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectNeeds } from '../server/needs.mjs';
import { findNeeds } from '../server/modules/brief/needs.mjs';
import { openDemo } from './page-helpers.mjs';
import { boardActions } from '../src/places/brief/boardActions.js';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const NOW = Date.now();
const item = (id, more = {}) => ({
  id, kind: 'reading', title: `Title ${id}`, gist: '', body: 'Text', author: 'Someone', sourceLabel: `Site ${id}`, avatarInitials: 'SO', avatarTone: 'teal', timestampLabel: 'Now',
  status: 'active', priority: 'normal', saved: false, pinned: false, read: false, sortOrder: Number(id.slice(1)) || 0, chips: [], ...more,
});
const event = (id, minutes, more = {}) => item(id, { kind: 'event', extra: { startsAt: NOW + minutes * MINUTE, endsAt: NOW + (minutes + 30) * MINUTE, allDay: false, place: 'Room 2' }, ...more });

async function openPage({ items, needs = [], mail = null, work = null, brief = null, ai = {}, checks = [], refreshing = false, answer = () => null }) {
  const asked = [];
  const picks = items.filter(({ kind }) => kind === 'reading').map(({ id }) => id).slice(0, 15);
  const server = { needs, items, revision: 1, ai };
  const fetchFn = async (path, { body } = {}) => {
    if (path !== SERVER_API.items) asked.push([path, JSON.parse(body)]);
    return new Response(JSON.stringify(path === SERVER_API.items
      ? { format: 'counterphase-server-snapshot-1', revision: `r${server.revision += 1}`, greeting: 'Good morning', briefDateLabel: 'Monday', atAGlance: 'Plain.', refreshing, checks, needs: server.needs, items: server.items,
        modules: { mail, work, brief, ai: { state: 'ready', mode: 'background', label: 'AI', message: '', frontPage: { id: 'p', preparing: false, top: picks.slice(0, 3), more: picks.slice(3), newCount: 0 }, ...server.ai } } }
      : answer(path, body ? JSON.parse(body) : {}) ?? { ok: true }));
  };
  const store = createStore(createServerAdapter({ token: 't', fetchFn }), { themeStorage: null, interestStorage: null, customizationStorage: null, proposalSessionStorage: null });
  await store.init();
  const html = () => renderAppHtml(store.getState());
  const main = () => html().split('data-part="reader"')[0];
  return { store, server, asked, html, main, state: () => store.getState(), titles: () => [...main().matchAll(/class="item-title">([^<]*)/g)].map(([, title]) => title) };
}
const many = (count) => Array.from({ length: count }, (_, n) => item(`i${n}`));

test('"Needs you" has the lines of every feature: due reminders first, and nothing that this reader may not see', () => {
  const door = { name: 'person', getItem: (id) => (id === 'hidden' ? null : {}) };
  const lines = [
    { id: 'e', kind: 'event', title: 'Starts soon', item: 'a' },
    { id: 'm', kind: 'mail', title: 'Asks something', item: 'hidden' },
    { id: 'm2', kind: 'mail', title: 'Asks something else', item: 'b' },
    { id: 'later', kind: 'reminder', title: 'Tomorrow', dueAt: NOW + DAY },
    { id: 'due', kind: 'reminder', title: 'Pay', dueAt: NOW - DAY, actions: [{ label: 'Done', path: '/api/one/done', body: {} }] },
    { id: 'over', kind: 'event', title: 'Was earlier', until: NOW - 1 },
    { id: 'foreign', kind: 'reminder', title: 'x', actions: [{ label: 'Done', path: '/api/two/done', body: {} }] },
    { id: 'nothing', kind: 'mail', title: ' ' },
  ];
  const started = [{ id: 'one', running: { needs: () => lines } }, { id: 'broken', running: { needs: () => { throw new Error('x'); } } }, { id: 'quiet', running: {} }];
  const ids = (about) => collectNeeds(started, { door, items: [], checks: [], at: NOW, ...about }).map(({ id }) => id);
  assert.deepEqual(ids(), ['due', 'later', 'm2', 'e']);
  assert.deepEqual(ids({ door: { ...door, name: 'agents' } }), ['m2', 'e'], 'a reminder is for the person alone');
});

test('an event that starts within the hour needs the person, and a source only when it will not come back by itself', () => {
  const items = [event('i1', 30), event('i2', 90), event('i3', -5), event('i4', -20), event('i5', 20, { status: 'done' }), event('i6', 10, { extra: { startsAt: NOW, allDay: true } })];
  const check = (id, days) => ({ id, title: id, type: 'feed', state: 'failed', checkedAt: NOW, succeededAt: NOW - days * DAY });
  const lines = findNeeds({ door: /** @type {any} */ ({}), items, checks: /** @type {any} */ ([check('Away', 2), check('Lost', 9), { ...check('Account', 9), type: 'mail' }]), at: NOW });
  assert.deepEqual(lines.map(({ id }) => id), ['event:i3', 'event:i1', 'source:Lost']);
  assert.match(lines[2].title, /Lost has stopped working/);
});

test('a line can be done from the Brief, through the feature that sent it', async () => {
  const actions = [{ label: 'Done', icon: 'check', path: '/api/reminders/done', body: { id: 7 } }, { label: 'Tomorrow', path: '/api/reminders/move', body: { id: 7 } }];
  const page = await openPage({ items: many(1), needs: [{ id: 'r7', kind: 'reminder', title: 'Pay <b>', detail: 'Was due on Friday', dueAt: NOW - DAY, actions }] });
  assert.match(page.main(), /Pay &lt;b&gt;[\s\S]*data-action="do-need" data-id="r7" data-at="1">Tomorrow/);
  page.server.needs = [];
  page.asked.length = 0;
  await page.store.doNeed('r7', 0);
  assert.deepEqual(page.asked, [['/api/reminders/done', { id: 7 }]]);
  assert.doesNotMatch(page.main(), /Needs you/);
});

test('something opens in its own place, with the Brief one step back', async () => {
  const page = await openPage({ items: many(5) });
  page.store.openInPlace('i3');
  assert.deepEqual([page.state().section, page.state().selectedId, page.state().fromBrief], ['feed', 'i3', 'i3']);
  // Test 7, B7: the way back is labelled, not an icon alone.
  assert.match(page.html(), /<button[^>]+data-action="back-to-brief"[^>]*>(?:(?!<\/button>)[\s\S])*<span>Back to Brief<\/span><\/button>/);
  handleKeydown({ key: 'Escape', target: { tagName: 'BODY' }, preventDefault() {} }, page.store, {});
  assert.deepEqual([page.state().section, page.state().backAt], ['today', 'i3']);
  handleKeydown({ key: 'Enter', target: { tagName: 'BODY' }, preventDefault() {} }, page.store, {});
  assert.equal(page.state().section, 'feed', 'Enter opens it too');
  page.store.setSection('saved');
  assert.equal(page.state().fromBrief, null, 'someone who went on does not come from the Brief any more');
});

test('the Today part header links to Calendar and opens it', async () => {
  const ev = event('ev1', 2);
  ev.extra = { startsAt: NOW - MINUTE, endsAt: NOW + 30 * MINUTE, allDay: false };
  const page = await openPage({ items: [ev] });
  const html = page.main();
  // Test 8: the Today heading carries "Agenda ›" at its right.
  assert.match(html, /id="part-today"[\s\S]*?data-action="nav" data-section="event">Agenda/);
  page.store.setSection('event');
  assert.equal(page.state().section, 'event');
});

test('when no edition can be written the lead slot keeps one calm line, and says nothing before a model is on', async () => {
  const items = [item('i1', { title: 'Marsh Archive opens', gist: 'Marsh Archive opens on Friday.', excerpt: 'Marsh Archive opens on Friday.' })];
  const board = async (edition) => renderBoardBrief((await openPage({ items, brief: { edition: { slots: [], ...edition } } })).state());
  const off = await board({ state: 'off' });
  assert.doesNotMatch(off, /bd-status|bl-note|Intelligence|limit|Turn on/);
  const paused = await board({ state: 'paused', failure: 'allowance', canRetry: true });
  assert.equal((paused.match(/class="bd-status"/g) || []).length, 1);
  assert.match(paused, /class="bd-status" role="status"><span[^>]*>Today’s AI limit is used up, so this edition wasn’t written\.<\/span><button[^>]*data-action="brief-edition-retry">Try again<\/button><\/div>/);
  // With an earlier edition to show, the line takes the lead's by-line: no extra line, so no row moves.
  const earlier = await board({ state: 'unavailable', slot: NOW - 60 * MINUTE, at: NOW - 60 * MINUTE, writer: 'Claude', paragraphs: [{ section: 'news', text: 'Marsh Archive opens on Friday.', ids: ['i1'] }] });
  assert.doesNotMatch(earlier, /class="bd-status"/);
  assert.match(earlier, /class="bl-note" role="status"><span[^>]*>Couldn’t update your Brief\.<\/span><button[^>]*>Details<\/button><\/span>/);
  assert.match(earlier, /data-above="208"/, 'the lead and Getting started only, no status line');
});

test('of three events under way, one is marked Now: the one that began last; the others show when they began', async () => {
  const running = (id, began) => event(id, 0, { title: `Title ${id}`, extra: { startsAt: NOW - began * MINUTE, endsAt: NOW + 40 * MINUTE, allDay: false } });
  const page = await openPage({ items: [running('e1', 50), running('e2', 10), running('e3', 30), event('e4', 90)] });
  const html = renderBoardBrief(page.state());
  const marked = [...html.matchAll(/<li class="be now[^"]*"><span class="be-t">([^<]*)<\/span>[\s\S]*?<b>([^<]*)<\/b>/g)].map(([, time, title]) => `${time} ${title}`);
  assert.deepEqual(marked, ['Now Title e2']);
  assert.equal((html.match(/class="be-t">Now</g) || []).length, 1);
  // Two columns keep the current event and the next two; the ones begun earlier wait for the wide layout.
  assert.match(html, /<li class="be wide-only"><span class="be-t">\d\d:\d\d<\/span>[\s\S]*?<b>Title e1<\/b>/);
});

test('a story the lead already covers does not also take Worth opening rows while other top items wait', async () => {
  // Test 8.1 (CTO's run): the lead told the Starship story and Worth opening showed SpaceX again, four times.
  const top = (id, rank, more = {}) => item(id, { title: `Story ${id}`, score: 90 - rank, feedPlace: { place: 'pick', rank }, ...more });
  const items = [
    top('s1', 0, { title: 'Starship flies again', storyCopies: [{ id: 's2', source: 'Ars' }, { id: 's3', source: 'Verge' }] }),
    top('s2', 1, { title: 'Is Starship finally operational', storyLead: 's1' }),
    top('s3', 2, { title: 'SpaceX catches the booster', storyLead: 's1' }),
    top('m1', 3, { title: 'Radio images twenty times sharper' }),
    top('m2', 4, { title: 'A survey of the oldest stars' }),
  ];
  const slot = NOW - 20 * MINUTE;
  const lead = (ids) => ({ edition: { state: 'ready', slot, at: slot, slots: [slot], paragraphs: [{ section: 'news', text: 'Starship flew again and the booster was caught.', ids }] } });
  const picksOf = (html) => [...(html.split('aria-labelledby="part-picks"')[1]?.split('</section>')[0] || '').matchAll(/class="br[^"]*" data-key="br-([^"]+)"/g)].map(([, id]) => id);
  const cited = await openPage({ items, brief: lead(['s2']) });
  assert.deepEqual(picksOf(renderBoardBrief(cited.state())).slice(0, 2), ['m1', 'm2'], 'the other top items first');
  assert.deepEqual(picksOf(renderBoardBrief(cited.state())).slice(2), ['s1', 's2', 's3'], 'the covered story only after them');
  const uncited = await openPage({ items, brief: lead(['m1']) });
  assert.deepEqual(picksOf(renderBoardBrief(uncited.state())).slice(0, 3), ['s1', 's2', 's3'], 'not covered: the Feed\'s order');
});

test('a live page through newest-first sorting: Worth opening is the Feed\'s best by its rank, never what sorting put low, rows do not move, and the picks are refreshed once when sorting is done', async () => {
  const at = (minutes) => NOW - minutes * MINUTE;
  // The newest arrive first and are the first page, chosen before anything was sorted.
  const newest = ['n1', 'n2', 'n3'].map((id, n) => item(id, { title: `Newest ${id}`, publishedAt: at(n), feedPlace: { place: 'pick', rank: n, provisional: true } }));
  const older = ['o1', 'o2', 'o3', 'o4'].map((id, n) => item(id, { title: `Space ${id}`, publishedAt: at(300 + n * 60), feedPlace: { place: 'waiting', rank: 100 + n } }));
  const job = (state) => ({ sortingJobs: { feed: { state, sorted: 0, total: 7 } } });
  const page = await openPage({ items: [...newest, ...older], ai: { frontPage: { id: 'p1', preparing: false, top: ['n1', 'n2', 'n3'], more: [], newCount: 0 }, ...job('working') } });
  const picks = () => {
    const html = renderBoardBrief(page.state());
    return [...(html.split('aria-labelledby="part-picks"')[1]?.split('</section>')[0] || '').matchAll(/class="br[^"]*" data-key="br-([^"]+)"/g)].map(([, id]) => id);
  };
  const sync = async (items, ai) => { page.server.items = items; Object.assign(page.server.ai, ai); await page.store.syncServer({ force: true }); };
  assert.deepEqual(picks().slice(0, 3), ['n1', 'n2', 'n3'], 'before anything is sorted the newest stand in');

  // Sorting, newest first: the newest score low (the person asked for less of them), the older ones high. The server
  // makes a new front page, which this open page does not take.
  const low = (one, rank) => ({ ...one, score: 8, why: 'Sport; the reader wants less sport', feedPlace: { place: 'lower', rank } });
  const high = (one, rank, place = 'pick') => ({ ...one, score: 80 - rank, feedPlace: { place, rank } });
  await sync([low(newest[0], 50), low(newest[1], 51), low(newest[2], 52), high(older[0], 1, 'lead'), high(older[1], 2), high(older[2], 3), older[3]],
    { frontPage: { id: 'p2', preparing: false, top: ['o1', 'o2', 'o3'], more: [], newCount: 3 }, ...job('working') });
  assert.deepEqual(picks().slice(0, 3), ['o1', 'o2', 'o3'], 'the Feed\'s best, by its rank');
  assert.ok(!picks().some((id) => id.startsWith('n')), 'nothing sorting put low while better items wait');

  // The rows are on the screen. A later arrival ranks first: it takes a free place at the end, and the rows shown do not move.
  page.store.setBriefSight(() => ({ rows: picks(), tiles: [] }));
  await sync([low(newest[0], 50), low(newest[1], 51), low(newest[2], 52), high(older[0], 1, 'lead'), high(older[1], 2), high(older[2], 3), high(older[3], 0, 'lead')],
    { ...job('working') });
  assert.deepEqual(picks().slice(0, 4), ['o1', 'o2', 'o3', 'o4']);

  // Sorting is done: once, the picks are put in the Feed's order.
  await sync(page.server.items, job('done'));
  assert.deepEqual(picks().slice(0, 4), ['o4', 'o1', 'o2', 'o3']);
  // And then held again.
  await sync(page.server.items.map((one) => (one.id === 'o3' ? { ...one, feedPlace: { place: 'lead', rank: -1 } } : one)), job('done'));
  assert.deepEqual(picks().slice(0, 4), ['o4', 'o1', 'o2', 'o3']);
});

test('an edition is named by its slot only when it was written that day, otherwise by when it was written', () => {
  const at = (h, m, day = 22) => new Date(2026, 11, day, h, m).getTime();
  assert.equal(editionName({ slot: at(12, 30), at: at(12, 34) }), '12:30 edition');
  assert.equal(editionName({ slot: at(18, 0, 21), at: at(0, 46) }), '00:46 edition', 'written after midnight for the evening slot');
  assert.equal(editionName({ slot: at(18, 0), at: at(17, 50) }), '17:50 edition', 'never a slot later than it was written');
  assert.equal(editionName({}), 'Latest edition');
});

test('Waiting for you puts the mails the lead names first, then by deadline, then the newest, and adds a named mail that was left out', async () => {
  const mail = (id, hoursAgo, more = {}) => item(id, { kind: 'mail', publishedAt: NOW - hoursAgo * 60 * MINUTE, mail: { box: 'inbox', ...more } });
  const due = (hours) => ({ sourceDeadline: { at: NOW + hours * 60 * MINUTE, passage: 'by then' } });
  const lunch = mail('m1', 1), lunch2 = mail('m2', 2), dentist = mail('m3', 20, due(10)), rehearsal = mail('m4', 5, due(30));
  const byId = new Map([lunch, lunch2, dentist, rehearsal].map((one) => [one.id, one]));
  // Without a lead: soonest deadline first, then the newest.
  assert.deepEqual(orderWaiting([lunch, lunch2, dentist, rehearsal], [], byId, NOW).map(({ id }) => id), ['m3', 'm4', 'm1', 'm2']);
  // The lead names the rehearsal: it comes first, whatever its deadline.
  assert.deepEqual(orderWaiting([lunch, lunch2, dentist, rehearsal], ['m4'], byId, NOW).map(({ id }) => id), ['m4', 'm3', 'm1', 'm2']);
  // A named mail that the rows had left out is added; one already archived is not.
  const archived = mail('m5', 3, { box: 'archive' });
  byId.set('m5', archived);
  assert.deepEqual(orderWaiting([lunch, lunch2], ['m3', 'm5'], byId, NOW).map(({ id }) => id), ['m3', 'm1', 'm2']);
  // A mail that arrives takes its place; the others keep their order.
  const arrived = mail('m6', 0);
  assert.deepEqual(orderWaiting([lunch, lunch2, arrived], [], byId, NOW).map(({ id }) => id), ['m6', 'm1', 'm2']);

  // On the board, the mail the edition names is a row in Waiting for you.
  const slot = new Date(NOW).setHours(new Date(NOW).getHours(), 0, 0, 0);
  const page = await openPage({
    items: [dentist, item('i1')],
    brief: { edition: { state: 'ready', slot, at: slot, slots: [slot], paragraphs: [{ section: 'mail', text: 'Title m3 asks you to confirm by noon.', ids: ['m3'] }] } },
  });
  const html = renderBoardBrief(page.state());
  const waiting = html.split('aria-labelledby="part-needs"')[1]?.split('</section>')[0] || '';
  assert.match(waiting, /data-key="br-m3"/);
});

test('Waiting orders an unranked 5 pm tomorrow request before one due Sunday', () => {
  const tuesday = new Date(2026, 11, 22, 9).getTime();
  const cora = item('cora', { kind: 'mail', publishedAt: tuesday - 3 * MINUTE,
    gist: 'Please choose by 5 pm tomorrow so I can book it.', body: '' });
  const jonah = item('jonah', { kind: 'mail', publishedAt: tuesday - MINUTE,
    body: 'Could you tell me which day the bins go out before Sunday?' });
  const quote = item('quote', { kind: 'mail', publishedAt: tuesday,
    body: 'Thanks for the earlier note.\n> Please confirm by today at 10 am.' });
  const duringWednesday = new Date(2026, 11, 23, 11).getTime();
  assert.deepEqual(orderWaiting([jonah, quote, cora], [], undefined, duringWednesday).map(row => row.id), ['cora', 'jonah', 'quote']);
  const afterCora = new Date(2026, 11, 23, 18).getTime();
  assert.equal(orderWaiting([jonah, cora], [], undefined, afterCora)[0].id, 'jonah', 'tomorrow was relative to the mail, not to when the reader opens Brief');
});

// The tester's mail set (run 2), in short: sixteen near-identical parcel notices from one sender, people who wait for an
// answer, two with a deadline, and the Feed's top. Every mail that asks something is a line in Needs.
const testerMail = () => {
  const mail = (id, title, author, hoursAgo, more = {}) => item(id, { kind: 'mail', title, author, publishedAt: NOW - hoursAgo * 60 * MINUTE, mail: { box: 'inbox', group: 'reply', conversation: `c-${id}`, account: 'mail:home', ...more.mail }, ...more, ...(more.mail ? { mail: { box: 'inbox', group: 'reply', conversation: `c-${id}`, account: 'mail:home', ...more.mail } } : {}) });
  const due = (hours) => ({ mail: { sourceDeadline: { at: NOW + hours * 60 * MINUTE, passage: 'by then' } } });
  const places = ['Moss Lane', 'Bramble Studio', 'Kingfisher Wharf', 'Wren House', 'Hawthorn Mill', 'Aster Library', 'Pine Court', 'Fern Yard', 'Elm Row', 'Oak Gate', 'Ash Mews', 'Birch Hall', 'Cedar Way', 'Holly Close', 'Ivy Lane', 'Juniper Rise'];
  const parcels = places.map((place, n) => mail(`p${n}`, `Parcel needs a delivery choice – ${place}`, 'Nook Parcels <parcels@nook.example>', 1 + n / 10));
  const people = [
    mail('g1', 'Please confirm your check-up on Thursday', 'Greenway Dental <desk@greenway.example>', 30, due(20)),
    mail('o1', 'Your oak worktop arrives today', 'Oakline <orders@oakline.example>', 6, due(8)),
    mail('j1', 'The flat keys', 'Jonah Reed <jonah@reed.example>', 3),
    mail('t1', 'Dinner on Saturday?', 'Tari Moss <tari@moss.example>', 2),
    mail('n1', 'Photos from the weekend', 'Ines Lark <ines@lark.example>', 4),
  ];
  const feed = ['f1', 'f2', 'f3', 'f4'].map((id) => item(id, { title: `Story ${id}` }));
  const all = [...parcels, ...people, ...feed];
  const needs = [...parcels, ...people].map(({ id, title }) => ({ id: `mail:${id}`, kind: 'mail', item: id, title, detail: 'Answer.' }));
  return { all, needs, parcels, people };
};
const section = (html, id) => html.split(`aria-labelledby="${id}"`)[1]?.split('</section>')[0] || '';
const rowIds = (html) => [...html.matchAll(/<li class="br[^"]*" data-key="br-([^"]+)"([^>]*)>/g)].map(([, id, rest]) => ({ id, n: Number(rest.match(/data-n="(\d+)"/)?.[1] || 0) }));

test('mail is never a card on the board: repeated parcel notices are one row with a count, and the rest is "N more in Mail"', async () => {
  const { all, needs } = testerMail();
  // An earlier message in Tari's conversation, also asking: the conversation is one row, its newest message.
  const earlier = item('t0', { kind: 'mail', title: 'Dinner?', author: 'Tari Moss <tari@moss.example>', publishedAt: NOW - 50 * 60 * MINUTE, mail: { box: 'inbox', group: 'reply', conversation: 'c-t1', account: 'mail:home' } });
  const page = await openPage({ items: [...all, earlier], needs: [...needs, { id: 'mail:t0', kind: 'mail', item: 't0', title: 'Dinner?', detail: 'Answer.' }] });
  const html = renderBoardBrief(page.state());
  const waiting = section(html, 'part-needs');
  assert.ok(!rowIds(waiting).some(({ id }) => id === 't0'), 'one row for each conversation');
  assert.match(waiting, /data-at="\d+">\d+ of 6</, 'six rows wait: five people and one row for the parcels');
  assert.doesNotMatch(html, /bd-other|item-card/, 'no old-style card anywhere on the board');
  const rows = rowIds(waiting);
  // The sixteen notices are one row that says how many there are.
  assert.equal(rows.filter(({ id }) => /^p\d+$/.test(id)).length <= 1, true);
  assert.equal(new Set(rows.map(({ id }) => id)).size, rows.length);
  if (rows.some(({ id }) => /^p\d+$/.test(id))) assert.match(waiting, /16 similar/);
  // Six rows need the person (five people and one parcel row); what the window has no room for is one line to Mail.
  assert.match(waiting, /\d+ more in Mail/);
  // Worth opening keeps its rows at the smallest window.
  assert.ok(rowIds(section(html, 'part-picks')).some(({ n }) => n === 0), 'Worth opening has a row at rest');
});

test('Waiting for you agrees with each edition the lead writes, and an action refills it without reshuffling', async () => {
  const { all, needs } = testerMail();
  const slot1 = NOW - 40 * MINUTE, slot2 = NOW - 20 * MINUTE;
  const first = { state: 'ready', slot: slot1, at: slot1, slots: [slot1], paragraphs: [
    { section: 'mail', text: 'Greenway asks you to confirm by noon tomorrow, the most urgent.', ids: ['g1'] },
    { section: 'mail', text: 'Tari asks about Saturday, and the worktop arrives today.', ids: ['t1', 'o1'] },
    { section: 'mail', text: 'Jonah asks about the keys.', ids: ['j1'] },
  ] };
  const page = await openPage({ items: all, needs, brief: { edition: first } });
  // The rows shown in a 900-high window, as the page's own rules decide: the rows' box there is the window less the
  // bar, the header band and the page's padding (202) and a lead of three lines (148).
  const visible = (html) => {
    const at = new Map([...html.matchAll(/@container rows \(min-height: (\d+)px\)\{[^}]*\.br\[data-n="(\d+)"\]/g)].map(([, px, n]) => [Number(n), Number(px)]));
    return rowIds(section(html, 'part-needs')).filter(({ n }) => n === 0 || (at.get(n) ?? Infinity) <= 900 - 202 - 148).map(({ id }) => id);
  };
  const one = visible(renderBoardBrief(page.state()));
  assert.deepEqual(one.slice(0, 4), ['g1', 't1', 'o1', 'j1'], 'the first edition: the mails it names, in its order');
  const count = one.length;
  assert.ok(count >= 3, `at 900 Waiting for you has ${count} rows`);

  // A second edition is written: it names two other mails. They come first; the rest follow by deadline, so Greenway
  // and the worktop arriving today are not dropped.
  const second = { ...first, slot: slot2, at: slot2, slots: [slot1, slot2], history: [first], paragraphs: [
    { section: 'mail', text: 'Jonah asks about the keys.', ids: ['j1'] },
    { section: 'mail', text: 'Ines sent photos.', ids: ['n1'] },
  ] };
  page.server.items = all;
  const state = page.state();
  const html2 = renderBoardBrief({ ...state, server: { ...state.server, brief: { ...state.server.brief, edition: second } } });
  const two = visible(html2);
  assert.deepEqual(two.slice(0, 3), ['j1', 'n1', 'o1'], 'the mails it names, then the soonest deadline');
  assert.ok(two.length >= 3, `after the second edition Waiting for you has ${two.length} rows at 900`);
  assert.ok(rowIds(section(html2, 'part-needs')).some(({ id }) => id === 'g1'), 'Greenway is not dropped: it has its row in a taller window');

  // The person archives Greenway: its row goes, the others keep their order, and the next mail takes the free row.
  const done = state.items.map((one) => (one.id === 'g1' ? { ...one, status: 'done' } : one));
  const after = visible(renderBoardBrief({ ...state, items: done }));
  assert.equal(after.length, count, 'Waiting for you does not shrink after an action');
  assert.deepEqual(after.slice(0, count - 1), one.filter((id) => id !== 'g1').slice(0, count - 1));
  // Archived mail leaves the list altogether; a second action still refills.
  const gone = state.items.filter((one) => one.id !== 'g1' && one.id !== after[0]);
  const again = visible(renderBoardBrief({ ...state, items: gone }));
  assert.equal(again.length, count, 'and again after a second action');
  assert.deepEqual(again.slice(0, count - 2), after.slice(1, count - 1));
});

test('a mail leaves Waiting for you once the reply is sent, and comes back when a newer message arrives', async () => {
  const { all, needs } = testerMail();
  const page = await openPage({ items: all, needs });
  const state = page.state();
  const ids = (s) => rowIds(section(renderBoardBrief(s), 'part-needs')).map(({ id }) => id);
  const withDraft = (draft, items = state.items) => ({ ...state, items, mail: { ...state.mail, drafts: { d1: { draft: { id: 'd1', reply: { id: 't1' }, ...draft } } } } });
  assert.ok(ids(state).includes('t1'));
  // Within the undo window the reply can still be taken back: the row stays.
  assert.ok(ids(withDraft({ state: 'waiting', leftMs: 8000 })).includes('t1'));
  // Sent: the row goes, and the next mail takes its place.
  assert.ok(!ids(withDraft({ state: 'sent', sentAt: NOW })).includes('t1'));
  assert.ok(!ids(withDraft({ state: 'sending' })).includes('t1'));
  // Tari answers again, in the same conversation: the new message needs the person.
  const newer = item('t2', { kind: 'mail', title: 'Re: Dinner on Saturday?', author: 'Tari Moss <tari@moss.example>', publishedAt: NOW + MINUTE, mail: { box: 'inbox', group: 'reply', conversation: 'c-t1', account: 'mail:home' } });
  const items = [...state.items.filter((one) => one.id !== 't1'), newer];
  page.server.needs = needs;
  const back = withDraft({ state: 'sent', sentAt: NOW }, items);
  const withNeed = { ...back, page: back.page && { ...back.page, groups: { ...back.page.groups, needs: [...(back.page.groups?.needs || []), { id: 'mail:t2', kind: 'mail', item: 't2', title: newer.title }] } } };
  assert.ok(ids(withNeed).includes('t2'), 'the newer message is waiting again');
  // The server's own word counts too: a mail answered from another device is not waiting.
  assert.ok(!ids({ ...state, items: state.items.map((one) => (one.id === 't1' ? { ...one, mail: { ...one.mail, isAnswered: true } } : one)) }).includes('t1'));
});

test('a reply sent from the Brief leaves Waiting for you as soon as the send is confirmed, before the next mailbox check', async () => {
  const { all, needs } = testerMail();
  const draft = { id: 'd1', state: 'draft', version: 1, reply: { id: 't1' }, to: 'tari@moss.example', cc: '', bcc: '', subject: 'Re: Dinner on Saturday?', text: '', marks: [] };
  const page = await openPage({ items: all, needs, answer: (path, body) => {
    if (path.endsWith('/api/mail/draft')) return { draft };
    if (path.endsWith('/api/mail/draft/save')) return { draft: { ...draft, ...body, version: body.version + 1 } };
    if (path.endsWith('/api/mail/send')) return { draft: { ...draft, state: 'sent', sentAt: NOW, version: body.version } };
    return null;
  } });
  const ids = () => rowIds(section(renderBoardBrief(page.state()), 'part-needs')).map(({ id }) => id);
  assert.ok(ids().includes('t1'));
  page.store.openBriefRow('t1');
  await page.store.answerMail('t1');
  globalThis.CSS ??= { escape: (text) => text };
  // What is typed on the row is in the draft as it is typed (the composer's editor), and Send sends that.
  await page.store.typeInDraft('d1', 'text', 'Yes, Saturday still stands.', []);
  const root = { querySelector: () => null };
  await boardActions['brief-row-send']({ store: page.store, id: 't1', root });
  assert.ok(page.asked.some(([path]) => path.endsWith('/api/mail/send')), 'the reply was sent');
  assert.equal(page.state().mail.drafts.d1, undefined, 'the sent draft is put away');
  // The mailbox has not been checked again: t1 is not marked answered yet, and still the row is gone.
  assert.ok(!page.state().items.find((one) => one.id === 't1').mail?.isAnswered);
  assert.ok(!ids().includes('t1'), 'the answered mail is no longer waiting');
  // A newer message in the same conversation needs the person again.
  const newer = item('t2', { kind: 'mail', title: 'Re: Dinner on Saturday?', author: 'Tari Moss <tari@moss.example>', publishedAt: NOW + MINUTE, mail: { box: 'inbox', group: 'reply', conversation: 'c-t1', account: 'mail:home' } });
  const state = page.state();
  const back = { ...state, items: [...state.items.filter((one) => one.id !== 't1'), newer] };
  const withNeed = { ...back, page: back.page && { ...back.page, groups: { ...back.page.groups, needs: [...(back.page.groups?.needs || []), { id: 'mail:t2', kind: 'mail', item: 't2', title: newer.title }] } } };
  assert.ok(rowIds(section(renderBoardBrief(withNeed), 'part-needs')).some(({ id }) => id === 't2'), 'the newer message is waiting again');
});

test('back on the Brief after 30 minutes with a mail it names archived, the page asks once for a fresh edition', async (t) => {
  const { all, needs } = testerMail();
  const slot = NOW - 20 * MINUTE;
  const edition = { state: 'ready', slot, at: slot, cutoff: slot, slots: [slot], paragraphs: [{ section: 'mail', text: 'Jonah asks about the flat keys. Tari asks about Saturday.', ids: ['j1', 't1'] }] };
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const page = await openPage({ items: all, needs, brief: { edition } });
  // The store publishes a view after a change; the time away starts when the page shows something else.
  const go = async (section) => { page.store.setSection(section); await new Promise((resolve) => setTimeout(resolve, 0)); };
  const fresh = () => page.asked.filter(([path]) => path.endsWith('/api/brief/edition/fresh'));
  await go('today');
  await page.store.syncServer({ force: true });
  await go('mail');
  // Away for 40 minutes; meanwhile Jonah's mail is archived elsewhere. Nothing is asked while the person is away.
  t.mock.timers.tick(40 * MINUTE);
  page.server.items = all.map((one) => (one.id === 'j1' ? { ...one, status: 'done' } : one));
  await page.store.syncServer({ force: true });
  assert.deepEqual(fresh(), []);
  await go('today');
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(fresh().map(([, body]) => body), [{ reason: 'archived' }]);
  // Staying on the Brief, or a short visit elsewhere, asks no more.
  t.mock.timers.tick(5 * MINUTE);
  await go('mail');
  await go('today');
  await page.store.syncServer({ force: true });
  assert.equal(fresh().length, 1);
});

test('the board uses the height really there at 1440x900, 1280x800 and 1100x800: no scroll, and less than a row left empty', { skip: NO_BROWSER, timeout: 90_000 }, async (t) => {
  const { all, needs } = testerMail();
  const feed = Array.from({ length: 20 }, (_, n) => item(`f${10 + n}`, { title: `Story f${10 + n}` }));
  const slot = NOW - 20 * MINUTE;
  const edition = (paragraphs) => ({ state: 'ready', slot, at: slot, slots: [slot], paragraphs });
  const short = edition([{ section: 'mail', text: 'Greenway asks you to confirm by noon tomorrow.', ids: ['g1'] }]);
  // Waiting full: the lead names four mails, and fills its three lines at rest as a written lead does.
  const full = edition([
    { section: 'mail', text: 'Greenway asks you to confirm your check-up on Thursday by noon tomorrow. Tari asks whether Saturday dinner still stands.', ids: ['g1', 't1'] },
    { section: 'mail', text: 'The oak worktop from Oakline arrives today and someone has to sign for it. Jonah asks which day the bins go out.', ids: ['o1', 'j1'] },
  ]);
  const long = edition([
    { section: 'mail', text: 'Greenway asks you to confirm your check-up on Thursday by noon tomorrow, the most urgent thing today. Tari asks whether Saturday dinner still stands and would like to know by tonight.', ids: ['g1', 't1'] },
    { section: 'mail', text: 'The oak worktop from Oakline arrives today between two and six, and someone has to sign for it. Jonah asks which day the bins go out before Sunday.', ids: ['o1', 'j1'] },
    { section: 'news', text: 'Astronomers released radio images twenty times sharper than before, and a new survey maps the oldest stars in the galaxy in more detail than any before it.', ids: ['f10', 'f11'] },
  ]);
  const page = await openPage({ items: [...all, ...feed], needs, brief: { edition: short } });
  const dir = await mkdtemp(join(tmpdir(), 'cp-board-'));
  const styles = new URL('../styles.css', import.meta.url).href;
  const file = async (name, state) => {
    const path = join(dir, `${name}.html`);
    await writeFile(path, `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="${styles}"></head><body>${renderAppHtml(state)}</body></html>`);
    return `file://${path}`;
  };
  const state = page.state();
  const withLead = (record, more = {}) => ({ ...state, ...more, server: { ...state.server, brief: { ...state.server.brief, edition: record } } });
  const pages = {
    short: await file('short', withLead(short)), full: await file('full', withLead(full)), long: await file('long', withLead(long)), longer: await file('longer', withLead(long, { briefLonger: true })),
    'open-feed': await file('open-feed', withLead(short, { briefOpenId: 'f10' })), 'open-mail': await file('open-mail', withLead(short, { briefOpenId: 'g1' })),
  };
  const browser = await openBrowser();
  t.after(() => browser.close());
  const measure = () => {
    const vis = (el) => el && el.getClientRects().length && getComputedStyle(el).display !== 'none';
    const centre = document.querySelector('.bd-centre');
    const box = document.querySelector('.bd-rowsbox');
    const last = [...centre.querySelectorAll('.bd-sec')].filter(vis).at(-1);
    // An open row is one of its section's rows.
    const rows = (id) => [...document.querySelectorAll(`[aria-labelledby="${id}"] :is(.br, .bo)`)];
    return {
      // The board with Getting started under it, and the page's padding: what would make the page scroll at rest.
      scroll: Math.round(document.querySelector('.bd').getBoundingClientRect().bottom + 28 - innerHeight),
      overflow: Math.max(0, centre.getBoundingClientRect().bottom - innerHeight),
      // What is left empty in the rows' box under the last section.
      slack: Math.round(box.getBoundingClientRect().bottom - last.getBoundingClientRect().bottom),
      boxScroll: box.scrollHeight - box.clientHeight,
      top: Math.round(centre.getBoundingClientRect().top), centreH: Math.round(centre.getBoundingClientRect().height), cols: Math.round(document.querySelector('.bd-cols').getBoundingClientRect().bottom), bd: Math.round(document.querySelector('.bd').getBoundingClientRect().bottom), under: getComputedStyle(document.querySelector('.bd')).getPropertyValue('--bd-under'),
      waiting: rows('part-needs').filter(vis).length, waitingAll: rows('part-needs').length,
      worth: rows('part-picks').filter(vis).length, worthAll: rows('part-picks').length,
    };
  };
  // A row open in place is drawn, measured as the app does (what it adds to a row), and drawn again with that size.
  const opens = { 'open-feed': ['f10', withLead(short, { briefOpenId: 'f10' })], 'open-mail': ['g1', withLead(short, { briefOpenId: 'g1' })] };
  for (const [width, height] of [[1440, 900], [1280, 800], [1100, 800]]) {
    for (const [name, first] of Object.entries(pages)) {
      let url = first;
      if (opens[name]) {
        const [id, opened] = opens[name];
        const drawn = await browser.page(first, { width, height });
        const px = await drawn.until(() => document.querySelector('.bd .bo[data-open]') && document.fonts.status === 'loaded')
          .then(() => drawn.run(() => Math.ceil(document.querySelector('.bd .bo[data-open]').getBoundingClientRect().height) + 10 - 80));
        await drawn.close?.();
        url = await file(`${name}-${width}`, { ...opened, briefOpenSize: { id, px } });
      }
      const tab = await browser.page(url, { width, height });
      const m = await tab.until(() => document.querySelector('.bd-rowsbox') && document.fonts.status === 'loaded').then(() => tab.run(measure));
      const at = `${name} lead at ${width}x${height}: ${JSON.stringify(m)}`;
      assert.ok(m.scroll <= 0 && m.overflow <= 0, `no scroll, ${at}`);
      assert.ok(m.boxScroll <= 1, `nothing cut off, ${at}`);
      assert.ok(m.worth >= 1, `Worth opening has a row, ${at}`);
      // Test 8.1: with Waiting for you full and a short lead, Worth opening keeps two rows on a laptop's full screen.
      if (name === 'full' && width === 1440) assert.ok(m.worth >= 2 && m.waiting >= 3, `two rows to Worth opening, ${at}`);
      const more = m.waiting < Math.min(m.waitingAll, BOARD_MAX_WAITING) || m.worth < m.worthAll;
      if (more && name !== 'longer') assert.ok(m.slack < 80, `less than a row left empty, ${at}`);
      t.diagnostic(at);
      await tab.close?.();
    }
  }
});

const BOARD_MAX_WAITING = 4;

test('Listen & watch has a tile whenever the Feed has something to play, and Tracking takes the room it has, at the three sizes', { skip: NO_BROWSER, timeout: 90_000 }, async (t) => {
  const { all, needs } = testerMail();
  // As in the tester's run 3: the Feed's top is all articles; the episodes and videos stand further down the Feed.
  // One episode is in the top; the others stand further down.
  const top = [...Array.from({ length: 11 }, (_, n) => item(`f${10 + n}`, { title: `Story f${10 + n}`, feedPlace: { place: 'pick', rank: n } })),
    item('a0', { kind: 'podcast', media: { url: 'https://media.example/a0.mp3', mimeType: 'audio/mpeg' }, title: 'Images from the new telescope', sourceLabel: 'Global News Podcast', feedPlace: { place: 'pick', rank: 11 } })];
  const play = [
    item('v1', { kind: 'video', media: { url: 'https://media.example/v1.mp4', mimeType: 'video/mp4' }, title: 'Starship launch, the full stream', sourceLabel: 'Space Video', feedPlace: { place: 'more', rank: 20 } }),
    item('v2', { kind: 'video', media: { url: 'https://media.example/v2.mp4', mimeType: 'video/mp4' }, title: 'How the booster was caught', sourceLabel: 'Space Video', feedPlace: { place: 'more', rank: 24 } }),
    item('a1', { kind: 'podcast', media: { url: 'https://media.example/a1.mp3', mimeType: 'audio/mpeg' }, title: 'The week in science', sourceLabel: 'Science Weekly', feedPlace: { place: 'more', rank: 30 } }),
    item('v3', { kind: 'video', media: { url: 'https://media.example/v3.mp4', mimeType: 'video/mp4' }, title: 'Lowered by the person', lowered: true, feedPlace: { place: 'lower', rank: 2 } }),
  ];
  // Two things due today in Tracking: the worktop and the parcels that need a delivery choice.
  const record = (id, title, body, author) => item(id, { kind: 'mail', title, body, author, publishedAt: NOW - 60 * MINUTE, mail: { box: 'inbox', group: 'rest', kind: 'order', conversation: `c-${id}`, account: 'mail:office' } });
  const tracking = [
    record('k1', 'Out for delivery today: oak worktop', 'Your oak worktop is out for delivery today between 14:00 and 18:00. Someone must be home to sign for it.', 'Oakline Timber <deliveries@oakline.example>'),
    record('k2', 'Parcel needs a delivery choice - Foxmere Hall', 'The parcel did not fit in the box. Please pick a new delivery date in three days or it goes back.', 'Nook Parcels <parcels@nook.example>'),
  ];
  const slot = NOW - 20 * MINUTE;
  const brief = { edition: { state: 'ready', slot, at: slot, slots: [slot], paragraphs: [{ section: 'mail', text: 'Greenway asks you to confirm by noon tomorrow.', ids: ['g1'] }] } };
  const page = await openPage({ items: [...all.filter(({ kind }) => kind === 'mail'), ...top, ...play, ...tracking], needs, brief });
  const dir = await mkdtemp(join(tmpdir(), 'cp-media-'));
  const path = join(dir, 'board.html');
  await writeFile(path, `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="${new URL('../styles.css', import.meta.url).href}"></head><body>${renderAppHtml(page.state())}</body></html>`);
  const browser = await openBrowser();
  t.after(() => browser.close());
  for (const [width, height, least] of [[1440, 900, 2], [1280, 800, 1], [1100, 800, 1]]) {
    const tab = await browser.page(`file://${path}`, { width, height });
    const m = await tab.until(() => document.querySelector('.bd') && document.fonts.status === 'loaded').then(() => tab.run(() => {
      const vis = (el) => el && el.getClientRects().length && getComputedStyle(el).display !== 'none';
      const inside = (el) => { const side = el.closest('.bd-cols').getBoundingClientRect(); const r = el.getBoundingClientRect(); return r.bottom <= side.bottom + 1; };
      return {
        tiles: [...document.querySelectorAll('.bd .mt2')].filter((el) => vis(el) && inside(el)).map((el) => el.dataset.id),
        tracking: [...document.querySelectorAll('.bd .tk')].filter((el) => vis(el) && inside(el)).length,
        trackingAll: document.querySelectorAll('.bd .tk').length,
        scroll: Math.round(document.querySelector('.bd').getBoundingClientRect().bottom + 28 - innerHeight),
      };
    }));
    const at = `${width}x${height}: ${JSON.stringify(m)}`;
    t.diagnostic(at);
    assert.ok(m.tiles.length >= least, `Listen & watch has ${least} tile(s) or more, ${at}`);
    assert.ok(!m.tiles.includes('v3'), `never what the person lowered, ${at}`);
    assert.ok(m.trackingAll >= 2 && m.tracking === m.trackingAll, `Tracking shows its lines when there is room, ${at}`);
    assert.ok(m.scroll <= 0, `no scroll, ${at}`);
    await tab.close?.();
  }
});


test('with no calendar and nothing on today the board has no Today block and no empty day strip', async () => {
  const page = await openPage({ items: [item('i1'), item('i2')] });
  // As for a new person: the calendar feature has answered for today, and no calendar is connected.
  const state = page.state();
  const html = renderBoardBrief({ ...state, calendar: { ...state.calendar, calendars: [], loaded: { version: state.calendar.version, from: '2000-01-01', to: '2100-01-01', zone: Intl.DateTimeFormat().resolvedOptions().timeZone } } });
  assert.doesNotMatch(html, /part-today|bd-strip/);
  assert.match(html, /class="bd[^"]* no-today/);
});

const browser = { skip: NO_BROWSER, timeout: 60_000 };

for (const [size, width, height] of [['laptop', 1440, 720], ['phone', 390, 844]]) {
  test(`back in the Brief, the person is where they were, on a ${size}`, browser, async (t) => {
    const demo = await openDemo(t);
    const page = await demo.page('/brief', { width, height });
    const { id, scrollTop } = await page.run(() => {
      const row = [...document.querySelectorAll('.brief .item-card')].at(-1);
      row.scrollIntoView({ block: 'center' });
      const scrollTop = document.querySelector('.feed-col').scrollTop;
      row.querySelector('.open').click();
      return { id: row.dataset.id, scrollTop };
    });
    await page.until((openedId) => location.pathname === '/feed' && new URLSearchParams(location.search).get('item') === openedId, id);
    await page.run(() => [...document.querySelectorAll('.back-pill')].find((one) => one.getClientRects().length && one.textContent.includes('Brief')).click());
    await page.until(() => location.pathname === '/brief');
    assert.equal(await page.until(() => document.activeElement.closest('.item-card')?.dataset.id), id);
    await page.until(top => Math.abs(document.querySelector('.feed-col').scrollTop - top) <= 1, scrollTop);
    assert.deepEqual(page.problems.filter((one) => !one.includes('favicon')), []);
  });
}

test('Calm, Balanced and Show more are three different pages, and each says what it leaves out', async () => {
  const items = [...Array.from({ length: 6 }, (_, n) => event(`i${50 + n}`, 1 + n / 100)), ...many(12).map((one) => ({ ...one, why: 'You often read items about orchards.', whyLearnt: true, gist: 'What it is about.' }))];
  // All of them are still going on, also just before midnight.
  for (const one of items.slice(0, 6)) one.extra = { startsAt: NOW - MINUTE, endsAt: NOW + 30 * MINUTE, allDay: false };
  const needs = Array.from({ length: 5 }, (_, n) => ({ id: `r${n}`, kind: 'reminder', title: `Reminder ${n}`, dueAt: NOW - DAY, actions: [{ label: 'Done' }] }));
  const page = await openPage({ items, needs });
  const seen = (density) => {
    page.store.setDensity('brief', density);
    // "At a glance" gives a reason in every density.
    const html = renderBrief(page.state()).replace(/<section class="glance"[\s\S]*?<\/section>/, '')
      // A reason is one line that can be cut off, so its full words are also in its tooltip. Only the line itself counts.
      .replace(/(<span class="why" dir="auto") title="[^"]*"/g, '$1');
    const count = (what) => (html.match(what) || []).length;
    return { needs: count(/Reminder \d/g), today: count(/item-title">Title i5\d/g), picks: count(/item-title">Title i(?!5\d)\d+/g), why: count(/You often read items about orchards/g), gist: count(/What it is about/g), more: count(/data-action="show-whole"/g) };
  };
  const [calm, balanced, more] = ['calm', 'balanced', 'more'].map(seen);
  // The one-page Brief of Test 8 counts its rows from the window's height, not from the density: at most five events in
  // Today and five rows in Worth opening are drawn in Balanced and Show more. Minimal keeps two rows of Worth opening.
  for (const [density, expected] of [['calm', [5, 5, 2]], ['balanced', [5, 5, 5]], ['more', [5, 5, 5]]]) {
    page.store.setDensity('brief', density);
    const html = page.main();
    const count = pattern => (html.match(pattern) || []).length;
    assert.deepEqual([
      count(/Reminder \d/g),
      count(/data-action="select-item" data-id="i5\d"/g),
      count(/ data-feed-type="article"/g),
    ], expected, density);
  }
  assert.deepEqual([calm.needs, calm.today, calm.picks, calm.why, calm.gist], [3, 2, 3, 0, 0]);
  assert.deepEqual([balanced.needs, balanced.today, balanced.picks, balanced.why, balanced.gist], [4, 4, 5, 5, 0]);
  assert.deepEqual([more.needs, more.today, more.picks, more.why, more.gist], [5, 6, 12, 12, 12]);
  assert.deepEqual([calm.more, balanced.more, more.more], [3, 3, 0]);
});

test('Brief "From your feed" shows only feed items grouped Read/Watch/Listen, never mail; reply mail stays in Needs you and Feed hides mail', async () => {
  const feedItems = [
    item('f1', { kind: 'reading', title: 'Tidal turbines in winter', sourceLabel: 'Signal Weekly', author: 'Clara Osei' }),
    item('f2', { kind: 'video', title: 'Restoring 70mm film', media: { url: 'https://media.example/f2.mp4', mimeType: 'video/mp4' }, sourceLabel: 'Cinema Lab', author: 'Maya Lin' }),
    item('f3', { kind: 'podcast', title: 'Concert hall acoustics', media: { url: 'https://media.example/f3.mp3', mimeType: 'audio/mpeg' }, sourceLabel: 'Sound Bench', author: 'Ben Walsh' }),
  ];
  const mailItems = [
    item('m1', { kind: 'mail', title: 'Can you confirm Thursday?', author: 'Nadia Khan <nadia@example.com>', mail: { box: 'inbox', group: 'reply', conversation: 'c1', account: 'mail:personal' } }),
    item('m2', { kind: 'mail', title: 'Note to self: renew card', author: 'Alex Mercer <alex@example.com>', mail: { box: 'inbox', group: 'good', conversation: 'c2', account: 'mail:personal' } }),
    item('m3', { kind: 'mail', title: 'Harbour Hotels newsletter', author: 'Harbour Hotels <news@hotels.example.com>', mail: { box: 'inbox', group: 'news', conversation: 'c3', account: 'mail:personal' } }),
    item('m4', { kind: 'mail', title: 'Service notice for your order', author: 'Northfield Hardware <service@shop.example.com>', mail: { box: 'inbox', group: 'rest', conversation: 'c4', account: 'mail:personal' } }),
  ];
  const all = [...mailItems, ...feedItems];
  const replyNeed = [{ id: 'mail:m1', kind: 'mail', item: 'm1', title: 'Can you confirm Thursday?', detail: 'Nadia Khan. Confirm Thursday' }];

  // Even if frontPage includes mail IDs, Brief picks and glance exclude mail.
  const page = await openPage({
    items: all,
    needs: replyNeed,
    ai: { frontPage: { id: 'p', preparing: false, top: ['m2', 'm3', 'f1'], more: ['m4', 'f2', 'f3'], newCount: 0 } },
  });
  const html = page.main();
  assert.match(html, /part-needs[\s\S]*Can you confirm Thursday\?/);
  const picksHtml = html.match(/<section[^>]*aria-labelledby="part-picks"[\s\S]*?<\/section>/)?.[0];
  assert.match(picksHtml, /data-feed-type="article"[\s\S]*Tidal turbines in winter/);
  // Test 8: episodes and videos stand in Listen & watch.
  const mediaHtml = html.match(/<section[^>]*aria-labelledby="part-media"[\s\S]*?<\/section>/)?.[0];
  assert.match(mediaHtml, /Restoring 70mm film/);
  assert.match(mediaHtml, /Concert hall acoustics/);
  for (const banned of ['Note to self', 'Harbour Hotels', 'Service notice', 'Can you confirm Thursday']) {
    assert.ok(!picksHtml.includes(banned), `mail must not appear in From your feed: ${banned}`);
  }

  // In flat list mode, mail is still never rendered in From your feed.
  page.store.getState().server.brief = { choices: { feedGrouping: 'list' } };
  const listPicks = page.main().match(/<section[^>]*aria-labelledby="part-picks"[\s\S]*?<\/section>/)?.[0];
  assert.ok(listPicks.includes('Tidal turbines in winter'));
  assert.ok(!listPicks.includes('Harbour Hotels'));

  // If frontPage only has mail IDs, From your feed is omitted instead of falling back to a flat mail list.
  const mailOnly = await openPage({
    items: mailItems,
    needs: replyNeed,
    ai: { frontPage: { id: 'p2', preparing: false, top: ['m2', 'm3'], more: ['m4'], newCount: 0 } },
  });
  assert.match(mailOnly.main(), /part-needs[\s\S]*Can you confirm Thursday\?/);
  assert.doesNotMatch(mailOnly.main(), /part-picks|From your feed/);

  // The Feed page itself never shows mail.
  page.store.setSection('feed');
  assert.ok(page.state().visibleItems.every((one) => one.kind !== 'mail'));
});

test('Brief shows curated Mail with a link to Worth reading without leaking newsletters into From your feed', async () => {
  const feedItems = [
    item('f1', { kind: 'reading', title: 'Tidal turbines in winter', sourceLabel: 'Signal Weekly', author: 'Clara Osei' }),
  ];
  const mailItems = [
    item('m1', { kind: 'mail', publishedAt: NOW - 60_000, title: 'On mending things', author: 'Slow Letter <post@slow.example>', mail: { box: 'inbox', group: 'news', category: 'newsletter', worthReading: true, conversation: 'c1', account: 'mail:personal' } }),
    item('m2', { kind: 'mail', publishedAt: NOW - 2 * DAY, title: 'Earlier Slow Letter', author: 'Slow Letter <post@slow.example>', mail: { box: 'inbox', group: 'news', category: 'newsletter', worthReading: true, conversation: 'c2', account: 'mail:personal' } }),
    item('m3', { kind: 'mail', publishedAt: NOW - 3 * 60_000, title: 'Stone bridges', author: 'Field <ed@field.example>', mail: { box: 'inbox', group: 'news', category: 'newsletter', worthReading: true, conversation: 'c3', account: 'mail:personal' } }),
    item('m4', { kind: 'mail', publishedAt: NOW - 10 * DAY, title: 'Old issue', author: 'Old <old@old.example>', mail: { box: 'inbox', group: 'news', category: 'newsletter', worthReading: true, conversation: 'c4', account: 'mail:personal' } }),
    item('m5', { kind: 'mail', publishedAt: NOW - 60_000, title: '40% off coats', author: 'Shop <deals@shop.example>', mail: { box: 'inbox', group: 'news', category: 'promotion', worthReading: false, conversation: 'c5', account: 'mail:personal' } }),
  ];
  const page = await openPage({
    items: [...mailItems, ...feedItems],
    mail: { accounts: 1, needAttention: 0, list: [{ source: 'mail:personal', label: 'Personal', ai: 'agent', aiAnswered: true, state: 'ok' }] },
  });
  const html = page.main();
  assert.match(html, /data-action="open-mail-reading">Open Worth reading in Mail</, '1 per sender and under 7 days');
  const picksHtml = html.match(/<section[^>]*aria-labelledby="part-picks"[\s\S]*?<\/section>/)?.[0];
  assert.ok(picksHtml.includes('Tidal turbines in winter'));
  assert.ok(!picksHtml.includes('On mending things'), 'worth reading mail never enters From your feed');
  assert.ok(!picksHtml.includes('Stone bridges'));
  const mailHtml = html.match(/<section[^>]*aria-labelledby="part-reading-mail"[\s\S]*?<\/section>/)?.[0];
  assert.match(mailHtml, /On mending things/);
  assert.match(mailHtml, /Stone bridges/);
  assert.doesNotMatch(mailHtml, /Earlier Slow Letter|Old issue|40% off coats/);
});

test('the priority leads once with real evidence, a real action and one related story', async () => {
  const title = 'Confirm the print run by 16:00';
  const subject = 'recycled book paper';
  const related = item('story', { title: 'A closer look at recycled book paper', sourceLabel: 'Paper Review', subjects: [subject] });
  const mail = item('m1', { kind: 'mail', title, sourceLabel: 'Printer', subjects: [subject], pinned: true,
    mail: { summary: { text: 'The printer is holding the Friday slot until 16:00.' } } });
  const items = [mail, related, event('e1', -1, { title: 'Studio handover' }), item('i2', { title: 'The quiet science of urban shade' })];
  const needs = [{ id: 'mail:m1', kind: 'mail', title, detail: 'North Street Press', item: 'm1' }];
  const ai = { frontPage: { id: 'p', preparing: false, top: ['i2'], more: [] } };
  const fixture = await openPage({ items, needs, ai });
  const render = () => renderBrief(fixture.state());
  const html = render();
  assert.match(html, /brief-lead[\s\S]*<h3>Confirm the print run by 16:00<\/h3>[\s\S]*holding the Friday slot[\s\S]*data-id="m1">Open mail/);
  assert.match(html, /brief-related[\s\S]*data-id="story">A closer look at recycled book paper[\s\S]*Both cover recycled book paper/);
  assert.equal(html.match(/id="item-m1"/g).length, 1);
  assert.match(html, /brief-rail[\s\S]*Studio handover[\s\S]*From your feed/);
  assert.deepEqual(fixture.state().visibleItems.map(({ id }) => id), ['m1', 'e1', 'i2']);

  const state = fixture.state();
  state.server.brief = { choices: { parts: { hidden: ['needs', 'picks'] } } };
  assert.doesNotMatch(render(), /brief-lead|part-picks|brief-related/);
  assert.deepEqual(fixture.state().visibleItems.map(({ id }) => id), ['m1', 'e1']);

  for (const story of [{ ...related, private: true }, { ...related, hiddenBy: 'rule' }, { ...related, subjects: [], title: 'Unspecific news' }]) {
    const quiet = await openPage({ items: [mail, story, items[2], items[3]], needs, ai });
    assert.doesNotMatch(renderBrief(quiet.state()), /brief-related/);
  }
  const alreadyShown = await openPage({ items, needs });
  assert.doesNotMatch(renderBrief(alreadyShown.state()), /brief-related/);
});

test('privacy and source notices survive while unrelated sections stay out', async () => {
  const mail = item('m1', { kind: 'mail', private: true, title: 'Private request',
    mail: { summary: { text: 'Secret summary' } } });
  const fixture = await openPage({
    items: [mail, item('n1', { kind: 'note', pinned: true, title: 'Unrelated note' })],
    needs: [{ id: 'mail:m1', kind: 'mail', title: mail.title, detail: 'Secret context', item: mail.id }],
    work: { hasTasks: true, tasks: [{ id: 't1', title: 'Unrelated task', state: 'todo' }] },
    brief: { choices: {}, weather: { title: 'Weather in town' } },
    checks: [{ id: 'feed:test', title: 'Example feed', type: 'feed', state: 'failed' }],
    ai: { state: 'attention', message: 'The agent needs you to sign in.' },
  });
  const html = renderBrief(fixture.state());
  assert.match(fixture.html(), /data-menu="design-activity"/);
  const recovery = profileRecovery(fixture.state());
  assert.equal(recovery.action, 'open-ai');
  const [sources, feed, mailSorting, intelligence, brief] = activityJobs(fixture.state());
  assert.deepEqual([sources.title, feed.title, mailSorting.title, intelligence.title, brief.title],
    ['Sources', 'Feed sorting', 'Mail sorting', 'Intelligence', 'Brief']);
  assert.equal(sources.state, 'failed');
  assert.deepEqual(sources.failures, ['Example feed: Couldn’t refresh.']);
  assert.equal(feed.detail, recovery.title);
  assert.equal(feed.state, 'failed');
  assert.match(html, /Private request[\s\S]*title="Private"/);
  assert.match(html, /could not be checked: Example feed/);
  assert.doesNotMatch(html, /Secret summary|Secret context|Unrelated note|Unrelated task|Weather in town/);
});

test('priority stays above the memo and its schedule fits at 320 px', { skip: NO_BROWSER }, async (t) => {
  const lead = item('m1', { kind: 'mail', title: 'Confirm the print run by 16:00',
    mail: { summary: { text: 'The printer is holding the Friday slot. They need the final quantity and paper choice.' } } });
  const newsletter = item('m2', { kind: 'mail', publishedAt: NOW - MINUTE, title: 'On mending things', author: 'Slow Letter',
    mail: { box: 'inbox', group: 'news', category: 'newsletter', worthReading: true, account: 'mail:sample' } });
  const fixture = await openPage({
    items: [lead, newsletter, event('e1', -1, { title: 'Studio handover' }),
      item('i1', { title: 'The quiet science of urban shade', author: 'Field Journal', gist: 'Trees shade the pavement at midday.', summaryBy: 'fixture' }),
      item('i2', { title: 'Restoring an old stone bridge', author: 'Craft Review' })],
    needs: [{ id: 'mail:m1', kind: 'mail', title: lead.title, detail: 'North Street Press', item: lead.id }],
    mail: { accounts: 1, list: [{ source: 'mail:sample', label: 'Sample', ai: 'agent', state: 'ok' }] },
    checks: [{ id: 'feed:sample', title: 'Sample feed', type: 'feed', state: 'ok', succeededAt: NOW }],
    brief: { greeting: 'Good afternoon', choices: {} },
  });
  const demo = await openDemo(t);
  const page = await demo.page('/brief', { width: 1440, height: 900 });
  for (const width of [1440, 390, 320]) {
    await page.resize(width, 900, width < 600);
    const layout = await page.run((html) => {
      const template = document.createElement('template');
      template.innerHTML = html.trim();
      document.querySelector('.brief').replaceWith(template.content);
      const box = (selector) => document.querySelector(selector).getBoundingClientRect().toJSON();
      const column = document.querySelector('.feed-col');
      return {
        lead: box('.brief-priorities'), agenda: box('.brief-agenda'), memo: box('.brief-paper'),
        pageWidth: column.clientWidth, scrollWidth: column.scrollWidth,
      };
    }, renderBrief(fixture.state()));
    assert.ok(layout.scrollWidth <= layout.pageWidth, 'no horizontal overflow');
    assert.ok(layout.memo.top >= layout.lead.bottom);
    assert.ok(layout.agenda.top >= layout.memo.bottom);
    assert.ok(layout.agenda.width > 0 && layout.agenda.right <= layout.pageWidth);
    if (process.env.BRIEF_SCREENSHOTS) await page.picture(process.env.BRIEF_SCREENSHOTS + '/brief-' + width + '.png');
  }
});

test('refresh keeps the held lead and selection while allowing an explicit new edition', async () => {
  const items = [
    item('m1', { kind: 'mail', title: 'Confirm the studio booking' }),
    item('m2', { kind: 'mail', title: 'Send the venue contract' }),
    item('i1', { title: 'First edition article' }),
    item('i2', { title: 'Second edition article' }),
  ];
  const one = { id: 'mail:m1', kind: 'mail', item: 'm1', title: items[0].title };
  const two = { id: 'mail:m2', kind: 'mail', item: 'm2', title: items[1].title };
  const fixture = await openPage({ items, needs: [one], ai: { frontPage: { id: 'p1', top: ['i1'], more: [] } } });
  fixture.store.selectItem('i1');
  fixture.server.needs = [two, one];
  fixture.server.ai = { frontPage: { id: 'p2', top: ['i2'], more: [], newCount: 0 } };
  await fixture.store.syncServer({ force: true });
  let state = fixture.state();
  assert.equal(state.frontPage.id, 'p1');
  assert.equal(state.selectedId, 'i1');
  assert.match(renderBrief(state), /brief-lead[\s\S]*<h3>Confirm the studio booking<\/h3>[\s\S]*Send the venue contract/);
  assert.match(renderBrief(state), /data-action="next-page"[\s\S]*1 new/);
  assert.doesNotMatch(renderBrief(state), /Second edition article/);

  fixture.server.ai.frontPage.replaces = ['p1'];
  await fixture.store.syncServer({ force: true });
  state = fixture.state();
  assert.equal(state.frontPage.id, 'p2');
  assert.match(renderBrief(state), /brief-lead[\s\S]*<h3>Send the venue contract<\/h3>/);
  assert.match(renderBrief(state), /Second edition article/);
});

test('Pinned collects mail and media, keeps the Brief preview bounded and returns from the reader', async () => {
  const items = ['mail', 'reading', 'podcast', 'video', 'social', 'reading'].map((kind, n) =>
    item('p' + n, { kind, pinned: true, status: n === 5 ? 'done' : 'active' }));
  items.push(item('s1', { saved: true }), item('d1', { briefDay: '2099-01-01' }));
  const page = await openPage({ items, needs: [{ kind: 'mail', item: 'p0', title: 'Answer this', id: 'reply' }] });
  assert.match(page.main(), /Pinned · 6/);
  // Test 8: pinned and added items lead Worth opening as rows; episodes and videos stand in Listen & watch.
  const rowTitles = () => [...page.main().matchAll(/class="(?:bl2|mt-t)">([^<]*)/g)].map(([, title]) => title);
  // The pinned mail that needs an answer is a row in Waiting for you, never a card.
  assert.deepEqual(rowTitles().filter(t => t.startsWith('Title p')).sort(), ['Title p0', 'Title p1', 'Title p2', 'Title p3']);
  assert.doesNotMatch(page.main(), /bd-other/);
  assert.ok(rowTitles().includes('Title d1'), 'added for today');
  page.store.togglePins();
  assert.deepEqual(page.titles(), items.slice(0, 6).map(i => i.title));
  assert.deepEqual(page.state().visibleItems.map(i => i.id), items.slice(0, 6).map(i => i.id));
  page.store.openInPlace('p2');
  assert.equal(page.state().section, 'feed');
  page.store.setSection('today');
  assert.match(page.main(), /Back to Brief/);
  handleKeydown({ key: 'Escape', target: { tagName: 'BODY' }, preventDefault() {} }, page.store, {});
  assert.ok(rowTitles().includes('Title d1'));
});

test('Pinned stays reachable when the last pin is removed', async () => {
  const page = await openPage({ items: [item('s1', { saved: true })] });
  page.store.togglePins();
  assert.match(page.main(), /Pin an email/);
  assert.deepEqual(page.titles(), []);
});

test('Pinned opens from the Brief header and returns on a narrow screen', { skip: NO_BROWSER }, async (t) => {
  const demo = await openDemo(t);
  const page = await demo.page('/brief', { width: 320, height: 844 });
  await page.run(() => document.querySelector('[data-action="toggle-pins"]').click());
  await page.until(() => document.querySelector('.brief h1')?.textContent === 'Pinned');
  assert.equal(await page.run(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.run(() => document.querySelector('[data-action="toggle-pins"]').click());
  await page.until(() => document.querySelector('.brief .find-bar'));
  assert.deepEqual(page.problems.filter((one) => !one.includes('favicon')), []);
});

test('a failed edition says why and when the next comes, a usage pause says where to change it, and the next item leads (Test 8.1)', async () => {
  const items = [
    item('i1', { title: 'Marsh Archive opens', gist: 'Marsh Archive opens on Friday.', excerpt: 'Marsh Archive opens on Friday.' }),
    item('i2', { title: 'Tide tables', gist: 'The spring tides peak on Sunday.', excerpt: 'The spring tides peak on Sunday.' }),
  ];
  const paragraphs = [{ section: 'news', text: 'Marsh Archive opens on Friday.', ids: ['i1'] }, { section: 'news', text: 'The spring tides peak on Sunday.', ids: ['i2'] }];
  const board = async (edition, list = items) => renderBoardBrief((await openPage({ items: list, brief: { edition: { slots: [], ...edition } } })).state());
  const nextAt = new Date(NOW).setHours(23, 59, 0, 0);
  // Never "Couldn't update" alone: the reason in plain words and when the next edition comes, without Try again.
  const failed = await board({ state: 'deferred', failure: 'verification', nextAt, canRetry: false });
  assert.match(failed, /Couldn’t update your Brief\. The writer’s answer didn’t match your sources, so it wasn’t shown\. The next edition comes at 23:59\./);
  assert.doesNotMatch(failed, /brief-edition-retry/);
  // Writing paused by the usage limit: said quietly over the edition there is, with the Settings place to change it.
  const written = { state: 'ready', slot: NOW - 60 * MINUTE, at: NOW - 60 * MINUTE, writer: 'Claude', paragraphs, nextAt };
  const paused = await board({ ...written, writingPaused: { reason: 'usage_pause', until: null, message: 'Claude usage reached 75% of your allowance. Background work is paused.' } });
  assert.match(paused, /Brief writing is paused\. Claude usage reached 75% of your allowance\. You can change the limit in Settings, Your AI\./);
  assert.match(paused, /data-action="open-setting" data-id="ai\.pause">Change the limit</);
  assert.match(paused, /Marsh Archive opens on Friday/);
  assert.doesNotMatch(await board(written), /Brief writing is paused|open-setting/);
  // The lead's item handled: the next paragraph leads, with no new request.
  const lead = await board(written, items.map(one => one.id === 'i1' ? { ...one, status: 'done' } : one));
  assert.doesNotMatch(lead, /Marsh Archive opens on Friday/);
  assert.match(lead, /The spring tides peak on Sunday/);
});
