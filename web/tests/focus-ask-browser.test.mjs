/**
 * Focus with the summary's two lengths and its detailed note, and Ask beside the text: the timer goes on, the passage
 * stays at the top, the route stays, Escape closes Ask before it leaves Focus, and going elsewhere asks first.
 * Everything here is invented.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';

import { startAsk } from './ask-helpers.mjs';
import { NO_BROWSER, openBrowser } from './browser.mjs';

const LINE = 'The invented harbour committee met again and weighed how the tide tables are printed before cold mornings.';
const LETTER = { from: 'The Harbour Letter <post@harbourletter.example>', subject: 'Why harbour tables are printed twice', ago: 2, text: Array.from({ length: 40 }, (_, n) => `Section ${n + 1}. ${LINE} ${LINE}`).join('\n\n'), headers: { 'List-Id': '<harbour.example>', 'List-Unsubscribe': '<https://harbourletter.example/off>' } };
const OTHER = { from: 'Odile Farrow <odile@farrow.example>', subject: 'Friday book stall', ago: 1, text: 'Could you take 13:00 to 16:00 on Friday? Please say by noon.' };
const SHORT = 'The committee weighed how tide tables are printed.';
const PARAGRAPH = 'The committee met again about printing tide tables before cold mornings, and who reads them.';
const POINTS = ['Tables are printed twice.', 'Readers check them before setting out.', 'A keeper left an envelope under a stair.'];
const ANSWER = 'The tables are printed twice so that one copy stays dry.';

/** The section that stands at the top of the text in Focus. */
const passage = () => {
  const top = document.querySelector('.focus-scroll').getBoundingClientRect().top;
  return [...document.querySelectorAll('.focus article p')].find((block) => block.getBoundingClientRect().bottom > top + 1)?.textContent.slice(0, 12);
};
const press = (action, id) => {
  const button = Object.assign(document.createElement('button'), { type: 'button' });
  Object.assign(button.dataset, { action, id });
  document.querySelector('.focus-ask').append(button);
  button.click();
  button.remove();
};

test('Focus offers both lengths, and Ask beside the text without leaving', { skip: NO_BROWSER, timeout: 240_000 }, async (t) => {
  const app = await startAsk(t, { letters: [LETTER, OTHER], withOffice: false, script: async () => ANSWER, ai: {
    summaryTickMs: 150,
    async askClaude({ systemPrompt, prompt }) {
      let input = {};
      try { input = JSON.parse(prompt); } catch { /* not a request for rows */ }
      if (systemPrompt.startsWith('Write a longer summary')) return { text: JSON.stringify({ items: [{ n: 1, overview: SHORT, paragraphs: [PARAGRAPH], points: POINTS }] }) };
      if (systemPrompt.startsWith('You sort the mail')) return { text: JSON.stringify({ items: input.mails.map(({ n }) => ({ n, rank: 88, line: 'There is an update to read.', lane: 'recent' })) }) };
      if (systemPrompt.startsWith('Write summaries for the reader')) return { text: JSON.stringify({ items: input.items.map(({ n }) => ({ n, overview: SHORT })) }) };
      return { text: JSON.stringify({ items: (input.items || []).map(({ n }) => ({ n, importance: 80 })) }) };
    },
  } });
  await app.call('ai/settings', { mode: 'open' });
  const letter = await app.until(() => app.idOf(LETTER.subject));
  const other = await app.until(() => app.idOf(OTHER.subject));
  const shots = process.env.SHOTS;
  if (shots) await fs.mkdir(shots, { recursive: true });
  const browser = await openBrowser();
  t.after(() => browser.close());
  const page = await browser.page(`${app.origin}/mail?item=${letter}`, {
    width: 1440, height: 900,
    before: `sessionStorage.setItem('counterphase.web.server.token.v1', '${app.token}')`,
  });
  await page.until(() => document.querySelector('.detail-col [data-action="open-focus"]'));
  await page.press('t');
  await page.until(() => document.querySelectorAll('.focus article p').length > 40);
  const route = await page.run(() => location.href);
  await page.press('t');
  await page.until(() => document.querySelector('.focus-timer.is-on'));

  // The summary beside the text: longer, shorter, and the detailed note.
  await page.press('d');
  await page.until(() => document.querySelector('.focus-drawer [data-action="summary-longer"]'));
  assert.ok((await page.run(() => document.querySelector('.focus-drawer').textContent)).includes(SHORT));
  await page.click('.focus-drawer [data-action="summary-longer"]');
  await page.until((text) => document.querySelector('.focus-drawer').textContent.includes(text), PARAGRAPH);
  assert.equal(await page.run(() => document.querySelectorAll('.focus-keep-points li').length), 3);
  await page.run(() => document.querySelector('#focus-keep-summary').scrollIntoView({ block: 'start' }));
  await page.click('.focus-drawer [data-action="summary-shorter"]');
  await page.until((text) => !document.querySelector('.focus-drawer').textContent.includes(text) && document.querySelector('.focus-drawer [data-action="summary-longer"]'), PARAGRAPH);
  await page.click('.focus-drawer [data-action="note-open"]');
  await page.until(() => document.querySelector('.note-view')?.getClientRects().length);
  assert.ok(await page.run(() => {
    const box = document.querySelector('.note-view').getBoundingClientRect();
    return document.elementFromPoint(box.left + box.width / 2, box.top + 20).closest('.note-view') !== null;
  }), 'the note is above Focus');
  await page.press('Escape');
  await page.until(() => !document.querySelector('.note-view'));
  assert.ok(await page.run(() => document.querySelector('.focus')));

  // Ask: beside the text, a new conversation, the cursor in its box, and the same passage at the top.
  await page.run(() => document.querySelectorAll('.focus article p')[14].scrollIntoView({ block: 'start' }));
  const reading = await page.run(passage);
  await page.press('a');
  await page.until(() => document.activeElement?.id === 'ask-input' && document.activeElement.closest('.focus-ask'));
  const open = await page.run(() => ({
    boxes: document.querySelectorAll('#ask-input').length, words: document.querySelector('.focus-ask').textContent,
    width: document.querySelector('.focus-ask').getBoundingClientRect().width, timer: Boolean(document.querySelector('.focus-timer.is-on')), url: location.href,
  }));
  assert.deepEqual([open.boxes, open.timer, open.url], [1, true, route]);
  assert.ok(open.width >= 320 && open.width <= 380, String(open.width));
  assert.match(open.words, /New conversation/);
  assert.ok(open.words.includes(LETTER.subject));
  await page.until((words) => { const top = document.querySelector('.focus-scroll').getBoundingClientRect().top; return [...document.querySelectorAll('.focus article p')].find((one) => one.getBoundingClientRect().bottom > top + 1)?.textContent.startsWith(words); }, reading);
  await page.type('Why twice?');
  await page.press('Enter');
  await page.until((text) => document.querySelector('.focus-ask').textContent.includes(text), ANSWER);
  if (shots) await page.picture(path.join(shots, 'focus-ask-1440.png'));

  // Escape closes Ask first; opened again it is the same conversation.
  await page.run(() => document.querySelector('.focus-ask #ask-input').focus());
  await page.press('Escape');
  await page.until(() => !document.querySelector('.focus-ask'));
  assert.ok(await page.run(() => document.querySelector('.focus-timer.is-on')));
  await page.until(() => document.activeElement?.matches('.focus-scroll'));
  assert.equal(await page.run(passage), reading);
  await page.press('a');
  await page.until((text) => document.querySelector('.focus-ask')?.textContent.includes(text), ANSWER);

  // Going elsewhere asks first; the item being read does not.
  await page.run(press, 'open-ask-source', letter);
  assert.equal(await page.run(() => document.querySelector('.focus-ask-leave')), null);
  await page.run(press, 'open-ask-source', other);
  await page.until(() => document.querySelector('.focus-ask-leave')?.textContent.includes('This leaves Focus.'));
  await page.press('Escape');
  await page.until(() => !document.querySelector('.focus-ask-leave') && document.querySelector('.focus-ask'));
  await page.run(press, 'open-ask-source', other);
  await page.until(() => document.querySelector('.focus-ask-leave'));
  await page.click('[data-action="focus-stay"]');
  await page.until(() => !document.querySelector('.focus-ask-leave') && document.activeElement?.id === 'ask-input');

  // The words that are selected go to the same panel.
  await page.click('[data-action="focus-ask-close"]');
  await page.until(() => !document.querySelector('.focus-ask'));
  await page.run(() => {
    const words = document.querySelectorAll('.focus article p')[14].firstChild;
    const range = document.createRange();
    range.setStart(words, 0);
    range.setEnd(words, 40);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  });
  await page.until(() => document.querySelector('.selection-bar:not([hidden]) [data-do="ask"]'));
  await page.click('.selection-bar [data-do="ask"]');
  await page.until(() => document.querySelector('.focus-ask [data-action="ask-drop-passage"]'));

  // The keys are listed, and Escape twice is out.
  await page.click('[data-action="focus-ask-close"]');
  await page.press('?');
  await page.until(() => document.querySelector('.overlay .keys')?.textContent.includes('Show or hide Ask'));
  await page.press('Escape');
  await page.press('a');
  await page.until(() => document.querySelector('.focus-ask'));
  await page.run(press, 'open-ask-source', other);
  await page.until(() => document.querySelector('[data-action="focus-go"]'));
  await page.click('[data-action="focus-go"]');
  await page.until((id) => !document.querySelector('.focus') && new URL(location.href).searchParams.get('item') === id, other);

  // A narrow window: a sheet at the foot, from More.
  await page.resize(390, 844, true);
  await page.goTo(`${app.origin}/mail?item=${letter}`);
  await page.until(() => document.querySelector('.detail-col [data-action="open-focus"]'));
  await page.press('t');
  await page.until(() => document.querySelectorAll('.focus article p').length > 40);
  await page.click('.focus [data-menu="focus-more"]');
  await page.until(() => [...document.querySelectorAll('.pop button')].some((one) => one.textContent.trim() === 'Ask'));
  await page.run(() => [...document.querySelectorAll('.pop button')].find((one) => one.textContent.trim() === 'Ask').click());
  await page.until(() => document.activeElement?.id === 'ask-input' && document.activeElement.closest('.focus-ask'));
  await new Promise((resolve) => setTimeout(resolve, 250));
  const sheet = await page.run(() => {
    const box = document.querySelector('.focus-ask').getBoundingClientRect();
    return [Math.round(box.left), Math.round(box.width), Math.round(box.bottom), box.top > 100, document.documentElement.scrollWidth];
  });
  assert.deepEqual(sheet, [0, 390, 844, true, 390]);
  if (shots) await page.picture(path.join(shots, 'focus-ask-390.png'));
  assert.deepEqual(page.problems, []);
});
