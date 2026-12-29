/**
 * The guard. One rare word is in everything that is private, and it is looked for in everything that leaves for an AI,
 * an agent, the phone, the log or the tables of learning. See server-guard-helpers.mjs for what has to be listed there.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { createConfigFile } from '../server/config.mjs';
import { itemIdOf } from '../server/item-id.mjs';
import { OWN_ROUTES } from '../server/live-server.mjs';
import { createTools } from '../server/mcp/tools.mjs';
import { createExperience } from '../server/modules/ai/experience.mjs';
import { createAiModule } from '../server/modules/ai/index.mjs';
import { createSender, JOBS } from '../server/modules/ai/jobs.mjs';
import { createCalendarModule } from '../server/modules/calendar/index.mjs';
import { MODULES } from '../server/modules/index.mjs';
import { createMailModule } from '../server/modules/mail/index.mjs';
import { createPhoneModule } from '../server/modules/phone/index.mjs';
import { createSocialActionsModule } from '../server/modules/social-actions/index.mjs';
import { createTaskAppsModule } from '../server/modules/task-apps/index.mjs';
import { connectPhone } from './phone-link/node-phone.mjs';
import { article, HOME, ok, WORK } from './server-choices-helpers.mjs';
import { compareDoors, KNOWN_JOBS, KNOWN_ROUTES, KNOWN_TOOLS, WORD } from './server-guard-helpers.mjs';
import { fakeCredentials, message, PASSWORD, startImap, until, USER } from './server-mail-helpers.mjs';
import { importKeyring } from '../server/phone/keyring.mjs';
import { encodePairingLink } from '../server/phone/pairing.mjs';
import { imapTime } from './mail-server.mjs';
import { rss } from './server-sources-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';
import { connect } from './server-tell-agent-helpers.mjs';

const SERVER = new URL('../server/', import.meta.url);
const T0 = Date.now() - 3_600_000;
const HOLIDAYS = { id: 'c'.repeat(12), type: 'calendar', label: 'Holidays' };
const OPEN_FEED = { url: 'https://site.example/feed', title: 'Site' };
const SECRET_FEED = { url: `https://${WORD}.example/feed`, title: `The ${WORD} paper`, module: 'podcasts' };
/** Where only one item of the feed is private, and its name is not. */
const CAST = { url: 'https://cast.example/feed', title: 'Cast', module: 'podcasts' };
const CLAUDE = { type: 'cli', cli: 'claude', model: 'default', effort: 'low' };
const TEXT = `Everything about ${WORD} in a long text. `.repeat(40);
const hides = (text) => !text.toLowerCase().includes(WORD);

/** The server as it runs, apart from the network, the credential store and the model. */
function realModules({ asked = [], routes = [], extra = [], found = {} } = {}) {
  const credentials = fakeCredentials();
  const askClaude = async ({ systemPrompt, prompt }) => {
    asked.push(`${systemPrompt}\n${prompt}`);
    return { text: JSON.stringify({ items: (JSON.parse(prompt).items || []).map(({ n, ...item }) => ({ n, importance: 60, summary: 'A summary.', subjects: [hides(JSON.stringify(item)) ? 'boat' : WORD] })) }) };
  };
  const ours = {
    mail: createMailModule({ credentials }), calendar: createCalendarModule({ credentials }), phone: createPhoneModule({ addresses: () => [] }),
    'task-apps': createTaskAppsModule({ credentials, appleRemindersAvailable: false }),
    'social-actions': createSocialActionsModule({ credentials }),
    ai: createAiModule({ askClaude, credentials, checkKey: async () => {}, detect: async () => ({ clis: [], local: [] }), tickMs: 20, quietMs: 0, minBatch: 1, settleMs: 0 }),
  };
  return [...MODULES.map((one) => ours[one.id] || one), ...extra].map(({ id, start }) => ({
    id,
    async start(ctx) {
      if (ctx.mailbox) found.mailbox = ctx.mailbox;
      const running = await start(ctx);
      routes.push(...(running.routes || []));
      return running;
    },
  }));
}

/**
 * A mail with a note and an event made from it, an event of a calendar, and an article, all with the word.
 * @param {any} app @param {{ url: string, module: string }} cast   The feed with the podcast
 */
async function fill({ store, doors }, cast, mailbox) {
  const letter = { externalId: 'm1', kind: 'mail', sourceLabel: 'Home', title: `About ${WORD}`, author: `Dr ${WORD} <ada@${WORD}.example>`, sender: `ada@${WORD}.example`, folder: 'INBOX', thread: ['t1'], body: TEXT, publishedAt: T0, extra: { attachments: `${WORD}.pdf (12 KB)` } };
  await store.upsertItems(`mail:${HOME.id}`, [letter]);
  // The same mail where it lies in the mailbox, with more than the item has.
  const person = { name: `Dr ${WORD}`, address: `ada@${WORD}.example` };
  mailbox.saveFolders(`mail:${HOME.id}`, [{ path: 'INBOX', name: 'Inbox', role: 'inbox' }, { path: WORD, name: WORD, role: 'archive' }]);
  for (const folder of ['INBOX', WORD]) {
    mailbox.add(`mail:${HOME.id}`, folder, [{ uid: 1, id: itemIdOf(`mail:${HOME.id}`, 'm1'), at: T0, isSeen: false, isAnswered: false, thread: ['t1'], data: { externalId: 'm1', title: `About ${WORD}`, author: `Dr ${WORD}`, from: person, to: [person], cc: [], excerpt: TEXT, text: TEXT, files: [{ name: `${WORD}.pdf`, bytes: 5, mime: 'application/pdf' }], messageId: '' } }]);
  }
  const idOf = (kind) => doors.person.listItems([OPEN_FEED, cast]).find((item) => item.kind === kind && !hides(item.title))?.id;
  const mailId = idOf('mail');
  await store.upsertItems(`calendar:${HOLIDAYS.id}`, [{ externalId: 'e1', kind: 'event', sourceLabel: 'Holidays', title: `Visit ${WORD}`, body: TEXT, publishedAt: T0, basedOn: [mailId], extra: { location: WORD, startsAt: Date.now() + 3_600_000, endsAt: Date.now() + 7_200_000 } }]);
  await doors.person.applyChanges({ notes: [{ id: 'note-local-1', title: `Ask ${WORD}`, body: TEXT, status: 'active', basedOn: [mailId] }] }, { by: 'person' });
  await store.recordFetch(OPEN_FEED.url, [1, 2, 3, 4, 5].map((n) => article(n, { body: 'Plain words about boats. '.repeat(60), publishedAt: T0 - n })).concat(article(9, { title: `News of ${WORD}`, author: WORD, body: TEXT, publishedAt: T0 })), ok);
  await store.recordFetch(cast.url, [article(1, { guid: 's1', url: `https://${WORD}.example/1`, title: `Talk on ${WORD}`, body: TEXT, kind: 'podcast', publishedAt: T0, media: { url: `https://${WORD}.example/1.mp3`, mimeType: 'audio/mpeg', durationSec: 60 } })], { ...ok, module: cast.module });
  return { mail: mailId, event: idOf('event'), note: 'note-local-1', article: idOf('reading'), podcast: idOf('podcast') };
}

const choose = async (app, route, body) => assert.equal((await app.person(`/api/choices/${route}`, body)).status, 200, JSON.stringify(body));
const openAccounts = async (app) => { for (const { id } of [HOME, WORK, HOLIDAYS]) await choose(app, 'account', { account: id, ai: 'agent' }); };

/** How each thing became private. `accounts` and `sources` are those that an agent may not know. */
const WAYS = {
  'a mark': async (app, ids) => {
    await openAccounts(app);
    for (const name of ['mail', 'article', 'podcast']) await choose(app, 'private', { id: ids[name], private: true });
    return { feeds: [] };
  },
  'a rule': async (app, ids) => {
    await openAccounts(app);
    await choose(app, 'private', { id: ids.mail, private: true, alwaysFor: 'domain' });
    await choose(app, 'private', { id: ids.podcast, private: true, alwaysFor: 'sender' });
    await choose(app, 'private', { id: ids.article, private: true });
    return { feeds: [SECRET_FEED.url] };
  },
  'the account': async (app, ids) => {
    for (const name of ['article', 'podcast']) await choose(app, 'private', { id: ids[name], private: true });
    return { feeds: [], accounts: [HOME.id, HOLIDAYS.id, `mail:${HOME.id}`] };
  },
  'switching it off': async (app, ids) => {
    // Off before anything is listed: what was made while something was on stays for when it comes back.
    await app.switchOff('mail', 'calendar', 'notes', 'podcasts');
    await choose(app, 'private', { id: ids.article, private: true });
    await openAccounts(app);
    return { feeds: [SECRET_FEED.url], accounts: [HOME.id, HOLIDAYS.id] };
  },
};

/** Everything the person can do with an item, so that learning has something to learn from. */
async function useAll(app, ids) {
  await app.person('/api/reminders/add', { title: `Answer ${WORD}`, note: WORD, items: [ids.mail], day: '2026-12-12' });
  for (const id of Object.values(ids)) {
    await app.person('/api/items/state', { changes: [{ id, saved: true, read: true }] });
    await app.person('/api/ai/mattered', { id });
    await app.person('/api/ai/visit', { id, opened: true, focus: true, fullText: true, readRatio: 0.9, seenRatio: 1, endReached: true });
    await app.person('/api/ai/summary', { id, viewer: 'person-tab', itemSummary: true, detail: true });
  }
  await app.person('/api/ai/front-page', { reason: 'open' });
}

/** What an agent gets from every route and every tool. @returns {Promise<Record<string, string>>} */
async function askEverything(t, app, ids, { canChange = true } = {}) {
  const answers = {};
  // Saying back an id that was asked for tells nothing.
  const withoutIds = (text) => ids.reduce((all, id) => all.replaceAll(id, 'ID'), text);
  for (const [name, { requests = () => [{}] }] of Object.entries(KNOWN_ROUTES)) {
    // An agent may mark something private, and remove a source that it knows.
    if (!canChange && name.startsWith('POST')) continue;
    const [method, pathname] = name.split(' ');
    // Waits for something to happen. It answers with a number.
    if (pathname === '/api/phone/wait') continue;
    for (const request of requests(ids)) {
      const { status, text } = method === 'GET' ? await app.agent(`${pathname}?${new URLSearchParams(request)}`) : await app.agent(pathname, request);
      assert.notEqual(status, 500, `${name} ${text}`);
      answers[name] = `${answers[name] || ''}\n${withoutIds(text)}`;
    }
  }
  const agent = connect(t, app.dataDir);
  for (const [name, { requests = () => [{}] }] of Object.entries(KNOWN_TOOLS)) {
    for (const request of requests(ids)) {
      const { text, data } = await agent.call(name, request);
      if (name === 'list_feed_stories') assert.ok(Array.isArray(data?.stories), text);
      answers[name] = `${answers[name] || ''}\n${withoutIds(text)}`;
    }
  }
  return answers;
}

/** All that the phone can read. It has an app of today, which does not know the mark. */
async function askPhone(t, app) {
  assert.equal((await app.person('/api/phone/start', { address: '127.0.0.1' })).status, 200);
  const folder = path.join(app.dataDir, 'modules');
  const state = JSON.parse(await fs.readFile(path.join(folder, 'phone.json'), 'utf8'));
  const ring = importKeyring(await fs.readFile(path.join(folder, 'phone.key')));
  const phone = await connectPhone(encodePairingLink({ host: state.address, port: state.port, macID: state.macID, macName: 'Test', ring }));
  t.after(() => phone.close());
  await phone.ask({ subscribe: {} });
  await phone.until(async () => phone.get('reading'));
  const lists = {};
  for (const kind of ['reading', 'brief', 'text', 'device']) lists[kind] = await phone.list(kind);
  return JSON.stringify(lists);
}

function readLearning(dataDir) {
  const db = new DatabaseSync(path.join(dataDir, 'counterphase.db'), { readOnly: true });
  try {
    return Object.fromEntries(['ai_results', 'ai_signals', 'ai_state', 'taste_things', 'taste_links', 'taste_choices', 'local_labels'].map((table) => [table, JSON.stringify(db.prepare(`SELECT * FROM ${table}`).all())])
      .concat([['based_on', JSON.stringify(db.prepare("SELECT * FROM based_on WHERE type NOT IN ('note', 'event')").all())]]));
  } finally {
    db.close();
  }
}

/** A whole server with the word in it, made private by `way`, used by the person and read by everybody else. */
async function run(t, way, cast, options) {
  const asked = [];
  const found = {};
  const log = [];
  for (const name of ['log', 'info', 'warn', 'error']) t.mock.method(console, name, (...parts) => log.push(parts.join(' ')));
  const app = await openReaders(t, { feeds: [OPEN_FEED, cast], accounts: [HOME, WORK, HOLIDAYS], modules: realModules({ asked, found }).filter(({ id }) => id !== 'choices') });
  const ids = await fill(app, cast, found.mailbox);
  assert.ok(Object.values(ids).every(Boolean), JSON.stringify(ids));
  const { feeds, accounts = [] } = await way(app, ids);
  // Only now, because what an AI read before is another test: server-forget-private.test.mjs.
  const config = createConfigFile(app.dataDir);
  await config.write({ ...(await config.read()), ai: CLAUDE });
  await app.person('/api/items');
  await until(() => asked.length > 0, 'the AI');
  await useAll(app, ids);
  const person = (await app.person('/api/items')).text;
  const phone = await askPhone(t, app);
  const agent = await askEverything(t, app, [...Object.values(ids), ...accounts, ...feeds], options);
  await new Promise((resolve) => setTimeout(resolve, 1200));
  await app.close();
  return { asked: asked.join('\n'), agent, phone, person, log: [...log, ...app.warnings].join('\n'), learning: readLearning(app.dataDir), ids };
}

test('the guard finds the word everywhere when nothing is private', async (t) => {
  // Otherwise the tests below would say nothing.
  const { asked, agent, phone, person, learning, ids } = await run(t, async (app) => {
    await openAccounts(app);
    return { feeds: [] };
  }, SECRET_FEED, { canChange: false });
  assert.ok(!hides(asked), 'AI');
  for (const name of ['GET /api/items', 'feed_overview', 'list_feed_stories', 'list_items', 'search_items', 'open_item', 'list_sources', 'GET /api/sources/list']) assert.ok(!hides(agent[name]), `${name} ${agent[name]}`);
  for (const text of [person, phone, learning.ai_signals]) assert.ok(!hides(text));
  assert.ok(learning.ai_results.includes(ids.article) && learning.ai_signals.includes(ids.mail));
});

for (const [name, way] of Object.entries(WAYS)) {
  test(`private by ${name}: not for an AI, an agent, the phone, the log or learning`, async (t) => {
    const { asked, agent, phone, person, log, learning, ids } = await run(t, way, ['a rule', 'switching it off'].includes(name) ? SECRET_FEED : CAST);
    assert.ok(!hides(person) || name === 'switching it off', 'the person still has it');
    assert.ok(hides(asked), 'an AI request has it');
    for (const [where, text] of Object.entries(agent)) assert.ok(hides(text), `${where} gives it to an agent: …${text.slice(Math.max(0, text.toLowerCase().indexOf(WORD) - 200), text.toLowerCase().indexOf(WORD) + 60)}`);
    // Today's phone shows a feed that is not private itself.
    assert.ok(hides(phone), `the phone has it: ${phone.slice(Math.max(0, phone.indexOf(WORD) - 200), phone.indexOf(WORD) + 60)}`);
    assert.ok(hides(log), log);
    for (const [table, text] of Object.entries(learning)) {
      assert.ok(hides(text), `${table} has the word`);
      for (const [kind, id] of Object.entries(ids)) assert.ok(!text.includes(id), `${table} has the id of the ${kind}`);
    }
  });
}

test('only the person refreshes a private mail account or folder', async (t) => {
  const letter = (uid, title) => ({
    uid, at: imapTime(T0), raw: message({ From: `Ada <ada@${WORD}.example>`, Subject: title }, TEXT),
  });
  const imap = await startImap(t, { folders: { [WORD]: {} } });
  const app = await openReaders(t, {
    accounts: [],
    modules: [createMailModule({ credentials: fakeCredentials(), imapOptions: { plainLoopback: true } })],
  });
  const connected = await app.person('/api/mail/accounts', {
    type: 'mail', ai: 'none', address: USER, host: '127.0.0.1', port: imap.port, password: PASSWORD, label: WORD,
  });
  assert.equal(connected.status, 200);
  const [{ id }] = connected.body.accounts;
  const account = `mail:${id}`;
  const inboxTitle = `Inbox ${WORD}`;
  const folderTitle = `Folder ${WORD}`;
  imap.messages.push(letter(1, inboxTitle));
  imap.folders[WORD].messages.push(letter(2, folderTitle));

  const route = '/api/mail/refresh';
  const inbox = { ids: [id] };
  const folder = { folder: { account, path: WORD } };
  const commands = imap.commands.length;
  const unknown = await app.agent(route, { ids: ['unknown'] });
  assert.equal(unknown.status, 403);
  assert.ok(hides(unknown.text));
  for (const body of [inbox, folder]) {
    assert.deepEqual(await app.agent(route, body), unknown);
  }
  assert.equal(imap.commands.length, commands, 'rejected requests never reach IMAP');

  for (const body of [inbox, folder]) {
    const refreshed = await app.person(route, body);
    assert.equal(refreshed.status, 200);
    assert.deepEqual(refreshed.body, { ok: true });
  }
  assert.ok(await app.idOf(inboxTitle), 'the account refresh imported the new inbox message');
  const query = new URLSearchParams({ box: 'folder', account, folder: WORD, refresh: '0' });
  const list = await app.person(`/api/mail/list?${query}`);
  assert.deepEqual(list.body.items.map(({ title }) => title), [folderTitle]);
  for (const [pathname, status] of [['/api/items', 200], ['/api/mail/accounts', 200], [`/api/mail/list?${query}`, 403]]) {
    const response = await app.agent(pathname);
    assert.equal(response.status, status, pathname);
    assert.ok(hides(response.text), pathname);
  }
});

test('only the person refreshes Feed, and a private source stays private after new items arrive', async (t) => {
  const title = `New episode of ${WORD}`;
  const app = await openReaders(t, {
    feeds: [SECRET_FEED],
    modules: [MODULES.find(({ id }) => id === 'sources')],
    pages: { [SECRET_FEED.url]: rss(SECRET_FEED.title,
      `<guid>new</guid><title>${title}</title><pubDate>${new Date(T0).toUTCString()}</pubDate><enclosure url="https://cast.example/new.mp3" type="audio/mpeg" length="100"/>`) },
  });
  await app.store.recordFetch(SECRET_FEED.url, [
    article(1, { kind: 'podcast', title: 'Earlier episode', publishedAt: T0 }),
  ], { ...ok, lastAttemptAt: T0, module: 'podcasts' });
  const previous = await app.idOf('Earlier episode');
  assert.ok(previous);
  await choose(app, 'private', { id: previous, private: true, alwaysFor: 'sender' });
  assert.equal(app.doors.agents.seesSource(SECRET_FEED.url, 'podcasts'), false);

  const route = '/api/feed/refresh';
  const count = app.internet.requests.length;
  const denied = await app.agent(route, {});
  assert.equal(denied.status, 403);
  assert.ok(hides(denied.text));
  assert.equal(app.internet.requests.length, count, 'a rejected refresh never fetches the feed');

  const refreshed = await app.person(route, {});
  assert.equal(refreshed.status, 200);
  assert.deepEqual(refreshed.body, { ok: true });
  assert.deepEqual(app.internet.requests.slice(count).map(({ url }) => url), [SECRET_FEED.url]);
  const id = await app.idOf(title);
  assert.ok(id, 'refresh imported the new episode');
  assert.equal(app.doors.agents.getItem(id), null);
  for (const pathname of ['/api/items', '/api/sources/list']) {
    const response = await app.agent(pathname);
    assert.equal(response.status, 200, pathname);
    assert.ok(hides(response.text), pathname);
  }
});

test('only the person can change transcript preparation for a public podcast', async (t) => {
  const app = await openReaders(t, { feeds: [CAST], modules: MODULES.filter(({ id }) => id === 'sources') });
  const route = 'POST /api/sources/prepare-transcripts';
  const pathname = route.split(' ')[1];
  const [enable, disable] = KNOWN_ROUTES[route].requests([CAST.url]);
  const setting = async () => (await app.person('/api/sources/list')).body.sources
    .find(({ id }) => id === CAST.url).prepareTranscripts;

  assert.equal(await setting(), false);
  assert.equal((await app.agent(pathname, enable)).status, 403);
  assert.equal(await setting(), false);
  assert.equal((await app.person(pathname, enable)).status, 200);
  assert.equal(await setting(), true);
  assert.equal((await app.agent(pathname, disable)).status, 403);
  assert.equal(await setting(), true);
  assert.equal((await app.person(pathname, disable)).status, 200);
  assert.equal(await setting(), false);
});

for (const job of ['mail', 'read']) {
  test(`Experience ${job} checks every item through the agents' door at dispatch`, async (t) => {
    const app = await openReaders(t, { feeds: [OPEN_FEED], accounts: [HOME] });
    const titles = ['Open item', `Other item about ${WORD}`];
    if (job === 'mail') {
      await app.store.upsertItems(`mail:${HOME.id}`, titles.map((title, n) => ({
        externalId: `m${n}`, kind: 'mail', title, sourceLabel: 'Home', folder: 'INBOX', publishedAt: T0,
      })));
      await choose(app, 'account', { account: HOME.id, ai: 'agent' });
    } else {
      await app.store.recordFetch(OPEN_FEED.url, titles.map((title, n) => article(n, { title, publishedAt: T0 })), ok);
    }
    const ids = await Promise.all(titles.map(app.idOf));
    assert.ok(ids.every((id) => id && app.doors.agents.getItem(id)));
    const quote = 'The library opens on Saturday.';
    const asked = [];
    const attempts = [];
    const ai = { key: 'reviewer', label: 'Reviewer', supported: true, ask: async ({ prompt }) => {
      asked.push(...JSON.parse(prompt).items.map(({ title }) => title));
      return { text: JSON.stringify({ items: [{ n: 1, evidence: quote, delta: 5 }] }) };
    } };
    const mark = (privateMark) => choose(app, 'private', { id: ids[1], private: privateMark });
    let idsBeforeReservation;
    let changeBeforeReservation = false;
    let changeDuringMetering = false;
    const desk = {
      doors: app.doors, items: app.doors.agents, store: app.store, abort: new AbortController(), config: { ai },
      data: { mode: 'background', experienceLimit: 8 },
      describe: () => ai,
      limits: { provider: () => ({ key: 'sorter', label: 'Sorter' }), blockedBy: () => false },
      allowance: { reserve(meta) { attempts.push(meta); return { ok: true, id: attempts.length }; }, settle() {} },
      meter: { async begin() { if (changeDuringMetering) await mark(true); } },
    };
    const send = createSender(desk);
    desk.send = async (job, provider, request) => {
      if (changeBeforeReservation) {
        idsBeforeReservation = request.ids;
        await mark(true);
      }
      return send(job, provider, request);
    };
    const enrich = createExperience(desk);
    const sorter = { key: 'sorter', label: 'Sorter' };
    const review = async (indices) => {
      const results = indices.map(() => ({ sorter }));
      await enrich(job, results, sorter, undefined, {
        candidate: (index) => {
          const i = indices[index];
          return { id: ids[i], evidence: { title: titles[i], text: quote }, base: { rank: 80 } };
        },
      });
      return results.map(({ priorityReview }) => priorityReview);
    };

    assert.deepEqual(await review([0]), [{ delta: 5, by: 'Reviewer' }]);
    assert.deepEqual(asked, [titles[0]]);
    changeBeforeReservation = true;
    // Privacy changes after collection, so the assembled mixed prompt must be withdrawn wholesale.
    assert.deepEqual(await review([0, 1]), [undefined, undefined]);
    assert.deepEqual(idsBeforeReservation, ids);
    assert.equal(app.doors.agents.getItem(ids[1]), null);
    changeBeforeReservation = false;
    assert.deepEqual(await review([1]), [undefined]);
    assert.equal(attempts.length, 1, 'already private items are refused before reserving an attempt');
    await mark(false);
    assert.ok(app.doors.agents.getItem(ids[1]));
    changeDuringMetering = true;
    assert.deepEqual(await review([0, 1]), [undefined, undefined]);
    assert.equal(app.doors.agents.getItem(ids[1]), null);
    assert.deepEqual(asked, [titles[0]], 'only the open prompt reached the reviewer');
    assert.deepEqual(attempts, Array(2).fill({ job, role: 'experience', origin: 'automatic' }));
  });
}

// ---- Nothing new without a door -------------------------------------------------------------------

async function listRoutes(t, extra = []) {
  const routes = [];
  await openReaders(t, { modules: realModules({ routes, extra }).filter(({ id }) => id !== 'choices') });
  const choices = MODULES.find(({ id }) => id === 'choices');
  const app = await openReaders(t, { modules: [] });
  const own = await choices.start({ ...app.inside, dataDir: app.dataDir, accounts: app.inside.accounts });
  return [...OWN_ROUTES, ...own.routes, ...routes].map(({ method, path: pathname, door }) => [`${method} ${pathname}`, door]);
}

test('every route is in the guard test, with its door', async (t) => {
  assert.deepEqual(compareDoors(KNOWN_ROUTES, await listRoutes(t)), []);
});

test('every tool for agents is in the guard test, with its door', () => {
  assert.deepEqual(compareDoors(KNOWN_TOOLS, createTools({ client: /** @type {any} */ ({}) }).map(({ door, definition }) => [definition.name, door])), []);
});

test('every AI job is in the guard test, and there is no other way to a model', async () => {
  assert.deepEqual(Object.fromEntries(Object.entries(JOBS).map(([name, { door }]) => [name, door])), KNOWN_JOBS);
  const send = createSender({ doors: { agents: { getItem: () => ({}) } }, abort: new AbortController() });
  await assert.rejects(send('extra', { ask: () => assert.fail('asked') }, { ids: [], systemPrompt: '', prompt: '' }), /does not say which door/);
  // Who may name the functions that reach a model, and who may read items around the doors.
  const allowed = {
    [String.raw`\b(?:askClaude|askCodex|askCloud|askLocal)(?:Code|Model)?\b`]: ['claude-code', 'cloud', 'codex', 'index', 'local-model', 'providers'].map((name) => `modules/ai/${name}.mjs`),
    [String.raw`\bai\.ask\(|\.ask\(\{`]: ['modules/ai/jobs.mjs'],
    // Experience reuses mail and read. Setup sends only the registered readiness challenge.
    [String.raw`\bdesk\.send\(`]: ['modules/ai/calls.mjs', 'modules/ai/experience.mjs', 'modules/ai/feed-labels.mjs', 'modules/ai/item-notes.mjs', 'modules/ai/item-summaries.mjs', 'modules/ai/jobs.mjs', 'modules/ai/routes.mjs', 'modules/ai/source-week.mjs'],
    [String.raw`\blistSource\(`]: ['accounts.mjs'],
    [String.raw`\bopenFeedStore\(|\bopenDatabaseForReading\(|\bopenCopy\(`]: ['commands/export.mjs', 'commands/go-back.mjs', 'commands/learning.mjs', 'database.mjs', 'feed-store.mjs', 'modules/keep/restore.mjs', 'run-server.mjs'],
    [String.raw`from 'node:sqlite'`]: ['database.mjs', 'modules/projects/t3.mjs', 'modules/sessions/project-index.mjs'],
    [String.raw`\bopenMailTable\(|\bstore\.mail\b`]: ['database.mjs', 'feed-store.mjs', 'module-host.mjs', 'modules/mail/table.mjs'],
  };
  const files = (await fs.readdir(SERVER, { recursive: true })).filter((name) => name.endsWith('.mjs'));
  for (const [pattern, names] of Object.entries(allowed)) {
    const found = [];
    for (const name of files) if (new RegExp(pattern).test(await fs.readFile(new URL(name, SERVER), 'utf8'))) found.push(name);
    assert.deepEqual(found.filter((name) => !names.includes(name)), [], pattern);
  }
});

test('a new route or tool that nobody listed makes the guard fail', async (t) => {
  const extra = { id: 'extra', start: async () => ({ routes: [{ method: 'GET', path: '/api/extra/all', door: 'caller', handle: async () => ({ body: {} }) }] }) };
  assert.match(compareDoors(KNOWN_ROUTES, await listRoutes(t, [extra])).join(), /^GET \/api\/extra\/all is new\./);
  assert.match(compareDoors(KNOWN_TOOLS, [...Object.entries(KNOWN_TOOLS).map(([name, { door }]) => [name, door]), ['read_all', 'agents']]).join(), /^read_all is new\./);
});
