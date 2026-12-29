import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import test from 'node:test';
import { NO_BROWSER, openBrowser } from './browser.mjs';
import { openNew } from './start-helpers.mjs';

// GLiNER on the computer running the tests must not change what is recommended.
process.env.COUNTERPHASE_GLINER_PYTHON = '/nowhere/python';

test('setup resumes across windows and saves priorities in the existing Settings store', { skip: NO_BROWSER }, async (t) => {
  const app = await openNew(t);
  const browser = await openBrowser({ flags: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'] });
  t.after(() => browser.close());
  const before = `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)})`;
  const pictures = process.env.COUNTERPHASE_SETUP_CAPTURES;
  if (pictures) await mkdir(pictures, { recursive: true });
  const capture = async (page, name, width) => {
    assert.equal(await page.run(() => document.querySelector('.start').scrollWidth <= innerWidth), true);
    if (pictures) await page.picture(`${pictures}/${name}-${width}.png`);
  };
  const desktop = await browser.page(app.origin, { width: 1440, height: 900, before });
  const start = (page, stage) => page.until((expected) => document.querySelector('.start')?.dataset.stage === expected, stage);
  const saveStep = async (step) => {
    for (let attempt = 0; attempt < 50; attempt += 1) {
      if ((await app.person('/api/start/state')).body.step === step) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.fail(`Setup did not save ${step}`);
  };
  await start(desktop, 'welcome');
  const phone = await browser.page(app.origin, { width: 390, height: 844, isPhone: true, before });
  await start(phone, 'welcome');
  await capture(desktop, 'welcome', 1440);
  await capture(phone, 'welcome', 390);

  // Open Change -> Choose your agent -> role pages -> back to Screen 1.
  const title = (page, text) => page.until((wanted) => document.querySelector('#start-title')?.textContent === wanted && document.activeElement?.id === 'start-title', text);
  await desktop.until(() => document.querySelector('[data-action=start-page][data-id=setup]'));
  await desktop.click('[data-action=start-page][data-id=setup]');
  await title(desktop, 'Choose your agent');
  await desktop.until(() => document.querySelectorAll('.start-role-row .start-change').length === 3);
  await capture(desktop, 'recommended', 1440);
  await desktop.click('[data-action=start-page][data-id=main].start-change');
  await title(desktop, 'Intelligence');
  await capture(desktop, 'intelligence-page', 1440);
  await desktop.until(() => document.body.textContent.includes('Codex is installed, but its sign-in could not be confirmed.'));
  await phone.until(() => document.querySelector('[data-action=start-page][data-id=setup]'));
  await phone.click('[data-action=start-page][data-id=setup]');
  await title(phone, 'Choose your agent');
  await phone.click('[data-action=start-page][data-id=sorting].start-change');
  await title(phone, 'Sorting');
  await phone.until(() => document.querySelector('.start-pick[aria-pressed=true]')?.textContent.includes('small:4b'));
  await capture(phone, 'sorting-page', 390);
  await phone.click('[data-key=go]');
  await title(phone, 'Choose your agent');
  assert.equal(await phone.run(() => Boolean(document.querySelector('#start-automatic-limit, #start-subscription-pause, .start select'))), false, 'limits are set without a question');

  // Back goes one subpage at a time, then Continue without AI advances both windows to Screen 2.
  await desktop.click('[data-action=start-back]');
  await title(desktop, 'Choose your agent');
  await desktop.click('[data-action=start-skip-ai]');
  await start(desktop, 'sources');
  await saveStep('sources');
  await start(phone, 'sources');
  await capture(desktop, 'sources', 1440);
  await capture(phone, 'sources', 390);

  // Add a source + type priorities on phone -> syncs across windows and survives reload.
  await phone.run(() => {
    const input = document.querySelector('#start-add-text');
    input.value = 'bridges.example';
    input.form.requestSubmit();
  });
  await phone.until(() => document.querySelector('.start-arriving')?.textContent.includes('Bridge Notes'));
  await phone.run(() => {
    const input = document.querySelector('#start-priority-text');
    input.value = 'more design, less sport';
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await desktop.until(() => document.querySelector('#start-priority-text')?.value === 'more design, less sport');
  await phone.goTo(app.origin);
  await start(phone, 'sources');
  await phone.until(() => document.querySelector('#start-priority-text')?.value === 'more design, less sport');
  assert.equal((await app.person('/api/ai/goals')).body.goals.goals.length, 0);

  // Open my Feed finishes Setup directly into Feed, saving priorities with zero model calls.
  await phone.until(() => !document.querySelector('[data-action=start-open-feed]')?.disabled);
  await phone.click('[data-action=start-open-feed]');
  await phone.until(() => !document.querySelector('.start'));
  await desktop.until(() => !document.querySelector('.start'));
  const [goal] = (await app.person('/api/ai/goals')).body.goals.goals;
  assert.deepEqual(goal.topics.map(({ name }) => name), ['design', 'sport']);
  assert.equal(app.asked.length, 0);

  await phone.goTo(`${app.origin}/settings#general.setup`);
  await phone.until(() => {
    const button = [...document.querySelectorAll('button')].find((el) => el.textContent.trim() === 'Go through the setup again');
    if (!button) return false;
    if (!button.getClientRects().length) {
      const details = button.closest('details');
      if (details) details.open = true;
    }
    if (!button.getClientRects().length) return false;
    button.click();
    return true;
  });
  await start(phone, 'welcome');
});

test('the web setup shows an agent suggestion and resumes without granting access', { skip: NO_BROWSER }, async (t) => {
  const app = await openNew(t, { webOnly: true });
  const request = { use: ['mail', 'articles'], feeds: ['https://bridges.example/feed'] };
  assert.equal((await app.suggest(request)).state, 'suggested');
  const first = (await app.person('/api/start/state')).body;
  assert.equal(first.agentSuggested, true);
  assert.equal(first.openedBy, null);
  assert.equal(first.way, 'steps');
  assert.equal(first.use.calendar, false);
  assert.deepEqual(first.added.map(({ title }) => title), ['Bridge Notes']);
  await app.suggest(request);
  assert.equal((await app.person('/api/start/state')).body.seq, first.seq);

  const browser = await openBrowser({ flags: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'] });
  t.after(() => browser.close());
  const before = `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(app.token)})`;
  const page = await browser.page(app.origin, { width: 1440, height: 900, before });
  await page.until(() => document.querySelector('.start')?.dataset.stage === 'welcome').catch(async (error) => {
    throw new Error(await page.run(() => document.body.innerText.slice(0, 800)), { cause: error });
  });
  await page.until(() => document.querySelector('[data-action=start-use-setup]:not(:disabled), [data-action=start-skip-ai]:not(:disabled)'));
  await page.click('[data-action=start-use-setup]:not(:disabled), [data-action=start-skip-ai]:not(:disabled)');
  await page.until(() => document.querySelector('#start-title')?.textContent === 'Connect what matters to you');
  await page.until(() => document.querySelector('.start-arriving')?.textContent.includes('Bridge Notes'));

  // Open a provider subpage (Google) and verify another tab in the same browser resumes on it.
  await page.click('[data-action=start-page][data-id=mail-google]');
  await page.until(() => document.querySelector('#start-title')?.textContent === 'Google');

  const resumed = await browser.page(app.origin, { width: 1440, height: 900, before });
  await resumed.until(() => document.querySelector('#start-title')?.textContent === 'Google');
  assert.equal((await app.suggest()).state, 'suggested');
  assert.deepEqual((await app.person('/api/start/state')).body.followed, []);
  const pictures = process.env.COUNTERPHASE_SETUP_CAPTURES;
  if (pictures) {
    await mkdir(pictures, { recursive: true });
    await resumed.picture(`${pictures}/agent-connections-1440.png`);
  }
});
