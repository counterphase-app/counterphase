/** The agent never moves the person: a setting changes where they are, the bar names the change, and Undo says what came back. */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { openPage } from './agent-page-helpers.mjs';
import { NO_BROWSER } from './browser.mjs';
import { HOME } from './mail-page-helpers.mjs';

const LONG = { from: 'Ada Lindqvist <ada@garden.example>', subject: 'The whole garden plan', ago: 0.1, text: Array.from({ length: 14 }, (_, n) => `Part ${n + 1}. The beds by the wall get the morning sun, so the tomatoes go there, and the herbs stay near the kitchen door where they are easy to reach.`).join('\n\n') + '\n\nThe last line of the mail.' };

const browser = { skip: NO_BROWSER, timeout: 180_000 };
const SHOTS = process.env.SHOTS;

async function script({ text, use }) {
  if (/dark mode/i.test(text)) return use('change_settings', { changes: [{ setting: 'appearance', value: 'dark' }] }).then(() => 'Dark mode is on.');
  if (/browsers/i.test(text)) return use('change_settings', { changes: [{ setting: 'browsers', value: 'forget all' }] }).then((said) => said);
  if (/save shortcut/i.test(text)) return use('change_settings', { changes: [{ setting: 'shortcuts', value: 'save: v' }] }).then(() => 'Done.');
  return 'Ready.';
}

for (const [size, name] of [[{}, '1280'], [{ width: 390, height: 844, scale: 2 }, '390']]) {
  test(`${name}: dark mode by voice stays on the page, says “Dark mode on.”, and Undo says “Back to light mode.”`, browser, async (t) => {
    const { open } = await openPage(t, { script, size });
    const page = await open();
    const where = await page.run(() => location.pathname + location.search);
    await page.tell('dark mode please');
    await page.done();
    assert.match(await page.bar(), /Dark mode on\./);
    assert.doesNotMatch(await page.bar(), /Went to|Pressed|button/);
    assert.equal(await page.run(() => location.pathname + location.search), where, 'the agent never moves the person');
    assert.equal(await page.run(() => document.activeElement?.closest('.agent-bar') ? 'bar' : 'page'), 'page', 'the bar never takes the focus');
    if (SHOTS) await page.picture(path.join(SHOTS, `confirm-1-dark-${name}.png`));
    await page.click('.agent-bar [data-do="undo"]');
    await page.until(() => /Back to light mode\./.test(document.querySelector('.agent-bar')?.textContent || ''));
    await page.until(() => document.documentElement.dataset.theme !== 'black');
    if (SHOTS) await page.picture(path.join(SHOTS, `confirm-2-undone-${name}.png`));
  });
}

test('from Ask the reply is the confirmation: no bar', browser, async (t) => {
  const { open } = await openPage(t, { script });
  const page = await open();
  await page.run(() => document.querySelector('[data-action="open-panel"][data-tab="ask"], [data-tab="ask"]')?.click());
  await page.until(() => document.getElementById('ask-input'));
  await page.click('#ask-input');
  await page.type('change the save shortcut to v');
  await page.press('Enter');
  await page.until(() => /Save is now V/.test(document.querySelector('.ask-turns, .ask')?.textContent || document.body.textContent));
  assert.equal(await page.run(() => Boolean(document.querySelector('.agent-box:not([hidden])'))), false);
  if (SHOTS) await page.picture(path.join(SHOTS, 'confirm-3-ask-1280.png'));
});

for (const [size, name] of [[{}, '1280'], [{ width: 390, height: 844, scale: 2 }, '390']]) {
  test(`${name}: what only changes in Settings is asked in the bar, named: “‘This browser’ is in Settings › General. Open it?”, and the page stays`, browser, async (t) => {
    const { open } = await openPage(t, { script, size });
    const page = await open();
    const where = await page.run(() => location.pathname + location.search);
    await page.tell('forget my remembered browsers');
    await page.until(() => /“This browser” is in Settings › General\. Open it\?/.test(document.querySelector('.agent-bar')?.textContent || ''));
    assert.equal(await page.run(() => location.pathname + location.search), where);
    assert.equal(await page.run(() => [...document.querySelectorAll('.agent-card button')].map((one) => one.textContent.trim()).join(' | ')), 'Open | Not now');
    // Said to the bar, so it is answered in the bar only: the Ask tab gets no dot.
    await new Promise((resolve) => setTimeout(resolve, 600));
    assert.equal(await page.run(() => document.querySelectorAll('.ask-dot').length), 0, 'no Ask dot for a question said to the bar');
    if (SHOTS) await page.picture(path.join(SHOTS, `confirm-4-open-it-${name}.png`));
    await page.click('.agent-card [data-do="no"]');
    await page.until(() => !document.querySelector('.agent-card'));
    assert.equal(await page.run(() => location.pathname + location.search), where, 'Not now stays');
  });
}

test('a long mail: with the bar showing, its last line can scroll clear of the bar', browser, async (t) => {
  const { open } = await openPage(t, { script, letters: [...HOME, LONG], title: 'The whole garden plan' });
  const page = await open();
  await page.tell('dark mode please');
  await page.done();
  await page.run(() => { const col = document.querySelector('.detail-col'); col.scrollTop = col.scrollHeight; });
  await new Promise((resolve) => setTimeout(resolve, 300));
  const gap = await page.run(() => {
    const last = [...document.querySelectorAll('.detail-col p, .detail-col div')].reverse().find((one) => /The last line of the mail/.test(one.textContent) && one.children.length === 0) || [...document.querySelectorAll('.detail-col *')].reverse().find((one) => /The last line of the mail/.test(one.textContent));
    return Math.round(document.querySelector('.agent-box:not([hidden])').getBoundingClientRect().top - last.getBoundingClientRect().bottom);
  });
  assert.ok(gap >= 0, `the last line is above the bar (gap ${gap})`);
  if (SHOTS) await page.picture(path.join(SHOTS, 'confirm-5-long-mail-1280.png'));
});
