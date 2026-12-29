/**
 * End-to-end browser test for the unified Library (Saved, Notes & highlights, In progress, History).
 * Synthetic data only.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { CONFIG_FORMAT, createConfigFile } from '../server/config.mjs';
import { startServer } from '../server/run-server.mjs';
import { NO_BROWSER, openBrowser } from './browser.mjs';

const SILENT_MEDIA = `Object.defineProperties(HTMLMediaElement.prototype, {
  src: { set(v) { this._src = v; }, get() { return this._src || ''; } },
  readyState: { get() { return 4; } },
  duration: { get() { return this._dur || 1800; } },
  currentTime: { get() { return this._at || 0; }, set(value) { this._at = Number(value) || 0; } },
  paused: { get() { return !this._playing; } },
  ended: { get() { return Boolean(this._ended); } },
  load: { value() { this._playing = false; } },
  play: {
    value() {
      this._playing = true;
      this._ended = false;
      window.__lastMedia = this;
      setTimeout(() => {
        this.dispatchEvent(new Event('durationchange'));
        this.dispatchEvent(new Event('playing'));
        this.dispatchEvent(new Event('timeupdate'));
      }, 10);
      return Promise.resolve();
    },
  },
  pause: { value() { this._playing = false; this.dispatchEvent(new Event('pause')); } },
});`;

const ARTICLE_XML = `<?xml version="1.0"?><rss version="2.0"><channel><title>Harbour Dispatch</title>
  <item>
    <guid>art-lib-1</guid>
    <title>Timber locks on the north canal</title>
    <link>https://dispatch.example/locks</link>
    <pubDate>${new Date(Date.now() - 600_000).toUTCString()}</pubDate>
    <description>The canal crew replaced the oak gates before dawn and posted the spring schedule.</description>
  </item>
</channel></rss>`;

const PODCAST_XML = `<?xml version="1.0"?><rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel><title>Dockside Radio</title>
  <item>
    <guid>pod-lib-1</guid>
    <title>Morning Foghorns</title>
    <link>https://radio.example/foghorns</link>
    <pubDate>${new Date(Date.now() - 300_000).toUTCString()}</pubDate>
    <enclosure url="https://radio.example/foghorns.mp3" type="audio/mpeg" length="12345"/>
    <itunes:duration>1800</itunes:duration>
    <description>Thirty minutes on harbour acoustics.</description>
  </item>
</channel></rss>`;

const ARTICLE_HTML = '<html><body><article><h1>Timber locks on the north canal</h1><p>The canal crew replaced the oak gates before dawn and posted the spring lock schedule on the stone bridge.</p>' + `<p>${'The lock keeper opens the north gate at dawn and the barges wait in a line along the towpath. '.repeat(3)}</p>`.repeat(8) + '</article></body></html>';

async function startFixture(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cp-library-e2e-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  await createConfigFile(dataDir).write({
    format: CONFIG_FORMAT,
    ai: { type: 'none' },
    interests: { status: 'chosen', topics: [] },
    accounts: 'later',
    feeds: [
      { id: 'dispatch', title: 'Harbour Dispatch', url: 'https://dispatch.example/feed.xml', type: 'rss' },
      { id: 'radio', title: 'Dockside Radio', url: 'https://radio.example/feed.xml', type: 'podcast' },
    ],
  });
  const pages = {
    'https://dispatch.example/feed.xml': ['application/rss+xml', ARTICLE_XML],
    'https://radio.example/feed.xml': ['application/rss+xml', PODCAST_XML],
    'https://dispatch.example/locks': ['text/html', ARTICLE_HTML],
  };
  const running = await startServer({
    dataDir,
    port: 0,
    refreshInBackground: false,
    fetchFn: async (url) => {
      const [type, body] = pages[String(url)] || ['text/plain', ''];
      return { status: pages[String(url)] ? 200 : 404, url: String(url), headers: { 'content-type': type }, body: Buffer.from(body) };
    },
  });
  t.after(() => running.close());
  const launch = new URL(running.url);
  const { origin } = launch;
  const session = await fetch(`${origin}/api/session`, { method: 'POST', headers: { Origin: origin, 'X-Counterphase-Launch': launch.hash.slice('#cap='.length) } });
  const { token } = await session.json();
  const api = async (endpoint, body) => {
    const res = await fetch(`${origin}/api/${endpoint}`, {
      method: body ? 'POST' : 'GET',
      headers: { Origin: origin, 'X-Counterphase-Token': token, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  };
  await api('refresh', {});
  let items = [];
  for (let i = 0; i < 60; i += 1) {
    items = (await api('items')).body.items || [];
    if (items.some((x) => x.title === 'Timber locks on the north canal') && items.some((x) => x.title === 'Morning Foghorns')) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  const article = items.find((i) => i.title === 'Timber locks on the north canal');
  const episode = items.find((i) => i.title === 'Morning Foghorns');
  assert.ok(article && episode, 'both synthetic items loaded');
  return { origin, token, article, episode };
}

test('Library unifies Saved, Notes & highlights, In progress, and History with local-only tabs, exact resume, and Markdown export', { skip: NO_BROWSER, timeout: 90_000 }, async (t) => {
  const { origin, token, article, episode } = await startFixture(t);
  const browser = await openBrowser({ flags: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
  t.after(() => browser.close());
  const page = await browser.page(`${origin}/feed`, {
    width: 1440,
    height: 900,
    before: `
      sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(token)});
      ${SILENT_MEDIA}
      window.__downloads = [];
      const origCreate = URL.createObjectURL.bind(URL);
      URL.createObjectURL = (blob) => {
        if (blob && typeof blob.text === 'function') blob.text().then((text) => window.__downloads.push(text));
        return origCreate(blob);
      };
      HTMLAnchorElement.prototype.click = function () { if (this.download) window.__lastDownload = this.download; };
    `,
  });

  // 1. Open article, save it, write a note, highlight a passage, then mark Done (stays in Saved & Notes).
  await page.until((id) => Boolean(document.querySelector(`[data-part="list"] [data-action="select-item"][data-id="${id}"]`)), article.id);
  await page.run((id) => document.querySelector(`[data-part="list"] [data-action="select-item"][data-id="${id}"]`)?.click(), article.id);
  await page.until(() => document.querySelector('[data-part="reader"] .is-whole'));

  await page.click(`[data-reader-toolbar] [data-action="save"][data-id="${article.id}"]`);
  await page.until((id) => document.querySelector(`[data-reader-toolbar] [data-action="save"][data-id="${id}"]`)?.textContent?.includes('Saved'), article.id);

  await page.press('n');
  await page.until(() => document.activeElement?.matches('.passage-note textarea'));
  await page.run(() => {
    document.activeElement.value = 'Inspect north gate hinge';
    document.activeElement.form.requestSubmit();
  });
  await page.until(() => document.querySelector('[data-part="reader"] .item-notes')?.textContent?.includes('Inspect north gate hinge'));

  await page.run(() => {
    const root = document.querySelector('[data-part="reader"] .is-whole');
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    while (walker.nextNode()) {
      const idx = walker.currentNode.data.indexOf('oak gates before dawn');
      if (idx >= 0) {
        range.setStart(walker.currentNode, idx);
        range.setEnd(walker.currentNode, idx + 'oak gates before dawn'.length);
        break;
      }
    }
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
  });
  await page.press('h');
  await page.until(() => (CSS.highlights.get('kept')?.size ?? 0) === 1);

  // Half read: its place is kept for the reader, and it is still not something in progress.
  await page.run(() => {
    const pane = document.querySelector('[data-part="reader"] .detail-col');
    pane.scrollTop = (pane.scrollHeight - pane.clientHeight) / 2;
  });
  await page.until(() => document.querySelector('[data-part="reader"] .detail-col').scrollTop > 40);
  await new Promise((resolve) => { setTimeout(resolve, 300); });
  await page.press('Y', { shift: true });
  await page.until(() => document.querySelector('[data-action="library-tab"][data-tab="history"]'));
  await page.click('[data-action="library-tab"][data-tab="history"]');
  await page.until((id) => /left|read|Almost done/.test(document.querySelector(`[data-library-list="history"] [data-id="${id}"] .lib-row-status`)?.textContent), article.id);
  await page.click('[data-action="library-tab"][data-tab="in-progress"]');
  await page.until(() => document.querySelector('.lib-empty')?.textContent.includes('Nothing in progress'));
  await page.click('[data-action="nav"][data-section="feed"]');
  await page.until((id) => document.querySelector(`[data-part="list"] [data-action="select-item"][data-id="${id}"]`), article.id);
  await page.run((id) => document.querySelector(`[data-part="list"] [data-action="select-item"][data-id="${id}"]`).click(), article.id);
  await page.until((id) => document.querySelector(`[data-reader-toolbar] [data-action="done"][data-id="${id}"]`), article.id);

  await page.click(`[data-reader-toolbar] [data-action="done"][data-id="${article.id}"]`);
  await page.until((id) => !document.querySelector(`[data-part="list"] [data-id="${id}"]`), article.id);

  // 2. Open stand-in podcast episode, play 30 seconds, pause so 30s is saved.
  await page.run((id) => document.querySelector(`[data-part="list"] [data-action="select-item"][data-id="${id}"]`)?.click(), episode.id);
  await page.until((title) => document.querySelector('[data-part="reader"]')?.textContent?.includes(title), episode.title);
  await page.click(`[data-part="reader"] [data-action="pod-play"][data-id="${episode.id}"]`);
  await page.until(() => Boolean(window.__lastMedia && !window.__lastMedia.paused));
  await page.run(() => {
    window.__lastMedia.currentTime = 30;
    window.__lastMedia.dispatchEvent(new Event('timeupdate'));
    window.__lastMedia.pause();
  });
  await page.until(() => window.__lastMedia?.paused);

  // 3. Open the player's own History button -> lands on Library › History!
  await page.click('[data-part="panel"] .now-extra-tools [data-action="open-library"][data-tab="history"]');
  await page.until(() => location.pathname === '/library/history' && Boolean(document.querySelector('[data-library-list="history"]')));

  // 4. Verify History lists both items under Today, and verify ZERO network fetches when switching all 4 Library tabs.
  const histText = await page.run(() => document.querySelector('[data-library-list="history"]')?.textContent || '');
  assert.match(histText, /Today/);
  assert.match(histText, /Timber locks on the north canal/);
  assert.match(histText, /Morning Foghorns/);

  await page.run(() => {
    window.__tabFetches = [];
    const orig = window.fetch.bind(window);
    window.fetch = (...args) => {
      window.__tabFetches.push(String(args[0]));
      return orig(...args);
    };
  });

  // Tab 1: Saved (article still here even after Done)
  await page.click('[data-action="library-tab"][data-tab="saved"]');
  await page.until((id) => Boolean(document.querySelector(`[data-library-list="saved"] [data-id="${id}"]`)), article.id);

  // Tab 2: Notes & highlights -> export Markdown containing the highlight quote text
  await page.click('[data-action="library-tab"][data-tab="notes"]');
  await page.until((id) => Boolean(document.querySelector(`[data-library-list="notes"] .passages-of[data-id="${id}"]`)), article.id);
  await page.click(`.passages-of[data-id="${article.id}"] [data-action="download-highlights"]`);
  await page.until(() => window.__downloads.some((md) => md.includes('oak gates before dawn') && md.includes('Inspect north gate hinge')));

  // Tab 3: In progress -> podcast with progress bar, Resume starts at exact saved second (30s)
  await page.click('[data-action="library-tab"][data-tab="in-progress"]');
  await page.until((id) => Boolean(document.querySelector(`[data-library-list="in-progress"] [data-id="${id}"]`)), episode.id);
  assert.ok(await page.run((id) => Boolean(document.querySelector(`[data-library-list="in-progress"] [data-id="${id}"] .prg`)), episode.id));
  const fetchesDuringTabs = await page.run(() => window.__tabFetches.filter((u) => !/\/api\/(sources\/position|reading\/place)/.test(u)));
  assert.deepEqual(fetchesDuringTabs, [], 'switching Library tabs makes zero network requests');

  // Every row can be taken out, with the button or the key, and Undo brings it back. The button never lies under the words.
  const undo = async () => {
    await page.until(() => document.querySelector('.toast [data-action="undo"]'));
    await page.click('.toast [data-action="undo"]');
  };
  for (const [tab, id, label] of [['in-progress', episode.id, 'Remove from In progress'], ['saved', article.id, 'Remove from Saved']]) {
    await page.click(`[data-action="library-tab"][data-tab="${tab}"]`);
    const row = `[data-library-list="${tab}"] .lib-row[data-id="${id}"]`;
    const button = `${row} [aria-label="${label}"]`;
    await page.until((css) => document.querySelector(css), button);
    // A copy in front of the page, so that the reader beside the list does not lie over the wide ones.
    const covered = await page.run((css, rowCss) => {
      const list = document.querySelector(rowCss).parentElement;
      const front = document.createElement('div');
      front.className = list.closest('.app.route-design').className;
      front.style.cssText = 'position: fixed; inset: 0 auto auto 0; z-index: 9999; height: 400px;';
      front.append(list.cloneNode(true));
      document.body.append(front);
      const control = front.querySelector(css);
      const title = front.querySelector(`${rowCss} h3`);
      title.textContent = `${title.textContent} `.repeat(12);
      const bad = [];
      for (let width = 300; width <= 520; width += 20) {
        front.style.width = `${width}px`;
        const box = control.getBoundingClientRect();
        const row = front.querySelector(rowCss).getBoundingClientRect();
        const isInFront = control.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
        const isClear = [...front.querySelectorAll(`${rowCss} :is(h3, .u1, .u3, .u4)`)].every((part) => part.getBoundingClientRect().right <= box.left);
        if (row.width < width - 60 || !isInFront || !isClear || box.right > row.right || getComputedStyle(control).opacity !== '1') {
          bad.push({ width, row: row.width, isInFront, isClear });
        }
      }
      front.remove();
      return bad;
    }, button, row);
    assert.deepEqual(covered, [], `${label} stays clear of the words`);
    await page.click(button);
    await page.until((css) => !document.querySelector(css), row);
    if (tab === 'in-progress') {
      await page.click('[data-action="library-tab"][data-tab="history"]');
      await page.until((id) => document.querySelector(`[data-library-list="history"] [data-id="${id}"]`), id);
      await page.click('[data-action="library-tab"][data-tab="in-progress"]');
    }
    await undo();
    await page.until((css) => document.querySelector(css), row);
    await page.click(`${row} .open`);
    await page.until((css) => document.querySelector(`${css}.is-selected`), row);
    await page.press('Backspace');
    await page.until((css) => !document.querySelector(css), row);
    await undo();
    await page.until((css) => document.querySelector(css), row);
  }
  await page.click('[data-action="library-tab"][data-tab="in-progress"]');
  await page.until((id) => document.querySelector(`[data-library-list="in-progress"] [data-id="${id}"]`), episode.id);

  await page.click(`[data-library-list="in-progress"] [data-id="${episode.id}"] [data-action="resume-item"]`);
  await page.until(() => Boolean(window.__lastMedia && !window.__lastMedia.paused && Math.floor(window.__lastMedia.currentTime) === 30));

  // Tab 4: History -> Remove from history per row, then Clear history, persists across reload
  await page.click('[data-action="library-tab"][data-tab="history"]');
  await page.until((id) => Boolean(document.querySelector(`[data-library-list="history"] [data-id="${id}"]`)), article.id);
  await page.click(`[data-library-list="history"] [data-id="${article.id}"] [data-action="library-remove-history"]`);
  await page.until((id) => !document.querySelector(`[data-library-list="history"] [data-id="${id}"]`), article.id);
  await page.click('[data-action="library-clear-history"]');
  await page.until(() => document.querySelector('.lib-empty')?.textContent?.includes('No history yet'));
  await page.until(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
  await page.reload();
  await page.until(() => location.pathname === '/library/history' && document.querySelector('.lib-empty')?.textContent?.includes('No history yet'));

  assert.deepEqual(page.problems.filter((p) => !p.includes('/api/ai/')), []);
});
