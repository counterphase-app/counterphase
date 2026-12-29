import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { NO_BROWSER, connectBrowser } from './browser.mjs';
import { until } from './server-mail-helpers.mjs';

const trial = fileURLToPath(new URL('./dev-trial.mjs', import.meta.url));

for (const shutdown of ['window close', 'SIGINT']) test(`developer trial cleans up after ${shutdown}`, {
  skip: NO_BROWSER, timeout: 60_000,
}, async (t) => {
  await using cleanup = new AsyncDisposableStack();
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-trial-test-'));
  cleanup.defer(() => fs.rm(temp, { recursive: true, force: true }));
  const child = spawn(process.execPath, [trial, '--open', '--headless'], {
    stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, TMPDIR: temp },
  });
  const exited = once(child, 'exit');
  cleanup.defer(async () => {
    child.kill('SIGTERM');
    await exited;
  });
  let output = '';
  let errors = '';
  child.stdout.setEncoding('utf8').on('data', (data) => { output += data; });
  child.stderr.setEncoding('utf8').on('data', (data) => { errors += data; });
  let browserTarget;
  await until(async () => {
    assert.equal(child.exitCode, null, errors);
    const profile = (await fs.readdir(temp)).find((name) => name.startsWith('cp-trial-chrome-'));
    if (!profile) return false;
    const portFile = await fs.readFile(path.join(temp, profile, 'DevToolsActivePort'), 'utf8').catch(() => '');
    if (!portFile) return false;
    const [port, socket] = portFile.split('\n');
    const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json()).catch(() => []);
    const target = targets.find(({ url }) => /^http:\/\/127\.0\.0\.1:\d+\/feed$/.test(url));
    if (!target) return false;
    browserTarget = { address: `ws://127.0.0.1:${port}${socket}`, target };
    return true;
  }, 'automatically opened Feed');
  const { address, target } = browserTarget;
  const origin = new URL(target.url).origin;
  const browser = await connectBrowser(address);
  cleanup.defer(browser.disconnect);
  const page = await browser.page(null, { targetId: target.id });
  if (shutdown === 'window close') {
    await page.click('[data-menu="feedOptions"]');
    await page.until(() => [...document.querySelectorAll('[role=menuitemradio]')].some((b) => b.textContent.trim() === 'Overview'));
    await page.run(() => [...document.querySelectorAll('[role=menuitemradio]')].find((b) => b.textContent.trim() === 'Overview').click());
    const entry = await page.until(() => [...document.querySelectorAll('.story-entry')]
      .find((el) => el.querySelector('.story-original')?.href === 'https://bench.example/duo-review')
      ?.textContent);
    for (const text of ['The Bench', 'Ada Vale', 'Mastodon', 'Workbench Radio', 'Podcast', 'Play from 0:35']) {
      assert.ok(entry.includes(text), entry);
    }
    const bluesky = await page.until(() => document.querySelector('.story-entry .story-bluesky')?.textContent);
    assert.match(bluesky, /From Bluesky search/);
    assert.match(bluesky, /Kit Rowan/);
    const commentary = await page.until(() => document.querySelector('.story-commentary[aria-label="X commentary"]')?.innerText);
    assert.match(commentary, /X via Grok/);
    assert.match(commentary, /outer screen easier to use while standing/);
    const [review, post, episode, film] = [
      'https://bench.example/duo-review', 'https://field.example/@ada/3',
      'https://radio.example/duo-episode', 'https://www.youtube.com/watch?v=seedtrays01',
    ];
    const crossPosts = ['https://field.example/@ada/2', 'https://bsky.app/profile/did:plc:trialada/post/0'];
    assert.deepEqual(await page.run(() => [...document.querySelectorAll('.feed-look button')].map(({ textContent }) => textContent)),
      ['Priority', 'Newest', 'Overview']);
    const linksInView = () => page.run(() => [...document.querySelectorAll('.story-feed .story-original')].map(({ href }) => href));
    assert.equal((await linksInView()).filter((href) => crossPosts.includes(href)).length, 1);
    const grouped = await page.run(() => [...document.querySelectorAll('.story-entry')].map((el) =>
      [(el.querySelector('h2, h3, .ttl, .r-t, [data-action="select-item"]')?.textContent || '').trim(), el.querySelectorAll('.story-voices [data-action="select-item"]').length]));
    assert.ok(grouped.filter(([, voices]) => voices).length >= 3, JSON.stringify(grouped));
    const rails = await page.run(() => [...document.querySelectorAll('.story-rail h2')].map(({ textContent }) => textContent.trim()));
    assert.deepEqual(rails, ['Watch', 'Listen', 'Posts', 'X favourites', 'Mastodon', 'Bluesky', 'X commentary']);

    const call = (route, body) => page.run(async ([route, body]) => {
      const response = await fetch('/api/' + route, {
        method: body ? 'POST' : 'GET',
        headers: { 'X-Counterphase-Token': sessionStorage.getItem('counterphase.web.server.token.v1'), 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!response.ok) throw new Error(route + ' returned ' + response.status);
      return response.json();
    }, [route, body]);

    const allItems = (await call('items')).items;
    const idFor = (url) => allItems.find((item) => item.sourceUrl === url || item.url === url)?.id;
    const saveInList = async (url) => {
      const id = idFor(url);
      assert.ok(id, `fixture item for ${url}`);
      const disclosure = `details:not([open]):has([data-id="${id}"]) > summary`;
      if (await page.run((selector) => {
        const el = document.querySelector(selector);
        el?.scrollIntoView({ block: 'center' });
        return Boolean(el);
      }, disclosure)) await page.click(disclosure);
      const button = `.feed-col [data-action="save"][data-id="${id}"]`;
      await page.until((selector) => {
        const el = document.querySelector(selector);
        el?.scrollIntoView({ block: 'center' });
        return Boolean(el);
      }, button);
      await page.click(button);
      await page.until((selector) => {
        const el = document.querySelector(selector);
        return !el || el.getAttribute('aria-pressed') === 'true';
      }, button);
      return id;
    };
    const article = await saveInList(review);
    const podcast = await saveInList(episode);
    await page.click('[data-action="feed-look"][data-look="list"]');
    await page.until(() => document.querySelector('.priority-list [data-action="select-item"]'));
    const crossIds = crossPosts.map(idFor);
    assert.equal(crossIds.filter(Boolean).length, 2);
    const visibleIds = await page.run(() => [...document.querySelectorAll('.priority-list [data-action="select-item"]')].map((el) => el.dataset.id));
    assert.equal(crossIds.filter((id) => visibleIds.includes(id)).length, 2);
    const itemTimes = visibleIds.map((id) => allItems.find((item) => item.id === id)?.publishedAt).filter(Number.isFinite);
    assert.deepEqual(itemTimes, itemTimes.slice().sort((a, b) => b - a));
    await page.resize(1280, 800);
    await page.click('.feed-lists [data-section="podcast"]');
    await page.until((id) => document.querySelector(`.priority-list [data-action="select-item"][data-id="${id}"]`), idFor(film));
    const video = await saveInList(film);
    await page.click('.feed-lists [data-section="social"]');
    await page.until((id) => document.querySelector(`.priority-list [data-action="select-item"][data-id="${id}"]`), idFor(post));
    const social = await saveInList(post);

    await call('sources/position', { id: podcast, positionSec: 23 });
    await page.click('.feed-saved');
    // The bookmark is optimistic. Reload only once the worker has stored all four changes.
    await page.until(async (ids) => {
      const response = await fetch('/api/items', {
        headers: { 'X-Counterphase-Token': sessionStorage.getItem('counterphase.web.server.token.v1') },
      });
      const { items } = await response.json();
      return ids.every(id => items.some(item => item.id === id && item.saved));
    }, [article, podcast, video, social]);
    await page.reload();
    for (const id of [article, podcast, video, social]) {
      await page.until((id) => document.querySelector(`.feed-col [data-action="select-item"][data-id="${id}"]`), id);
    }
    await page.click(`.feed-col [data-action="select-item"][data-id="${podcast}"]`);
    await page.until(() => document.querySelector('.detail-title')?.textContent.includes('The quiet room behind the Duo demo'));
    const saved = async () => (await call('items')).items.find(({ id }) => id === podcast);
    assert.equal((await saved()).positionSec, 23);
    await page.click(`.detail-col [data-action="save"][data-id="${podcast}"]`);
    await page.until((id) => !document.querySelector(`.feed-col [data-action="select-item"][data-id="${id}"]`), podcast);
    assert.deepEqual([(await saved()).saved, (await saved()).positionSec], [false, 23]);
    await page.click('[data-menu="feedOptions"]');
    const options = await page.run(() => [...document.querySelectorAll('[role="menu"][aria-label="Feed options"] b')].map(({ textContent }) => textContent));
    assert.ok(['Snoozed', 'Cards', 'Flow', 'Manage favourites'].every((label) => options.includes(label)), JSON.stringify(options));
    await page.press('Escape');
    assert.equal(await page.run(() => location.hash), '');
    await page.run(() => { setTimeout(() => { location.pathname = '/mail'; }); });
    const fridayId = await page.until(() => [...document.querySelectorAll('.feed-col [data-action="select-item"]')]
      .find((el) => el.textContent.includes('Friday'))?.dataset.id);
    await page.click(`.feed-col [data-action="select-item"][data-id="${fridayId}"]`);
    await page.click('[data-action="mail-answer"]');
    await page.until(() => document.activeElement.id === 'draft-text');
    const text = 'I can cover the stall on Friday.';
    await page.type(text);
    await page.until(() => document.querySelector('.compose-save')?.textContent === 'Saved as a draft');
    await page.reload();
    await page.until((draft) => document.getElementById('draft-text')?.value === draft, text);
    assert.deepEqual(page.problems, []);
    const blocked = await page.run(async () => {
      const token = sessionStorage.getItem('counterphase.web.server.token.v1');
      return Promise.all(['/api/mail/send', '/api/mail/accounts'].map(async (url) => {
        const response = await fetch(url, {
          method: 'POST', headers: { 'X-Counterphase-Token': token, 'Content-Type': 'application/json' }, body: '{}',
        });
        return (await response.json()).message;
      }));
    });
    assert.deepEqual(blocked, ['Mail delivery is disabled in this trial.', 'This trial uses a fictional mailbox.']);
    const blockedRequests = await page.run(async () => Promise.allSettled([
      fetch(`http://localhost:${location.port}/`, { mode: 'no-cors' }),
      fetch('https://trial-external.invalid/', { mode: 'no-cors' }),
    ]).then((results) => results.map(({ status }) => status)));
    assert.deepEqual(blockedRequests, ['rejected', 'rejected']);
    await page.close();
  } else {
    child.kill('SIGINT');
  }
  assert.deepEqual(await exited, [0, null], errors);
  await assert.rejects(fetch(origin));
  assert.deepEqual(await fs.readdir(temp), []);
  assert.doesNotMatch(output + errors, /#cap=|xai-fictional-trial/);
});

test('developer trial discards its state when Chrome cannot start', { timeout: 30_000 }, async () => {
  await using cleanup = new AsyncDisposableStack();
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-trial-test-'));
  cleanup.defer(() => fs.rm(temp, { recursive: true, force: true }));
  const child = spawn(process.execPath, [trial, '--open', '--headless'], {
    stdio: 'ignore', env: { ...process.env, TMPDIR: temp, CHROME_PATH: process.execPath },
  });
  const exited = once(child, 'exit');
  cleanup.defer(async () => {
    child.kill('SIGTERM');
    await exited;
  });
  assert.deepEqual(await exited, [1, null]);
  assert.deepEqual(await fs.readdir(temp), []);
});
