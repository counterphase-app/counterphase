/** Message store: identity, mute, dedupe, expiry and answer binding. Synthetic fixtures only. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { createMessagesStore } from '../server/modules/messages/index.mjs';

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

function open() {
  let clock = Date.UTC(2026, 11, 14, 12, 0, 0);
  const now = () => clock;
  const store = createMessagesStore({ now });
  const advance = (ms) => { clock += ms; };
  const approve = (id) => store.approveAgent(id, true, clock);
  return { store, now, advance, approve };
}

const question = (overrides = {}) => ({
  agentId: 'agent-a',
  keyHash: 'hash-a',
  key: 'q-1',
  kind: 'question',
  title: 'Ship it?',
  text: 'Choose one.',
  choices: ['Yes', 'No'],
  answerType: 'choice',
  expiresAt: new Date(Date.UTC(2026, 11, 14, 12, 0, 0) + 7 * DAY_MS).toISOString(),
  ...overrides,
});

test('a new agent defaults to approved false and cannot send until the person approves it', () => {
  const { store, approve } = open();
  store.registerAgent({ id: 'agent-a', name: 'Claude Code', keyHash: 'hash-a' });
  assert.throws(() => store.ingestAgentMessage(question()), /approve/i);

  approve('agent-a');
  const sent = store.ingestAgentMessage(question());
  assert.equal(sent.duplicate, false);
  assert.equal(store.listMessagesForUser().length, 1);
});

test('the same (agentId, key) sent twice is one message and the second is a duplicate', () => {
  const { store, approve } = open();
  store.registerAgent({ id: 'agent-a', name: 'Claude Code', keyHash: 'hash-a', approved: true });
  const first = store.ingestAgentMessage(question());
  const second = store.ingestAgentMessage(question());

  assert.equal(first.duplicate, false);
  assert.equal(second.duplicate, true);
  assert.equal(second.id, first.id);
  assert.equal(store.listMessagesForUser().length, 1);
});

test('agent B cannot read, answer or collect agent A question', () => {
  const { store } = open();
  store.registerAgent({ id: 'agent-a', name: 'Claude Code', keyHash: 'hash-a', approved: true });
  store.registerAgent({ id: 'agent-b', name: 'Codex', keyHash: 'hash-b', approved: true });

  const message = store.ingestAgentMessage(question({ key: 'only-a' }));
  const answer = store.answerAgentMessage({ agentId: 'agent-a', questionId: message.id, choiceIndex: 0 });

  // B reads nothing and learns nothing about A's question.
  assert.deepEqual(store.getRepliesForAgent({ agentId: 'agent-b' }), { replies: [] });
  // B cannot answer A's question.
  assert.throws(
    () => store.answerAgentMessage({ agentId: 'agent-b', questionId: message.id, text: 'Yes' }),
    /not this agent/i,
  );
  // B cannot collect A's answer.
  assert.throws(
    () => store.ackReply({ agentId: 'agent-b', questionId: message.id, answerId: answer.id }),
    (err) => err.code === 'not_found' || err.code === 'invalid_request',
  );
  // A still collects its own answer.
  assert.equal(store.ackReply({ agentId: 'agent-a', questionId: message.id, answerId: answer.id }).ok, true);
});

test('a removed agent cannot send, read replies or ack replies, but its history stays dismissible', () => {
  const { store } = open();
  store.registerAgent({ id: 'agent-a', name: 'Claude Code', keyHash: 'hash-a', approved: true });
  const message = store.ingestAgentMessage(question({ key: 'before-removal' }));
  const answer = store.answerAgentMessage({ agentId: 'agent-a', questionId: message.id, choiceIndex: 0 });

  store.agents.remove('agent-a', Date.UTC(2026, 11, 14, 12, 5, 0));

  assert.throws(() => store.ingestAgentMessage(question({ key: 'after-removal' })), /approve/i);
  assert.deepEqual(store.getRepliesForAgent({ agentId: 'agent-a' }), { replies: [] });
  assert.throws(() => store.ackReply({ agentId: 'agent-a', questionId: message.id, answerId: answer.id }), /approve|collect/i);

  const list = store.listMessagesForUser({ includeSuppressed: true });
  assert.equal(list.length, 1);
  const dismissed = store.dismissAgentMessage({ messageId: message.id });
  assert.ok(dismissed.notificationState.dismissedAt, 'historical question is still dismissible');
});

test('an unnamed legacy agent cannot send or collect', () => {
  const { store } = open();
  store.registerAgent({ id: 'agent-legacy', name: '', keyHash: 'hash-legacy', approved: true });
  assert.throws(() => store.ingestAgentMessage(question({ agentId: 'agent-legacy', keyHash: 'hash-legacy' })), /approve/i);
  assert.deepEqual(store.getRepliesForAgent({ agentId: 'agent-legacy' }), { replies: [] });
  assert.throws(() => store.ackReply({ agentId: 'agent-legacy', questionId: 'x', answerId: 'y' }), /approve|collect/i);
});

test('a muted agent cannot send, its existing question hides while muted, and unmuting shows it again', () => {
  const { store } = open();
  store.registerAgent({ id: 'agent-a', name: 'Claude Code', keyHash: 'hash-a', approved: true });
  store.ingestAgentMessage(question({ key: 'existing' }));

  store.setAgentMuted('agent-a', true);

  assert.throws(() => store.ingestAgentMessage(question({ key: 'while-muted' })), /muted/i);
  assert.equal(store.listMessagesForUser().length, 0, 'muted agent question is hidden');
  const withSuppressed = store.listMessagesForUser({ includeSuppressed: true });
  assert.equal(withSuppressed.length, 1);
  assert.equal(withSuppressed[0].suppressedByMute, true);

  store.setAgentMuted('agent-a', false);
  assert.equal(store.listMessagesForUser().length, 1, 'unmuting shows the question again');
});

test('a question with four choices accepts one answer and rejects a fifth choice', () => {
  const { store } = open();
  store.registerAgent({ id: 'agent-a', name: 'Claude Code', keyHash: 'hash-a', approved: true });
  const message = store.ingestAgentMessage(question({
    key: 'four-choices',
    choices: ['One', 'Two', 'Three', 'Four'],
  }));

  assert.equal(message.choices.length, 4);
  const answer = store.answerAgentMessage({ agentId: 'agent-a', questionId: message.id, choiceIndex: 3 });
  assert.equal(answer.text, 'Four');
  assert.throws(() => store.answerAgentMessage({ agentId: 'agent-a', questionId: message.id, choiceIndex: 4 }), /choose one/i);
});

test('a dismissed question remains answerable later', () => {
  const { store } = open();
  store.registerAgent({ id: 'agent-a', name: 'Claude Code', keyHash: 'hash-a', approved: true });
  const message = store.ingestAgentMessage(question({ key: 'dismissed-q', answerType: 'text', choices: [] }));

  const dismissed = store.dismissAgentMessage({ messageId: message.id });
  assert.ok(dismissed.notificationState.dismissedAt);
  assert.equal(dismissed.notificationState.answeredAt, null);

  const answer = store.answerAgentMessage({ agentId: 'agent-a', questionId: message.id, text: 'Later' });
  assert.equal(answer.text, 'Later');
});

test('dismissing an alert sets seenAt, never answeredAt', () => {
  const { store } = open();
  store.registerAgent({ id: 'agent-a', name: 'Claude Code', keyHash: 'hash-a', approved: true });
  const message = store.ingestAgentMessage(question({
    key: 'alert-1',
    kind: 'alert',
    priority: 'urgent',
    text: 'Disk nearly full.',
    choices: [],
    answerType: 'text',
  }));

  const dismissed = store.dismissAgentMessage({ messageId: message.id });
  assert.ok(dismissed.notificationState.seenAt);
  assert.equal(dismissed.notificationState.answeredAt, null);
  assert.equal(dismissed.state, 'seen');
});

test('an expired question rejects a new answer and an ack of its pending answer', () => {
  const { store, advance, now } = open();
  store.registerAgent({ id: 'agent-a', name: 'Claude Code', keyHash: 'hash-a', approved: true });
  const message = store.ingestAgentMessage(question({
    key: 'short-q', answerType: 'text', choices: [],
    expiresAt: new Date(Date.UTC(2026, 11, 14, 12, 0, 0) + MINUTE_MS).toISOString(),
  }));

  const answer = store.answerAgentMessage({ agentId: 'agent-a', questionId: message.id, text: 'Before expiry' });
  advance(2 * MINUTE_MS);

  assert.throws(() => store.answerAgentMessage({ agentId: 'agent-a', questionId: message.id, text: 'Too late' }), /expired/i);
  assert.throws(() => store.ackReply({ agentId: 'agent-a', questionId: message.id, answerId: answer.id }), /expired/i);
  assert.deepEqual(store.getRepliesForAgent({ agentId: 'agent-a' }), { replies: [] });
  assert.deepEqual(store.expireAgentMessages(now()), [message.id]);
});

test('hostile text is stored and returned unchanged as plain text, never parsed', () => {
  const { store } = open();
  store.registerAgent({ id: 'agent-a', name: 'Claude Code', keyHash: 'hash-a', approved: true });
  const hostile = '<img src=x onerror=alert(1)>&"\';<script>alert(\'x\')</script>';
  const message = store.ingestAgentMessage(question({
    key: 'hostile',
    title: hostile,
    text: hostile,
    link: `javascript:${hostile}`,
    choices: ['<b>Yes</b>', '"No" & <i>maybe</i>'],
  }));

  assert.equal(message.title, hostile);
  assert.equal(message.text, hostile);
  assert.equal(message.link, `javascript:${hostile}`);
  assert.deepEqual(message.choices, ['<b>Yes</b>', '"No" & <i>maybe</i>']);
});

test('project-scoped answers inherit the message project; mismatched identity or caller-supplied project is rejected', () => {
  const { store } = open();
  store.registerAgent({ id: 'agent-a', name: 'Claude Code', keyHash: 'hash-a', approved: true });
  store.registerAgent({ id: 'agent-b', name: 'Codex', keyHash: 'hash-b', approved: true });
  const message = store.ingestAgentMessage(question({ key: 'project-q', answerType: 'text', choices: [], project: 'Alpha' }));

  const answer = store.answerAgentMessage({ agentId: 'agent-a', questionId: message.id, text: 'Done' });
  assert.equal(answer.project, 'Alpha');
  assert.equal(answer.agentId, 'agent-a');

  assert.throws(
    () => store.answerAgentMessage({ agentId: 'agent-b', questionId: message.id, text: 'Mine' }),
    /not this agent/i,
  );
  assert.throws(
    () => store.answerAgentMessage({ agentId: 'agent-a', questionId: message.id, text: 'Done', project: 'Alpha' }),
    /project/i,
  );
  assert.throws(
    () => store.answerAgentMessage({ agentId: 'agent-a', questionId: message.id, text: 'Done', project: null }),
    /project/i,
  );
});

test('private and No-AI reserved fields are rejected, and non-string text fields are refused', () => {
  const { store } = open();
  store.registerAgent({ id: 'agent-a', name: 'Claude Code', keyHash: 'hash-a', approved: true });

  for (const field of ['privateItemId', 'noAIItemId', 'noAiItemId']) {
    assert.throws(() => store.ingestAgentMessage(question({ key: `reserved-${field}`, [field]: 'item-1' })), /Private|No-AI|private/i);
  }
  for (const visibility of ['private', 'no-ai', 'noAI']) {
    assert.throws(() => store.ingestAgentMessage(question({ key: `visibility-${visibility}`, visibility })), /Private|No-AI|private/i);
  }

  assert.throws(() => store.ingestAgentMessage(question({ key: 'bad-title', title: {} })), /text/i);
  assert.throws(() => store.ingestAgentMessage(question({ key: 'bad-text', text: ['not text'] })), /text/i);
  assert.throws(() => store.ingestAgentMessage(question({ key: 'bad-link', link: { url: 'https://example.test' } })), /text/i);
  assert.throws(() => store.ingestAgentMessage(question({ key: 'bad-choice', choices: ['Yes', { label: 'No' }] })), /text/i);
});

test('agent key hashes never appear in message views, replies or error responses', () => {
  const { store } = open();
  const secretHash = 'SECRET-HASH-NEVER-SHOWN';
  store.registerAgent({ id: 'agent-a', name: 'Claude Code', keyHash: secretHash, approved: true });
  store.ingestAgentMessage(question({ key: 'no-hash', keyHash: secretHash, answerType: 'text', choices: [] }));
  store.answerAgentMessage({ agentId: 'agent-a', questionId: store.listMessagesForUser()[0].id, text: 'Answer' });

  const listJson = JSON.stringify(store.listMessagesForUser({ includeSuppressed: true }));
  assert.equal(listJson.includes(secretHash), false, 'message views must not include the key hash');
  const repliesJson = JSON.stringify(store.getRepliesForAgent({ agentId: 'agent-a' }));
  assert.equal(repliesJson.includes(secretHash), false, 'replies must not include the key hash');

  let errorText = '';
  try {
    store.ingestAgentMessage(question({ key: 'wrong-hash', keyHash: 'WRONG-HASH' }));
  } catch (err) {
    errorText = JSON.stringify(err, Object.getOwnPropertyNames(err));
  }
  assert.equal(errorText.includes(secretHash), false, 'errors must not echo the key hash');
});
