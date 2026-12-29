/**
 * Simplified two-level item "…" menus across Mail, Feed, and list rows.
 * Verifies row counts, single-line top level (grey note only on Delete), toolbar deduplication,
 * 800px fit & height cap, keyboard/hover navigation, and reachability of every legacy action.
 * Synthetic data only.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { startMailPage } from './mail-page-helpers.mjs';
import { startListWorld } from './list-presentation-fixture.mjs';

const VIEWPORT = { width: 1280, height: 800 };

async function inspectRootMenu(page) {
  return page.run(() => {
    const pop = document.querySelector('.pop[data-menu-level="0"]');
    if (!pop) return null;
    const children = [...pop.children];
    const hrIndex = children.findIndex((el) => el.tagName === 'HR');
    const row = (btn) => ({
      label: btn.querySelector('b')?.textContent?.trim() || '',
      note: btn.querySelector('em')?.textContent?.trim() || '',
      key: btn.querySelector('kbd')?.textContent?.trim() || '',
      hasSub: btn.classList.contains('has-submenu'),
    });
    const direct = (hrIndex >= 0 ? children.slice(0, hrIndex) : children)
      .filter((el) => el.tagName === 'BUTTON').map(row);
    const groups = (hrIndex >= 0 ? children.slice(hrIndex + 1) : [])
      .filter((el) => el.tagName === 'BUTTON').map(row);
    return { direct, groups };
  });
}

async function openSub(page, label, depth = 1) {
  await page.until((name, level) => {
    const parent = document.querySelector(`.pop[data-menu-level="${level - 1}"]`);
    return parent && [...parent.querySelectorAll(':scope > button b')].some((b) => b.textContent.trim() === name);
  }, label, depth);
  await page.run((name, level) => {
    const parent = document.querySelector(`.pop[data-menu-level="${level - 1}"]`);
    [...parent.querySelectorAll(':scope > button')].find((b) => b.querySelector('b')?.textContent.trim() === name).click();
  }, label, depth);
  await page.until((level) => Boolean(document.querySelector(`.pop[data-menu-level="${level}"] button`)), depth);
  return page.run((level) => [...document.querySelectorAll(`.pop[data-menu-level="${level}"] > button`)].map((b) => ({
    label: b.querySelector('b')?.textContent?.trim() || '',
    key: b.querySelector('kbd')?.textContent?.trim() || '',
    hasSub: b.classList.contains('has-submenu'),
  })), depth);
}

async function assertMenusFit(page, label) {
  const rects = await page.run(() => [...document.querySelectorAll('.pop')].map((el) => {
    const r = el.getBoundingClientRect();
    return { aria: el.getAttribute('aria-label'), top: r.top, bottom: r.bottom, left: r.left, right: r.right, ih: window.innerHeight, iw: window.innerWidth };
  }));
  assert.ok(rects.length > 0, `${label}: expected open menu`);
  for (const r of rects) {
    assert.ok(r.top >= 0 && r.bottom <= r.ih + 0.5, `${label} (${r.aria}) vertical fit ${r.top}..${r.bottom} in ${r.ih}`);
    assert.ok(r.left >= 0 && r.right <= r.iw + 0.5, `${label} (${r.aria}) horizontal fit ${r.left}..${r.right} in ${r.iw}`);
  }
}

test('Mail reader, newsletter and list row menus: row counts, keyboard/hover paths, 800px fit, and all legacy actions reachable', { skip: NO_BROWSER, timeout: 90_000 }, async (t) => {
  const app = await startMailPage();
  const browser = await openBrowser();
  t.after(async () => { await browser.close(); await app.close(); });

  const page = await browser.page(`${app.origin}/mail`, {
    ...VIEWPORT,
    before: `sessionStorage.setItem('counterphase.web.server.token.v1', '${app.token}')`,
  });
  const openMail = async (subject) => {
    await page.until((s) => [...document.querySelectorAll('.item-card [data-action="select-item"]')].some((r) => r.textContent.includes(s)), subject);
    await page.run((s) => [...document.querySelectorAll('.item-card [data-action="select-item"]')].find((r) => r.textContent.includes(s)).click(), subject);
    await page.until((s) => document.querySelector('.detail-title')?.textContent.includes(s), subject);
  };
  const openReaderMenu = async () => {
    await page.until(() => document.querySelector('[data-mail-toolbar] [data-menu="item"]'));
    await page.click('[data-mail-toolbar] [data-menu="item"]');
    await page.until(() => document.querySelector('.pop[data-menu-level="0"] button'));
  };

  await openMail('Letter from the clinic');
  await openReaderMenu();

  // Top-level row counts, one-line discipline (grey note only on Delete), shortcut hints, 800px fit.
  const root = await inspectRootMenu(page);
  assert.ok(root.direct.length <= 9, `Mail direct rows ${root.direct.length} <= 9`);
  assert.deepEqual(root.groups.map((g) => g.label), ['Tune…', 'View…', 'Privacy…']);
  for (const r of [...root.direct, ...root.groups]) {
    if (r.label === 'Delete') assert.ok(r.note.length > 0, 'Delete keeps its grey description');
    else assert.equal(r.note, '', `Top-level "${r.label}" must be single-line`);
  }
  const directLabels = root.direct.map((r) => r.label);
  for (const expected of ['Ask', 'Note', 'Remind me', 'Move to…', 'Delete']) {
    assert.ok(directLabels.includes(expected), `Missing top-level "${expected}" in ${directLabels.join(', ')}`);
  }
  // Every mail has Save in its toolbar, so the menu does not repeat it and "Save to notes" stands on its own.
  assert.ok(await page.run(() => Boolean(document.querySelector('[data-mail-toolbar] [data-action="mail-newsletter-save"]:not([data-overflowed])')?.getClientRects().length)), 'Save is in the toolbar');
  assert.ok(directLabels.some((label) => /^Save to (notes|Obsidian)$/.test(label)) && !directLabels.includes('Save…'), directLabels.join(', '));
  assert.ok(directLabels.includes('Pin to Brief') || directLabels.includes('Unpin'));
  assert.ok(directLabels.includes('Mark as read') || directLabels.includes('Mark as unread'));
  assert.equal(root.direct.find((r) => r.label === 'Note')?.key, 'N');
  assert.equal(root.direct.find((r) => r.label.startsWith('Mark as'))?.key, 'M');
  assert.equal(root.direct.find((r) => r.label === 'Pin to Brief' || r.label === 'Unpin')?.key, 'P');
  await assertMenusFit(page, 'Mail root');

  // Verify every second-level and third-level menu is reachable & fits 800px window.
  const remindItems = await openSub(page, 'Remind me', 1);
  assert.ok(remindItems.some((r) => r.label === 'Tomorrow'));
  await assertMenusFit(page, 'Mail Remind me');

  const moveItems = await openSub(page, 'Move to…', 1);
  assert.ok(moveItems.some((r) => r.label === 'Choir'));
  await assertMenusFit(page, 'Mail Move to…');

  // Keyboard navigation: type-ahead, ArrowRight/ArrowLeft, Enter/Escape.
  await page.press('Escape'); // close Move to…
  await page.press('t');
  assert.equal(await page.run(() => document.activeElement?.querySelector('b')?.textContent?.trim()), 'Tune…');
  await page.press('ArrowRight');
  await page.until(() => document.querySelector('.pop[data-menu-level="1"][aria-label="Tune"] button'));
  assert.equal(await page.run(() => document.activeElement?.closest('.pop')?.dataset.menuLevel), '1');
  const tuneLabels = await page.run(() => [...document.querySelectorAll('.pop[data-menu-level="1"] > button')].map((b) => [b.querySelector('b')?.textContent?.trim(), b.querySelector('kbd')?.textContent?.trim() || '']));
  for (const expected of ['More like this', 'Less like this', 'Choose what to see more of', 'Choose what to see less of', 'Make a rule', 'Add to favourites', 'Sender controls…']) {
    assert.ok(tuneLabels.some(([l]) => l === expected), `Tune… missing "${expected}"`);
  }
  assert.ok(tuneLabels.some(([l, k]) => l === 'More like this' && k === '+'));
  assert.ok(tuneLabels.some(([l, k]) => l === 'Less like this' && k === '−'));
  assert.ok(tuneLabels.some(([l]) => l.startsWith('Move to ')), 'Tune… has Move to <lane>');
  await assertMenusFit(page, 'Mail Tune…');

  const reasonsMore = await openSub(page, 'Choose what to see more of', 2);
  assert.ok(reasonsMore.length > 0);
  await assertMenusFit(page, 'Mail Choose more');
  await page.press('ArrowLeft');
  await page.until(() => !document.querySelector('.pop[data-menu-level="2"]'));

  const senderCtrl = await openSub(page, 'Sender controls…', 2);
  assert.ok(senderCtrl.some((r) => r.label === 'Block this sender'));
  await assertMenusFit(page, 'Mail Sender controls…');

  await page.press('ArrowLeft');
  await page.press('ArrowLeft');
  await page.until(() => !document.querySelector('.pop[data-menu-level="1"]'));
  assert.equal(await page.run(() => document.activeElement?.querySelector('b')?.textContent?.trim()), 'Tune…');

  // Type-ahead to View…, Enter opens it, Escape closes only submenu.
  await page.press('v');
  await page.press('Enter');
  await page.until(() => document.querySelector('.pop[data-menu-level="1"][aria-label="View"] button'));
  const viewItems = await page.run(() => [...document.querySelectorAll('.pop[data-menu-level="1"] > button')].map((b) => [b.querySelector('b')?.textContent?.trim(), b.querySelector('kbd')?.textContent?.trim() || '']));
  assert.ok(viewItems.some(([l]) => l === 'Text'));
  assert.ok(viewItems.some(([l, k]) => l === 'Focus' && k === 'F'));
  await assertMenusFit(page, 'Mail View…');
  await page.press('Escape');
  await page.until(() => !document.querySelector('.pop[data-menu-level="1"]'));
  assert.ok(await page.run(() => Boolean(document.querySelector('.pop[data-menu-level="0"]'))));

  // The longer summaries, folded away from a narrow toolbar, stand under View… and still open their own menu.
  const readView = await openSub(page, 'View…', 1);
  assert.ok(readView.some((r) => r.label === 'Longer or detailed note…'), readView.map((r) => r.label).join(', '));
  await page.run(() => [...document.querySelectorAll('.pop[data-menu-level="1"] > button')].find((b) => b.textContent.includes('Longer or detailed note')).click());
  await page.until(() => document.querySelector('.pop[aria-label="Longer or detailed note"] button'));
  await page.press('Escape');
  await page.until(() => !document.querySelector('.pop'));
  await openReaderMenu();

  // Hover opens Privacy… and nested Always private…
  const hoverPt = await page.run(() => {
    const el = document.querySelector('.pop[data-menu-level="0"] > button.has-submenu:last-child');
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await page.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: hoverPt.x, y: hoverPt.y });
  await page.until(() => document.querySelector('.pop[data-menu-level="1"][aria-label="Privacy"] button'));
  const privLabels = await page.run(() => [...document.querySelectorAll('.pop[data-menu-level="1"] > button b')].map((b) => b.textContent.trim()));
  assert.ok(privLabels.includes('Mark as private'));
  assert.ok(privLabels.includes('Always private…'));
  const alwaysItems = await openSub(page, 'Always private…', 2);
  assert.ok(alwaysItems.length > 0);
  await assertMenusFit(page, 'Mail Always private…');

  // Close menu with Escape (levels 2 -> 1 -> 0).
  await page.press('Escape');
  await page.press('Escape');
  await page.press('Escape');
  await page.until(() => !document.querySelector('.pop'));

  // Drive a live action through the new menu (Move to… Choir).
  await openReaderMenu();
  await openSub(page, 'Move to…', 1);
  await page.run(() => [...document.querySelectorAll('.pop[data-menu-level="1"] > button')].find((b) => b.textContent.includes('Choir')).click());
  await page.until(() => document.querySelector('.toast')?.textContent.includes('Moved to Choir'));

  // Newsletter toolbar deduplication: visible Save (Read later) is not repeated in menu.
  if (!(await page.run(() => [...document.querySelectorAll('.item-card')].some((r) => r.textContent.includes('On mending things'))))) {
    await page.run(() => [...document.querySelectorAll('.group-fold')].find((one) => one.textContent.includes('Newsletters'))?.click());
  }
  await openMail('On mending things');
  await page.until(() => document.querySelector('[data-mail-toolbar] [data-action="mail-newsletter-save"]'));
  await openReaderMenu();
  const newsRoot = await inspectRootMenu(page);
  assert.equal(newsRoot.direct.some((r) => r.label.includes('Read later')), false, 'Newsletter toolbar Save not repeated in menu');
  assert.ok(newsRoot.direct.some((r) => /Save to (notes|Obsidian)/.test(r.label)), 'Save to notes remains directly reachable on newsletter');
  const newsView = await openSub(page, 'View…', 1);
  assert.ok(newsView.some((r) => r.label === 'Focus'), 'View… always has Focus, also beside its button');
  await page.press('Escape');
  await page.press('Escape');

  // Mail list row "…" menu has the same grouping.
  await page.run(() => document.querySelector('.item-card [data-menu="item"]').click());
  await page.until(() => document.querySelector('.pop[data-menu-level="0"] button'));
  const mailRow = await inspectRootMenu(page);
  assert.ok(mailRow.direct.length <= 9, `Mail row direct rows ${mailRow.direct.length} <= 9`);
  assert.deepEqual(mailRow.groups.map((g) => g.label), ['Tune…', 'View…', 'Privacy…']);
  for (const r of [...mailRow.direct, ...mailRow.groups]) {
    if (r.label !== 'Delete') assert.equal(r.note, '');
  }
  // A row has no toolbar, so its menu has both ways to save.
  const saveItems = await openSub(page, 'Save…', 1);
  assert.ok(saveItems.some((r) => r.label === 'Save'), JSON.stringify(saveItems));
  assert.ok(saveItems.some((r) => /Save to (notes|Obsidian)/.test(r.label)));
  await assertMenusFit(page, 'Mail Save…');
  await page.run(() => [...document.querySelectorAll('.pop[data-menu-level="1"] > button')].find((b) => b.querySelector('b')?.textContent.trim() === 'Save').click());
  await page.until(() => document.querySelector('.toast')?.textContent.includes('Saved'));
  assert.deepEqual(page.problems, []);
});

test('Feed reader and list row menus: toolbar deduplication, row counts, reachability, and short-window height cap', { skip: NO_BROWSER, timeout: 90_000 }, async (t) => {
  const app = await startListWorld(t, {
    stories: [
      { kind: 'reading', title: 'Winter harbour lighting guide', url: 'https://harbour.example/lights', sourceLabel: 'Harbour Journal', author: 'Mina Solberg', h: 1, body: 'Lanterns along the seawall are checked every autumn.', score: 92 },
      { kind: 'reading', title: 'Coastal ferry repairs complete', url: 'https://coast.example/ferry', sourceLabel: 'Coast Dispatch', author: 'Bram Holt', h: 2, body: 'The ferry returns to service on Monday morning.', score: 85 },
    ],
  });
  const browser = await openBrowser();
  t.after(() => browser.close());

  const page = await browser.page(`${app.origin}/feed`, {
    ...VIEWPORT,
    before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)});`,
  });

  await page.until(() => [...document.querySelectorAll('[data-part="list"] [data-action="select-item"]')].some((el) => el.textContent.includes('Winter harbour lighting guide')));
  await page.run(() => [...document.querySelectorAll('[data-part="list"] [data-action="select-item"]')].find((el) => el.textContent.includes('Winter harbour lighting guide')).click());
  await page.until(() => document.querySelector('[data-part="reader"] [data-reader-toolbar] [data-menu="item"]'));

  // Feed reader omits Save & Done because they are visible in the toolbar right above the menu.
  await page.click('[data-part="reader"] [data-reader-toolbar] [data-menu="item"]');
  await page.until(() => document.querySelector('.pop[data-menu-level="0"] button'));
  const feedRoot = await inspectRootMenu(page);
  assert.ok(feedRoot.direct.length <= 9, `Feed reader direct rows ${feedRoot.direct.length} <= 9`);
  assert.deepEqual(feedRoot.groups.map((g) => g.label), ['Tune…', 'View…', 'Privacy…']);
  for (const r of [...feedRoot.direct, ...feedRoot.groups]) assert.equal(r.note, '');
  const labels = feedRoot.direct.map((r) => r.label);
  assert.equal(labels.includes('Save'), false, 'Toolbar Save not repeated');
  assert.equal(labels.includes('Done'), false, 'Toolbar Done not repeated');
  assert.ok(labels.some((l) => /Save to (notes|Obsidian)/.test(l)), 'Save to notes remains directly reachable');
  await assertMenusFit(page, 'Feed reader root');

  const tune = await openSub(page, 'Tune…', 1);
  for (const expected of ['More like this', 'Less like this', 'Choose what to see more of', 'Choose what to see less of', 'Make a rule', 'Add Harbour Journal to favourites', 'Only Harbour Journal', 'Mute…']) {
    assert.ok(tune.some((r) => r.label === expected), `Feed Tune… missing "${expected}"`);
  }
  const muteItems = await openSub(page, 'Mute…', 2);
  assert.ok(muteItems.some((r) => r.label === 'Mute this feed'));
  await assertMenusFit(page, 'Feed Mute…');
  await page.press('Escape');
  await page.press('Escape');

  const view = await openSub(page, 'View…', 1);
  for (const expected of ['Text', 'Focus', 'Copy original link']) {
    assert.ok(view.some((r) => r.label === expected), `Feed View… missing "${expected}"`);
  }
  await assertMenusFit(page, 'Feed View…');
  await page.press('Escape');

  const priv = await openSub(page, 'Privacy…', 1);
  assert.ok(priv.some((r) => r.label === 'Mark as private'));
  await assertMenusFit(page, 'Feed Privacy…');
  await page.press('Escape');
  await page.press('Escape');

  // Feed list row "…" menu uses the same grouping and includes Save… + Done.
  await page.run(() => document.querySelector('[data-part="list"] [data-menu="item"]').click());
  await page.until(() => document.querySelector('.pop[data-menu-level="0"] button'));
  const feedRow = await inspectRootMenu(page);
  assert.ok(feedRow.direct.length <= 9);
  assert.deepEqual(feedRow.groups.map((g) => g.label), ['Tune…', 'View…', 'Privacy…']);
  assert.ok(feedRow.direct.some((r) => r.label === 'Done'));
  assert.ok(feedRow.direct.some((r) => r.label === 'Save…' || r.label === 'Save'));
  await assertMenusFit(page, 'Feed list row');
  await page.press('Escape');

  // Short viewport height cap & internal scroll (360px tall window).
  await page.call('Emulation.setDeviceMetricsOverride', { width: 1280, height: 360, deviceScaleFactor: 1, mobile: false });
  await page.until(() => window.innerHeight === 360);
  await page.run(() => document.querySelector('[data-part="list"] [data-menu="item"]').click());
  await page.until(() => document.querySelector('.pop[data-menu-level="0"] button'));
  await assertMenusFit(page, '360px window height cap');
  const scroll = await page.run(() => {
    const pop = document.querySelector('.pop[data-menu-level="0"]');
    return { overflowY: getComputedStyle(pop).overflowY, scrollHeight: pop.scrollHeight, clientHeight: pop.clientHeight };
  });
  assert.equal(scroll.overflowY, 'auto');
  assert.ok(scroll.scrollHeight >= scroll.clientHeight);
  await page.press('Escape');
  assert.deepEqual(page.problems, []);
});
