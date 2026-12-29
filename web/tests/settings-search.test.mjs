/** The search of Settings: questions as people ask them, the value in the result, and the keyboard. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { KEPT } from '../src/places/keep/words.js';
import { ANSWERS, answersShown } from '../src/places/settings/answers.js';
import { findClosest, findSettings } from '../src/places/settings/search.js';
import { USAGE_LEVEL_PRESETS } from '../src/shared/agentFirst.js';
import { SETTINGS } from '../src/places/settings/table.js';
import { goesTo } from '../src/places/settings/where.js';
import { renderAppHtml } from '../src/frame/app.js';
import { renderCalendar } from '../src/places/calendar/views.js';
import { NO_BROWSER } from './browser.mjs';
import { openNewPage, openNewServer } from './new-server-helpers.mjs';
import { everything, openDemoStore } from './settings-helpers.mjs';

const skip = NO_BROWSER;

/** What someone types, and what has to be among the first three results. */
const QUESTIONS = [
  ['how long is mail kept', 'data.kept-mail'],
  ['How long do you keep my mails?', 'data.kept-mail'],
  ['what happens when I archive', 'mail.done'],
  ['get archived items back', 'data.changes'],
  ['where did it go', 'data.changes'],
  ['where did my mail go', 'data.changes'],
  ['where do deleted mails go', 'data.kept-mail'],
  ['keep feed items longer', 'feed.keepDays'],
  ['how long are articles kept', 'data.kept-feed'],
  ['delete after', 'feed.keepDays'],
  ['old podcast episodes', 'data.kept-podcasts'],
  ['how long do saved items stay', 'data.kept-saved'],
  ['are my notes deleted', 'data.kept-notes'],
  ['what happens to my highlights', 'data.kept-notes'],
  ['how long are reminders kept', 'data.kept-reminders'],
  ['old calendar events', 'data.kept-calendar'],
  ['how long are summaries kept', 'data.kept-ai'],
  ['how long do you keep what you learnt about me', 'data.kept-learning'],
  ['how many backups are kept', 'data.kept-backups'],
  ['that video I half watched', 'data.kept-history'],
  ['undo', 'data.changes'],
  ['trash', 'mail.done'],
  ['bin', 'mail.done'],
  ['storage', 'data.storage'],
  ['history', 'data.history'],
  ['dark mode', 'modules.theme'],
  ['night mode', 'modules.theme'],
  ['bigger letters', 'modules.textSize'],
  ['change the font', 'modules.letters'],
  ['hide youtube', 'modules.list'],
  ['change the order of the menu', 'modules.list'],
  ['connect gmail', 'mail.accounts'],
  ['add a calendar', 'mail.accounts'],
  ['stop the AI', 'ai.when'],
  ['automatic summaries', 'ai.when'],
  ['use another model', 'ai.choice'],
  ['how much is left of claude', 'ai.usage'],
  ['api key', 'ai.keys'],
  ['monthly budget', 'ai.keys'],
  ['images in mail', 'mail.pictures'],
  ['mark as read', 'mail.read'],
  ['first day of the week', 'brief.weekStart'],
  ['podcast speed', 'feed.speed'],
  ['unsubscribe from a channel', 'feed.sources'],
  ['pomodoro', 'modules.focus'],
  ['stop learning', 'you.pause'],
  ['forget what you know about me', 'you.learning'],
  ['who gets my data', 'privacy.where'],
  ['do you share my mail', 'privacy.agents'],
  ['version', 'general.about'],
  ['update counterphase', 'general.about'],
  ['report a bug', 'general.about'],
  ['request a feature', 'general.about'],
  ['log out', 'general.browser'],
  ['export my notes', 'data.export'],
  ['delete everything', 'data.deleteAll'],
  ['restore a backup', 'data.restore'],
  ['colour', 'modules.theme'],
  ['color', 'modules.theme'],
  ['summarize', 'ai.when'],
  ['speak instead of typing', 'general.dictation'],
  ['which languages does dictation know', 'general.speechModel'],
  ['trendign', 'feed.trending'],
];

const onServer = async () => everything((await openDemoStore()).getState());

test('a question as people ask it finds its answer among the first three', async () => {
  const state = await onServer();
  const demo = await openDemoStore();
  const missed = QUESTIONS.flatMap(([words, id]) => {
    const found = findSettings(id === 'modules.list' ? demo.getState() : state, words).map((result) => result.id);
    return found.slice(0, 3).includes(id) ? [] : [`${words}: ${found.slice(0, 5).join(', ') || 'nothing'}, not ${id}`];
  });
  assert.deepEqual(missed, []);
});

test('the iPhone row shows only once the connection is on, while there is no iPhone app', async () => {
  const state = await onServer();
  const found = (phone) => findSettings({ ...state, server: { ...state.server, phone: { state: phone } } }, 'pair my phone').some(({ id }) => id === 'general.phone');
  assert.equal(found('off'), false);
  assert.equal(found('waiting'), true);
});

test('every row of “What is kept” is found by its words, and the result says how long', async () => {
  const state = await onServer();
  for (const { id, title, stays, words } of KEPT) {
    for (const asked of [title, `how long is ${title} kept`, ...words]) {
      const result = findSettings(state, asked).find((one) => one.id === `data.kept-${id}`);
      assert.ok(result, `${title} by “${asked}”`);
      assert.equal(result.value, stays(state.keep.limits));
    }
  }
});

test('every answer has its place, and names that of a setting', async () => {
  const state = await onServer();
  assert.equal(new Set([...SETTINGS, ...ANSWERS].map(({ id }) => id)).size, SETTINGS.length + ANSWERS.length);
  assert.equal(answersShown(state).length, ANSWERS.length);
  for (const { id, title, synonyms, within } of ANSWERS) {
    assert.ok(SETTINGS.some((setting) => setting.id === within), id);
    assert.ok(synonyms.length >= 3 && synonyms.every((word) => word === word.toLowerCase()), id);
    for (const words of [title, ...synonyms]) assert.ok(findSettings(state, words).some((result) => result.id === id), `${id} by “${words}”`);
  }
});

test('“reminders” finds the row that connects them first, and that row also stands under the accounts', async () => {
  const state = await onServer();
  for (const words of ['reminders', 'Reminders', 'apple reminders', 'todoist']) assert.equal(findSettings(state, words)[0].id, 'integrations.taskApps', words);
  for (const words of ['reminder', 'apple', 'to do', 'due', 'task apps']) assert.ok(findSettings(state, words).some(({ id }) => id === 'integrations.taskApps'), words);

  const rows = (section) => {
    const html = renderAppHtml({ ...state, section: 'settings', settings: { ...state.settings, query: '', section, isIndex: false } });
    assert.match(html, /<b id="label-integrations\.taskApps">Reminders and tasks<\/b>/, section);
    assert.match(html, /id="todoist-token-input"/, `${section} has the same control`);
    return [...html.matchAll(/ id="setting-([^"]+)"/g)].map(([, id]) => id);
  };
  const accounts = rows('mail');
  assert.equal(accounts[accounts.indexOf('mail.accounts') + 1], 'integrations.taskApps');
  assert.equal(accounts.filter((id) => id === 'integrations.taskApps').length, 1);
  assert.ok(rows('integrations').includes('integrations.taskApps'));
});

test('Agenda offers to connect reminders once, and only while none are connected', async () => {
  const state = await onServer();
  const offers = (change = {}) => {
    const one = { ...state, ready: true, chosen: { modules: [], sources: { calendar: 1 } }, ...change };
    const html = renderCalendar({ ...one, calendar: { ...one.calendar, view: 'agenda' } }, true);
    return [html.split('data-action="open-task-apps-settings"').length - 1, html.includes('Connect Apple Reminders or Todoist')];
  };
  assert.deepEqual(offers(), [1, true]);
  assert.deepEqual(offers({ taskApps: { ...state.taskApps, todoist: { ...state.taskApps.todoist, connected: true } } }), [0, false]);
  assert.deepEqual(offers({ taskApps: { ...state.taskApps, appleReminders: { ...state.taskApps.appleReminders, available: true, connected: true } } }), [0, false]);
  assert.deepEqual(offers({ isReadOnly: true }), [0, false]);
  // Without a calendar the notice above has its own button.
  assert.deepEqual(offers({ chosen: { modules: [], sources: {} }, items: state.items.filter(({ kind }) => kind !== 'event') }), [1, false]);
});

test('a result shows the value that is set now', async () => {
  const state = await onServer();
  const html = (query, change = {}) => renderAppHtml({ ...state, ...change, section: 'settings', settings: { ...state.settings, query } });
  assert.match(html('how long is mail kept'), /What is kept, and for how long · Read mail shows for 7 days/);
  assert.match(html('widgets'), /Glance widgets/);
  const demo = (await openDemoStore()).getState();
  const widgetCount = findSettings(demo, 'in the side panel').find(({ id }) => id === 'modules.widgets').value;
  assert.match(widgetCount, /^\d+ of \d+$/);
  assert.match(html('widgets', demo), new RegExp(`Widgets · ${widgetCount}`));
  assert.ok(findSettings(state, 'weather').some(({ id }) => id === 'modules.weather'));
  assert.match(html('learnt', { server: { ...state.server, ai: { ...state.server.ai, learningPause: { until: null } } } }), /Personalisation &amp; priorities · Paused/);
});

test('when nothing matches every word, the closest come, and nonsense finds nothing', async () => {
  const state = await onServer();
  assert.deepEqual(findSettings(state, 'podcast zebra'), []);
  assert.ok(findClosest(state, 'podcast zebra').length);
  const html = (query) => renderAppHtml({ ...state, section: 'settings', settings: { ...state.settings, query } });
  assert.match(html('podcast zebra'), /Nothing matches all of that/);
  assert.match(html('qqqxxx <b>'), /Nothing found[\s\S]*“qqqxxx &lt;b&gt;”/);
});

test('“Where your data goes” names what is in use, and nothing else', async () => {
  const state = await onServer();
  const ids = (change) => goesTo({ ...state, ...change }).map(({ id }) => id);
  assert.deepEqual(ids({ chosen: { modules: [], sources: {} } }), ['ai', 'agent']);
  const brief = { choices: { ...state.server.brief.choices, place: { name: 'Delft' } } };
  const local = { ...state.server.ai, usage: { ais: [{ id: 'ollama', label: 'qwen in Ollama', kind: 'local' }] } };
  assert.deepEqual(ids({ chosen: { modules: [], sources: { mail: 1, calendar: 1, feeds: 2, youtube: 1, podcasts: 1 } }, server: { ...state.server, brief, ai: local, phone: { state: 'connected' } } }), ['local', 'agent', 'mail', 'senders', 'calendar', 'sites', 'youtube', 'podcasts', 'weather', 'phone']);
});

test('Settings search Enter fails to focus the target setting because store.notify defers render past focusSetting()', { skip, timeout: 120_000 }, async (t) => {
  const page = await openNewPage(t, await openNewServer(t), '/calendar');
  const focused = () => document.activeElement.dataset.id || document.activeElement.id;
  const at = (id) => page.until((wanted) => (document.activeElement.dataset.id || document.activeElement.id) === wanted, id);
  const isOn = (id) => page.run((setting) => document.getElementById(`control-${setting}`).getAttribute('aria-checked'), id);

  // The page listens to keys when the place itself is there, a moment after the menu.
  await page.until(() => document.querySelector('#first-source'));
  await page.press(',', { meta: true });
  await page.until(() => document.getElementById('settings-search'));
  await page.press('f', { meta: true });
  await at('settings-search');
  await page.type('trending');
  await page.until(() => document.querySelector('.setting-open')?.dataset.id === 'feed.trending');
  await page.press('ArrowDown');
  await at('feed.trending');
  const before = await isOn('feed.trending');
  await page.press(' ');
  await page.until((was) => document.getElementById('control-feed.trending').getAttribute('aria-checked') !== was, before);
  assert.equal(await page.run(focused), 'feed.trending', 'the focus stays');
  await page.press('ArrowUp');
  await at('settings-search');

  await page.press('Escape');
  await page.until(() => document.getElementById('settings-search').value === '');
  await page.type('how long is mail kept');
  await page.until(() => document.querySelector('.setting-open')?.dataset.id === 'data.kept-mail');
  await page.press('Enter');
  await page.until(() => location.hash === '#data.kept-mail' && document.getElementById('setting-data.kept-mail')?.matches('.is-target'));
  assert.equal(await page.run(() => document.getElementById('setting-data.kept-mail').contains(document.activeElement)), true);

  await page.press('/');
  await at('settings-search');
  await page.type('stop the ai');
  await page.until(() => document.querySelector('.setting-open')?.dataset.id === 'ai.when');
  await page.press('Enter');
  await page.until(() => document.querySelector('.ai-dialog[open] #ai-mode-background'));
  await page.press('Escape');
  await page.until(() => !document.querySelector('.ai-dialog'));
  assert.equal(await page.run(() => location.hash), '#ai.use');

  await page.press('Escape');
  await page.until(() => location.pathname === '/calendar');
  assert.deepEqual(page.problems, []);
});

test('when the AI works, its limit and a pause are kept by the server', { skip, timeout: 120_000 }, async (t) => {
  const server = await openNewServer(t);
  const page = await openNewPage(t, server, '/settings#you.pause');
  const choose = async (id, value) => {
    await page.until((setting) => document.getElementById(`control-${setting}`), id);
    await page.run((setting, next) => {
      const select = document.getElementById(`control-${setting}`);
      select.value = next;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }, id, value);
  };
  const ai = async () => (await server.person('/api/items')).body.modules.ai;
  await choose('you.pause', '7');
  await page.until(() => document.getElementById('control-you.pause').value === 'now');
  assert.ok((await ai()).learningPause.until > Date.now());
  await choose('you.pause', 'no');
  await page.until(() => document.getElementById('control-you.pause').value === 'no');
  assert.equal((await ai()).learningPause, undefined);

  await page.press('/');
  await page.type('sorting limit');
  await choose('ai.sortingBudget', 'high');
  await page.until(() => document.getElementById('control-ai.sortingBudget').value === 'high');
  assert.equal((await ai()).agentSortingBudget, USAGE_LEVEL_PRESETS.high.limit);
  assert.equal((await ai()).usageLevel?.preset, 'high');
  await page.run(() => document.getElementById('settings-search').select());
  await page.type('when your ai works');
  await choose('ai.when', 'open');
  await page.until(() => document.getElementById('control-ai.when')?.value === 'open');
  assert.equal((await ai()).mode, 'open');
  assert.deepEqual(page.problems, []);
});
