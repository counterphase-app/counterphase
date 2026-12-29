import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { CHROME, openBrowser } from './browser.mjs';
import { BROWSER_FLAGS } from './design-pairs.mjs';
import { MAILS as LIST_MAILS, STORIES as LIST_STORIES } from './list-presentation-fixture.mjs';
import { LONG_STORIES, MAILS, NEWSLETTERS, startParityWorld } from './production-parity-fixture.mjs';

const shots = process.env.COUNTERPHASE_NEWSLETTER_SHOTS;
const widths = [1280, 1440, 1728, 1920];
const options = { skip: !CHROME, timeout: 180_000 };
const pickLayout = (place, view) => `[data-action="${place}-presentation"][data-view="${view}"]`;
const waitFor = (page, selector) => page.until(css => Boolean(document.querySelector(css)?.getClientRects().length), selector);

async function world(t, fixture = {}) {
  const browser = await openBrowser({ flags: BROWSER_FLAGS });
  t.after(() => browser.close());
  const server = await startParityWorld(t, { mails: [...MAILS, ...NEWSLETTERS], stories: LONG_STORIES, ...fixture });
  const open = async (route, width = 1440) => {
    const page = await browser.page(null, { width, height: 900, before: `(() => {
      if (location.origin !== ${JSON.stringify(server.origin)}) return;
      localStorage.clear();
      sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(server.token)});
    })();` });
    await page.goTo(server.origin + '/' + route);
    await waitFor(page, '.route-design.app');
    return page;
  };
  return { server, open };
}

async function picture(page, name) {
  if (!shots) return;
  await mkdir(shots, { recursive: true });
  await page.picture(path.join(shots, name + '.png'));
}

function readerGeometry() {
  const sheet = document.querySelector('.rd.m-news .ppr');
  const pane = sheet.closest('.rd');
  const frame = sheet.querySelector('iframe');
  const box = sheet.getBoundingClientRect();
  const paneBox = pane.getBoundingClientRect();
  const doc = frame?.contentDocument || document;
  const body = frame ? doc.querySelector('table table') : sheet.querySelector('.mail-text');
  const lines = [];
  for (const paragraph of body.querySelectorAll('p')) {
    const walker = doc.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
    const range = doc.createRange();
    const counts = new Map();
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (let i = 0; i < node.length; i += 1) {
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        const rect = range.getBoundingClientRect();
        if (rect.width > 0) counts.set(rect.top, (counts.get(rect.top) || 0) + 1);
      }
    }
    lines.push(...[...counts.values()].slice(0, -1));
  }
  const para = body.querySelector('p');
  return {
    sheet: Math.round(box.width), body: Math.round(body.getBoundingClientRect().width), lines,
    centreOffset: Math.abs(box.left + box.width / 2 - paneBox.left - paneBox.width / 2),
    overflow: Math.max(pane.scrollWidth - pane.clientWidth, frame ? doc.documentElement.scrollWidth - doc.documentElement.clientWidth : 0),
    headline: sheet.querySelector('h2')?.textContent.trim(),
    hiddenHeadline: sheet.querySelector('h2')?.classList.contains('sr-only'),
    bodyHeadline: body.querySelector('h1,h2,h3')?.textContent.trim() ?? '',
    showsBodyHeadline: Boolean(body.querySelector('h1,h2,h3')?.getClientRects().length),
    masthead: sheet.querySelector('.mln')?.innerText,
    font: getComputedStyle(para).fontFamily, size: getComputedStyle(para).fontSize,
  };
}

test('Newsletter sheets fit the reader and preserve sender HTML at its natural width', options, async t => {
  const words = NEWSLETTERS[0].html.replace(/<\/(?:p|h\d|td|tr|div|li)>/g, '\n\n').replace(/<[^>]+>/g, '').replace(/&[a-z]+;/g, ' ').replace(/[ \t]+/g, ' ').replace(/\s*\n\s*\n\s*/g, '\n\n').trim();
  const { server, open } = await world(t, { events: false, mails: [...MAILS, { ...NEWSLETTERS[0], html: undefined, text: words }, ...NEWSLETTERS.slice(1)] });
  const page = await open('mail', 1280);
  const items = (await server.call('items')).items;
  for (const [index, name] of ['text', 'sender-html'].entries()) {
    const { subject } = NEWSLETTERS[index];
    const id = items.find(item => item.title === subject).id;
    const row = `.mail-shelf .open[data-id="${id}"]`;
    await page.click(row);
    await page.until(title => document.querySelector('.rd.m-news .ppr h2')?.textContent.trim() === title, subject);
    // HTML newsletters open in the sender's layout. Counterphase's type is for those that come as plain text.
    if (index === 1) await waitFor(page, '.rd.m-news [data-action="mail-pictures"]');
    await page.until(hasFrame => hasFrame
      ? Boolean(document.querySelector('.rd.m-news iframe')?.contentDocument?.querySelector('table table p'))
      : Boolean(document.querySelector('.rd.m-news .mail-text p')), index === 1);
    await page.run(() => document.fonts.ready.then(() => true));
    for (const width of [...widths, 390, 1440]) {
      await page.resize(width, 900);
      if (width === 390 && await page.run(() => getComputedStyle(document.querySelector('.detail-col')).visibility === 'hidden')) {
        await page.click(row);
        await page.until(() => getComputedStyle(document.querySelector('.detail-col')).visibility === 'visible');
      }
      const measured = await page.run(readerGeometry);
      if (shots) t.diagnostic(JSON.stringify({ name, width, ...measured }));
      assert.ok(measured.centreOffset <= 2, `${name} at ${width}: ${JSON.stringify(measured)}`);
      assert.equal(measured.overflow, 0, `${name} at ${width}`);
      assert.equal(measured.headline, subject);
      assert.match(measured.masthead, /[A-Za-z]+ \d{1,2} [A-Za-z]+/);
      if (index === 0) {
        assert.match(measured.font, /Source Serif 4/);
        assert.notEqual(measured.bodyHeadline, subject);
        assert.equal(measured.size, width === 390 ? '18px' : '19px');
        assert.match(measured.masthead, /Numéro 48/);
        if (width !== 390) {
          const average = measured.lines.reduce((sum, n) => sum + n, 0) / measured.lines.length;
          assert.ok(average >= 70 && average <= 80, `Line length at ${width}: ${measured.lines}`);
        }
      } else {
        // Said once, in the reader's own type: the sender's heading is still in the mail and is not shown.
        assert.equal(measured.hiddenHeadline, false);
        assert.equal(measured.bodyHeadline, subject);
        assert.equal(measured.showsBodyHeadline, false);
        if (width !== 390) assert.equal(measured.body, 600, `Sender HTML at ${width}`);
      }
      if (width === 1440 || width === 390) await picture(page, `${width}-newsletter-${name}`);
    }
  }
});

function cardGeometry(selectors, width) {
  const list = document.querySelector('.feed-col > .lp');
  const cards = [...document.querySelectorAll(selectors)].filter(node => node.getClientRects().length);
  if (width && list) {
    list.style.setProperty('width', width + 'px', 'important');
    list.style.setProperty('max-width', 'none', 'important');
    list.style.setProperty('padding-inline', '0', 'important');
  }
  if (width) for (const event of cards.filter(card => card.matches('.cal-card'))) {
    event.style.setProperty('width', width + 'px', 'important');
  }
  const failures = [];
  for (const card of cards) {
    const box = card.getBoundingClientRect();
    const elements = card.querySelectorAll('h2,h3,b,p,button,.src1,.nlt,.nlm,.nlf,.pch,.meta,.pca,.mq,.mrw,.mrs,.mr3,.cal-facts');
    for (const element of elements) {
      if (!element.getClientRects().length || element.matches('.sr-only') || element.closest('[aria-hidden="true"]')) continue;
      const rect = element.getBoundingClientRect();
      if (rect.right > box.right + 1 || rect.left < box.left - 1 || rect.bottom > box.bottom + 1) {
        failures.push(`${card.className}: ${element.className || element.tagName}`);
      }
    }
    if (card.scrollWidth > card.clientWidth + 1) failures.push(`${card.className}: horizontal scroll`);
  }
  return { types: [...new Set(cards.map(card => card.dataset.feedType || (card.matches('.cal-card') ? 'event' : 'mail')))], failures,
    width: list?.getBoundingClientRect().width ?? cards[0]?.getBoundingClientRect().width };
}

test('Cards stay inside the list across narrow desktop columns and on a phone', options, async t => {
  const { server, open } = await world(t);
  await server.call('layout/change', { feedPresentation: 'cards', mailPresentation: 'cards', mailNewsletters: 'cards' });
  const scopes = [
    ['feed', '.priority-list .pc', ['article', 'podcast', 'video', 'newsletter', 'post']],
    ['mail', '.item-list :is(.pc.ml, .nlc, .mty)', ['mail']],
    ['calendar', '.cal-card.is-entry', ['event']],
  ];
  for (const [route, selector, types] of scopes) {
    for (const phone of [false, true]) {
      const page = await open(route, phone ? 390 : 1440);
      try {
        if (route === 'calendar') await page.click('.cal-row-open');
        if (route === 'feed') {
          await waitFor(page, pickLayout('feed', 'cards') + '[aria-pressed="true"]');
          await page.until(() => Boolean(document.querySelector('.priority-list .pc.k-post')));
        }
        await waitFor(page, selector);
        for (const width of phone ? [null] : Array.from({ length: 20 }, (_, i) => 320 + 20 * i)) {
          const read = await page.run(cardGeometry, selector, width);
          if (width) assert.equal(Math.round(read.width), width, route);
          for (const type of types) assert.ok(read.types.includes(type), `${route}: missing ${type} at ${width ?? 390}`);
          assert.deepEqual(read.failures, [], `${route} at ${width ?? 390}`);
        }
      } finally { await page.close(); }
    }
  }
});

test('Feed and Mail remember their presentation across browser sessions and sizes', options, async t => {
  const { server, open } = await world(t);
  const feed = await open('feed');
  await waitFor(feed, '.priority-list .pc');
  await feed.run(css => document.querySelector(css).focus(), pickLayout('feed', 'list'));
  await feed.press('Enter');
  assert.equal(await feed.run(() => document.activeElement.dataset.view), 'list');
  await waitFor(feed, '.feed-flat .it .rx h3');
  assert.equal(await feed.run(() => Boolean(document.querySelector('.feed-flat :is(.tha, .thv, .cvr)'))), false);
  await waitFor(feed, '.feed-flat .it .rx .src1');
  await waitFor(feed, '.feed-flat .it .rx :is(.u3, .why)');
  await server.until(async () => (await server.call('layout/state')).layout.feedPresentation === 'list');
  await feed.close();

  const mail = await open('mail', 390);
  // Mail opens in List by default (design of 21 December); switch to Cards to check newsletter cards, then back to List.
  await waitFor(mail, pickLayout('mail', 'list') + '[aria-pressed="true"]');
  await waitFor(mail, '.mail-shelf.is-list .mty.t-news');
  await mail.click(pickLayout('mail', 'cards'));
  await waitFor(mail, '.mail-shelf .nlc');
  await mail.click('.mail-shelf-more > summary.fold');
  await waitFor(mail, '.mail-shelf-more[open] .nlc');
  await server.until(async () => (await server.call('layout/state')).layout.mailPresentation === 'cards');
  await mail.click(pickLayout('mail', 'list'));
  await waitFor(mail, '.mail-shelf.is-list .mty.t-news');
  await waitFor(mail, '[data-group="matters"] .mty');
  await server.until(async () => (await server.call('layout/state')).layout.mailPresentation === 'list');
  await mail.close();

  for (const [route, width, selector] of [['feed', 390, '.feed-flat .it'], ['mail', 1440, '.mail-shelf.is-list .mty.t-news']]) {
    const page = await open(route, width);
    try {
      await waitFor(page, pickLayout(route, 'list') + '[aria-pressed="true"]');
      await waitFor(page, selector);
      assert.equal(await page.run(() => document.documentElement.scrollWidth), width);
    } finally { await page.close(); }
  }
});

test('Feed and Mail have room between sections in Mist, Paper and Ink', { ...options, timeout: 360_000 }, async t => {
  const { server, open } = await world(t, {
    mails: [...MAILS, ...NEWSLETTERS, ...LIST_MAILS.slice(1, 18)],
    stories: [...LONG_STORIES, ...LIST_STORIES.slice(4, 28)],
  });
  await server.until(async () => (await server.call('items')).items.filter(item => item.sortedByAgentAt).length >= 20);
  for (const [theme, name] of [['paper', 'mist'], ['light', 'paper'], ['black', 'ink']]) {
    await server.call('layout/change', { theme, feedPresentation: 'cards', mailPresentation: 'cards', mailNewsletters: 'cards' });
    for (const [route, fold] of [['feed', '.priority-lower'], ['mail', '.mail-lower-priority']]) {
      const page = await open(route);
      try {
        await page.until(id => document.documentElement.dataset.theme === id, theme);
        await waitFor(page, pickLayout(route, 'cards') + '[aria-pressed="true"]');
        for (const width of [1440, 1100, 390]) {
          await page.resize(width, 900);
          await page.run(() => document.fonts.ready.then(() => true));
          await picture(page, `${width}-${route}-${name}-cards`);
          assert.ok(await page.run(selector => Boolean(document.querySelector(selector)), fold), `${route}, ${width}, ${name}: missing Lower priority`);
          const spacing = await page.run(selector => {
            const lower = document.querySelector(selector);
            const box = lower.getBoundingClientRect();
            const previous = lower.previousElementSibling.getBoundingClientRect();
            return { gap: box.top - previous.bottom, overflow: document.documentElement.scrollWidth - innerWidth,
              font: getComputedStyle(lower.firstElementChild).fontSize };
          }, fold);
          assert.ok(spacing.gap >= 25, `${route}, ${width}, ${name}: ${JSON.stringify(spacing)}`);
          assert.equal(spacing.overflow, 0);
          assert.equal(spacing.font, '14px');
          assert.equal(await page.run(css => getComputedStyle(document.querySelector(css)).borderRadius, pickLayout(route, 'cards')), '99px');
          if (shots) {
            await page.click(pickLayout(route, 'list'));
            await waitFor(page, pickLayout(route, 'list') + '[aria-pressed="true"]');
            await picture(page, `${width}-${route}-${name}-list`);
            if (name === 'paper') {
              await page.run(selector => {
                const details = document.querySelector(selector);
                details.open = true;
                details.scrollIntoView({ block: 'start' });
              }, fold);
              await picture(page, `${width}-${route}-lower-priority`);
              await page.run(selector => {
                document.querySelector(selector).open = false;
                document.querySelector('.lp > .lst').scrollTop = 0;
              }, fold);
            }
            await page.click(pickLayout(route, 'cards'));
          }
        }
      } finally { await page.close(); }
    }
  }
});
