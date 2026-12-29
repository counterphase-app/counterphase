import assert from 'node:assert/strict';
import test from 'node:test';
import { writeFile } from 'node:fs/promises';

import { NO_BROWSER } from './browser.mjs';
import { openNewPage, openNewServer } from './new-server-helpers.mjs';
import { openPanelTab, selectPanelMenuItem, showGlanceWidget } from './page-helpers.mjs';

const key = 'counterphase.web.view.v1';
const activeTab = () => document.querySelector('[role=tablist] [aria-selected="true"]')?.dataset.tab;
const widgets = () => [...document.querySelectorAll('.panel-body .widget')].map(({ dataset }) => dataset.widget);

test('Glance keyboard tablist keeps the focus when switching to Ask, and an empty Glance stays closed', { skip: NO_BROWSER, timeout: 60_000 }, async (t) => {
  const server = await openNewServer(t);
  // A new person's learning row is content too, and opens Glance on its own. Closed here, so that Glance is really empty.
  assert.equal((await server.person('/api/ai/learning/row', { closed: true })).status, 200);
  const opener = '.hd .panel-toggle, :is(.panel-rail, .rail) [data-tab="glance"]';
  const empty = await openNewPage(t, server, '/brief', { width: 1680, before: `
    if (!localStorage.getItem('${key}')) localStorage.setItem('${key}', '{"panel":{"isOpen":true,"order":[]}}');
  ` });
  assert.equal(await empty.run(activeTab), undefined, 'the old open preference is ignored');
  await empty.click(opener);
  assert.deepEqual(await empty.run(widgets), []);
  assert.equal(await empty.run(activeTab), undefined, 'an empty Glance stays closed');

  const page = await openNewPage(t, server, '/brief', { width: 1680, before: `
    if (!localStorage.getItem('${key}')) localStorage.setItem('${key}', '{"localGlance":{"order":["month"],"folded":[]}}');
  ` });
  await openPanelTab(page, 'glance');
  await page.until(() => document.querySelector('.route-design-glance .mc'));
  await page.click('#panel-tab-glance');
  await page.until(() => document.activeElement.id === 'panel-tab-glance');
  for (const [key, tab] of [['End', 'ask'], ['Home', 'glance'], ['ArrowLeft', 'ask'], ['ArrowRight', 'glance']]) {
    await page.press(key);
    assert.equal(await page.run(activeTab), tab);
    assert.equal(await page.run(() => document.activeElement.dataset.tab), tab);
  }

  await showGlanceWidget(page, 'Quick note');
  await page.until(() => document.querySelector('#quick-note'));
  await page.reload();
  await page.until(() => document.querySelector('#quick-note'));
  assert.deepEqual(await page.run(widgets), ['month', 'note']);
  await page.click('[data-widget="note"] [data-action="fold-widget"]');
  await page.until(() => document.querySelector('#quick-note') === null);
  await page.click('[data-widget="note"] [data-action="fold-widget"]');
  await page.until(() => document.querySelector('#quick-note'));
  await page.click('[data-action="edit-glance"]');
  await page.click('[data-widget="note"] [data-menu="widget"]');
  await selectPanelMenuItem(page, 'Small');
  await page.until(() => document.querySelector('[data-widget="note"].s'));
  await page.click('[data-action="edit-glance"]');
  await page.reload();
  await page.until(() => document.querySelector('[data-widget="note"].s #quick-note'));

  for (const width of [1680, 1180, 861, 860, 390, 320]) {
    await page.resize(width, 800);
    if (!await page.run(activeTab)) await openPanelTab(page, 'glance');
    const layout = await page.run(() => ({
      sizes: [...document.querySelectorAll('.ah, .ah .seg, .panel-body')].map((el) => [el.clientWidth, el.scrollWidth]),
      tabs: [...document.querySelectorAll('.ah [role=tab]')].map((el) => [el.getBoundingClientRect().height, el.getBoundingClientRect().right <= innerWidth]),
    }));
    assert.equal(layout.tabs.length, 3);
    assert.equal(await page.run(() => document.querySelector('#panel-tab-summary')), null);
    assert.ok(layout.sizes.every(([client, scroll]) => client >= scroll), JSON.stringify({ width, layout }));
    assert.ok(layout.tabs.every(([height, inside]) => height >= 34 && inside), JSON.stringify({ width, layout }));
  }
  const { x, y } = await page.run(() => {
    const target = document.querySelector('#panel-tab-ask').getBoundingClientRect();
    return { x: target.x + target.width / 2, y: target.y + target.height / 2 };
  });
  await page.call('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  await page.call('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.until(() => document.querySelector('#panel-tab-ask[aria-selected="true"]'));
  await page.reload();
  await page.until(() => document.querySelector('#panel-tab-ask[aria-selected="true"]'));
  await page.click('.panel [data-action="toggle-panel"]');
  await page.reload();
  assert.equal(await page.run(activeTab), undefined);
  assert.deepEqual(page.problems, []);
});

test('Glance keeps the body of a quick note after reopening the Brief', { skip: NO_BROWSER }, async (t) => {
  const server = await openNewServer(t);
  const page = await openNewPage(t, server, '/brief', {
    width: 1280, before: `if (!localStorage.getItem('${key}')) localStorage.setItem('${key}', '{"localGlance":{"order":["note"],"folded":[]}}');`,
  });
  await openPanelTab(page, 'glance');
  await page.click('#quick-note');
  await page.call('Input.insertText', { text: 'Call the workshop\nAsk about the blue paint' });
  const canLeave = () => window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  assert.equal(await page.run(canLeave), false, 'unsubmitted notes warn before leaving');
  await page.click('#quick-note-form button[type="submit"]');
  await page.until(() => document.querySelector('.quick-note-text')?.textContent === 'Call the workshop\nAsk about the blue paint'
    && document.querySelector('#quick-note')?.value === '');
  // The note row renders optimistically. Wait for the server write before navigating away.
  await page.until(canLeave);
  const saved = (await server.person('/api/items')).body.items.find(item => item.title === 'Call the workshop');
  assert.match(saved?.body || '', /Ask about the blue paint/);
  await page.reload();
  await page.until(() => document.querySelector('.quick-note-text')?.textContent.includes('blue paint'));
  assert.deepEqual(page.problems, []);
});

test('quick notes open in place, and copy with the button and with the keyboard', { skip: NO_BROWSER }, async (t) => {
  const server = await openNewServer(t);
  const page = await openNewPage(t, server, '/brief', {
    width: 1440, isDark: true, before: `
      if (!localStorage.getItem('${key}')) localStorage.setItem('${key}', '{"localGlance":{"order":["note"],"folded":[]}}');
      localStorage.setItem('counterphase.web.theme.v1', '"black"');
      window.copied = [];
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text) => {
        if (window.refuses) throw new Error('refused');
        window.copied.push(text);
      } } });
      document.addEventListener('copy', () => window.copied.push('field: ' + document.activeElement.value));
    `,
  });
  await openPanelTab(page, 'glance');
  const long = 'Paint for the workshop\n- two tins of blue\n- one tin of white\n- brushes, and ask whether the old rollers can still be cleaned';
  const notes = ['The first one', 'Return the ladder to Noor', 'Train to Leiden leaves from platform 4b', 'Birthday idea for Sam: the book about bridges', long, 'Door code for the shed is on the blue card'];
  for (const [at, text] of notes.entries()) {
    await page.click('#quick-note');
    await page.type(text);
    await page.click('#quick-note-form button[type="submit"]');
    await page.until((text) => document.querySelector('.quick-note-text')?.textContent === text, text);
    await page.until(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
    assert.equal(await page.run(() => document.querySelectorAll('.quick-note-row').length), Math.min(at + 1, 5), 'the five newest');
  }
  const second = '.quick-note-row:nth-child(2)';
  const boxes = () => page.run(() => [...document.querySelectorAll('.quick-note-row, #quick-note-form')].map((one) => [one.offsetTop, one.offsetHeight]));
  const before = await boxes();
  assert.ok(before.slice(1).every(([, height]) => height <= 80), 'two lines at most');
  // One that fits says nothing more when it opens, and nothing moves.
  await page.click('.quick-note-row:nth-child(1) .quick-note-press');
  await page.until(() => document.querySelector('.quick-note-row.is-open'));
  assert.deepEqual(await boxes(), before);
  await page.press('Enter');
  await page.until(() => !document.querySelector('.quick-note-row.is-open'));

  await page.run((css) => document.querySelector(css + ' .quick-note-press').focus(), second);
  await page.press('Enter');
  await page.until((css) => document.querySelector(css + '.is-open .quick-note-press[aria-expanded="true"]'), second);
  const opened = await page.run((css) => {
    const text = document.querySelector(css + ' .quick-note-text');
    const { x, y } = text.getBoundingClientRect();
    return [text.textContent, text.scrollHeight <= text.clientHeight + 1, document.elementFromPoint(x + 5, y + 5) === text];
  }, second);
  assert.deepEqual(opened, [long, true, true], 'whole, once, and selectable');

  await page.press('c', { meta: true });
  await page.until((css) => document.querySelector(css + '.is-copied') && document.querySelector('.quick-note-list [role="status"]').textContent === 'Copied', second);
  assert.deepEqual(await page.run(() => window.copied), [long]);
  if (process.env.QUICK_NOTE_CAPTURE) {
    const { data } = await page.call('Page.captureScreenshot', { format: 'png' });
    await writeFile(process.env.QUICK_NOTE_CAPTURE, Buffer.from(data, 'base64'));
  }
  await page.until(() => !document.querySelector('.is-copied') && !document.querySelector('.quick-note-list [role="status"]').textContent);
  // Text the person selected is copied by the browser itself.
  await page.run((css) => window.getSelection().selectAllChildren(document.querySelector(css + ' .quick-note-text')), second);
  await page.press('c', { meta: true });
  assert.equal(await page.run(() => Boolean(document.querySelector('.is-copied'))), false);
  await page.run(() => { window.getSelection().removeAllRanges(); window.copied = []; window.refuses = true; });
  await page.click(second + ' [data-action="copy-quick-note"]');
  await page.until(() => document.querySelector('.is-copied'));
  assert.deepEqual(await page.run(() => window.copied), [`field: ${long}`], 'the older way, when the clipboard is refused');

  await page.click(second + ' [data-action="delete-note"]');
  await page.until(() => ![...document.querySelectorAll('.quick-note-text')].some((one) => one.textContent.startsWith('Paint')));
  await page.click('.toast-undo');
  await page.until(() => [...document.querySelectorAll('.quick-note-text')].some((one) => one.textContent.startsWith('Paint')));
  await page.click('.quick-note-all');
  await page.until(() => document.querySelectorAll('[data-library-list="own-notes"] > *').length === 6);
  assert.deepEqual(page.problems, []);
});

test('Glance captures on the synthetic server at desktop and phone widths', { skip: NO_BROWSER || !process.env.BRIEF_CAPTURE_DIR }, async (t) => {
  const server = await openNewServer(t);
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    for (const isDark of [false, true]) {
      const page = await openNewPage(t, server, '/brief', { width, height, isDark, before: `
        localStorage.setItem('${key}', '{"localGlance":{"order":["month","note"],"folded":[]},"panelVisibility":{"desktop":true,"phone":true}}');
        localStorage.setItem('counterphase.web.theme.v1', '${JSON.stringify(isDark ? 'black' : 'light')}');
      ` });
      await page.until(() => document.querySelector('.route-design-glance .mc') && document.querySelector('#quick-note'));
      const { data } = await page.call('Page.captureScreenshot', { format: 'png' });
      await writeFile(`${process.env.BRIEF_CAPTURE_DIR}/glance-${width}-${isDark ? 'dark' : 'light'}.png`, Buffer.from(data, 'base64'));
    }
  }
});
