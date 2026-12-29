/** Rules and the choices of AIs, together with Recently changed, a restore and the export. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { collectExport } from '../server/commands/export.mjs';
import { createConfigFile } from '../server/config.mjs';
import { openCopy, openDatabaseForReading, openTable } from '../server/database.mjs';
import { finish, look, putInPlace } from '../server/modules/keep/restore.mjs';
import { createKeepModule } from '../server/modules/keep/index.mjs';
import { until } from './server-mail-helpers.mjs';
import { article, judging, openRules, standIn, video } from './server-rules-helpers.mjs';

const videos = [video(1, { title: 'Golf one' }), video(2, { title: 'Golf two' })];
const articles = [article(1, { title: 'Boats' })];
const DAY = 'usage-2026-12-01';
const keep = createKeepModule({ credentials: { has: async () => false, remove: async () => {} } });

async function open(t, options = {}) {
  const app = await openRules(t, { articles, videos, extra: [keep], ...options });
  const changes = async () => (await app.person('/api/keep/changes')).body.changes;
  return {
    ...app, changes,
    row: async (label) => (await changes()).find((one) => one.label === label && !one.undone),
    undo: async (n) => (await app.person('/api/keep/changes/undo', { n })).body,
    /** Writing down what a rule hid comes a moment later. */
    async hid(count) {
      await until(async () => (await changes()).some((one) => one.label === 'Hid' && !one.undone && (one.count || 1) === count), 'the row of the rule');
      return (await changes()).find((one) => one.label === 'Hid' && !one.undone);
    },
  };
}

test('what a rule hid is in “Recently changed” with the rule, and Undo shows it again while the rule stays', async (t) => {
  const app = await open(t);
  await app.write('Never show me Harbour Lab');
  const row = await app.hid(2);
  assert.deepEqual([row.by, row.because, row.count], ['rule', (await app.rules()).list[0].label, 2]);
  assert.equal((await app.row('Made a rule')).by, 'person');
  assert.deepEqual(await app.hidden(), ['Golf one', 'Golf two']);
  await app.undo(row.n);
  assert.deepEqual(await app.hidden(), []);
  assert.equal((await app.rules()).list.length, 1);
  assert.equal((await app.row('Hid')), undefined);
  // Showing them is an exception, so the rule itself can still be undone.
  await app.undo((await app.row('Made a rule')).n);
  assert.equal((await app.rules()).list.length, 0);
});

test('what the person does with a rule can be undone in both places, and says so in both', async (t) => {
  const app = await open(t);
  const { rule } = await app.write('Never show me Harbour Lab');
  await app.hid(2);
  const { change } = await app.call('change', { id: rule, action: 'pause' });
  await until(async () => !(await app.row('Hid')), 'nothing is hidden any more');
  await app.call('undo', { change });
  assert.ok((await app.changes()).find(({ label }) => label === 'Paused a rule').undone);
  await app.hid(2);
  await app.call('change', { id: rule, action: 'delete' });
  await app.undo((await app.row('Deleted a rule')).n);
  assert.equal((await app.rules()).list[0].id, rule);

  const boats = (await app.items()).Boats;
  await app.call('feel', { id: boats.id, wish: 'less' });
  const asked = await app.row('Asked for');
  assert.match(asked.title, /^Less of /);
  await app.undo(asked.n);
  assert.deepEqual((await app.rules()).felt, {});
});

test('a better reason from the AI is the same change', async (t) => {
  const ai = standIn({ judge: judging(() => 'no'), reason: ({ reasons }) => ({ n: reasons.length, about: '' }) });
  const app = await open(t, { ai });
  const { id } = (await app.items()).Boats;
  await app.call('feel', { id, wish: 'less' });
  await app.call('refined', { id });
  assert.equal((await app.changes()).filter(({ label }) => label === 'Asked for').length, 1);
});

test('agents hear nothing of it', async (t) => {
  const app = await open(t);
  await app.write('Never show me Harbour Lab');
  await app.hid(2);
  assert.equal((await app.agent('/api/keep/changes')).status, 403);
});

test('a restore brings back rules, but not one that was deleted, nor an AI that was taken away', async (t) => {
  const app = await open(t);
  const { rule: deleted } = await app.write('Never show me Harbour Lab');
  const { rule: kept } = await app.write('Show me less of The Paper');
  const config = createConfigFile(app.dataDir);
  const then = { type: 'api', provider: 'openai', model: 'default' };
  await config.write({ ...(await config.read()), aiFor: { sort: then }, aiBackup: then, aiBudget: { monthly: 50 } });
  const daily = path.join(app.dataDir, 'backups', 'daily');
  const list = async () => (await app.person('/api/keep/backups')).body.backups;
  await until(async () => (await list()).length === 1, 'the first backup of the day');
  await fs.rm(path.join(daily, (await list())[0].id), { recursive: true });
  await app.person('/api/keep/backups/settings', { on: true });
  await app.call('change', { id: deleted, action: 'delete' });
  await app.call('change', { id: kept, action: 'pause' });
  const { rule: newer } = await app.write('Never show me The Paper');
  await config.write({ ...(await config.read()), aiFor: {}, aiBackup: undefined, aiBudget: { monthly: 5 } });

  const [{ id }] = await list();
  const backup = /** @type {any} */ ({ id, at: 1, kind: 'daily', dir: path.join(daily, id) });
  const { holds, goes, staysDeleted } = await look({ dataDir: app.dataDir, backup });
  assert.deepEqual([holds.rules, goes.rules.count, staysDeleted.rules], [1, 1, 1]);
  await app.close();
  const write = (dir, records) => {
    const db = openCopy(dir);
    for (const [name, value] of Object.entries(records)) openTable(db, 'ai_state').put(name, value);
    db.close();
  };
  const usage = (calls) => ({ settings: { mode: 'off' }, [DAY]: { openai: { sort: { calls } } } });
  write(backup.dir, { ...usage(1), progress: {} });
  write(app.dataDir, { ...usage(8), progress: { pauses: { openai: { until: 9 } } } });
  await putInPlace({ dataDir: app.dataDir, backup, at: Date.now() });
  await finish(app.dataDir);
  const db = await openDatabaseForReading(app.dataDir);
  const used = openTable(db, 'ai_state').read();
  db.close();
  assert.deepEqual([used.get(DAY).openai.sort.calls, Object.keys(used.get('progress').pauses)], [8, ['openai']]);
  // Before the next start, which writes its own.
  const now = await config.read();
  const again = await open(t, { dataDir: app.dataDir });
  const { list: rules } = await again.rules();
  assert.deepEqual(rules.map(({ id: one, paused }) => [one, Boolean(paused)]), [[kept, false]]);
  assert.ok(!rules.some((one) => one.id === newer));
  assert.deepEqual([now.aiFor, now.aiBackup, now.aiBudget], [{}, undefined, { monthly: 5 }]);
  // Undo is the person's own way back.
  await again.undo((await again.row('Deleted a rule')).n);
  assert.ok((await again.rules()).list.some(({ id }) => id === deleted));
});

test('rules, how they changed and which AI does what are in the export, and nothing that opens anything', async (t) => {
  const app = await open(t);
  const { rule } = await app.write('Never show me Harbour Lab');
  await app.call('change', { id: rule, action: 'pause' });
  await app.agent('/api/rules/propose', { text: 'Show me less about sailing' });
  const config = createConfigFile(app.dataDir);
  await config.write({ ...(await config.read()), aiFor: { sort: { type: 'api', provider: 'openai', model: 'default' } } });
  await fs.writeFile(path.join(app.dataDir, 'modules', 'phone.key'), '{"key":"not-for-anybody"}');
  await fs.writeFile(path.join(app.dataDir, 'modules', 'brief.json'), JSON.stringify({ format: 'counterphase-brief-1', name: 'Ada', countdowns: [{ name: 'Holiday', day: '2027-07-01' }], clocks: [], recent: [{ text: 'A line', at: 1 }] }));
  const { files } = await collectExport({ dataDir: app.dataDir });
  const data = JSON.parse(files.find(({ name }) => name === 'counterphase.json').text);
  assert.deepEqual([data.rules.map(({ id }) => id), data.ruleChanges.length, data.setup.aiFor.sort.provider], [[rule], 2, 'openai']);
  assert.match(files.find(({ name }) => name === 'What you chose.md').text, /## More, less and rules\n\n- Never Harbour Lab \(paused\)/);
  assert.deepEqual([data.brief.name, data.brief.recent], ['Ada', undefined]);
  assert.match(files.find(({ name }) => name === 'What you chose.md').text, /Holiday: 1 July 2027/);
  const all = files.map(({ text }) => text).join('\n');
  for (const secret of ['not-for-anybody', 'sailing']) assert.ok(!all.includes(secret), secret);
});
