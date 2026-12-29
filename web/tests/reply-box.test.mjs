/**
 * Test 8.1, reply options (part A): the short reply on a Brief row says who it goes to in one line, opens into To, Cc,
 * Bcc, Subject and From, offers Reply all when the mail had other people on it, has bold and italic, and goes into the
 * full composer with all of it. Sent, it is the composer's mail: HTML with a plain part, Bcc only in the envelope.
 * Synthetic data and a fake mail server only.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { aiStandIn, HOME, startMailPage } from './mail-page-helpers.mjs';

test('the short reply on a Brief row: fields, Reply all, bold, and everything carried into the full composer and sent', { skip: NO_BROWSER, timeout: 90_000 }, async (t) => {
  // Odile's mail went to Bram as well.
  const home = HOME.map((one, n) => (n === 0 ? { ...one, headers: { ...one.headers, Cc: 'Bram Holt <bram@holt.example>' } } : one));
  const app = await startMailPage({ home });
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
  await page.until((css) => document.activeElement?.matches(`${css} #draft-text`), box);
  const line = () => page.run((css) => document.querySelector(`${css} .rb-to`).textContent.replace(/\s+/g, ' ').trim(), box);
  assert.equal(await line(), 'To Odile Farrow · from Home');
  // No fields until asked for; nothing is sent to an AI by opening it (the draft is the AI's first suggestion, or empty).
  assert.equal(await page.run((css) => document.querySelector(`${css} .rb-fields`), box), null);

  // Reply all: Bram goes on Cc.
  await page.click(`${box} [data-action="draft-everyone"]`);
  await page.until(async (css) => document.querySelector(`${css} .rb-to`)?.textContent.includes('and 1 other'), box);
  assert.equal(await page.run((css) => document.querySelector(`${css} [data-action="draft-everyone"]`), box), null);

  // The line opens into the fields: a Bcc and another subject.
  await page.click(`${box} .rb-to`);
  await page.until((css) => document.querySelector(`${css} .rb-fields #draft-subject`), box);
  assert.equal(await page.run((css) => document.querySelector(`${css} .rb-to`).getAttribute('aria-expanded'), box), 'true');
  await page.click(`${box} [data-action="draft-bcc"]`);
  await page.until(() => document.activeElement?.id === 'draft-bcc');
  await page.call('Input.insertText', { text: 'keep@mine.example' });
  await page.press('Enter');
  await page.run((css) => { const field = document.querySelector(`${css} #draft-subject`); field.focus(); field.select(); }, box);
  await page.call('Input.insertText', { text: 'Friday at the stall' });

  // Bold with ⌘B on a word.
  await page.run((css) => { const editor = document.querySelector(`${css} #draft-text`); editor.focus(); getSelection().selectAllChildren(editor); }, box);
  await page.call('Input.insertText', { text: 'Yes, see you at one.' });
  await page.run((css) => {
    const editor = document.querySelector(`${css} #draft-text`);
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.data.indexOf('one');
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + 3);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      return;
    }
  }, box);
  await page.press('b', { meta: true });
  await page.until((css) => document.querySelector(`${css} #draft-text`).innerHTML.match(/<(b|strong)>one<\/(b|strong)>/), box);
  await page.until((css) => document.querySelector(`${css} [data-format="bold"]`).getAttribute('aria-pressed') === 'true', box);

  // Into the full composer, with all of it.
  await page.until(() => !/Saving/.test(document.body.innerText));
  await page.click(`${box} [data-action="reply-box-full"]`);
  await page.until(() => location.pathname === '/mail');
  const composer = '.compose:not(.reply-box)';
  await page.until((css) => document.querySelector(`${css} #draft-text`), composer);
  const carried = await page.run((css) => ({
    people: [...document.querySelectorAll(`${css} .recipient-chip`)].map((chip) => chip.title),
    body: document.querySelector(`${css} #draft-text`).innerHTML,
  }), composer);
  assert.ok(carried.people.some((one) => one.includes('odile@farrow.example')), JSON.stringify(carried));
  assert.ok(carried.people.some((one) => one.includes('bram@holt.example')), JSON.stringify(carried));
  assert.ok(carried.people.some((one) => one.includes('keep@mine.example')), JSON.stringify(carried));
  assert.match(carried.body, /<(b|strong)>one<\/(b|strong)>/);

  // Sent as the composer sends: Bcc only in the envelope, the subject typed in the Brief, bold in the HTML part.
  await page.click(`${composer} [data-action="draft-send"]`);
  await app.until(() => app.smtp.accepted.length === 1);
  const [sent] = app.smtp.accepted;
  assert.deepEqual([...sent.to].sort(), ['bram@holt.example', 'keep@mine.example', 'odile@farrow.example']);
  const headers = sent.raw.split(/\r?\n\r?\n/)[0].replace(/\r?\n[ \t]+/g, ' ');
  assert.doesNotMatch(headers, /^bcc:/im);
  assert.match(headers, /^cc:.*bram@holt\.example/im);
  assert.match(headers, /^subject: Friday at the stall/im);
  assert.match(sent.raw, /multipart\/alternative/i);
  assert.match(sent.raw, /<(b|strong)>one<\/(b|strong)>/);
  assert.deepEqual(page.problems, []);
});

test('in Mail a suggested reply is written in the short reply, and the full composer has it', { skip: NO_BROWSER, timeout: 90_000 }, async (t) => {
  // The mail names a day and a time: only neutral replies are offered for it (replyBar.js).
  const replies = ['Thanks for asking.', 'Could we find another time?'];
  const ai = aiStandIn(({ prompt }) => {
    const { mails = [] } = JSON.parse(prompt);
    return { text: JSON.stringify({ items: mails.map(({ n, subject }) => ({
      n, group: subject.includes('book stall') ? 'reply' : 'good', line: 'The Friday stall needs cover.',
      replies: replies.map((text) => ({ label: text, text })),
    })) }) };
  });
  const app = await startMailPage({ modules: [ai] });
  t.after(() => app.close());
  const browser = await openBrowser();
  t.after(() => browser.close());
  const page = await browser.page(`${app.origin}/mail`, {
    width: 1440, height: 900, before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)})`,
  });
  await page.until(() => location.pathname === '/mail' && document.querySelectorAll('.item-card').length > 4);
  const { items } = await app.call('items');
  const { id } = items.find(({ title }) => title.includes('book stall'));
  const row = `.item-card [data-action="select-item"][data-id="${id}"], .item-card[data-action="select-item"][data-id="${id}"]`;
  await page.until((css) => { const one = document.querySelector(css); one?.closest('details')?.setAttribute('open', ''); return one; }, row);
  await page.click(row);
  await page.until(() => document.querySelector('.detail-title')?.textContent.includes('book stall'));
  const chip = '.reply-dock [data-action="mail-quick-reply"][data-n="0"]';
  await page.until((css) => document.querySelector(css), chip).catch(async (error) => {
    t.diagnostic(JSON.stringify(await page.run(() => ({ dock: Boolean(document.querySelector('.reply-dock')), write: document.querySelector('.mail-write, .answer')?.outerHTML.slice(0, 500) }))));
    t.diagnostic(JSON.stringify((await app.call('items')).items.find((one) => one.id === id)?.mail));
    throw error;
  });
  await page.click(chip);
  const box = '.reply-dock .reply-box';
  await page.until((css) => document.querySelector(`${css} #draft-text`)?.innerText.includes('Thanks for asking.'), box);
  assert.match(await page.run((css) => document.querySelector(`${css} .rb-to`).textContent.replace(/\s+/g, ' '), box), /To Odile Farrow/);
  assert.equal(await page.run(() => document.querySelector('.compose:not(.reply-box)')), null, 'not the full composer');
  await page.until(() => document.querySelector('.short-reply .compose-save')?.textContent === 'Saved as a draft');

  await page.click(`${box} [data-action="reply-box-full"]`);
  await page.until(() => document.querySelector('.compose:not(.reply-box) #draft-text')?.innerText.includes('Thanks for asking.'));
  assert.equal(await page.run(() => document.querySelector('.reply-box')), null);
  assert.equal(await page.run(() => location.pathname), '/mail');
  assert.equal(app.smtp.accepted.length, 0, 'nothing was sent');
  assert.deepEqual(page.problems, []);
});
