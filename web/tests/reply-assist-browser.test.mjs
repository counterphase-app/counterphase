/**
 * Test 8.1, reply options (part B), in the page: nothing is asked before a click; Suggest gives ways to answer, a way or a
 * few typed words write the reply, and Shorter writes the person's reply again, each into the draft with Undo; a link the
 * model added is left out and said so; Cancel stops it; a new mail has it only from an account shared with the agent, as
 * the From chooser changes. Every request is asserted on what the model was sent. Synthetic data and a stand-in model only.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { aiStandIn, SORTED, startMailPage } from './mail-page-helpers.mjs';
import { assistTarget, renderAssist } from '../src/places/mail/replyAssist.js';

const HOUR = 3_600_000;
const stamp = (at) => new Date(at - new Date(at).getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

/** Sorts as the other tests do, and answers reply suggestions; writes down each of those requests. */
function standIn() {
  const asked = [];
  const answers = { intents: { intents: ['Say yes to Friday afternoon', 'Ask who has the key'] }, draft: () => ({ text: 'Yes, I can take Friday from 13:00 to 16:00.' }) };
  let hold = null;
  const module = aiStandIn(async ({ systemPrompt, prompt }) => {
    if (systemPrompt.includes('"intents"') || systemPrompt.includes('{"text":"..."} with the whole body')) {
      const sent = JSON.parse(prompt);
      asked.push({ systemPrompt, prompt, sent });
      if (hold) await hold;
      return { tokens: [300, 40], text: JSON.stringify(systemPrompt.includes('"intents"') ? answers.intents : answers.draft(sent)) };
    }
    const { mails } = JSON.parse(prompt);
    if (!mails) return { tokens: [10, 10], text: '{"items":[]}' };
    return { tokens: [900, 300], text: JSON.stringify({ items: mails.map(({ n, subject }) => {
      const { hours, ...made } = SORTED[subject] || { group: 'good', line: 'An ordinary mail.' };
      return { n, ...made, ...(hours ? { due: stamp(Date.now() + hours * HOUR) } : {}) };
    }) }) };
  });
  return { module, asked, answers, holdWith: (promise) => { hold = promise; } };
}

test('the strip is there only for mail the agent may see, and says why when not', () => {
  const draft = (reply) => ({ draft: { state: 'draft', ...(reply ? { reply: { id: 'm1' } } : {}) }, fields: { text: '', account: 'mail:home', subject: '' } });
  const state = (item, ai = 'agent') => ({
    server: { ai: { label: 'Claude' }, mail: { list: [{ source: 'mail:home', label: 'Home', ai }] } },
    items: [item], mail: { drafts: { d: draft(true), n: draft(false) } },
  });
  const open = { id: 'm1', mail: { box: 'inbox', account: 'mail:home' } };
  assert.deepEqual(assistTarget(state(open), draft(true)), { id: 'm1' });
  assert.match(renderAssist(state(open), 'd'), /id="assist-say"/);
  for (const one of [state({ ...open, private: true }), state(open, 'none')]) {
    assert.ok(assistTarget(one, draft(true)).why);
    assert.doesNotMatch(renderAssist(one, 'd'), /assist-say|assist-suggest/);
    assert.match(renderAssist(one, 'd'), /lock|isn’t shared|private/);
  }
  assert.deepEqual(assistTarget(state(open), draft(false)), { account: 'mail:home', subject: '' });
  assert.ok(assistTarget(state(open, 'none'), draft(false)).why);
  assert.equal(assistTarget({ ...state(open), server: { mail: state(open).server.mail } }, draft(true)), null, 'no AI, no strip');
});

test('on a Brief row: Suggest, a way to answer, Shorter, a link left out, and Cancel', { skip: NO_BROWSER, timeout: 90_000 }, async (t) => {
  const ai = standIn();
  const app = await startMailPage({ modules: [ai.module] });
  t.after(() => app.close());
  const browser = await openBrowser();
  t.after(() => browser.close());
  const page = await browser.page(`${app.origin}/brief`, {
    width: 1440, height: 900, before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)})`,
  });
  const rows = '[aria-labelledby="part-needs"] .br';
  const id = await page.until((css) => [...document.querySelectorAll(css)].find((li) => li.textContent.includes('book stall'))?.dataset.id, rows);
  const box = `[data-key="br-${id}"] .reply-box`;
  await page.run((id) => document.querySelector(`[data-key="br-${id}"] .btr [data-action="brief-row-reply"]`).click(), id);
  await page.until((css) => document.querySelector(`${css} .reply-assist #assist-say`), box);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(ai.asked.length, 0, 'nothing is asked by opening it');
  const text = () => page.run((css) => document.querySelector(`${css} #draft-text`).innerText.trim(), box);

  await page.click(`${box} [data-action="assist-suggest"]`);
  await page.until((css) => document.querySelectorAll(`${css} .ra-intent`).length === 2, box);
  assert.equal(ai.asked.length, 1);
  assert.equal(ai.asked[0].sent.instruction, 'Suggest ways to answer');
  assert.equal(ai.asked[0].sent.mail.from, 'Odile Farrow');

  await page.click(`${box} .ra-intent[data-n="0"]`);
  await app.until(async () => (await text()) === 'Yes, I can take Friday from 13:00 to 16:00.');
  assert.equal(ai.asked[1].sent.instruction, 'Say yes to Friday afternoon');
  assert.equal(ai.asked[1].sent.draft, undefined);
  assert.equal(await page.run((css) => document.querySelectorAll(`${css} .ra-intent`).length, box), 0);
  await page.until(() => document.body.innerText.includes('Your agent wrote in your mail'));

  ai.answers.draft = (sent) => ({ text: sent.draft ? 'Yes, Friday 13:00 to 16:00. More at https://pay.example/now' : 'Hello.' });
  await page.click(`${box} [data-action="assist-style"][data-style="shorter"]`);
  await app.until(async () => (await text()) === 'Yes, Friday 13:00 to 16:00. More at');
  assert.equal(ai.asked[2].sent.instruction, 'Make this reply shorter. Keep its meaning and facts.');
  assert.equal(ai.asked[2].sent.draft, 'Yes, I can take Friday from 13:00 to 16:00.');
  await page.until((css) => document.querySelector(`${css} .ra-note`)?.textContent === 'A link was left out', box);

  // Typed words and Enter; while it writes, Cancel stops it and the draft stays.
  let release;
  ai.holdWith(new Promise((resolve) => { release = resolve; }));
  await page.run((css) => document.querySelector(`${css} #assist-say`).focus(), box);
  await page.call('Input.insertText', { text: 'Say no after all' });
  await page.press('Enter');
  await page.until((css) => document.querySelector(`${css} .ra-busy`), box);
  await page.click(`${box} [data-action="assist-cancel"]`);
  await page.until((css) => !document.querySelector(`${css} .ra-busy`) && document.querySelector(`${css} #assist-say`), box);
  release();
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(await text(), 'Yes, Friday 13:00 to 16:00. More at', 'the cancelled answer is not written');
  assert.equal(ai.asked.at(-1).sent.instruction, 'Say no after all');

  // Undo takes back what the agent wrote last: Shorter.
  await page.run(() => document.querySelector('[data-action="undo"]').click());
  await app.until(async () => (await text()) === 'Yes, I can take Friday from 13:00 to 16:00.');

  for (const { prompt } of ai.asked) assert.doesNotMatch(prompt, /@/, 'no address in any request');
  assert.equal(app.smtp.accepted.length, 0, 'nothing was sent');
  assert.deepEqual(page.problems, []);
});

test('a new mail has it only from an account shared with the agent, as From changes', { skip: NO_BROWSER, timeout: 90_000 }, async (t) => {
  const ai = standIn();
  const app = await startMailPage({ modules: [ai.module] });
  t.after(() => app.close());
  const browser = await openBrowser();
  t.after(() => browser.close());
  const page = await browser.page(`${app.origin}/mail`, {
    width: 1440, height: 900, before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)})`,
  });
  await page.until(() => location.pathname === '/mail' && document.querySelectorAll('.item-card').length > 4);
  await page.click('[data-action="mail-write"]');
  const composer = '.compose:not(.reply-box)';
  await page.until((css) => document.querySelector(`${css} #draft-account`), composer);
  const { accounts } = await app.call('mail/accounts');
  const source = (label) => `mail:${accounts.find((one) => one.label === label).id}`;
  const choose = (value) => page.run(({ css, value }) => {
    const select = document.querySelector(`${css} #draft-account`);
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }, { css: composer, value });

  await choose(source('Office'));
  await page.until((css) => document.querySelector(`${css} .reply-assist.is-off`), composer);
  assert.equal(await page.run((css) => document.querySelector(`${css} #assist-say`), composer), null);
  await choose(source('Home'));
  await page.until((css) => document.querySelector(`${css} #assist-say`), composer);
  assert.equal(await page.run((css) => document.querySelector(`${css} [data-action="assist-suggest"]`), composer), null, 'nothing to suggest without a mail');

  await page.run((css) => document.querySelector(`${css} #draft-subject`).focus(), composer);
  await page.call('Input.insertText', { text: 'Lamps for the kitchen' });
  await page.run((css) => document.querySelector(`${css} #assist-say`).focus(), composer);
  await page.call('Input.insertText', { text: 'Ask Tomas which lamps he chose' });
  await page.press('Enter');
  await page.until((css) => document.querySelector(`${css} #draft-text`)?.innerText.includes('Hello') || document.querySelector(`${css} #draft-text`)?.innerText.includes('Friday'), composer);
  assert.equal(ai.asked.length, 1);
  assert.deepEqual(ai.asked[0].sent, { instruction: 'Ask Tomas which lamps he chose', subject: 'Lamps for the kitchen' });
  assert.match(ai.asked[0].systemPrompt, /to the recipient, in the language of the instruction/);
  assert.equal(app.smtp.accepted.length, 0);
  assert.deepEqual(page.problems, []);
});

test('the full composer offers what the short reply offers: Suggest, Shorter, Warmer, and To, Cc, Subject, From, bold, italic', { skip: NO_BROWSER, timeout: 90_000 }, async (t) => {
  const ai = standIn();
  const app = await startMailPage({ modules: [ai.module] });
  t.after(() => app.close());
  const browser = await openBrowser();
  t.after(() => browser.close());
  const page = await browser.page(`${app.origin}/brief`, {
    width: 1440, height: 900, before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)})`,
  });
  const rows = '[aria-labelledby="part-needs"] .br';
  const id = await page.until((css) => [...document.querySelectorAll(css)].find((li) => li.textContent.includes('book stall'))?.dataset.id, rows);
  const box = `[data-key="br-${id}"] .reply-box`;
  await page.run((id) => document.querySelector(`[data-key="br-${id}"] .btr [data-action="brief-row-reply"]`).click(), id);
  await page.until((css) => document.querySelector(`${css} .reply-assist #assist-say`), box);
  await page.run(() => getSelection().selectAllChildren(document.activeElement));
  await page.call('Input.insertText', { text: 'Yes, I can do Friday.' });
  await page.click(`${box} [data-action="reply-box-fields"]`);
  await page.until((css) => document.querySelector(`${css} #draft-subject`), box);
  /** What a composer offers: its fields, its assist and its bold and italic. */
  const offers = (css) => page.run((css) => {
    const root = document.querySelector(css);
    const has = (selector) => Boolean(root.querySelector(selector));
    return {
      to: has('#draft-to'), cc: has('#draft-cc, [data-action="draft-cc"]'), subject: root.querySelector('#draft-subject')?.value || '', from: /From/.test(root.innerText),
      bold: has('[data-format="bold"]'), italic: has('[data-format="italic"]'),
      suggest: has('.reply-assist [data-action="assist-suggest"]'), say: has('.reply-assist #assist-say'),
      styles: [...root.querySelectorAll('.reply-assist .ra-styles button')].map((button) => button.textContent),
    };
  }, css);
  const short = await offers(box);

  await page.click(`${box} [data-action="reply-box-full"]`);
  const full = '.compose:not(.reply-box)';
  await page.until((css) => location.pathname.startsWith('/mail') && document.querySelector(`${css} .reply-assist #assist-say`), full);
  const composer = await offers(full);
  assert.deepEqual(composer, short);
  assert.deepEqual(composer.styles, ['Shorter', 'Warmer', 'More formal', 'Try again']);
  assert.ok(composer.suggest && composer.to && composer.cc && composer.from && composer.bold && composer.italic);
  assert.match(composer.subject, /^Re: /);
  assert.equal(ai.asked.length, 0, 'nothing is asked by opening either');

  // Warmer in the full composer writes the reply again into the same draft.
  ai.answers.draft = (sent) => ({ text: sent.draft ? 'Yes, happily, I can do Friday.' : 'Hello.' });
  await page.click(`${full} [data-action="assist-style"][data-style="warmer"]`);
  await app.until(() => page.run((css) => document.querySelector(`${css} #draft-text`).innerText.trim() === 'Yes, happily, I can do Friday.', full));
  assert.equal(ai.asked[0].sent.draft, 'Yes, I can do Friday.');
  assert.equal(app.smtp.accepted.length, 0, 'nothing was sent');
  assert.deepEqual(page.problems, []);
});
