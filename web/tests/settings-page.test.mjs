/** Every section of Settings as a person has it with mail, a calendar and rules: at each width, with large text, and by keyboard. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { createCalendarModule } from '../server/modules/calendar/index.mjs';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { aiStandIn, startMailPage } from './mail-page-helpers.mjs';
import { DAV_PASSWORD, DAV_USER, startCalendarServer } from './server-calendar-helpers.mjs';
import { fakeCredentials } from './server-mail-helpers.mjs';

const CALENDARS = [{ path: 'home', name: 'Home', color: '#2c9065', events: {} }, { path: 'days', name: 'Birthdays and other days that the whole family wants to remember', color: '#d1533f', readOnly: true, events: {} }];

export async function openFullSettings(t, size = {}) {
  const dav = await startCalendarServer(t, { calendars: CALENDARS });
  const server = await startMailPage({ modules: [aiStandIn(), createCalendarModule({ credentials: fakeCredentials(), tickMs: 200, transport: dav.transport })] });
  t.after(() => server.close());
  await server.call('calendar/accounts', { kind: 'dav', ai: 'none', url: 'caldav.example.org', user: DAV_USER, password: DAV_PASSWORD, label: 'Ada' });
  const browser = await openBrowser();
  t.after(() => browser.close());
  const page = await browser.page(`${server.origin}/settings`, { ...size, before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(server.token)})` });
  await page.until(() => document.querySelector('.settings-sections button[data-id="data"]') && document.querySelector('.settings-sections button[data-id="mail"]'));
  return { server, page };
}

const sectionsOf = (page) => page.run(() => [...document.querySelectorAll('.settings-sections button')].map((button) => button.dataset.id));
const open = async (page, id) => {
  await page.run((section) => document.querySelector(`.settings-sections [data-id="${section}"]`).click(), id);
  await page.until((section) => location.hash === `#${section}`, id);
  if (id === 'data') await page.until(() => document.querySelector('.space-list li'));
};

/** What sticks out of the page, or out of its own box. */
const tooWide = () => {
  const name = (element) => `${element.tagName.toLowerCase()}#${element.id || element.className} “${element.textContent.trim().slice(0, 30)}”`;
  const body = document.querySelector('.settings-body');
  const edge = Math.min(innerWidth, body.getBoundingClientRect().right) + 1;
  const out = [...body.querySelectorAll('*')].filter((element) => element.getClientRects().length && !element.closest('svg') && (!element.closest('.usage-table') || element.matches('.usage-table')) && !element.matches('.sr-only, option') && element.getBoundingClientRect().right > edge);
  const cut = [...body.querySelectorAll('b, span, p, button, a')].filter((element) => element.getClientRects().length && !element.matches('.sr-only') && getComputedStyle(element).overflow === 'hidden' && element.scrollWidth > element.clientWidth + 1);
  const isPageWide = document.documentElement.scrollWidth > innerWidth + 1;
  return [...(isPageWide ? ['the page scrolls sideways'] : []), ...out.slice(0, 4).map(name), ...cut.slice(0, 4).map((element) => `cut off: ${name(element)}`)];
};

for (const [title, size, scale] of [['laptop', { width: 1440, height: 900 }, 1], ['phone', { width: 390, height: 844 }, 1], ['laptop, everything at 200%', { width: 720, height: 450, isPhone: false }, 1], ['laptop, text at 200%', { width: 1440, height: 900 }, 2], ['phone, text at 200%', { width: 390, height: 844 }, 2]]) {
  test(`no section sticks out: ${title}`, { skip: NO_BROWSER, timeout: 120_000 }, async (t) => {
    const { page } = await openFullSettings(t, size);
    if (scale > 1) await page.run((times) => void (document.documentElement.style.fontSize = `${times * 100}%`), scale);
    const wrong = {};
    for (const id of await sectionsOf(page)) {
      await open(page, id);
      const found = await page.run(tooWide);
      if (found.length) wrong[id] = found;
    }
    for (const query of ['how long is mail kept', 'podcast zebra']) {
      await page.run(() => document.getElementById('settings-search').select());
      await page.run(() => document.getElementById('settings-search').focus());
      await page.type(query);
      await page.until(() => document.querySelector('.setting-open'));
      const found = await page.run(tooWide);
      if (found.length) wrong[query] = found;
    }
    assert.deepEqual(wrong, {});
    assert.deepEqual(page.problems, []);
  });
}

test('Tab reaches every control of every section, and shows where it is', { skip: NO_BROWSER, timeout: 120_000 }, async (t) => {
  const { page } = await openFullSettings(t);
  for (const id of await sectionsOf(page)) {
    await open(page, id);
    const all = await page.run((section) => {
      document.querySelectorAll('.settings-body .settings-more').forEach((details) => { details.open = true; });
      document.querySelector(`.settings-sections [data-id="${section}"]`).focus();
      // Only the selected radio in a native group is a Tab stop. Arrows move within the group.
      return [...document.querySelectorAll('.settings-body :is(button, select, input, textarea, a[href]):enabled, .settings-body a[href]')].filter((element) => element.getClientRects().length && element.tabIndex >= 0 && !element.matches('.usage-picker input:not(:checked)')).map((element, at) => (element.dataset.walk = String(at)));
    }, id);
    const reached = new Set();
    const unseen = [];
    for (let i = 0; i < all.length + (await sectionsOf(page)).length + 8; i += 1) {
      await page.press('Tab');
      const { walk, name, isSeen } = await page.run(() => {
        const element = document.activeElement;
        const { outlineStyle, outlineWidth, boxShadow } = getComputedStyle(element);
        const field = element.closest('.field');
        const around = field && getComputedStyle(field);
        return { walk: element.dataset.walk, name: element.id || element.textContent.trim().slice(0, 30), isSeen: (outlineStyle !== 'none' && parseFloat(outlineWidth) > 0) || boxShadow !== 'none' || (around && (around.boxShadow !== 'none' || around.outlineStyle !== 'none')) };
      });
      if (walk === undefined) continue;
      reached.add(walk);
      if (!isSeen) unseen.push(name);
    }
    assert.deepEqual(all.filter((walk) => !reached.has(walk)), [], `${id}: not reached`);
    assert.deepEqual(unseen, [], `${id}: the focus does not show`);
  }
});

test('Settings index, usage periods and monthly limit in Chromium', { skip: NO_BROWSER }, async (t) => {
  const { server, page } = await openFullSettings(t);
  const captures = process.env.SETTINGS_CAPTURES;
  await server.call('brief/choices', { name: 'Ada' });
  await page.until(() => document.querySelector('.profile-initial')?.textContent === 'A');
  await page.click('[data-menu="phone-places"]');
  await page.until(() => document.querySelector('.pop-text')?.textContent.includes('Ada'));
  await page.press('Escape');

  if (captures) await page.picture(`${captures}/settings-1440.png`);
  await open(page, 'ai');
  await page.until(() => document.querySelectorAll('.settings-roles section').length === 3);
  if (captures) await page.picture(`${captures}/intelligence-1440.png`);
  await page.until(() => document.querySelector('#intelligence-mode'));
  await page.run(() => {
    const mode = document.querySelector('#intelligence-mode');
    mode.value = JSON.stringify('custom');
    mode.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.until(() => document.querySelector('#inline-role-sorting option[value^="{"]'));
  await page.run(() => {
    const select = document.querySelector('#inline-role-sorting');
    select.value = [...select.options].find(({ value }) => value.startsWith('{')).value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.until(() => document.querySelector('.settings-body [role="status"]')?.textContent === 'Saved');
  assert.equal((await server.call('ai/choices')).roles.sorting.cli, 'claude');

  const setMode = async (name) => {
    await page.run((value) => {
      const mode = document.querySelector('#intelligence-mode');
      mode.value = JSON.stringify(value);
      mode.dispatchEvent(new Event('change', { bubbles: true }));
    }, name);
    await page.until(() => document.querySelector('#intelligence-mode')?.closest('.setting').querySelector('[role="status"]')?.textContent === 'Saved');
  };
  await setMode('recommended');
  assert.equal((await server.call('ai/choices')).roles.sorting, null);
  assert.equal(await page.run(() => Boolean(document.querySelector('#inline-role-sorting'))), false);
  await setMode('custom');
  assert.equal((await server.call('ai/choices')).roles.sorting.cli, 'claude');

  await page.run(() => location.reload());
  await page.until(() => JSON.parse(document.querySelector('#inline-role-sorting')?.value || 'null')?.cli === 'claude');
  await page.run(() => {
    const select = document.querySelector('#inline-role-sorting');
    const invalid = JSON.stringify({ type: 'invalid' });
    select.add(new Option('Invalid provider', invalid, true, true));
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.until(() => {
    const select = document.querySelector('#inline-role-sorting');
    return select?.closest('.setting').querySelector('[role="status"]')?.textContent
      && JSON.parse(select.value || 'null')?.cli === 'claude';
  });
  assert.equal((await server.call('ai/choices')).roles.sorting.cli, 'claude');

  await open(page, 'usage');
  await page.until(() => document.querySelector('.usage-column[tabindex="0"]'));
  await page.run(() => document.querySelector('.usage-picker input:checked').focus());
  await page.press('ArrowRight');
  await page.until(() => document.querySelector('.usage-period-2').getClientRects().length);
  await page.press('ArrowRight');
  await page.until(() => document.querySelector('.usage-period-0').getClientRects().length);
  await page.run(() => {
    const form = document.querySelector('[data-form="usage-limit"]');
    form.elements.monthly.value = '12';
    form.requestSubmit();
  });
  await page.until(() => document.querySelector('[data-form="usage-limit"] [role="status"]')?.textContent === 'Saved');
  assert.equal((await server.call('ai/choices')).budget.monthly, 12);
  if (captures) await page.picture(`${captures}/usage-1440.png`);
  await page.resize(390, 844);
  assert.equal(await page.run(() => document.documentElement.scrollWidth > innerWidth), false);
  if (captures) await page.picture(`${captures}/usage-390.png`);
  await open(page, 'ai');
  if (captures) await page.picture(`${captures}/intelligence-390.png`);
  await page.click('[data-action="settings-index"]');
  await page.until(() => !location.hash && document.querySelector('.settings-layout.is-index'));
  if (captures) await page.picture(`${captures}/settings-390.png`);
  const rejectedChoice = (problem) => /status of 400 .*\/api\/ai\/choices$/.test(problem);
  assert.equal(page.problems.filter(rejectedChoice).length, 1);
  assert.deepEqual(page.problems.filter((problem) => !rejectedChoice(problem)), []);
});
