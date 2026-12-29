/**
 * Two-screen Setup + First-Brief Feed progress bar on a real server with synthetic fixtures only.
 * Verifies:
 * - Screen 1 & Screen 2 layout fit at 1280x800 and 1440x900 in light and dark (device-theme default).
 * - Zero model requests during Setup.
 * - "Open my Feed" disabled until at least one source, social account or mail account is connected.
 * - Priorities line saved without preview/model calls and reaches sorting requests.
 * - Resume after reload on both Screen 1 and Screen 2.
 * - Feed progress bar from preparing -> ready -> Open (never shown again) and dismiss with zero layout jump.
 */
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { CHROME, openBrowser } from './browser.mjs';
import { BROWSER_FLAGS } from './design-pairs.mjs';
import { createTaskAppsModule } from '../server/modules/task-apps/index.mjs';
import { createXModule } from '../server/modules/x/index.mjs';
import { fakeCredentials } from './server-mail-helpers.mjs';
import { openNew } from './start-helpers.mjs';
import { renderStart } from '../src/places/start/views.js';

const SHOTS = process.env.SETUP_SHOTS || '';
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const FOUND_CLAUDE = {
  clis: [{ id: 'claude', label: 'Claude Code', version: '2.0.0', isHost: true, signedIn: true, hostModel: 'sonnet', models: ['haiku', 'sonnet', 'opus'] }],
  local: [{ id: 'ollama', label: 'Ollama', models: ['small:4b'] }],
};

async function shot(page, name) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await pause(200);
  await page.picture(path.join(SHOTS, `${name}.png`));
}

test('two-screen Setup: welcome + agent, disabled CTA until source connected, priorities saved, resume on reload, fit at 1280/1440 light & dark, zero model calls in Setup', { skip: !CHROME, timeout: 120_000 }, async (t) => {
  const browser = await openBrowser({ flags: BROWSER_FLAGS });
  t.after(() => browser.close());

  for (const { width, height, isDark, tag } of [
    { width: 1280, height: 800, isDark: false, tag: '1280-light' },
    { width: 1280, height: 800, isDark: true, tag: '1280-dark' },
    { width: 1440, height: 900, isDark: false, tag: '1440-light' },
    { width: 1440, height: 900, isDark: true, tag: '1440-dark' },
  ]) {
    const app = await openNew(t, { webOnly: true, found: FOUND_CLAUDE, also: [createXModule({ credentials: fakeCredentials(), sendRequest: async () => ({}) })] });
    const page = await browser.page(`${app.origin}/`, {
      width,
      height,
      isDark,
      before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)});`,
    });
    try {
      // ---- Screen 1: Welcome + Agent ----
      await page.until(() => document.querySelector('.start[data-stage="welcome"] .start-agent-card'));
      // Follows device light/dark setting automatically (default theme = Same as device).
      assert.equal(
        await page.run(() => document.documentElement.dataset.theme),
        isDark ? 'black' : 'light',
        `${tag}: follows device color scheme`,
      );
      const s1 = await page.run(() => {
        const root = document.querySelector('.start');
        return {
          title: document.querySelector('#start-title')?.textContent.trim(),
          sub: document.querySelector('.start-welcome-sub')?.textContent.trim(),
          agent: document.querySelector('.start-agent-card')?.textContent.replace(/\s+/g, ' ').trim(),
          brief: document.querySelector('.start-brief-example')?.textContent.replace(/\s+/g, ' ').trim(),
          go: document.querySelector('[data-action="start-use-setup"]')?.textContent.trim(),
          scrolls: root.scrollHeight > root.clientHeight + 2,
          scrollH: root.scrollHeight,
          clientH: root.clientHeight,
        };
      });
      assert.equal(s1.title, 'Your personal hub for mail, news and media');
      assert.match(s1.sub, /personal Brief three times a day/);
      assert.match(s1.agent, /Your agent: Claude/);
      assert.match(s1.agent, /Haiku sorts, Sonnet writes/);
      assert.match(s1.brief, /A Brief · example/);
      assert.equal(s1.go, 'Continue with Claude');
      assert.equal(s1.scrolls, false, `${tag}: Screen 1 fits without scrolling (${s1.scrollH} > ${s1.clientH})`);
      await shot(page, `screen1-${tag}`);

      // Change opens existing Intelligence/agents subpage and returns cleanly to Screen 1.
      await page.click('[data-action="start-page"][data-id="setup"]');
      await page.until(() => document.querySelector('.start[data-page="setup"]'));
      await page.click('[data-action="start-use-setup"]');
      await page.until(() => document.querySelector('.start[data-stage="welcome"]:not([data-page]) .start-agent-card'));

      // Reload resumes on Screen 1.
      await page.reload();
      await page.until(() => document.querySelector('.start[data-stage="welcome"] .start-agent-card'));
      assert.equal(app.asked.length, 0, `${tag}: zero model calls on Screen 1`);

      // Continue to Screen 2 ("What do you follow?").
      await page.click('[data-action="start-use-setup"]');
      await page.until(() => document.querySelector('.start[data-stage="sources"] #start-add-text'));

      // ---- Screen 2: "Connect what matters to you" ----
      // Open my Feed is disabled until at least one source, social account, mail account or reminder app is connected.
      const beforeAdd = await page.run(() => ({
        title: document.querySelector('#start-title')?.textContent.trim(),
        sub: document.querySelector('.start-head p')?.textContent.trim(),
        sections: [...document.querySelectorAll('.start-sec-head')].map((h) => h.textContent.trim()),
        mailCards: [...document.querySelectorAll('.start-mail-card b')].map((b) => b.textContent.trim()),
        outlookText: document.querySelector('[data-mail-provider="outlook"]')?.textContent.replace(/\s+/g, ' ').trim(),
        outlookHasButton: Boolean(document.querySelector('[data-mail-provider="outlook"] button')),
        promise: document.querySelector('.start-promise')?.textContent.trim(),
        hasRemindersRow: Boolean(document.querySelector('.start-reminders-row')),
        reminderCards: [...document.querySelectorAll('.start-rem-card b')].map((b) => b.textContent.trim()),
        socialCards: [...document.querySelectorAll('.start-social-grid .start-soc-card b')].map((b) => b.textContent.trim()),
        disabled: document.querySelector('[data-action="start-open-feed"]')?.disabled,
        note: document.querySelector('#start-note')?.textContent.trim(),
        hasTopicChips: Boolean(document.querySelector('.start-topics')),
        footBottom: Math.round(document.querySelector('.start-foot').getBoundingClientRect().bottom),
        viewH: innerHeight,
      }));
      assert.equal(beforeAdd.title, 'Connect what matters to you');
      assert.equal(beforeAdd.sub, 'One is enough to start. You can add the rest later.');
      assert.deepEqual(beforeAdd.sections, ['Your mail, calendar and reminders', 'What do you follow?']);
      assert.deepEqual(beforeAdd.mailCards, ['Google', 'iCloud', 'Another mail account', 'Outlook']);
      assert.match(beforeAdd.outlookText, /Not available yet/);
      assert.equal(beforeAdd.outlookHasButton, false, `${tag}: Outlook has no Connect button when unavailable`);
      assert.equal(beforeAdd.promise, 'No mail is sent without you. No mail is deleted for good. You choose what your agent reads.');
      assert.equal(beforeAdd.hasRemindersRow, true, `${tag}: Reminders and tasks row renders from taskAppProviders`);
      assert.deepEqual(beforeAdd.reminderCards, ['Todoist'], `${tag}: Todoist shown; Apple Reminders hidden when unavailable`);
      assert.deepEqual(beforeAdd.socialCards, ['X', 'Bluesky', 'Mastodon']);
      assert.equal(beforeAdd.disabled, true, `${tag}: Open my Feed disabled with 0 sources`);
      assert.match(beforeAdd.note, /Add at least one/);
      assert.equal(beforeAdd.hasTopicChips, false, `${tag}: no topic chips in Setup`);
      assert.ok(beforeAdd.footBottom <= beforeAdd.viewH + 1, `${tag}: primary button footer pinned inside viewport (${beforeAdd.footBottom} <= ${beforeAdd.viewH})`);

      // Provider card (Google) opens the existing connect form sub-page with its single Mail/Agenda switch pair and returns.
      await page.click('[data-action="start-page"][data-id="mail-google"]');
      await page.until(() => document.querySelector('.start[data-page="mail-google"]'));
      assert.deepEqual(
        await page.run(() => [...document.querySelectorAll('.start-part > button')].map((b) => [b.dataset.id, b.getAttribute('aria-pressed')])),
        [['mail', 'true'], ['calendar', 'true']],
        `${tag}: mail provider subpage preserves Mail/Agenda switch pair`,
      );
      await page.click('[data-action="start-back"]');
      await page.until(() => document.querySelector('.start[data-stage="sources"]:not([data-page])'));

      // Add a feed source -> real latest title arrives in "Arriving now · 1 source" and enables "Open my Feed".
      await page.run(() => {
        const input = document.querySelector('#start-add-text');
        input.value = 'bridges.example';
        input.form.requestSubmit();
      });
      await page.until(() => document.querySelector('.start-arriving')?.textContent.includes('Bridge Notes'));
      await page.until(() => document.querySelector('.start-arriving')?.textContent.includes('Bridge Notes number 1'));
      assert.equal(await page.run(() => document.querySelector('[data-action="start-open-feed"]')?.disabled), false, `${tag}: Open my Feed enabled after adding source`);
      assert.match(await page.run(() => document.querySelector('#start-note')?.textContent || ''), /Your first Brief is prepared in the background/);

      // Type optional priorities (no preview, no chips, no model calls).
      await page.run(() => {
        const input = document.querySelector('#start-priority-text');
        input.value = 'more space exploration, less sport';
        input.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await pause(150);

      // Reload on Screen 2 -> resumes on Screen 2 with added source and priorities intact!
      await page.reload();
      await page.until(() => document.querySelector('.start[data-stage="sources"] .start-arriving')?.textContent.includes('Bridge Notes'));
      assert.equal(await page.run(() => document.querySelector('#start-priority-text')?.value), 'more space exploration, less sport', `${tag}: priorities survive reload`);

      // Screen 2: no horizontal overflow and primary button stays pinned cleanly at the bottom of the viewport.
      const s2Layout = await page.run(() => {
        const root = document.querySelector('.start');
        const go = document.querySelector('[data-action="start-open-feed"]').getBoundingClientRect();
        return { wide: root.scrollWidth > innerWidth, goBottom: Math.round(go.bottom), viewH: innerHeight };
      });
      assert.equal(s2Layout.wide, false, `${tag}: Screen 2 has no horizontal overflow`);
      assert.ok(s2Layout.goBottom <= s2Layout.viewH + 1, `${tag}: Open my Feed pinned inside viewport (${s2Layout.goBottom} <= ${s2Layout.viewH})`);
      assert.equal(app.asked.length, 0, `${tag}: zero model requests during Setup`);
      await shot(page, `screen2-${tag}`);

      // Press "Open my Feed" -> priorities saved to goals (reaching sorting) and real Feed opens immediately!
      await page.click('[data-action="start-open-feed"]');
      await page.until(() => !document.querySelector('.start') && document.querySelector('[data-action="nav"][data-section="feed"][aria-current="page"]'));

      // Verify priorities were saved to goals/rules.jsonc (same store sorting reads) AND reach the actual sorting prompt!
      const goalsRes = await app.person('/api/ai/goals');
      const savedTexts = (goalsRes.body?.goals?.goals || []).map((g) => g.text);
      assert.ok(savedTexts.some((txt) => txt.includes('more space exploration, less sport')), `${tag}: priorities saved to goals (${JSON.stringify(savedTexts)})`);
      for (let i = 0; i < 160 && !app.asked.some((req) => /space exploration|sport/i.test(String(req?.prompt || ''))); i += 1) {
        await pause(50);
      }
      assert.ok(
        app.asked.some((req) => /space exploration|sport/i.test(String(req?.prompt || ''))),
        `${tag}: saved priorities reached the sorting model request (asked=${app.asked.length})`,
      );

      // Feed shows quiet First-Brief progress bar right under the header.
      await page.until(() => document.querySelector('[data-first-brief-bar]'));
      const barText = await page.run(() => document.querySelector('[data-first-brief-bar]')?.textContent.replace(/\s+/g, ' ').trim());
      assert.match(barText, /Preparing your first Brief|Your first Brief is ready/);
      assert.match(barText, /Press \? for keyboard shortcuts/);
      await shot(page, `feed-bar-${tag}`);

      // Dismissing the bar causes ZERO layout jump on header or Feed list, and stays gone after navigation.
      const beforeDismiss = await page.run(() => ({
        hdTop: Math.round(document.querySelector('.route-design-header .hd').getBoundingClientRect().top),
        listTop: Math.round(document.querySelector('[data-part="list"] > *').getBoundingClientRect().top),
      }));
      await page.click('[data-action="dismiss-first-brief-bar"]');
      await page.until(() => document.querySelector('.first-brief-bar.is-dismissed'));
      const afterDismiss = await page.run(() => ({
        hdTop: Math.round(document.querySelector('.route-design-header .hd').getBoundingClientRect().top),
        listTop: Math.round(document.querySelector('[data-part="list"] > *').getBoundingClientRect().top),
      }));
      assert.deepEqual(afterDismiss, beforeDismiss, `${tag}: zero layout jump when dismissing first-Brief bar`);
      await page.click('[data-action="nav"][data-section="today"]');
      await page.click('[data-action="nav"][data-section="feed"]');
      assert.equal(await page.run(() => Boolean(document.querySelector('.first-brief-bar'))), false, `${tag}: dismissed bar stays gone after navigation`);

      // On the first pass, also verify all four themes fit cleanly and "Set up again" from Settings reopens Setup.
      if (tag === '1280-light') {
        await page.goTo(`${app.origin}/settings#general.setup`);
        await page.until(() => document.querySelector('#setting-general\\.setup button'));
        await page.click('#setting-general\\.setup button');
        await page.until(() => document.querySelector('.start[data-stage="welcome"] .start-agent-card'));
        for (const theme of ['light', 'paper', 'black', 'graphite']) {
          const fit = await page.run((id) => {
            document.documentElement.dataset.theme = id;
            const root = document.querySelector('.start');
            return { theme: document.documentElement.dataset.theme, scrolls: root.scrollHeight > root.clientHeight + 2, wide: root.scrollWidth > innerWidth };
          }, theme);
          assert.deepEqual(fit, { theme, scrolls: false, wide: false }, `Screen 1 fits in theme ${theme}`);
        }
        await page.click('[data-action="start-close"]');
        await page.until(() => !document.querySelector('.start'));
      }
    } finally {
      await page.close();
    }
  }
});

test('first-Brief bar transitions from sorting N of M to ready -> Open and never shows again after opening first Brief', { skip: !CHROME, timeout: 90_000 }, async (t) => {
  const app = await openNew(t, { webOnly: true, found: FOUND_CLAUDE });
  const browser = await openBrowser({ flags: BROWSER_FLAGS });
  t.after(() => browser.close());
  // Inject a controlled snapshot wrapper on /api/items so we can observe exact sorting progress -> ready transitions cleanly.
  const page = await browser.page(`${app.origin}/`, {
    width: 1280,
    height: 800,
    before: `
      if (location.origin === ${JSON.stringify(app.origin)}) {
        sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)});
        if (!sessionStorage.getItem('__test_brief_stage')) sessionStorage.setItem('__test_brief_stage', 'sorting');
      }
      const origFetch = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        const pathname = new URL(typeof input === 'string' ? input : input?.url || '', location.origin).pathname;
        if (pathname !== '/api/items') return origFetch(input, init);
        const headers = new Headers(init?.headers);
        for (const k of [...headers.keys()]) if (/revision/i.test(k)) headers.delete(k);
        const res = await origFetch('/api/items', { ...init, headers });
        if (!res.ok) return res;
        const data = await res.json();
        if (data?.modules?.start && !data.modules.start.needed) {
          const stage = sessionStorage.getItem('__test_brief_stage') || 'sorting';
          data.modules = data.modules || {};
          data.modules.ai = {
            ...(data.modules.ai || { state: 'working' }),
            sortingJobs: {
              ...(data.modules.ai?.sortingJobs || {}),
              feed: { state: stage === 'ready' ? 'done' : 'working', sorted: stage === 'ready' ? 120 : 42, total: 120 },
            },
          };
          data.modules.brief = {
            ...(data.modules.brief || {}),
            edition: stage === 'ready'
              ? { state: 'ready', at: Date.now(), paragraphs: [{ section: 'news', text: 'Synthetic first Brief.', ids: [] }] }
              : { state: 'waiting', firstRun: { state: 'waiting' } },
          };
          data.revision = String(data.revision || '') + '~' + stage;
        }
        return new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } });
      };
    `,
  });
  try {
    await page.until(() => document.querySelector('[data-action="start-use-setup"]'));
    await page.click('[data-action="start-use-setup"]');
    await page.until(() => document.querySelector('#start-add-text'));
    await page.run(() => {
      const input = document.querySelector('#start-add-text');
      input.value = 'bridges.example';
      input.form.requestSubmit();
    });
    await page.until(() => !document.querySelector('[data-action="start-open-feed"]')?.disabled);
    await page.click('[data-action="start-open-feed"]');
    await page.until(() => document.querySelector('[data-first-brief-bar="preparing"]'));
    const sortingText = await page.run(() => document.querySelector('[data-first-brief-bar]')?.textContent.replace(/\s+/g, ' ').trim());
    assert.match(sortingText, /Preparing your first Brief · sorting 42 of 120 · about \d+ minute/);

    // Switch edition to ready and reload -> bar transitions to "Your first Brief is ready · Open".
    const heightBefore = await page.run(() => Math.round(document.querySelector('[data-first-brief-bar]').getBoundingClientRect().height));
    await page.run(() => { sessionStorage.setItem('__test_brief_stage', 'ready'); });
    await page.reload();
    await page.until(() => document.querySelector('[data-first-brief-bar="ready"]'));
    const readyText = await page.run(() => document.querySelector('[data-first-brief-bar]')?.textContent.replace(/\s+/g, ' ').trim());
    assert.match(readyText, /Your first Brief is ready · Open/);
    const heightAfter = await page.run(() => Math.round(document.querySelector('[data-first-brief-bar]').getBoundingClientRect().height));
    assert.equal(heightAfter, heightBefore, 'same bar height from preparing to ready');

    // Clicking Open opens Brief and permanently hides the bar on return to Feed and after reload.
    await page.click('[data-action="open-first-brief"]');
    await page.until(() => document.querySelector('[data-action="nav"][data-section="today"][aria-current="page"]'));
    await page.click('[data-action="nav"][data-section="feed"]');
    await page.until(() => document.querySelector('[data-action="nav"][data-section="feed"][aria-current="page"]'));
    assert.equal(await page.run(() => Boolean(document.querySelector('[data-first-brief-bar]'))), false, 'bar never shown again after opening first Brief');
    await page.reload();
    await page.until(() => document.querySelector('[data-action="nav"][data-section="feed"][aria-current="page"]'));
    assert.equal(await page.run(() => Boolean(document.querySelector('[data-first-brief-bar]'))), false, 'bar stays gone after reload');
  } finally {
    await page.close();
  }
});

test('no-agent honest state and keyboard reachability across both Setup screens', { skip: !CHROME, timeout: 60_000 }, async (t) => {
  const app = await openNew(t, { webOnly: true, found: { clis: [], local: [] } });
  const browser = await openBrowser({ flags: BROWSER_FLAGS });
  t.after(() => browser.close());
  const page = await browser.page(`${app.origin}/`, {
    width: 1280,
    height: 800,
    before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)});`,
  });
  try {
    await page.until(() => document.querySelector('.start[data-stage="welcome"] [data-action="start-skip-ai"]'));
    assert.match(await page.run(() => document.querySelector('.start-agent-missing')?.textContent || ''), /No models found/);
    assert.equal(await page.run(() => document.querySelector('[data-action="start-skip-ai"]')?.textContent.trim()), 'Continue without AI');

    // Reach "Continue without AI" via Tab keyboard navigation alone.
    let reached = false;
    for (let i = 0; i < 30; i += 1) {
      await page.press('Tab');
      if (await page.run(() => document.activeElement?.matches('[data-action="start-skip-ai"]'))) { reached = true; break; }
    }
    assert.equal(reached, true, 'keyboard reaches Continue without AI on Screen 1');
    await page.press('Enter');
    await page.until(() => document.querySelector('.start[data-stage="sources"] #start-add-text'));

    // Add a source, then reach "Open my Feed" via Tab alone.
    await page.run(() => {
      const input = document.querySelector('#start-add-text');
      input.value = 'bridges.example';
      input.form.requestSubmit();
    });
    await page.until(() => !document.querySelector('[data-action="start-open-feed"]')?.disabled);
    let reachedFeed = false;
    for (let i = 0; i < 40; i += 1) {
      await page.press('Tab');
      if (await page.run(() => document.activeElement?.matches('[data-action="start-open-feed"]'))) { reachedFeed = true; break; }
    }
    assert.equal(reachedFeed, true, 'keyboard reaches Open my Feed on Screen 2');
    await page.press('Enter');
    await page.until(() => !document.querySelector('.start') && document.querySelector('[data-action="nav"][data-section="feed"][aria-current="page"]'));
    assert.equal(app.asked.length, 0, 'no model calls when continuing without AI');
  } finally {
    await page.close();
  }
});

test('Reminders and tasks renders from taskAppProviders across platforms and availability', () => {
  const baseState = (taskApps = {}, more = {}) => ({
    start: {
      isOpen: true, isReady: true, way: 'steps', step: 'sources', reminderForm: '',
      use: { mail: true, calendar: true, articles: true, podcasts: true, video: true, social: true, tasks: false },
      topics: [], chosen: [], named: [], added: [], off: [], followed: [], newest: {},
      ...more,
    },
    server: { x: { enabled: false }, taskApps },
    taskApps,
    items: [],
  });

  // On Linux: Todoist appears, Apple Reminders is absent. Open my Feed stays disabled until connected.
  const linuxHtml = renderStart(baseState({
    todoist: { connected: false },
    appleReminders: { platform: 'linux', supported: false, available: false },
  }));
  assert.match(linuxHtml, /Reminders and tasks[^]*Todoist[^]*data-action="start-reminder-toggle"/);
  assert.doesNotMatch(linuxHtml, /Apple Reminders/);
  assert.match(linuxHtml, /data-action="start-open-feed"[^>]*disabled/);

  // On macOS with helper unavailable: Apple Reminders stays absent.
  const macUnavailableHtml = renderStart(baseState({
    todoist: { connected: false },
    appleReminders: { platform: 'darwin', supported: true, available: false },
  }));
  assert.match(macUnavailableHtml, /Todoist/);
  assert.doesNotMatch(macUnavailableHtml, /Apple Reminders/);

  // On macOS with helper available and Todoist connected: both render, Arriving now shows Todoist, Open my Feed is enabled.
  const macReadyHtml = renderStart(baseState({
    todoist: { connected: true, firstName: 'Mara' },
    appleReminders: { platform: 'darwin', supported: true, available: true, note: 'Lists from this Mac.' },
  }));
  assert.match(macReadyHtml, /Todoist[^]*Connected as Mara[^]*Disconnect/);
  assert.match(macReadyHtml, /Apple Reminders[^]*Lists from this Mac\.[^]*Connect/);
  assert.match(macReadyHtml, /Arriving now · 1 source[^]*Todoist[^]*Connected as Mara/);
  assert.doesNotMatch(macReadyHtml, /data-action="start-open-feed"[^>]*disabled/);
});

test('Todoist connects inline in Setup (Test then Connect), enables Open my Feed, and appears in Arriving now', { skip: !CHROME, timeout: 60_000 }, async (t) => {
  const FAKE_TOKEN = 'todoist_setup_inline_token_999';
  const fetchFn = async (url, init = {}) => {
    const u = new URL(url);
    const auth = init?.headers?.Authorization || init?.headers?.authorization || '';
    if (auth !== `Bearer ${FAKE_TOKEN}`) {
      return { status: 401, url, headers: new Headers({ 'content-type': 'application/json' }), body: Buffer.from(JSON.stringify({ error: 'Unauthorized' })) };
    }
    if (u.pathname === '/api/v1/user') {
      return { status: 200, url, headers: new Headers({ 'content-type': 'application/json' }), body: Buffer.from(JSON.stringify({ full_name: 'Mara Vance', email: 'mara@private.example' })) };
    }
    if (u.pathname === '/api/v1/projects') {
      return { status: 200, url, headers: new Headers({ 'content-type': 'application/json' }), body: Buffer.from(JSON.stringify({ results: [{ id: 'p1', name: 'Inbox', inbox_project: true }], next_cursor: null })) };
    }
    if (u.pathname === '/api/v1/tasks/filter') {
      return { status: 200, url, headers: new Headers({ 'content-type': 'application/json' }), body: Buffer.from(JSON.stringify({ results: [{ id: 't1', content: 'Renew library card', project_id: 'p1', due: { date: new Date().toISOString().slice(0, 10) } }], next_cursor: null })) };
    }
    return { status: 404, url, headers: new Headers({ 'content-type': 'application/json' }), body: Buffer.from('{}') };
  };
  const app = await openNew(t, {
    webOnly: true,
    found: FOUND_CLAUDE,
    also: [createTaskAppsModule({ credentials: fakeCredentials(), fetchFn, todoistOrigin: 'https://api.todoist.com', platform: 'linux' })],
  });
  const browser = await openBrowser({ flags: BROWSER_FLAGS });
  t.after(() => browser.close());
  const page = await browser.page(`${app.origin}/`, {
    width: 1280,
    height: 800,
    before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)});`,
  });
  try {
    await page.until(() => document.querySelector('[data-action="start-use-setup"]'));
    await page.click('[data-action="start-use-setup"]');
    await page.until(() => document.querySelector('.start[data-stage="sources"] [data-reminder-provider="todoist"]'));

    // Starts disconnected; Open my Feed disabled; Apple Reminders absent on Linux.
    assert.equal(await page.run(() => document.querySelector('[data-action="start-open-feed"]')?.disabled), true);
    assert.equal(await page.run(() => Boolean(document.querySelector('[data-reminder-provider="apple-reminders"]'))), false);

    // Clicking Connect opens the inline form (Test, then Connect).
    await page.click('[data-reminder-provider="todoist"] [data-action="start-reminder-toggle"]');
    await page.until(() => document.querySelector('#start-todoist-connect #start-todoist-token'));
    const actionLabels = await page.run(() => [...document.querySelectorAll('#start-todoist-connect .start-rem-form-actions button')].map((b) => b.textContent.trim()));
    assert.deepEqual(actionLabels, ['Test', 'Connect']);

    // Test shows first name only (no surname, no email, no token).
    await page.run((tok) => { document.querySelector('#start-todoist-token').value = tok; }, FAKE_TOKEN);
    await page.click('[data-action="start-todoist-test"]');
    await page.until(() => document.querySelector('#start-todoist-connect [role="status"]')?.textContent.includes('Mara'));
    const statusText = await page.run(() => document.querySelector('#start-todoist-connect [role="status"]').textContent);
    assert.doesNotMatch(statusText, /Vance|mara@private|todoist_setup_inline/);

    // Connect submits the inline form -> Todoist connected, Arriving now shows 1 source, Open my Feed enabled!
    await page.run(() => { document.querySelector('#start-todoist-connect').requestSubmit(); });
    await page.until(() => document.querySelector('.start-arriving')?.textContent.includes('Todoist'));
    const afterConnect = await page.run(() => ({
      arriving: document.querySelector('.start-arriving')?.textContent.replace(/\s+/g, ' ').trim(),
      card: document.querySelector('[data-reminder-provider="todoist"]')?.textContent.replace(/\s+/g, ' ').trim(),
      formStillOpen: Boolean(document.querySelector('#start-todoist-connect')),
      disabled: document.querySelector('[data-action="start-open-feed"]')?.disabled,
    }));
    assert.match(afterConnect.arriving, /Arriving now · 1 source[^]*Todoist · Connected as Mara/);
    assert.match(afterConnect.card, /Todoist[^]*Connected as Mara[^]*Disconnect/);
    assert.equal(afterConnect.formStillOpen, false);
    assert.equal(afterConnect.disabled, false);

    // Open my Feed enters Feed cleanly with zero model requests during Setup.
    assert.equal(app.asked.length, 0);
    await page.click('[data-action="start-open-feed"]');
    await page.until(() => !document.querySelector('.start') && document.querySelector('[data-action="nav"][data-section="feed"][aria-current="page"]'));
  } finally {
    await page.close();
  }
});
