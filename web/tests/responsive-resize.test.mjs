import assert from 'node:assert/strict';
import test from 'node:test';

import { startAsk } from './ask-helpers.mjs';
import { NO_BROWSER } from './browser.mjs';
import { openNewPage, openNewServer } from './new-server-helpers.mjs';
import { openDemo, openPanelTab, openServerPage } from './page-helpers.mjs';
import { openPaperPages } from './server-reading-helpers.mjs';

const browser = { skip: NO_BROWSER, timeout: 60_000 };
const wide = { width: 1680, height: 900 };
const nav = (place) => `.hd [data-section="${place}"], .menu [data-section="${place}"]`;
const grip = (pane) => `.pane-handle[data-pane="${pane}"]`;
const closePanel = '.panel [data-action="toggle-panel"]';
const more = '.hd [data-menu="phone-places"], .menu [data-menu="phone-places"]';
const outer = 'html, body';
const shown = (page, selector) => page.run((css) => Boolean(document.querySelector(css)?.checkVisibility({ visibilityProperty: true })), selector);
const widthOf = (page, selector) => page.run((css) => Math.round(document.querySelector(css).getBoundingClientRect().width), selector);
const columns = (page, selector) => page.run((css) => getComputedStyle(document.querySelector(css)).gridTemplateColumns.split(' ').length, selector);
const value = (page, selector) => page.run((css) => document.querySelector(css)?.value, selector);
const panel = (page) => page.run(() => document.querySelector('.app-root').dataset.panel);

async function fits(page, panes) {
  const geometry = await page.run((css) => ({
    viewport: [innerWidth, innerHeight],
    panes: [...document.querySelectorAll(css)].map((el) => [el.className || el.tagName, el.clientWidth, el.scrollWidth]),
  }), `${outer}, ${panes}`);
  for (const [name, width, scroll] of geometry.panes) {
    assert.ok(width > 0 && scroll <= width + 1, `${geometry.viewport.join('×')} CSS px: ${name} client=${width}, scroll=${scroll}`);
  }
}

async function resize(page, width, height) {
  // Keep desktop mode even below the phone CSS breakpoint, as with a resized desktop window.
  await page.resize(width, height, false);
  assert.deepEqual(await page.run(() => [innerWidth, innerHeight]), [width, height]);
}

async function reachable(page, selector) {
  const hit = await page.run((css) => {
    const el = document.querySelector(css);
    if (!el || el.closest('[inert]') || !el.checkVisibility({ visibilityProperty: true })) return 'missing, hidden or inert';
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const box = el.getBoundingClientRect();
    if (box.left < -1 || box.right > innerWidth + 1 || box.top < -1 || box.bottom > innerHeight + 1) return JSON.stringify(box.toJSON());
    const target = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return el.contains(target) ? '' : `covered by ${target?.outerHTML.slice(0, 180)}`;
  }, selector);
  assert.equal(hit, '', `${await page.run(() => [innerWidth, innerHeight].join('×'))} CSS px: ${selector} is reachable`);
}

async function click(page, selector) {
  await reachable(page, selector);
  await page.click(selector);
}

async function moreMenuItem(page, label) {
  await click(page, more);
  await page.until((text) => [...document.querySelectorAll('.pop button, [role="menu"] button')].some((entry) => entry.textContent.trim().startsWith(text)), label);
  await page.run((text) => {
    const item = [...document.querySelectorAll('.pop button, [role="menu"] button')].find((entry) => entry.textContent.trim().startsWith(text));
    if (!item) throw new Error(`More menu missing ${text}`);
    item.click();
  }, label);
}

async function setPane(page, pane, key) {
  await page.run((css) => document.querySelector(css).focus(), grip(pane));
  await page.press(key);
}

test('Brief reflows from its available space and keeps the find control reachable', browser, async (t) => {
  const demo = await openDemo(t);
  const page = await demo.page('/brief', wide);
  for (const [width, height] of [[2560, 1440], [1920, 1080], [1401, 600], [1400, 600], [1180, 480], [1179, 480],
    [861, 400], [860, 400], [768, 600], [680, 400], [390, 844], [320, 360], [1680, 900]]) {
    await resize(page, width, height);
    // The day beside the reading from 680 px of its own space (`@container brief`), under it when there is less.
    const brief = await page.run(() => {
      const reading = document.querySelector('.brief .brief-reading');
      const root = document.querySelector('.brief');
      const style = getComputedStyle(root);
      return reading && {
        content: root.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
        parts: reading.children.length, width: reading.getBoundingClientRect().width,
        columns: getComputedStyle(reading).gridTemplateColumns.split(' ').length,
      };
    });
    assert.ok(brief?.content > 0, 'Brief has overview content');
    assert.equal(brief.columns, brief.parts > 1 && brief.content >= 680 ? 2 : 1, `Brief has ${brief.content} CSS px at viewport ${width}`);
    assert.ok(brief.width >= brief.content - 1, 'the overview uses the available width');
    assert.equal(await shown(page, '.tabs'), width <= 760);
    await reachable(page, more);
    await fits(page, '.feed-col');
    await reachable(page, '.menu .nav-find');
  }
  assert.deepEqual(page.problems, []);
});

test('Mail keeps an unsent reply and saved pane widths across Glance and phone layouts', browser, async (t) => {
  const mail = await startAsk(t, { withOffice: false });
  const page = await openServerPage(t, mail, '/', wide);
  await click(page, nav('mail'));
  const id = await mail.idOf('Friday’s book stall');
  assert.ok(id, 'fixture mail exists');
  const row = `.feed-col [data-action="select-item"][data-id="${id}"]`;
  await click(page, row);
  await page.until(() => document.querySelector('[data-action="mail-answer"]'));
  const title = await page.run(() => document.querySelector('.detail-title').textContent);
  await click(page, '[data-action="mail-answer"]');
  await page.until(() => document.activeElement.id === 'draft-text');
  const reply = 'I can cover the second shift at the book stall.';
  await page.type(reply);
  await page.until(() => document.querySelector('.compose-save')?.textContent === 'Saved as a draft');

  await openPanelTab(page, 'glance');
  await setPane(page, 'list', 'ArrowRight');
  await setPane(page, 'panel', 'End');
  const panes = ['.feed-col', '.panel'];
  const saved = await Promise.all(panes.map((css) => widthOf(page, css)));
  assert.ok(saved[1] >= 580 && saved[1] <= Math.round(wide.width * 0.45), `max panel width ${saved[1]}`);
  for (const [width, height] of [[1401, 570], [1400, 570], [1180, 480], [1179, 480],
    [761, 430], [760, 430], [390, 420], [1680, 900]]) {
    await resize(page, width, height);
    assert.equal(await panel(page), width >= 1180 ? 'open' : 'closed');
    assert.equal(await shown(page, grip('list')), width > 760);
    assert.equal(await shown(page, grip('panel')), width >= 1180);
    if (width === 1180) assert.ok(await widthOf(page, '.panel') < saved[1]);
    if (width > 760) {
      const trackWidth = await page.run(() => {
        const el = document.querySelector('.detail-col:not(.link-pane)');
        const style = getComputedStyle(el);
        return Math.round(el.getBoundingClientRect().width + parseFloat(style.marginLeft) + parseFloat(style.marginRight));
      });
      assert.ok(trackWidth >= 320, `at ${width}x${height} detail track=${trackWidth}`);
    }
    await fits(page, width <= 760 ? '.detail-col:not(.link-pane)' : '.detail-col:not(.link-pane), .feed-col');
    assert.equal(await page.run(() => document.querySelector('.detail-title')?.textContent), title);
    assert.equal(await value(page, '#draft-text'), reply);
    await reachable(page, '[data-action="draft-send"]');
  }
  assert.deepEqual(await Promise.all(panes.map((css) => widthOf(page, css))), saved);
  await resize(page, 900, 460);
  await openPanelTab(page, 'glance');
  assert.equal(await shown(page, grip('list')), false);
  assert.equal(await shown(page, '.feed-col'), false);
  await fits(page, '.detail-col:not(.link-pane), .panel-body');
  await click(page, closePanel);
  assert.equal(await value(page, '#draft-text'), reply);
  assert.equal(mail.smtp.connections, 0);
  assert.deepEqual(page.problems, []);
});

test('Feed Focus keeps the reading position and enlarged text through desktop resizing', browser, async (t) => {
  const paragraph = (n) => `<p>Stop ${n + 1}. ${'The ferry leaves at seven and nobody on the quay is in a hurry. '.repeat(5)}</p>`;
  const story = '<article><h1>About the ferry</h1>' + Array.from({ length: 32 }, (_, n) => paragraph(n)).join('') + '</article>';
  const paper = await openPaperPages(t, {
    entries: [{ id: 'ferry', title: 'About the ferry' }],
    pages: { 'https://paper.example/ferry': { headers: { 'content-type': 'text/html' }, body: story } },
  });
  const page = await paper.page('/feed', wide);
  await click(page, '.feed-col [data-action="select-item"]');
  await page.until(() => document.querySelector('.detail-col .article-text.is-whole, .detail-col .prose.is-whole'));
  await page.press('f');
  await page.until(() => document.querySelector('.focus .prose.is-whole'));
  const font = () => parseFloat(getComputedStyle(document.querySelector('.focus .prose p')).fontSize);
  const original = await page.run(font);
  await click(page, '.focus [data-action="open-text-look"]');
  await page.run(() => {
    const slider = document.querySelector('.focus-pop [data-size]');
    slider.value = '22';
    slider.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.press('Escape');
  const larger = await page.run(font);
  assert.ok(larger > original);

  const anchor = () => {
    const scroller = document.querySelector('.focus-scroll');
    const top = scroller.getBoundingClientRect().top;
    return [...scroller.querySelectorAll('.prose p')].findIndex((p) => p.getBoundingClientRect().bottom > top);
  };
  await page.run(() => document.querySelectorAll('.focus .prose p')[9].scrollIntoView({ block: 'start' }));
  const before = await page.run(anchor);
  assert.ok(before >= 8 && before <= 9, `reading starts at paragraph ${before}`);
  const positions = [];
  // 768×432 is the CSS viewport equivalent of 1536×864 at 200% desktop zoom.
  for (const [width, height] of [[1179, 500], [861, 440], [860, 440], [768, 432], [390, 420], [1680, 900]]) {
    await resize(page, width, height);
    assert.equal(await page.run(font), larger);
    assert.equal(await page.run(() => document.querySelector('.focus h1').textContent), 'About the ferry');
    positions.push([width, await page.run(anchor)]);
    await fits(page, '.focus-scroll');
    await reachable(page, '[data-action="leave-focus"]');
  }
  // A scroll during reflow takes priority over the passage held before resizing.
  const newPassage = 18;
  await page.run((index) => {
    window.addEventListener('resize', () => {
      document.querySelectorAll('.focus .prose p')[index].scrollIntoView({ block: 'start' });
    }, { capture: true, once: true });
  }, newPassage);
  await resize(page, 390, 420);
  assert.ok(Math.abs(await page.run(anchor) - newPassage) <= 1, 'Focus follows the scroll made during reflow');
  await click(page, '[data-action="leave-focus"]');
  assert.equal(await page.run(() => document.querySelector('.ahd h1, .detail-title').textContent), 'About the ferry');
  // The reading-only fixture omits AI.
  assert.deepEqual(page.problems.filter((problem) => !/status of 404 .*\/api\/ai\/front-page$/.test(problem)), []);
  assert.deepEqual(positions.filter(([, position]) => Math.abs(position - before) > 1), [],
    `First visible paragraph started at index ${before}; outliers are [CSS width, paragraph index]`);
});

test('Settings and Ask keep typed text when switching between side panel and phone overlay', browser, async (t) => {
  const server = await startAsk(t, { withOffice: false });
  const page = await openServerPage(t, server, '/', wide);
  await moreMenuItem(page, 'Settings');
  await click(page, '#settings-search');
  await page.type('appearance');
  await openPanelTab(page, 'ask');
  await click(page, '#ask-input');
  await page.type('How do I change the reading appearance?');
  const question = await value(page, '#ask-input');
  assert.equal(question, 'How do I change the reading appearance?');
  await click(page, '[data-action="ask-grow"]');

  await resize(page, 1180, 470);
  assert.equal(await page.run(() => document.querySelector('.app-root').dataset.ask), 'wide');
  await fits(page, '.panel-body');
  await reachable(page, '#ask-input');
  assert.equal(await value(page, '#ask-input'), question);

  await resize(page, 390, 420);
  assert.equal(await panel(page), 'closed');
  await fits(page, '.feed-col');
  assert.equal(await value(page, '#settings-search'), 'appearance');
  await reachable(page, '#settings-search');
  await click(page, '[data-part="tabs"] [data-action="toggle-panel"]');
  await page.until(() => document.querySelector('#panel-tab-ask'));
  await click(page, '#panel-tab-ask');
  assert.equal(await panel(page), 'open');
  assert.equal(await page.run(() => document.querySelector('.hd, .menu').closest('[inert]') !== null), true);
  assert.equal(await page.run(() => document.querySelector('#settings-search').closest('[inert]') !== null), true);
  assert.equal(await value(page, '#ask-input'), question);
  await fits(page, '.panel-body');
  await reachable(page, '#ask-input');
  await click(page, closePanel);
  await reachable(page, more);

  await resize(page, 1680, 900);
  assert.equal(await value(page, '#settings-search'), 'appearance');
  assert.equal(await value(page, '#ask-input'), question);
  await fits(page, '.panel-body');
  await reachable(page, '[data-action="ask-grow"]');
  assert.deepEqual(page.problems, []);
});
