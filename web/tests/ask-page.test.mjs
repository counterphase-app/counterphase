/** Ask as a person uses it, in a real browser: in the side panel, on a phone, in two windows, and when something goes wrong. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { AiError } from '../server/modules/ai/errors.mjs';
import { fakeCredentials, until as eventually } from './server-mail-helpers.mjs';
import { isQuestion } from '../src/places/ask/words.js';
import { renderText } from '../src/places/ask/answer.js';
import { MANY, refOf, startAsk } from './ask-helpers.mjs';
import { PRESS } from '../src/agent/table.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { openPanelTab } from './page-helpers.mjs';

/** A folder for pictures of the chooser, when they are asked for. */
const SHOTS = process.env.CP_SHOTS;
const LIMIT_AT = Date.now() + 3 * 3_600_000;
const until = (signal) => new Promise((resolve) => signal.addEventListener('abort', resolve));

async function script({ text, prompt, use, say, signal }) {
  const museums = refOf(prompt, 'Why small');
  if (/^slow/.test(text)) {
    say('Half an answer. ');
    await until(signal);
    return '';
  }
  if (/^limit/.test(text)) throw new AiError('limit', 'Your AI is at its limit until this evening.', { until: LIMIT_AT, isAccount: false });
  if (/^fail/.test(text)) throw new Error('broken');
  if (/^archive these two/.test(text)) return use('change_items', { action: 'archive', ids: [refOf(prompt, 'Your reservation'), refOf(prompt, 'Today’s lesson')] }).then(() => 'Both are done.');
  if (/^everything/.test(text)) return use('change_items', { action: 'done', whole_list: true }).then(() => 'That is for you to say.');
  if (/^note/.test(text)) return use('add_note', { id: museums, text: 'For the report.' }).then(() => 'I wrote it down.');
  if (text === 'Use the attached item for my previous request.') {
    const picked = refOf(prompt, 'A quieter');
    if (picked) await use('read_item', { id: picked });
    return 'This one.';
  }
  if (/^which/.test(text)) return use('offer_choice', { question: 'Which one?', ids: [refOf(prompt, 'A quieter'), refOf(prompt, 'The return')] }).then(() => '');
  if (/^open/.test(text)) return use('open_item', { id: refOf(prompt, 'A quieter') }).then(() => 'It is open.');
  if (/^answer/.test(text)) return use('write_mail', { id: refOf(prompt, 'Kitchen plans'), text: 'Dear Tomas,\n\nVersion 3 is right.' }).then(() => 'It is in your reply.');
  if (/^shorter/.test(text)) return use('write_mail', { text: /Version 3 is right\. Thanks!/.test(prompt) ? 'Version 3, thanks!' : 'It did not see the text.' }).then(() => 'Shorter now.');
  if (/^evil/.test(text)) return '<img src="https://evil.example/a.png"> ![x](https://evil.example/b.png) <script>window.isOwned = true</script> https://evil.example/c?d=1';
  if (text.startsWith('Read the attached source.')) {
    await use('save_to_notes_folder', {id:museums,summary:'Evening openings helped small museums. <b>Source</b>'});
    return 'Ready for review.';
  }
  if (museums) await use('read_item', { id: museums });
  return `Visitors grew by 14 per cent.\n\n- Volunteers\n- Evenings\n\nSee [[${museums}]].`;
}

async function startPage(t, { articles, modules = [], setup, path = '/feed', title = 'Why small', ai, ...size } = {}) {
  const app = await startAsk(null, { script, modules, ...(ai ? { ai } : {}), ...(articles ? { articles } : {}) });
  const browser = await openBrowser();
  t.after(async () => {
    await browser.close();
    await app.close();
  });
  // The A key goes straight to the panel when the Ask bar is open.
  await app.call('layout/change', { askBarOpen: true });
  await setup?.(app);
  const before = `sessionStorage.setItem('counterphase.web.server.token.v1', '${app.token}')`;
  const openWindow = async (more = {}) => {
    const page = await browser.page(app.origin + (title ? `${path}?item=${await app.idOf(title)}` : path), { before, ...size, ...more });
    const has = (words, selector = '.panel') => page.until((css, text) => document.querySelector(css)?.textContent.includes(text), selector, words);
    return {
      ...page, has,
      textOf: (selector) => page.run((css) => document.querySelector(css)?.textContent.replace(/\s+/g, ' ').trim() || '', selector),
      async ask(text) {
        await page.until(() => document.querySelector('.ask-send:not(:disabled)'));
        await page.click('#ask-input');
        await page.type(text);
        await page.press('Enter');
        await page.until((words) => [...document.querySelectorAll('.ask-mine')].at(-1)?.textContent.includes(words), text);
      },
      openAsk: async () => {
        // The toolbar has no Ask button any more (the Ask bar at the foot stays). With an item open, A (Ask about
        // this) does what the toolbar button did and brings the item in; with nothing open, the panel's Ask.
        const isOpen = await page.run(() => Boolean(document.querySelector('.detail-title')?.getClientRects().length));
        if (isOpen) {
          await page.run(() => { document.activeElement?.blur?.(); document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true })); });
        } else {
          await openPanelTab(page, 'ask');
        }
        await page.until(() => document.querySelector('#ask-input')?.getClientRects().length);
      },
    };
  };
  return { app, openWindow, page: await openWindow() };
}

test('what is a question, and what is the name of something', () => {
  for (const text of ['What does Odile want from me?', 'archive the last two mails', 'is this one worth it?', 'Show me fewer like this']) assert.equal(isQuestion(text), true, text);
  for (const text of ['museum', 'kitchen plans', 'the night market', 'what if', 'Show me love']) assert.equal(isQuestion(text), false, text);
});

test('an answer is text, whatever stands in it', () => {
  assert.equal(renderText([{ text: 'One\n\n- a\n- <b>b</b>\n' }]), '<p>One</p><ul><li>a</li><li>&lt;b&gt;b&lt;/b&gt;</li></ul>');
  assert.match(renderText([{ link: 'javascript:alert(1)' }]), /^<p>javascript:alert\(1\)<\/p>$/);
  assert.match(renderText([{ link: 'https://a.example/x', isMail: true }]), />https:\/\/a\.example\/x<\/a> <span class="ask-from-mail">link from a mail/);
});

test('ask about this: labels, the answer with its source, another item, a reload and a new window size', { skip: NO_BROWSER }, async (t) => {
  const { app, page } = await startPage(t);
  await page.openAsk();
  assert.equal(await page.textOf('.ask-chips'), 'Why small museums are growing');
  assert.equal(await page.run(() => document.querySelectorAll('.ask-chip:not(.is-add)').length), 1);
  assert.equal(await page.textOf('.ask-eye'), 'Ask can read: this article and the list');
  await page.run(() => {
    const status = document.querySelector('.ask-status[role="status"]');
    window.askAnnouncements = [];
    new MutationObserver(() => {
      if (status.textContent) window.askAnnouncements.push(status.textContent);
    }).observe(status, { childList: true, subtree: true, characterData: true });
  });
  await page.ask('What should I quote?');
  await page.has('Why small museums are growing', '.ask-sources');
  assert.deepEqual(await page.run(() => window.askAnnouncements), ['Your answer is ready.']);
  assert.equal(await page.run(() => document.querySelector('.ask-text').closest('[aria-live], [role="status"], [role="log"]')), null);
  assert.match(await page.textOf('.ask-answer'), /14 per cent.*Private items are not included\./);
  // The conversation stays with its subject, and what is open comes in with a click.
  await page.click(`[data-action="select-item"][data-id="${await app.idOf('A quieter')}"]`);
  await page.until(() => document.querySelector('.detail-title')?.textContent.includes('A quieter'));
  await page.has('Add this article', '.ask-foot');
  await page.click('[data-action="ask-add"]');
  await page.has('A quieter kind of train', '.ask-chip:has([data-action="ask-drop"][aria-label^="Don’t include A quieter"])');
  assert.equal(await page.run(() => document.querySelectorAll('.ask-chip:not(.is-add)').length), 2);
  // Taken out: what was read was read, and the page says so.
  await page.click('.ask-chip button[aria-label^="Don’t include Why small"]');
  await page.has('already read it', 'body');
  assert.deepEqual(await page.run(() => window.askAnnouncements), ['Your answer is ready.']);
  await page.call('Page.reload');
  await page.has('14 per cent', '.ask-conversation');
  assert.equal(await page.textOf('.ask-status'), '');
  await page.click('.ask-sources .ask-source');
  await page.until(() => document.querySelector('.detail-title')?.textContent.includes('Why small'));
  for (const [width, height] of [[390, 844], [1000, 700], [1440, 900]]) {
    await page.resize(width, height);
    await page.run(() => new Promise((resolve) => setTimeout(resolve, 200)));
    assert.equal(await page.run(() => document.documentElement.scrollWidth <= innerWidth), true, `${width} wide`);
  }
  await page.has('14 per cent', '.ask-conversation');
  assert.deepEqual(page.problems, []);
});

test('changes: one Undo for several items, a card for many, and typed words that stay', { skip: NO_BROWSER }, async (t) => {
  const { app, openWindow, page } = await startPage(t, { articles: [{ title: 'Why small museums are growing', link: 'https://museums.example/1', guid: 'a1', text: 'More visitors.' }, ...MANY] });
  const statusOf = async (title) => (await app.items()).find((item) => item.title.startsWith(title))?.status;
  await page.openAsk();
  await page.ask('everything here is done');
  await page.has('Yes, all 15', '.ask-card');
  assert.equal(await statusOf('Short news 1'), 'active', 'nothing happens before the click');
  await page.click('[data-action="ask-yes"]');
  await page.has('and 11 more', '.ask-card:not(.is-waiting)');
  assert.equal(await statusOf('Short news 1'), 'done');
  await page.click('[data-action="ask-undo"]');
  await page.has('Undone', '.ask-card');
  assert.equal(await statusOf('Short news 1'), 'active');

  // The bulk change can close the reader. Reopen the article before writing on it.
  const article = `[data-action="select-item"][data-id="${await app.idOf('Why small museums')}"]`;
  await page.click(article);
  await page.has('Why small museums', '.detail-title');
  await page.ask('note that for me');
  await page.has('Added to your note', '.ask-conversation');
  await page.has('For the report.', '.item-notes');
  await page.click('.item-notes [data-action="add-item-note"]');
  await page.type('Ask Tomas too.');
  await page.press('Enter', { ctrl: true });
  const noteOf = async () => (await app.items()).find((item) => item.title.startsWith('Why small museums'))?.userNote;
  await app.until(async () => (await noteOf())?.includes('Ask Tomas too.'));
  await page.click('.ask-turn:last-child [data-action="ask-undo"]');
  await page.has('Something later changed this too.', '.toast');
  await page.has('Ask Tomas too.', '.item-notes');
  assert.match(await noteOf(), /Ask Tomas too\./, 'the later note stays saved');

  const mail = await openWindow({ width: 1440 });
  await mail.goTo(`${app.origin}/mail`);
  await mail.until(() => document.querySelector('.item-card, .item'));
  await mail.press('a');
  await mail.until(() => document.querySelector('#ask-input'));
  await mail.ask('archive these two');
  await mail.has('Your reservation is ready · Today’s lesson moves to lane 4', '.ask-card');
  await mail.click('.ask-turn:last-child [data-action="ask-undo"]');
  await app.until(async () => (await statusOf('Your reservation')) === 'active');
  assert.deepEqual([page.problems.filter((problem) => !/409 .*\/api\/ask\/undo/.test(problem)), mail.problems], [[], []]);
});

test('Stop, a limit, a failure, a lost connection, and an answer that wants out', { skip: NO_BROWSER }, async (t) => {
  const { page } = await startPage(t);
  await page.openAsk();
  await page.ask('slow please');
  await page.has('Half an answer.', '.ask-text');
  await page.click('[data-action="ask-grow"]');
  await page.until(() => document.querySelector('#app').dataset.ask === 'wide');
  await page.press('Tab');
  assert.ok(await page.run(() => document.activeElement.closest('.panel')));
  assert.ok(await page.run(() => document.querySelector('[data-part="tabs"]').inert));
  await page.press('Escape');
  await page.until(() => document.querySelector('#app').dataset.ask === 'normal');
  assert.deepEqual(await page.run(() => ['tabs', 'reader'].map((part) => document.querySelector('[data-part="' + part + '"]').inert)), [false, false]);
  await page.click('[data-action="ask-stop"]');
  await page.has('Stopped.', '.ask-end');
  assert.equal(await page.run(() => document.activeElement.id), 'ask-input');
  await page.ask('fail');
  await page.has('Ask couldn’t complete your request. Try again.', '.ask-turn:last-child .ask-end.is-failed');
  await page.ask('evil');
  await page.until(() => !document.querySelector('.ask-progress') && document.querySelector('.ask-turn:last-child .ask-text')?.textContent.includes('a link was left out'));
  assert.deepEqual(await page.run(() => [document.querySelectorAll('.ask-answer :is(img, script, iframe)').length, document.querySelectorAll('.ask-turn:last-child .ask-text a').length, Boolean(window.isOwned), performance.getEntriesByType('resource').some(({ name }) => name.includes('evil'))]), [0, 0, false, false]);
  assert.deepEqual(page.problems, []);

  await page.call('Network.enable');
  const offline = (isOffline) => page.call('Network.emulateNetworkConditions', { offline: isOffline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await offline(true);
  await page.has('Counterphase lost its connection. Reconnecting…', '.ask-foot .ask-problem');
  await page.click('#ask-input');
  await page.type('Are you there?');
  await page.press('Enter');
  await page.run(() => new Promise((resolve) => setTimeout(resolve, 500)));
  assert.equal(await page.run(() => document.querySelector('#ask-input').value), 'Are you there?', 'the question is still there');
  await offline(false);
  await page.until(() => !document.querySelector('.ask-problem')?.textContent.includes('Reconnecting…'));
  await page.press('Enter');
  await page.until(() => [...document.querySelectorAll('.ask-mine')].filter((one) => one.textContent.includes('Are you there?')).length === 1 && document.querySelector('.ask-turn:last-child .ask-sources'));
  await page.ask('limit');
  await page.has('Question on hold.', '.ask-turn:last-child .ask-end');
  assert.equal(await page.run(() => document.querySelector('.ask-send').disabled), true);
  await page.click('#ask-input');
  await page.type('And now?');
  await page.press('Enter');
  assert.equal(await page.run(() => document.querySelector('#ask-input').value), 'And now?');
  assert.equal(await page.run(() => document.querySelector('.ask-problem')), null);
  await page.click('.ask-turn:last-child [data-action="ask-stop"]');
  await page.has('Cancelled.', '.ask-turn:last-child .ask-end');
  assert.equal(await page.run(() => document.querySelector('#ask-input').value), 'And now?');
  assert.equal(await page.run(() => document.querySelector('.ask-send').disabled), false);
});

test('a private item has a lock in place of the box, and its conversation goes', { skip: NO_BROWSER }, async (t) => {
  const { app, page } = await startPage(t);
  await page.openAsk();
  await page.ask('What should I quote?');
  await page.has('14 per cent', '.ask-conversation');
  await app.call('choices/private', { id: await app.idOf('Why small'), private: true });
  await page.has('Private. Counterphase won’t ask your agent to read it. An agent that has its own access can still do so.');
  assert.deepEqual(await page.run(() => [document.querySelector('#ask-input'), document.querySelector('.ask-conversation')]), [null, null]);
  assert.deepEqual(page.problems, []);
});

test('the bin empties the panel at once, “Undo” brings the conversation back, and left alone it is deleted', { skip: NO_BROWSER }, async (t) => {
  assert.equal(PRESS['ask-delete'], 'person');
  const { app, page } = await startPage(t);
  await page.openAsk();
  assert.equal(await page.run(() => document.querySelector('[data-action="ask-delete"]')), null, 'nothing to delete yet');
  await page.ask('What should I quote?');
  await page.has('14 per cent', '.ask-conversation');
  const bin = '.ask-head [data-action="ask-delete"][aria-label="Delete this conversation"]';
  await page.click(bin);
  await page.until(() => !document.querySelector('.ask-conversation') && document.querySelector('.ask-title')?.textContent.trim() === 'New conversation');
  await page.click('.toast [data-action="ask-restore"]');
  await page.has('14 per cent', '.ask-conversation');
  await page.click(bin);
  // Told to the server only when “Undo” is over.
  const kept = async () => (await app.call('ask/wait')).list.length;
  assert.equal(await kept(), 1);
  await page.until(() => !document.querySelector('.toast [data-action="ask-restore"]'), undefined, 15_000);
  await eventually(async () => (await kept()) === 0);
  assert.deepEqual(page.problems, []);
});

test('two windows have the same conversation, and only the one that asked moves', { skip: NO_BROWSER }, async (t) => {
  const { page, openWindow } = await startPage(t);
  const other = await openWindow();
  await page.openAsk();
  await page.ask('open the other one');
  await page.until(() => document.querySelector('.detail-title')?.textContent.includes('A quieter'));
  await other.press('a');
  await other.has('It is open.', '.ask-conversation');
  assert.match(await other.textOf('.detail-title'), /Why small/);
  await other.ask('which one');
  await page.has('Which one?', '.ask-card.is-waiting');
  await page.click('.ask-choice');
  await other.until(() => !document.querySelector('.ask-card.is-waiting'));
  await other.has('This one.', '.ask-turn:last-child');
  await other.has('A quieter kind of train', '.ask-turn:last-child .ask-sources');
  assert.deepEqual([page.problems, other.problems], [[], []]);
});

test('on a phone: one bar finds and asks, and the sheet can close while the agent works', { skip: NO_BROWSER }, async (t) => {
  const { page } = await startPage(t, { path: '/', title: '', width: 390, height: 844 });
  await page.until(() => document.querySelector('#app').dataset.place === 'brief' && document.querySelector('[data-action="open-find"][aria-label="Find or ask"]'));
  await page.click('[data-action="open-find"][aria-label="Find or ask"]');
  await page.until(() => document.activeElement.id === 'find-input');
  await page.type('What should I quote from the museums?');
  await page.until(() => document.querySelector('[data-act="ask-draft"][aria-selected="true"]'));
  assert.match(await page.textOf('[data-act="ask-draft"]'), /↵ asks now · (⇧|Shift\+)↵ only fills the box/);
  // Return asks it at once.
  await page.press('Enter');
  await page.has('You asked: What should I quote', '.ask-conversation');
  assert.equal(await page.run(() => document.querySelector('#ask-input').value), '');
  await page.until(() => !document.querySelector('.ask-progress'));
  const [height, bottom] = await page.run(() => [document.querySelector('.panel').getBoundingClientRect().height, document.querySelector('.ask-box').getBoundingClientRect().bottom]);
  assert.ok(height > 844 / 2 && bottom < 844, `${height} high, and the box ends at ${bottom}`);
  await page.ask('slow please');
  await page.click('.panel-head [aria-label^="Close"]');
  await page.click('[data-part="tabs"] [data-action="toggle-panel"]');
  await page.press('End');
  assert.equal(await page.run(() => document.activeElement.querySelector('b')?.textContent), 'Ask');
  assert.match(await page.run(() => document.activeElement.textContent), /Your agent is working/);
  await page.press('Enter');
  await page.until(() => document.querySelector('.ask-progress'));
  await page.click('[data-action="ask-grow"]');
  await page.until(() => document.querySelector('#app').dataset.ask === 'wide');
  await page.press('Tab');
  assert.ok(await page.run(() => document.activeElement.closest('.panel')));
  assert.ok(await page.run(() => document.querySelector('[data-part="tabs"]').inert));
  await page.press('Escape');
  await page.until(() => document.querySelector('#app').dataset.ask === 'normal');
  await page.click('[data-action="ask-stop"]');
  await page.has('Stopped.', '.ask-end');
  assert.equal(await page.run(() => document.documentElement.scrollWidth), 390);
  assert.deepEqual(page.problems, []);
});

test('find or ask: Shift with Return only fills the box, and an empty bar opens Ask', { skip: NO_BROWSER }, async (t) => {
  const { app, page } = await startPage(t, { path: '/', title: '' });
  const bar = async () => {
    await page.until(() => !document.querySelector('.find-card') && document.querySelector('[data-action="open-find"][aria-label="Find or ask"]'));
    await page.click('[data-action="open-find"][aria-label="Find or ask"]');
    await page.until(() => document.activeElement.id === 'find-input');
  };
  const closed = () => page.until(() => !document.querySelector('.find-card') && document.querySelector('#ask-input')?.getClientRects().length);
  await bar();
  await page.type('What should I quote from the museums?');
  await page.until(() => document.querySelector('[data-act="ask-draft"][aria-selected="true"]'));
  await page.press('Enter', { shift: true });
  await closed();
  await page.until(() => document.querySelector('#ask-input')?.value === 'What should I quote from the museums?');
  assert.equal(await page.run(() => document.querySelector('.ask-turn')), null);

  // Only spaces: Ask opens and nothing is asked.
  await bar();
  await page.type('   ');
  await page.until(() => document.querySelector('[data-act="ask-blank"][aria-selected="true"]'));
  await page.press('Enter');
  await closed();
  assert.equal((await app.call('ask/wait')).list.length, 0);
  assert.deepEqual(page.problems, []);
});

test('a mail: the agent writes in the reply itself, sees what is there, and Undo brings that back', { skip: NO_BROWSER }, async (t) => {
  const { app, page } = await startPage(t, { path: '/mail', title: '' });
  const mailId = await app.idOf('Kitchen plans');
  await page.click(`button[data-action="select-item"][data-id="${mailId}"]`);
  await page.openAsk();
  await page.ask('answer this');
  await page.until(() => document.querySelector('.context-editor #draft-text'));
  await page.until(() => document.querySelector('#draft-text')?.value === 'Dear Tomas,\n\nVersion 3 is right.');
  await page.has('Wrote in your reply');
  await page.click('#draft-text');
  await page.run(() => { const field = document.querySelector('#draft-text'); field.setSelectionRange(field.value.length, field.value.length); });
  await page.type(' Thanks!');
  await page.ask('shorter');
  await page.has('Keep mine', '.agent-card');
  assert.match(await page.run(() => document.querySelector('#draft-text').value), /Version 3 is right\. Thanks!$/);
  await page.click('.agent-card [data-do="no"]');
  assert.match(await page.run(() => document.querySelector('#draft-text').value), /Version 3 is right\. Thanks!$/);
  await page.ask('shorter');
  await page.has('Keep mine', '.agent-card');
  await page.click('.agent-card [data-do="yes"]');
  await page.until(() => document.querySelector('#draft-text')?.value === 'Version 3, thanks!');
  await page.click('.toast button');
  await page.until(() => document.querySelector('#draft-text')?.value.endsWith('Version 3 is right. Thanks!'));
  assert.equal(app.smtp.accepted.length, 0);
  assert.deepEqual(page.problems, []);
});

test('core tabs and More fit at 320px, and expanded Ask leaves room for Settings and Agenda', { skip: NO_BROWSER, timeout: 90_000 }, async (t) => {
  const { page } = await startPage(t, { path: '/feed', title: '', width: 320, height: 720 });
  const more = '[data-menu="phone-places"]';
  await page.until(() => document.querySelector('[data-part="tabs"] [data-action="nav"]'));
  assert.ok(await page.run(() => {
    const tabs = document.querySelector('[data-part="tabs"] .tab');
    return tabs.scrollWidth <= tabs.clientWidth && document.documentElement.scrollWidth <= innerWidth;
  }));
  const primary = await page.run(() => [...document.querySelectorAll('[data-part="tabs"] [data-action="nav"]')].map(({ textContent }) => textContent));
  assert.deepEqual(primary, ['Brief', 'Feed', 'Mail', 'Agenda']);
  await page.run((selector) => document.querySelector(selector).focus(), more);
  await page.press('Enter');
  const labels = await page.run(() => [...document.querySelectorAll('[role="menu"] button[data-index]')].map(({ textContent }) => textContent.trim()));
  for (const label of ['Settings', 'Library', 'Archive']) assert.ok(labels.includes(label), label);
  for (const label of [...primary, 'Calendar', 'Ask', 'Projects']) assert.ok(!labels.includes(label), label);
  await page.press('Escape');
  await page.until(() => document.activeElement.dataset.menu === 'phone-places');
  await page.run(() => document.querySelector('[data-part="tabs"] [data-section="event"]').focus());
  await page.press('Enter');
  await page.until(() => document.querySelector('.cal') && document.querySelector('[data-part="tabs"] [data-section="event"][aria-current="page"]'));
  await page.click(more);
  await page.press('Home');
  await page.until(() => document.activeElement.textContent.trim() === 'Settings');
  await page.press('Enter');
  await page.until(() => document.querySelector('.settings-body'));
  await page.click(more);
  await page.until(() => document.activeElement.textContent.trim() === 'Settings' && document.activeElement.getAttribute('aria-checked') === 'true');
  await page.press('Escape');
  await page.resize(1024, 800);
  await page.click('.settings-sections [data-action="open-section"][data-id="general"]');
  await openPanelTab(page, 'ask');
  await page.click('[data-action="ask-grow"]');
  await page.until(() => document.querySelector('#app').dataset.ask === 'wide');
  assert.ok(await page.run(() => document.querySelector('.settings-body > div').clientWidth > 250));
  assert.ok(await page.run(() => document.querySelector('#ask-input').clientWidth > 300));
  assert.ok(await page.run(() => document.querySelector('[data-part="reader"]').inert));
  await page.click('[data-action="ask-return"]');
  // Back from the wide Ask, the focus returns to what opens the panel: its rail tab, or the top-bar Panel button.
  await page.until(() => document.activeElement.matches(':is(.panel-rail, .rail) [data-tab="ask"], .hd .panel-toggle'));
  await page.click('[data-part="menu"] [data-section="event"]');
  await page.until(() => document.querySelector('.cal'));
  await openPanelTab(page, 'ask');
  await page.click('[data-action="ask-grow"]');
  await page.until(() => document.querySelector('.cal-pick'));
  await page.click('.cal-pick');
  await page.run(() => [...document.querySelectorAll('.pop button')].find((one) => one.querySelector('b').textContent === 'Week').click());
  await page.until(() => document.querySelector('.cal-week'));
  assert.ok(await page.run(() => {
    const head = document.querySelector('.cal-head');
    return head.scrollWidth <= head.clientWidth;
  }));
});

test('drag a different message into Ask and draft without moving the reader', {skip:NO_BROWSER}, async t => {
  const {app,page} = await startPage(t,{path:'/mail',title:''});
  const id = await app.idOf('Kitchen plans');
  await page.until(() => document.querySelectorAll('article[data-id][draggable=true]').length > 1);
  const other = await page.run(id => [...document.querySelectorAll('article[data-id][draggable=true]')].find(el => el.dataset.id !== id).dataset.id,id);
  await page.click(`button[data-action="select-item"][data-id="${other}"]`);
  await openPanelTab(page, 'ask'); await page.until(() => document.querySelector('#ask-input'));
  const before = await page.run(() => location.href);
  const {dragPointer} = await import('./drag-pointer.mjs');
  await dragPointer(page,`article[draggable=true][data-id="${id}"]`,'.ask-foot');
  await page.until(() => document.querySelector('.ask-foot [data-action=context-open]'));
  await page.ask('answer this');
  await page.until(() => document.querySelector('.context-editor #draft-text')?.value.includes('Dear Tomas'));
  assert.equal(await page.run(() => location.href),before);
  assert.equal(await page.run(() => document.querySelectorAll('#draft-text').length),1);
  assert.equal(app.smtp.accepted.length,0);
  assert.deepEqual(page.problems,[]);
});

test('Obsidian shortcut previews the exact summary and waits for a person before writing', {skip:NO_BROWSER}, async t => {
  const fs = await import('node:fs/promises');
  const {tempDir} = await import('./server-mail-helpers.mjs');
  const {createKnowledgeModule} = await import('../server/modules/knowledge/index.mjs');
  const vault = await tempDir(t);
  await fs.mkdir(vault+'/.obsidian');
  const {page} = await startPage(t, {
    modules:[createKnowledgeModule()],
    setup:app => app.call('knowledge/folder',{folder:vault}),
  });
  await page.openAsk();
  await page.click('.ask-foot [data-kind="notes"]');
  await page.until(() => document.querySelector('#ask-input')?.value.startsWith('Read the attached source.'));
  assert.deepEqual(await fs.readdir(vault),['.obsidian']);
  await page.click('.ask-send');
  const summary = '.ask-review textarea[name="summary"]';
  await page.until((selector) => document.querySelector(selector)?.value === 'Evening openings helped small museums. <b>Source</b>', summary);
  assert.equal(await page.run((selector) => document.querySelector(selector).childElementCount, summary), 0);
  assert.deepEqual(await fs.readdir(vault),['.obsidian']);
  await page.click('.ask-card button[form^="ask-review-"]');
  await page.has('Saved to Obsidian');
  assert.ok((await fs.readdir(vault)).some(name => name.endsWith('.md')));
  assert.deepEqual(page.problems,[]);
});

test('the model is chosen in the composer, only by the person, and each answer says which one wrote it', { skip: NO_BROWSER }, async (t) => {
  const credentials = fakeCredentials();
  await credentials.set('openai', 'sk-invented-for-this-test');
  const ai = {
    credentials, detect: async () => ({ clis: [{ id: 'claude', label: 'Claude Code', signedIn: true }], local: [] }),
    askCloud: async () => ({ text: JSON.stringify({ answer: 'From the other one.' }), tokens: [100, 10] }),
  };
  for (const isDark of [true, false]) {
    const { page } = await startPage(t, { ai, isDark });
    await page.openAsk();
    await page.ask('What is this about?');
    await page.has('Answered by Sonnet in Claude Code.');
    await page.has('Sonnet', '.ask-model');
    await page.click('.ask-model');
    await page.until(() => document.querySelector('.pop .pop-head'));
    const menu = await page.textOf('.pop');
    for (const words of ['Claude Code', 'Fable', 'OpenAI', 'GPT-6.2 Sol', 'Default in Settings', 'Add a provider in Settings']) assert.ok(menu.includes(words), words);
    if (SHOTS) await page.picture(`${SHOTS}/ask-model-chooser-${isDark ? 'dark' : 'light'}.png`);
    await page.run(() => [...document.querySelectorAll('.pop button')].find((one) => one.textContent.includes('GPT-6.2 Sol')).click());
    await page.has('GPT-6.2 Sol', '.ask-model');
    await page.ask('And now?');
    await page.has('Answered by GPT-6.2 Sol in OpenAI.');
    await page.has('Answered by Sonnet in Claude Code.');
  }
  assert.equal(PRESS['ask-model'], 'person');
});
