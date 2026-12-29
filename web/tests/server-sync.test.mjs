/** The iPhone and the browser on one real server: lists out, choices back, and what a restart must not break. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

import { ACTIONS } from '../server/contract.mjs';
import { openDoors } from '../server/door.mjs';
import { openFeedStore } from '../server/feed-store.mjs';
import { emptyPhoneState, PhoneRecords } from '../server/modules/phone/records.mjs';
import { composeLists, phoneUrl } from '../server/modules/phone/snapshot.mjs';
import { generateKeyring } from '../server/phone/keyring.mjs';
import { openRecord, sealRecord } from '../server/phone/sealing.mjs';
import { connectPhone, newID } from './phone-link/node-phone.mjs';
import { inventedEntries, LOOPBACK, openRealServer } from './phone-link/real-server.mjs';

const REAL_SERVER = fileURLToPath(new URL('./phone-link/real-server.mjs', import.meta.url));

/** Last opened, first closed: a server before its folder. */
const cleanups = new WeakMap();
function after(t, work) {
  if (!cleanups.has(t)) {
    cleanups.set(t, []);
    t.after(async () => { for (const next of cleanups.get(t).reverse()) await next(); });
  }
  cleanups.get(t).push(work);
}

async function tempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-sync-'));
  after(t, () => fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  return dir;
}

/** A server with the phone turned on, and how to pair with it. */
async function open(t, options = {}) {
  const dataDir = options.dataDir ?? await tempDir(t);
  const server = await openRealServer({ entries: inventedEntries(8), ...options, dataDir });
  let closed = false;
  const close = async () => { if (!closed) { closed = true; await server.close(); } };
  after(t, close);
  if (!options.isRestart) assert.equal((await server.api('/api/phone/start', { address: LOOPBACK })).state, 'waiting');
  const pair = async (deviceID) => {
    const phone = await connectPhone(await server.link(), { deviceID });
    after(t, () => phone.close());
    await phone.ask({ subscribe: {} });
    await phone.until(async () => await phone.get('reading'));
    return phone;
  };
  return { ...server, dataDir, close, pair };
}

const shelf = (list, id) => list.items.find((item) => item.id.startsWith(id))?.shelf;
/** Waits for a list in which an item has moved. */
const listWith = (phone, check) => phone.until(async () => {
  const list = await phone.get('reading');
  return check(list) && list;
});

test('the phone gets the browser’s items, order, summaries and reasons', async (t) => {
  const why = {
    id: 'reasons',
    start: async () => ({
      decorate: (items) => [...items].reverse().map((item) => ({ ...item, why: `Because of ${item.title}`, gist: `In short: ${item.title}` })),
    }),
  };
  const { pair, items } = await open(t, { modules: [why] });
  const phone = await pair();
  const shown = await items();
  const list = await phone.get('reading');
  assert.deepEqual(list.items.map(({ id, title, why: reason, gist }) => ({ id, title, reason, gist })),
    shown.map(({ id, title, why: reason, gist }) => ({ id, title, reason, gist })));
  assert.deepEqual(new Set(list.items.map((item) => item.kind)), new Set(['article', 'podcast', 'video', 'post']));
  assert.equal(list.items.find((item) => item.kind === 'post').handle, '@example');
  const episode = list.items.find((item) => item.kind === 'podcast');
  assert.deepEqual([episode.durationSeconds, new URL(episode.audioURL).protocol], [1500, 'https:']);
  assert.deepEqual((await phone.get('brief')).outThere, shown.slice(0, 3).map((item) => item.id));
  const [computer] = await phone.list('device');
  assert.deepEqual([computer.platform, computer.publishes, computer.abilities], ['mac', true, ['undo']]);
  const texts = await phone.list('text');
  assert.ok(texts.length > 0 && texts.every(({ id }) => list.items.find((item) => item.id === id).hasText));
});

test('a save on the phone shows in the browser, a read and an unsave in the browser show on the phone', async (t) => {
  const { pair, item, items, change } = await open(t);
  const phone = await pair();
  const [first, second] = await items();

  const answer = await phone.answerTo(await phone.choose(first.id, { kind: 'save', url: first.sourceUrl, title: first.title }));
  assert.deepEqual([answer.outcome, answer.message, (await item(first.id)).saved], ['applied', 'Saved', true]);
  const saved = await listWith(phone, (list) => shelf(list, first.id) === 'readingList');
  assert.ok(saved.composed > answer.at, 'the next list is newer than the answer');

  assert.equal(shelf(saved, second.id), 'forYou');
  await change(second.id, ACTIONS.markRead);
  await listWith(phone, (list) => shelf(list, second.id) === 'feeds');

  // The app would show the old id as saved for ever.
  await change(first.id, ACTIONS.unsave);
  const unsaved = await listWith(phone, (list) => shelf(list, first.id) === 'forYou');
  const renamed = unsaved.items.find((entry) => entry.id.startsWith(first.id)).id;
  assert.equal(renamed, `${first.id}.1`);
  assert.equal((await phone.answerTo(await phone.choose(renamed, 'done'))).outcome, 'applied');
  assert.equal((await item(first.id)).status, 'done');
});

test('undo restores what was there, in either order, and never overrides a later change in the browser', async (t) => {
  const { pair, item, items, change } = await open(t);
  const phone = await pair();
  const [first, second, third] = await items();
  const undo = (of, verb) => ({ kind: 'undo', of, verb: { kind: verb } });

  const done = await phone.choose(first.id, 'done');
  await phone.answerTo(done);
  await listWith(phone, (list) => !shelf(list, first.id));
  assert.equal((await phone.answerTo(await phone.choose(first.id, undo(done, 'done')))).message, 'Undone');
  assert.equal((await item(first.id)).status, 'active');
  // The app has already put the card back, so the id must stay.
  assert.ok((await listWith(phone, (list) => shelf(list, first.id))).items.some((entry) => entry.id === first.id));

  // The undo overtakes its choice: the choice then does nothing.
  const late = newID();
  assert.equal((await phone.answerTo(await phone.choose(second.id, undo(late, 'done')))).outcome, 'applied');
  await phone.put('intent', late, { id: late, created: Date.now(), device: 'x', target: { kind: 'reading', id: second.id }, verb: { kind: 'done' } });
  assert.equal((await phone.answerTo(late)).outcome, 'withdrawn');
  assert.equal((await item(second.id)).status, 'active');

  const later = await phone.choose(third.id, { kind: 'later', until: Date.now() + 1000 });
  await phone.answerTo(later);
  await change(third.id, ACTIONS.done);
  assert.equal((await phone.answerTo(await phone.choose(third.id, undo(later, 'later')))).outcome, 'alreadyDone');
  assert.equal((await item(third.id)).status, 'done');
});

test('every choice gets an answer, also one the server cannot carry out', async (t) => {
  const { pair, items } = await open(t);
  const phone = await pair();
  const [{ id }] = await items();
  const outcomes = async (...choices) => Promise.all(choices.map(async ([target, verb, extra]) => (await phone.answerTo(await phone.choose(target, verb, extra))).outcome));
  const old = Date.now() - 8 * 86_400_000;
  assert.deepEqual(await outcomes(
    [id, { kind: 'teachFeed', less: true }], [id, { kind: 'highlight', quote: 'q', note: '' }], [id, 'not-invented-yet'], [id, 'constructor'],
    ['mail-1', 'archive', { target: { kind: 'mail', id: 'mail-1' } }], ['feed-unknown', { kind: 'save', url: 'https://x.invalid', title: '' }],
    ['feed-unknown', 'done'], [id, 'done', { created: old }], [id, { kind: 'highlight', quote: 'q'.repeat(90_000), note: '' }], [id, 'done', { created: 'x' }],
  ), ['unsupported', 'unsupported', 'unsupported', 'unsupported', 'unsupported', 'rejected', 'alreadyDone', 'expired', 'rejected', 'rejected']);
  assert.ok((await phone.put('reading', 'current', {})).error, 'the phone cannot replace the lists');
  assert.equal((await phone.ask({ rpc: { method: 'ask', payload: '' } })).error.code, 'unsupported');
  assert.deepEqual(await phone.list('intent'), []);
});

test('the same choice twice is done once, and two phones each get their own answers', async (t) => {
  const { pair, item, items, change } = await open(t);
  const [phone, other] = [await pair('one'), await pair('two')];
  const [{ id }] = await items();
  const choice = newID();
  const send = () => phone.put('intent', choice, { id: choice, created: Date.now(), device: 'one', target: { kind: 'reading', id }, verb: { kind: 'done' } });
  await Promise.all([send(), send(), send()]);
  assert.equal((await phone.answerTo(choice, { keep: true })).outcome, 'applied');
  assert.equal(await other.get('ack', choice), null);
  assert.deepEqual(await other.list('ack'), []);
  await phone.ask({ delete: { kind: 'ack', id: choice } });

  await change(id, ACTIONS.restore);
  await send();
  assert.equal((await phone.answerTo(choice)).outcome, 'duplicate');
  assert.equal((await item(id)).status, 'active', 'the browser’s later change stands');
  await listWith(other, (list) => shelf(list, id));
});

test('a phone that was away catches up, and both sides can change one item', async (t) => {
  const first = await open(t);
  const [{ id }, { id: second }] = await first.items();
  let phone = await first.pair();
  const before = await phone.get('reading');
  phone.close();
  // Away: the browser saves the item, the phone dismisses it. Both stand, because they are separate facts.
  await first.change(id, ACTIONS.save);
  await first.change(second, ACTIONS.later);
  phone = await first.pair();
  const newer = await listWith(phone, (list) => shelf(list, id) === 'readingList' && shelf(list, second) === 'readingList');
  assert.ok(newer.composed > before.composed);
  await Promise.all([phone.answerTo(await phone.choose(id, 'done')), first.change(id, ACTIONS.pin)]);
  const { saved, pinned, status } = await first.item(id);
  assert.deepEqual({ saved, pinned, status }, { saved: true, pinned: true, status: 'done' });
  // One fact, two sides: the last one to reach the computer counts.
  await phone.answerTo(await phone.choose(second, 'done'));
  await first.change(second, ACTIONS.later);
  await listWith(phone, (list) => shelf(list, second) === 'readingList');
});

test('pairing, port, lists and answers survive a restart', async (t) => {
  const first = await open(t);
  const [{ id }] = await first.items();
  const phone = await first.pair();
  await phone.put('device', 'node-phone', { id: 'node-phone', name: 'Test iPhone', platform: 'iPhone', appVersion: '1', schema: 2, lastSeen: 1, publishes: false });
  const choice = await phone.choose(id, 'save');
  await phone.answerTo(choice, { keep: true });
  const link = await first.link();
  const before = await phone.get('reading');
  await first.close();
  await phone.until(() => !phone.isOpen).catch(() => {});

  const second = await open(t, { dataDir: first.dataDir, isRestart: true });
  assert.equal(await second.link(), link);
  const status = await second.api('/api/phone/status');
  assert.deepEqual([status.state, status.devices[0].name, status.devices[0].connected], ['away', 'Test iPhone', false]);
  const again = await second.pair();
  assert.equal((await again.answerTo(choice)).outcome, 'applied');
  const after = await again.get('reading');
  assert.ok(after.composed > before.composed);
  assert.equal(shelf(after, id), 'readingList');
  assert.equal((await second.api('/api/phone/status')).state, 'connected');
});

test('stopped at any moment, a choice is done once and answered', async (t) => {
  // Every write of the phone's state is a moment at which the computer could stop.
  for (const order of ['save', 'done']) {
    const dataDir = await tempDir(t);
    const ring = generateKeyring();
    const store = await openFeedStore({ dataDir });
    await store.upsertItems('social:invented', inventedEntries(1));
    const [{ id: item }] = store.listItems([]);
    let applied = 0;
    const { person } = openDoors(store);
    const counting = { ...person, applyChanges: (change, options) => { applied += 1; return person.applyChanges(change, options); } };
    const disk = [];
    const state = emptyPhoneState();
    const records = new PhoneRecords({ state, ring: () => ring, macID: 'm', now: Date.now, door: counting, hasItem: store.hasItem, save: async () => { disk.push({ state: structuredClone(state), feed: { ...store.getItem(item).state } }); } });
    const id = newID();
    await records.put(sealRecord({ kind: 'intent', recordID: id, ring, now: 1, record: { id, created: Date.now(), target: { kind: 'reading', id: item }, verb: { kind: order } } }), 'one');
    await records.drain();
    assert.equal(applied, 1);
    assert.equal(disk.length, 3, 'received, planned, answered');
    const wanted = order === 'save' ? ACTIONS.save : ACTIONS.done;

    for (const [moment, { state: kept, feed }] of disk.entries()) {
      for (const hadApplied of moment === 1 ? [false, true] : [false]) {
        // After the plan was written, the change itself may or may not have reached the disk.
        await store.applyChanges({ changes: [{ id: item, saved: feed.saved, status: feed.status, ...(hadApplied ? wanted : {}) }] });
        applied = 0;
        const revived = new PhoneRecords({ state: structuredClone(kept), ring: () => ring, macID: 'm', now: Date.now, door: counting, hasItem: store.hasItem, save: async () => {} });
        await revived.drain();
        assert.equal(applied, moment === 2 || hadApplied ? 0 : 1);
        assert.deepEqual({ ...store.getItem(item).state, ...wanted }, store.getItem(item).state);
        assert.equal(openRecord(revived.get('ack', id, 'one'), 'ack', ring).outcome, 'applied');
        assert.deepEqual(revived.list('intent', 'one'), []);
      }
    }
  }
});

test('a full disk loses no choice', async (t) => {
  const store = await openFeedStore({ dataDir: await tempDir(t) });
  await store.upsertItems('social:invented', inventedEntries(1));
  const [{ id: item }] = store.listItems([]);
  const ring = generateKeyring();
  for (const failing of [1, 2, 3]) {
    await store.applyChanges({ changes: [{ id: item, ...ACTIONS.unsave }] });
    const id = newID();
    let writes = 0;
    const records = new PhoneRecords({ state: emptyPhoneState(), ring: () => ring, macID: 'm', now: Date.now, door: openDoors(store).person, hasItem: store.hasItem, save: async () => { writes += 1; if (writes === failing) throw new Error('full'); } });
    const envelope = sealRecord({ kind: 'intent', recordID: id, ring, now: 1, record: { id, created: Date.now(), target: { kind: 'reading', id: item }, verb: { kind: 'save' } } });
    if (failing === 1) {
      await assert.rejects(records.put(envelope, 'one'));       // the phone keeps it and sends it again
      await records.put(envelope, 'one');
    } else await records.put(envelope, 'one');
    await records.drain();
    await records.drain();
    assert.equal(openRecord(records.get('ack', id, 'one'), 'ack', ring).outcome, 'applied');
    assert.equal(store.getItem(item).state.saved, true);
    await records.stop();
  }
});

test('killed without warning while a choice arrives, the server finishes it', { timeout: 120_000 }, async (t) => {
  const dataDir = await tempDir(t);
  const launch = async () => {
    const child = spawn(process.execPath, [REAL_SERVER, '--data', dataDir, '--items', '12'], { stdio: ['ignore', 'pipe', 'inherit'] });
    after(t, () => { child.kill('SIGKILL'); });
    const [line] = await once(readline.createInterface({ input: child.stdout }), 'line');
    return { child, ...JSON.parse(line) };
  };
  let chosen = [];
  const all = [];
  const ROUNDS = 6;
  // The round after the last only looks at what became of it.
  for (let round = 0; round <= ROUNDS; round += 1) {
    const { child, link } = await launch();
    const phone = await connectPhone(link);
    // Whatever the phone sent before the stop and got no answer for, it sends again.
    for (const { intent } of chosen) if (!(await phone.get('ack', intent.id))) await phone.put('intent', intent.id, intent);
    for (const { intent } of chosen) assert.ok(['applied', 'duplicate'].includes((await phone.answerTo(intent.id)).outcome));
    // Until the new list is there the phone still has the old one, and would choose the same item again.
    const list = await listWith(phone, (l) => l?.items.some((item) => item.shelf === 'forYou') && !all.some((target) => shelf(l, target)));
    if (round === ROUNDS) {
      phone.close();
      child.kill('SIGKILL');
      await once(child, 'exit');
      break;
    }
    const target = list.items.find((item) => item.shelf === 'forYou').id;
    const id = newID();
    const intent = { id, created: Date.now(), device: 'node-phone', target: { kind: 'reading', id: target }, verb: { kind: 'done' } };
    chosen = [{ intent, target }];
    all.push(target);
    void phone.put('intent', id, intent);
    await new Promise((resolve) => { setTimeout(resolve, round * 4); });
    child.kill('SIGKILL');
    await once(child, 'exit');
    phone.close();
  }
  const store = await openFeedStore({ dataDir });
  t.after(() => store.close());
  // Each choice once: none lost, and none carried out a second time after a restart.
  assert.equal(new Set(all).size, ROUNDS);
  for (const target of all) assert.equal(store.getItem(target).state.status, 'done');
  assert.deepEqual(store.listChanges().map(({ label }) => label), all.map(() => 'Marked as done'));
});

test('after Unpair the old phone and the old code are refused', async (t) => {
  const { api, pair, link, dataDir } = await open(t);
  const phone = await pair();
  const old = await link();
  await api('/api/phone/unpair', {});
  await phone.until(() => !phone.isOpen);
  await assert.rejects(connectPhone(old));       // nothing listens
  assert.deepEqual((await api('/api/phone/status')).devices, []);
  assert.equal((await api('/api/phone/code', {})).status, 503);
  assert.equal((await api('/api/phone/start', { address: LOOPBACK })).state, 'waiting');
  await assert.rejects(connectPhone(old), /pair this device again/);
  assert.ok(await pair());
  if (process.platform !== 'win32') assert.equal((await fs.stat(path.join(dataDir, 'modules', 'phone.key'))).mode & 0o777, 0o600);
});

test('off until asked, on private addresses only, and the key stays out of every answer', async (t) => {
  const dataDir = await tempDir(t);
  const server = await openRealServer({ dataDir, entries: inventedEntries(2) });
  after(t, () => server.close());
  assert.equal((await server.api('/api/phone/status')).state, 'off');
  await assert.rejects(fs.stat(path.join(dataDir, 'modules', 'phone.key')), 'no key before the person asks');
  for (const address of ['0.0.0.0', '::', '8.8.8.8', '192.168.1.1', '', null, ['127.0.0.1']]) {
    assert.equal((await server.api('/api/phone/start', { address })).status, 400);
  }
  await server.api('/api/phone/start', { address: LOOPBACK });
  const { k } = JSON.parse(Buffer.from((await server.link()).split('p=')[1], 'base64url').toString());
  const [{ key }] = JSON.parse(Buffer.from(k, 'base64').toString()).keys;
  const code = await server.api('/api/phone/code', {});
  assert.ok(code.rows.length >= 21 && code.rows.every((row) => /^[01]+$/.test(row)));
  const open = JSON.stringify([code, await server.api('/api/phone/status'), await server.api(`/api/items`), server.warnings,
    await fs.readFile(path.join(dataDir, 'modules', 'phone.json'), 'utf8')]);
  assert.ok(!open.includes(key) && !open.includes(k) && !open.includes('counterphase-pair:'));
  assert.equal((await server.api('/api/phone/stop', {})).state, 'off');
  assert.equal((await server.api('/api/phone/code', {})).status, 503);
});

test('an address that has gone is said plainly, and the connection returns with it', async (t) => {
  let here = [];
  const { api, link } = await open(t, { addresses: () => here });
  const port = Number(new URL(`tcp://x:${JSON.parse(Buffer.from((await link()).split('p=')[1], 'base64url').toString()).p}`).port);
  assert.ok(port > 0);
  here = [{ host: '127.0.0.2', kind: 'local', label: 'This network only' }];
  // 127.0.0.2 cannot be opened on macOS, so this is also the case of an address that does not work.
  const started = await api('/api/phone/start', { address: '127.0.0.2' });
  if (process.platform === 'darwin') assert.equal(started.state, 'problem');
  here = [];
  const { state, message } = await api('/api/phone/start', { address: LOOPBACK });
  assert.deepEqual([state, message], ['waiting', 'Not paired yet']);
});

test('an open page hears at once about a choice on the phone', async (t) => {
  const { api, pair, items } = await open(t);
  const phone = await pair();
  const [{ id }] = await items();
  const { version } = await api('/api/phone/status');
  const news = api(`/api/phone/wait?seen=${version}`);
  await phone.choose(id, 'save');
  assert.ok((await news).version > version);
  assert.ok((await api('/api/phone/wait?seen=0')).version > 0, 'a page that is behind is answered at once');
});

test('long lists, hostile text and unknown kinds stay within what the app can read', () => {
  const item = (n, extra = {}) => ({
    id: `feed-${n}`, kind: 'reading', sourceLabel: 'S', author: 'A', title: 'T'.repeat(5000), gist: '🧪'.repeat(5000), why: 'w'.repeat(900),
    publishedAt: 1, status: 'active', saved: false, read: false, ...extra,
  });
  const compose = (items, body = '') => composeLists(items, { phoneID: (id) => id, bodyOf: () => body });
  const many = compose([...Array.from({ length: 200 }, (_, n) => item(n, { saved: n % 2 === 0 })), item('m', { kind: 'mail' }), item('e', { kind: 'event' }), item('x', { kind: 'new-kind' }), item('c', { kind: 'constructor' })], 'ü'.repeat(100_000));
  assert.ok(Buffer.byteLength(JSON.stringify(many.items)) < 80_000);
  assert.ok(many.items.length > 10 && many.items[0].shelf === 'readingList');
  assert.ok(many.items.every((entry) => entry.kind === 'article'));
  assert.ok([...many.texts.values()].every(({ text, cut }) => cut && Buffer.byteLength(text) <= 60_000 && !text.includes('\uFFFD')));
  assert.ok([...many.texts.values()].reduce((sum, { text }) => sum + Buffer.byteLength(text), 0) <= 1_500_000);

  const [half] = compose([item(1, { title: 'x\uD83E', sourceUrl: 'https://é.invalid/a b|c?d=[1]', publishedAt: 5 })]).items;
  assert.ok(half.title.isWellFormed());
  assert.match(half.url, /^[\w:/.?=%-]+$/);
  for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'https://user:pass@x.invalid/', 'nonsense', undefined]) assert.equal(phoneUrl(bad), undefined);
  assert.equal(phoneUrl('http://x.invalid/a.mp3', { httpsOnly: true }), undefined);
  // A teaser must not keep the phone from reading the page itself.
  assert.equal(compose([item(1, { sourceUrl: 'https://x.invalid/' })], 'Only a teaser.').items[0].hasText, false);
});
