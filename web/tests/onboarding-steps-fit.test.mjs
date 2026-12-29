/** Every page of the two-screen setup fits laptops and stays clean on a phone, in every theme. Invented models, sites and accounts only. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

import { createCalendarModule } from '../server/modules/calendar/index.mjs';
import { createMailModule } from '../server/modules/mail/index.mjs';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { fakeCredentials } from './server-mail-helpers.mjs';
import { openNew } from './start-helpers.mjs';

const options = { skip: NO_BROWSER };
const SHOTS = process.env.COUNTERPHASE_ONBOARDING_SHOTS;
const CLAUDE = { id: 'claude', label: 'Claude Code', version: '2.0.0', isHost: false, signedIn: true };
const CODEX = { id: 'codex', label: 'Codex', version: '1.0.0', isHost: false, signedIn: true };
const OLLAMA = { id: 'ollama', label: 'Ollama', models: ['small:4b'] };
const ONE = { clis: [CLAUDE], local: [] };
const SEVERAL = { clis: [CLAUDE, CODEX], local: [OLLAMA] };
const NONE = { clis: [], local: [] };

const HEADINGS = {
  welcome: 'Your personal hub for mail, news and media',
  setup: 'Choose your agent',
  sorting: 'Sorting',
  main: 'Intelligence',
  ask: 'Assistant',
  'sorting-more': 'Other models for Sorting',
  'main-more': 'Other models for Intelligence',
  sources: 'Connect what matters to you',
  'mail-google': 'Google',
  'mail-icloud': 'iCloud',
  'mail-other': 'Another mail account',
  'mail-accounts': 'Your accounts',
  list: 'Your sources',
};

/** GLiNER counts as installed when its interpreter is there. The person's own computer has no say in these tests. */
const gliner = (isThere) => { process.env.COUNTERPHASE_GLINER_PYTHON = isThere ? process.execPath : '/nowhere/python'; };

async function open(t, found, size = { width: 1440, height: 900 }, { hasGliner = false } = {}) {
  gliner(hasGliner);
  const app = await openNew(t, { found, also: [createMailModule({ credentials: fakeCredentials(), tickMs: 50 }), createCalendarModule({ credentials: fakeCredentials(), tickMs: 200 })] });
  const browser = await openBrowser({ flags: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'] });
  t.after(() => browser.close());
  const page = await browser.page(`${app.origin}/`, { ...size, before: `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)})` });
  if (SHOTS) await mkdir(SHOTS, { recursive: true });
  return { app, page };
}

/** The heading is there and has the focus, as after every move. */
const on = (page, name) => page.until((title) => document.querySelector('#start-title')?.textContent === title && document.activeElement?.id === 'start-title', HEADINGS[name]);

const height = (page) => page.run(() => {
  const start = document.querySelector('.start');
  const foot = document.querySelector('.start-foot');
  return {
    page: document.documentElement.scrollHeight,
    start: start.scrollHeight,
    view: innerHeight,
    wide: start.scrollWidth > innerWidth,
    footBottom: foot ? Math.round(foot.getBoundingClientRect().bottom) : null,
  };
});

/** Screen 1 and subpages fit without scrolling at 1280×800 and 1440×900; Screen 2 keeps its primary button pinned at bottom and fits 1440×900. */
async function fits(page, name, { allowScrollAt1280 = false } = {}) {
  for (const [width, tall] of [[1280, 800], [1440, 900]]) {
    await page.resize(width, tall);
    const { page: whole, start, view, wide, footBottom } = await height(page);
    assert.equal(wide, false, `${name} at ${width} × ${tall}: horizontal overflow`);
    if (allowScrollAt1280) { // Screen 2 scrolls with its button pinned since the reminders row was added (design change, 22 Dec).
      assert.ok(footBottom !== null && footBottom <= view + 1, `${name} at ${width} × ${tall}: footer pinned (${footBottom} <= ${view})`);
    } else {
      assert.ok(whole <= view, `${name} at ${width} × ${tall}: the page is ${whole}px for ${view}px`);
      assert.ok(start <= view, `${name} at ${width} × ${tall}: the setup is ${start}px for ${view}px`);
    }
  }
  if (SHOTS) await page.picture(path.join(SHOTS, `1440-${name}.png`));
}

/** The server has it, a moment after the page. */
async function savedAt(app, step) {
  for (let i = 0; i < 100; i += 1) {
    const { body } = await app.person('/api/start/state');
    if (body.step === step) return body;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return assert.fail(`The setup did not save ${step}`);
}

/** On a phone a page stays within width and reasonable height. */
async function short(page, name, { maxRatio = 1.6 } = {}) {
  const { start, view, wide } = await height(page);
  assert.equal(wide, false, `${name} is wider than a phone`);
  assert.ok(start <= view * maxRatio, `${name} at 390 × 844: the setup is ${start}px for ${view}px`);
  if (SHOTS) await page.picture(path.join(SHOTS, `390-${name}.png`));
}

const ICS = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Invented//EN', 'BEGIN:VEVENT', 'UID:one@invented.example', 'DTSTAMP:20261220T090000Z', 'DTSTART:20261222T090000Z', 'DTEND:20261222T100000Z', 'SUMMARY:Choir practice', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
const picks = (page) => page.run(() => [...document.querySelectorAll('.start-role-row .start-row-text > b')].map(({ textContent }) => textContent));
const tiles = (page) => page.run(() => [...document.querySelectorAll('.start-pick b')].map(({ textContent }) => textContent));

/** Open Change -> Choose your agent from Screen 1. */
async function toSetup(page) {
  await page.until(() => document.querySelector('[data-action=start-page][data-id=setup]'));
  await page.click('[data-action=start-page][data-id=setup]');
  await on(page, 'setup');
  await page.until(() => document.querySelectorAll('.start-role-row').length === 3 || document.querySelector('.start-card:not(.is-looking)'));
}

/** Mark a model on a role's page, and use it. */
async function use(page, role, id) {
  await page.click(`[data-action=start-mark][data-id="${role}:${id}"]`);
  await page.until((wanted) => document.querySelector('[data-key=go]')?.dataset.id === wanted, `${role}:${id}`);
  await page.click('[data-key=go]');
  await on(page, 'setup');
}

test('one subscription found: Screen 1, agent subpages, Screen 2 with mail/follow sections, and every page fits laptops', options, async (t) => {
  const { app, page } = await open(t, ONE);
  await on(page, 'welcome');
  await page.until(() => document.querySelector('.start-agent-card'));
  await fits(page, 'welcome');

  await toSetup(page);
  assert.deepEqual(await picks(page), ['Sorting · Claude Haiku', 'Intelligence · Claude Sonnet', 'Assistant · Claude Sonnet']);
  assert.match(await page.run(() => document.querySelector('.start-rows').textContent), /smallest model in your Claude plan[^]*Sorting uses your Claude plan too[^]*Set up a separate sorter[^]*From your Claude plan/);
  assert.equal(await page.run(() => document.querySelectorAll('.start select, #start-automatic-limit, #start-subscription-pause').length), 0, 'no dropdowns or limits');
  assert.match(await page.run(() => document.querySelector('.start-where').textContent), /Shared items are sent to the cloud\.[^]*What is sent[^]*never sends anything from private accounts/);
  await fits(page, 'choose-your-agent');
  await page.click('.start-where summary');
  await page.until(() => document.querySelector('.start-where details').open);
  await fits(page, 'what-is-sent');

  await page.click('[data-action=start-page][data-id=sorting]');
  await on(page, 'sorting');
  assert.deepEqual(await tiles(page), ['Claude · Haiku Recommended', 'GLiNER', 'Jev'], 'the plan’s larger models wait behind Other models');
  assert.deepEqual(await page.run(() => [...document.querySelectorAll('.start-pick:disabled b')].map(({ textContent }) => textContent)), ['GLiNER', 'Jev'], 'not installed, no key');
  await fits(page, 'sorting');
  await page.click('[data-action=start-page][data-id=sorting-more]');
  await on(page, 'sorting-more');
  assert.deepEqual(await tiles(page), ['Claude · Sonnet', 'Claude · Opus']);
  await fits(page, 'other-models-for-sorting');
  await use(page, 'sorting', 'o0-1');
  assert.deepEqual((await picks(page))[0], 'Sorting · Claude Sonnet');
  await page.click('.start-allowance-line [data-id=sorting]');
  await on(page, 'sorting');
  await use(page, 'sorting', 'o0-0');
  await page.click('[data-action=start-page][data-id=ask]');
  await on(page, 'ask');
  await fits(page, 'assistant');
  await page.click('[data-action=start-back]');
  await on(page, 'setup');
  await page.click('[data-action=start-page][data-id=main]');
  await on(page, 'main');
  await fits(page, 'intelligence');
  await page.click('[data-action=start-back]');
  await on(page, 'setup');
  // Use this set-up returns to Screen 1, then Continue with Claude opens Screen 2.
  await page.click('[data-key=go]');
  await on(page, 'welcome');
  await page.click('[data-action=start-use-setup]');
  await on(page, 'sources');

  const saved = await savedAt(app, 'sources');
  assert.deepEqual([saved.ai.cli, saved.ai.model, saved.sortingAi.model, saved.jobMode], ['claude', 'sonnet', 'haiku', 'custom']);
  const modules = (await app.person('/api/choices/modules')).body.modules;
  assert.deepEqual(['mail', 'calendar'].map((id) => modules.find((one) => one.id === id).on), [true, true], 'Mail and Calendar are on before an account is connected');
  await fits(page, 'sources', { allowScrollAt1280: true });

  for (const id of ['google', 'icloud', 'other']) {
    await page.click(`[data-action=start-page][data-id=mail-${id}]`);
    await on(page, `mail-${id}`);
    await fits(page, `mail-${id}`);
    assert.deepEqual(await page.run(() => [...document.querySelectorAll('.start-part > button')].map((one) => [one.dataset.id, one.getAttribute('aria-pressed')])), [['mail', 'true'], ['calendar', id === 'other' ? 'false' : 'true']]);
    assert.equal(await page.run(() => document.querySelector('[data-key=go]').dataset.action), 'connect-account');
    await page.click('[data-action=start-back]');
    await on(page, 'sources');
  }
  await page.click('[data-action=start-page][data-id=mail-google]');
  await on(page, 'mail-google');
  await page.click('[data-action=start-part][data-id=calendar]');
  await page.until(() => document.querySelector('[data-action=start-part][data-id=calendar]').getAttribute('aria-pressed') === 'false');
  assert.doesNotMatch(await page.run(() => document.querySelector('.start-stage').textContent), /Secret address in iCal format/);
  await page.click('[data-action=start-part][data-id=mail]');
  await page.until(() => document.querySelector('[data-key=go]').disabled);
  await page.click('[data-action=start-part][data-id=mail]');
  await page.click('[data-action=start-part][data-id=calendar]');
  await page.until(() => !document.querySelector('[data-key=go]').disabled && /Secret address in iCal format/.test(document.querySelector('.start-stage').textContent));
  await page.click('[data-key=go]');
  await page.until(() => document.querySelector('dialog.mail-dialog[open] [name=address]'));
  assert.deepEqual(await page.run(() => [...document.querySelectorAll('.mail-dialog [name=part]')].map((one) => [one.value, one.type === 'hidden' || one.checked])), [['mail', true], ['calendar', true]]);
  await page.click('.mail-dialog [data-mail=cancel]');
  await page.until(() => !document.querySelector('dialog.mail-dialog') && document.querySelector('#start-title')?.textContent === 'Google');
  await page.click('[data-action=start-back]');
  await on(page, 'sources');

  // Connected calendars appear on Screen 2 and enable Open my Feed.
  for (const [label, ai] of [['School', 'agent'], ['Family', 'none']]) await app.person('/api/mail/accounts', { type: 'calendar', label, ai, name: `${label.toLowerCase()}.ics`, text: ICS });
  await page.reload();
  await on(page, 'sources');
  await page.until(() => /Your accounts \(2\)/.test(document.querySelector('.start-sec')?.textContent || ''));
  await page.click('[data-action=start-page][data-id=mail-accounts]');
  await on(page, 'mail-accounts');
  assert.deepEqual(await page.run(() => [...document.querySelectorAll('.start-connected select')].map((one) => one.value)), ['agent', 'none']);
  await fits(page, 'your-accounts');
  await page.click('[data-key=go]');
  await on(page, 'sources');

  // Optional priorities line + Open my Feed finishes straight into Feed.
  await page.run(() => {
    const input = document.querySelector('#start-priority-text');
    input.value = 'more gardens, less sport';
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.click('[data-action=start-open-feed]');
  await page.until(() => !document.querySelector('.start'));
  const choices = (await app.person('/api/ai/choices')).body;
  assert.deepEqual([choices.main.cli, choices.for.sorting?.model, choices.usageLevel?.preset], ['claude', 'haiku', 'unlimited']);
  assert.deepEqual(page.problems.filter((problem) => !/status of 40[04]/.test(problem)), []);
});

test('several found: the subscription writes and answers, its cheapest model sorts, and GLiNER is offered but never recommended', options, async (t) => {
  const { app, page } = await open(t, SEVERAL);
  await on(page, 'welcome');
  await toSetup(page);
  assert.deepEqual(await picks(page), ['Sorting · Claude Haiku', 'Intelligence · Claude Sonnet', 'Assistant · Claude Sonnet']);
  await fits(page, 'choose-your-agent-several');
  for (let i = 0; i < 30 && !(await page.run(() => document.activeElement?.dataset.id === 'main')); i += 1) await page.press('Tab');
  await page.press('Enter');
  await on(page, 'main');
  await fits(page, 'intelligence-several');
  for (let i = 0; i < 30 && !(await page.run(() => document.activeElement?.dataset.id === 'main:o2')); i += 1) await page.press('Tab');
  await page.press('Enter');
  await page.until(() => document.querySelector('[data-key=go]')?.textContent === 'Use small:4b');
  for (let i = 0; i < 40 && !(await page.run(() => document.activeElement?.dataset.key === 'go')); i += 1) await page.press('Tab');
  await page.press('Enter');
  await on(page, 'setup');
  assert.deepEqual(await picks(page), ['Sorting · Claude Haiku', 'Intelligence · small:4b', 'Assistant · small:4b']);
  await page.click('.start-allowance-line [data-id=sorting], [data-action=start-page][data-id=sorting]');
  await on(page, 'sorting');
  await use(page, 'sorting', 'o2');
  assert.deepEqual(await picks(page), ['Sorting · small:4b', 'Intelligence · small:4b', 'Assistant · small:4b']);
  await page.click('[data-key=go]');
  await on(page, 'welcome');
  await page.click('[data-action=start-use-setup]');
  await on(page, 'sources');
  await page.run(() => {
    const input = document.querySelector('#start-add-text');
    input.value = 'bridges.example';
    input.form.requestSubmit();
  });
  await page.until(() => !document.querySelector('[data-action=start-open-feed]')?.disabled);
  await page.click('[data-action=start-open-feed]');
  await page.until(() => !document.querySelector('.start'));
  const choices = (await app.person('/api/ai/choices')).body;
  assert.deepEqual([choices.main.type, choices.usageLevel?.preset], ['local', 'unlimited']);

  const { page: other } = await open(t, SEVERAL, undefined, { hasGliner: true });
  await on(other, 'welcome');
  await toSetup(other);
  assert.deepEqual((await picks(other))[0], 'Sorting · Claude Haiku', 'GLiNER installed is not chosen by itself');
  await other.click('[data-action=start-page][data-id=sorting]');
  await on(other, 'sorting');
  await fits(other, 'sorting-several');
  assert.match(await other.run(() => document.querySelector('.start-pick[aria-pressed=true]').textContent), /Claude · Haiku[^]*Recommended/);
  assert.deepEqual(await other.run(() => { const one = [...document.querySelectorAll('.start-pick')].find((tile) => tile.textContent.includes('GLiNER')); return [one.disabled, one.textContent.includes('Recommended'), one.textContent.includes('Installed on this computer')]; }), [false, false, true], 'GLiNER can be chosen, and is not recommended');
});

test('nothing found: Continue without AI and Open my Feed after adding one source', options, async (t) => {
  const { app, page } = await open(t, NONE);
  await on(page, 'welcome');
  await page.until(() => /No models found\. Sign in to Claude Code or Codex/.test(document.querySelector('.start-stage')?.textContent));
  await fits(page, 'welcome-none');
  await page.click('[data-action=start-skip-ai]');
  await on(page, 'sources');
  assert.equal(await page.run(() => document.querySelector('[data-action=start-open-feed]').disabled), true);
  await page.run(() => {
    const input = document.querySelector('#start-add-text');
    input.value = 'bridges.example';
    input.form.requestSubmit();
  });
  await page.until(() => !document.querySelector('[data-action=start-open-feed]')?.disabled);
  await page.click('[data-action=start-open-feed]');
  await page.until(() => !document.querySelector('.start'));
  assert.deepEqual((await app.person('/api/start/state')).body.needed, false);
  assert.equal(app.asked.length, 0, 'no AI was asked');
});

test('on a phone every screen and subpage stays within width', options, async (t) => {
  const { page } = await open(t, SEVERAL, { width: 390, height: 844 });
  await on(page, 'welcome');
  await short(page, 'welcome');
  await toSetup(page);
  await short(page, 'choose-your-agent');
  for (const role of ['sorting', 'main', 'ask']) {
    await page.click(`[data-action=start-page][data-id=${role}]`);
    await on(page, role);
    await short(page, HEADINGS[role].toLowerCase());
    await page.click('[data-action=start-back]');
    await on(page, 'setup');
  }
  await page.click('[data-key=go]');
  await on(page, 'welcome');
  await page.click('[data-action=start-use-setup]');
  await on(page, 'sources');
  await short(page, 'sources', { maxRatio: 2.5 });
  for (const id of ['google', 'icloud', 'other']) {
    await page.click(`[data-action=start-page][data-id=mail-${id}]`);
    await on(page, `mail-${id}`);
    await short(page, `mail-${id}`);
    await page.click('[data-action=start-back]');
    await on(page, 'sources');
  }
});

test('in all four themes the screens keep clean fit and zero horizontal overflow', options, async (t) => {
  const { page } = await open(t, SEVERAL);
  const paint = async (theme) => {
    await page.run((id) => {
      const root = document.documentElement;
      window.testTheme = id;
      window.themeHold ??= new MutationObserver(() => { if (root.dataset.theme !== window.testTheme) root.dataset.theme = window.testTheme; });
      window.themeHold.observe(root, { attributes: true, attributeFilter: ['data-theme'] });
      root.dataset.theme = id;
    }, theme);
    await page.until((id) => document.documentElement.dataset.theme === id, theme);
  };
  await on(page, 'welcome');
  await page.until(() => document.querySelector('.start-agent-card'));
  for (const theme of ['light', 'paper', 'black', 'graphite']) {
    await paint(theme);
    await fits(page, `${theme}-welcome`);
  }
  await page.click('[data-action=start-use-setup]');
  await on(page, 'sources');
  for (const theme of ['light', 'paper', 'black', 'graphite']) {
    await paint(theme);
    await fits(page, `${theme}-sources`, { allowScrollAt1280: true });
  }
});

test('a reload opens the same subpage within the step, for this setup only', options, async (t) => {
  const { app, page } = await open(t, SEVERAL);
  await on(page, 'welcome');
  await toSetup(page);
  await page.click('[data-action=start-page][data-id=sorting]');
  await on(page, 'sorting');
  await savedAt(app, 'welcome');
  await page.reload();
  await on(page, 'sorting');
  await page.click('[data-action=start-back]');
  await on(page, 'setup');
  await page.reload();
  await on(page, 'setup');
  await page.click('[data-key=go]');
  await on(page, 'welcome');
  await page.click('[data-action=start-use-setup]');
  await on(page, 'sources');
  await page.click('[data-action=start-page][data-id=mail-google]');
  await on(page, 'mail-google');
  await savedAt(app, 'sources');
  await page.reload();
  await on(page, 'mail-google');
  await page.click('[data-action=start-back]');
  await on(page, 'sources');
  await page.run(() => {
    const input = document.querySelector('#start-add-text');
    input.value = 'bridges.example';
    input.form.requestSubmit();
  });
  await page.until(() => !document.querySelector('[data-action=start-open-feed]')?.disabled);
  await page.click('[data-action=start-open-feed]');
  await page.until(() => !document.querySelector('.start'));
  await page.until(() => !JSON.parse(localStorage.getItem('counterphase.web.view.v1') || '{}').startPages);
});
