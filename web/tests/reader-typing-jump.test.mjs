import assert from 'node:assert/strict';
import test from 'node:test';

import ask from '../server/modules/ask/index.mjs';
import { handleKeydown, isTypingTarget } from '../src/frame/keyboard.js';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { aiStandIn, startMailPage } from './mail-page-helpers.mjs';

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

test('keyboard shortcuts stay off while typing in fields, contenteditable descendants, and IME composition', () => {
  let called = 0;
  const store = {
    peek: () => ({}),
    getState: () => ({ section: 'mail', place: { id: 'mail' }, shortcuts: {}, selectedItem: { id: 'm1' }, server: { ask: {} } }),
    toggleDone: () => { called += 1; },
  };
  const textarea = { tagName: 'TEXTAREA' };
  const nestedEditable = { tagName: 'SPAN', isContentEditable: false, closest: (sel) => sel.includes('contenteditable') };
  assert.equal(isTypingTarget(textarea), true);
  assert.equal(isTypingTarget(nestedEditable), true);
  assert.equal(handleKeydown({ key: 'e', target: textarea }, store), false);
  assert.equal(handleKeydown({ key: 'e', target: nestedEditable }, store), false);
  assert.equal(handleKeydown({ key: 'e', isComposing: true, target: { tagName: 'DIV' } }, store), false);
  assert.equal(handleKeydown({ key: 'e', keyCode: 229, target: { tagName: 'DIV' } }, store), false);
  assert.equal(called, 0);
});

test('typing 20 characters in the Ask bar under a scrolled long mail never moves scrollTop, triggers no reader render, and sends no model request', { skip: NO_BROWSER, timeout: 60_000 }, async (t) => {
  const longBody = Array.from({ length: 30 }, (_, i) =>
    `Paragraph ${i + 1}: The harbour committee reviewed the winter timber schedule, bridge lamps, and quay repair notes for Thursday afternoon. Please check the measurements carefully before we reply to the contractor.`,
  ).join('\n\n');

  const aiPrompts = [];
  const app = await startMailPage({
    home: [{
      from: 'Harbour Dispatch <noreply@harbour.example>',
      subject: 'Long harbour committee report',
      ago: 1,
      text: longBody,
      headers: { 'List-Id': '<harbour.example>', 'List-Unsubscribe': '<https://harbour.example/off>' },
    }],
    withOffice: false,
    modules: [ask, aiStandIn(({ prompt, systemPrompt }) => {
      aiPrompts.push(`${systemPrompt || ''}\n${prompt || ''}`);
      const { mails = [] } = JSON.parse(prompt);
      return {
        tokens: [50, 40],
        text: JSON.stringify({
          items: mails.map(({ n }) => ({
            n,
            group: 'good',
            line: 'Committee report on timber schedule and bridge lamps.',
            asks: ['What needs to be checked before Thursday?', 'Which repairs are scheduled first?'],
          })),
        }),
      };
    })],
  });
  t.after(() => app.close());
  await app.call('layout/change', { askBarOpen: true });

  const browser = await openBrowser({ flags: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
  t.after(() => browser.close());
  const page = await browser.page(`${app.origin}/mail`, {
    width: 1440,
    height: 820,
    before: `sessionStorage.setItem('counterphase.web.server.token.v1', '${app.token}'); localStorage.setItem('counterphase.web.look.v1', JSON.stringify({ width: 'wide' }));`,
  });
  try {
    await page.until(() => document.querySelector('[data-action="select-item"]'));
    await page.click('[data-action="select-item"]');
    await page.until(() => document.querySelector('#reader-ask-form textarea') && document.querySelector('.detail-col .tx'));
    await page.until(() => document.querySelectorAll('.ask-ideas .qs').length === 2, undefined, 10_000).catch(() => {});

    const startScroll = 420;
    await page.run((top) => {
      const col = document.querySelector('.detail-col');
      col.scrollTop = top;
      window.__readerMutations = 0;
      window.__askRequests = [];
      const origFetch = window.fetch;
      window.fetch = (...args) => {
        const url = String(args[0]?.url || args[0]);
        if (url.includes('/api/ask') || url.includes('/api/ai/ask')) window.__askRequests.push(url);
        return origFetch(...args);
      };
      const tx = document.querySelector('.detail-col .tx');
      new MutationObserver(() => { window.__readerMutations += 1; }).observe(tx, { subtree: true, childList: true, characterData: true, attributes: true });
    }, startScroll);

    // Click to focus the Ask textarea: must not shift scrollTop!
    await page.click('#reader-ask-form textarea');
    await pause(40);
    const afterFocus = await page.run(() => Math.round(document.querySelector('.detail-col').scrollTop));
    assert.equal(afterFocus, startScroll, `clicking Ask field moved reader scrollTop (${startScroll} -> ${afterFocus})`);

    const promptsBefore = aiPrompts.length;
    const text = 'what is happening ok';
    assert.equal(text.length, 20);
    for (let i = 0; i < text.length; i += 1) {
      await page.press(text[i]);
      await pause(20);
      const snap = await page.run(() => ({
        scrollTop: Math.round(document.querySelector('.detail-col').scrollTop),
        mutations: window.__readerMutations,
        value: document.querySelector('#reader-ask-form textarea').value,
      }));
      assert.equal(snap.scrollTop, startScroll, `keystroke ${i + 1} ("${text[i]}") moved scrollTop to ${snap.scrollTop}`);
      assert.equal(snap.mutations, 0, `keystroke ${i + 1} re-rendered reader text`);
      assert.equal(snap.value.length, i + 1);
    }

    // Adding or removing chips / changing dock height must also leave reading position unchanged.
    await page.run(() => {
      const chips = document.querySelector('.ask-ideas');
      if (chips) chips.style.display = 'none';
    });
    await pause(40);
    const afterChipHide = await page.run(() => Math.round(document.querySelector('.detail-col').scrollTop));
    assert.equal(afterChipHide, startScroll, 'hiding chips row must not move reader scrollTop');

    await page.run(() => {
      const chips = document.querySelector('.ask-ideas');
      if (chips) chips.style.display = '';
    });
    await pause(40);
    const afterChipShow = await page.run(() => Math.round(document.querySelector('.detail-col').scrollTop));
    assert.equal(afterChipShow, startScroll, 'showing chips row must not move reader scrollTop');

    const askRequests = await page.run(() => window.__askRequests);
    assert.deepEqual(askRequests, [], 'typing in Ask bar must not send any ask/model requests');
    const typedPrompts = aiPrompts.slice(promptsBefore).filter((p) => p.includes('what is') || p.includes('happening'));
    assert.deepEqual(typedPrompts, [], 'nothing typed in the Ask bar may ever be sent to a model before submit');
  } finally {
    await page.close();
  }
});
