import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createConfigFile } from '../server/config.mjs';
import { AI_ATTEMPTS_TABLE, createAllowance, openAttempts } from '../server/modules/ai/attempts.mjs';
import { resolveChoiceFor } from '../server/modules/ai/limits.mjs';
import { effectiveExperienceLimit, effectiveUsageLevel } from '../server/modules/ai/usage-level.mjs';
import { openNew } from './start-helpers.mjs';

const local = { type: 'local', server: 'ollama', model: 'small:4b' };
const localMain = { ...local, model: 'large:8b' };
const cloud = { type: 'cli', cli: 'claude', model: 'default' };
const cloudSorter = { ...cloud, model: 'haiku' };
const paidKey = { type: 'api', provider: 'openai', model: 'default' };

test('local setup clears stale cloud roles and applies a provider-scoped Unlimited default', async (t) => {
  const { person, dataDir } = await openNew(t);
  const file = createConfigFile(dataDir);
  await file.write({ ...await file.read(), aiFor: { search: cloud }, aiBackup: cloud,
    aiCustomJobs: { ask: cloud }, aiRecommendedPrimary: { ai: cloud } });
  const started = await person('/api/start/begin', {
    ai: localMain, sortingAi: local, assistantAi: null, jobMode: 'custom',
    usageLevel: { preset: 'unlimited' },
  });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  const saved = await file.read();
  assert.deepEqual(saved.aiFor, { sorting: local });
  assert.equal(saved.aiBackup, undefined);
  assert.equal(saved.aiRecommendedPrimary, undefined);
  assert.deepEqual(resolveChoiceFor('read', saved), local);
  assert.deepEqual(resolveChoiceFor('mailSummary', saved), localMain);

  const choices = async () => (await person('/api/ai/choices')).body;
  assert.equal((await choices()).daily.limit, null);
  assert.equal((await choices()).experienceUnlimited, true);
  // A subscription CLI keeps the Unlimited default; a paid key brings the count of High back.
  assert.equal((await person('/api/ai/choices', { use: 'main', choice: cloud })).status, 200);
  assert.equal((await choices()).daily.limit, null);
  await file.write({ ...await file.read(), aiFor: { ...(await file.read()).aiFor, ask: paidKey } });
  assert.equal((await choices()).daily.limit, 144);
  assert.equal((await choices()).usageLevel.preset, 'high');
  assert.equal((await person('/api/ai/settings', { usageLevel: { preset: 'unlimited' } })).status, 200);
  assert.equal((await choices()).daily.limit, null, 'explicit Settings choice remains unlimited');
});

test('subscription CLI setup routes sorting to the requested same-provider model and defaults to Unlimited', async (t) => {
  const { person, dataDir } = await openNew(t);
  const { status, body } = await person('/api/start/begin', { ai: cloud, sortingAi: cloudSorter, jobMode: 'custom' });
  assert.equal(status, 200, JSON.stringify(body));
  const saved = await createConfigFile(dataDir).read();
  assert.equal(saved.aiJobMode, 'custom');
  assert.deepEqual(resolveChoiceFor('read', saved), cloudSorter);
  assert.deepEqual(resolveChoiceFor('mailSummary', saved), cloud);
  const choices = await person('/api/ai/choices');
  assert.equal(choices.body.usageLevel.preset, 'unlimited');
  assert.equal(choices.body.daily.limit, null);
});

test('local priority review and sorting pass the former daily ceilings while explicit limits still apply', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(AI_ATTEMPTS_TABLE);
  const desk = {
    config: { ai: localMain, aiFor: { sorting: local } },
    data: { localUnlimitedDefault: true, usageLevel: { preset: 'unlimited', limit: null }, experienceLimit: 0 },
  };
  const allowance = createAllowance({
    attempts: openAttempts(db, work => work()),
    level: provider => effectiveUsageLevel(desk, provider),
    getExperienceLimit: provider => effectiveExperienceLimit(desk, provider),
  });
  for (let i = 0; i < 210; i++) {
    assert.equal(allowance.reserve({ job: 'read', origin: 'automatic' }, { isLocal: true }).ok, true);
    assert.equal(allowance.reserve({ job: 'read', role: 'experience', origin: 'automatic' }, { isLocal: true }).ok, true);
  }
  // Local sorting is counted in its own pool, without a limit. Reviews stay in the daily total.
  assert.equal(allowance.usedToday(), 210);
  assert.deepEqual(allowance.poolToday('local'), { used: 210, limit: null });
  assert.equal(allowance.reserve({ job: 'read' }, { isLocal: false }).ok, false);
  desk.data.experienceLimitChosen = true;
  desk.data.experienceLimit = 72;
  assert.equal(allowance.reserve({ job: 'read', role: 'experience' }, { isLocal: true }).ok, false);
  desk.config.aiFor.ask = paidKey;
  assert.equal(allowance.limit(), 144);
  desk.data.localUnlimitedDefault = false;
  desk.data.usageLevel = { preset: 'custom', limit: 200 };
  assert.equal(allowance.limit(), 200);
  assert.equal(allowance.reserve({ job: 'read' }, { isLocal: true }).ok, true, 'automatic local sorting stays unlimited');
  assert.equal(allowance.reserve({ job: 'brief' }, { isLocal: true }).ok, false, 'other local jobs keep the daily total');
});

test('explicit custom automatic and review limits survive local setup and provider changes', async (t) => {
  const { person } = await openNew(t);
  const { status, body } = await person('/api/start/begin', {
    ai: localMain, sortingAi: local, jobMode: 'custom',
    usageLevel: { preset: 'custom', limit: 37 }, experienceLimit: 8,
  });
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal((await person('/api/ai/choices', { use: 'main', choice: cloud })).status, 200);
  const choices = (await person('/api/ai/choices')).body;
  assert.deepEqual(choices.usageLevel, { version: 1, preset: 'custom', limit: 37 });
  assert.equal(choices.daily.limit, 37);
  assert.equal(choices.experienceLimit, 8);
  assert.equal(choices.experienceUnlimited, false);
});
