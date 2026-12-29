/**
 * "Longer" and "Ask" on a Brief card: the card grows where it stands with the reader's longer summary, and Ask opens a
 * new conversation about the item. Private items, short mail and no AI offer no Longer. Everything here is invented.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';

import { canLonger, hideLonger, renderLongerBlock, showLonger } from '../src/places/brief/longer.js';
import { startAsk } from './ask-helpers.mjs';
import { NO_BROWSER, openBrowser } from './browser.mjs';

const LONG = 'The invented harbour committee met again and weighed how the tide tables are printed. '.repeat(8);
const item = { id: 'mail-1', kind: 'mail', title: 'Tide tables', body: LONG, mail: {} };
const stateWith = (more = {}) => ({ isServerMode: true, isReadOnly: false, server: { ai: { state: 'ready' }, ask: {} }, briefSummaries: {}, items: [item], ...more });

test('Longer is offered only where there can be a longer summary', () => {
  assert.equal(canLonger(stateWith(), item), true);
  assert.equal(canLonger(stateWith(), { ...item, private: true }), false);
  assert.equal(canLonger(stateWith(), { ...item, body: 'Yes, Friday works.' }), false);
  assert.equal(canLonger(stateWith({ server: {} }), item), false);
  assert.equal(canLonger(stateWith({ server: { ai: { state: 'off' } } }), item), false);
  assert.equal(canLonger(stateWith({ isReadOnly: true }), item), false);
  // Once the AI has said there is nothing more, and the card is folded, it is not offered again.
  assert.equal(canLonger(stateWith({ briefSummaries: { 'mail-1': { isOpen: false, state: 'none' } } }), item), false);
});

test('the card says it is writing, says once why it failed, and Shorter ends the request', async () => {
  const state = stateWith();
  const asked = [];
  const answers = [{ state: 'waiting' }, { state: 'failed', reason: 'rejected' }];
  const store = {
    getState: () => state,
    setBriefSummary(id, value) { state.briefSummaries = { ...state.briefSummaries, [id]: value }; },
    async askBriefSummary(id, viewer, retry) { asked.push({ id, viewer, retry }); return answers.shift() || { state: 'done' }; },
    async syncServer() {},
  };
  const running = showLonger(store, 'mail-1', { repeatMs: 1 });
  assert.match(renderLongerBlock(state, item), /Writing…/);
  await running;
  assert.deepEqual(asked.map(({ retry }) => retry), [true, false]);
  const failed = renderLongerBlock(state, item);
  assert.equal(failed.match(/did not match this mail closely enough/g)?.length, 1);
  assert.match(failed, /brief-item-shorter/);
  hideLonger(store, 'mail-1');
  assert.equal(renderLongerBlock(state, item), '');

  // Folded while it is being written: the card's viewer is let go, and the late answer changes nothing.
  answers.push({ state: 'waiting' });
  const second = showLonger(store, 'mail-1', { repeatMs: 20 });
  await new Promise((resolve) => setTimeout(resolve, 5));
  hideLonger(store, 'mail-1');
  await second;
  assert.equal(asked.at(-1).id, null);
  assert.equal(state.briefSummaries['mail-1'].isOpen, false);
});

const LETTER = { from: 'The Harbour Letter <post@harbourletter.example>', subject: 'Why harbour tables are printed twice', ago: 2, text: `${LONG}\n\nThe keeper left a blue envelope under the ninth stair.`, headers: { 'List-Id': '<harbour.example>', 'List-Unsubscribe': '<https://harbourletter.example/off>' } };
const ASKING = { from: 'Odile Farrow <odile@farrow.example>', subject: 'Friday’s book stall: can you take the afternoon?', ago: 1, text: `Could you take 13:00 to 16:00 on Friday? Please say by noon.\n\n${LONG}` };
const ARTICLE = { title: 'Why small museums are filling up again', link: 'https://museums.example/filling', guid: 'museums', text: `A study of invented museums. ${LONG}`, more: '' };
const PARAGRAPH = 'The committee met again about printing tide tables before cold mornings, and who reads them.';
const POINTS = ['Tables are printed twice.', 'Readers check them before setting out.', 'A keeper left an envelope under a stair.'];

test('on the Brief a card grows with the longer summary and Ask starts a new conversation', { skip: NO_BROWSER, timeout: 240_000 }, async (t) => {
  const longer = [];
  const app = await startAsk(t, { letters: [LETTER, ASKING], articles: [ARTICLE], withOffice: false, ai: {
    summaryTickMs: 150,
    async askClaude({ systemPrompt, prompt }) {
      let input = {};
      try { input = JSON.parse(prompt); } catch { /* not a request for rows */ }
      if (systemPrompt.startsWith('Write a longer summary')) {
        longer.push(input.items[0].title);
        return { text: JSON.stringify({ items: [{ n: 1, overview: 'The committee weighed how tide tables are printed.', paragraphs: [PARAGRAPH], points: POINTS }] }) };
      }
      if (systemPrompt.startsWith('You sort the mail')) {
        return { text: JSON.stringify({ items: input.mails.map(({ n, subject }) => ({ n, rank: 88, line: 'There is an update to read.', lane: /book stall/.test(subject) ? 'matters' : 'recent' })) }) };
      }
      if (systemPrompt.startsWith('Write summaries for the reader')) {
        return { text: JSON.stringify({ items: input.items.map(({ n }) => ({ n, overview: 'The committee weighed how tide tables are printed.' })) }) };
      }
      return { text: JSON.stringify({ items: (input.items || []).map(({ n }) => ({ n, importance: 80 })) }) };
    },
  } });
  await app.call('ai/settings', { mode: 'open' });
  const shots = process.env.SHOTS;
  if (shots) await fs.mkdir(shots, { recursive: true });
  const browser = await openBrowser();
  t.after(() => browser.close());

  for (const [width, height, theme, amount] of [[1440, 900, 'light', 'Balanced'], [1440, 900, 'black', 'Minimal'], [390, 844, 'black', 'Show more'], [390, 844, 'light', 'Minimal'], [1440, 900, 'light', 'Show more']]) {
    await app.call('layout/change', { theme });
    const page = await browser.page(`${app.origin}/brief`, {
      width, height, isPhone: width === 390,
      before: `sessionStorage.setItem('counterphase.web.server.token.v1', '${app.token}'); localStorage.setItem('counterphase.web.theme.v1', '${theme}')`,
    });
    await page.until(() => document.querySelector('.bd .br [data-action="brief-item-longer"]'));
    // Both kinds of card have them: a mail and an article.
    await page.until(() => document.querySelector('.bd .br[data-kind="mail"] [data-action="brief-item-longer"]') && document.querySelector('.bd .br[data-kind="feed"] [data-action="summary-ask"]'));
    await page.click('[data-menu="briefOptions"]');
    await page.until(() => document.querySelector('.pop-seg'));
    await page.run((name) => [...document.querySelectorAll('.pop-seg button')].find((button) => button.textContent === name).click(), amount === 'Show more' ? 'More' : amount);
    await page.press('Escape');
    await page.until(() => !document.querySelector('.pop') && document.querySelector('.bd .br [data-action="brief-item-longer"]'));
    const row = await page.run(() => {
      const found = [...document.querySelectorAll('.bd .br')].find((one) => one.getClientRects().length && one.querySelector('[data-action="brief-item-longer"]'));
      found.querySelector('.bo-open').focus();
      return `.bd .br[data-id="${CSS.escape(found.dataset.id)}"]`;
    });
    const before = longer.length;
    // On a phone the row has no room for more buttons, and both are in its "…".
    const fromRow = async (action, label) => {
      await page.run((css) => document.querySelector(`${css} .bo-open`).focus(), row);
      if (width !== 390) return page.click(`${row} .btr [data-action="${action}"]`);
      assert.equal(await page.run((css) => document.querySelector(`${css} .btr [data-action="summary-ask"]`).getClientRects().length, row), 0);
      await page.click(`${row} .btr [data-menu="item"], ${row} .btr [data-action="brief-row-more"]`);
      await page.until((text) => [...document.querySelectorAll('.pop button')].some((one) => one.textContent.trim() === text), label);
      await page.run((text) => [...document.querySelectorAll('.pop button')].find((one) => one.textContent.trim() === text).click(), label);
    };
    await fromRow('brief-item-longer', 'Longer summary');
    await page.until((css) => document.querySelector(`${css} .bd-long-text`), row);
    assert.ok((await page.run((css) => document.querySelector(`${css} .bd-long`).textContent, row)).includes(PARAGRAPH));
    assert.equal(await page.run((css) => document.querySelectorAll(`${css} .bd-long-points li`).length, row), 3);
    // Written once for the item: the next size shows what is kept.
    assert.ok(longer.length - before <= 1);
    // Nothing on the card runs past its sides.
    assert.ok(await page.run((css) => {
      const box = document.querySelector(css).getBoundingClientRect();
      return [...document.querySelectorAll(`${css} .bd-long, ${css} .bd-long *`)].every((node) => { const one = node.getBoundingClientRect(); return !one.width || (one.left >= box.left - 1 && one.right <= box.right + 1); });
    }, row));
    await page.run((css) => document.querySelector(css).scrollIntoView({ block: 'center' }), row);
    if (shots) await page.picture(path.join(shots, `brief-expanded-${width}-${theme}-${amount.replace(' ', '-').toLowerCase()}.png`));
    await page.click(`${row} .bd-long [data-action="brief-item-shorter"]`);
    await page.until((css) => !document.querySelector(`${css} .bd-long`), row);
    await fromRow('summary-ask', 'Ask');
    await page.until(() => document.activeElement?.id === 'ask-input');
    assert.match(await page.run(() => document.querySelector('.panel').textContent), /New conversation/);
    assert.deepEqual(page.problems, []);
    await page.close();
  }
  assert.ok(longer.length >= 1);
});
