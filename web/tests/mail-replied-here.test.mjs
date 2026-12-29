/**
 * A reply sent from here answers its mail at once (Test 8.1, tester run 6): the Brief and Waiting for you no longer say it
 * waits on the person, before the Sent folder or the mailbox's flag says so. Synthetic mail and a local stand-in server.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { startWriting } from './send-helpers.mjs';

test('a reply sent from here marks the mail answered before any Sent copy is read', async (t) => {
  // No Sent folder: nothing but the reply sent here can say the mail was answered.
  const { mail, send, reaches } = await startWriting(t, { folders: { Drafts: { mark: '\\Drafts' }, Archive: { mark: '\\Archive' } } });
  const inbox = async () => (await mail.call('list?box=inbox')).items;
  const [first] = await inbox();
  assert.equal(first.mail.isAnswered, false);
  const { draft } = await mail.call('draft', { answers: first.id });
  const saved = (await mail.call('draft/save', { id: draft.id, version: draft.version, to: draft.to, subject: draft.subject, text: 'Yes, nine is fine.' })).draft;
  await send(saved);
  await reaches(draft.id, 'sent');
  const after = (await inbox()).find(item => item.id === first.id);
  assert.equal(after?.mail.isAnswered, true);
});
