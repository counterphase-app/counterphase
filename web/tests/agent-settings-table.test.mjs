/** Every setting has a place in the list for agents, with the name of the page. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { NO_SETTING, PANEL_PARTS, settingOf, SETTINGS, WITHOUT_NAME } from '../server/modules/layout/settings/table.mjs';
import { ANSWERS } from '../src/places/settings/answers.js';
import { SETTINGS as ROWS } from '../src/places/settings/table.js';

const rows = [...ROWS, ...ANSWERS].filter(({ id }) => !id.startsWith('data.kept-'));

test('a setting of the page that the list for agents does not have is an error', () => {
  const known = new Set([...SETTINGS.flatMap((setting) => setting.rows), ...NO_SETTING]);
  assert.deepEqual(rows.filter(({ id }) => !known.has(id)).map(({ id }) => id), [], 'Give it a place in server/modules/layout/settings/table.mjs. In doubt: never.');
  assert.deepEqual([...known].filter((id) => !rows.some((row) => row.id === id)), [], 'These are gone from the page.');
});

test('a setting that stands for one row of the page has its name, so that an agent and the person speak of the same', () => {
  const others = ['sectionsFirst', 'hiddenSections', 'sidePanelFirst', 'weatherDegrees', 'moreAbout', 'addSource', 'removeSource', 'modules', 'ownTabs', 'backupAi', 'birthday', 'whatAgentsRead', 'phone', 'browsers', 'agents', 'updates', 'startsWithComputer', 'briefAmount', 'feedAmount'];
  const wrong = SETTINGS.filter(({ id, rows: own, title }) => own.length === 1 && !others.includes(id) && rows.find((row) => row.id === own[0]).title !== title);
  assert.deepEqual(wrong.map(({ id }) => id), []);
});

test('every entry is complete, and no name is there twice', () => {
  assert.equal(new Set(SETTINGS.map(({ id }) => id)).size, SETTINGS.length);
  for (const setting of SETTINGS) {
    assert.match(setting.id, /^[a-zA-Z]+$/, 'a line of `counterphase tool` can have it');
    assert.equal(settingOf(setting.id.toUpperCase()), setting);
    if (setting.group === 'now') assert.ok(setting.read && setting.get && setting.say && setting.change && !setting.where, setting.id);
    if (setting.group === 'ask') assert.ok(setting.where || setting.special || setting.isInBrowser || (setting.read && setting.get && setting.say && setting.send), setting.id);
    if (setting.group === 'never') assert.ok(setting.where && !setting.read && !setting.change && !setting.send, setting.id);
  }
  assert.ok(NO_SETTING.includes('general.projects'));
  assert.equal(settingOf('general.projects'), undefined);
  assert.ok(WITHOUT_NAME.every((id) => settingOf(id).group === 'now'));
});

test('core security and privacy settings stay person-only, and shortcuts is in now', () => {
  const coreNever = ['accounts', 'keys', 'whatAgentsRead', 'privateItems', 'sendingAndDeleting', 'agents', 'deleteData', 'askSeesScreen', 'resortPlaces', 'favouritesList'];
  for (const id of coreNever) {
    const entry = settingOf(id);
    assert.ok(entry, `${id} exists`);
    assert.equal(entry.group, 'never', `${id} must stay never`);
    assert.equal(entry.change, undefined, `${id} cannot be changed directly`);
    assert.equal(entry.send, undefined, `${id} cannot be suggested via send`);
  }
  assert.equal(settingOf('shortcuts')?.group, 'now');
});

test('the side panel has the same parts here as on the page', async () => {
  const { WIDGETS } = await import('../src/panel/widgets.js');
  assert.deepEqual(PANEL_PARTS, WIDGETS.map(({ id, title, name }) => [id, name || title]));
  assert.deepEqual(settingOf('sidePanelFirst').read('Today, Month, Clocks'), ['tasks', 'month', 'clocks']);
});

test('agent theme descriptions distinguish saved IDs from the current palette names', () => {
  const light = settingOf('lightLook');
  assert.match(light.about, /Use "light" for Paper/);
  assert.match(light.about, /Use "paper" for Mist/);
  for (const id of light.values) assert.equal(light.word(light.read(id)), id);
  assert.equal(light.say(light.read('light')), 'Paper');
  assert.equal(light.say(light.read('paper')), 'Mist');
});
