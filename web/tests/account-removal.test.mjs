/**
 * Removing a mail account, a calendar account, a Bluesky account or a feed takes everything of it: rows, search, the
 * snapshot, the Brief, files and later model requests. What the person saved or wrote stays in the Library, as only a
 * title and their own words. Everything here is invented. Each account has a word of its own that is nowhere else.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';

import { createCalendarModule } from '../server/modules/calendar/index.mjs';
import { libraryHistoryItems, libraryNoteGroups, savedItems } from '../src/places/library/selectors.js';
import { ownItems } from '../src/places/saved/own.js';
import { aiStandIn, startMailPage } from './mail-page-helpers.mjs';
import { DAV_PASSWORD, DAV_USER, startCalendarServer, vcalendar, vevent } from './server-calendar-helpers.mjs';
import { fakeCredentials } from './server-mail-helpers.mjs';
import { daysAgo, pretendInternet, rss } from './server-sources-helpers.mjs';

const WORDS = { mail: 'zorvex', calendar: 'quillmar', social: 'brindlewick', feed: 'tamsorrel' };
/** In the titles of what they kept. These may stay, but only in the Library. */
const KEPT = { mail: 'zorkeep', social: 'brinkeep', feed: 'tamkeep' };
const OWN_NOTE = 'lorkenote is what I wrote myself';
const ZONE = 'Europe/London';

const FEED = 'https://journal.example/feed.xml';
const OTHER = 'https://control.example/feed.xml';
const DID = 'did:plc:invented';
const API = 'https://public.api.bsky.app/xrpc';
const PROFILE = { did: DID, handle: 'bee.example', displayName: 'Bee' };
const post = (id, text) => ({ post: { uri: `at://${DID}/app.bsky.feed.post/${id}`, author: PROFILE, record: { text, createdAt: daysAgo(0.1) }, indexedAt: daysAgo(0.1) } });
const story = (id, title, text) => `<guid>${id}</guid><title>${title}</title><link>https://site.example/${id}</link><description>${text}</description><pubDate>${new Date(daysAgo(0.1)).toUTCString()}</pubDate>`;
const PAGES = {
  [FEED]: rss('Journal', story('one', 'Ferries tamsorrel at dawn', 'The tamsorrel boats leave early.'), story('two', 'Lamps tamkeep', 'A tamsorrel text that they highlighted.')),
  [OTHER]: rss('Control Journal', story('three', 'Weather for the week', 'Dry until the weekend.')),
  [`${API}/app.bsky.actor.getProfile`]: PROFILE,
  [`${API}/app.bsky.feed.getAuthorFeed`]: { feed: [post('a', 'The brindlewick hive is awake'), post('b', 'A brinkeep hive')] },
};
const HOME = [
  { from: 'Ada Zorvex <ada@zorvex.example>', subject: 'Can you bring the zorvex keys?', ago: 1, text: 'Please bring the zorvex keys by noon.', files: [{ name: 'zorvex.txt', type: 'text/plain', base64: Buffer.from('zorvex measurements').toString('base64') }] },
  { from: 'Tom Zorvex <tom@zorvex.example>', subject: 'Minutes zorkeep', ago: 2, text: 'The zorvex minutes of Monday.' },
  { from: 'Zorvex Shop <orders@zorvexshop.example>', subject: 'Your zorvex lamp has shipped', ago: 3, text: 'Your order of the zorvex lamp has shipped with Royal Mail. Tracking number AB123456789GB. It arrives tomorrow.' },
];

/** Every row of every table, as text. */
function readRows(dataDir, { except = [] } = {}) {
  const db = new DatabaseSync(path.join(dataDir, 'counterphase.db'), { readOnly: true });
  try {
    const names = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map(({ name }) => name).filter((name) => !except.includes(name) && !/_(data|idx|docsize|config)$/.test(name));
    return names.flatMap((name) => db.prepare(`SELECT * FROM "${name}"`).all().map((row) => [name, Object.values(row).map((value) => (value instanceof Uint8Array ? Buffer.from(value).toString('latin1') : String(value))).join(' ').toLowerCase()]));
  } finally {
    db.close();
  }
}
const tablesWith = (rows, text) => [...new Set(rows.filter(([, row]) => row.includes(text.toLowerCase())).map(([name]) => name))].sort();

async function filesWith(dataDir, text) {
  const all = (await fs.readdir(dataDir, { recursive: true, withFileTypes: true })).filter((one) => one.isFile()).map((one) => path.join(one.parentPath, one.name));
  const found = [];
  for (const file of all) {
    if (/counterphase\.db|backup/i.test(path.relative(dataDir, file))) continue;
    if ((await fs.readFile(file)).toString('latin1').toLowerCase().includes(text)) found.push(path.relative(dataDir, file));
  }
  return found;
}

test('removing an account or a feed takes everything of it, and leaves what the person saved or wrote', { timeout: 300_000 }, async (t) => {
  const requests = [];
  const ai = aiStandIn(async ({ systemPrompt, prompt }) => {
    requests.push(`${systemPrompt}\n${prompt}`.toLowerCase());
    let asked = {};
    try { asked = JSON.parse(prompt); } catch { /* Not every request is JSON. */ }
    if (systemPrompt.startsWith('Write a personal English briefing')) {
      const { items } = asked;
      return { tokens: [100, 50], text: JSON.stringify({ sections: [...new Set(items.map((row) => row.section))].map((section) => {
        const rows = items.filter((row) => row.section === section);
        return { section, text: `Today, there is this to read: ${rows.map(({ title }) => title).join(', ')}.`, items: rows.map((row) => row.n), action: 'none', target: 0 };
      }) }) };
    }
    if (asked.mails) return { tokens: [90, 30], text: JSON.stringify({ items: asked.mails.map(({ n, subject }) => ({ n, group: 'good', line: `About ${subject}` })) }) };
    return { tokens: [10, 10], text: '{"items":[]}' };
  });
  const day = daysAgo(-1).slice(0, 10).replaceAll('-', '');
  const dav = await startCalendarServer(t, { calendars: [{ path: 'home', name: 'Home quillmar', events: {
    one: vcalendar(vevent('UID:one', 'DTSTAMP:20260101T000000Z', `DTSTART:${day}T100000Z`, `DTEND:${day}T110000Z`, 'SUMMARY:Dinner quillmar', 'LOCATION:Quillmar Lane 4')),
  } }] });
  const calendarSecrets = fakeCredentials();
  const app = await startMailPage({
    modules: [ai, createCalendarModule({ credentials: calendarSecrets, tickMs: 100, transport: dav.transport })],
    withOffice: false, home: HOME, fetchFn: pretendInternet(PAGES).fetchFn,
  });
  t.after(() => app.close());
  const { call, until, dataDir } = app;
  const items = async () => (await call('items')).items;
  const titled = async (word) => (await items()).find(({ title }) => title.toLowerCase().includes(word));

  await call('sources/add', { address: FEED });
  await call('sources/add', { address: OTHER });
  await call('sources/add', { address: 'https://bsky.app/profile/bee.example' });
  await call('calendar/accounts', { kind: 'dav', ai: 'none', url: 'caldav.example.org', user: DAV_USER, password: DAV_PASSWORD, label: 'Ada' });
  const { accounts: [calendar] } = await call('calendar/accounts');
  await call('choices/account', { account: calendar.id, ai: 'agent' });
  const { accounts: [mail] } = await call('mail/accounts');
  await call('refresh', {});
  const range = async () => JSON.stringify(await call('calendar/range', { from: Date.now() - 86_400_000, to: Date.now() + 4 * 86_400_000, zone: ZONE })).toLowerCase();
  for (const word of [...Object.values(KEPT), 'zorvex', 'brindlewick', 'tamsorrel', 'weather']) await until(() => titled(word));
  await until(async () => (await range()).includes('quillmar'));

  // What the person did with them.
  const [keptMail, keptPost, keptStory, usedStory, openMail] = await Promise.all([KEPT.mail, KEPT.social, KEPT.feed, 'ferries', 'keys'].map(titled));
  await call('items/state', { changes: [{ id: keptMail.id, userNote: OWN_NOTE }, { id: keptPost.id, saved: true }, { id: usedStory.id, status: 'done' }], notes: [], deletedNotes: [] });
  await call('reading/highlight', { id: 'hl-0123456789abcdef', item: keptStory.id, quote: 'they highlighted', title: keptStory.title });
  await call('mail/file', { id: openMail.id, n: 0, toSave: true });
  const { draft } = await call('mail/draft', { account: `mail:${mail.id}` });
  await call('mail/draft/save', { ...draft, to: 'tom@zorvex.example', subject: 'About zorvex', text: 'A zorvex draft' });

  const edition = async () => (await call('items')).modules.brief.edition;
  await until(async () => (await edition()).paragraphs?.length, 240_000);
  await until(async () => /zorvex/i.test(JSON.stringify(await call('tracking/list'))));
  await until(() => tablesWith(readRows(dataDir), 'zorvex').includes('mail_made'));

  // Without this, finding nothing afterwards would prove nothing.
  const before = readRows(dataDir);
  for (const word of Object.values(WORDS)) assert.ok(tablesWith(before, word).length, `${word} is there first`);
  for (const table of ['mail_messages', 'mail_made', 'mail_outgoing', 'mail_search_content', 'items', 'search_content']) assert.ok(tablesWith(before, 'zorvex').includes(table), `${table} has it first`);
  for (const table of ['mail_threads', 'mail_sent_recipients', 'history']) assert.ok(before.some(([name]) => name === table), `${table} has rows first`);
  for (const word of ['zorvex', 'brindlewick', 'tamsorrel']) assert.ok(requests.some((text) => text.includes(word)), `the model was given ${word} first`);
  assert.equal(app.credentials.secrets.size + calendarSecrets.secrets.size, 2);

  const { sources } = await call('sources/list');
  const removals = [
    ['mail', `mail:${mail.id}`, () => call('mail/remove', { id: mail.id })],
    ['calendar', `calendar:${calendar.id}`, () => call('calendar/remove', { id: calendar.id })],
    ['social', sources.find(({ type }) => type === 'bluesky').id, () => call('sources/remove', { id: sources.find(({ type }) => type === 'bluesky').id })],
    ['feed', FEED, () => call('sources/remove', { id: FEED })],
  ];
  for (const [kind, id, remove] of removals) {
    const word = WORDS[kind];
    const count = await call(`sources/removal?id=${encodeURIComponent(id)}`);
    if (kind !== 'calendar') assert.ok(count.items >= 2, `${kind}: the question gives a number`);
    assert.equal(count.own, kind === 'calendar' ? 0 : 1, `${kind}: and what is theirs`);
    const from = requests.length;
    await remove();
    const snapshot = await call('items');
    assert.ok(!JSON.stringify(snapshot).toLowerCase().includes(word), `${kind}: the snapshot`);
    assert.ok(!JSON.stringify(snapshot.modules.brief).toLowerCase().includes(KEPT[kind] || word), `${kind}: the Brief`);
    assert.deepEqual(tablesWith(readRows(dataDir), word), [], `${kind}: every table`);
    assert.deepEqual(tablesWith(readRows(dataDir, { except: ['kept_own'] }), id).filter((name) => name !== 'deleted'), [], `${kind}: rows that point to it`);
    if (KEPT[kind]) assert.deepEqual(tablesWith(readRows(dataDir), KEPT[kind]), ['kept_own'], `${kind}: only the Library has the title`);
    const found = async (query) => (await call('search/find', { query })).results.filter(({ id: one }) => one !== 'hl-0123456789abcdef');
    assert.deepEqual(await found(word), [], `${kind}: search`);
    // The title they kept finds their own note on it, and nothing of the item.
    if (KEPT[kind]) assert.deepEqual((await found(KEPT[kind])).map((one) => [one.id, one.kind, one.isSourceGone]), kind === 'mail' ? [[keptMail.id, 'note', true]] : [], `${kind}: search by the kept title`);
    assert.deepEqual((await until(async () => (await filesWith(dataDir, word)).length === 0 && [true], 5000).catch(() => filesWith(dataDir, word))), [true], `${kind}: files`);
    // The request that was already on its way when they removed it is not one of these.
    removals[removals.findIndex(([one]) => one === kind)].push(from);
  }
  const left = readRows(dataDir);
  for (const table of ['mail_messages', 'mail_made', 'mail_outgoing', 'mail_threads', 'mail_sent_recipients', 'calendars', 'calendar_objects', 'tracker_state']) assert.equal(left.filter(([name]) => name === table).length, 0, `${table} is empty`);
  assert.ok(!(await range()).includes('quillmar'), 'the agenda');
  assert.ok(!/zorvex/i.test(JSON.stringify(await call('tracking/list'))), 'the parcels');
  assert.equal(app.credentials.secrets.size + calendarSecrets.secrets.size, 0, 'the passwords');

  // In the Library: the title and their own words, and nothing of the item.
  const last = await call('items');
  const { own } = last.modules.keep;
  assert.deepEqual(own.map(({ title }) => title.toLowerCase().match(/zorkeep|brinkeep|tamkeep/)[0]).sort(), Object.values(KEPT).sort());
  assert.equal(own.find(({ id }) => id === keptMail.id).note, OWN_NOTE);
  const [foundNote] = (await call('search/find', { query: 'lorkenote' })).results;
  assert.deepEqual([foundNote?.id, foundNote?.kind, foundNote?.isSourceGone], [keptMail.id, 'note', true], 'their own note can still be found');
  assert.equal(own.find(({ id }) => id === keptPost.id).saved, true);
  assert.ok(!('body' in own[0]) && !('excerpt' in own[0]));
  const { highlights } = await call('reading/highlights');
  assert.deepEqual(highlights.map(({ quote }) => quote), ['they highlighted']);
  const state = { query: '', highlights, items: last.items, server: { keep: last.modules.keep, reading: last.modules.reading } };
  assert.ok(ownItems(state).every(({ isFromRemoved }) => isFromRemoved));
  assert.ok(savedItems(state).some(({ id }) => id === keptPost.id), 'Saved');
  const groups = libraryNoteGroups(state);
  assert.deepEqual([groups.length, groups.every(({ own: one }) => one.isFromRemoved), JSON.stringify(groups).includes(OWN_NOTE)], [2, true, true], 'Notes & highlights');
  assert.deepEqual(libraryHistoryItems(state), []);

  // The model is asked again, about what is left.
  const from = removals.at(-1).at(-1);
  await until(async () => (await edition()).canRetry, 20_000);
  await call('brief/edition/retry', {});
  await until(async () => (await edition()).paragraphs?.length && requests.length > from, 60_000);
  const later = requests.slice(from).join('\n');
  assert.ok(later.includes('weather'));
  for (const text of [...Object.values(WORDS), ...Object.values(KEPT), 'lorkenote']) assert.ok(!later.includes(text), `${text} goes to no model`);
});
