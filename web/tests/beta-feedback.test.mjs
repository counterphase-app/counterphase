import test from 'node:test';
import assert from 'node:assert/strict';
import { openWork } from '../server/modules/work/book.mjs';
import { showsTaskGoal } from '../src/places/work/model.js';
import { taskMenuItems } from '../src/places/work/actions.js';
import { renderToday } from '../src/places/work/views.js';
import { NO_REASON, SYSTEM_PROMPT, headlineShare } from '../server/modules/ai/prompt.mjs';

test('Ask can record personal tasks without a goal and still requires goals for delegated work', () => {
  let rows = {};
  const store = { readRecords: () => rows, saveRecords: ({ work }) => { rows = work; }, recordChange() {}, markDeleted() {} };
  const open = () => openWork({ store, now: Date.now, here: () => 'Europe/London', onChange() {} });
  const agent = { id: 'ask', name: 'Your agent' };
  const task = { id: 'passport', title: 'Renew passport', assignee: 'person' };
  open().update(agent, { tasks: [task, { ...task, id: 'eggs', doneLooksLike: 'Unwanted' }] });
  const personal = Object.values(rows).filter(r => r.kind === 'task');
  assert.equal(personal.length, 2);
  for (const entry of personal) {
    assert.equal(entry.assignee, 'person');
    assert.equal(entry.doneLooksLike, undefined);
    assert.equal(showsTaskGoal(entry), false);
  }
  const delegated = { id: 'draft', title: 'Draft a checklist', assignee: 'agent' };
  assert.throws(() => open().update(agent, { tasks: [delegated] }), /doneLooksLike/);
  open().update(agent, { tasks: [{ ...delegated, doneLooksLike: 'Draft ready' }] });
  assert.ok(showsTaskGoal(Object.values(rows).find(r => r.ref === 'draft')));
});

test('reminders and personal entries have no goal card or goal menu regardless of author', () => {
  for (const entry of [{ kind: 'reminder', agent: 'a1' }, { agent: 'ask' }, { assignee: 'person', agent: 'ask' }]) {
    const task = { ...entry, id: 'a', title: 'Passport', group: 'today', state: 'todo', doneLooksLike: 'Old goal' };
    const state = { work: { unsent: {}, open: [] }, server: { work: { today: '2026-12-17', tasks: [task], projects: [], hasTasks: true } } };
    const html = renderToday(state, () => '');
    assert.match(html, /Passport/);
    assert.doesNotMatch(html, /Old goal|dll-panel/);
    assert.ok(!taskMenuItems(state, task, {}).some(x => /done when/i.test(x?.label)));
  }
});

test('mixed feed batches request English and suppress generic reasons and headline-only shares', () => {
  assert.match(SYSTEM_PROMPT, /British English, regardless of the language of the source/);
  assert.match(SYSTEM_PROMPT, /Apply this to why/);
  assert.match(SYSTEM_PROMPT, /For summary and keyPoints, choose English source sentences without translating or altering them/);
  for (const reason of ['El autor es alguien a quien sigues.', 'You follow this author.']) assert.ok(NO_REASON.test(reason));
  assert.ok(!NO_REASON.test('You follow this author for their work on networks.'));
  const post = { kind: 'social', title: 'Example post https://example.org/a #example', body: 'Example post' };
  assert.ok(headlineShare(post));
  assert.ok(!headlineShare({ ...post, body: 'The first results arrive tomorrow.' }));
});
