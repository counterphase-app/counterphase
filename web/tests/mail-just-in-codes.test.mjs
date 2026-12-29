/**
 * Just in and Codes in a real browser, with a real IMAP inbox and a stand-in model. Invented mail only. Pictures when
 * SHOTS names a folder.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

import { NO_BROWSER, openBrowser } from './browser.mjs';
import { aiStandIn, HOME, letter, SORTED, startMailPage } from './mail-page-helpers.mjs';

const CODE = '640219';
const asked = [];
function ask({ prompt, systemPrompt }) {
  asked.push(`${systemPrompt}\n${prompt}`);
  const { mails } = JSON.parse(prompt);
  if (!mails) return { tokens: [10, 10], text: '{"items":[]}' };
  return { tokens: [900, 300], text: JSON.stringify({ items: mails.map(({ n, subject }) => {
    // The stand-in files the quote low, out of sight, and puts the code mail in Needs a reply to try the floor.
    if (/Gutter/.test(subject)) return { n, lane: 'held', group: 'rest', category: 'promotion', line: 'A quote for cleaning the gutters.' };
    if (/Harbour code/.test(subject)) return { n, lane: 'matters', group: 'reply', ask: 'Enter the code', line: 'A sign-in code.' };
    const { hours, ...made } = SORTED[subject] || { group: 'good', line: 'An ordinary mail.' };
    return { n, ...made };
  }) }) };
}

test('a fresh code shows in Codes within seconds and never reaches a model; mail filed low on arrival is in Just in', { skip: NO_BROWSER, timeout: 180_000 }, async (t) => {
  const app = await startMailPage({ withOffice: false, modules: [aiStandIn(ask)] });
  t.after(() => app.close());
  await app.until(async () => (await app.call('items')).items.some((item) => item.kind === 'mail' && item.mail?.group), 30_000);
  const browser = await openBrowser();
  t.after(() => browser.close());
  const shots = process.env.SHOTS;
  if (shots) await fs.mkdir(shots, { recursive: true });
  const page = await browser.page(`${app.origin}/mail`, { width: 1440, height: 900, before: `sessionStorage.setItem('counterphase.web.server.token.v1', '${app.token}')` });
  await page.until(() => document.querySelector('[data-part="list"] h2'));
  // The first look at the inbox starts the clock of Just in: the always-present strip shows no "N new" pill yet.
  await page.until(() => JSON.parse(localStorage.getItem('counterphase.web.view.v1') || '{}').mailLookedAt > 0);
  await page.until(() => document.querySelector('.ji'));
  assert.equal(await page.run(() => document.querySelector('.ji .jn')), null, 'a first visit starts the clock: no new pill yet');

  const arrived = Date.now();
  const next = HOME.length;
  app.home.messages.push(
    letter({ from: 'Harbour <no-reply@harbour.example>', subject: 'Your Harbour code', ago: 0, text: `Your verification code is ${CODE}. It expires in 15 minutes.` }, next),
    letter({ from: 'Clearway Gutters <offers@clearway.example>', subject: 'Gutter cleaning quote', ago: 0, text: 'Our quote for cleaning the gutters at your address is ready.' }, next + 1),
  );
  await page.until((code) => document.querySelector('.mail-codes .code-value')?.textContent === code, CODE);
  const seconds = (Date.now() - arrived) / 1000;
  t.diagnostic(`the code was on the page ${seconds.toFixed(1)} s after it reached the inbox`);
  assert.ok(seconds < 15, `the code took ${seconds} s`);
  const row = await page.run(() => document.querySelector('.mail-codes .code-row').innerText.replace(/\s+/g, ' '));
  assert.match(row, /Harbour/);
  assert.match(row, /Just now|min ago/);

  // New arrivals show on the always-present Just in strip with a "N new" pill and in the Mail tab badge.
  await page.until(() => document.querySelector('.ji .jn')?.textContent.includes('new')
    && document.querySelector('.mail-lower-priority [data-group="held-promotion"]')?.textContent.includes('Clearway Gutters'));
  assert.match(await page.run(() => document.querySelector('[data-action="nav"][data-section="mail"] .mail-new-count')?.textContent || ''), /\d+ new/);
  // Nothing moved: the quote is in Lower priority Promotions, nothing is held back, and the code mail is not in Needs a reply.
  assert.equal(await page.run(() => document.querySelector('[data-action="mail-inbox-arrivals"]')), null, 'nothing is held back from its section');
  assert.ok(!(await page.run(() => [...document.querySelectorAll('[data-part="list"] .item-group, [data-part="list"] .group')].filter((one) => /Needs a reply/.test(one.querySelector('h2, h3')?.textContent || '')).some((one) => one.textContent.includes('Your Harbour code')))));

  // Copy from the keyboard: it says Copied, then the code leaves the top by itself and waits quietly in Lower priority.
  await page.run(() => document.querySelector('.mail-codes .code-copy').focus());
  await page.press('Enter');
  await page.until(() => document.querySelector('.mail-codes .code-copy')?.textContent.trim() === 'Copied');
  await page.until(() => !document.querySelector('.mail-codes'));
  assert.ok(await page.run(() => [...document.querySelectorAll('.mail-lower-priority .group-names')].some((one) => one.textContent.includes('Harbour'))), 'the copied code waits quietly in Lower priority');

  // Opening Just in lists recent arrivals in time order with where each was filed, and clears the "N new" pill.
  await page.click('.ji');
  await page.until(() => document.querySelector('[data-just-in-pop]')?.textContent.includes('Clearway Gutters'));
  const popText = await page.run(() => document.querySelector('[data-just-in-pop]').innerText.replace(/\s+/g, ' '));
  assert.match(popText, /Clearway Gutters[\s\S]*Promotions/);
  assert.match(popText, /Harbour[\s\S]*Codes/);
  assert.equal(await page.run(() => document.querySelector('.ji .jn')), null, 'opening Just in clears the N new pill');
  if (shots) await page.picture(path.join(shots, '1440-codes-just-in.png'));

  // Clicking the quote in Just in opens it in the reader and closes the popover.
  await page.run(() => {
    const rowBtn = [...document.querySelectorAll('[data-just-in-pop] .jr')].find((el) => el.textContent.includes('Clearway Gutters'));
    if (rowBtn) rowBtn.click();
  });
  await page.until(() => !document.querySelector('[data-just-in-pop]') && document.querySelector('.detail-title, .rd h2')?.textContent.includes('Gutter cleaning quote'));

  const seen = asked.join('\n');
  assert.ok(seen.includes('Gutter cleaning quote'), 'the model sorted the new mail');
  assert.ok(!seen.includes(CODE), 'the code never reached a model');
  const agents = await app.call('items');
  assert.equal(agents.items.find((item) => item.title === 'Your Harbour code')?.mail?.signInCode, CODE, 'the person sees it');
  await page.close();

  const phone = await browser.page(`${app.origin}/mail`, { width: 390, height: 844, isPhone: true, before: `sessionStorage.setItem('counterphase.web.server.token.v1', '${app.token}')` });
  await phone.until(() => document.querySelector('[data-part="list"] h2'));
  if (shots) await phone.picture(path.join(shots, '390-inbox.png'));
  await phone.close();
});
