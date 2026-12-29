/** Writing and sending as a person does it, in a real browser, against pretend servers on this computer. Invented mail only. */
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';

import { mimeParts } from './server-mail-helpers.mjs';
import { missingPeople } from '../src/places/mail/compose.js';
import { nameIn } from '../src/places/mail/people.js';
import { lastName } from '../src/places/mail/writingPeople.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { aiStandIn, HOME, PICTURE, startMailPage } from './mail-page-helpers.mjs';

const browser = { skip: NO_BROWSER, timeout: 120_000 };
const UNDO = 2500;
/** @type {Awaited<ReturnType<typeof openBrowser>>} */
let chrome;
before(async () => { if (!NO_BROWSER) chrome = await openBrowser({ flags: [
  '--disable-background-networking', '--proxy-server=http://127.0.0.1:1', '--proxy-bypass-list=127.0.0.1;localhost',
] }); });
after(() => chrome?.close());

async function open(t, { writing = {}, size = {}, ...options } = {}) {
  const mail = await startMailPage({ writing: { undoMs: UNDO, looksMs: [0, 100], copiesMs: [50, 100, 100, 100, 100], sureMs: 400, lastMs: 800, ...writing }, ...options });
  t.after(() => mail.close());
  const page = async (more = {}) => {
    const one = await chrome.page(`${mail.origin}/mail`, { before: `sessionStorage.setItem('counterphase.web.server.token.v1', '${mail.token}')`, ...size, ...more });
    await one.until(() => location.pathname === '/mail' && document.querySelectorAll('.item-card').length > 4);
    return one;
  };
  return { mail, page };
}
async function openMail(page, words, mail) {
  const { items } = await mail.call('items');
  const { id } = items.find(({ title }) => title.includes(words));
  const selector = `.item-card [data-action="select-item"][data-id="${id}"], .item-card[data-action="select-item"][data-id="${id}"]`;
  await page.until((css) => {
    const row = document.querySelector(css);
    row?.closest('details')?.setAttribute('open', '');
    return row;
  }, selector);
  await page.click(selector);
  await page.until((text) => document.querySelector('.detail-title')?.textContent.includes(text), words);
}
const value = (page, field) => page.run((id) => {
  const input = document.getElementById(id);
  if (!input || !input.closest('.compose-recipients')) return input?.value;
  return [...Array.from(input.closest('.compose-recipients').querySelectorAll('.recipient-chip'), (one) => one.title), input.value].filter(Boolean).join(', ');
}, `draft-${field}`);
const saved = (page) => page.until(() => document.querySelector('.compose-save')?.textContent === 'Saved as a draft');
const says = (page, words) => page.until((text) => document.querySelector('.compose-state')?.innerText.includes(text), words);

async function chooseReplyAction(page, action, label) {
  const control = `[data-mail-toolbar] [data-action="${action}"]`;
  await page.until(css => document.querySelector(css), control);
  if (await page.run(css => document.querySelector(css)?.checkVisibility(), control)) return page.click(control);
  const menu = await page.run(css => document.querySelector(css).hasAttribute('data-mail-reply-choice')
    ? '[data-mail-reply-menu]' : '[data-mail-toolbar] [data-menu="item"]', control);
  await page.click(menu);
  const index = await page.until(label => [...document.querySelectorAll('.pop [role^="menuitem"]')]
    .find(button => button.textContent.trim().startsWith(label))?.dataset.index, label);
  await page.click(`.pop [data-index="${index}"]`);
}

test('people stand by name, without the quotes of the address', () => {
  assert.equal(nameIn('"Farrow, Odile" <odile@farrow.example>'), 'Farrow, Odile');
  assert.equal(nameIn('Odile Farrow <odile@farrow.example>'), 'Odile Farrow');
  assert.equal(nameIn('tomas@wrenfield.example'), 'tomas@wrenfield.example');
});

test('the name that is typed now stands after the last comma outside quotes', () => {
  assert.equal(lastName('ann@a.example, Od'), 'Od');
  assert.equal(lastName('"Farrow, Odile" <odile@farrow.example>; to'), 'to');
  assert.equal(lastName('"Farrow, Od'), '"Farrow, Od');
  assert.equal(lastName('𝒶𝒷, 😀x'), '😀x');
});

test('a reply: kept while typing, there after a reload, sent by keyboard and undone in time', browser, async (t) => {
  const { mail, page: show } = await open(t);
  const page = await show();
  await openMail(page, 'book stall', mail);
  await page.press('r');
  await page.until(() => document.activeElement.id === 'draft-text');
  assert.equal(await value(page, 'to'), 'Odile Farrow <odile@farrow.example>');
  await page.type('Yes, I can. <b>See you</b> there.');
  await saved(page);
  await page.until(() => document.querySelector('.item-card.selected .item-draft, .item-card[aria-current] .item-draft, .item-draft')?.textContent === 'Draft');
  await page.run(() => location.reload());
  await page.until(() => document.getElementById('draft-text')?.value === 'Yes, I can. <b>See you</b> there.');

  await page.run(() => window.dispatchEvent(new Event('offline')));
  await page.until(() => document.querySelector('[data-action="draft-send-online"]')?.textContent.includes('Send when back online'));
  assert.equal(await page.run(() => document.querySelectorAll('[data-action="draft-send"], [data-action="draft-send-archive"]').length), 0);
  await page.run(() => window.dispatchEvent(new Event('online')));
  await page.until(() => document.querySelector('[data-action="draft-send-archive"]'));

  await page.run(() => {
    document.querySelector('[data-action="draft-send"]').click();
    document.getElementById('draft-text').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }));
  });
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(await page.run(() => document.querySelector('.compose').className.includes('is-draft')), true, 'scripted clicks and keys cannot send');

  await page.click('#draft-text');
  await page.press('Enter', { meta: true });
  await says(page, 'Sends in');
  // Finding 82: one short line, Undo as a second choice, and people by name.
  const notice = await page.run(() => ({
    words: document.querySelector('.compose-going').innerText, isFirst: document.querySelector('[data-action="draft-unsend"]').classList.contains('is-first'),
    drain: Number(document.querySelector('.compose-drain rect').getAttribute('width')),
    people: [...document.querySelectorAll('.compose-readonly .recipient-chip')].map((one) => [one.textContent.trim(), one.title]),
  }));
  assert.match(notice.words, /Sending in [123] s[\s\S]*It still sends if you close this page\.[\s\S]*Undo/);
  assert.doesNotMatch(notice.words, /review/);
  assert.equal(notice.isFirst, false);
  assert.ok(notice.drain >= 0 && notice.drain < 30, String(notice.drain));
  assert.deepEqual(notice.people, [['Odile Farrow', 'Odile Farrow <odile@farrow.example>']]);
  await page.click('[data-action="draft-unsend"]');
  await page.until(() => document.getElementById('draft-text'));
  await new Promise((resolve) => setTimeout(resolve, UNDO + 300));
  assert.equal(mail.smtp.connections, 0);

  await page.click('[data-action="draft-send"]');
  await says(page, 'Sends in');
  await page.until(() => document.querySelector('.toast')?.innerText.includes('Sent'));
  await page.until(() => document.querySelector('[data-action="mail-answer"]'));
  assert.equal(mail.smtp.accepted.length, 1);
  assert.match(mail.smtp.accepted[0].raw, /In-Reply-To: <Fridaysbookstall/);
  assert.deepEqual(page.problems, []);
});

test('a new message by keyboard only, with a name from the mail that is here', browser, async (t) => {
  const { mail, page: show } = await open(t);
  const page = await show();
  await page.press('c');
  await page.until(() => document.activeElement.id === 'draft-to');
  await page.type('odi');
  await page.until(() => document.querySelector('.compose-people:not([hidden]) [aria-selected="true"]')?.textContent.includes('odile@farrow.example'));
  await page.press('Enter');
  await page.until(() => document.querySelector('.recipient-chip[title*="odile@farrow.example"]'));
  assert.equal(await page.run(() => document.activeElement.id), 'draft-to');
  await page.type('sol');
  await page.until(() => document.querySelector('.compose-people:not([hidden])'));
  await page.press('Escape');
  await page.until(() => document.querySelector('.compose-people[hidden]'));
  for (let i = 0; i < 3; i += 1) await page.press('Backspace');
  const tabTo = async (wanted) => {
    for (let i = 0; i < 24; i += 1) {
      await page.press('Tab');
      if (await page.run((css) => document.activeElement.matches(css), wanted)) return;
    }
    throw new Error(`Tab never reached ${wanted}`);
  };
  await tabTo('#draft-subject');
  await page.type('Saturday');
  await tabTo('#draft-text');
  await page.type('See you at nine.');
  await saved(page);
  await tabTo('[data-action="draft-send"]');
  await page.press('Enter');
  await page.until(() => document.querySelector('.compose-state, .toast')?.innerText.includes('Sends in 10 seconds'));
  // Test 6 walkthrough: the toast said "Sends in 10 seconds" while the message counted down beside it.
  assert.equal(await page.run(() => /Sends in \d/.test(document.querySelector('.toast')?.innerText || '')), false);
  await mail.until(() => mail.smtp.accepted.length);
  assert.deepEqual(mail.smtp.accepted[0].to.map((one) => one.replace(/[<>]/g, '')), ['odile@farrow.example']);
  assert.deepEqual(page.problems, []);
});

test('two windows: the second never overwrites the first, and both texts can be kept', browser, async (t) => {
  const { mail, page: show } = await open(t);
  const one = await show();
  const two = await show();
  for (const page of [one, two]) await openMail(page, 'book stall', mail);
  await one.click('[data-mail-toolbar] [data-action="mail-answer"]');
  await one.until(() => document.activeElement.id === 'draft-text');
  await one.type('From the first window');
  await saved(one);
  await two.click('[data-mail-toolbar] [data-action="mail-answer"]');
  await two.until(() => document.getElementById('draft-text')?.value === 'From the first window');
  // Both write from the same version, and the first is on the server before the second.
  await two.run(() => { window.realFetch = window.fetch; window.fetch = (url, options) => (String(url).includes('draft?') ? new Promise(() => {}) : window.realFetch(url, options)); });
  await one.click('#draft-text');
  await one.type(' ONE ');
  await saved(one);
  await two.click('#draft-text');
  await two.type(' TWO ');
  await says(two, 'changed in another window');
  assert.match(await value(two, 'text'), /TWO/, 'what was typed is still there');
  await two.click('[data-action="draft-both"]');
  await two.until(() => /ONE/.test(document.getElementById('draft-text')?.value));
  const { drafts } = await mail.call('mail/list?box=drafts').then((answer) => ({ drafts: JSON.stringify(answer) }), () => ({ drafts: '' }));
  assert.ok(drafts.includes('TWO') && drafts.includes('ONE'), drafts.slice(0, 400));
});

test('each bad end is said in the page: refused, and not sure', browser, async (t) => {
  const { mail, page: show } = await open(t, { writing: { undoMs: 200 } });
  const page = await show();
  mail.smtp.refuse.to = { 'odile@farrow.example': '550 no such person' };
  await openMail(page, 'book stall', mail);
  await page.press('r');
  await page.until(() => document.activeElement.id === 'draft-text');
  await page.type('Yes.');
  await page.click('[data-action="draft-send"]');
  await says(page, 'Not sent');
  assert.equal(await value(page, 'text'), 'Yes.', 'and it can be changed');
  delete mail.smtp.refuse.to;
  mail.smtp.breakAt = 'end';
  await page.click('[data-action="draft-send"]');
  await says(page, 'Was this sent?');
  await page.until(() => document.querySelector('[data-action="draft-again"]'));
  await says(page, 'It’s not in your Sent folder, but it may still have arrived. Check before sending it again.');
  assert.equal(mail.smtp.accepted.length, 0);
  await page.click('[data-action="draft-again"]');
  await mail.until(() => mail.smtp.accepted.length === 1);
  await page.until(() => document.querySelector('.toast')?.innerText.includes('Sent'));
  assert.deepEqual(page.problems, []);
});

test('the answer to the click gets lost: Undo is there when it is on its way, and a click that never came sends nothing', browser, async (t) => {
  const { mail, page: show } = await open(t, { writing: { undoMs: 6000 } });
  const page = await show();
  await openMail(page, 'book stall', mail);
  await page.press('r');
  await page.until(() => document.activeElement.id === 'draft-text');
  await page.type('Yes.');
  await saved(page);
  // The server gets it, and only its answer is lost.
  await page.run(() => {
    window.realFetch = window.fetch;
    window.fetch = async (url, options) => {
      if (!String(url).endsWith('/mail/send')) return window.realFetch(url, options);
      if (window.isHeld) window.held = () => window.realFetch(url, options).then((answer) => answer.json());
      else await window.realFetch(url, options);
      throw new TypeError('lost');
    };
  });
  await page.click('[data-action="draft-send"]');
  await says(page, 'Sends in');
  await page.until(() => !document.getElementById('draft-text') && document.querySelector('.toast')?.innerText.includes('Undo'));
  await page.click('[data-action="draft-unsend"]');
  await page.until(() => document.getElementById('draft-text'));
  assert.equal(mail.smtp.connections, 0);

  // It is under way for a long time, and arrives after the page said that it was not sent.
  await page.run(() => { window.isHeld = true; });
  await page.click('[data-action="draft-send"]');
  await says(page, 'not running');
  await page.until(() => document.getElementById('draft-text') && !document.querySelector('[data-action="draft-send"]').disabled);
  assert.equal((await page.run(() => window.held())).isConflict, true, 'that click no longer counts');
  assert.equal(await value(page, 'text'), 'Yes.');
  assert.equal(mail.smtp.connections, 0);
});

test('deleting a draft can be undone, and the phone goes back to the list', browser, async (t) => {
  const { page: show } = await open(t, { size: { width: 390, height: 844 } });
  const page = await show();
  await page.click('[data-action="mail-write"]');
  await page.until(() => document.getElementById('draft-subject'));
  await page.click('#draft-subject');
  await page.type('Boat');
  await saved(page);
  await page.run(() => location.reload());
  await page.until(() => document.getElementById('draft-subject')?.value === 'Boat');
  await page.click('[data-action="draft-bin"]');
  await page.until(() => !document.querySelector('.compose') && document.querySelector('.toast')?.innerText.includes('Deleted the draft'));
  await page.click('.toast button');
  await page.until(() => document.getElementById('draft-subject')?.value === 'Boat');
  assert.ok(await page.run(() => document.documentElement.scrollWidth <= innerWidth));
  await page.click('[data-action="mail-close"]');
  await page.until(() => !document.querySelector('.compose') && document.querySelector('.item-card')?.getClientRects().length);
  assert.deepEqual(page.problems, []);
});

test('who is in To or Cc already is not offered again, however the name or the capitals are written', () => {
  const draft = { reply: { everyone: 'wren@example.net, "Alder, Ruben" <Ruben@Alder.example>' } };
  const missing = (to, cc) => missingPeople(draft, { to, cc });
  assert.deepEqual(missing('odile@farrow.example', ''), ['wren@example.net', '"Alder, Ruben" <Ruben@Alder.example>']);
  assert.deepEqual(missing('odile@farrow.example', 'Wren Hale <WREN@example.net>, '), ['"Alder, Ruben" <Ruben@Alder.example>']);
  assert.deepEqual(missing('ruben@alder.example', 'Wren Hale <wren@example.net>, '), []);
  assert.deepEqual(missingPeople({}, { to: '', cc: '' }), []);
});

test('a suggested reply stands in the body at once, another takes its place, and the person’s own words stay', browser, async (t) => {
  const replies = ['Thanks for asking.', 'Could we find another time?'];
  const ai = aiStandIn(({ prompt }) => {
    const { mails = [] } = JSON.parse(prompt);
    return { text: JSON.stringify({ items: mails.map(({ n, subject }) => ({
      n, group: subject.includes('book stall') ? 'reply' : 'good',
      line: 'The Friday stall needs cover.',
      replies: replies.map(text => ({ label: text, text })),
    })) }) };
  });
  const { mail, page: show } = await open(t, { modules: [ai] });
  const page = await show();
  await openMail(page, 'book stall', mail);
  await page.until(() => document.querySelectorAll('.reply-dock [data-action="mail-quick-reply"]').length === 2);
  const pick = (n) => page.click(`.reply-dock [data-action="mail-quick-reply"][data-n="${n}"]`);
  await pick(0);
  await page.until(text => document.querySelector('#draft-text')?.value === text, replies[0]);
  await pick(1);
  await page.until(text => document.querySelector('#draft-text')?.value === text, replies[1]);
  await page.run(() => { const field = document.querySelector('#draft-text'); field.value = 'Dear Odile,'; field.dispatchEvent(new Event('input', { bubbles: true })); });
  await pick(0);
  await page.until(text => document.querySelector('#draft-text')?.value === text, `Dear Odile,\n\n${replies[0]}`);
  await saved(page);
});

test('attachments in a draft: input, drop, paste, chips with Undo, agent mark, and Settings folders', browser, async (t) => {
  const { mail, page: show } = await open(t);
  const page = await show();
  await page.click('[data-action="mail-write"]');
  await page.until(() => document.querySelector('#draft-text'));

  // 1. Attach via hidden file input (button flow).
  await page.run(() => {
    const input = document.querySelector('#draft-file-input');
    const dt = new DataTransfer();
    dt.items.add(new File(['hello accented'], 'résumé-été.txt', { type: 'text/plain' }));
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.until(() => [...document.querySelectorAll('.compose-file')].some((el) => el.textContent.includes('résumé-été.txt')));

  // 2. Attach via drop on .compose.
  await page.run(() => {
    const box = document.querySelector('.compose');
    const dt = new DataTransfer();
    dt.items.add(new File(['dropped content'], 'dropped.txt', { type: 'text/plain' }));
    box.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
  });
  await page.until(() => [...document.querySelectorAll('.compose-file')].some((el) => el.textContent.includes('dropped.txt')));

  // 3. Attach via paste inside .compose.
  await page.run(() => {
    const box = document.querySelector('.compose');
    const dt = new DataTransfer();
    dt.items.add(new File(['pasted content'], 'pasted.txt', { type: 'text/plain' }));
    const ev = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt });
    box.dispatchEvent(ev);
  });
  await page.until(() => document.querySelectorAll('.compose-file').length === 3);

  // 4. Remove one chip and bring it back with Undo.
  await page.click('.compose-file:nth-child(2) [data-action="draft-unattach"]');
  await page.until(() => document.querySelectorAll('.compose-file').length === 2);
  await page.click('[data-action="undo-toast"], .toast [data-action="undo"]');
  await page.until(() => document.querySelectorAll('.compose-file').length === 3);

  // 5. Settings -> Mail -> "Files your agent may attach".
  await page.goTo(`${mail.origin}/settings#mail.attachFolders`);
  await page.until(() => document.querySelector('#mail-attach-folder-input'));
  await page.run((folder) => {
    document.querySelector('#mail-attach-folder-input').value = folder;
  }, mail.dataDir);
  await page.click('[data-action="mail-add-attach-folder"]');
  await page.until(() => document.querySelectorAll('.attach-folders-list li').length === 1);
  await page.click('[data-action="mail-remove-attach-folder"]');
  await page.until(() => document.querySelectorAll('.attach-folders-list li').length === 0);
});

const selectBody = (page, from, to) => page.run((start, end) => {
  const field = document.getElementById('draft-text');
  field.focus();
  field.setSelectionRange(start, end);
}, from, to);

test('a formatted reply saves, reopens and sends both alternatives with the attachment and quote', browser, async (t) => {
  const { mail, page: show } = await open(t);
  const page = await show();
  await openMail(page, 'book stall', mail);
  await page.press('r');
  await page.until(() => document.activeElement.id === 'draft-text');
  await page.type('Read <this> & reply.');
  await selectBody(page, 5, 11);
  await page.press('b', { meta: true });
  await selectBody(page, 5, 8);
  await page.press('i', { ctrl: true });
  await selectBody(page, 5, 11);
  await page.click('[data-format="textStyle"]');
  await page.click('.pop[aria-label="Text style"] [role="menuitemradio"]:nth-child(2)');
  await page.press('k', { ctrl: true });
  await page.until(() => document.querySelector('dialog.compose-link[open]'));
  await page.type('javascript:alert(1)');
  await page.click('.compose-link [type="submit"]');
  await page.until(() => document.querySelector('.compose-link [role="alert"]').textContent.includes('https://'));
  await page.run(() => { document.querySelector('.compose-link input').value = 'https://example.invalid/info?a=1&b=2'; });
  await page.click('.compose-link [type="submit"]');
  await page.until(() => document.querySelector('#draft-text a')?.textContent === '<this>');
  await selectBody(page, 8, 8);
  await page.press('k', { meta: true });
  await page.until(() => document.querySelector('dialog.compose-link[open] input')?.value.includes('info'));
  await page.press('Escape');
  await page.until(() => !document.querySelector('dialog.compose-link[open]') && document.activeElement.id === 'draft-text');
  await page.press('k', { meta: true });
  await page.until(() => document.querySelector('dialog.compose-link[open] input')?.value.includes('info'));
  await page.run(() => { document.querySelector('.compose-link input').value = 'https://example.invalid/edited?a=1&b=2'; });
  await page.click('.compose-link [type="submit"]');
  await page.run(() => {
    const input = document.querySelector('#draft-file-input');
    const files = new DataTransfer();
    files.items.add(new File(['synthetic attachment'], 'note.txt', { type: 'text/plain' }));
    input.files = files.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.until(() => document.querySelector('.compose-file')?.textContent.includes('note.txt'));
  await saved(page);
  const id = await page.run(() => document.getElementById('draft-text').dataset.id);
  const { draft } = await mail.call(`mail/draft?id=${id}`);
  assert.equal(draft.text, 'Read <this> & reply.');
  const link = 'https://example.invalid/edited?a=1&b=2';
  assert.deepEqual(draft.marks, [
    { start: 5, end: 8, bold: true, italic: true, font: 'Georgia', link },
    { start: 8, end: 11, bold: true, font: 'Georgia', link },
  ]);

  await page.run(() => location.reload());
  await page.until(() => document.querySelector('#draft-text a')?.getAttribute('href')?.includes('/edited'));
  assert.deepEqual(await page.run(() => [...document.querySelectorAll('#draft-text a')].map((anchor) => anchor.textContent)), ['<this>']);
  await page.click('[data-action="draft-send"]');
  const raw = await mail.until(() => mail.smtp.accepted[0]?.raw);
  assert.match(raw, /multipart\/mixed/);
  assert.match(raw, /multipart\/alternative/);
  assert.match(raw, /In-Reply-To: <Fridaysbookstall/);
  const [plain, html, attachment] = mimeParts(raw);
  assert.deepEqual([plain.type, html.type, attachment.type], ['text/plain', 'text/html', 'text/plain']);
  assert.match(plain.body, /Read <this> & reply\./);
  assert.match(plain.body, /> Morning!/);
  assert.match(html.body, /href="https:\/\/example\.invalid\/edited\?a=1&amp;b=2"/);
  assert.match(html.body, /font-family: Georgia/);
  assert.match(html.body, /<em><strong>&lt;th<\/strong><\/em>/);
  assert.match(html.body, /<strong>is&gt;<\/strong>/);
  assert.equal(html.body.match(/<a /g)?.length, 1);
  assert.match(html.body, /<blockquote>Morning!/);
  assert.equal(attachment.body.trim(), 'synthetic attachment');
  assert.deepEqual(page.problems, []);
});

test('on a narrow screen formatting and dictation can undo and paste keeps simple formatting', browser, async (t) => {
  const { page: show } = await open(t, { size: { width: 390, height: 844 } });
  const page = await show();
  await page.click('[data-action="mail-write"]');
  await page.until(() => document.querySelector('#draft-text'));
  await page.click('#draft-text');
  await page.type('Hello');
  await page.press('Enter');
  await page.press('Enter');
  await page.type('world');
  assert.equal(await value(page, 'text'), 'Hello\n\nworld');
  await selectBody(page, 7, 12);
  await page.click('.compose-format [data-format="bold"]');
  await page.until(() => document.querySelector('#draft-text :is(b,strong)')?.textContent === 'world');
  await saved(page);
  await page.run(() => document.execCommand('undo'));
  await page.until(() => !document.querySelector('#draft-text :is(b,strong)'));
  await page.run(() => document.execCommand('redo'));
  await page.until(() => document.querySelector('#draft-text :is(b,strong)'));
  await selectBody(page, 5, 5);
  await page.run(async () => {
    const { insertWords } = await import('/src/shared/dictation/insert.js');
    window.dictated = insertWords(document.getElementById('draft-text'), 'there', { takesFocus: true, isAtEnd: false });
  });
  assert.equal(await value(page, 'text'), 'Hello there\n\nworld');
  await page.run(() => window.dictated.undo());
  assert.equal(await value(page, 'text'), 'Hello\n\nworld');
  await selectBody(page, 0, 0);
  await page.run(() => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/html', '<img src="https://example.invalid/pixel"><i>More</i> ');
    clipboardData.setData('text/plain', 'More ');
    document.getElementById('draft-text').dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  });
  assert.equal(await value(page, 'text'), 'More Hello\n\nworld');
  assert.ok(await page.run(() => !document.querySelector('#draft-text img') && !!document.querySelector('#draft-text :is(i,em)') && document.documentElement.scrollWidth <= innerWidth));
  await saved(page);
  await page.run(() => location.reload());
  await page.until(() => document.querySelector('#draft-text strong')?.textContent === 'world');
  assert.equal(await value(page, 'text'), 'More Hello\n\nworld');
  assert.deepEqual(page.problems, []);
});

test('forward stays in the reader with blank recipients and removable original files', browser, async (t) => {
  const { mail, page: show } = await open(t);
  const page = await show();
  await openMail(page, 'Kitchen plans, version 3', mail);
  await page.until(() => document.querySelector('[data-action="mail-forward"]'));
  await page.run(() => document.querySelector('[data-action="mail-forward"]').click());
  assert.equal(await page.run(() => Boolean(document.querySelector('#draft-subject'))), false);
  await chooseReplyAction(page, 'mail-forward', 'Forward');
  await page.until(() => document.activeElement.id === 'draft-to');
  assert.equal(await value(page, 'to'), '');
  assert.equal(await value(page, 'subject'), 'Fwd: Kitchen plans, version 3');
  assert.ok(await page.run(() => document.querySelector('.detail-title')?.textContent.includes('Kitchen plans')));
  assert.equal(await page.run(() => document.querySelector('#draft-account').selectedOptions[0].textContent), 'Home');
  assert.match(await page.run(() => document.querySelector('.compose-files').textContent), /Measurements\.txt/);
  await page.click('[aria-label="Remove Measurements.txt"]');
  await page.until(() => !document.querySelector('[aria-label="Remove Measurements.txt"]'));
  await page.click('#draft-text');
  await page.type('The kitchen measurements have changed.');
  await saved(page);
  await page.run(() => location.reload());
  await page.until(() => document.getElementById('draft-text')?.value === 'The kitchen measurements have changed.');
  assert.equal(await value(page, 'subject'), 'Fwd: Kitchen plans, version 3');
  assert.match(await page.run(() => document.querySelector('.compose-quote').textContent), /Forwarded message from Tomas Wrenfield/);
  assert.deepEqual(await page.run(() => [...document.querySelectorAll('.compose-files .file-name')].map((el) => el.textContent)), ['Kitchen v3.png']);
  await page.run(() => window.dispatchEvent(new Event('offline')));
  await page.until(() => document.querySelector('[data-action="draft-send-online"]'));
  assert.equal(mail.smtp.connections, 0);
  assert.deepEqual(page.problems, []);
});

test('Reply all opens editable To and Cc from the toolbar or Shift-R and preserves draft edits', browser, async (t) => {
  const home = [{ ...HOME[0], headers: { Cc: 'original@example.net' } }, ...HOME.slice(1)];
  const { mail, page: show } = await open(t, { home });
  const page = await show();
  await openMail(page, 'book stall', mail);
  const button = '[data-action="mail-reply-all"]';
  await page.until((selector) => document.querySelector(selector)?.title === 'Reply all (⇧R)', button);
  await page.run((selector) => document.querySelector(selector).click(), button);
  await page.run(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'R', shiftKey: true, bubbles: true })));
  assert.equal(await value(page, 'to'), undefined);
  await page.press('R', { shift: true });
  await page.until(() => document.activeElement.id === 'draft-text');
  assert.equal(await value(page, 'to'), 'Odile Farrow <odile@farrow.example>');
  assert.equal(await value(page, 'cc'), 'original@example.net');
  await page.click('[data-action="draft-remove-person"][data-field="cc"]');
  await page.click('#draft-cc');
  await page.type('helper@example.net');
  await page.click('[data-action="draft-remove-person"][data-field="to"]');
  await page.click('#draft-to');
  await page.type('edited@example.net');
  await page.click('#draft-text');
  await page.type('Please bring the signs.');
  await saved(page);
  await chooseReplyAction(page, 'mail-reply-all', 'Reply all');
  await page.until(() => document.activeElement.id === 'draft-text');
  await page.run(() => location.reload());
  await page.until(() => document.getElementById('draft-text')?.value === 'Please bring the signs.');
  assert.equal(await value(page, 'to'), 'edited@example.net');
  assert.equal(await value(page, 'cc'), 'helper@example.net');
  assert.equal(mail.smtp.connections, 0);
  assert.deepEqual(page.problems, []);
});

test('Reply all reopens an ordinary reply with the saved recipients and a prompt to check them', browser, async (t) => {
  const home = [{ ...HOME[0], headers: { Cc: 'original@example.net' } }, ...HOME.slice(1)];
  const { mail, page: show } = await open(t, { home });
  const page = await show();
  await openMail(page, 'book stall', mail);
  await page.press('r');
  await page.until(() => document.activeElement.id === 'draft-text');
  await page.click('[aria-label="Add Cc"]');
  await page.click('#draft-cc');
  await page.type('helper@example.net');
  await page.click('[data-action="draft-remove-person"][data-field="to"]');
  await page.click('#draft-to');
  await page.type('edited@example.net');
  await page.click('#draft-text');
  await page.type('Please bring the signs.');
  await saved(page);

  await chooseReplyAction(page, 'mail-reply-all', 'Reply all');
  await page.until(() => document.querySelector('.toast > span')?.textContent
    === 'Opened your saved reply with the same recipients. Check To and Cc before sending.');
  assert.equal(await value(page, 'to'), 'edited@example.net');
  assert.equal(await value(page, 'cc'), 'helper@example.net');
  assert.equal(await value(page, 'text'), 'Please bring the signs.');
  assert.equal(mail.smtp.connections, 0);
  assert.deepEqual(page.problems, []);
});

test('attachment copy failure offers to open a draft without attachments', browser, async (t) => {
  const { mail, page: show } = await open(t);
  const page = await show();
  await openMail(page, 'Kitchen plans, version 3', mail);
  mail.home.refuse = /UID FETCH .*BODY\.PEEK\[3\]/i;
  await chooseReplyAction(page, 'mail-forward', 'Forward');
  const button = '[data-action="mail-forward-without-files"]';
  await page.until((selector) => document.querySelector(selector)?.textContent === 'Open draft without attachments', button);
  assert.equal(await page.run((selector) => document.querySelector(selector).previousElementSibling.textContent, button),
    'Couldn’t load all the original attachments.');
  assert.equal(await value(page, 'subject'), undefined);

  await page.click(button);
  await page.until(() => document.activeElement.id === 'draft-to');
  assert.equal(await value(page, 'subject'), 'Fwd: Kitchen plans, version 3');
  assert.equal(await value(page, 'to'), '');
  assert.equal(await page.run(() => document.querySelector('.compose-hint')?.textContent), 'Original attachments were left out.');
  assert.equal(await page.run(() => document.querySelectorAll('.compose-files .file-name').length), 0);
  assert.equal(mail.smtp.connections, 0);
  assert.deepEqual(page.problems.filter((problem) => !/status of 422 .*\/api\/mail\/draft\/forward$/.test(problem)), []);
});


test('adding Bcc focuses its field, saves the recipient and keeps it out of the message headers', browser, async (t) => {
  const home = [{ ...HOME[0], headers: { 'Reply-To': 'team@farrow.example', Cc: 'bram@farrow.example' } }, ...HOME.slice(1)];
  const { mail, page: show } = await open(t, { home });
  const page = await show();
  await openMail(page, 'book stall', mail);
  await page.press('R', { shift: true });
  await page.until(() => document.activeElement.id === 'draft-text');
  assert.equal(await value(page, 'to'), 'team@farrow.example');
  assert.equal(await value(page, 'cc'), 'bram@farrow.example');
  const remote = [];
  await page.call('Network.enable');
  page.on('Network.requestWillBeSent', ({ request }) => {
    if (request.url.includes('example.invalid')) remote.push(request.url);
  });
  await page.run(() => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/html', '<p><b>Friday afternoon</b></p><ul><li><u>Bring signs</u></li></ul><script>evil()</script><img src="https://example.invalid/pixel" onerror="evil()">');
    document.getElementById('draft-text').dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  });
  await page.until(() => document.querySelector('#draft-text li u')?.textContent === 'Bring signs');
  await page.run((base64) => {
    const editor = document.getElementById('draft-text');
    editor.setSelectionRange(editor.value.length, editor.value.length);
    const clipboardData = new DataTransfer();
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    clipboardData.items.add(new File([bytes], 'Plan.png', { type: 'image/png' }));
    editor.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  }, PICTURE);
  await page.until(() => document.querySelector('#draft-text img')?.naturalWidth === 2);
  await page.click('[data-action="draft-bcc"]');
  assert.equal(await page.run(() => document.activeElement.id), 'draft-bcc', 'typing after Bcc goes to the new recipient field');
  await page.type('copy@example.net');
  await page.press('Enter');
  await saved(page);
  await page.reload();
  await page.until(() => document.querySelector('#draft-text img')?.naturalWidth === 2 && document.querySelector('#draft-text li u'));
  assert.equal(await value(page, 'bcc'), 'copy@example.net');
  assert.deepEqual(remote, []);
  assert.equal(await page.run(() => document.querySelectorAll('#draft-text img').length), 1);
  await page.click('[data-action="draft-bin"]');
  await page.until(() => document.querySelector('.compose-discard[open]'));
  await page.press('Escape');
  await page.until(() => !document.querySelector('.compose-discard[open]'));
  await page.click('#draft-text');
  await page.press('Escape');
  await page.until(() => document.querySelector('.compose-discard[open]'));
  await page.press('Enter');
  await page.until(() => !document.querySelector('#draft-text')
    && document.activeElement.matches('[data-action="mail-reply-all"], [data-mail-reply-menu]'));
  await page.press('R', { shift: true });
  await page.until(() => document.querySelector('#draft-text img')?.naturalWidth === 2);
  assert.equal(mail.smtp.connections, 0);
  await page.click('[data-action="draft-send"]');
  const sent = await mail.until(() => mail.smtp.accepted[0]);
  assert.deepEqual(sent.to, ['team@farrow.example', 'bram@farrow.example', 'copy@example.net']);
  assert.doesNotMatch(sent.raw, /^Bcc:/im);
  const [plain, html, image] = mimeParts(sent.raw);
  assert.match(plain.body, /- Bring signs/);
  assert.match(html.body, /<li><u>Bring signs<\/u>/);
  assert.match(html.body, /src="cid:[a-f0-9]+@inline\.counterphase"/);
  assert.equal(image.type, 'image/png');
});

test('narrow Mail keeps one toolbar row and opens the Reply split menu by keyboard', browser, async (t) => {
  const { mail, page: show } = await open(t, { size: { width: 390, height: 844 } });
  const page = await show();
  await openMail(page, 'book stall', mail);
  const split = '[data-mail-reply-menu]:not([data-overflowed])';
  await page.until((css) => document.querySelector(css), split);
  assert.ok(await page.run(() => {
    const toolbar = document.querySelector('[data-mail-toolbar]');
    const edge = toolbar.getBoundingClientRect().right;
    return getComputedStyle(toolbar).flexWrap === 'nowrap'
      && [...toolbar.querySelectorAll('button:not([data-overflowed])')].every((one) => one.getBoundingClientRect().right <= edge + 1);
  }));
  await page.run((css) => document.querySelector(css).focus(), split);
  await page.press('Enter');
  await page.until(() => document.querySelector('.pop[aria-label="Reply options"] [role="menuitem"]:focus')?.textContent.includes('Reply all'));
  await page.press('Escape');
  await page.until(() => document.activeElement.hasAttribute('data-mail-reply-menu'));
  await page.press('Enter');
  await page.press('Enter');
  await page.until(() => document.activeElement.id === 'draft-text');
  assert.equal(await value(page, 'to'), 'Odile Farrow <odile@farrow.example>');
  assert.ok(await page.run(() => getComputedStyle(document.querySelector('.compose-format')).flexWrap === 'nowrap'));
  assert.equal(mail.smtp.connections, 0);
});
