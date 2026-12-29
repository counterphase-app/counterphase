/** Test 6 stage 4: what the Mail sorter is told and asked. Invented mail only. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { buildMailPrompt, readSorting, SORT_PROMPT } from '../server/modules/mail/sort-prompt.mjs';
import { projectMailForSorting } from '../server/modules/ai/field-projection.mjs';

const T0 = Date.UTC(2026, 11, 21, 9);
const mail = { from: 'Noor Fen', title: 'Room booking', at: T0, text: 'I need the equipment list by 4 pm tomorrow so I can keep the room reserved.' };

test('the request says when a sender is a robot and how much it writes, never who it is', () => {
  const projected = projectMailForSorting({ ...mail, body: mail.text, isAutomated: true, senderVolume: 'frequent', address: 'noor@example.test' });
  const request = JSON.parse(buildMailPrompt([projected], T0));
  assert.equal(request.mails[0].automated, true);
  assert.equal(request.mails[0].senderVolume, 'frequent');
  assert.doesNotMatch(JSON.stringify(request), /noor@example\.test/);
  assert.match(SORT_PROMPT, /"automated": true when the sender is a robot/);
  assert.match(SORT_PROMPT, /- direct: optional boolean/);
  assert.match(SORT_PROMPT, /- evidence: optional\. The few words of the mail, copied exactly/);
});

test('the sorter says whether a person writes directly and quotes the words it rests on; invented words are dropped', () => {
  const [kept] = readSorting(JSON.stringify({ items: [{ n: 1, lane: 'matters', group: 'reply', line: 'The room needs the equipment list.', ask: 'Send the list by 4 pm', direct: true, evidence: 'the equipment list by 4 pm tomorrow' }] }), [mail]);
  assert.equal(kept.direct, true);
  assert.equal(kept.evidence, 'the equipment list by 4 pm tomorrow');
  const [invented] = readSorting(JSON.stringify({ items: [{ n: 1, lane: 'recent', line: 'The room needs the equipment list.', direct: false, evidence: 'please pay the invoice today' }] }), [mail]);
  assert.equal(invented.direct, false);
  assert.equal(invented.evidence, undefined);
  assert.equal(invented.lane, 'recent', 'a wrong quote never costs the rest of the answer');
});
