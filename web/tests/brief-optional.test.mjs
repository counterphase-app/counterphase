import assert from 'node:assert/strict';
import test from 'node:test';
import { openReaders } from './server-readers-helpers.mjs';
import layout from '../server/modules/layout/index.mjs';
import brief from '../server/modules/brief/index.mjs';
import { createAiModule } from '../server/modules/ai/index.mjs';

const place = { name: 'Bergen', latitude: 60.39, longitude: 5.32 };
const panel = async (app) => (await app.person('/api/items')).body.modules;
const switchBrief = async (app, on) => {
  const answer = await app.person('/api/layout/change', { sections: on ? ['today', 'saved'] : ['saved'] });
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
};

function fixture() {
  const calls = { views: [], weather: [], prompts: [], files: [] };
  const pending = Promise.withResolvers();
  const mail = { id: 'one', kind: 'mail', status: 'active', title: 'Concert', gist: 'Doors open at eight.', extra: { attachments: 'one.pkpass' } };
  const module = { ...brief, start: (ctx) => brief.start({
    ...ctx,
    listView: async (door) => {
      calls.views.push(door.name);
      return door.name === 'person' ? [mail, { ...mail, id: 'two' }] : [mail];
    },
    listNeeds: async () => [{ item: 'one', detail: 'Concert' }],
    hasAi: () => false,
    canWriteEdition: () => true,
    doors: { ...ctx.doors, agents: { ...ctx.doors.agents, getItem: id => id === mail.id ? mail : null } },
    askAi: async (job, request) => {
      calls.prompts.push(request.signal);
      await pending.promise;
      return { text: '{}' };
    },
    fetchFn: async (_, { signal }) => {
      calls.weather.push(signal);
      await pending.promise;
      return { status: 503 };
    },
    request: async (_, path) => {
      // The edition writer reads the person's rules first: that answers at once. Only the mailbox is held.
      if (path === '/api/rules/list') return { rules: { list: [] } };
      calls.files.push(path);
      await pending.promise;
      return { files: [] };
    },
  }) };
  return { module, calls, pending };
}

test('the saved Brief switch survives restart and stops status, agent and weather work until enabled', async (t) => {
  const first = await openReaders(t, { modules: [layout, brief] });
  await switchBrief(first, false);
  assert.equal((await first.person('/api/brief/choices', { place, name: 'Robin' })).status, 200);
  await first.close();
  const { module, calls, pending } = fixture();
  pending.resolve();
  const app = await openReaders(t, { dataDir: first.dataDir, modules: [createAiModule(), layout, module] });
  for (let i = 0; i < 3; i++) {
    const status = await panel(app);
    assert.deepEqual(Object.keys(status.brief), ['choices']);
    assert.equal(status.brief.choices.name, 'Robin');
    assert.equal(status.ai.frontPage, undefined);
    const open = await app.person('/api/ai/front-page', { reason: 'open' });
    assert.equal(open.status, 200);
    assert.equal(open.body.id, null);
  }
  assert.deepEqual(calls, { views: [], weather: [], prompts: [], files: [] });
  assert.deepEqual((await app.agent('/api/items')).body.modules.brief, {});
  await switchBrief(app, true);
  const status = await panel(app);
  assert.equal(status.brief.choices.name, 'Robin');
  assert.ok(status.brief.greeting);
  assert.ok(calls.views.includes('person') && calls.views.includes('agents'));
  assert.equal(calls.weather.length, 1);
  assert.ok(calls.prompts.length > 0);
});

test('switching off cancels active work and discards a late mailbox response even after re-enabling', async (t) => {
  const { module, calls, pending } = fixture();
  const app = await openReaders(t, { modules: [layout, module] });
  try {
    await switchBrief(app, false);
    await app.person('/api/brief/choices', { place });
    await switchBrief(app, true);
    await panel(app);
    assert.equal(calls.weather[0].aborted, false);
    assert.equal(calls.prompts[0].aborted, false);
    assert.equal(calls.files.length, 1);
    await switchBrief(app, false);
    assert.equal(calls.weather[0].aborted, true);
    assert.equal(calls.prompts[0].aborted, true);
    await switchBrief(app, true);
    pending.resolve();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls.files.length, 1);
    await panel(app);
    assert.equal(calls.weather.length, 2);
    assert.equal(calls.prompts.length, 2);
    assert.equal(calls.files.length, 3);
  } finally {
    pending.resolve();
  }
});

test('Undo restores Brief activity and an outdated Undo cannot enable it again', async (t) => {
  const app = await openReaders(t, { modules: [layout, brief] });
  await switchBrief(app, false);
  const off = await panel(app);
  assert.deepEqual(Object.keys(off.brief), ['choices']);
  const { id } = off.layout.versions[0];
  assert.equal((await app.person('/api/layout/undo', { id })).status, 200);
  assert.ok((await panel(app)).brief.greeting);
  await switchBrief(app, false);
  assert.equal((await app.person('/api/layout/undo', { id })).status, 409);
  assert.deepEqual(Object.keys((await panel(app)).brief), ['choices']);
});
