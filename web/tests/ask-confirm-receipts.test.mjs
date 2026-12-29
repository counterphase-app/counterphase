/** Confirmation receipts and Undo for settings changed by Ask. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { confirmLine, undoLine } from '../server/modules/ask/confirm-words.mjs';
import { startAsk } from './ask-helpers.mjs';

const FORBIDDEN = /Went to|Pressed|button/i;

function assertCleanReceipts(receipts) {
  for (const receipt of receipts) {
    assert.doesNotMatch(receipt.label || '', FORBIDDEN, JSON.stringify(receipt));
    assert.doesNotMatch(receipt.undoLabel || '', FORBIDDEN, JSON.stringify(receipt));
  }
}

test('changing archive shortcut to v makes one receipt and Undo puts E back', async (t) => {
  let answer = '';
  const app = await startAsk(t, {
    async script({ use }) {
      answer = await use('change_settings', { changes: [{ setting: 'shortcuts', value: 'archive: v' }] });
      return 'Archive is now V.';
    },
  });
  const { conversation, turn } = await app.ask('Change archive to v', { screen: await app.screen('Mail') });
  assert.equal(turn.state, 'done');
  assert.match(answer, /^Done: Archive is now V\. The person sees this with Undo, so answer only “Done\.” and don't repeat it\.$/);
  assert.equal(turn.receipts.length, 1);
  assert.equal(turn.receipts[0].label, 'Archive is now V.');
  assert.equal(turn.receipts[0].undoLabel, 'Archive is back to E.');
  assert.equal(turn.receipts[0].canUndo, true);
  assertCleanReceipts(turn.receipts);

  assert.equal((await app.call('layout/state')).layout.shortcuts?.done, 'v');

  await app.call('ask/undo', { conversation, receipt: turn.receipts[0].id });
  assert.equal((await app.call('layout/state')).layout.shortcuts?.done, undefined);
  await assert.rejects(app.call('ask/undo', { conversation, receipt: turn.receipts[0].id }), /no longer be undone/);
});

test('appearance dark and light produce the dark mode confirmation and Undo lines', async (t) => {
  let step = 0;
  const app = await startAsk(t, {
    async script({ use }) {
      step += 1;
      if (step === 1) {
        await use('change_settings', { changes: [{ setting: 'appearance', value: 'dark' }] });
        return 'Dark mode on.';
      }
      await use('change_settings', { changes: [{ setting: 'appearance', value: 'light' }] });
      return 'Dark mode off.';
    },
  });

  const first = await app.ask('Turn dark mode on', { screen: await app.screen('Brief') });
  assert.equal(first.turn.receipts.length, 1);
  assert.equal(first.turn.receipts[0].label, 'Dark mode on.');
  assert.equal(first.turn.receipts[0].undoLabel, 'Back to light mode.');
  assert.equal(first.turn.receipts[0].canUndo, true);
  assertCleanReceipts(first.turn.receipts);
  const darkTheme = (await app.call('layout/state')).layout.theme;
  assert.notEqual(darkTheme, 'computer');

  const second = await app.ask('Turn dark mode off', { screen: await app.screen('Brief') });
  assert.equal(second.turn.receipts.length, 1);
  assert.equal(second.turn.receipts[0].label, 'Dark mode off.');
  assert.equal(second.turn.receipts[0].undoLabel, 'Back to dark mode.');
  assert.equal(second.turn.receipts[0].canUndo, true);
  assertCleanReceipts(second.turn.receipts);

  await app.call('ask/undo', { conversation: second.conversation, receipt: second.turn.receipts[0].id });
  assert.equal((await app.call('layout/state')).layout.theme, darkTheme);
});

test('briefAmount uses "How much to show" confirmation and Undo lines', async (t) => {
  const app = await startAsk(t, {
    async script({ use }) {
      await use('change_settings', { changes: [{ setting: 'briefAmount', value: 'calm' }] });
      return 'How much to show: Calm.';
    },
  });

  const { conversation, turn } = await app.ask('Show less in the Brief', { screen: await app.screen('Brief') });
  assert.equal(turn.receipts.length, 1);
  assert.equal(turn.receipts[0].label, 'How much to show: Calm.');
  assert.equal(turn.receipts[0].undoLabel, 'Back to Balanced.');
  assert.equal(turn.receipts[0].canUndo, true);
  assertCleanReceipts(turn.receipts);
  assert.equal((await app.call('layout/state')).layout.briefAmount, 'calm');

  await app.call('ask/undo', { conversation, receipt: turn.receipts[0].id });
  assert.equal((await app.call('layout/state')).layout.briefAmount, 'balanced');
});

test('two settings in one call make two receipts, both undoable, and one Undo puts both back', async (t) => {
  const app = await startAsk(t, {
    async script({ use }) {
      await use('change_settings', {
        changes: [
          { setting: 'appearance', value: 'dark' },
          { setting: 'textSize', value: 'large' },
        ],
      });
      return 'Done.';
    },
  });

  const { conversation, turn } = await app.ask('Dark mode and large text', { screen: await app.screen('Brief') });
  assert.equal(turn.receipts.length, 2);
  assert.equal(turn.receipts[0].label, 'Dark mode on.');
  assert.equal(turn.receipts[0].undoLabel, 'Back to light mode.');
  assert.equal(turn.receipts[0].canUndo, true);
  assert.equal(turn.receipts[0].undoWith, undefined);

  assert.equal(turn.receipts[1].label, 'Text size: Large.');
  assert.equal(turn.receipts[1].undoLabel, 'Text size is back to Normal.');
  assert.equal(turn.receipts[1].canUndo, true);
  assert.equal(turn.receipts[1].undoWith, turn.receipts[0].id);
  assertCleanReceipts(turn.receipts);

  assert.equal((await app.call('layout/state')).layout.textSize, 'large');
  await app.call('ask/undo', { conversation, receipt: turn.receipts[0].id });
  const afterUndo = (await app.call('layout/state')).layout;
  assert.equal(afterUndo.theme, 'computer');
  assert.equal(afterUndo.textSize, 'normal');

  const updated = (await app.view(conversation)).turns[0];
  assert.equal(updated.receipts[0].undone, true);
  assert.equal(updated.receipts[1].undone, true);
  assert.equal(updated.receipts[0].canUndo, undefined);
  assert.equal(updated.receipts[1].canUndo, undefined);
  await assert.rejects(app.call('ask/undo', { conversation, receipt: turn.receipts[1].id }), /no longer be undone/);
});

test('layout and Brief settings changed in one call both revert with one Undo', async (t) => {
  const app = await startAsk(t, {
    async script({ use }) {
      await use('change_settings', {
        changes: [
          { setting: 'briefAmount', value: 'more' },
          { setting: 'greeting', value: 'plain' },
        ],
      });
      return 'Done.';
    },
  });

  const { conversation, turn } = await app.ask('More in the Brief and a plain greeting', { screen: await app.screen('Brief') });
  assert.equal(turn.receipts.length, 2);
  assert.equal(turn.receipts[0].label, 'How much to show: More.');
  assert.equal(turn.receipts[0].undoWith, undefined);
  assert.equal(turn.receipts[1].label, 'Greeting: Plain.');
  assert.equal(turn.receipts[1].undoLabel, 'Greeting is back to Warm.');
  assert.equal(turn.receipts[1].undoWith, turn.receipts[0].id);
  assert.equal(turn.receipts[0].canUndo, true);
  assert.equal(turn.receipts[1].canUndo, true);
  assertCleanReceipts(turn.receipts);

  await app.call('ask/undo', { conversation, receipt: turn.receipts[1].id });
  assert.equal((await app.call('layout/state')).layout.briefAmount, 'balanced');
  assert.equal((await app.call('brief/choices')).choices.greeting, 'warm');

  const updated = (await app.view(conversation)).turns[0];
  assert.equal(updated.receipts[0].undone, true);
  assert.equal(updated.receipts[1].undone, true);
});

test('change_settings puts undo only on the first receipt and undoWith on subsequent receipts', async () => {
  const { createTools } = await import('../server/modules/ask/tools.mjs');
  const tool = createTools().find(({ definition }) => definition.name === 'change_settings');
  const pushed = [];
  let seq = 0;
  const run = {
    checkChangeLimit() {},
    say() {},
    async request() {
      return {
        changed: [
          { setting: 'appearance', value: 'dark', from: 'computer' },
          { setting: 'textSize', value: 'large', from: 'normal' },
        ],
        suggested: [],
        already: [],
        undo: { path: '/api/layout/change', body: { theme: 'computer', textSize: 'normal' } },
      };
    },
    receipt(entry) {
      seq += 1;
      const full = { id: `r${seq}`, ...entry };
      pushed.push(full);
      return full;
    },
  };
  await tool.run({ changes: [{ setting: 'appearance', value: 'dark' }, { setting: 'textSize', value: 'large' }] }, run);
  assert.equal(pushed.length, 2);
  assert.deepEqual(pushed[0].undo, { path: '/api/layout/change', body: { theme: 'computer', textSize: 'normal' } });
  assert.equal(pushed[0].undoWith, undefined);
  assert.equal(pushed[1].undo, undefined);
  assert.equal(pushed[1].undoWith, 'r1');
  assert.equal(pushed[1].undoLabel, 'Text size is back to Normal.');
});

test('confirm-words handles Save shortcut, computer appearance, and personal settings', () => {
  assert.equal(confirmLine({ setting: 'shortcuts', keys: [{ command: 'save', from: 'b', to: 'v' }] }), 'Save is now V.');
  assert.equal(undoLine({ setting: 'shortcuts', keys: [{ command: 'save', from: 'b', to: 'v' }] }), 'Save is back to B.');
  assert.equal(confirmLine({ setting: 'appearance', title: 'Light or dark', value: 'computer', from: 'dark' }), 'Light or dark: Computer.');
  assert.equal(undoLine({ setting: 'appearance', title: 'Light or dark', value: 'computer', from: 'dark' }), 'Light or dark is back to Dark.');
  assert.equal(confirmLine({ setting: 'firstName', title: 'First name', value: 'chosen', from: 'chosen' }), 'First name: Chosen.');
  assert.equal(undoLine({ setting: 'firstName', title: 'First name', value: 'chosen', from: 'chosen' }), 'First name is back to Chosen.');
});
