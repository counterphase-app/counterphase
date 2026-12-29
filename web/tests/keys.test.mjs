import test from 'node:test';
import assert from 'node:assert/strict';

import { KEYS } from '../src/frame/keys.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { aiStandIn, HOME, startMailPage } from './mail-page-helpers.mjs';
import { openDemo, showGlanceWidget } from './page-helpers.mjs';

const browser = { skip: NO_BROWSER, timeout: 120_000 };
const look = () => {
  const root = document.querySelector('.app-root');
  const item = document.querySelector('.detail-col .reader-in');
  const commands = [...document.querySelectorAll('.detail-col .commands .btn')].map((button) => button.textContent.trim()).join(' ');
  return {
    place: root.dataset.place, panel: root.dataset.panel, detail: root.dataset.mobileDetail, item: document.querySelector('.detail-title, #note-edit-title')?.textContent || '', commands,
    focus: document.activeElement.id || document.activeElement.className, hasReader: Boolean(item), dialog: document.querySelector('[role="dialog"]')?.className || '',
    toast: document.querySelector('.toast')?.innerText || '', tab: document.querySelector('.panel [aria-selected="true"]')?.textContent.trim() || '', theme: document.documentElement.dataset.theme, speed: document.querySelector('[data-action="pod-speed"]')?.textContent.trim() || '',
    isPlaying: document.querySelector('.play-btn, .play-round, .now-play')?.ariaLabel === 'Pause',
    position: Number(document.querySelector('.pod-scrubber')?.value || 0),
  };
};

/** Where each key is tried, and what must have changed. A key that is missing here fails the test. */
const MAIL = '/mail';
const EPISODE = '/feed/listen?item=pod-patient-pour';
const differs = (name) => (before, after) => before[name] !== after[name];
const becomes = (name, value) => (_before, after) => (value instanceof RegExp ? value.test(after[name]) : after[name] === value);
const TRIED = {
  Next: [MAIL, differs('item')],
  Previous: [MAIL, differs('item'), ['j', 'j']],
  Open: [MAIL, becomes('focus', /reader-in/)],
  'Play or pause': [EPISODE, becomes('isPlaying', true)],
  'Back 15 seconds': [EPISODE, (before, after) => after.position === before.position - 15, ['ArrowRight']],
  'Forward 30 seconds': [EPISODE, (before, after) => after.position === before.position + 30],
  Slower: [EPISODE, becomes('speed', '0.8×')],
  Faster: [EPISODE, becomes('speed', '1.25×')],
  'Done, or restore': [MAIL, becomes('toast', /Done|Undo/)],
  'Toggle private status': [MAIL, becomes('toast', /^Private from now on/)],
  'Later, or back': [MAIL, becomes('toast', /Later/)],
  'Remove from Saved': ['/saved', becomes('toast', /saved/i)],
  'Save, or remove': [MAIL, becomes('toast', /saved/i)],
  'Play or pause what is on': [EPISODE, becomes('isPlaying', true)],
  'Pin to Brief': [MAIL, becomes('toast', /Pinned to Brief/)],
  'Add to today’s Brief': ['/feed', becomes('toast', /today’s Brief/)],
  'Focus: only this': [MAIL, becomes('dialog', /focus/)],
  'More like this': [MAIL, becomes('toast', /^More of/)],
  'Less like this': [MAIL, becomes('toast', /^Less of/)],
  'New note, or a note on this item': [MAIL, becomes('dialog', /passage-note/)],
  'Find anything': [MAIL, becomes('dialog', /find/)],
  'Open Library': [MAIL, becomes('place', 'saved')],
  'Search here': [MAIL, becomes('focus', 'search-input')],
  'Summary of this item': [MAIL, becomes('tab', 'Context')],
  'Side panel': [MAIL, differs('panel')],
  Undo: [MAIL, (before, after) => /^Marked done/.test(before.toast) && /^Undid/.test(after.toast), ['e']],
  Settings: [MAIL, becomes('place', 'settings')],
  'Light or dark': [MAIL, differs('theme')],
  'These shortcuts': [MAIL, becomes('dialog', /overlay-card/)],
};
const MAIL_SHORTCUTS = { 'Reply all': 'R', Forward: 'F' };
/** Covered by the server-backed test below and the dedicated feature suites. */
const ELSEWHERE = [...Object.keys(MAIL_SHORTCUTS), 'Write a new edition', 'Reply', 'Choose a suggested reply', 'Send this draft', 'Dictate a reply', 'New message', 'Ask about this', 'Show or hide everything else', 'Open the original', 'Mark as read, or unread', 'Read in Focus', 'Highlight the selected text', 'Previous chapter', 'Next chapter', 'Dictate, while you are in a text field', 'Save to notes folder', 'Make the mini player larger', 'Make the mini player smaller', 'Just in', 'Up next, in Catch up'];
/** A key that only works in some places. Those of the calendar are in `calendar-page.test.mjs`, because the demo has none. */
const PLACE_OF_KEY = { x: '/saved' };
const pressable = { arrowdown: 'ArrowDown', arrowup: 'ArrowUp', arrowleft: 'ArrowLeft', arrowright: 'ArrowRight', enter: 'Enter', backspace: 'Backspace', delete: 'Delete' };
const ready = () => document.querySelector('.item-card');

test('every key of the overview does what it says, in a real browser', browser, async (t) => {
  const demo = await openDemo(t);
  const page = await demo.page();
  await page.call('Page.addScriptToEvaluateOnNewDocument', { source: 'localStorage.clear()' });
  const failures = [];
  for (const row of KEYS.filter(({ label, places }) => !ELSEWHERE.includes(label) && places?.join() !== 'calendar')) {
    assert.ok(TRIED[row.label], `“${row.label}” is tried here`);
    const [address, isRight, first = []] = TRIED[row.label];
    for (const key of row.keys) {
      // The space bar plays in an episode and opens everywhere else.
      await page.goTo(demo.origin + (PLACE_OF_KEY[key] || address));
      await page.until(ready);
      for (const one of first) await page.press(one);
      const before = await page.run(look);
      await page.press(pressable[key] || key, { shift: /^[A-Z?]$/.test(key) });
      await new Promise((resolve) => setTimeout(resolve, 60));
      const after = await page.run(look);
      if (!isRight(before, after)) failures.push({ label: row.label, key, before, after });
    }
  }
  assert.deepEqual(failures, []);
  assert.deepEqual(page.problems, []);
});

test('Reply all and Forward open their composers from the keyboard', browser, async (t) => {
  const home = [{ ...HOME[0], headers: { Cc: 'helper@example.net' } }, ...HOME.slice(1)];
  const mail = await startMailPage({ home });
  t.after(() => mail.close());
  const chrome = await openBrowser({ flags: [
    '--disable-background-networking', '--proxy-server=http://127.0.0.1:1', '--proxy-bypass-list=127.0.0.1;localhost',
  ] });
  t.after(() => chrome.close());

  for (const [label, key] of Object.entries(MAIL_SHORTCUTS)) {
    assert.deepEqual(KEYS.find((row) => row.label === label)?.keys, [key]);
    const page = await chrome.page(`${mail.origin}/mail`, {
      before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(mail.token)})`,
    });
    const { items } = await mail.call('items');
    const match = items.find(({ title }) => title === home[0].subject);
    const card = await page.until((id) => {
      const item = [...document.querySelectorAll('[data-action="select-item"]')].find((row) => row.dataset.id === id && row.closest('.item-card'));
      if (!item) return false;
      item.setAttribute('data-test-mail', 'shortcut');
      return '[data-test-mail="shortcut"]';
    }, match.id);
    await page.click(card);
    const action = label === 'Reply all' ? 'mail-reply-all' : 'mail-forward';
    await page.until((name) => document.querySelector(`[data-action="${name}"]`), action);
    await page.press(key, { shift: true });
    if (label === 'Reply all') {
      await page.until(() => document.activeElement.id === 'draft-text');
      assert.equal(await page.run(() => document.querySelector('.compose-recipients .recipient-chip[title="helper@example.net"]')?.title), 'helper@example.net');
    } else {
      await page.until(() => document.activeElement.id === 'draft-to');
      assert.equal(await page.run(() => document.querySelector('#draft-subject').value), `Fwd: ${home[0].subject}`);
    }
    assert.deepEqual(page.problems, []);
    await page.close();
  }
  assert.equal(mail.smtp.connections, 0);
});

test('Shift-J opens Just in, in Mail with a mailbox', browser, async (t) => {
  const mail = await startMailPage({ withOffice: false, draftsOnly: true });
  t.after(() => mail.close());
  const chrome = await openBrowser({ flags: ['--disable-background-networking', '--proxy-server=http://127.0.0.1:1', '--proxy-bypass-list=127.0.0.1;localhost'] });
  t.after(() => chrome.close());
  const page = await chrome.page(`${mail.origin}/mail`, { before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(mail.token)})` });
  await page.until(() => document.querySelector('[data-action="select-item"]'));
  assert.deepEqual(KEYS.find((row) => row.label === 'Just in')?.keys, ['J']);
  await page.press('J', { shift: true });
  await page.until(() => document.querySelector('[data-just-in-pop]'));
  assert.deepEqual(page.problems, []);
});

test('a suggested Mail reply opens from a number key', browser, async (t) => {
  const replies = ['Thanks for asking.', 'Could we find another time?'];
  const ai = aiStandIn(({ prompt }) => {
    const { mails = [] } = JSON.parse(prompt);
    return { text: JSON.stringify({ items: mails.map(({ n, subject }) => ({
      n, group: subject.includes('book stall') ? 'reply' : 'good',
      line: 'The Friday stall needs cover.',
      replies: replies.map(text => ({ label: text, text })),
    })) }) };
  });
  const mail = await startMailPage({ withOffice: false, draftsOnly: true, modules: [ai] });
  t.after(() => mail.close());
  const item = await mail.until(async () => (await mail.call('items')).items.find(one => one.title === HOME[0].subject && one.mail?.replies?.length === 2));
  const chrome = await openBrowser();
  t.after(() => chrome.close());
  const page = await chrome.page(`${mail.origin}/mail?item=${item.id}`, {
    before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(mail.token)})`,
  });
  await page.until(() => document.querySelectorAll('.reply-dock [data-action="mail-quick-reply"]').length === 2);
  await page.press('2');
  await page.until(text => document.querySelector('#draft-text')?.value === text, replies[1]);
});

test('no letter does anything while someone types, and Escape always goes back one step', browser, async (t) => {
  const demo = await openDemo(t);
  const page = await demo.page('/mail');
  await showGlanceWidget(page, 'Quick note');
  const letters = [...new Set(KEYS.flatMap(({ keys }) => keys).filter((key) => key.length === 1 && key !== ' ')), '1', '2', '3'];
  for (const field of ['#quick-note', '#search-input']) {
    if (field === '#search-input') await page.press('/');
    await page.click(field);
    const { focus: _focus, ...before } = await page.run(look);
    for (const letter of letters) await page.press(letter, { shift: /^[A-Z?]$/.test(letter) });
    assert.equal(await page.run((css) => document.querySelector(css).value, field), letters.join(''), field);
    if (field !== '#search-input') {
      const { focus, ...after } = await page.run(look);
      assert.deepEqual(after, before, field);
    }
    await page.run((css) => { const input = document.querySelector(css); input.value = ''; input.dispatchEvent(new Event('input', { bubbles: true })); }, field);
    await page.press('Escape');
    assert.equal(await page.run(() => ['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)), false, 'the first Escape leaves the field');
  }
  await page.press('?', { shift: true });
  await page.until(() => document.querySelector('.overlay-card'));
  await page.press('j');
  await page.press('Escape');
  await page.until(() => !document.querySelector('.overlay-card'));
  assert.deepEqual(page.problems, []);
});
