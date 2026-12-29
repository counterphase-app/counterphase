/** Reminders from an outside app as rows a person can read: Brief, Agenda and Glance, light and black. Invented reminders only. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { NO_BROWSER, openBrowser } from './browser.mjs';
import { FEED_URL } from './fixtures/task-apps-standins.mjs';

const at = (file) => fileURLToPath(new URL(file, import.meta.url));
const SESSION_KEY = 'counterphase.web.server.token.v1';

async function serve(cleanup, root) {
  const child = spawn(process.execPath, ['--import', at('./fixtures/task-apps-standins.mjs'), '--import', at('./fixtures/reminders-rows-standins.mjs'),
    at('../counterphase.mjs'), 'serve', '--no-open', '--port=0'], {
    env: { PATH: path.dirname(process.execPath), HOME: root, TMPDIR: root, COUNTERPHASE_DATA_DIR: path.join(root, 'data'),
      COUNTERPHASE_TASK_APPS_STANDINS: '1', COUNTERPHASE_REMINDERS_STANDINS: '1', COUNTERPHASE_REMINDERS_REFUSE: 'r-o3' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.resume();
  const closed = once(child, 'close');
  cleanup.defer(async () => { child.kill('SIGTERM'); await closed; });
  let output = '';
  for await (const chunk of child.stdout.iterator({ destroyOnReturn: false })) {
    output += chunk;
    const found = /It works once: (https?:\/\/[^\s]+)\r?\n/.exec(output);
    if (found) return new URL(found[1]);
  }
  throw new Error('The server did not print its address.');
}

/** Each row as it is on the screen: height, and per text its width and its contrast with what is behind it. */
function measure(rowSelector, textSelector) {
  const paint = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const rgba = (colour) => {
    paint.clearRect(0, 0, 1, 1);
    paint.fillStyle = colour;
    paint.fillRect(0, 0, 1, 1);
    return [...paint.getImageData(0, 0, 1, 1).data];
  };
  const light = ([r, g, b]) => [r, g, b].map((one) => one / 255).map((one) => (one <= 0.04045 ? one / 12.92 : ((one + 0.055) / 1.055) ** 2.4))
    .reduce((sum, one, index) => sum + one * [0.2126, 0.7152, 0.0722][index], 0);
  const behind = (element) => {
    for (let one = element; one; one = one.parentElement) {
      const colour = rgba(getComputedStyle(one).backgroundColor);
      if (colour[3] === 255) return colour;
    }
    return [255, 255, 255];
  };
  return [...document.querySelectorAll(rowSelector)].map((row) => ({
    height: row.getBoundingClientRect().height,
    texts: [...row.querySelectorAll(textSelector)].map((element) => {
      const [a, b] = [light(rgba(getComputedStyle(element).color)), light(behind(element))].sort((x, y) => y - x);
      return { text: element.textContent.trim(), width: element.getBoundingClientRect().width, contrast: (a + 0.05) / (b + 0.05) };
    }),
  }));
}

function check(rows, where, [least, most]) {
  for (const { height, texts } of rows) {
    assert.ok(height >= least && height <= most, `${where}: "${texts[0]?.text}" is ${height} px high`);
    assert.equal(texts.length, 2, `${where}: a title and one quiet line`);
    for (const { text, width, contrast } of texts) {
      assert.ok(text && width > 90, `${where}: "${text}" has ${width} px`);
      assert.ok(contrast >= 4.5, `${where}: "${text}" has contrast ${contrast.toFixed(2)}`);
      assert.ok(!text.includes('Note line'), `${where}: no notes in the list`);
    }
  }
}

test('Apple Reminders rows: readable and compact in both themes, five and "All 9", a tick completes', { skip: NO_BROWSER, timeout: 90_000 }, async () => {
  await using cleanup = new AsyncDisposableStack();
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-rem-rows-'));
  cleanup.defer(() => fs.rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const { origin, hash } = await serve(cleanup, root);
  const session = await fetch(`${origin}/api/session`, { method: 'POST', headers: { Origin: origin, 'X-Counterphase-Launch': hash.slice('#cap='.length) } });
  const { token } = await session.json();
  const call = async (route, body) => {
    const res = await fetch(`${origin}/api/${route}`, { method: 'POST',
      headers: { Origin: origin, 'X-Counterphase-Token': token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.ok(res.ok, `${route} -> ${res.status}`);
  };
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  await call('start/import', { text: `<opml version="2.0"><body><outline text="Harbour Gazette" xmlUrl="${FEED_URL}"/></body></opml>` });
  await call('start/begin', { feeds: [FEED_URL], ai: { type: 'local', server: 'ollama', model: 'fixture-model' } });
  await call('start/finish', {});
  await call('refresh', {});
  await call('reminders/add', { title: 'Check the bilge pump', zone });
  await call('task-apps/apple-reminders/connect', { zone }); // answered by the stand-in

  const browser = await openBrowser({ flags: ['--disable-background-networking'] });
  cleanup.defer(() => browser.close());
  const PART = '[aria-labelledby="part-reminders"]';
  const ROWS = `${PART} > :is(.task-app-row, .ck)`;
  let page;
  for (const isDark of [false, true]) {
    const theme = isDark ? 'black' : 'light';
    page = await browser.page(`${origin}/calendar`, { width: 1600, height: 1100, isDark,
      before: `if (location.origin === ${JSON.stringify(origin)}) sessionStorage.setItem(${JSON.stringify(SESSION_KEY)}, ${JSON.stringify(token)});` });
    await page.until(() => document.querySelectorAll('.cal-agenda .is-task-app').length === 10);
    assert.equal(await page.run(() => Boolean(document.querySelector('.app.dark'))), isDark);
    const agenda = await page.run(measure, '.cal-agenda .is-task-app', '.cal-text > *');
    check(agenda.map((row) => ({ ...row, texts: row.texts.length === 1 ? [...row.texts, row.texts[0]] : row.texts })), `Agenda, ${theme}`, [40, 72]);

    await page.click('[data-action="nav"][data-section="today"]');
    await page.until((selector) => document.querySelector(selector), PART);
    const brief = await page.run(measure, ROWS, '.task-app-title, .task-app-meta');
    check(brief, `Brief, ${theme}`, [44, 56]);
    assert.deepEqual(brief.map(({ texts }) => texts[0].text), ['Return the ladder', 'Renew the harbour pass', 'Pay the mooring fee', 'Buy tea', 'Plan the shelf']);
    assert.match(brief[0].texts[1].text, /^Overdue · .+ · Shed$/);
    assert.equal(brief[3].texts[1].text, 'Today · Boat & home jobs ⛵️');
    if (isDark && process.env.REMINDERS_PICTURE) await page.picture(process.env.REMINDERS_PICTURE);

    await page.run(() => document.querySelector('[data-action="open-panel"][data-tab="glance"]')?.click());
    await page.until(() => document.querySelector('[data-part="panel"] .task-app-row'));
    check(await page.run(measure, '[data-part="panel"] .task-app-row', '.task-app-title, .task-app-meta'), `Glance, ${theme}`, [40, 56]);
    // With the panel open the Brief is narrow and says its reminders in one line.
    await page.click('[data-action="toggle-panel"]');
    await page.until((selector) => document.querySelector(selector)?.getBoundingClientRect().height, PART);
  }

  // Refused: the row is back, with the reason. Accepted: it leaves, and the next one takes the fifth place.
  const titles = () => page.run((selector) => [...document.querySelectorAll(`${selector} .task-app-title`)].map((one) => one.textContent), PART);
  const tick = (id) => page.click(`${PART} [data-action="complete-task-app"][data-id="apple-reminders:${id}"]`);
  await tick('r-o3');
  await page.until(() => document.querySelector('.toast')?.textContent.includes('could not complete'));
  assert.equal((await titles())[1], 'Renew the harbour pass');
  const heightOf = () => page.run((selector) => document.querySelector(selector).getBoundingClientRect().height, PART);
  const before = await heightOf();
  await tick('r-o2');
  await page.until(() => document.querySelector('.toast')?.textContent.includes('Completed “Return the ladder”'));
  assert.deepEqual((await titles()).slice(0, 2), ['Renew the harbour pass', 'Pay the mooring fee']);
  assert.equal((await titles()).length, 5);
  assert.equal(await heightOf(), before, 'the column does not jump');

  assert.equal(await page.run((selector) => document.querySelector(`${selector} .bd-all`).textContent.trim(), PART), 'All 8');
  await page.click(`${PART} .bd-all`);
  await page.until(() => document.querySelector('.cal-agenda'));
});
