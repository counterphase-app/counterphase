/**
 * Part 1: full-pane new message composer, inline + expanded reply, narrow-width overflow,
 * and 40-line scrolling with Send kept visible. Synthetic data and fake mail servers only.
 */
import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { aiStandIn, HOME, SORTED, startMailPage } from './mail-page-helpers.mjs';
import { FEED, refOf, startAsk } from './ask-helpers.mjs';
import { openPanelTab } from './page-helpers.mjs';

const browser = { skip: NO_BROWSER, timeout: 120_000 };
/** @type {Awaited<ReturnType<typeof openBrowser>>} */
let chrome;
before(async () => {
  if (!NO_BROWSER) chrome = await openBrowser({ flags: [
    '--disable-background-networking', '--proxy-server=http://127.0.0.1:1', '--proxy-bypass-list=127.0.0.1;localhost',
  ] });
});
after(() => chrome?.close());

const SUGGESTED = Array.from({ length: 9 }, (_, i) => `Suggested sentence ${i + 1} about the stall.`).join('\n');
const SHORTER = 'Yes, Friday works.\nSee you there.';

function standInAi() {
  return aiStandIn(({ systemPrompt, prompt }) => {
    if (systemPrompt.includes('"intents"')) return { tokens: [10, 10], text: '{"intents":["Say yes to Friday"]}' };
    if (systemPrompt.includes('{"text":"..."} with the whole body')) return { tokens: [10, 10], text: JSON.stringify({ text: JSON.parse(prompt).draft ? SHORTER : SUGGESTED }) };
    const { mails } = JSON.parse(prompt);
    if (!mails) return { tokens: [10, 10], text: '{"items":[]}' };
    return { tokens: [200, 100], text: JSON.stringify({ items: mails.map(({ n, subject }) => {
      const { hours, ...made } = SORTED[subject] || { group: 'good', line: 'A note.' };
      return { n, ...made, ...(hours ? { due: new Date(Date.now() + hours * 3_600_000).toISOString().slice(0, 16) } : {}) };
    }) }) };
  });
}

async function openMail(t, { width = 1440, height = 900, modules = [], at = '/mail' } = {}) {
  const mail = await startMailPage({ modules });
  t.after(() => mail.close());
  const page = await chrome.page(`${mail.origin}${at}`, {
    width, height,
    before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(mail.token)})`,
  });
  if (at === '/mail') await page.until(() => location.pathname === '/mail' && document.querySelectorAll('.item-card').length > 4);
  return { mail, page };
}

async function selectMessage(page, mail, words) {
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
  return id;
}

const FORTY_LINES = Array.from({ length: 40 }, (_, i) => `Line ${i + 1}: synthetic test paragraph for composer scrolling.`).join('\n');

test('new message fills the centre pane at 1440x900 and 1280x800, body >= 55% of pane, 40 lines keep Send visible', browser, async (t) => {
  const { page } = await openMail(t, { width: 1440, height: 900, modules: [standInAi()] });
  await page.click('[data-action="mail-write"]');
  await page.until(() => document.querySelector('.detail-col.is-writing #draft-text'));

  for (const [width, height] of [[1440, 900], [1280, 800]]) {
    await page.resize(width, height);
    await page.until((h) => Math.abs(innerHeight - h) <= 2, height);
    const metrics = await page.run(() => {
      const pane = document.querySelector('.detail-col.is-writing').getBoundingClientRect();
      const compose = document.querySelector('.compose.is-fullpane').getBoundingClientRect();
      const card = document.querySelector('.compose.is-fullpane > .compose-card');
      const body = document.querySelector('#draft-text');
      const bodyRect = body.getBoundingClientRect();
      const foot = document.querySelector('.compose-foot').getBoundingClientRect();
      const send = document.querySelector('[data-action="draft-send"]').getBoundingClientRect();
      const assist = document.querySelector('#assist-say')?.getBoundingClientRect() || null;
      const topCol = document.querySelector('.compose.is-fullpane .compose-top').getBoundingClientRect();
      return {
        paneHeight: Math.round(pane.height),
        composeHeight: Math.round(compose.height),
        bodyHeight: Math.round(bodyRect.height),
        bodyRatio: bodyRect.height / pane.height,
        columnWidth: Math.round(topCol.width),
        fontSize: parseFloat(getComputedStyle(body).fontSize),
        cardShadow: getComputedStyle(card).boxShadow,
        footBottomGap: Math.round(pane.bottom - foot.bottom),
        sendVisible: send.top >= 0 && send.bottom <= innerHeight + 1 && send.right <= innerWidth + 1,
        hasAssist: Boolean(assist && assist.bottom <= innerHeight + 1),
        scrollX: document.documentElement.scrollWidth - innerWidth,
      };
    });
    assert.ok(metrics.composeHeight >= metrics.paneHeight - 4, `${width}x${height}: composer fills pane (${JSON.stringify(metrics)})`);
    assert.ok(metrics.bodyRatio >= 0.55, `${width}x${height}: body ratio ${(metrics.bodyRatio * 100).toFixed(1)}% >= 55% (${JSON.stringify(metrics)})`);
    assert.ok(metrics.columnWidth <= 822, `${width}x${height}: column <= 820px (${metrics.columnWidth})`);
    assert.ok(metrics.fontSize >= 16, `${width}x${height}: body font >= 16px (${metrics.fontSize})`);
    assert.equal(metrics.cardShadow, 'none', `${width}x${height}: no floating shadow box`);
    assert.ok(metrics.footBottomGap <= 20, `${width}x${height}: bottom bar pinned to pane bottom (gap ${metrics.footBottomGap}px)`);
    assert.equal(metrics.sendVisible, true, `${width}x${height}: Send visible`);
    assert.equal(metrics.hasAssist, true, `${width}x${height}: Say what to write pinned and visible`);
    assert.ok(metrics.scrollX <= 0, `${width}x${height}: no horizontal overflow`);
  }

  // Type 40 lines at 1280x800: body scrolls inside itself and Send remains visible.
  await page.click('#draft-text');
  await page.call('Input.insertText', { text: FORTY_LINES });
  await page.until(() => document.querySelector('#draft-text').value.includes('Line 40:'));
  const afterType = await page.run(() => {
    const body = document.querySelector('#draft-text');
    const send = document.querySelector('[data-action="draft-send"]').getBoundingClientRect();
    const hit = document.elementFromPoint(send.left + send.width / 2, send.top + send.height / 2);
    return {
      scrollsInside: body.scrollHeight > body.clientHeight + 20,
      sendVisible: send.top >= 0 && send.bottom <= innerHeight + 1,
      sendReachable: Boolean(hit && document.querySelector('[data-action="draft-send"]').contains(hit)),
    };
  });
  assert.equal(afterType.scrollsInside, true, 'body scrolls inside itself');
  assert.equal(afterType.sendVisible, true, 'Send stays visible after 40 lines');
  assert.equal(afterType.sendReachable, true, 'Send is clickable after 40 lines');
  assert.deepEqual(page.problems, []);
});

test('inline reply starts at about four lines, grows with 40 lines keeping Send visible, expands to full pane with Show original, and collapses via Escape and Collapse', browser, async (t) => {
  const { mail, page } = await openMail(t, { width: 1440, height: 900 });
  await selectMessage(page, mail, 'book stall');
  await page.press('r');
  await page.until(() => document.activeElement?.id === 'draft-text');

  for (const [width, height] of [[1440, 900], [1280, 800]]) {
    await page.resize(width, height);
    await page.until((h) => Math.abs(innerHeight - h) <= 2, height);
    await page.click('[data-action="draft-close"]');
    await page.until(() => !document.querySelector('.compose.is-inline'));
    await page.press('r');
    await page.until(() => document.activeElement?.id === 'draft-text');
    await new Promise((r) => setTimeout(r, 80));
    const inline = await page.run(() => {
      const body = document.querySelector('.compose.is-inline #draft-text').getBoundingClientRect();
      const send = document.querySelector('.compose.is-inline [data-action="draft-send"]').getBoundingClientRect();
      const sheet = document.querySelector('.compose.is-inline').getBoundingClientRect();
      const reader = document.querySelector('.route-mail-reader');
      const rRect = reader.getBoundingClientRect();
      return {
        bodyHeight: Math.round(body.height),
        sheetTop: Math.round(sheet.top), sheetBottom: Math.round(sheet.bottom), sheetHeight: Math.round(sheet.height),
        sendTop: Math.round(send.top), sendBottom: Math.round(send.bottom),
        readerScroll: [Math.round(reader.scrollTop), Math.round(reader.clientHeight), Math.round(reader.scrollHeight)],
        readerTop: Math.round(rRect.top), readerBottom: Math.round(rRect.bottom), innerHeight,
        sendVisible: send.top >= 0 && send.bottom <= innerHeight + 1,
      };
    });
    assert.ok(inline.bodyHeight >= 110 && inline.bodyHeight <= 135, `${width}x${height}: inline reply body ${inline.bodyHeight}px is about four lines (${JSON.stringify(inline)})`);
    assert.equal(inline.sendVisible, true, `${width}x${height}: inline Send visible (${JSON.stringify(inline)})`);
  }

  // Type 40 lines into inline reply: grows, scrolls inside, Send stays visible.
  await page.click('#draft-text');
  await page.call('Input.insertText', { text: FORTY_LINES });
  await page.until(() => document.querySelector('#draft-text').value.includes('Line 40:'));
  const inlineAfter = await page.run(() => {
    const pane = document.querySelector('.detail-col').getBoundingClientRect();
    const compose = document.querySelector('.compose.is-inline').getBoundingClientRect();
    const body = document.querySelector('#draft-text');
    const send = document.querySelector('[data-action="draft-send"]').getBoundingClientRect();
    return {
      paneHeight: Math.round(pane.height),
      composeHeight: Math.round(compose.height),
      bodyHeight: Math.round(body.getBoundingClientRect().height),
      scrollsInside: body.scrollHeight > body.clientHeight + 20,
      fitsPane: compose.height <= pane.height + 2,
      sendVisible: send.top >= 0 && send.bottom <= innerHeight + 1,
    };
  });
  assert.ok(inlineAfter.bodyHeight >= 280, `inline reply grew (${JSON.stringify(inlineAfter)})`);
  assert.equal(inlineAfter.scrollsInside, true, `inline reply scrolls inside after 40 lines (${JSON.stringify(inlineAfter)})`);
  assert.equal(inlineAfter.fitsPane, true, `inline reply capped to pane height (${JSON.stringify(inlineAfter)})`);
  assert.equal(inlineAfter.sendVisible, true, `inline Send visible after 40 lines (${JSON.stringify(inlineAfter)})`);

  // Expand via button: fills the pane, has collapsed "Show original" row, keeps text.
  await page.click('[data-action="draft-expand"]');
  await page.until(() => document.querySelector('.detail-col.is-writing .compose.is-fullpane'));
  const expanded = await page.run(() => {
    const pane = document.querySelector('.detail-col.is-writing').getBoundingClientRect();
    const compose = document.querySelector('.compose.is-fullpane').getBoundingClientRect();
    const quote = document.querySelector('.compose-quote .mail-quote');
    const summary = quote?.querySelector('summary')?.textContent.trim();
    const text = document.querySelector('#draft-text').value;
    return {
      fillsPane: compose.height >= pane.height - 4,
      quoteCollapsed: Boolean(quote && !quote.open),
      quoteSummary: summary,
      keptText: text.includes('Line 40:'),
    };
  });
  assert.equal(expanded.fillsPane, true, 'expanded reply fills the pane');
  assert.equal(expanded.quoteCollapsed, true, 'quoted original starts collapsed');
  assert.match(expanded.quoteSummary, /Show original/);
  assert.equal(expanded.keptText, true, 'expanded reply preserves typed text');

  // Opening "Show original" reveals the original message.
  await page.click('.compose-quote .mail-quote summary');
  await page.until(() => document.querySelector('.compose-quote .mail-quote')?.open);
  assert.match(await page.run(() => document.querySelector('.compose-quote blockquote').textContent), /Morning!/);

  // Escape returns to inline size without opening discard dialog and preserves text.
  await page.click('#draft-text');
  await page.press('Escape');
  await page.until(() => document.querySelector('.route-mail-reader .compose.is-inline #draft-text'));
  assert.equal(await page.run(() => Boolean(document.querySelector('.compose-discard[open]'))), false);
  assert.ok(await page.run(() => document.querySelector('#draft-text').value.includes('Line 40:')));

  // Keyboard shortcut Cmd/Ctrl+Shift+E expands, and Collapse button returns to inline.
  await page.click('#draft-text');
  await page.press('E', { meta: true, shift: true });
  await page.until(() => document.querySelector('.detail-col.is-writing .compose.is-fullpane'));
  await page.click('[data-action="draft-collapse"]');
  await page.until(() => document.querySelector('.route-mail-reader .compose.is-inline #draft-text'));
  assert.ok(await page.run(() => document.querySelector('#draft-text').value.includes('Line 40:')));
  assert.deepEqual(page.problems, []);
});

test('narrow widths (1024 and 1280 with side panel open) clip nothing, fold formatting overflow under …, and keep Send visible', browser, async (t) => {
  const { page } = await openMail(t, { width: 1280, height: 800, modules: [standInAi()] });
  // Open side panel (Glance)
  await page.run(() => {
    const btn = document.querySelector('[data-action="open-panel"][data-tab="glance"], [data-action="toggle-panel"]');
    if (document.querySelector('.app-root').dataset.panel !== 'open') btn?.click();
  });
  await page.until(() => document.querySelector('.app-root').dataset.panel === 'open');
  await page.click('[data-action="mail-write"]');
  await page.until(() => document.querySelector('.detail-col.is-writing #draft-text'));

  for (const [width, height] of [[1280, 800], [1024, 800]]) {
    await page.resize(width, height);
    await page.until((w) => Math.abs(innerWidth - w) <= 2, width);
    await new Promise((r) => setTimeout(r, 150));
    const check = await page.run(() => {
      const pane = document.querySelector('.detail-col.is-writing').getBoundingClientRect();
      const formatBar = document.querySelector('.compose-format');
      const barRect = formatBar.getBoundingClientRect();
      const visibleTools = [...formatBar.querySelectorAll(':scope > button:not([data-overflowed])')];
      const clippedTool = visibleTools.some((b) => b.getBoundingClientRect().right > barRect.right + 1.5);
      const more = formatBar.querySelector('[data-format="more"]');
      const overflowed = formatBar.querySelectorAll(':scope > button[data-overflowed]:not([data-format="more"])').length;
      const send = document.querySelector('[data-action="draft-send"]').getBoundingClientRect();
      return {
        paneWidth: Math.round(pane.width),
        barWidth: Math.round(barRect.width),
        barScrollWidth: Math.round(formatBar.scrollWidth),
        scrollX: document.documentElement.scrollWidth - innerWidth,
        clippedTool,
        moreVisible: Boolean(more && !more.hasAttribute('data-overflowed')),
        overflowed,
        sendVisible: send.left >= pane.left - 1 && send.right <= pane.right + 1 && send.bottom <= innerHeight + 1,
      };
    });
    t.diagnostic(`${width}x${height} narrow check: ${JSON.stringify(check)}`);
    assert.ok(check.scrollX <= 0, `${width}x${height}: no page horizontal overflow (${JSON.stringify(check)})`);
    assert.equal(check.clippedTool, false, `${width}x${height}: no formatting button clipped (${JSON.stringify(check)})`);
    assert.equal(check.sendVisible, true, `${width}x${height}: Send always visible (${JSON.stringify(check)})`);
  }

  // Narrow the pane further (390px) to verify the … overflow menu folds overflowing formatting controls cleanly.
  await page.resize(390, 800);
  await page.until(() => innerWidth <= 400);
  await new Promise((r) => setTimeout(r, 150));
  const narrowBar = await page.run(() => {
    const formatBar = document.querySelector('.compose-format');
    const barRect = formatBar.getBoundingClientRect();
    const visibleTools = [...formatBar.querySelectorAll(':scope > button:not([data-overflowed])')];
    return {
      clippedTool: visibleTools.some((b) => b.getBoundingClientRect().right > barRect.right + 1.5),
      moreVisible: !formatBar.querySelector('[data-format="more"]').hasAttribute('data-overflowed'),
      overflowed: formatBar.querySelectorAll(':scope > button[data-overflowed]:not([data-format="more"])').length,
      sendVisible: document.querySelector('[data-action="draft-send"]').getBoundingClientRect().bottom <= innerHeight + 1,
    };
  });
  assert.equal(narrowBar.clippedTool, false, `390px: no formatting button clipped (${JSON.stringify(narrowBar)})`);
  assert.equal(narrowBar.moreVisible, true, `390px: … overflow trigger shown (${JSON.stringify(narrowBar)})`);
  assert.ok(narrowBar.overflowed > 0, '390px: overflowing controls moved into …');
  assert.equal(narrowBar.sendVisible, true, '390px: Send visible');

  // Click the … overflow button and verify menu opens with overflowed formatting controls.
  await page.click('.compose-format [data-format="more"]');
  await page.until(() => document.querySelector('.pop[aria-label="More formatting"] [role^="menuitem"]'));
  const menuCount = await page.run(() => document.querySelectorAll('.pop[aria-label="More formatting"] [role^="menuitem"]').length);
  assert.ok(menuCount > 0, 'More formatting menu lists overflowed controls');
  await page.press('Escape');
  assert.deepEqual(page.problems, []);
});

// Test 8, finding 81: the pane ran past the end of the window, and the action rows were wider than the fields.
test('the action rows stay inside the pane, on the column of the fields, down to 700 px', browser, async (t) => {
  const { mail, page } = await openMail(t, { modules: [standInAi()] });
  const measure = () => page.run(() => {
    const box = (css) => {
      const { left, right, top, bottom } = document.querySelector(css).getBoundingClientRect();
      return { left: Math.round(left), right: Math.round(right), top: Math.round(top), bottom: Math.round(bottom) };
    };
    const body = document.querySelector('#draft-text');
    return {
      pane: box('.detail-col.is-writing'), top: box('.compose-top'), body: box('.compose-body'), assist: box('.compose .reply-assist'), foot: box('.compose-foot'),
      mic: box('.compose-body .mic'), lowest: Math.max(...[...document.querySelectorAll('.compose-foot > *')].map((one) => one.getBoundingClientRect().bottom)),
      scrolls: body.scrollHeight > body.clientHeight + 20, end: innerHeight,
    };
  });
  const check = async (what) => {
    for (const [width, height] of [[1440, 900], [1280, 720], [1280, 700]]) {
      await page.resize(width, height);
      await page.until((h) => Math.abs(innerHeight - h) <= 2, height);
      await page.run(() => document.documentElement.setAttribute('data-dictation', ''));
      const now = await measure();
      const where = `${what} ${width}x${height}: ${JSON.stringify(now)}`;
      assert.ok(now.pane.bottom <= now.end - 8, `pane in the window, ${where}`);
      assert.ok(now.pane.bottom - now.lowest >= 19 && now.pane.bottom - now.lowest <= 26, `bottom inset, ${where}`);
      for (const part of ['body', 'assist', 'foot']) assert.deepEqual([now[part].left, now[part].right], [now.top.left, now.top.right], `${part} edges, ${where}`);
      assert.ok(now.body.bottom - now.body.top >= 70 && now.body.bottom <= now.assist.top, `text keeps room, ${where}`);
      assert.ok(now.mic.bottom <= now.body.bottom - 10 && now.mic.right <= now.body.right - 4, `microphone inset, ${where}`);
      assert.equal(now.scrolls, true, `the text scrolls in its own area, ${where}`);
    }
  };
  await page.click('[data-action="mail-write"]');
  await page.until(() => document.querySelector('.detail-col.is-writing #draft-text'));
  await page.click('#draft-text');
  await page.type(FORTY_LINES);
  await check('new message');
  await page.click('[data-action="draft-close"]');
  await page.resize(1440, 900);
  await selectMessage(page, mail, 'book stall');
  await page.press('r');
  await page.until(() => document.activeElement?.id === 'draft-text');
  await page.type(FORTY_LINES);
  await page.click('[data-action="draft-expand"]');
  await page.until(() => document.querySelector('.detail-col.is-writing .compose.is-fullpane'));
  await page.click('.compose-quote summary');
  await check('reply with the original open');
  assert.deepEqual(page.problems, []);
});

/** The open reply: its writing area, Send, and where its pane and the page are scrolled to. */
const replyNow = (page) => page.run(() => {
  const body = document.querySelector('#draft-text');
  const send = document.querySelector('[data-action="draft-send"], .bo[data-open] [data-action="brief-row-send"]');
  const box = send.getBoundingClientRect();
  const pane = body.closest('.bd-rowsbox, .route-mail-reader');
  const bounds = pane.getBoundingClientRect();
  const hit = document.elementFromPoint(box.left + box.width / 2, box.bottom - 2);
  const caret = getSelection().rangeCount ? getSelection().getRangeAt(0).getBoundingClientRect() : null;
  const area = body.getBoundingClientRect();
  return {
    height: Math.round(area.height), inside: body.scrollHeight - body.clientHeight, scroll: [pane.scrollTop, scrollY],
    send: box.top >= bounds.top && box.bottom <= Math.min(bounds.bottom, innerHeight) + 1 && send.contains(hit),
    caret: !caret?.height || (caret.top >= area.top - 1 && caret.bottom <= area.bottom + 1),
  };
});
const twoFrames = (page) => page.run(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))));

for (const place of ['mail', 'brief']) {
  test(`a reply in ${place} is as tall as its text, and Send stays in view without scrolling`, browser, async (t) => {
    for (const [width, height] of [[1440, 900], [1280, 720]]) {
      const where = `${place} ${width}x${height}`;
      const { mail, page } = await openMail(t, { width, height, modules: [standInAi()], at: `/${place}` });
      if (place === 'mail') {
        await selectMessage(page, mail, 'book stall');
        // A mail longer than its pane, so that the reply has no free room below it.
        await page.run(() => {
          const filler = document.createElement('style');
          filler.textContent = '.route-mail-reader .reader-in::after { content: ""; display: block; flex: none; height: 1200px; }';
          document.head.append(filler);
        });
        await page.press('r');
      } else {
        const id = await page.until(() => [...document.querySelectorAll('[aria-labelledby="part-needs"] .br')].find((row) => row.textContent.includes('book stall'))?.dataset.id);
        await page.run((id) => document.querySelector(`[data-key="br-${id}"] [data-action="brief-row-reply"]`).click(), id);
      }
      await page.until(() => document.activeElement?.id === 'draft-text' && document.querySelector('#assist-say'));
      await twoFrames(page);
      await twoFrames(page);
      const empty = await replyNow(page);
      assert.ok(empty.height >= 110 && empty.height <= 135, `${where} empty: ${JSON.stringify(empty)}`);
      assert.ok(empty.send, `${where} empty: ${JSON.stringify(empty)}`);

      let last = empty;
      for (let line = 1; line <= 10; line += 1) {
        await page.type(`Line ${line} of the reply.`);
        await page.press('Enter');
        await twoFrames(page);
        const now = await replyNow(page);
        assert.ok(now.height >= last.height, `${where} line ${line}: ${JSON.stringify({ last, now })}`);
        assert.deepEqual(now.scroll, empty.scroll, `${where} line ${line} scrolled: ${JSON.stringify(now)}`);
        assert.ok(now.send && now.caret, `${where} line ${line}: ${JSON.stringify(now)}`);
        last = now;
      }
      assert.ok(last.height > empty.height, `${where} grows: ${JSON.stringify({ empty, last })}`);
      if (place === 'mail' && height === 900) assert.ok(last.inside <= 1 && last.height > empty.height + 130, `${where} ten lines without an inner scrollbar: ${JSON.stringify(last)}`);
      t.diagnostic(`${where}: empty ${empty.height}, ten lines ${last.height}, inner scroll ${last.inside}`);

      await page.type(FORTY_LINES);
      await twoFrames(page);
      const full = await replyNow(page);
      assert.ok(full.inside > 20 && full.height <= height * 0.6 + 1, `${where} limit: ${JSON.stringify(full)}`);
      assert.ok(full.send && full.caret, `${where} limit: ${JSON.stringify(full)}`);
      assert.deepEqual(full.scroll, empty.scroll, `${where} forty lines scrolled: ${JSON.stringify(full)}`);
      t.diagnostic(`${where}: limit ${full.height}`);

      await page.run(() => getSelection().selectAllChildren(document.querySelector('#draft-text')));
      await page.type('Two lines');
      await page.press('Enter');
      await page.type('are left.');
      await twoFrames(page);
      const two = await replyNow(page);
      assert.equal(two.height, empty.height, `${where} shrinks: ${JSON.stringify(two)}`);
      assert.deepEqual(two.scroll, empty.scroll, where);

      await page.run(() => getSelection().selectAllChildren(document.querySelector('#draft-text')));
      await page.press('Backspace');
      const before = await replyNow(page);
      await page.click('[data-action="assist-suggest"]');
      await page.until(() => document.querySelector('.ra-intent'));
      await page.click('.ra-intent');
      await page.until(() => document.querySelector('#draft-text').value.includes('Suggested sentence 9'));
      await twoFrames(page);
      const suggested = await replyNow(page);
      assert.ok(suggested.send && suggested.height > empty.height, `${where} Suggest: ${JSON.stringify(suggested)}`);
      assert.deepEqual(suggested.scroll, before.scroll, `${where} Suggest moved the mail`);
      await page.click('[data-action="assist-style"][data-style="shorter"]');
      await page.until(() => document.querySelector('#draft-text').value.startsWith('Yes, Friday works.'));
      await twoFrames(page);
      const shorter = await replyNow(page);
      assert.ok(shorter.send && shorter.height === empty.height, `${where} Shorter: ${JSON.stringify(shorter)}`);
      assert.deepEqual(shorter.scroll, before.scroll, `${where} Shorter moved the mail`);
      assert.deepEqual(page.problems, [], where);
      await page.close();
    }
  });
}

test('the short reply in Mail follows its text too', browser, async (t) => {
  const replies = ['Thanks for asking.', 'Could we find another time?'].map((text) => ({ label: text, text }));
  const ai = aiStandIn(({ prompt }) => ({ tokens: [10, 10], text: JSON.stringify({ items: (JSON.parse(prompt).mails || []).map(({ n, subject }) => ({
    n, group: subject.includes('book stall') ? 'reply' : 'good', line: 'The Friday stall needs cover.', replies,
  })) }) }));
  const { mail, page } = await openMail(t, { width: 1280, height: 720, modules: [ai] });
  await selectMessage(page, mail, 'book stall');
  await page.click('.reply-dock [data-action="mail-quick-reply"][data-n="0"]');
  await page.until(() => document.querySelector('.short-reply #draft-text')?.value.includes('Thanks for asking.'));
  await page.click('.short-reply #draft-text');
  await twoFrames(page);
  const short = await replyNow(page);
  assert.ok(short.send && short.height >= 110 && short.height <= 135, JSON.stringify(short));
  await page.type(FORTY_LINES);
  await twoFrames(page);
  const full = await replyNow(page);
  assert.ok(full.send && full.caret && full.inside > 20 && full.height > short.height + 100 && full.height <= 433, JSON.stringify(full));
  assert.deepEqual(full.scroll, short.scroll);
  t.diagnostic(`short reply 1280x720: ${short.height}, limit ${full.height}`);
  assert.deepEqual(page.problems, []);
});

/** Only a page of its own stands in for YouTube. */
const stubVideo = async (page) => {
  await page.call('Fetch.enable', { patterns: [{ urlPattern: 'https://www.youtube-nocookie.com/*' }] });
  page.on('Fetch.requestPaused', ({ requestId }) => page.call('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'text/html' }], body: Buffer.from('<p>video</p>').toString('base64') }).catch(() => {}));
};

test('what Ask opens never moves the frame: the panes, the list, the panel and a playing video stay', browser, async (t) => {
  const films = 'https://www.youtube.com/feeds/videos.xml?channel_id=UC1234567890123456789012';
  const body = `<feed xmlns="http://www.w3.org/2005/Atom" xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/"><title>Harbour Films</title><author><name>Harbour Films</name></author><entry><id>yt:video:abcdef01234</id><yt:videoId>abcdef01234</yt:videoId><title>Tide clock workshop tour</title><link href="https://www.youtube.com/watch?v=abcdef01234"/><published>${new Date(Date.now() - 60_000).toISOString()}</published><media:group><media:description>Inside the studio.</media:description></media:group></entry></feed>`;
  const text = 'Hello Tomas,\n\nShall we meet on Friday at 10:00?';
  const steps = {
    'write a reply': (use) => use('write_mail', { text }),
    'write a new mail to Tomas': (use) => use('write_mail', { new: true, text, subject: 'Friday', to: ['Tomas'] }),
    'write a new mail about Friday': (use) => use('write_mail', { new: true, text, subject: 'Friday' }),
    'open the other one': (use, prompt) => use('use_screen', { steps: [{ do: 'open', id: refOf(prompt, 'Today’s lesson') }] }),
    'go to my rules': (use) => use('use_screen', { steps: [{ do: 'go', place: 'algorithm' }] }),
  };
  const app = await startAsk(t, {
    letters: [...HOME, ...Array.from({ length: 6 }, (_, n) => ({ from: `Post ${n} <post${n}@tide.example>`, subject: `Harbour note ${n}`, ago: 30 + n, text: 'The tide is high at noon.' }))],
    pages: { [films]: { body } }, config: { feeds: [FEED, { url: films, title: 'Harbour Films' }] },
    script: async ({ text: asked, prompt, use }) => { await steps[asked](use, prompt); return `Done: ${asked}.`; },
  });
  await app.until(async () => (await app.items()).some(({ title }) => title.startsWith('Tide clock')));
  const page = await chrome.page(`${app.origin}/feed?item=${await app.idOf('Tide clock')}`, { width: 1440, height: 760, before: `sessionStorage.setItem('counterphase.web.server.token.v1', '${app.token}'); localStorage.setItem('counterphase.web.theme.v1', 'black')` });
  await stubVideo(page);
  // The bar about the first Brief goes when the sorting ends, and gives its room to the panes.
  await page.until(() => document.querySelector('.hd') && !/Sorting/.test(document.querySelector('.hd').textContent));
  await page.run(() => document.querySelector('[data-action="dismiss-first-brief-bar"]')?.click());
  await page.click('.video-slot .video-start');
  await page.until(() => document.querySelector('.video-stage iframe'));
  await page.click('.hd [data-action="nav"][data-section="mail"]');
  const select = (id) => page.run((one) => [...document.querySelectorAll('.feed-col [data-action="select-item"]')].find((el) => el.closest('[data-id]').dataset.id === one).click(), id);
  await page.until(() => document.querySelector('.feed-col [data-action="select-item"]'));
  await select(await app.idOf('Kitchen plans'));
  await openPanelTab(page, 'ask');
  await page.until(() => document.querySelector('#ask-input')?.getClientRects().length);
  await page.run(() => {
    document.querySelector('.feed-col .lst').scrollTop = 60;
    document.querySelector('.video-stage iframe').isFirst = true;
    document.querySelector('.panel').isFirst = true;
  });
  const look = () => page.run(() => {
    const root = document.querySelector('.app-root');
    const box = (css) => { const { top, bottom } = document.querySelector(css).getBoundingClientRect(); return [Math.round(top), Math.round(bottom)]; };
    return {
      frame: { root: root.scrollTop, spare: root.scrollHeight - root.clientHeight, page: document.scrollingElement.scrollTop, bar: box('.hd'), panel: box('.panel') },
      reader: document.querySelector('.detail-col')?.getClientRects().length ? box('.detail-col') : null,
      list: document.querySelector('.feed-col .lst')?.scrollTop,
      kept: Boolean(document.querySelector('.video-stage iframe')?.isFirst && document.querySelector('.panel').isFirst),
    };
  });
  const ask = async (words) => {
    await page.click('#ask-input');
    await page.type(words);
    await page.press('Enter');
    await page.until((said) => document.querySelector('.ask-conversation')?.textContent.includes(said) && !document.querySelector('[data-action="ask-stop"]'), `Done: ${words}.`);
    await twoFrames(page);
  };
  const cursor = () => page.run(() => { const { id, selectionStart, value } = document.activeElement; return { id, before: id === 'draft-text' ? value.slice(0, selectionStart) : '' }; });
  const start = await look();
  assert.deepEqual([start.frame.root, start.frame.page, start.frame.bar[0], start.list], [0, 0, 0, 60], JSON.stringify(start));

  await ask('write a reply');
  assert.deepEqual(await look(), start, 'reply');
  assert.deepEqual(await cursor(), { id: 'draft-text', before: text });

  await ask('write a new mail to Tomas');
  assert.deepEqual(await look(), start, 'new mail');
  assert.deepEqual(await cursor(), { id: 'draft-text', before: text });
  await page.click('[data-action="draft-close"]');
  await page.until(() => document.querySelector('.detail-col').textContent.includes('version 3'));

  await ask('write a new mail about Friday');
  assert.deepEqual(await look(), start, 'new mail without a person');
  assert.equal((await cursor()).id, 'draft-to');

  await ask('open the other one');
  await page.until(() => document.querySelector('.detail-col').textContent.includes('The lesson of 18:00'));
  // The list shows the row of what opened. Nothing else moves.
  const opened = await look();
  assert.deepEqual({ ...opened, list: 0 }, { ...start, list: 0 }, 'open an item');
  await page.click('.detail-col [data-mail-reply-menu]');
  const row = await page.until(() => [...document.querySelectorAll('[role="menuitem"]')].find((one) => one.textContent.trim().startsWith('Forward'))?.dataset.index);
  await page.click(`[role="menuitem"][data-index="${row}"]`);
  await page.until(() => document.activeElement?.id === 'draft-to');
  await twoFrames(page);
  assert.deepEqual(await look(), opened, 'forward');

  // Even what asks every box around it to scroll, or the page itself, leaves the frame where it is.
  await page.run(() => {
    const low = document.querySelector('.app-root').appendChild(document.createElement('i'));
    low.style.cssText = 'position:absolute;top:1400px;height:9px;width:9px';
    low.tabIndex = 0;
    low.focus();
    low.scrollIntoView({ block: 'center' });
    low.remove();
    const outside = document.body.appendChild(document.createElement('i'));
    outside.id = 'outside';
    outside.style.cssText = 'position:absolute;top:1400px;height:9px;width:9px';
    outside.scrollIntoView({ block: 'center' });
  });
  await page.until(() => document.scrollingElement.scrollTop === 0);
  await page.run(() => document.querySelector('#outside').remove());
  assert.deepEqual((await look()).frame, start.frame, 'stray scroll');

  await ask('go to my rules');
  await page.until(() => document.querySelector('.app-root').dataset.place === 'settings');
  await twoFrames(page);
  // Settings has no side panel, so the video plays on in its small window.
  assert.deepEqual(await page.run(() => {
    const root = document.querySelector('.app-root');
    return [root.scrollTop, root.scrollHeight - root.clientHeight, document.scrollingElement.scrollTop, root.getBoundingClientRect().top, document.querySelector('.video-stage iframe')?.isFirst];
  }), [0, 0, 0, 0, true], 'settings');
  assert.deepEqual(page.problems, []);
});
