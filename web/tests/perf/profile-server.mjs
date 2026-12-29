/**
 * A whole server with an invented profile, for measuring. Its own process, so that its memory can be read.
 *   node --expose-gc web/tests/perf/profile-server.mjs <folder> [port]
 * With `fork` it answers messages: memory, cpu, gc, live, heap, prof. Models, mailboxes and the internet are stand-ins.
 */
import { fork } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import inspector from 'node:inspector/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import v8 from 'node:v8';

const [folder, port = '0'] = process.argv.slice(2);
const root = path.resolve(folder);
// Nothing of the person's own computer may be read, so everything that looks at home finds an empty folder.
await fs.mkdir(path.join(root, 'home'), { recursive: true });
process.env.HOME = path.join(root, 'home');

const { startServer } = await import('../../server/run-server.mjs');
const { CONFIG_FORMAT, createConfigFile } = await import('../../server/config.mjs');
const { createAiModule } = await import('../../server/modules/ai/index.mjs');
const { createCalendarModule } = await import('../../server/modules/calendar/index.mjs');
const { createMailModule } = await import('../../server/modules/mail/index.mjs');
const { createXModule } = await import('../../server/modules/x/index.mjs');
const { DRAFT_MODULES } = await import('../../server/modules/index.mjs');
const { createSignInKeeper } = await import('../../server/sign-in/keeper.mjs');
const { PASSWORD, USER } = await import('../mail-server.mjs');
const { openFeedStore } = await import('../../server/feed-store.mjs');
const { parseFeed } = await import('../../server/feed-parser.mjs');
const { fetchPosts } = await import('../../server/modules/sources/social.mjs');
const { CLAUDE } = await import('../server-ai-helpers.mjs');
const { conversations, feedOf, FEEDS, invented, PEOPLE, postsOf } = await import('./invented.mjs');

const dataDir = path.join(root, 'data');
const secretsFile = path.join(root, 'stand-in-passwords.json');
const secrets = new Map(Object.entries(JSON.parse(await fs.readFile(secretsFile, 'utf8').catch(() => '{}'))));
const keep = () => fs.writeFile(secretsFile, JSON.stringify(Object.fromEntries(secrets)));
const credentials = {
  availability: async () => ({ available: true, where: 'a test store' }), has: async (name) => secrets.has(name), get: async (name) => secrets.get(name) ?? null,
  set: async (name, value) => { secrets.set(name, value); await keep(); }, remove: async (name) => { secrets.delete(name); await keep(); },
};

const isNew = !(await fs.stat(path.join(dataDir, 'config.json')).catch(() => null));
const outside = fork(fileURLToPath(new URL('outside.mjs', import.meta.url)), [root], { execArgv: [] });
const { port: outsidePort } = await new Promise((resolve) => { outside.once('message', resolve); });
const mailPorts = [47611, 47612, 47613];
let requests = 0;
const fetchFn = (input) => new Promise((resolve, reject) => {
  const url = String(input);
  requests += 1;
  http.get(`http://127.0.0.1:${outsidePort}/?url=${encodeURIComponent(url)}`, (res) => {
    const parts = [];
    res.on('data', (part) => parts.push(part));
    res.on('end', () => resolve({ status: res.statusCode, url, headers: res.headers, body: Buffer.concat(parts) }));
    res.on('error', reject);
  }).on('error', reject);
});

let asked = 0;
let answerMs = 400;
const askClaude = async ({ prompt }) => {
  asked += 1;
  await new Promise((resolve) => setTimeout(resolve, answerMs));
  let given = {};
  try { given = JSON.parse(prompt); } catch { /* Words alone. */ }
  if (given.mails) return { tokens: [900, 300], text: JSON.stringify({ items: given.mails.map(({ n }) => ({ n, group: ['good', 'news', 'rest', 'reply'][n % 4], line: 'An ordinary letter about the harbour.' })) }) };
  const items = given.items || [];
  if (items.some(({ section }) => section)) {
    return { tokens: [900, 300], text: JSON.stringify({ sections: [...new Set(items.map(({ section }) => section))].map((section) => {
      const rows = items.filter((one) => one.section === section);
      return { section, text: rows[0].text.slice(0, 700), items: rows.slice(0, 5).map(({ n }) => n) };
    }) }) };
  }
  return { tokens: [900, 300], text: JSON.stringify({ items: items.map(({ n, text = '' }) => ({ n, importance: 30 + ((n * 17) % 60), summary: text.slice(0, 160), why: 'A concrete new development.' })) }) };
};

/** Four weeks of use: what came in on each day, and three quarters of it finished. */
async function seedHistory() {
  const DAY = 86_400_000;
  let at = Date.now() - 29 * DAY;
  const store = await openFeedStore({ dataDir, now: () => at });
  store.setLimits({ feedDays: 30, mailDays: 14 });
  const feeds = FEEDS.map((feed) => [feed, parseFeed(Buffer.from(feedOf(feed, Infinity)), { contentType: 'application/xml', url: feed.url, now: Date.now() }).entries]);
  for (; at < Date.now(); at += DAY) {
    const isToday = ({ publishedAt }) => publishedAt <= at && publishedAt > at - DAY;
    const status = { lastAttemptAt: at, lastSuccessAt: at, nextAttemptAt: at + 1, failures: 0, error: null };
    for (const [{ url, kind }, entries] of feeds) await store.recordFetch(url, entries.filter(isToday), { ...status, module: { article: 'feeds', podcast: 'podcasts', video: 'youtube' }[kind] });
    for (const [n, person] of PEOPLE.entries()) {
      const { entries } = await fetchPosts(person, { now: at, fetchFn: async (url) => ({ status: 200, url, headers: {}, body: Buffer.from(JSON.stringify(postsOf(person, n, Infinity).filter((post) => isToday({ publishedAt: Date.parse(post.created_at) })))) }) });
      await store.upsertItems(person.id, entries);
    }
  }
  at = Date.now();
  const old = [...store.listAll(() => 'feeds')].filter(({ kind, at: time }) => kind !== 'note' && at - time > 6 * DAY).map(({ id }) => id);
  for (let n = 0; n < old.length; n += 400) await store.applyChanges({ changes: old.slice(n, n + 400).map((id) => ({ id, status: 'done', read: true })) }, { by: 'person', sees: () => true });
  await store.close();
}

let inside;
const seeder = { id: 'seed', async start(ctx) {
  inside = ctx;
  if (isNew) ctx.store.saveRecords({ ask_conversations: conversations() });
  return {};
} };
const own = [
  createMailModule({ credentials, imapOptions: { plainLoopback: true } }), createCalendarModule({ credentials }), createXModule({ credentials }),
  createAiModule({ askClaude, credentials, platform: 'darwin', detect: async () => ({ clis: [{ id: 'claude', label: 'Claude Code' }], local: [] }) }),
];
if (isNew) await createConfigFile(dataDir).write({ format: CONFIG_FORMAT, ai: CLAUDE, interests: { status: 'chosen', topics: ['Harbour', 'Library', 'Canal', 'Orchard'] }, accounts: 'later', feeds: FEEDS.map(({ url, title }) => ({ url, title })) });
if (isNew) await seedHistory();
const startedAt = performance.now();
const server = await startServer({
  dataDir, port: Number(port), buildId: 'measuring', fetchFn, onWarning: (words) => console.error('warning:', words),
  signIns: createSignInKeeper({ credentials, fetchFn, now: Date.now }),
  modules: [seeder, ...DRAFT_MODULES.filter(({ id }) => id !== 'phone').map((one) => own.find(({ id }) => id === one.id) || one)],
});
const startMs = Math.round(performance.now() - startedAt);
const origin = new URL(server.url).origin;
const session = await fetch(`${origin}/api/session`, { method: 'POST', headers: { Origin: origin, 'X-Counterphase-Launch': new URL(server.url).hash.slice('#cap='.length) } }).then((answer) => answer.json());
const call = async (name, body) => {
  const answer = await fetch(`${origin}/api/${name}`, { method: body === undefined ? 'GET' : 'POST', headers: { Origin: origin, 'X-Counterphase-Token': session.token, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return answer.json();
};
if (isNew) {
  for (const [n, mailPort] of mailPorts.entries()) await call('mail/accounts', { type: 'mail', ai: 'agent', address: USER, host: '127.0.0.1', port: mailPort, password: PASSWORD, label: ['Home', 'Office', 'Club'][n] });
  const { accounts } = await call('mail/accounts');
  for (const { id } of accounts) await call('choices/account', { account: id, ai: 'agent' });
  await call('sources/follow', { accounts: PEOPLE });
}

let live;
let extra = 0;
/** Something new every so often, as in a day of use. */
function setLive(everyMs) {
  clearInterval(live);
  if (!everyMs) return;
  live = setInterval(() => {
    extra += 1;
    const [one] = invented(90, 1, { from: extra });
    outside.send('mail');
    void inside.store.upsertItems(PEOPLE[extra % 12].id, [{ externalId: `live-${extra}`, kind: 'social', title: one.subject, author: PEOPLE[extra % 12].title, body: one.subject, excerpt: one.subject, publishedAt: Date.now(), sourceLabel: PEOPLE[extra % 12].handle }]).catch(() => {});
  }, everyMs);
}

const profiler = new inspector.Session();
profiler.connect();
const memory = () => {
  const { rss, heapUsed, heapTotal, external, arrayBuffers } = process.memoryUsage();
  return Object.fromEntries(Object.entries({ rss, heapUsed, heapTotal, external, arrayBuffers }).map(([name, bytes]) => [name, Math.round(bytes / 1024 ** 2 * 10) / 10]));
};
const work = {
  memory,
  gc: () => { globalThis.gc?.(); globalThis.gc?.(); return memory(); },
  cpu: () => { const { user, system } = process.cpuUsage(); return { ms: Math.round((user + system) / 1000), asked, requests }; },
  live: setLive,
  answer: (ms) => { answerMs = ms; },
  heap: (file) => v8.writeHeapSnapshot(file),
  async prof(on) {
    if (on) {
      await profiler.post('Profiler.enable');
      await profiler.post('Profiler.setSamplingInterval', { interval: 500 });
      return void await profiler.post('Profiler.start');
    }
    return (await profiler.post('Profiler.stop')).profile;
  },
};
process.on('message', async ({ id, name, value }) => {
  try {
    process.send({ id, value: await work[name](value) });
  } catch (err) {
    process.send({ id, error: String(err.stack || err) });
  }
});
const stop = async () => { await server.close(); outside.disconnect(); process.exit(0); };
process.on('SIGTERM', stop);
process.on('disconnect', stop);
const ready = { origin, token: session.token, startMs, pid: process.pid, isNew, start: memory() };
if (process.send) process.send({ ready });
else console.log(JSON.stringify(ready));
