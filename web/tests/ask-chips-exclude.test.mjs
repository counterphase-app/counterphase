/**
 * Shipped-server browser + stand-in tests for Ask context chips & exclusion:
 * - One chip per distinct item, never the same mail twice (before or after an answer).
 * - Clear wording: "Ask can read: this mail..." with × meaning "Don't include".
 * - Removing a chip really excludes that mail's content from the next logged request JSON
 *   (both after an answer and before the first question, and when a second mail is open on screen).
 * Synthetic data only.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { refOf, startAsk } from './ask-helpers.mjs';
import { NO_BROWSER, openBrowser } from './browser.mjs';

const MAIL_A = {
  from: 'Nora Lind <nora@berth-408.example>',
  subject: 'Harbour berth renewal 408',
  ago: 1,
  text: 'Berth 408 mooring fee is 615 EUR due next month. Quiet quay marker: ZEBRA-408.',
};

const MAIL_B = {
  from: 'Bram Holt <bram@bookclub.example>',
  subject: 'Book club on Tuesday',
  ago: 2,
  text: 'We meet at 19:00 on Tuesday to talk about the sea atlas.',
};

async function openMailAsk(t, logged) {
  let firstRef = '';
  const app = await startAsk(t, {
    withOffice: false,
    letters: [MAIL_A, MAIL_B],
    articles: [],
    async script({ text, prompt, systemPrompt, use, tools }) {
      const entry = { text, prompt, systemPrompt, tools, toolResults: {} };
      logged.push(entry);
      const refA = refOf(prompt, 'Harbour berth');
      if (refA) firstRef = refA;
      if (text === 'Initial check') return 'Noted.';
      if (text === 'Check after drop' || text === 'Check before first turn') {
        entry.toolResults.list = await use('list_items', { kind: 'mail', status: 'any' });
        entry.toolResults.search = await use('search_items', { words: '408' });
        if (firstRef) entry.toolResults.readA = await use('read_item', { id: firstRef });
        return 'Checked.';
      }
      if (text === 'Check with A only') {
        entry.toolResults.list = await use('list_items', { kind: 'mail', status: 'any' });
        entry.toolResults.searchB = await use('search_items', { words: 'sea atlas' });
        const refNow = refOf(prompt, 'Harbour berth');
        if (refNow) entry.toolResults.readA = await use('read_item', { id: refNow });
        return 'Checked A.';
      }
      return 'Done.';
    },
  });
  const browser = await openBrowser();
  t.after(() => browser.close());
  const page = await browser.page(`${app.origin}/mail`, {
    width: 1440,
    height: 900,
    before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)});`,
  });
  const idA = await app.idOf('Harbour berth');
  const idB = await app.idOf('Book club');
  await page.until((id) => Boolean(document.querySelector(`[data-action="select-item"][data-id="${id}"]`)), idA);

  const ask = async (question) => {
    await page.until(() => Boolean(document.querySelector('.ask-send:not(:disabled)')));
    await page.click('#ask-input');
    await page.type(question);
    await page.press('Enter');
    await page.until((q) => [...document.querySelectorAll('.ask-mine')].at(-1)?.textContent.includes(q), question);
    await page.until(() => !document.querySelector('.ask-progress') && Boolean(document.querySelector('.ask-send:not(:disabled)')));
  };
  const chips = () => page.run(() => [...document.querySelectorAll('.ask-foot .ask-chip:not(.is-add)')].map((el) => ({
    text: el.querySelector('b')?.textContent?.trim() || '',
    action: el.querySelector('button')?.dataset.action || '',
    id: el.querySelector('button')?.dataset.id || '',
    ariaLabel: el.querySelector('button')?.getAttribute('aria-label') || '',
    title: el.querySelector('button')?.getAttribute('title') || '',
  })));
  const eye = () => page.run(() => document.querySelector('.ask-eye')?.textContent?.replace(/\s+/g, ' ').trim() || '');
  return { app, page, idA, idB, ask, chips, eye };
}

test('Ask under a mail shows one clear chip (never duplicated), and removing it excludes the mail from the next request JSON', { skip: NO_BROWSER, timeout: 90_000 }, async (t) => {
  const logged = [];
  const { page, idA, idB, ask, chips, eye } = await openMailAsk(t, logged);

  // Select Mail A and open Ask via the reader's Ask key (same mail is open on screen and attached).
  await page.click(`[data-action="select-item"][data-id="${idA}"]`);
  await page.until((title) => document.querySelector('.detail-title')?.textContent?.includes(title), MAIL_A.subject);
  await page.run(() => { document.activeElement?.blur?.(); document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true })); });
  await page.until(() => Boolean(document.querySelector('#ask-input')));

  // Before the first answer: clear wording, single chip container, ONE chip for Mail A (no "Looking at" duplicate).
  assert.equal(await eye(), 'Ask can read: this mail and the list');
  assert.equal(await page.run(() => document.querySelectorAll('.ask-foot .ask-chips').length), 1);
  assert.deepEqual(await chips(), [{
    text: MAIL_A.subject,
    action: 'ask-drop',
    id: idA,
    ariaLabel: `Don’t include ${MAIL_A.subject}`,
    title: 'Don’t include in the next question',
  }]);

  // Turn 1: Mail A IS included in the first request JSON.
  await ask('Initial check');
  assert.equal(logged.length, 1);
  assert.match(JSON.stringify(logged[0]), /Harbour berth renewal 408/);

  // After the answer (above "Ask more, or say what to change"): STILL only ONE chip, never two!
  assert.equal(await page.run(() => document.querySelector('#ask-input')?.placeholder), 'Ask more, or say what to change');
  assert.equal(await eye(), 'Ask can read: this mail and the list');
  assert.equal(await page.run(() => document.querySelectorAll('.ask-foot .ask-chips').length), 1);
  assert.deepEqual(await chips(), [{
    text: MAIL_A.subject,
    action: 'ask-drop',
    id: idA,
    ariaLabel: `Don’t include ${MAIL_A.subject}`,
    title: 'Don’t include in the next question',
  }]);

  // Remove the chip with × and verify UI updates immediately.
  await page.click(`.ask-chip button[aria-label="Don’t include ${MAIL_A.subject}"]`);
  await page.until(() => document.querySelectorAll('.ask-foot .ask-chip:not(.is-add)').length === 0);
  assert.equal(await eye(), 'Ask can read: the list');

  // Turn 2: logged request JSON & tool outputs must NOT contain Mail A's subject, sender, body, or id!
  await ask('Check after drop');
  assert.equal(logged.length, 2);
  const nextJson = JSON.stringify(logged[1]);
  assert.doesNotMatch(nextJson, /Harbour berth renewal 408|berth-408\.example|615 EUR|ZEBRA-408/);
  assert.equal(nextJson.includes(idA), false, 'dropped mail id must not appear in request JSON');
  assert.match(logged[1].toolResults.readA, /no such item/i);
  assert.equal(logged[1].toolResults.search, 'Nothing found.');
  assert.match(logged[1].toolResults.list, /Book club on Tuesday/);

  // New conversation on Mail A: removing the chip BEFORE the first question also excludes it completely.
  await page.click('[data-action="ask-new"]');
  await page.until(() => document.querySelectorAll('.ask-turn').length === 0);
  await page.until(() => document.querySelectorAll('.ask-foot .ask-chip:not(.is-add)').length === 1);
  assert.deepEqual(await chips(), [{
    text: MAIL_A.subject,
    action: 'ask-drop-open',
    id: idA,
    ariaLabel: `Don’t include ${MAIL_A.subject}`,
    title: 'Don’t include in the next question',
  }]);
  await page.click(`.ask-chip button[aria-label="Don’t include ${MAIL_A.subject}"]`);
  await page.until(() => document.querySelectorAll('.ask-foot .ask-chip:not(.is-add)').length === 0);
  assert.equal(await eye(), 'Ask can read: the list');

  await ask('Check before first turn');
  assert.equal(logged.length, 3);
  const freshJson = JSON.stringify(logged[2]);
  assert.doesNotMatch(freshJson, /Harbour berth renewal 408|berth-408\.example|615 EUR|ZEBRA-408/);
  assert.equal(freshJson.includes(idA), false, 'dismissed open mail id must not appear in fresh request JSON');
  assert.equal(logged[2].toolResults.search, 'Nothing found.');
  assert.match(logged[2].toolResults.list, /Book club on Tuesday/);

  assert.deepEqual(page.problems, []);
});

test('Two distinct mails show two chips (never duplicated on Add), and removing the screen-open mail excludes it while keeping the attached mail', { skip: NO_BROWSER, timeout: 90_000 }, async (t) => {
  const logged = [];
  const { page, idA, idB, ask, chips, eye } = await openMailAsk(t, logged);

  // Start a conversation on Mail A and get an answer.
  await page.click(`[data-action="select-item"][data-id="${idA}"]`);
  await page.until((title) => document.querySelector('.detail-title')?.textContent?.includes(title), MAIL_A.subject);
  await page.run(() => { document.activeElement?.blur?.(); document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true })); });
  await page.until(() => document.querySelectorAll('.ask-foot .ask-chip:not(.is-add)').length === 1);
  await ask('Initial check');

  // Switch reader to Mail B: now two distinct chips appear (attached Mail A + screen-open Mail B).
  await page.click(`[data-action="select-item"][data-id="${idB}"]`);
  await page.until((title) => document.querySelector('.detail-title')?.textContent?.includes(title), MAIL_B.subject);
  await page.until(() => document.querySelectorAll('.ask-foot .ask-chip:not(.is-add)').length === 2);
  assert.deepEqual((await chips()).map((c) => c.id), [idA, idB]);
  assert.equal(await eye(), 'Ask can read: this mail and the list');

  // Clicking "+ Add this mail" pins Mail B without creating a duplicate chip.
  await page.click('[data-action="ask-add"]');
  await page.until(() => !document.querySelector('[data-action="ask-add"]'));
  assert.deepEqual((await chips()).map((c) => c.id), [idA, idB]);

  // Removing Mail B leaves Mail A and excludes Mail B from the next request JSON.
  await page.click(`.ask-chip button[aria-label="Don’t include ${MAIL_B.subject}"]`);
  await page.until(() => document.querySelectorAll('.ask-foot .ask-chip:not(.is-add)').length === 1);
  assert.deepEqual((await chips()).map((c) => c.id), [idA]);
  assert.equal(await eye(), 'Ask can read: the list');

  await ask('Check with A only');
  const onlyAJson = JSON.stringify(logged.at(-1));
  assert.doesNotMatch(onlyAJson, /Book club on Tuesday|bookclub\.example|sea atlas/);
  assert.equal(onlyAJson.includes(idB), false, 'dropped Mail B id must not appear in request JSON');
  assert.match(logged.at(-1).toolResults.readA, /ZEBRA-408/);
  assert.equal(logged.at(-1).toolResults.searchB, 'Nothing found.');

  assert.deepEqual(page.problems, []);
});
