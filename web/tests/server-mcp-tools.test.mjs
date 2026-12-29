import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';

import { ACTIONS } from '../server/contract.mjs';
import { serveStdio } from '../server/mcp/protocol.mjs';
import { createTools } from '../server/mcp/tools.mjs';

test('only the reading tools say that they just read, and nothing is destructive', () => {
  const tools = createTools({ client: null }).map((tool) => tool.definition);
  const reading = tools.filter(({ annotations }) => annotations.readOnlyHint).map(({ name }) => name);
  assert.deepEqual(reading, ['feed_overview', 'list_feed_stories', 'list_items', 'list_in_progress', 'search_items', 'open_item', 'find_older_items', 'list_sources', 'page_settings', 'list_rules', 'list_reminders', 'list_tasks', 'list_trending', 'read_brief', 'list_parcels', 'list_work', 'get_replies', 'list_settings', 'list_unlabelled_items', 'look_at_screen']);
  assert.deepEqual(tools.filter(({ annotations }) => !annotations.readOnlyHint).map(({ name }) => name),
    ['update_items', 'create_note', 'add_to_item_note', 'change_page', 'change_topics', 'suggest_sources', 'suggest_learning_pause', 'suggest_modules', 'suggest_rule', 'suggest_event', 'propose_task', 'update_work', 'send_message', 'remove_sources', 'undo_page_change', 'propose_goal', 'propose_override', 'change_settings', 'set_item_labels', 'save_links', 'mark_consumed', 'save_to_notes_folder', 'use_screen', 'write_mail']);
  assert.deepEqual(tools.find(({ name }) => name === 'update_items').inputSchema.properties.action.enum, Object.keys(ACTIONS));
  for (const { name, annotations, inputSchema } of tools) {
    assert.match(name, /^[a-z_]{1,64}$/);
    assert.equal(annotations.destructiveHint, false);
    assert.equal(annotations.openWorldHint, false);
    assert.equal(inputSchema.additionalProperties, false);
  }
});

test('each action sends only its own change, and a vanished item is reported', async () => {
  const item = { id: 'x', kind: 'reading', status: 'active', saved: false, pinned: false, read: false, userNote: '' };
  const sent = [];
  const client = { readFeed: async () => ({ items: [item] }), applyChange: async (change) => (sent.push(change), { ignored: ['x'] }) };
  const run = (name, args) => createTools({ client }).find((tool) => tool.definition.name === name).run(args);
  for (const [action, change] of Object.entries(ACTIONS)) {
    sent.length = 0;
    assert.match((await run('update_items', { ids: ['x', 'x'], action }))[0], /0 items\. 1 no longer exist/);
    assert.deepEqual(sent, [{ changes: [{ id: 'x', ...change }] }]);
  }
  await assert.rejects(run('add_to_item_note', { id: 'x', text: 'a' }), { code: 'not_found' });
});

test('a cancelled request stops, gets no answer, and does not stop the others', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  let stopped = false;
  const tools = [
    { definition: { name: 'slow', inputSchema: { type: 'object' } }, run: (_args, signal) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => {
        stopped = true;
        reject(signal.reason);
      });
    }) },
    { definition: { name: 'broken', inputSchema: { type: 'object' } }, run: async () => {
      throw new Error('private detail');
    } },
  ];
  const finished = serveStdio({ input, output, serverInfo: { name: 'x', version: '1' }, instructions: '', tools });
  const send = (message) => input.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  send({ id: 0, method: 'initialize', params: { protocolVersion: '2025-11-25' } });
  send({ id: 1, method: 'tools/call', params: { name: 'slow' } });
  send({ method: 'notifications/cancelled', params: { requestId: 1 } });
  send({ id: 2, method: 'tools/call', params: { name: 'broken' } });
  input.end();
  await finished;
  output.end();
  const written = (await output.toArray()).join('');
  const answers = written.trim().split('\n').map((text) => JSON.parse(text));
  assert.equal(stopped, true);
  assert.deepEqual(answers.map(({ id }) => id), [0, 2]);
  assert.equal(answers[1].error.code, -32603);
  assert.ok(!JSON.stringify(answers).includes('private detail'));
});

test('marking a mail done says that nothing changed in the mailbox', async () => {
  const item = { id: 'm', kind: 'mail', status: 'active', mail: { box: 'inbox' } };
  const client = { readFeed: async () => ({ items: [item] }), applyChange: async () => ({ ignored: [] }) };
  const update = createTools({ client }).find((tool) => tool.definition.name === 'update_items');
  assert.ok((await update.run({ ids: ['m'], action: 'done' })).includes('Marked 1 mail done in Counterphase only. Nothing changed in the mailbox: the mail stays in the inbox there. An agent cannot archive or delete mail there by itself.'));
  assert.ok((await update.run({ ids: ['m'], action: 'later' })).includes('For 1 mail this changed Counterphase only. Nothing changed in the mailbox.'));
});

test('finding no older item does not say that there is none', async () => {
  const find = createTools({ client: { findOlder: async () => [] } }).find((tool) => tool.definition.name === 'find_older_items');
  const [said] = await find.run({ query: 'kiln' });
  assert.match(said, /^Found: 0\. Do not tell the person that there is no such item\. When a source is new, .*last 3 days \(at least 3\) at once\./);
});
