/** The agent in Counterphase changes a setting where the person is, with no trip to Settings (Marc, 16 Dec). */
import assert from 'node:assert/strict';
import test from 'node:test';

import { startAsk } from './ask-helpers.mjs';

test('Ask changes a shortcut in place: "archive" is Done, and nothing navigates', async (t) => {
  let answer = '';
  const app = await startAsk(t, { async script({ use, tools }) {
    assert.ok(tools.includes('change_settings'), 'Ask has change_settings');
    answer = await use('change_settings', { changes: [{ setting: 'shortcuts', value: 'archive: x' }] });
    return 'Done: archive is now X.';
  } });
  const { turn } = await app.ask('Change the shortcut for archive to X', { screen: await app.screen('Mail') });
  assert.equal(turn.state, 'done');
  assert.match(answer, /Done: Archive is now X\./);
  const { layout } = await app.call('layout/state');
  assert.equal(layout.shortcuts?.done, 'x');
  // No step took the person anywhere.
  assert.ok(!(turn.receipts || []).some(({ label }) => /^Went to/.test(label || '')), JSON.stringify(turn.receipts));
});

test('Ask refuses an unknown setting without changing anything', async (t) => {
  let answer = '';
  const app = await startAsk(t, { async script({ use }) {
    answer = await use('change_settings', { changes: [{ setting: 'shortcuts', value: 'fly: q' }] }).catch((err) => String(err?.message || err));
    return 'No.';
  } });
  await app.ask('Make q fly', { screen: await app.screen('Mail') });
  assert.match(answer, /Unknown shortcut/);
  const { layout } = await app.call('layout/state');
  assert.equal(layout.shortcuts?.fly, undefined);
});
