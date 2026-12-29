/** Light or dark: as the device, or what the person chose, with the look they chose for each. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { createLayoutModule } from '../server/modules/layout/index.mjs';
import { appearanceOf, AVAILABLE_THEMES, DEFAULT_LOOKS, looksOf, shownTheme } from '../src/shared/themes.js';
import { DEFAULT_SERVER_LAYOUT, parseServerLayout } from '../src/state/customization.js';
import { NO_BROWSER } from './browser.mjs';
import { openNewPage, openNewServer } from './new-server-helpers.mjs';
import { openDemo } from './page-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';
import { tempDir } from './server-sources-helpers.mjs';

const skip = NO_BROWSER;
const isTheme = (id) => document.documentElement.dataset.theme === id;
/** As a person does it: the label in the list of the setting. */
const choose = (page, id, label) => page.run((id, label) => {
  const select = document.getElementById(`control-${id}`);
  select.value = [...select.options].find((option) => option.textContent === label).value;
  select.dispatchEvent(new Event('change', { bubbles: true }));
}, id, label);

test('what is shown comes from the choice, the device and the look of each', () => {
  assert.deepEqual(AVAILABLE_THEMES.map(t => t.id), ['light', 'paper', 'black', 'graphite']);
  assert.equal(shownTheme({ theme: 'latte' }), 'light');
  assert.equal(shownTheme({ theme: 'macchiato' }), 'graphite');
  const looks = { light: 'paper', dark: 'mocha' };
  const shown = (theme, isDeviceDark) => shownTheme({ theme, looks, isDeviceDark });
  assert.deepEqual([shown('computer', false), shown('computer', true), shown('graphite', false), shown('light', true)], ['paper', 'graphite', 'graphite', 'light']);
  assert.deepEqual(looksOf({ theme: 'graphite', looks }), { light: 'paper', dark: 'graphite' });
  assert.deepEqual(['computer', 'paper', 'black'].map((theme) => appearanceOf({ theme })), ['computer', 'light', 'dark']);
  assert.throws(() => parseServerLayout({ looks: { light: 'mocha', dark: 'black' } }), /light look and a dark look/);
  assert.equal(DEFAULT_SERVER_LAYOUT.theme, 'computer');
});

test('the page follows the device, also while it changes, until the person chooses', { skip }, async (t) => {
  const demo = await openDemo(t);
  const page = await demo.page('/', { isDark: true });
  assert.ok(await page.run(isTheme, 'black'));
  assert.ok(await page.run(async () => {
    const [font] = await document.fonts.load('600 16px Geist');
    return font?.status === 'loaded';
  }), 'Geist loads from the app without an external font request');
  await page.media({ 'prefers-color-scheme': 'light' });
  await page.until(isTheme, 'light');
  await page.goTo(`${demo.origin}/settings#modules.theme`);
  await page.until(() => document.querySelector('#control-modules\\.theme'));
  for (const kind of ['light', 'dark']) {
    const choices = await page.run((kind) => [...document.getElementById('control-modules.' + kind + 'Look').options].map(o => o.value), kind);
    assert.deepEqual(choices, AVAILABLE_THEMES.filter(t => t.kind === kind).map(t => t.id));
  }
  await choose(page, 'modules.darkLook', 'Harbour');
  assert.ok(await page.run(isTheme, 'light'), 'the look of dark changes nothing while it is light');
  await choose(page, 'modules.lightLook', 'Mist');
  await page.until(isTheme, 'paper');
  await page.media({ 'prefers-color-scheme': 'dark' });
  await page.until(isTheme, 'graphite');
  await choose(page, 'modules.theme', 'Light');
  await page.until(isTheme, 'paper');
  await page.run(() => location.reload());
  await page.until(() => document.querySelector('.item-card, .settings-body'));
  assert.ok(await page.run(isTheme, 'paper'), 'a choice stays, whatever the device does');
});

test('the server keeps the choice for every browser, and each change can be undone', { skip }, async (t) => {
  const server = await openNewServer(t);
  const page = await openNewPage(t, server, '/settings#modules.theme', { isDark: true });
  await page.until(isTheme, 'black');
  assert.ok(await page.run(async () => {
    const response = await fetch('/assets/Geist-Variable.woff2');
    return response.ok && response.headers.get('content-type') === 'font/woff2';
  }), 'the local worker serves the bundled font');
  await page.until(() => document.querySelector('#control-modules\\.darkLook'));
  await choose(page, 'modules.darkLook', 'Harbour');
  await page.until(isTheme, 'graphite');
  const layout = async () => (await server.person('/api/items')).body.modules.layout;
  const end = Date.now() + 20_000;
  let current = await layout();
  while ((current.looks.dark !== 'graphite' || !current.versions.length) && Date.now() < end) {
    await new Promise((resolve) => setTimeout(resolve, 40));
    current = await layout();
  }
  const { theme, looks, versions } = current;
  assert.ok(versions.length > 0, `expected layout change to be saved on server, got looks=${JSON.stringify(looks)}`);
  assert.deepEqual([theme, looks, versions[0].label], ['computer', { light: 'light', dark: 'graphite' }, 'Chose Harbour for when it is dark']);
  await server.person('/api/layout/undo', { id: versions[0].id });
  assert.deepEqual((await layout()).looks, DEFAULT_LOOKS);
});

test('a layout from before follows the device, unless someone chose its theme', async (t) => {
  const old = { sections: [...DEFAULT_SERVER_LAYOUT.sections], theme: 'light', textSize: 'large', interests: ['boats'], less: [] };
  const version = (fields) => ({ id: 1, at: Date.now(), by: 'page', label: 'A change', fields, before: { ...old, textSize: 'normal' } });
  const open = async (layout, fields) => {
    const dataDir = await tempDir(t);
    await fs.mkdir(path.join(dataDir, 'modules'), { recursive: true });
    await fs.writeFile(path.join(dataDir, 'modules', 'layout.json'), JSON.stringify({ format: 'counterphase-layout-1', saved: true, seq: 1, layout, last: null, versions: [version(fields)], suggestions: [] }));
    const server = await openReaders(t, { dataDir, modules: [createLayoutModule()] });
    return (await server.person('/api/items')).body.modules.layout;
  };
  const never = await open(old, ['textSize']);
  assert.deepEqual([never.theme, never.looks, never.textSize, never.interests, never.versions.length], ['computer', DEFAULT_LOOKS, 'large', ['boats'], 1]);
  assert.equal((await open(old, ['theme'])).theme, 'light');
  assert.equal((await open({ ...old, theme: 'mocha' }, ['textSize'])).theme, 'mocha');
});
