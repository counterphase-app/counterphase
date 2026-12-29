import assert from 'node:assert/strict';
import test from 'node:test';
import { feedImportance, feedTitle, mailImportance, relativeSourceDeadline, sourceDeadline, sourceQuestion } from '../src/shared/importance.js';

test('a high Feed rank needs a current stated interest and a reason', () => {
  const item = { id: 'article', title: 'Wetlands restoration begins', kind: 'reading' };
  assert.equal(feedImportance(item, 0, []).tier, 'second');
  assert.equal(feedImportance(item, 0, ['Libraries']).tier, 'second');
  assert.equal(feedImportance({ ...item, private: true }, 0, ['Wetlands']).tier, 'second');
  assert.deepEqual(feedImportance(item, 0, ['Wetlands']).evidence, ['article', 'interest:Wetlands']);
  assert.equal(feedImportance(item, 2, ['Wetlands']).tier, 'third');
  assert.equal(feedTitle({ title: 'Wetlands expand — Northbank Gazette', sourceLabel: 'Northbank Gazette' }), 'Wetlands expand');
});

test('reply priority requires a current, explicit request from non-bulk mail', () => {
  const question = sourceQuestion('Hello. Could you send the report?\n> Can you help with another issue?');
  assert.equal(question, 'Could you send the report?');
  assert.equal(sourceQuestion('FYI.\n> Could you send the report?'), '');
  const item = { id: 'message', mail: { group: 'reply', canFeatureReply: true, sourceQuestion: question } };
  assert.equal(mailImportance(item).tier, 'first');
  assert.equal(mailImportance({ ...item, mail: { ...item.mail, isAnswered: true } }).tier, 'second');
  assert.equal(mailImportance({ ...item, mail: { ...item.mail, canFeatureReply: false } }).tier, 'second');
  assert.equal(mailImportance({ ...item, mail: { group: 'reply', ask: 'Send report' } }).tier, 'second');
});

test('a deadline requires the matching time in an unquoted source passage', () => {
  const at = new Date(2027, 0, 20, 13, 30).getTime();
  const passage = 'by 2027-01-20 13:30';
  assert.deepEqual(sourceDeadline(`Could you reply ${passage}?`, at), { at, passage });
  assert.equal(sourceDeadline(`FYI\n> Could you reply ${passage}?`, at), undefined);
  assert.equal(sourceDeadline(`Could you reply ${passage}?`, at + 60_000), undefined);
});

test('confirmed topic evidence still needs matching text and high rank', () => {
  const item = { id: 'story', title: 'Wetlands expand - Reuters', sourceLabel: 'Reuters (via Google News)', priorityInterest: 'Wetlands' };
  assert.equal(feedTitle(item), 'Wetlands expand');
  assert.equal(feedImportance(item, 0, []).tier, 'first');
  assert.equal(feedImportance(item, 1, []).tier, 'second');
  assert.equal(feedImportance({ ...item, lowered: true }, 0, []).tier, 'second');
  assert.equal(feedImportance({ ...item, priorityInterest: 'Libraries' }, 0, []).tier, 'second');
});

test('dated requests retain the sender’s question and age out at a source cutoff', () => {
  const publishedAt = new Date(2027, 0, 19, 10).getTime();
  const at = new Date(2027, 0, 19, 13, 30).getTime();
  const body = 'The shop is open till around 13:30 today. Would Sunday suit you?';
  const item = { body, publishedAt, mail: { group: 'reply', canFeatureReply: true } };
  assert.equal(mailImportance(item, at - 1).question, 'Would Sunday suit you?');
  assert.equal(mailImportance(item, at).tier, 'second');
  assert.equal(relativeSourceDeadline('Please reply by today at 13:30.', publishedAt)?.at, at);
  assert.equal(sourceQuestion('FYI\nBegin forwarded message:\nWould Sunday suit you?'), '');
  assert.equal(mailImportance({ ...item, title: 'Note to self' }, at - 1).tier, 'second');
});
