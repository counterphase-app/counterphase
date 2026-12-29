import { openBrowser } from './browser.mjs';
import { createStaticServer } from '../serve.mjs';

/** The demo in a real browser. Invented data only. */
export async function openDemo(t) {
  const server = createStaticServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const browser = await openBrowser();
  t.after(async () => {
    await browser.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  return {
    origin,
    async page(path = '/', options) {
      const page = await browser.page(origin + path, options);
      await page.until(() => document.querySelector('[data-action="select-item"], .item-card'));
      return page;
    },
  };
}

/** The page of a server from `openReaders`, already let in. */
export async function openServerPage(t, { origin, token }, path = '/', size = {}) {
  const browser = await openBrowser();
  t.after(() => browser.close());
  const page = await browser.page(origin + path, { ...size, before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(token)})` });
  await page.until(() => document.querySelector('[data-action="select-item"], .item-card, .settings-body, [data-brief-board]'));
  return page;
}

export async function selectPanelMenuItem(page, label) {
  const selector = await page.until((label) => {
    const item = [...document.querySelectorAll('[role="menu"] [data-index]')].find((entry) => entry.querySelector('b')?.textContent.trim() === label);
    // A submenu counts from nought again, so name its menu too.
    const level = item?.closest('[data-menu-level]')?.dataset.menuLevel;
    return item && `[role="menu"]${level ? `[data-menu-level="${level}"]` : ''} [data-index="${item.dataset.index}"]`;
  }, label);
  await page.click(selector);
}

export async function showGlanceWidget(page, name) {
  await openPanelTab(page, 'glance');
  if (!await page.run(() => Boolean(document.querySelector('.add-widget')))) await page.click('[data-action="edit-glance"]');
  await page.click('.add-widget');
  await selectPanelMenuItem(page, name);
}

/**
 * Opens a panel tab. The designed pages leave no rail while the panel is closed (design of 21 December): the top-bar
 * Panel button opens it, on a phone the Panel menu does. Pages that still have a rail use it.
 */
export async function openPanelTab(page, tab) {
  const rail = await page.run((tab) => [...document.querySelectorAll(`:is(.panel-rail, .rail, .route-design-rail) [data-tab="${tab}"]`)].some((one) => one.getClientRects().length), tab);
  if (rail) return page.click(`:is(.panel-rail, .rail, .route-design-rail) [data-tab="${tab}"]`);
  const shown = () => page.run((tab) => [...document.querySelectorAll(`[role="tab"][data-tab="${tab}"], .ask .ah [data-tab="${tab}"]`)].find((one) => one.getClientRects().length)?.matches('[aria-selected="true"], .on'), tab);
  if (await shown()) return undefined;
  const tabVisible = () => page.run((tab) => [...document.querySelectorAll(`[role="tab"][data-tab="${tab}"], .ask .ah [data-tab="${tab}"]`)].some((one) => one.getClientRects().length), tab);
  if (!await tabVisible()) {
    const toggle = await page.run(() => ['.sb .panel-toggle', '.hd .panel-toggle'].find((css) => document.querySelector(css)?.getClientRects().length));
    if (toggle) {
      await page.click(toggle);
    } else {
      await page.click('.route-design-tabs [data-action="toggle-panel"]');
      const label = { glance: 'Glance', summary: 'Context', ask: 'Ask', tracking: 'Tracking' }[tab] || tab;
      const index = await page.until((label) => [...document.querySelectorAll('[role="menuitem"]')].find((one) => one.textContent.trim().startsWith(label))?.dataset.index, label);
      await page.click(`[role="menuitem"][data-index="${index}"]`);
      return undefined;
    }
    await page.until((tab) => [...document.querySelectorAll(`[role="tab"][data-tab="${tab}"], .ask .ah [data-tab="${tab}"]`)].some((one) => one.getClientRects().length), tab);
  }
  const selector = await page.until((tab) => {
    const one = [...document.querySelectorAll(`[role="tab"][data-tab="${tab}"], .ask .ah [data-tab="${tab}"]`)].find((node) => node.getClientRects().length);
    return one && (one.id ? `#${CSS.escape(one.id)}` : `.ask .ah [data-tab="${tab}"]`);
  }, tab);
  if (!await shown()) await page.click(selector);
  return undefined;
}

/** Priority or Newest in Feed: the sort menu on the designed pages, the look buttons elsewhere. */
export async function sortFeed(page, look) {
  const label = { priority: 'Priority', list: 'Newest', newest: 'Newest' }[look] || look;
  const button = await page.run((look) => [...document.querySelectorAll(`[data-action="feed-look"][data-look="${look}"]`)].some((one) => one.getClientRects().length), look);
  if (button) return page.click(`[data-action="feed-look"][data-look="${look}"]`);
  await page.until(() => document.querySelector('.feed-sort')?.getClientRects().length);
  if (await page.run((label) => document.querySelector('.feed-sort').textContent.includes(label), label)) return undefined;
  await page.click('.feed-sort');
  const index = await page.until((label) => [...document.querySelectorAll('[role^="menuitem"]')].find((one) => one.textContent.trim().startsWith(label))?.dataset.index, label);
  await page.click(`[role^="menuitem"][data-index="${index}"]`);
  await page.until((label) => document.querySelector('.feed-sort')?.textContent.includes(label), label);
  return undefined;
}

/** Mail's Priority/Newest buttons became one Sort menu (design of 21 December). */
export async function sortMail(page, look) {
  const label = { inbox: 'Priority', priority: 'Priority', newest: 'Newest' }[look] || look;
  const button = await page.run((look) => [...document.querySelectorAll(`[data-action="mail-inbox-look"][data-look="${look}"]`)].some((one) => one.getClientRects().length), look);
  if (button) return page.click(`[data-action="mail-inbox-look"][data-look="${look}"]`);
  await page.until(() => document.querySelector('.mail-sort')?.getClientRects().length);
  if (await page.run((label) => document.querySelector('.mail-sort').getAttribute('aria-label') === `Sort: ${label}`, label)) return undefined;
  await page.click('.mail-sort');
  const index = await page.until((label) => [...document.querySelectorAll('[role^="menuitem"]')].find((one) => one.textContent.trim().startsWith(label))?.dataset.index, label);
  await page.click(`[role^="menuitem"][data-index="${index}"]`);
  await page.until((label) => document.querySelector('.mail-sort')?.getAttribute('aria-label') === `Sort: ${label}`, label);
  return undefined;
}

/** Mail opens in List now (design of 21 December); tests about reply cards choose Cards first. */
export async function mailInCards(page) {
  await page.until(() => document.querySelector('[data-action="mail-presentation"][data-view="cards"]')?.getClientRects().length);
  if (await page.run(() => document.querySelector('[data-action="mail-presentation"][data-view="cards"]').getAttribute('aria-pressed') === 'true')) return undefined;
  await page.click('[data-action="mail-presentation"][data-view="cards"]');
  await page.until(() => document.querySelector('[data-action="mail-presentation"][data-view="cards"]')?.getAttribute('aria-pressed') === 'true');
  return undefined;
}
