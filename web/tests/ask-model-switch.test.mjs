/** Switching the model of Ask in one conversation: the list, the switch, privacy, limits and the fall back. All models are stand-ins. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { modelName } from '../server/modules/ai/ask-models.mjs';
import { talkStandIn, textOf, startAsk } from './ask-helpers.mjs';
import { fakeCredentials } from './server-mail-helpers.mjs';

const SOL = 'api|openai|gpt-6.2-sol';
const LOCAL = 'local|ollama|small:4b';

async function start(t, { isOllamaRunning = () => true } = {}) {
  const cloud = [];
  const local = [];
  const claude = [];
  const credentials = fakeCredentials();
  await credentials.set('openai', 'sk-invented-for-this-test');
  const answer = (words) => ({ text: JSON.stringify({ answer: words }), tokens: [100, 10] });
  const talk = talkStandIn(() => 'From Claude.', claude);
  const app = await startAsk(t, {
    ai: {
      credentials, askModelsTtlMs: 0,
      detect: async () => ({ clis: [{ id: 'claude', label: 'Claude Code' }], local: isOllamaRunning() ? [{ id: 'ollama', label: 'Ollama', models: ['small:4b'] }] : [] }),
      askCloud: async (request) => { cloud.push(request); return answer('From OpenAI.'); },
      askLocal: async (request) => { local.push(request); return answer('From this computer.'); },
    },
    talk: (request) => talk(request),
  });
  const models = (query = '') => app.call(`ask/models${query}`);
  const usual = async () => (await models()).current;
  return { app, cloud, local, claude, credentials, models, usual };
}
const byName = (list, id) => list.groups.flatMap(({ models }) => models).find((one) => one.id === id);

test('a model by its short name', () => {
  assert.deepEqual(['opus', 'fable', 'claude-opus-5-5', 'gpt-6.2-sol', 'small:4b'].map(modelName), ['Opus', 'Fable', 'Opus 5.5', 'GPT-6.2 Sol', 'small:4b']);
});

test('a conversation switches to another provider and back, and each answer says which model wrote it', async (t) => {
  const { app, cloud, claude, models, usual } = await start(t);
  const list = await models();
  assert.deepEqual(list.groups.map(({ label }) => label), ['Claude Code', 'Ollama', 'OpenAI'], 'only what is connected');
  assert.deepEqual(await usual(), { id: 'cli|claude|sonnet', name: 'Sonnet', provider: 'Claude Code' });
  assert.equal(byName(list, 'cli|claude|sonnet').isDefault, true);
  assert.ok(byName(list, 'cli|claude|fable'));
  assert.doesNotMatch(JSON.stringify(list), /sk-invented|choice|address/);

  // A private article is for no model, also not for a switched one.
  const secret = await app.idOf('A quieter');
  await app.call('choices/private', { id: secret, private: true });
  const first = await app.ask('What is new?', { screen: await app.screen() });
  assert.deepEqual([first.turn.by, first.turn.model, claude.length > 0, cloud.length], ['Claude Code', 'Sonnet', true, 0]);

  await app.call('ask/model', { conversation: first.conversation, model: SOL });
  assert.equal((await models(`?conversation=${first.conversation}`)).current.name, 'GPT-6.2 Sol');
  const second = await app.ask('And what else?', { conversation: first.conversation, screen: await app.screen() });
  assert.deepEqual([second.turn.by, second.turn.model, textOf(second.turn)], ['OpenAI key', 'GPT-6.2 Sol', 'From OpenAI.']);
  assert.deepEqual([cloud.at(-1).provider, cloud.at(-1).model], ['openai', 'gpt-6.2-sol']);
  assert.match(cloud.at(-1).prompt, /Why small museums/);
  assert.doesNotMatch(cloud.at(-1).prompt, /quieter kind of train|New wheels/);
  assert.equal((await app.view(first.conversation)).turns[0].model, 'Sonnet', 'the earlier answer keeps its own');
  const used = (await app.call('ai/usage')).today.byProvider;
  assert.ok(used.openai.calls >= 1 && used.claude.calls >= 1, 'counted against each provider');
  // Settings chooses OpenAI for nothing, and it still has its own row on the usage page.
  const row = (await app.call('ai/usage')).ais.find(({ id }) => id === 'openai');
  assert.ok(row.today.calls >= 1);

  // A new conversation starts on the default of Settings, and picking it again follows Settings.
  const other = await app.ask('Something new');
  assert.equal(other.turn.model, 'Sonnet');
  await app.call('ask/model', { conversation: first.conversation, model: 'cli|claude|sonnet' });
  assert.equal((await app.ask('Back again', { conversation: first.conversation })).turn.model, 'Sonnet');

  // Picked before the first question, it goes with that question.
  const picked = await app.ask('A first question', { model: LOCAL });
  assert.deepEqual([picked.turn.by, picked.turn.model, cloud.length], ['Ollama', 'small:4b', 1]);
});

test('a paused model is off with its reason, and a removed provider falls back to the default with one line', async (t) => {
  const { app, cloud, credentials, models } = await start(t);
  const first = await app.ask('Hello', { model: SOL });
  assert.equal(first.turn.model, 'GPT-6.2 Sol');

  await app.call('ai/budget', { monthly: 0.000001 });
  const limited = await models();
  assert.match(byName(limited, SOL).off, /monthly amount/i);
  assert.equal(byName(limited, 'cli|claude|opus').off, undefined);
  await assert.rejects(app.call('ask/model', { conversation: first.conversation, model: SOL }), /monthly amount/i);
  const calls = cloud.length;
  const held = await app.ask('Once more', { conversation: first.conversation });
  assert.notEqual(held.turn.state, 'done');
  assert.equal(cloud.length, calls, 'nothing is sent over the limit');
  if (held.turn.state === 'held') await app.call('ask/stop', { conversation: first.conversation });
  await app.call('ai/budget', { monthly: 0 });

  await credentials.remove('openai');
  const gone = await models(`?conversation=${first.conversation}`);
  assert.deepEqual([gone.gone, gone.current.name, gone.groups.some(({ label }) => label === 'OpenAI')], ['GPT-6.2 Sol', 'Sonnet', false]);
  const after = await app.ask('Still there?', { conversation: first.conversation });
  assert.deepEqual([after.turn.state, after.turn.gone, after.turn.model, cloud.length], ['done', 'GPT-6.2 Sol', 'Sonnet', calls]);
  assert.equal((await app.ask('And now?', { conversation: first.conversation })).turn.gone, undefined, 'said once');
  await assert.rejects(app.call('ask/model', { conversation: first.conversation, model: SOL }), /from the list/);
});

test('a conversation on a local model never goes to a cloud by itself when that model is gone', async (t) => {
  let isRunning = true;
  const { app, cloud, local, claude, models } = await start(t, { isOllamaRunning: () => isRunning });
  const first = await app.ask('Hello', { model: LOCAL });
  assert.equal(first.turn.by, 'Ollama');
  isRunning = false;
  const shown = await models(`?conversation=${first.conversation}`);
  assert.deepEqual([shown.gone, shown.isHeld, shown.current.name], ['small:4b', true, 'small:4b']);
  for (const text of ['Still there?', 'And now?']) {
    const { turn } = await app.ask(text, { conversation: first.conversation });
    assert.deepEqual([turn.state, turn.gone], ['failed', undefined]);
    assert.match(turn.message, /nothing was sent/);
  }
  assert.deepEqual([claude.length, cloud.length, local.length], [0, 0, 1]);
  // Only the person takes it to another one.
  await app.call('ask/model', { conversation: first.conversation, model: 'cli|claude|sonnet' });
  assert.equal((await app.ask('Now you', { conversation: first.conversation })).turn.by, 'Claude Code');
});
