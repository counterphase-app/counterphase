/** A change from the phone counts once, whatever happens in between, and leaves nothing private on disk. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

import { CounterphaseError } from '../server/errors.mjs';
import { createPhoneActions } from '../server/modules/phone/actions.mjs';
import { ACTION_HANDLERS, compareChoice, SERVER_TIE } from '../server/modules/phone/domains.mjs';
import { readBonsai } from '../server/modules/brief/bonsai.mjs';
import { readArticle } from '../server/modules/reading/article.mjs';

const AT = Date.UTC(2026, 11, 14, 9);
const CHANGE = { id: 'change-0001', kind: 'notes', action: 'add' };

/** `restart` goes on with what was on disk. */
function openActions(handler, disk = { text: '{}' }) {
  const state = JSON.parse(disk.text);
  const { act } = createPhoneActions({
    ctx: /** @type {any} */ ({ now: () => AT }), state, onMutated() {},
    save: async () => { disk.text = JSON.stringify(state); },
    requireAbility: () => /** @type {any} */ ({ abilities: [], door: {} }),
    handlers: { notes: handler },
  });
  return { disk, send: (change = CHANGE, device = 'phone-1') => act(Buffer.from(JSON.stringify(change)), device), restart: (next = handler) => openActions(next, disk) };
}

test('a change counts once, also after a restart, and what the answer said is not on disk', async () => {
  let count = 0;
  const server = openActions(async () => ({ title: 'Secret note', count: count += 1 }));
  assert.deepEqual(await server.send(), { ok: true, result: { title: 'Secret note', count: 1 } });
  assert.deepEqual(await server.send(), { ok: true, result: { title: 'Secret note', count: 1 }, duplicate: true });
  assert.doesNotMatch(server.disk.text, /Secret/);
  assert.deepEqual(await server.restart().send(), { ok: true, result: {}, duplicate: true });
  assert.equal(count, 1);
});

test('a server that stopped during a change does not make it again, and says that it does not know', async () => {
  let count = 0;
  let hasStarted;
  const started = new Promise((resolve) => { hasStarted = resolve; });
  const server = openActions(() => { count += 1; hasStarted(); return new Promise(() => {}); });
  void server.send();
  await started;
  const answer = await server.restart(async () => { count += 1; return {}; }).send();
  assert.deepEqual([answer.ok, answer.code, answer.duplicate, count], [false, 'unknown', true, 1]);
});

test('what could not be done for the moment can be sent again, and a refusal stays a refusal', async () => {
  const errors = [new CounterphaseError('Not now.', 'unavailable'), null, new CounterphaseError('“Secret” was changed.', 'conflict')];
  const server = openActions(async () => { const error = errors.shift(); if (error) throw error; return {}; });
  assert.equal((await server.send()).code, 'unavailable');
  assert.deepEqual(await server.send(), { ok: true, result: {} });
  const other = { ...CHANGE, id: 'change-0002' };
  assert.equal((await server.send(other)).code, 'conflict');
  assert.equal((await server.restart().send(other)).code, 'conflict');
  assert.doesNotMatch(server.disk.text, /Secret/);
});

test('an id that was used for another change is refused', async () => {
  const server = openActions(async () => ({}));
  await server.send();
  await assert.rejects(server.send({ ...CHANGE, action: 'remove' }), { code: 'bad_message' });
});

test('two phones that use the same id are two changes', async () => {
  let count = 0;
  const server = openActions(async () => ({ count: count += 1 }));
  await server.send();
  assert.equal((await server.send(CHANGE, 'phone-2')).duplicate, undefined);
  assert.equal(count, 2);
});

test('S2 (brief): a need action is accepted when its body keys are in a different order', async () => {
  const calls = [];
  const ctx = {
    doors: { person: {} },
    store: { privacy: { isPrivate: () => false } },
    listNeeds: async () => [{
      id: 'reminder:r1',
      kind: 'reminder',
      title: 'Send report',
      actions: [{ label: 'Tomorrow', path: '/api/reminders/snooze', body: { id: 'r1', to: 'tomorrow' } }],
    }],
    moduleStatus: async () => ({ reminders: { open: [{ id: 'r1', items: [] }] } }),
    request: async (method, url, body) => { calls.push({ method, url, body }); return { ok: true }; },
  };
  const door = { getItem: () => null };
  const result = await ACTION_HANDLERS.brief({
    action: 'needAction',
    payload: { path: '/api/reminders/snooze', body: { to: 'tomorrow', id: 'r1' } },
    door,
    ctx,
  });
  assert.deepEqual(result, { ok: true });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { method: 'POST', url: '/api/reminders/snooze', body: { to: 'tomorrow', id: 'r1' } });

  await assert.rejects(
    ACTION_HANDLERS.brief({
      action: 'needAction',
      payload: { path: '/api/reminders/snooze', body: { to: 'tomorrow', id: 'r2' } },
      door,
      ctx,
    }),
    { code: 'not_found' },
  );
});

test('S5 (docs): phone-messages.md brief.bonsai and reading.article examples match real server output', async () => {
  const doc = await fs.readFile(path.resolve(import.meta.dirname, '../../docs/phone-messages.md'), 'utf8');

  // 1. Brief example: bonsai must match readBonsai() ({ wateredAt, tended, visitedAt? }) and not invent `stage`.
  const briefMatch = /### `brief`[\s\S]*?```json\n([\s\S]*?)\n```/.exec(doc);
  assert.ok(briefMatch, 'expected a JSON example under ### `brief`');
  const briefExample = JSON.parse(briefMatch[1]);
  assert.equal('stage' in briefExample.bonsai, false, 'bonsai must not contain invented `stage`');
  assert.deepEqual(readBonsai(briefExample.bonsai), briefExample.bonsai);

  // 2. reading.article example: blocks must match the real readArticle() shapes (`runs`, `parts`, `items`, `text` only for `code`).
  const articleMatch = /### `reading\.article`[^\n]*\n[\s\S]*?Response:\s*(?:```json\n([\s\S]*?)\n```|`([^`]+)`)/.exec(doc);
  assert.ok(articleMatch, 'expected a JSON response example under ### `reading.article`');
  const articleExample = JSON.parse(articleMatch[1] || articleMatch[2]);
  assert.equal(articleExample.ok, true);
  assert.equal(articleExample.article.state, 'ready');
  assert.ok(Array.isArray(articleExample.article.blocks) && articleExample.article.blocks.length > 0);

  const sampleHtml = [
    '<article>',
    '<h2>Heading</h2>',
    '<p>Opening paragraph with <em>emphasis</em> and enough words to be kept as a real article by the parser.</p>',
    '<blockquote><p>A quoted line.</p></blockquote>',
    '<ul><li>First item.</li></ul>',
    '<pre><code>const x = 1;</code></pre>',
    '</article>',
  ].join('');
  const real = readArticle(sampleHtml, 'https://example.test/post');
  const realKeysByType = new Map(real.blocks.map((b) => [b.type, Object.keys(b).sort()]));
  assert.ok(realKeysByType.size >= 5);

  for (const block of articleExample.article.blocks) {
    assert.ok(realKeysByType.has(block.type), `unexpected block type ${block.type}`);
    assert.deepEqual(Object.keys(block).sort(), realKeysByType.get(block.type), `keys for ${block.type} must match readArticle()`);
  }
  // Ensure the doc shows the non-code block kinds that were previously misdocumented.
  assert.ok(articleExample.article.blocks.some((b) => b.type === 'p' && Array.isArray(b.runs)));
  assert.ok(articleExample.article.blocks.some((b) => b.type === 'quote' && Array.isArray(b.parts)));
  assert.ok(articleExample.article.blocks.some((b) => b.type === 'list' && Array.isArray(b.items)));
  assert.ok(articleExample.article.blocks.some((b) => b.type === 'code' && typeof b.text === 'string'));
});

test('A23: chosenAt validation in phone.act rejects non-finite or negative values', async () => {
  const server = openActions(async () => ({}));
  await assert.rejects(server.send({ ...CHANGE, id: 'change-bad1', chosenAt: -1 }), { code: 'bad_message' });
  await assert.rejects(server.send({ ...CHANGE, id: 'change-bad2', chosenAt: '2026-12-14' }), { code: 'bad_message' });
  const ok = await server.send({ ...CHANGE, id: 'change-ok01', chosenAt: AT });
  assert.equal(ok.ok, true);
});

test('A23: newest chosenAt wins, older never overwrites newer, and ties break deterministically in both arrival orders', async () => {
  const MONDAY = Date.UTC(2026, 11, 14, 9);
  const TUESDAY = Date.UTC(2026, 11, 15, 9);
  const WEDNESDAY = Date.UTC(2026, 11, 16, 9);
  const FRIDAY = Date.UTC(2026, 11, 18, 9);

  // Pure comparator check
  assert.ok(compareChoice({ at: WEDNESDAY, tie: 'a' }, { at: MONDAY, tie: 'z' }) > 0);
  assert.ok(compareChoice({ at: MONDAY, tie: 'z' }, { at: WEDNESDAY, tie: 'a' }) < 0);
  assert.ok(compareChoice({ at: TUESDAY, tie: 'phone-b:c2' }, { at: TUESDAY, tie: 'phone-a:c1' }) > 0);
  assert.ok(compareChoice({ at: TUESDAY, tie: 'phone-a:c1' }, { at: TUESDAY, tie: 'phone-b:c2' }) < 0);
  assert.ok(compareChoice({ at: TUESDAY, tie: 'phone-z:c9' }, { at: TUESDAY, tie: SERVER_TIE }) < 0);

  // Helper to run two choices on the same reminder in either order and verify identical final state.
  async function runPair(order) {
    let nowMs = FRIDAY;
    let reminder = { id: 'r1', title: 'Initial', changedAt: MONDAY };
    const state = {};
    const ctx = {
      now: () => nowMs,
      doors: { person: {} },
      store: { choices: { isOn: () => true } },
      moduleStatus: async () => ({ reminders: { open: [reminder], done: [] } }),
      request: async (_m, _u, body) => {
        nowMs += 1;
        reminder = { ...reminder, title: body.title, changedAt: nowMs };
        return { ok: true, id: 'r1' };
      },
    };
    const results = [];
    for (const step of order) {
      try {
        await ACTION_HANDLERS.reminders({
          action: 'change',
          payload: { id: 'r1', title: step.title },
          chosenAt: step.chosenAt,
          changeId: step.changeId,
          deviceID: step.deviceID,
          door: {},
          ctx,
          state,
        });
        results.push({ id: step.changeId, ok: true });
      } catch (err) {
        results.push({ id: step.changeId, ok: false, code: err.code });
      }
    }
    return { finalTitle: reminder.title, results };
  }

  // 1. Out-of-order phone choices: Wednesday arrives first, then Tuesday arrives later -> Wednesday stays.
  const outOfOrder = await runPair([
    { deviceID: 'phone-a', changeId: 'chg-wed', chosenAt: WEDNESDAY, title: 'Wednesday choice' },
    { deviceID: 'phone-b', changeId: 'chg-tue', chosenAt: TUESDAY, title: 'Tuesday choice' },
  ]);
  assert.equal(outOfOrder.finalTitle, 'Wednesday choice');
  assert.deepEqual(outOfOrder.results, [
    { id: 'chg-wed', ok: true },
    { id: 'chg-tue', ok: false, code: 'conflict' },
  ]);

  // 2. Exact-millisecond tie between two phones: same winner ('Phone B') in BOTH arrival orders!
  const choiceA = { deviceID: 'phone-a', changeId: 'chg-0001', chosenAt: TUESDAY, title: 'Phone A' };
  const choiceB = { deviceID: 'phone-b', changeId: 'chg-0002', chosenAt: TUESDAY, title: 'Phone B' };
  const aThenB = await runPair([choiceA, choiceB]);
  const bThenA = await runPair([choiceB, choiceA]);
  assert.equal(aThenB.finalTitle, 'Phone B');
  assert.equal(bThenA.finalTitle, 'Phone B');
  assert.deepEqual(aThenB.results, [{ id: 'chg-0001', ok: true }, { id: 'chg-0002', ok: true }]);
  assert.deepEqual(bThenA.results, [{ id: 'chg-0002', ok: true }, { id: 'chg-0001', ok: false, code: 'conflict' }]);

  // 3. Exact-millisecond tie with a web/server edit: server edit stays (conflict).
  const webTie = await runPair([
    { deviceID: 'phone-z', changeId: 'chg-tie', chosenAt: MONDAY, title: 'Phone on Monday exact tie' },
  ]);
  assert.equal(webTie.finalTitle, 'Initial');
  assert.deepEqual(webTie.results, [{ id: 'chg-tie', ok: false, code: 'conflict' }]);
});
