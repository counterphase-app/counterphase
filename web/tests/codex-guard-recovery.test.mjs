import assert from 'node:assert/strict';
import test from 'node:test';
import { createAsk } from '../server/modules/ai/jobs.mjs';
import { AiError } from '../server/modules/ai/errors.mjs';
import { createLimits, classifyAiPauseReason } from '../server/modules/ai/limits.mjs';
import { readSaved } from '../server/modules/ai/saved.mjs';
import { summarizeHealth } from '../src/state/connectivity.js';

const old = 'Codex started with tools that Counterphase had switched off, so it was stopped. Nothing was done with them.';
const blocked = new AiError('attention', 'Tool blocked.', { reason: 'codex_tool_blocked' });

test('restart forgets obsolete tool pauses and detects other provider blockers afresh', async () => {
  const pauses = {
    luna: { until: null, reason: 'auth', message: old },
    'account:codex': { until: null, reason: 'auth', message: 'Codex is not signed in.' },
    quota: { until: 123, reason: 'usage_pause', message: 'Low allowance' },
    guard: { until: null, reason: blocked.reason, message: blocked.message },
  };
  const { data } = await readSaved({ store: { readRecords: k => k === 'ai_state'
    ? { settings: {}, progress: { pauses: structuredClone(pauses) } } : {} } });
  assert.equal(data.pauses, undefined);
});

test('a blocked Ask stops once and leaves the same Codex model available to sort', async () => {
  const ai = { key: 'luna', account: 'codex', supported: true, label: 'Codex' };
  const calls = [];
  const desk = { config: { ai }, data: { pauses: {} }, now: Date.now, describe: choice => choice,
    meter: { heldBy: () => null, overBudget: () => null },
    send: async job => { calls.push(job); if (job === 'ask') throw blocked; return { text: 'sorted' }; } };
  desk.limits = createLimits(desk);
  const ask = createAsk(desk);
  await assert.rejects(ask('ask', {}, { isAsked: true }), { kind: 'unusable', reason: blocked.reason });
  assert.equal(desk.limits.pauseOf('read'), null);
  assert.equal((await ask('mail', {})).text, 'sorted');
  assert.deepEqual(calls, ['ask', 'mail']);
});

test('guard failures and genuine sign-in errors have distinct alerts', () => {
  assert.equal(classifyAiPauseReason(blocked), blocked.reason);
  assert.equal(classifyAiPauseReason(new AiError('attention', 'Model unavailable.')), 'other');
  assert.equal(classifyAiPauseReason(new AiError('attention', 'OpenAI did not accept the key.')), 'auth');
  const title = reason => summarizeHealth({ ai: { label: 'Codex', state: 'attention', reason } }).aiAlert.title;
  assert.equal(title(blocked.reason), 'Codex needs attention');
  assert.equal(title('auth'), 'Sign in to Codex');
});

test('the person can retry the Brief while a separate sorting block stays intact', async () => {
  const { createRoutes } = await import('../server/modules/ai/routes.mjs');
  const ai = { key: 'luna', account: 'codex', supported: true, label: 'Codex' };
  const desk = { data: { results: {} }, config: { ai }, now: Date.now, describe: choice => choice,
    doors: { person: {} }, store: { touch() {}, events: { emit() {} } },
    status: () => ({ state: 'ready', message: 'Sorting' }), lessons: { list: () => [] },
    saved: { save: async () => {} }, calls: { wake() {} }, meter: { heldBy: () => null, overBudget: () => null } };
  desk.limits = createLimits(desk);
  const signIn = new AiError('attention', 'Codex is not signed in.');
  desk.limits.pauseAfter(ai, signIn, { job: 'brief' });
  desk.limits.pauseAfter(ai, signIn, { job: 'read' });
  const route = createRoutes(desk).find(r => r.path === '/api/ai/retry');
  assert.equal(route.door, 'person');
  await route.handle({ body: { scope: 'brief-tool' } });
  assert.equal(desk.limits.pauseOf('brief'), null);
  assert.equal(desk.limits.pauseOf('read').reason, 'auth');
});

test('AI settings uses the choices warning when the general status only reports healthy sorting', async () => {
  const { renderAiSettings } = await import('../src/places/settings/aiSettings.js');
  const status = { state: 'ready', message: 'Jev reads everything' };
  const choices = { main: null, for: { sorting: { type: 'decision', provider: 'jev' } },
    uses: ['sorting'], options: [], keys: { available: false }, rolesStatus: { intelligence: { state: 'attention',
      reason: 'codex_tool_blocked', available: false }, sorting: { available: true } } };
  const render = () => renderAiSettings({ status, choices, learnt: [], failed: 0 });
  assert.match(render(), /data-role-warning="intelligence"[^]*id="brief-tool-retry"/);
  assert.doesNotMatch(render(), /Set up Intelligence|Jev reads everything/);
  status.roles = choices.rolesStatus;
  assert.equal(render().split('Resume Intelligence').length, 2);
  choices.rolesStatus.intelligence.reason = 'auth';
  assert.match(render(), /Set up Intelligence/);
  assert.doesNotMatch(render(), /Resume Intelligence/);
});

test('a tool that Codex reaches for is asked again, and exhausting the guard retries leaves the sorting lane available', async () => {
  const { askCodex, TOOL_SLIP_TRIES } = await import('../server/modules/ai/codex.mjs');
  const warn = console.warn;
  const said = [];
  console.warn = (line) => said.push(line);
  try {
    let asked = 0;
    const slipOnce = async ({ systemPrompt }) => { asked += 1; if (asked === 1) throw new AiError('attention', blocked.message, { reason: blocked.reason, step: 'web_search' }); return { text: systemPrompt }; };
    const answer = await askCodex({ systemPrompt: 'Sort these.' }, slipOnce);
    assert.equal(asked, 2);
    assert.match(answer.text, /^You have no tools here[\s\S]*Do not attempt to call a tool\.\n\nSort these\.$/);
    assert.equal(said.length, 1);
    assert.match(said[0], /web_search/);
    asked = 0;
    await assert.rejects(askCodex({ systemPrompt: '' }, async () => { asked += 1; throw blocked; }), { reason: blocked.reason });
    assert.equal(asked, TOOL_SLIP_TRIES);
    asked = 0;
    await assert.rejects(askCodex({ systemPrompt: '' }, async () => { asked += 1; throw new AiError('attention', 'Codex is not signed in.'); }), { kind: 'attention' });
    assert.equal(asked, 1, 'another problem is not asked again');
  } finally {
    console.warn = warn;
  }

  let at = 1_000_000;
  const ai = { key: 'luna', account: 'codex', supported: true, label: 'Codex' };
  const desk = { config: { ai }, data: { pauses: {} }, now: () => at, describe: (choice) => choice, meter: { heldBy: () => null, overBudget: () => null } };
  const limits = createLimits(desk);
  limits.pauseAfter(ai, blocked);
  assert.equal(limits.pauseOf('read'), null, 'the worker can retry or use a smaller batch');
  limits.pauseAfter(ai, new AiError('attention', 'Codex is not signed in.'));
  assert.equal(limits.pauseOf('read').until, null, 'a real problem for the person still stops');
});
