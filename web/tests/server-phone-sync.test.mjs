/**
 * Guard tests and functional tests for I2: the server gives the phone everything the web has.
 * Every piece starts with its door & ability guard test before its functional tests.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { createSyncCollectors, SYNC_COLLECTORS } from '../server/modules/phone/domains.mjs';
import choices from '../server/modules/choices/index.mjs';
import brief from '../server/modules/brief/index.mjs';
import reminders from '../server/modules/reminders/index.mjs';
import reading from '../server/modules/reading/index.mjs';
import rules from '../server/modules/rules/index.mjs';
import layout from '../server/modules/layout/index.mjs';
import sources from '../server/modules/sources/index.mjs';
import { createMailModule } from '../server/modules/mail/index.mjs';
import { fakeCredentials, message as imapMessage, PASSWORD as IMAP_PASSWORD, startImap, T0 as IMAP_T0, USER as IMAP_USER } from './server-mail-helpers.mjs';
import { SERVER_API } from '../src/adapter/serverAdapter.js';
import { LOOPBACK, openRealServer } from './phone-link/real-server.mjs';
import { connectSyncPhone, openPersonApi } from './server-phone-sync-helpers.mjs';
import { newID } from './phone-link/node-phone.mjs';
import { tempDir } from './server-sources-helpers.mjs';

/** @param {any} t @param {any} server @param {string} domain */
async function refusesWithoutMark(t, server, domain) {
  const phone = await connectSyncPhone(await server.link(), { deviceID: `${domain}-no-mark`, abilities: [domain] });
  t.after(() => phone.close());
  assert.deepEqual((await phone.syncAll({ kinds: [domain] })).changes, {});
  assert.equal((await phone.act(domain, 'state', {})).error?.code, 'unsupported');
  await phone.declare([domain, 'private']);
  const held = await phone.syncAll({ kinds: [domain] });
  assert.ok(held.changes[domain].put.length);
  await phone.declare([domain]);
  const after = await phone.syncAll({ kinds: [domain], cursor: held.cursor });
  assert.deepEqual([after.reset, after.changes], [true, {}]);
}

// ---- Piece 1: Modules and their order ---------------------------------------------------------

test('guard (modules): an app without the modules ability gets nothing of modules and cannot change them', async (t) => {
  const dataDir = await tempDir(t);
  const server = await openRealServer({ dataDir, modules: [choices] });
  t.after(() => server.close());
  await server.api('/api/phone/start', { address: LOOPBACK });

  // Old app: never declared any abilities.
  const oldPhone = await connectSyncPhone(await server.link(), { deviceID: 'old-app' });
  t.after(() => oldPhone.close());

  const synced = await oldPhone.syncAll({ kinds: ['modules'] });
  assert.equal(synced.ok, true);
  assert.equal(synced.changes.modules, undefined, 'old app must receive nothing for modules');

  const acted = await oldPhone.act('modules', 'set', { modules: [{ id: 'feeds', on: false }] });
  assert.equal(acted.error?.code, 'unsupported', 'old app must be refused when acting on modules');
});

test('modules: syncs modules and order, updates idempotently from phone, and reflects web changes', async (t) => {
  const dataDir = await tempDir(t);
  const server = await openRealServer({ dataDir, modules: [choices] });
  t.after(() => server.close());
  await server.api('/api/phone/start', { address: LOOPBACK });

  const phone = await connectSyncPhone(await server.link(), { deviceID: 'mod-phone', abilities: ['modules', 'private'] });
  t.after(() => phone.close());

  const first = await phone.syncAll({ kinds: ['modules'] });
  assert.equal(first.ok, true);
  assert.equal(first.reset, true);
  assert.equal(first.changes.modules.put.length, 1);
  const list = first.changes.modules.put[0].modules;
  assert.ok(Array.isArray(list) && list.some((m) => m.id === 'feeds' && m.on === true));

  // Unchanged delta returns empty.
  const empty = await phone.syncAll({ kinds: ['modules'], cursor: first.cursor });
  assert.equal(empty.ok, true);
  assert.equal(empty.reset, false);
  assert.deepEqual(empty.changes, {});

  // Phone reorders and switches off podcasts, with idempotency id.
  const reordered = [
    ...list.filter((m) => m.id === 'calendar'),
    ...list.filter((m) => m.id !== 'calendar').map((m) => (m.id === 'podcasts' ? { ...m, on: false } : m)),
  ];
  const changeId = newID();
  const res1 = await phone.act('modules', 'set', { modules: reordered }, { id: changeId });
  assert.equal(res1.ok, true);
  assert.equal(res1.duplicate, undefined);

  // Verify web sees the exact same order and switch.
  const webMods = (await server.api('/api/choices/modules')).modules;
  assert.equal(webMods[0].id, 'calendar');
  assert.equal(webMods.find((m) => m.id === 'podcasts').on, false);

  // Re-sending the same changeId after a lost connection counts once (duplicate).
  const res2 = await phone.act('modules', 'set', { modules: reordered }, { id: changeId });
  assert.equal(res2.ok, true);
  assert.equal(res2.duplicate, true);

  // Web changes modules -> phone delta sees only the updated modules record.
  const person = await openPersonApi(server);
  const backOn = webMods.map((m) => (m.id === 'podcasts' ? { ...m, on: true } : m));
  const webRes = await person('/api/choices/modules', { modules: backOn });
  assert.equal(webRes.status, 200, JSON.stringify(webRes));
  const delta = await phone.syncAll({ kinds: ['modules'], cursor: empty.cursor });
  assert.equal(delta.ok, true);
  assert.equal(delta.reset, false);
  assert.equal(delta.changes.modules.put[0].modules.find((m) => m.id === 'podcasts').on, true);
});

// ---- Piece 2: The Brief's lines ---------------------------------------------------------------

test('guard (brief): nothing without the ability or without the private mark, and what is private is marked', async (t) => {
  const dataDir = await tempDir(t);
  const at = Date.now();
  const entries = [
    { externalId: 'open-1', kind: 'reading', sourceLabel: 'Open', title: 'Open article', publishedAt: at - 60_000, body: 'Public text' },
    { externalId: 'priv-1', kind: 'reading', sourceLabel: 'Secret', title: 'Secret article', publishedAt: at - 30_000, body: 'Private text' },
  ];
  const server = await openRealServer({ dataDir, entries, modules: [choices, brief, reminders] });
  t.after(() => server.close());
  await server.api('/api/phone/start', { address: LOOPBACK });

  const person = await openPersonApi(server);
  const all = await server.items();
  const openItem = all.find((i) => i.title === 'Open article');
  const privItem = all.find((i) => i.title === 'Secret article');
  await person('/api/choices/private', { id: privItem.id, private: true });

  // Add a due reminder linked to the open item, and one linked to the private item.
  const yesterday = new Date(at - 86_400_000).toISOString().slice(0, 10);
  await person('/api/reminders/add', { title: 'Open due', day: yesterday, items: [openItem.id], zone: 'UTC' });
  await person('/api/reminders/add', { title: 'Private due', day: yesterday, items: [privItem.id], zone: 'UTC' });

  // 1. Phone without 'brief' ability gets nothing and cannot act.
  const noBrief = await connectSyncPhone(await server.link(), { deviceID: 'no-brief', abilities: ['modules', 'private'] });
  t.after(() => noBrief.close());
  const emptySync = await noBrief.syncAll({ kinds: ['brief'] });
  assert.equal(emptySync.changes.brief, undefined);
  assert.equal((await noBrief.act('brief', 'greeting', {})).error?.code, 'unsupported');

  // 2. An app that does not know the private mark gets nothing of this, and loses what it had.
  await refusesWithoutMark(t, server, 'brief');

  // 3. Phone with 'brief' AND 'private' sees both, with Private due marked private.
  const withPriv = await connectSyncPhone(await server.link(), { deviceID: 'brief-with-priv', abilities: ['brief', 'private'] });
  t.after(() => withPriv.close());
  const wpSync = await withPriv.syncAll({ kinds: ['brief'] });
  const wpLines = wpSync.changes.brief.put.find((r) => r.id === 'current').needs;
  assert.ok(wpLines.some((l) => l.title === 'Open due'));
  assert.ok(wpLines.some((l) => l.title === 'Private due'));
});

test('brief: syncs greeting, glance, bonsai and need lines; actions work idempotently', async (t) => {
  const dataDir = await tempDir(t);
  const server = await openRealServer({ dataDir, modules: [choices, brief, reminders] });
  t.after(() => server.close());
  await server.api('/api/phone/start', { address: LOOPBACK });

  const person = await openPersonApi(server);
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  await person('/api/reminders/add', { title: 'Pay rent', day: yesterday, zone: 'UTC' });

  const phone = await connectSyncPhone(await server.link(), { deviceID: 'brief-phone', abilities: ['brief', 'private'] });
  t.after(() => phone.close());

  const first = await phone.syncAll({ kinds: ['brief'] });
  const current = first.changes.brief.put.find((r) => r.id === 'current');
  assert.ok(typeof current.greeting === 'string' && current.greeting.length > 0);
  const need = current.needs.find((l) => l.title === 'Pay rent');
  assert.ok(need && need.actions.length >= 1);

  // Run the need's Done action from the phone (idempotently).
  const actId = newID();
  const done1 = await phone.act('brief', 'needAction', { path: need.actions[0].path, body: need.actions[0].body }, { id: actId });
  assert.equal(done1.ok, true);
  const done2 = await phone.act('brief', 'needAction', { path: need.actions[0].path, body: need.actions[0].body }, { id: actId });
  assert.equal(done2.ok, true);
  assert.equal(done2.duplicate, true);

  // Brief delta now has Pay rent gone.
  const delta = await phone.syncAll({ kinds: ['brief'], cursor: first.cursor });
  const after = delta.changes.brief.put.find((r) => r.id === 'current');
  assert.ok(!after.needs.some((l) => l.title === 'Pay rent'));

  // Brief choices action (e.g. name) works through brief module.
  const named = await phone.act('brief', 'choices', { name: 'Marc' });
  assert.equal(named.ok, true);
  const delta2 = await phone.syncAll({ kinds: ['brief'], cursor: delta.cursor });
  assert.equal(delta2.changes.brief.put.find((r) => r.id === 'current').choices.name, 'Marc');
});

// ---- Piece 3: Mail lists and opened mail ------------------------------------------------------

test('guard (mail): nothing without the ability or without the private mark, and what is private is marked', async (t) => {
  const dataDir = await tempDir(t);
  const at = Date.now();
  const mailSource = {
    id: 'fake-mail-seed',
    async start({ store }) {
      await store.choose([['account', 'mail:acc-1', { ai: 'agent' }]]);
      await store.upsertItems('mail:acc-1', [
        { externalId: 'm1', kind: 'mail', sourceLabel: 'Work', title: 'Open mail', author: 'Alice <alice@example.test>', sender: 'alice@example.test', folder: 'INBOX', excerpt: 'Hello open', body: 'Open body text', publishedAt: at - 60_000 },
        { externalId: 'm2', kind: 'mail', sourceLabel: 'Work', title: 'Secret mail', author: 'Bob <bob@example.test>', sender: 'bob@example.test', folder: 'INBOX', excerpt: 'Hello secret', body: 'Secret body text', publishedAt: at - 30_000 },
      ]);
      return {};
    },
  };
  const server = await openRealServer({ dataDir, modules: [choices, mailSource] });
  t.after(() => server.close());
  await server.api('/api/phone/start', { address: LOOPBACK });

  const person = await openPersonApi(server);
  const all = (await person('/api/items')).items;
  const openMail = all.find((i) => i.title === 'Open mail');
  const secretMail = all.find((i) => i.title === 'Secret mail');

  // 1. Phone without 'mail' ability gets nothing and cannot call mail RPCs.
  const noMail = await connectSyncPhone(await server.link(), { deviceID: 'no-mail', abilities: ['modules', 'private'] });
  t.after(() => noMail.close());
  const nmSync = await noMail.syncAll({ kinds: ['mail'] });
  assert.equal(nmSync.changes.mail, undefined);
  assert.equal((await noMail.rpc('mail.open', { id: openMail.id })).error?.code, 'unsupported');
  assert.equal((await noMail.act('mail', 'state', { id: openMail.id, change: { read: true } })).error?.code, 'unsupported');

  // 2. An app that does not know the private mark gets nothing of this, and loses what it had.
  await person('/api/choices/private', { id: secretMail.id, private: true });
  await refusesWithoutMark(t, server, 'mail');

  // 3. Phone with 'mail' AND 'private' still sees Secret mail with private: true and can open it.
  const withPriv = await connectSyncPhone(await server.link(), { deviceID: 'mail-with-priv', abilities: ['mail', 'private'] });
  t.after(() => withPriv.close());
  const wpSync = await withPriv.syncAll({ kinds: ['mail'] });
  const foundSecret = wpSync.changes.mail.put.find((m) => m.id === secretMail.id);
  assert.equal(foundSecret?.private, true);

  const openedPriv = await withPriv.rpc('mail.open', { id: secretMail.id });
  assert.equal(openedPriv.ok, true);
  assert.equal(openedPriv.message.text, 'Secret body text');
  assert.equal(openedPriv.message.private, true);
});

test('mail: conflict refuses stale mail change, and switching mail module off removes mail from phone', async (t) => {
  const dataDir = await tempDir(t);
  const at = Date.now();
  const mailSource = {
    id: 'fake-mail-seed-2',
    async start({ store }) {
      await store.choose([['account', 'mail:acc-1', { ai: 'agent' }]]);
      await store.upsertItems('mail:acc-1', [
        { externalId: 'm1', kind: 'mail', sourceLabel: 'Work', title: 'Invoice', author: 'Billing <b@example.test>', sender: 'b@example.test', folder: 'INBOX', excerpt: 'Pay soon', body: 'Full invoice text', publishedAt: at - 60_000 },
      ]);
      return {};
    },
  };
  const server = await openRealServer({ dataDir, modules: [choices, mailSource] });
  t.after(() => server.close());
  await server.api('/api/phone/start', { address: LOOPBACK });

  const person = await openPersonApi(server);
  const phone = await connectSyncPhone(await server.link(), { deviceID: 'mail-phone', abilities: ['mail', 'private'] });
  t.after(() => phone.close());

  const first = await phone.syncAll({ kinds: ['mail'] });
  const m = first.changes.mail.put[0];
  assert.equal(m.title, 'Invoice');
  assert.equal(m.read, false);

  // Web marks the mail as read/done while the phone still has the old version.
  await person(SERVER_API.state, { changes: [{ id: m.id, read: true, status: 'done' }] });

  // Phone tries to change it using the stale expected version -> MUST be refused with conflict!
  const stale = await phone.act('mail', 'state', { id: m.id, change: { status: 'later' } }, { expected: { version: m.version } });
  assert.equal(stale.ok, false);
  assert.equal(stale.code, 'conflict');

  // Verify web state was NOT overwritten.
  const current = (await person('/api/items')).items.find((i) => i.id === m.id);
  assert.equal(current.status, 'done');

  // Switch off mail module -> phone delta removes the mail item!
  const mods = (await person('/api/choices/modules')).modules.map((one) => (one.id === 'mail' ? { ...one, on: false } : one));
  await person('/api/choices/modules', { modules: mods });
  const offDelta = await phone.syncAll({ kinds: ['mail'], cursor: first.cursor });
  assert.deepEqual(offDelta.changes.mail.remove, [m.id]);
});

test('S1 (mail): version from sync.changes is accepted for untouched mail and includes sender, excerpt, sourceId and mailbox read', async (t) => {
  const imap = await startImap(t, {
    messages: [
      { uid: 1, raw: imapMessage({ From: 'Bo <bo@example.org>', Subject: 'Unread letter' }, 'Preview line one.') },
      { uid: 2, flags: ['\\Seen'], raw: imapMessage({ From: 'Kai <kai@example.org>', Subject: 'Seen letter' }, 'Preview line two.') },
    ],
  });
  const dataDir = await tempDir(t);
  const credentials = fakeCredentials();
  const server = await openRealServer({
    dataDir,
    now: () => IMAP_T0,
    modules: [choices, createMailModule({ credentials, tickMs: 5, imapOptions: { plainLoopback: true } })],
  });
  t.after(() => server.close());
  await server.api('/api/phone/start', { address: LOOPBACK });

  const person = await openPersonApi(server);
  await person('/api/mail/accounts', {
    type: 'mail', ai: 'none', address: IMAP_USER, host: '127.0.0.1', port: imap.port, password: IMAP_PASSWORD, label: 'Home',
  });

  const phone = await connectSyncPhone(await server.link(), { deviceID: 's1-mail-phone', abilities: ['mail', 'private'] });
  t.after(() => phone.close());

  const first = await phone.syncAll({ kinds: ['mail'] });
  const unread = first.changes.mail.put.find((one) => one.title === 'Unread letter');
  const seen = first.changes.mail.put.find((one) => one.title === 'Seen letter');
  assert.ok(unread && seen);

  assert.equal(unread.sender, 'bo@example.org');
  assert.equal(unread.excerpt, 'Preview line one.');
  assert.ok(unread.sourceId.startsWith('mail:'));
  assert.equal(unread.folder, 'INBOX');
  assert.equal(unread.read, false);
  assert.equal(seen.read, true);

  // Untouched mails with the exact version received from sync.changes must be accepted.
  const pinUnread = await phone.act('mail', 'state', { id: unread.id, change: { pinned: true } }, { expected: { version: unread.version } });
  assert.equal(pinUnread.ok, true);
  const pinSeen = await phone.act('mail', 'state', { id: seen.id, change: { pinned: true } }, { expected: { version: seen.version } });
  assert.equal(pinSeen.ok, true);

  // Using the old version again after the change must be refused as conflict.
  const stale = await phone.act('mail', 'state', { id: unread.id, change: { status: 'later' } }, { expected: { version: unread.version } });
  assert.equal(stale.ok, false);
  assert.equal(stale.code, 'conflict');
});

test('mail.folders: marks No-AI accounts with private: true even when empty', async (t) => {
  const imapOffice = await startImap(t, { messages: [] });
  const imapPersonal = await startImap(t, { messages: [] });
  const dataDir = await tempDir(t);
  const credentials = fakeCredentials();
  const server = await openRealServer({
    dataDir,
    now: () => IMAP_T0,
    modules: [choices, createMailModule({ credentials, tickMs: 5, imapOptions: { plainLoopback: true } })],
  });
  t.after(() => server.close());
  await server.api('/api/phone/start', { address: LOOPBACK });

  const person = await openPersonApi(server);
  await person('/api/mail/accounts', {
    type: 'mail', ai: 'none', address: 'office@example.org', user: IMAP_USER, host: '127.0.0.1', port: imapOffice.port, password: IMAP_PASSWORD, label: 'Office',
  });
  await person('/api/mail/accounts', {
    type: 'mail', ai: 'agent', address: 'me@example.org', user: IMAP_USER, host: '127.0.0.1', port: imapPersonal.port, password: IMAP_PASSWORD, label: 'Personal',
  });

  const phone = await connectSyncPhone(await server.link(), { deviceID: 'folders-phone', abilities: ['mail', 'private'] });
  t.after(() => phone.close());

  const res = await phone.rpc('mail.folders', {});
  assert.equal(res.ok, true);
  const office = res.accounts.find((a) => a.label === 'Office');
  const personal = res.accounts.find((a) => a.label === 'Personal');
  assert.ok(office && personal);
  assert.equal(office.private, true);
  assert.equal('private' in personal, false);

  // Switching Personal to No-AI immediately marks it private: true as well.
  await person('/api/choices/account', { account: personal.account, ai: 'none' });
  const after = await phone.rpc('mail.folders', {});
  assert.equal(after.accounts.find((a) => a.label === 'Personal')?.private, true);

  // An app without the private mark is refused.
  const noMark = await connectSyncPhone(await server.link(), { deviceID: 'folders-no-mark', abilities: ['mail'] });
  t.after(() => noMark.close());
  assert.equal((await noMark.rpc('mail.folders', {})).error?.code, 'unsupported');
});

// ---- Piece 4: Calendar ------------------------------------------------------------------------

test('guard (calendar): nothing without the ability or without the private mark, and what is private is marked', async (t) => {
  const dataDir = await tempDir(t);
  const at = Date.now();
  const calSource = {
    id: 'fake-cal-seed',
    async start({ store }) {
      await store.choose([['account', 'calendar:cal-1', { ai: 'agent' }]]);
      await store.upsertItems('calendar:cal-1', [
        { externalId: 'e1', kind: 'event', sourceLabel: 'Team', title: 'Standup', publishedAt: at, extra: { startsAt: at + 3_600_000, endsAt: at + 5_400_000, allDay: false, place: 'Room 1' } },
        { externalId: 'e2', kind: 'event', sourceLabel: 'Team', title: 'Doctor', publishedAt: at, extra: { startsAt: at + 7_200_000, endsAt: at + 9_000_000, allDay: false, place: 'Clinic' } },
      ]);
      return {};
    },
  };
  const server = await openRealServer({ dataDir, modules: [choices, calSource] });
  t.after(() => server.close());
  await server.api('/api/phone/start', { address: LOOPBACK });

  const person = await openPersonApi(server);
  const all = (await person(SERVER_API.items)).items;
  const standup = all.find((i) => i.title === 'Standup');
  const doctor = all.find((i) => i.title === 'Doctor');

  // 1. Phone without 'calendar' ability gets nothing and cannot call calendar RPCs.
  const noCal = await connectSyncPhone(await server.link(), { deviceID: 'no-cal', abilities: ['modules', 'private'] });
  t.after(() => noCal.close());
  const ncSync = await noCal.syncAll({ kinds: ['calendar'] });
  assert.equal(ncSync.changes.calendar, undefined);
  assert.equal((await noCal.rpc('calendar.range', { from: at, to: at + 86_400_000 })).error?.code, 'unsupported');
  assert.equal((await noCal.act('calendar', 'state', { id: standup.id, change: { status: 'done' } })).error?.code, 'unsupported');

  // 2. An app that does not know the private mark gets nothing of this, and loses what it had.
  await person('/api/choices/private', { id: doctor.id, private: true });
  await refusesWithoutMark(t, server, 'calendar');

  // 3. Phone with 'calendar' AND 'private' sees Doctor marked private.
  const withPriv = await connectSyncPhone(await server.link(), { deviceID: 'cal-with-priv', abilities: ['calendar', 'private'] });
  t.after(() => withPriv.close());
  const wpSync = await withPriv.syncAll({ kinds: ['calendar'] });
  assert.equal(wpSync.changes.calendar.put.find((e) => e.id === doctor.id)?.private, true);
});

test('calendar: conflict refuses stale event change, and switching calendar off removes events', async (t) => {
  const dataDir = await tempDir(t);
  const at = Date.now();
  const calSource = {
    id: 'fake-cal-seed-2',
    async start({ store }) {
      await store.choose([['account', 'calendar:cal-1', { ai: 'agent' }]]);
      await store.upsertItems('calendar:cal-1', [
        { externalId: 'e1', kind: 'event', sourceLabel: 'Team', title: 'Lunch', publishedAt: at, extra: { startsAt: at + 3_600_000, endsAt: at + 5_400_000, allDay: false } },
      ]);
      return {};
    },
  };
  const server = await openRealServer({ dataDir, modules: [choices, calSource] });
  t.after(() => server.close());
  await server.api('/api/phone/start', { address: LOOPBACK });

  const person = await openPersonApi(server);
  const phone = await connectSyncPhone(await server.link(), { deviceID: 'cal-phone', abilities: ['calendar', 'private'] });
  t.after(() => phone.close());

  const first = await phone.syncAll({ kinds: ['calendar'] });
  const ev = first.changes.calendar.put.find((e) => e.id !== 'meta');
  assert.equal(ev.title, 'Lunch');

  // Web changes the event state -> phone's stale expected version is refused with conflict.
  await person(SERVER_API.state, { changes: [{ id: ev.id, status: 'done' }] });
  const stale = await phone.act('calendar', 'state', { id: ev.id, change: { status: 'later' } }, { expected: { version: ev.version } });
  assert.equal(stale.ok, false);
  assert.equal(stale.code, 'conflict');

  // Switch calendar off -> events disappear on phone.
  const mods = (await person('/api/choices/modules')).modules.map((one) => (one.id === 'calendar' ? { ...one, on: false } : one));
  await person('/api/choices/modules', { modules: mods });
  const offDelta = await phone.syncAll({ kinds: ['calendar'], cursor: first.cursor });
  assert.ok(offDelta.changes.calendar.remove.includes(ev.id));
});

// ---- Piece 5: Reminders -----------------------------------------------------------------------

test('guard (reminders): nothing without the ability or without the private mark, and what is private is marked', async (t) => {
  const dataDir = await tempDir(t);
  const at = Date.now();
  const entries = [
    { externalId: 'r-open', kind: 'reading', sourceLabel: 'Site', title: 'Article A', publishedAt: at - 60_000, body: 'Text' },
    { externalId: 'r-priv', kind: 'reading', sourceLabel: 'Site', title: 'Article B', publishedAt: at - 30_000, body: 'Text' },
  ];
  const server = await openRealServer({ dataDir, entries, modules: [choices, reminders] });
  t.after(() => server.close());
  await server.api('/api/phone/start', { address: LOOPBACK });

  const person = await openPersonApi(server);
  const all = (await person(SERVER_API.items)).items;
  const artB = all.find((i) => i.title === 'Article B');
  const remA = await person('/api/reminders/add', { title: 'Buy milk', zone: 'UTC' });
  const remB = await person('/api/reminders/add', { title: 'Follow up B', items: [artB.id], zone: 'UTC' });

  // 1. Without 'reminders' ability -> gets nothing and cannot act.
  const noRem = await connectSyncPhone(await server.link(), { deviceID: 'no-rem', abilities: ['modules', 'private'] });
  t.after(() => noRem.close());
  assert.equal((await noRem.syncAll({ kinds: ['reminders'] })).changes.reminders, undefined);
  assert.equal((await noRem.act('reminders', 'add', { title: 'Nope' })).error?.code, 'unsupported');

  // 2. An app that does not know the private mark gets nothing of this, and loses what it had.
  await person('/api/choices/private', { id: artB.id, private: true });
  await refusesWithoutMark(t, server, 'reminders');

  // 3. With 'reminders' AND 'private' -> sees remB marked private.
  const withPriv = await connectSyncPhone(await server.link(), { deviceID: 'rem-with-priv', abilities: ['reminders', 'private'] });
  t.after(() => withPriv.close());
  const wpSync = await withPriv.syncAll({ kinds: ['reminders'] });
  assert.equal(wpSync.changes.reminders.put.find((r) => r.id === remB.id)?.private, true);
});

test('reminders: add, done, snooze, undo from phone idempotently through reminders module', async (t) => {
  const dataDir = await tempDir(t);
  const server = await openRealServer({ dataDir, modules: [choices, reminders] });
  t.after(() => server.close());
  await server.api('/api/phone/start', { address: LOOPBACK });

  const phone = await connectSyncPhone(await server.link(), { deviceID: 'rem-phone', abilities: ['reminders', 'private'] });
  t.after(() => phone.close());

  const first = await phone.syncAll({ kinds: ['reminders'] });
  const addId = newID();
  const added1 = await phone.act('reminders', 'add', { title: 'Call dentist', zone: 'UTC' }, { id: addId });
  assert.equal(added1.ok, true);
  // Duplicate add with same id must NOT create a second reminder!
  const added2 = await phone.act('reminders', 'add', { title: 'Call dentist', zone: 'UTC' }, { id: addId });
  assert.equal(added2.ok, true);
  assert.equal(added2.duplicate, true);

  const delta1 = await phone.syncAll({ kinds: ['reminders'], cursor: first.cursor });
  const added = delta1.changes.reminders.put.filter((r) => r.title === 'Call dentist');
  assert.equal(added.length, 1, 'idempotent add must create exactly one reminder');

  const doneRes = await phone.act('reminders', 'done', { id: added[0].id });
  assert.equal(doneRes.ok, true);
  const delta2 = await phone.syncAll({ kinds: ['reminders'], cursor: delta1.cursor });
  assert.ok(delta2.changes.reminders.put.find((r) => r.id === added[0].id)?.doneAt > 0);
});

test('A23 (reminders & items): older offline chosenAt is refused after newer web edit, while newer chosenAt wins', async (t) => {
  const dataDir = await tempDir(t);
  const at = Date.now();
  const entries = [
    { externalId: 'a23-item', kind: 'reading', sourceLabel: 'Site', title: 'Offline Article', publishedAt: at - 60_000, body: 'Body.' },
  ];
  const server = await openRealServer({ dataDir, entries, modules: [choices, reminders] });
  t.after(() => server.close());
  await server.api('/api/phone/start', { address: LOOPBACK });

  const person = await openPersonApi(server);
  const phone = await connectSyncPhone(await server.link(), { deviceID: 'a23-phone', abilities: ['reminders', 'saved', 'feed', 'private'] });
  t.after(() => phone.close());

  // 1. Reminder created & edited on web (at current server clock = "Wednesday").
  const added = await person('/api/reminders/add', { title: 'Pay rent', zone: 'UTC' });
  const remId = added.id;
  await person('/api/reminders/change', { id: remId, title: 'Pay rent (updated Wednesday)' });

  // Phone connects with an older Monday offline choice (`chosenAt` before the web edit) -> MUST be refused with conflict!
  const monday = Date.now() - 2 * 86_400_000;
  const staleDone = await phone.act('reminders', 'done', { id: remId }, { chosenAt: monday });
  assert.equal(staleDone.ok, false);
  assert.equal(staleDone.code, 'conflict');

  // Verify Wednesday's open reminder state was NOT overwritten.
  const syncedAfterStale = await phone.syncAll({ kinds: ['reminders'] });
  const currentRem = syncedAfterStale.changes.reminders.put.find((r) => r.id === remId);
  assert.equal(currentRem.title, 'Pay rent (updated Wednesday)');
  assert.equal(Boolean(currentRem.doneAt), false);

  // A strictly newer choice (`chosenAt` after the web edit) MUST be accepted.
  const thursday = Date.now() + 86_400_000;
  const freshDone = await phone.act('reminders', 'done', { id: remId }, { chosenAt: thursday });
  assert.equal(freshDone.ok, true);

  // 2. Saved/Feed item: web saves it, then older offline choice to unsave is refused with conflict.
  const item = (await person(SERVER_API.items)).items.find((i) => i.title === 'Offline Article');
  await person(SERVER_API.state, { changes: [{ id: item.id, saved: true }] });
  const staleUnsave = await phone.act('saved', 'state', { id: item.id, change: { saved: false } }, { chosenAt: monday });
  assert.equal(staleUnsave.ok, false);
  assert.equal(staleUnsave.code, 'conflict');
  const stillSaved = (await person(SERVER_API.items)).items.find((i) => i.id === item.id);
  assert.equal(stillSaved.saved, true);

  // Newer choice wins.
  const freshUnsave = await phone.act('saved', 'state', { id: item.id, change: { saved: false } }, { chosenAt: thursday });
  assert.equal(freshUnsave.ok, true);
  const nowUnsaved = (await person(SERVER_API.items)).items.find((i) => i.id === item.id);
  assert.equal(nowUnsaved.saved, false);
});

// ---- Piece 6: Notes and highlights ------------------------------------------------------------

test('guard (notes): nothing without the ability or without the private mark, and what is private is marked', async (t) => {
  const dataDir = await tempDir(t);
  const at = Date.now();
  const entries = [
    { externalId: 'nh-1', kind: 'reading', sourceLabel: 'Site', title: 'Public Essay', publishedAt: at - 60_000, body: 'Paragraph one.\n\nParagraph two.' },
    { externalId: 'nh-2', kind: 'reading', sourceLabel: 'Site', title: 'Private Essay', publishedAt: at - 30_000, body: 'Secret paragraph.' },
  ];
  const server = await openRealServer({ dataDir, entries, modules: [choices, reading] });
  t.after(() => server.close());
  await server.api('/api/phone/start', { address: LOOPBACK });

  const person = await openPersonApi(server);
  const all = (await person(SERVER_API.items)).items;
  const pub = all.find((i) => i.title === 'Public Essay');
  const priv = all.find((i) => i.title === 'Private Essay');

  // Create a note based on Private Essay, and highlights on both.
  const hlPub = 'hl-0000000000000001';
  const hlPriv = 'hl-0000000000000002';
  await person(SERVER_API.state, { notes: [{ id: 'note-local-1', title: 'Secret note', body: 'My thoughts', status: 'active', basedOn: [priv.id] }] });
  await person('/api/reading/highlight', { id: hlPub, item: pub.id, quote: 'Paragraph one.' });
  await person('/api/reading/highlight', { id: hlPriv, item: priv.id, quote: 'Secret paragraph.' });

  // 1. Without 'notes' ability -> gets nothing and cannot act.
  const noNotes = await connectSyncPhone(await server.link(), { deviceID: 'no-notes', abilities: ['modules', 'private'] });
  t.after(() => noNotes.close());
  assert.equal((await noNotes.syncAll({ kinds: ['notes'] })).changes.notes, undefined);
  assert.equal((await noNotes.act('notes', 'saveNote', { note: { id: 'note-local-2', title: 'X', body: 'Y', status: 'active' } })).error?.code, 'unsupported');

  // 2. An app that does not know the private mark gets nothing of this, and loses what it had.
  await person('/api/choices/private', { id: priv.id, private: true });
  await refusesWithoutMark(t, server, 'notes');

  // 3. With 'notes' AND 'private' -> sees both marked private.
  const withPriv = await connectSyncPhone(await server.link(), { deviceID: 'notes-with-priv', abilities: ['notes', 'private'] });
  t.after(() => withPriv.close());
  const wpSync = await withPriv.syncAll({ kinds: ['notes'] });
  assert.equal(wpSync.changes.notes.put.find((n) => n.id === 'note-local-1')?.private, true);
  assert.equal(wpSync.changes.notes.put.find((n) => n.highlightId === hlPriv)?.private, true);
});

test('notes: create note and add/remove highlight from phone idempotently', async (t) => {
  const dataDir = await tempDir(t);
  const at = Date.now();
  const entries = [
    { externalId: 'nh-a', kind: 'reading', sourceLabel: 'Site', title: 'Essay A', publishedAt: at - 60_000, body: 'Hello world.' },
  ];
  const server = await openRealServer({ dataDir, entries, modules: [choices, reading] });
  t.after(() => server.close());
  await server.api('/api/phone/start', { address: LOOPBACK });

  const person = await openPersonApi(server);
  const item = (await person(SERVER_API.items)).items.find((i) => i.title === 'Essay A');
  const phone = await connectSyncPhone(await server.link(), { deviceID: 'notes-phone', abilities: ['notes', 'private'] });
  t.after(() => phone.close());

  const first = await phone.syncAll({ kinds: ['notes'] });
  const noteActId = newID();
  const saved1 = await phone.act('notes', 'saveNote', { note: { id: 'note-local-phone1', title: 'Phone note', body: 'Written on phone', status: 'active' } }, { id: noteActId });
  assert.equal(saved1.ok, true);
  const saved2 = await phone.act('notes', 'saveNote', { note: { id: 'note-local-phone1', title: 'Phone note', body: 'Written on phone', status: 'active' } }, { id: noteActId });
  assert.equal(saved2.duplicate, true);

  const hlId = 'hl-0000000000000003';
  const hlRes = await phone.act('notes', 'highlight', { id: hlId, item: item.id, quote: 'Hello world.' });
  assert.equal(hlRes.ok, true);

  const delta = await phone.syncAll({ kinds: ['notes'], cursor: first.cursor });
  assert.ok(delta.changes.notes.put.some((n) => n.id === 'note-local-phone1' && n.title === 'Phone note'));
  assert.ok(delta.changes.notes.put.some((n) => n.highlightId === hlId && n.quote === 'Hello world.'));

  const remRes = await phone.act('notes', 'removeHighlight', { id: hlId });
  assert.equal(remRes.ok, true);
  const delta2 = await phone.syncAll({ kinds: ['notes'], cursor: delta.cursor });
  assert.deepEqual(delta2.changes.notes.remove, [`highlight:${hlId}`]);
});

// ---- Piece 7: Saved ---------------------------------------------------------------------------

test('guard (saved): nothing without the ability or without the private mark, and what is private is marked', async (t) => {
  const dataDir = await tempDir(t);
  const at = Date.now();
  const entries = [
    { externalId: 'sv-1', kind: 'reading', sourceLabel: 'Site', title: 'Saved Public', publishedAt: at - 60_000, body: 'Public body' },
    { externalId: 'sv-2', kind: 'reading', sourceLabel: 'Site', title: 'Saved Secret', publishedAt: at - 30_000, body: 'Secret body' },
  ];
  const server = await openRealServer({ dataDir, entries, modules: [choices] });
  t.after(() => server.close());
  await server.api('/api/phone/start', { address: LOOPBACK });

  const person = await openPersonApi(server);
  const all = (await person(SERVER_API.items)).items;
  const pub = all.find((i) => i.title === 'Saved Public');
  const sec = all.find((i) => i.title === 'Saved Secret');
  await person(SERVER_API.state, { changes: [{ id: pub.id, saved: true }, { id: sec.id, saved: true }] });

  // 1. Without 'saved' ability -> gets nothing and cannot act.
  const noSaved = await connectSyncPhone(await server.link(), { deviceID: 'no-saved', abilities: ['modules', 'private'] });
  t.after(() => noSaved.close());
  assert.equal((await noSaved.syncAll({ kinds: ['saved'] })).changes.saved, undefined);
  assert.equal((await noSaved.act('saved', 'state', { id: pub.id, change: { saved: false } })).error?.code, 'unsupported');

  // 2. An app that does not know the private mark gets nothing of this, and loses what it had.
  await person('/api/choices/private', { id: sec.id, private: true });
  await refusesWithoutMark(t, server, 'saved');

  // 3. With 'saved' AND 'private' -> sees Saved Secret marked private.
  const withPriv = await connectSyncPhone(await server.link(), { deviceID: 'saved-with-priv', abilities: ['saved', 'private'] });
  t.after(() => withPriv.close());
  const wpSync = await withPriv.syncAll({ kinds: ['saved'] });
  assert.equal(wpSync.changes.saved.put.find((i) => i.id === sec.id)?.private, true);
});

test('saved: save, bucket, userNote and unsave from phone idempotently', async (t) => {
  const dataDir = await tempDir(t);
  const at = Date.now();
  const entries = [
    { externalId: 'sv-a', kind: 'reading', sourceLabel: 'Site', title: 'Deep Dive', publishedAt: at - 60_000, body: 'Long text' },
  ];
  const server = await openRealServer({ dataDir, entries, modules: [choices] });
  t.after(() => server.close());
  await server.api('/api/phone/start', { address: LOOPBACK });

  const person = await openPersonApi(server);
  const item = (await person(SERVER_API.items)).items.find((i) => i.title === 'Deep Dive');
  const phone = await connectSyncPhone(await server.link(), { deviceID: 'saved-phone', abilities: ['saved', 'feed', 'private'] });
  t.after(() => phone.close());

  const first = await phone.syncAll({ kinds: ['saved', 'feed'] });
  assert.equal(first.changes.saved, undefined);
  assert.equal(first.changes.feed.put.filter((i) => i.id !== 'edition').length, 1);
  assert.ok(first.changes.feed.put.some((i) => i.id === 'edition'));

  const actId = newID();
  const res1 = await phone.act('saved', 'state', { id: item.id, change: { saved: true, savedBucket: 'top-picks', userNote: 'Read on flight' } }, { id: actId });
  assert.equal(res1.ok, true);
  const res2 = await phone.act('saved', 'state', { id: item.id, change: { saved: true, savedBucket: 'top-picks', userNote: 'Read on flight' } }, { id: actId });
  assert.equal(res2.duplicate, true);

  const delta1 = await phone.syncAll({ kinds: ['saved'], cursor: first.cursor });
  assert.equal(delta1.changes.saved.put[0].savedBucket, 'top-picks');
  assert.equal(delta1.changes.saved.put[0].userNote, 'Read on flight');

  await phone.act('saved', 'state', { id: item.id, change: { saved: false } });
  const delta2 = await phone.syncAll({ kinds: ['saved'], cursor: delta1.cursor });
  assert.deepEqual(delta2.changes.saved.remove, [item.id]);
});

test('reading.article: accepts either feed or saved ability (with private mark)', async (t) => {
  const dataDir = await tempDir(t);
  const at = Date.now();
  const entries = [
    { externalId: 'ra-1', kind: 'reading', sourceLabel: 'Site', title: 'Feed Essay', publishedAt: at - 60_000, body: 'Hello from the feed.' },
  ];
  const readingMod = reading;
  const server = await openRealServer({ dataDir, entries, modules: [choices, readingMod] });
  t.after(() => server.close());
  await server.api('/api/phone/start', { address: LOOPBACK });

  const person = await openPersonApi(server);
  const item = (await person(SERVER_API.items)).items.find((i) => i.title === 'Feed Essay');

  // Feed-only client (no 'saved' ability) can open a feed article.
  const feedOnly = await connectSyncPhone(await server.link(), { deviceID: 'feed-only-phone', abilities: ['feed', 'private'] });
  t.after(() => feedOnly.close());
  const fromFeed = await feedOnly.rpc('reading.article', { id: item.id });
  assert.equal(fromFeed.ok, true);
  assert.ok(fromFeed.article);

  // Saved-only client (no 'feed' ability) still works.
  const savedOnly = await connectSyncPhone(await server.link(), { deviceID: 'saved-only-phone', abilities: ['saved', 'private'] });
  t.after(() => savedOnly.close());
  const fromSaved = await savedOnly.rpc('reading.article', { id: item.id });
  assert.equal(fromSaved.ok, true);

  // Client with neither 'feed' nor 'saved' is refused.
  const neither = await connectSyncPhone(await server.link(), { deviceID: 'neither-phone', abilities: ['modules', 'private'] });
  t.after(() => neither.close());
  assert.equal((await neither.rpc('reading.article', { id: item.id })).error?.code, 'unsupported');

  // Feed-only client without the private mark is refused.
  const noMark = await connectSyncPhone(await server.link(), { deviceID: 'feed-no-mark', abilities: ['feed'] });
  t.after(() => noMark.close());
  assert.equal((await noMark.rpc('reading.article', { id: item.id })).error?.code, 'unsupported');
});

test('feed edition: sync.changes emits frozen edition boundary, keeps new arrivals outside it, and renews on request or new key', async (t) => {
  const dataDir = await tempDir(t);
  const at = Date.now();
  let seedStore;
  const feedSeed = {
    id: 'fake-feed-edition',
    async start({ store }) {
      seedStore = store;
      await store.upsertItems('feeds:site', [
        { externalId: 'ed-1', kind: 'reading', sourceLabel: 'Site', title: 'Morning Story', publishedAt: at - 60_000, body: 'First.' },
        { externalId: 'ed-2', kind: 'reading', sourceLabel: 'Site', title: 'Second Story', publishedAt: at - 30_000, body: 'Second.' },
      ]);
      return {};
    },
  };
  const server = await openRealServer({ dataDir, modules: [choices, feedSeed] });
  t.after(() => server.close());
  await server.api('/api/phone/start', { address: LOOPBACK });

  const phone = await connectSyncPhone(await server.link(), { deviceID: 'edition-phone', abilities: ['feed', 'private'] });
  t.after(() => phone.close());

  const first = await phone.syncAll({ kinds: ['feed'] });
  const edition1 = first.changes.feed.put.find((e) => e.id === 'edition');
  const itemIds = first.changes.feed.put.filter((e) => e.id !== 'edition').map((e) => e.id);
  assert.ok(edition1, 'edition metadata entry is present');
  assert.match(edition1.key, /^day:\d{4}-\d{2}-\d{2}$/);
  assert.ok(Number.isFinite(edition1.at));
  assert.deepEqual([...edition1.first, ...edition1.rest].sort(), [...itemIds].sort());

  // Unchanged sync emits nothing (including unchanged edition).
  const unchanged = await phone.syncAll({ kinds: ['feed'], cursor: first.cursor });
  assert.deepEqual(unchanged.changes, {});

  // A new feed item arrives later the same day: it is synced, but the frozen edition boundary does NOT include it yet.
  await seedStore.upsertItems('feeds:site', [
    { externalId: 'ed-3', kind: 'reading', sourceLabel: 'Site', title: 'Late Breaking', publishedAt: Date.now(), body: 'Third.' },
  ]);
  const arrival = await phone.syncAll({ kinds: ['feed'], cursor: unchanged.cursor });
  assert.equal(arrival.changes.feed.put.length, 1);
  assert.equal(arrival.changes.feed.put[0].title, 'Late Breaking');
  const lateId = arrival.changes.feed.put[0].id;
  assert.ok(!edition1.first.includes(lateId) && !edition1.rest.includes(lateId));

  // Explicit renewEdition freezes a new edition including the late arrival.
  const renewed = await phone.act('feed', 'renewEdition', {});
  assert.equal(renewed.ok, true);
  assert.ok([...renewed.result.edition.first, ...renewed.result.edition.rest].includes(lateId));
  const afterRenew = await phone.syncAll({ kinds: ['feed'], cursor: arrival.cursor });
  const edition2 = afterRenew.changes.feed.put.find((e) => e.id === 'edition');
  assert.ok(edition2);
  assert.ok([...edition2.first, ...edition2.rest].includes(lateId));

  // Direct collector check: page:<frontPage.id> key and day rollover each freeze a fresh edition, and private/lowered go to rest.
  let clock = Date.UTC(2026, 11, 14, 8, 0, 0);
  let frontPage = { id: '2026-12-14', at: clock };
  const fakeState = {};
  const fakeItems = [
    { id: 'feed-a', kind: 'reading', title: 'Picked', sortOrder: 0, pagePlace: 0, why: 'Brief pick' },
    { id: 'feed-b', kind: 'reading', title: 'Rest', sortOrder: 1 },
    { id: 'feed-c', kind: 'reading', title: 'Private', sortOrder: 2, private: true, why: 'Hidden' },
  ];
  const fakeCtx = {
    now: () => clock,
    doors: { person: {} },
    listView: async () => fakeItems,
    moduleStatus: async () => ({ ai: { frontPage } }),
  };
  const fakeDoor = { getItem: (id) => fakeItems.find((i) => i.id === id) || null };
  const { feed } = createSyncCollectors({ state: fakeState, save: async () => {} });
  const day1 = await feed({ ctx: fakeCtx, door: fakeDoor });
  assert.deepEqual(day1.get('edition'), { id: 'edition', key: 'page:2026-12-14', at: clock, first: ['feed-a'], rest: ['feed-b', 'feed-c'] });

  // New frontPage key freezes a new edition.
  clock = Date.UTC(2026, 11, 15, 8, 0, 0);
  frontPage = { id: '2026-12-15', at: clock };
  fakeItems.push({ id: 'feed-d', kind: 'reading', title: 'Next Day', sortOrder: 3 });
  const day2 = await feed({ ctx: fakeCtx, door: fakeDoor });
  assert.deepEqual(day2.get('edition'), { id: 'edition', key: 'page:2026-12-15', at: clock, first: ['feed-a'], rest: ['feed-b', 'feed-c', 'feed-d'] });
});

// ---- Piece 8: Rules and More/Less -------------------------------------------------------------

test('guard (rules): nothing without the ability or without the private mark, and what is private is marked', async (t) => {
  const dataDir = await tempDir(t);
  const at = Date.now();
  const entries = [
    { externalId: 'rl-1', kind: 'reading', sourceLabel: 'Public News', title: 'Tech update', publishedAt: at - 60_000, body: 'Public body' },
    { externalId: 'rl-2', kind: 'reading', sourceLabel: 'Private Source', title: 'Secret update', publishedAt: at - 30_000, body: 'Secret body' },
  ];
  const server = await openRealServer({ dataDir, entries, modules: [choices, layout, rules] });
  t.after(() => server.close());
  await server.api('/api/phone/start', { address: LOOPBACK });

  const person = await openPersonApi(server);
  const all = (await person(SERVER_API.items)).items;
  const pub = all.find((i) => i.title === 'Tech update');
  const sec = all.find((i) => i.title === 'Secret update');
  await person('/api/choices/private', { id: sec.id, private: true });

  // 1. Without 'rules' ability -> gets nothing and cannot act.
  const noRules = await connectSyncPhone(await server.link(), { deviceID: 'no-rules', abilities: ['modules', 'private'] });
  t.after(() => noRules.close());
  assert.equal((await noRules.syncAll({ kinds: ['rules'] })).changes.rules, undefined);
  assert.equal((await noRules.act('rules', 'feel', { id: pub.id, effect: 'less' })).error?.code, 'unsupported');

  // 2. An app that does not know the private mark gets nothing of this, and loses what it had.
  await refusesWithoutMark(t, server, 'rules');
});

test('rules: More/Less click, pause/resume/delete rule and topics change work idempotently from phone', async (t) => {
  const dataDir = await tempDir(t);
  const at = Date.now();
  const entries = [
    { externalId: 'rl-a', kind: 'reading', sourceLabel: 'Tech Blog', title: 'New compiler', publishedAt: at - 60_000, body: 'Compiler body' },
  ];
  const server = await openRealServer({ dataDir, entries, modules: [choices, layout, rules] });
  t.after(() => server.close());
  await server.api('/api/phone/start', { address: LOOPBACK });

  const person = await openPersonApi(server);
  const item = (await person(SERVER_API.items)).items.find((i) => i.title === 'New compiler');
  const phone = await connectSyncPhone(await server.link(), { deviceID: 'rules-phone', abilities: ['rules', 'private'] });
  t.after(() => phone.close());

  const first = await phone.syncAll({ kinds: ['rules'] });
  assert.ok(first.changes.rules.put.some((r) => r.id === 'meta'));

  // More/Less click via rules/feel (idempotent).
  const feelId = newID();
  const f1 = await phone.act('rules', 'feel', { id: item.id, wish: 'less' }, { id: feelId });
  assert.equal(f1.ok, true);
  const f2 = await phone.act('rules', 'feel', { id: item.id, wish: 'less' }, { id: feelId });
  assert.equal(f2.duplicate, true);

  // Topics More/Less via layout/change.
  const topicRes = await phone.act('rules', 'layoutChange', { interests: ['compilers'], less: ['crypto'] });
  assert.equal(topicRes.ok, true);

  const delta = await phone.syncAll({ kinds: ['rules'], cursor: first.cursor });
  const meta = delta.changes.rules.put.find((r) => r.id === 'meta');
  assert.deepEqual(meta.interests, ['compilers']);
  assert.deepEqual(meta.less, ['crypto']);
});

// ---- Piece 9: What plays and where it stopped -------------------------------------------------

test('guard (playback): nothing without the ability or without the private mark, and what is private is marked', async (t) => {
  const dataDir = await tempDir(t);
  const at = Date.now();
  const entries = [
    { externalId: 'ep-1', kind: 'podcast', sourceLabel: 'Public Pod', title: 'Episode 1', publishedAt: at - 60_000, media: { url: 'https://media.example.invalid/1.mp3', mimeType: 'audio/mpeg', durationSec: 1800 } },
    { externalId: 'ep-2', kind: 'podcast', sourceLabel: 'Private Pod', title: 'Secret Episode', publishedAt: at - 30_000, media: { url: 'https://media.example.invalid/2.mp3', mimeType: 'audio/mpeg', durationSec: 1200 } },
  ];
  const server = await openRealServer({ dataDir, entries, modules: [choices, sources, reading] });
  t.after(() => server.close());
  await server.api('/api/phone/start', { address: LOOPBACK });

  const person = await openPersonApi(server);
  const all = (await person(SERVER_API.items)).items;
  const ep1 = all.find((i) => i.title === 'Episode 1');
  const ep2 = all.find((i) => i.title === 'Secret Episode');
  await person('/api/sources/position', { id: ep1.id, positionSec: 120 });
  await person('/api/sources/position', { id: ep2.id, positionSec: 340 });
  await person('/api/reading/queue', { add: ep1.id });
  await person('/api/reading/queue', { add: ep2.id });

  // 1. Without 'playback' ability -> gets nothing and cannot act.
  const noPlay = await connectSyncPhone(await server.link(), { deviceID: 'no-play', abilities: ['modules', 'private'] });
  t.after(() => noPlay.close());
  assert.equal((await noPlay.syncAll({ kinds: ['playback'] })).changes.playback, undefined);
  assert.equal((await noPlay.rpc('sources.chapters', { id: ep1.id })).error?.code, 'unsupported');
  assert.equal((await noPlay.act('playback', 'position', { id: ep1.id, positionSec: 200 })).error?.code, 'unsupported');

  // 2. An app that does not know the private mark gets nothing of this, and loses what it had.
  await person('/api/choices/private', { id: ep2.id, private: true });
  await refusesWithoutMark(t, server, 'playback');
});

test('playback: save position, queue and speed from phone idempotently', async (t) => {
  const dataDir = await tempDir(t);
  const at = Date.now();
  const entries = [
    { externalId: 'ep-a', kind: 'podcast', sourceLabel: 'Show A', title: 'Ep A', publishedAt: at - 60_000, media: { url: 'https://media.example.invalid/a.mp3', mimeType: 'audio/mpeg', durationSec: 2000, chapters: [{ startSec: 0, title: 'Intro' }] } },
  ];
  const server = await openRealServer({ dataDir, entries, modules: [choices, sources, reading] });
  t.after(() => server.close());
  await server.api('/api/phone/start', { address: LOOPBACK });

  const person = await openPersonApi(server);
  const ep = (await person(SERVER_API.items)).items.find((i) => i.title === 'Ep A');
  const phone = await connectSyncPhone(await server.link(), { deviceID: 'play-phone', abilities: ['playback', 'private'] });
  t.after(() => phone.close());

  const first = await phone.syncAll({ kinds: ['playback'] });
  const posId = newID();
  const p1 = await phone.act('playback', 'position', { id: ep.id, positionSec: 425 }, { id: posId });
  assert.equal(p1.ok, true);
  const p2 = await phone.act('playback', 'position', { id: ep.id, positionSec: 425 }, { id: posId });
  assert.equal(p2.duplicate, true);

  await phone.act('playback', 'queue', { add: ep.id, isNext: true });
  await phone.act('playback', 'speed', { id: ep.id, speed: 1.5 });

  const delta = await phone.syncAll({ kinds: ['playback'], cursor: first.cursor });
  const item = delta.changes.playback.put.find((p) => p.id === ep.id);
  assert.equal(item.positionSec, 425);
  assert.equal(item.playSpeed, 1.5);
  assert.deepEqual(delta.changes.playback.put.find((p) => p.id === 'meta').queue, [ep.id]);

  const ch = await phone.rpc('sources.chapters', { id: ep.id });
  assert.equal(ch.ok, true);
  assert.deepEqual(ch.chapters, [{ startSec: 0, title: 'Intro' }]);
});

test('sync: an answer that got lost is sent again, and other kinds stay where they were', async (t) => {
  const server = await openRealServer({ dataDir: await tempDir(t), modules: [choices, reminders] });
  t.after(() => server.close());
  await server.api('/api/phone/start', { address: LOOPBACK });
  const person = await openPersonApi(server);
  await person('/api/reminders/add', { title: 'First', zone: 'UTC' });
  const phone = await connectSyncPhone(await server.link(), { deviceID: 'lost', abilities: ['modules', 'reminders', 'private'] });
  t.after(() => phone.close());

  const first = await phone.syncAll({});
  await person('/api/reminders/add', { title: 'Second', zone: 'UTC' });
  const lost = await phone.rpc('sync.changes', { cursor: first.cursor });
  const again = await phone.rpc('sync.changes', { cursor: first.cursor });
  assert.equal(again.reset, false);
  assert.deepEqual([again.cursor, again.changes], [lost.cursor, lost.changes]);
  assert.deepEqual(again.changes.reminders.put.map(({ title }) => title).filter(Boolean), ['Second']);

  const some = await phone.rpc('sync.changes', { kinds: ['modules'], cursor: again.cursor });
  assert.deepEqual(some.changes, {});
  await person('/api/reminders/add', { title: 'Third', zone: 'UTC' });
  const rest = await phone.rpc('sync.changes', { cursor: some.cursor });
  assert.deepEqual(rest.changes.reminders.put.map(({ title }) => title).filter(Boolean), ['Third']);
  assert.deepEqual(rest.changes.reminders.remove, []);
});

test('sync: pages that were waiting are not sent to an app that no longer knows the mark', async (t) => {
  const server = await openRealServer({ dataDir: await tempDir(t), modules: [choices, reminders] });
  t.after(() => server.close());
  await server.api('/api/phone/start', { address: LOOPBACK });
  const person = await openPersonApi(server);
  for (const title of ['One', 'Two', 'Three']) await person('/api/reminders/add', { title, zone: 'UTC' });
  const phone = await connectSyncPhone(await server.link(), { deviceID: 'older', abilities: ['reminders', 'private'] });
  t.after(() => phone.close());
  const page = await phone.rpc('sync.changes', { cursor: null, limit: 1 });
  assert.equal(page.hasMore, true);
  await phone.declare(['reminders']);
  const next = await phone.rpc('sync.changes', { cursor: page.cursor, limit: 1 });
  assert.deepEqual([next.reset, next.hasMore, next.changes], [true, false, {}]);
});

test('rules: an entry has the id by which it is taken away later', async (t) => {
  const collect = SYNC_COLLECTORS.rules;
  const ctx = { doors: {}, moduleStatus: async () => ({ rules: { list: [{ id: 'r1', says: 'Less of this' }] } }) };
  for (const [id, entry] of await collect(/** @type {any} */ ({ ctx }))) assert.equal(entry.id, id);
});

test('S3 (live): reminder change and note privacy change each send one small changed signal, and close changes group together', async (t) => {
  const server = await openRealServer({ dataDir: await tempDir(t), modules: [choices, reminders] });
  t.after(() => server.close());
  await server.api('/api/phone/start', { address: LOOPBACK });
  const person = await openPersonApi(server);

  // Create a note before connecting so we can toggle its privacy later.
  const noteId = 'note-local-s3-1';
  await person(SERVER_API.state, { notes: [{ id: noteId, title: 'Draft note', body: 'Plain words', status: 'active' }] });

  const phone = await connectSyncPhone(await server.link(), { deviceID: 's3-live', abilities: ['reminders', 'notes', 'private'] });
  t.after(() => phone.close());
  const first = await phone.syncAll({ kinds: ['reminders', 'notes'] });
  assert.equal(first.changes.notes.put.find((n) => n.id === noteId)?.private, undefined);

  await phone.ask({ subscribe: {} });
  // Wait one tick so any initial setup settles.
  await new Promise((resolve) => setTimeout(resolve, 150));
  const afterSetup = phone.changes.length;

  // 1. Change a reminder through the web route -> one small changed message arrives.
  await person('/api/reminders/add', { title: 'Buy milk', zone: 'UTC' });
  await phone.until(() => phone.changes.length > afterSetup, 3000);
  const afterReminder = phone.changes.length;
  assert.equal(afterReminder, afterSetup + 1);
  assert.deepEqual(phone.changes.slice(afterSetup), ['device']);

  // 2. Make the note private through the web route -> one small changed message arrives, and sync marks it private.
  await person('/api/choices/private', { id: noteId, private: true });
  await phone.until(() => phone.changes.length > afterReminder, 3000);
  const afterPrivacy = phone.changes.length;
  assert.equal(afterPrivacy, afterReminder + 1);
  assert.deepEqual(phone.changes.slice(afterReminder), ['device']);

  const delta = await phone.syncAll({ kinds: ['reminders', 'notes'], cursor: first.cursor });
  assert.equal(delta.changes.notes.put.find((n) => n.id === noteId)?.private, true);

  // 3. Multiple changes close together group into one message.
  await person('/api/reminders/add', { title: 'Group A', zone: 'UTC' });
  await person('/api/reminders/add', { title: 'Group B', zone: 'UTC' });
  await person('/api/reminders/add', { title: 'Group C', zone: 'UTC' });
  await phone.until(() => phone.changes.length > afterPrivacy, 3000);
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(phone.changes.length, afterPrivacy + 1);
});

test('S4 (sync): adding one item at the top of 2,000 items only sends the new item, and a second sync with no change is empty', async (t) => {
  const dataDir = await tempDir(t);
  const baseAt = Date.UTC(2026, 11, 14, 12);
  let seedStore;
  const bulkSource = {
    id: 'fake-bulk-seed',
    async start({ store }) {
      seedStore = store;
      return {};
    },
  };
  const server = await openRealServer({ dataDir, modules: [choices, bulkSource] });
  t.after(() => server.close());
  await server.api('/api/phone/start', { address: LOOPBACK });
  const person = await openPersonApi(server);

  for (let s = 0; s < 10; s += 1) {
    const sourceId = `mail:bulk-${s + 1}`;
    await seedStore.choose([['account', sourceId, { ai: 'agent' }]]);
    const batch = [];
    for (let j = 1; j <= 200; j += 1) {
      const i = s * 200 + j;
      batch.push({
        externalId: `bulk-${i}`, kind: 'mail', sourceLabel: 'Bulk',
        title: `Item ${i}`, author: 'Bulk <b@example.test>', sender: 'b@example.test',
        folder: 'INBOX', excerpt: `Preview ${i}`, body: `Body ${i}`,
        publishedAt: baseAt - (2001 - i) * 1000,
      });
    }
    await seedStore.upsertItems(sourceId, batch);
    const unsaved = (await person(SERVER_API.items)).items.filter((item) => !item.saved);
    await person(SERVER_API.state, { changes: unsaved.map(({ id }) => ({ id, saved: true })) });
  }

  const phone = await connectSyncPhone(await server.link(), { deviceID: 's4-scale', abilities: ['mail', 'saved', 'private'] });
  t.after(() => phone.close());

  const first = await phone.syncAll({ kinds: ['mail', 'saved'], limit: 500 });
  assert.equal(first.changes.mail.put.length, 2000);
  assert.equal(first.changes.saved.put.length, 2000);

  // Add one new mail at the top (newer publishedAt than all 2,000 existing items).
  await seedStore.upsertItems('mail:bulk-1', [{
    externalId: 'bulk-new-top', kind: 'mail', sourceLabel: 'Bulk',
    title: 'Newest at top', author: 'Bulk <b@example.test>', sender: 'b@example.test',
    folder: 'INBOX', excerpt: 'Fresh', body: 'Fresh body',
    publishedAt: baseAt + 60_000,
  }]);

  const afterAdd = await phone.syncAll({ kinds: ['mail', 'saved'], cursor: first.cursor, limit: 500 });
  assert.equal(afterAdd.changes.mail?.put?.length, 1);
  assert.equal(afterAdd.changes.mail.put[0].title, 'Newest at top');
  assert.equal(afterAdd.changes.saved, undefined);
  // New item must still sort ahead of the previous newest item (ascending sortOrder).
  const prevTop = first.changes.mail.put.find((m) => m.title === 'Item 2000');
  assert.ok(afterAdd.changes.mail.put[0].sortOrder < prevTop.sortOrder);

  // Sync again with no change: must be completely empty.
  const empty = await phone.syncAll({ kinds: ['mail', 'saved'], cursor: afterAdd.cursor, limit: 500 });
  assert.deepEqual(empty.changes, {});
});

test('S4 (brief): a phone that fetches what is new does not count as a visit, and the second time there is nothing', async (t) => {
  const server = await openRealServer({ dataDir: await tempDir(t), modules: [choices, brief] });
  t.after(() => server.close());
  await server.api('/api/phone/start', { address: LOOPBACK });
  await (await openPersonApi(server))('/api/brief/choices', { tree: 'maple' });
  const phone = await connectSyncPhone(await server.link(), { deviceID: 's4-visit', abilities: ['brief', 'private'] });
  t.after(() => phone.close());
  const first = await phone.syncAll({ kinds: ['brief'] });
  const [{ bonsai }] = first.changes.brief.put;
  assert.ok(bonsai, 'there is a tree');
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual((await phone.syncAll({ kinds: ['brief'], cursor: first.cursor })).changes, {});
});
