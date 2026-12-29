/** Item 7: Glance empty widgets (World clocks, Countdowns) add entries inline without jumping to Settings. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { NO_BROWSER } from './browser.mjs';
import { openNewPage, openNewServer } from './new-server-helpers.mjs';
import { openPanelTab, selectPanelMenuItem, showGlanceWidget } from './page-helpers.mjs';
import { matchTimeZones } from '../src/panel/dayWidgets.js';
import { renderWidgetEmpty } from '../src/panel/widgets.js';

test('matchTimeZones matches cities from browser time zones without network and excludes existing zones', () => {
  const now = new Date('2026-12-22T14:05:00Z');
  const lisbon = matchTimeZones('lisb', [], now);
  assert.equal(lisbon.length, 1);
  assert.equal(lisbon[0].zone, 'Europe/Lisbon');
  assert.equal(lisbon[0].city, 'Lisbon');
  assert.equal(lisbon[0].time, '14:05');

  // Already-added zones are excluded.
  assert.deepEqual(matchTimeZones('lisb', ['Europe/Lisbon'], now), []);

  // Prefix matches come before substring matches.
  const lon = matchTimeZones('lon', [], now);
  assert.ok(lon.length >= 1);
  assert.equal(lon[0].city, 'London');

  // Blank or nonsense queries return nothing.
  assert.deepEqual(matchTimeZones('', [], now), []);
  assert.deepEqual(matchTimeZones('   ', [], now), []);
  assert.deepEqual(matchTimeZones('zzzznotacity', [], now), []);
});

test('empty Glance widgets that open Settings say so explicitly in their button label', () => {
  const base = { isReadOnly: false, places: [] };
  for (const id of ['next', 'month', 'weather', 'bonsai', 'note', 'ai']) {
    const html = renderWidgetEmpty(base, id);
    assert.match(html, /data-action="open-setting"/, `${id} keeps its Settings link`);
    assert.match(html, /in Settings<\/button>/, `${id} button says where it goes`);
  }
  for (const [id, label] of [['clocks', 'Add a city'], ['countdowns', 'Add a day']]) {
    const html = renderWidgetEmpty(base, id);
    assert.match(html, new RegExp(`data-action="widget-inline-open" data-id="${id}"[^>]*>${label}<\\/button>`));
  }
});

test('browser: add and remove World clocks and Countdowns in place in Glance, staying in sync with Settings', { skip: NO_BROWSER, timeout: 90_000 }, async (t) => {
  const server = await openNewServer(t);
  const page = await openNewPage(t, server, '/feed', {
    width: 1440,
    height: 900,
    before: `
      window.__fetchUrls = [];
      const origFetch = window.fetch.bind(window);
      window.fetch = (...args) => {
        window.__fetchUrls.push(String(typeof args[0] === 'string' ? args[0] : args[0]?.url || ''));
        return origFetch(...args);
      };
    `,
  });

  await openPanelTab(page, 'glance');
  await showGlanceWidget(page, 'World clocks');
  // Exit Glance edit mode so steps 1–3 verify normal mode.
  await page.click('[data-action="edit-glance"]');
  await page.until(() => document.querySelector('[data-action="edit-glance"]')?.textContent.trim() === 'Edit');
  await page.until(() => document.querySelector('[data-widget="clocks"] [data-action="widget-inline-open"]'));

  // 1. Clicking "Add a city" opens an inline field without leaving Feed.
  await page.click('[data-widget="clocks"] [data-action="widget-inline-open"]');
  await page.until(() => document.activeElement?.id === 'glance-clock-input');
  assert.equal(await page.run(() => location.pathname), '/feed');

  // Typing matches cities with zero network requests and fits narrow Glance width.
  const fetchesBefore = await page.run(() => window.__fetchUrls.length);
  await page.call('Input.insertText', { text: 'lisb' });
  await page.until(() => document.querySelector('.widget-clock-match[data-zone="Europe/Lisbon"]'));
  const matchInfo = await page.run(() => {
    const widget = document.querySelector('[data-widget="clocks"]');
    const match = widget.querySelector('.widget-clock-match[data-zone="Europe/Lisbon"]');
    return {
      text: match.textContent.trim(),
      fetches: window.__fetchUrls.length,
      widgetWidth: Math.round(widget.getBoundingClientRect().width),
      overflow: widget.scrollWidth > widget.clientWidth,
    };
  });
  assert.match(matchInfo.text, /^Lisbon · \d{2}:\d{2}$/);
  assert.equal(matchInfo.fetches, fetchesBefore, 'typing a city makes no network requests');
  assert.equal(matchInfo.overflow, false, `inline city editor fits narrow widget (${matchInfo.widgetWidth}px)`);

  // Escape cancels and returns to "Add a city".
  await page.press('Escape');
  await page.until(() => document.querySelector('[data-widget="clocks"] [data-action="widget-inline-open"]') && !document.querySelector('#glance-clock-input'));
  assert.equal(await page.run(() => location.pathname), '/feed');

  // 2. Re-open, type "lisb", press Enter to add Lisbon without leaving Feed.
  await page.click('[data-widget="clocks"] [data-action="widget-inline-open"]');
  await page.until(() => document.activeElement?.id === 'glance-clock-input');
  await page.call('Input.insertText', { text: 'lisb' });
  await page.until(() => document.querySelector('.widget-clock-match[data-zone="Europe/Lisbon"]'));
  await page.press('Enter');
  await page.until(() => {
    const row = document.querySelector('[data-widget="clocks"] .widget-item-row');
    return row && /Lisbon/.test(row.textContent) && !document.querySelector('#glance-clock-input');
  });
  assert.equal(await page.run(() => location.pathname), '/feed');

  // 3. With a city present in normal mode, the widget "…" menu offers "Add a city".
  await page.click('[data-widget="clocks"] [data-menu="widget"]');
  await selectPanelMenuItem(page, 'Add a city');
  await page.until(() => document.activeElement?.id === 'glance-clock-input');
  await page.call('Input.insertText', { text: 'toky' });
  await page.until(() => document.querySelector('.widget-clock-match[data-zone="Asia/Tokyo"]'));
  await page.click('.widget-clock-match[data-zone="Asia/Tokyo"]');
  await page.until(() => {
    const text = document.querySelector('[data-widget="clocks"]')?.textContent || '';
    return /Lisbon/.test(text) && /Tokyo/.test(text) && !document.querySelector('#glance-clock-input');
  });

  // 4. Works in Glance edit mode too.
  await page.click('[data-action="edit-glance"]');
  await page.until(() => document.querySelector('[data-action="edit-glance"]')?.textContent.trim() === 'Done');
  await page.click('[data-widget="clocks"] [data-menu="widget"]');
  await selectPanelMenuItem(page, 'Add a city');
  await page.until(() => document.activeElement?.id === 'glance-clock-input');
  await page.call('Input.insertText', { text: 'paris' });
  await page.until(() => document.querySelector('.widget-clock-match[data-zone="Europe/Paris"]'));
  await page.press('Enter');
  await page.until(() => /Paris/.test(document.querySelector('[data-widget="clocks"]')?.textContent || ''));
  await page.click('[data-action="edit-glance"]');
  await page.until(() => document.querySelector('[data-action="edit-glance"]')?.textContent.trim() === 'Edit');

  // 5. Remove Paris inline in Glance, then verify Settings shows Lisbon and Tokyo (not Paris).
  await page.click('[data-widget="clocks"] [data-action="remove-clock"][aria-label="Remove Paris"]');
  await page.until(() => !/Paris/.test(document.querySelector('[data-widget="clocks"]')?.textContent || ''));

  // Open Settings › Clocks via the widget's "…" menu ("Open in Settings") and verify sync.
  await page.click('[data-widget="clocks"] [data-menu="widget"]');
  await selectPanelMenuItem(page, 'Open in Settings');
  await page.until(() => document.querySelector('#clock-form'));
  const settingsClocks = await page.run(() => {
    const section = document.querySelector('#clock-form').closest('.setting, .settings-group, section');
    return [...section.querySelectorAll('li')].map((li) => li.textContent.trim()).join('\n');
  });
  assert.match(settingsClocks, /Lisbon/);
  assert.match(settingsClocks, /Tokyo/);
  assert.doesNotMatch(settingsClocks, /Paris/);

  // 6. Return to Feed and test Countdowns inline add & remove.
  await page.click('[data-action="nav"][data-section="feed"]');
  await page.until(() => location.pathname === '/feed');
  await showGlanceWidget(page, 'Countdown');
  await page.click('[data-action="edit-glance"]');
  await page.until(() => document.querySelector('[data-action="edit-glance"]')?.textContent.trim() === 'Edit');
  await page.until(() => document.querySelector('[data-widget="countdowns"] [data-action="widget-inline-open"]'));
  await page.click('[data-widget="countdowns"] [data-action="widget-inline-open"]');
  await page.until(() => document.querySelector('[data-widget="countdowns"] form[data-form="glance-countdown-form"]'));
  assert.equal(await page.run(() => location.pathname), '/feed');

  const countdownFits = await page.run(() => {
    const widget = document.querySelector('[data-widget="countdowns"]');
    return widget.scrollWidth <= widget.clientWidth;
  });
  assert.equal(countdownFits, true, 'countdown inline form fits narrow Glance width');

  await page.run(() => {
    const form = document.querySelector('form[data-form="glance-countdown-form"]');
    form.elements.name.value = 'Launch day';
    form.elements.day.value = '2028-06-15';
  });
  await page.click('form[data-form="glance-countdown-form"] button[type="submit"]');
  await page.until(() => /Launch day/.test(document.querySelector('[data-widget="countdowns"]')?.textContent || ''));
  assert.equal(await page.run(() => location.pathname), '/feed');

  // Remove Launch day inline.
  await page.click('[data-widget="countdowns"] [data-action="remove-countdown"][aria-label="Remove Launch day"]');
  await page.until(() => document.querySelector('[data-widget="countdowns"] [data-action="widget-inline-open"]'));

  assert.deepEqual(page.problems, []);
});
