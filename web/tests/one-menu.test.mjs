/** The core shell and the saved module choices from earlier profiles. */
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { modulesInOrderOf, sectionsInOrderOf } from '../src/shared/moduleOrder.js';
import { CHOICES_TABLE, openChoices } from '../server/choices.mjs';
import { DATABASE_FILE } from '../server/database.mjs';
import { createConfigFile } from '../server/config.mjs';
import { DRAFT_MODULES } from '../server/modules/index.mjs';
import { createMailModule } from '../server/modules/mail/index.mjs';
import { HOME, WORK, FEED } from './server-choices-helpers.mjs';
import { fakeCredentials } from './server-mail-helpers.mjs';
import { MODULES } from '../server/contract.mjs';
import { NO_BROWSER } from './browser.mjs';
import { openNewPage, openNewServer } from './new-server-helpers.mjs';

const skip = NO_BROWSER;
const ids = (list) => list.map(({ id }) => id);
const menu = (selector) => [...document.querySelectorAll(selector)].map((button) => ({
  section: button.dataset.section,
  label: button.textContent.trim(),
}));
const desktop = '.nav-list button[data-action=nav]';
const mobile = ':is(.tabs, .route-design-tabs) button[data-action=nav]';
const primary = [
  { section: 'today', label: 'Brief' },
  { section: 'feed', label: 'Feed' },
  { section: 'mail', label: 'Mail' },
  { section: 'event', label: 'Agenda' },
];
const until = async (check, what) => {
  // Each change waits for the disk, which can be slow on a busy computer.
  for (const end = Date.now() + 20_000; Date.now() < end;) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail(`Waited too long for ${what}`);
};
const read = async (server) => {
  const { chosen, modules: { layout } } = (await server.person('/api/items')).body;
  return { modules: ids(chosen.modules), chosen: chosen.modules, sections: layout.sections, layout };
};

test('the order of modules and the order of sections are the same order', () => {
  const modules = ['mail', 'feeds', 'podcasts', 'calendar', 'reminders', 'notes'].map((id) => ({ id }));
  assert.deepEqual(sectionsInOrderOf(['today', 'event', 'podcast', 'mail', 'saved'], modules), ['today', 'mail', 'podcast', 'event', 'saved']);
  assert.deepEqual(ids(modulesInOrderOf(modules, ['today', 'event', 'mail', 'saved'])), ['calendar', 'feeds', 'podcasts', 'mail', 'reminders', 'notes'], 'what is hidden and what has no section keeps its place');
});

test('the old Mail-first default moves once while module visibility and personal ordering survive', () => {
  const defaults = Object.keys(MODULES);
  const legacy = ['mail', ...defaults.filter((id) => id !== 'mail')];
  const custom = legacy.toReversed();
  for (const [saved, expected] of [[legacy, defaults], [defaults, defaults], [custom, custom]]) {
    using db = new DatabaseSync(':memory:');
    db.exec(CHOICES_TABLE);
    const list = saved.map((id) => ({ id, on: !['mail', 'progress'].includes(id), ...(id === 'podcasts' ? { ownTab: true } : {}) }));
    db.prepare("INSERT INTO choices VALUES ('modules', 'list', ?)").run(JSON.stringify(list));
    const choices = openChoices(db);
    assert.deepEqual(ids(choices.modules()), expected);
    assert.equal(choices.modules().find(({ id }) => id === 'mail').on, false);
    assert.equal(choices.modules().find(({ id }) => id === 'podcasts').ownTab, true);
    const own = legacy.map((id) => list.find((entry) => entry.id === id));
    choices.change([['modules', 'list', own]]);
    assert.deepEqual(ids(openChoices(db).modules()), legacy, 'a subsequent Mail-first choice survives restart');
  }
});

test('“put podcasts first” of an agent changes the menu, and Undo puts it back', async (t) => {
  const server = await openNewServer(t);
  const before = await read(server);
  assert.equal((await server.agent('/api/layout/agent/page', { first: ['podcast'] })).status, 200);
  const after = await read(server);
  assert.equal(after.modules[0], 'podcasts');
  assert.deepEqual(after.modules.filter((id) => id !== 'podcasts'), before.modules.filter((id) => id !== 'podcasts'), 'nothing else moves');
  await server.person('/api/layout/undo', { id: after.layout.versions[0].id });
  assert.deepEqual((await read(server)).modules, before.modules);
});

test('the saved module order stays when an agent shows or hides something later', async (t) => {
  const server = await openNewServer(t);
  const { chosen } = await read(server);
  const mine = [...chosen].sort((a, b) => (b.id === 'calendar') - (a.id === 'calendar')).map(({ ready, ...one }) => one);
  await server.person('/api/choices/modules', { modules: mine });
  await until(async () => (await read(server)).sections.indexOf('event') < (await read(server)).sections.indexOf('mail'), 'the sections to follow');
  await server.agent('/api/layout/agent/page', { hide: ['mail'] });
  await server.agent('/api/layout/agent/page', { show: ['mail'] });
  const now = await read(server);
  assert.deepEqual(now.modules, ids(mine));
  assert.deepEqual(now.sections.slice(0, 3), ['today', 'event', 'reading']);
});

test('an agent change is recorded as a saved layout', async (t) => {
  const server = await openNewServer(t);
  await server.agent('/api/layout/agent/page', { first: ['podcast'] });
  const { layout, modules } = await read(server);
  assert.equal(layout.saved, true);
  assert.equal(modules[0], 'podcasts');
});

test('quick changes of the menu end in the last one, for the modules and for the sections', async (t) => {
  const server = await openNewServer(t);
  const { chosen } = await read(server);
  const list = chosen.map(({ ready, ...one }) => one);
  const mail = list.find(({ id }) => id === 'mail');
  const others = list.filter(({ id }) => id !== 'mail');
  const orders = Array.from({ length: 12 }, (_, at) => others.toSpliced((at % 6) + 1, 0, mail));
  for (const modules of orders) assert.equal((await server.person('/api/choices/modules', { modules })).status, 200);
  const last = ids(orders.at(-1));
  await until(async () => {
    const now = await read(server);
    return now.modules.join() === last.join() && now.sections.indexOf('mail') > now.sections.indexOf('event');
  }, 'the last module and section order');
});

test('the four destinations stay fixed when an older profile opens', { skip, timeout: 45_000 }, async (t) => {
  const original = await openNewServer(t, { accounts: [HOME, WORK], feeds: [FEED] });
  const { dataDir } = original;
  const { chosen } = await read(original);
  const modules = chosen.toReversed().map(({ id, on, ownTab }) => ({
    id,
    on: ['podcasts', 'progress'].includes(id) || (!['mail', 'feeds'].includes(id) && on),
    ...(ownTab !== undefined ? { ownTab: id === 'podcasts' } : {}),
  }));
  assert.equal((await original.person('/api/choices/modules', { modules })).status, 200);
  for (const [account, ai] of [[HOME.id, 'agent'], [WORK.id, 'none']]) {
    assert.equal((await original.person('/api/choices/account', { account, ai })).status, 200);
  }
  const preferences = { days: 30, done: 'bin', marksRead: true, signAs: 'Test signature' };
  assert.equal((await original.person('/api/mail/settings', preferences)).status, 200);
  assert.equal((await original.person('/api/journal/settings', { enabled: true, window: 'evening', showPrompt: false })).status, 200);
  await original.close();

  const book = path.join(dataDir, 'modules', 'mail.json');
  const snapshot = async () => {
    using db = new DatabaseSync(path.join(dataDir, DATABASE_FILE), { readOnly: true });
    return {
      choices: db.prepare("SELECT kind, id, data FROM choices WHERE kind IN ('modules', 'account') ORDER BY kind, id").all(),
      accounts: JSON.parse(await fs.readFile(book, 'utf8')).accounts,
      feeds: (await createConfigFile(dataDir).read()).feeds,
      journal: await fs.readFile(path.join(dataDir, 'modules', 'journal.json'), 'utf8'),
      mail: JSON.parse(await fs.readFile(path.join(dataDir, 'modules', 'mail-preferences.json'), 'utf8')),
    };
  };
  const before = await snapshot();
  assert.deepEqual(before.accounts, [HOME, WORK]);
  assert.equal(before.feeds[0].url, FEED.url);
  const saved = (kind, id) => JSON.parse(before.choices.find((row) => row.kind === kind && row.id === id).data);
  assert.deepEqual(saved('modules', 'list'), modules);
  assert.deepEqual(saved('account', `mail:${HOME.id}`), { ai: 'agent' });
  assert.deepEqual(saved('account', `mail:${WORK.id}`), { ai: 'none' });

  const upgraded = await openNewServer(t, {
    dataDir,
    isNew: true,
    modules: [
      createMailModule({ credentials: fakeCredentials() }),
      ...DRAFT_MODULES.filter(({ id }) => !['choices', 'mail', 'calendar', 'phone', 'ai'].includes(id)),
    ],
  });
  const { body: upgradedItems } = await upgraded.person('/api/items');
  // The Journal is part of this edition again: what the person chose for it is still there, and it stays private.
  const { enabled, window: when, showPrompt, shareWithAgent, entries } = upgradedItems.modules.journal;
  assert.deepEqual({ enabled, when, showPrompt, shareWithAgent, entries }, { enabled: true, when: 'evening', showPrompt: false, shareWithAgent: false, entries: [] });
  const page = await openNewPage(t, upgraded, '/settings#modules.list');
  await page.until(() => location.hash === '#general' && document.querySelector('.settings-body h2')?.textContent === 'General');
  assert.equal(await page.run(() => document.querySelector('#module-mail, #module-up-mail, #module-tab-podcasts')), null);
  assert.deepEqual(await page.run(menu, desktop), primary);
  await page.resize(390, 844);
  assert.deepEqual(await page.run(menu, mobile), primary);
  await page.click(':is(.tabs, .route-design-tabs) [data-section="mail"]');
  await page.until(() => location.pathname === '/mail');
  await page.click(':is(.tabs, .route-design-tabs) [data-section="event"]');
  await page.until(() => location.pathname === '/calendar');
  await page.goTo(upgraded.origin + '/');
  await page.until(() => location.pathname === '/brief');
  assert.deepEqual(await page.run(menu, mobile), primary);
  const { body: { settings } } = await upgraded.person('/api/mail/settings');
  for (const [key, value] of Object.entries(preferences)) assert.equal(settings[key], value);

  await upgraded.close();
  assert.deepEqual(await snapshot(), before);
});
