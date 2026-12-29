/** The table of what an agent may touch: complete, and closed where it has to be. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

import { CHOICES, FIELDS, FORMS, mayTouch, PRESS } from '../src/agent/table.js';
import { changeBetween, withoutEdit } from '../src/agent/edits.js';
import { ACTION_NAMES } from '../src/frame/actions.js';
import { CHANGE_NAMES, FORM_NAMES, TYPING_NAMES } from '../src/frame/fields.js';

const missing = (names, list) => names.filter((name) => !Object.hasOwn(list, name));

test('every button, form, choice and field of the page stands in the table, and nothing else does', () => {
  const changes = CHANGE_NAMES.filter((name) => !ACTION_NAMES.includes(name));
  assert.deepEqual(missing(ACTION_NAMES, PRESS), [], 'decide what an agent may do with these, in src/agent/table.js');
  assert.deepEqual(missing(FORM_NAMES, FORMS), []);
  assert.deepEqual(missing(changes, CHOICES), []);
  assert.deepEqual(missing(TYPING_NAMES, FIELDS), []);
  for (const [names, list] of [[ACTION_NAMES, PRESS], [FORM_NAMES, FORMS], [CHANGE_NAMES, CHOICES]]) assert.deepEqual(Object.keys(list).filter((name) => !names.includes(name)), [], 'no longer on the page');
});

test('a button that is drawn somewhere and has no entry is for the person only', async () => {
  const files = (await fs.readdir(new URL('../src', import.meta.url), { recursive: true })).filter((file) => file.endsWith('.js'));
  const drawn = new Set();
  for (const file of files) for (const [, name] of (await fs.readFile(path.join(new URL('../src', import.meta.url).pathname, file), 'utf8')).matchAll(/data-action="([a-z][a-z-]*)"/g)) drawn.add(name);
  assert.ok(drawn.size > 150);
  assert.deepEqual([...drawn].filter((name) => !Object.hasOwn(PRESS, name) && !Object.hasOwn(CHOICES, name)), []);
  const el = (matches, more) => ({ dataset: {}, matches: (css) => css.split(', ').some((one) => matches.includes(one)), ...more });
  assert.equal(mayTouch(el(['[data-action]'], { dataset: { action: 'something-new' } })), 'person');
  assert.equal(mayTouch(el(['[data-action]'], { dataset: { action: 'constructor' } })), 'person');
  assert.equal(mayTouch(el(['button[type="submit"]'], { form: { id: 'new-form' } })), 'person');
  assert.equal(mayTouch(el([])), 'person');
  assert.equal(mayTouch(null), 'person');
  const field = (more) => el(['input'], { id: '', name: '', autocomplete: '', type: 'text', form: null, ...more });
  assert.equal(mayTouch(field({ id: 'new-field' })), 'person');
  // The question before an account or source goes for good (settings/removeDialog.js), and what they kept of it.
  for (const name of ['withOwn', 'fromBackups']) assert.equal(mayTouch(field({ name, type: 'checkbox', form: { id: '' } })), 'person', name);
  assert.equal(mayTouch(el(['button[type="submit"]'], { form: { id: '' } })), 'person');
  // A field that is allowed by its name and turns out to be secret stays closed.
  for (const more of [{ type: 'password' }, { type: 'file' }, { type: 'hidden' }, { name: 'key' }, { name: 'pin' }, { name: 'api-key' }, { autocomplete: 'one-time-code' }]) assert.equal(mayTouch(field({ id: 'draft-subject', ...more })), 'person', JSON.stringify(more));
  assert.equal(mayTouch(field({ id: 'draft-subject' })), 'do');
});

test('sending, deleting for good, privacy, accounts, agents and costs are for the person only', () => {
  for (const name of ['mail-reply-all', 'mail-forward', 'mail-forward-without-files', 'draft-send', 'draft-again', 'brief-row-send', 'start-sign-in', 'library-remove-saved', 'library-remove-progress', 'brief-refresh', 'todoist-disconnect', 'apple-reminders-disconnect', 'retry-sorting', 'sort-now', 'delete-all-data', 'delete-note', 'forget-change', 'clear-history', 'always-private', 'unmark-private', 'remove-private-rule', 'connect-account', 'connect-mail', 'open-mail', 'open-ai', 'open-phone', 'open-x', 'take-result',
    'approve-agent', 'remove-agent', 'mute-agent', 'page-agent', 'switch-setting', 'run-setting', 'ask-yes', 'ask-choose', 'save-rule', 'export-everything', 'start-finish', 'draft-everyone', 'draft-person', 'draft-checked', 'mail-pictures-always', 'mail-detail-retry', 'mail-reload', 'mail-search-retry']) assert.equal(PRESS[name], 'person', name);
  for (const name of ['agent-name-form', 'ask-form', 'start-add', 'place-form', 'rule-form']) assert.equal(FORMS[name], 'person', name);
  for (const name of ['change-setting', 'share-work', 'work-scope', 'start-work-consent', 'progress-share']) assert.equal(CHOICES[name], 'person', name);
  assert.equal(FIELDS['draft-instruction'], 'person');
  for (const name of ['draft-preview', 'draft-insert']) assert.equal(PRESS[name], 'person');
  for (const name of ['draft-to', 'draft-cc']) assert.equal(FIELDS[name], 'mail');
});

test('nothing changes Todoist or Apple Reminders for an agent without the person pressing it', () => {
  assert.equal(PRESS['complete-task-app'], 'asks', 'it is written to the other app at once');
  // The row menu, moving all to today, and the small window that changes the date or deletes.
  for (const name of ['reminder-menu', 'reminders-all-today', 'close-reminder-dialog']) assert.equal(PRESS[name], 'person', name);
  assert.equal(FORMS['reminder-row-form'], 'person');
  for (const name of ['reminders-new-app', 'reminders-new-list']) assert.equal(CHOICES[name], 'person', name);
  const field = { dataset: {}, matches: (css) => css.split(', ').includes('input'), id: '', autocomplete: '', type: 'date', form: { id: 'reminder-row-form' } };
  for (const name of ['title', 'note', 'day', 'time']) assert.equal(mayTouch(/** @type {any} */ ({ ...field, name })), 'person', name);
});

test('undo takes back what the agent wrote and leaves what the person typed since', () => {
  for (const [before, after, now, left] of [
    ['', 'Yes, Thursday works.', 'Yes, Thursday works. See you!', ' See you!'], ['Hi', 'Hi there', 'Hi there you', 'Hi you'], ['a b c', 'a X c', 'zz a X c yy', 'zz a b c yy'],
    ['', 'Hello Bob', 'me Hello Bob you', 'me  you'], ['one two', 'one', 'one more', 'one two more'], ['Same', 'Same', 'Same and more', 'Same and more'],
  ]) assert.equal(withoutEdit(before, after, now), left);
  assert.deepEqual(changeBetween('abc', 'abXc'), { from: 2, gone: '', came: 'X' });
  // Whatever the person types, wherever: their words stay, and without any the text is what it was.
  let seed = 7;
  const random = (n) => ((seed = (seed * 48271) % 2147483647) % n);
  const word = (letters) => Array.from({ length: 1 + random(6) }, () => letters[random(letters.length)]).join('');
  for (let round = 0; round < 3000; round += 1) {
    const before = word('abc ').repeat(random(3));
    const at = random(before.length + 1);
    const after = before.slice(0, at) + word('xyz') + before.slice(Math.min(before.length, at + random(4)));
    assert.equal(withoutEdit(before, after, after), before);
    const typed = word('123');
    const place = random(after.length + 1);
    assert.ok(withoutEdit(before, after, after.slice(0, place) + typed + after.slice(place)).includes(typed), JSON.stringify([before, after, typed, place]));
  }
});
