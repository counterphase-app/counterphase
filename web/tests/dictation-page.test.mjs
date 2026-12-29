/** Dictation as a person uses it, in a real browser with a microphone that beeps. Invented data only. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

import { NO_BROWSER } from './browser.mjs';
import { has, isKind, kind, openDictation, refuse, textOf } from './dictation-page-helpers.mjs';
import { openDemo, showGlanceWidget } from './page-helpers.mjs';

const browser = { skip: NO_BROWSER, timeout: 120_000 };
const valueOf = (selector) => document.querySelector(selector).value;
/** The microphone beside a field. */
const micOf = (selector) => document.querySelector(selector).parentElement.querySelector('[data-mic]').click();
async function dictate(page, selector) {
  await page.until((css) => document.querySelector(css), selector);
  await page.run(micOf, selector);
  await page.until(has, '.dictation', 'Done');
  await page.until(() => !document.querySelector('.dictation-words.is-empty'));
  await page.click('[data-dictation="done"]');
  await page.until(isKind, 'added');
}

test('the key starts it, Enter puts the words at the cursor, and one step takes them back', browser, async (t) => {
  const app = await openDictation(t);
  const page = await app.page('/calendar');
  await page.press('n');
  await page.until(() => document.activeElement.id === 'cal-line');
  await page.type('Now: ');
  await page.press('d', { alt: true });
  await page.until(has, '.dictation', 'Lunch with Noor');
  assert.equal(await page.run(valueOf, '#cal-line'), 'Now: ', 'nothing in the field yet, and no letter of the key');
  assert.equal(await page.run(() => document.querySelector('#cal-line').parentElement.querySelector('[data-mic]').getAttribute('aria-pressed')), 'true');
  await page.press('Enter');
  await page.until(isKind, 'added');
  assert.equal(await page.run(valueOf, '#cal-line'), 'Now: Lunch with Noor on Friday at noon');
  assert.equal(await page.run(() => document.activeElement.id), 'cal-line');
  assert.match(await page.run(textOf, '.cal-plan'), /12:00–13:00/);
  assert.equal(await page.run(textOf, '.dictation + [role="status"].sr-only'), 'Added: Lunch with Noor on Friday at noon.');
  await page.run(() => document.execCommand('undo'));
  assert.equal(await page.run(valueOf, '#cal-line'), 'Now: ');
  await page.until(() => document.querySelector('.dictation').hidden);

  // The same key ends it, and the button takes it back.
  await page.press('d', { alt: true });
  await page.until(has, '.dictation', 'Lunch with Noor');
  await page.press('d', { alt: true });
  await page.until(isKind, 'added');
  await page.click('[data-dictation="undo"]');
  assert.equal(await page.run(valueOf, '#cal-line'), 'Now: ');

  // Escape throws the words away, and only them.
  await page.press('d', { alt: true });
  await page.until(has, '.dictation', 'Lunch with Noor');
  await page.press('Escape');
  assert.equal(await page.run(kind), '');
  assert.equal(await page.run(valueOf, '#cal-line'), 'Now: ');
  assert.equal(await page.run(() => document.activeElement.id), 'cal-line');
  assert.deepEqual(page.problems.filter((text) => !/front-page/.test(text)), []);
});

test('every field where a person writes takes spoken words', browser, async (t) => {
  const app = await openDictation(t);
  app.said.words = 'Noor has the keys.';
  await app.post('items/state', { notes: [{ id: 'note-local-one', title: 'Plans', body: 'First line.', status: 'active', saved: true, pinned: false, read: true }] });
  const page = await app.page('/');
  await showGlanceWidget(page, 'Quick note');
  // Open setup controls in the same browser task that finds them, before a redraw can move them.
  const openEditor = (selector) => page.until((css) => {
    const button = document.querySelector(css);
    if (!button?.getClientRects().length || button.disabled) return false;
    button.click();
    return true;
  }, selector);
  const tryField = async (selector, wanted, { stays = false } = {}) => {
    await page.until((css) => document.querySelector(css), selector);
    const before = await page.run(valueOf, selector);
    await dictate(page, selector);
    assert.equal(await page.run(valueOf, selector), wanted, selector);
    await page.click(`[data-dictation="${stays ? 'close' : 'undo'}"]`);
    if (!stays) assert.equal(await page.run(valueOf, selector), before, `${selector} as it was`);
  };
  await tryField('#quick-note', 'Noor has the keys.');
  await page.run(() => document.activeElement.blur());
  await page.press('g');
  await tryField('#find-input', 'Noor has the keys');
  await page.press('Escape');
  await page.goTo(`${app.origin}/calendar`);
  await page.until(() => document.querySelector('.cal'));
  await page.run(() => document.activeElement.blur());
  await page.press('n');
  await tryField('#cal-line', 'Noor has the keys');
  await page.click('[data-action="open-form"]');
  await page.until(() => document.querySelector('#cal-form-title'));
  await page.run(() => (document.querySelector('#cal-form-title').value = ''));
  await tryField('#cal-form-title', 'Noor has the keys');
  await tryField('#cal-form-place', 'Noor has the keys');
  await tryField('#cal-form-note', 'Noor has the keys.');
  await page.goTo(`${app.origin}/saved/notes`);
  await page.click('[data-action="select-item"][data-id="note-local-one"]');
  await page.until(() => document.querySelector('#note-edit-body'));
  await page.run(() => document.querySelector('#note-edit-body').setSelectionRange(0, 0));
  await tryField('#note-edit-title', 'Plans Noor has the keys');
  await tryField('#note-edit-body', 'First line. Noor has the keys.');
  await page.run(() => document.activeElement.blur());
  await page.goTo(`${app.origin}/saved/notes`);
  await openEditor('[data-action="toggle-composer"]:not(#note-composer-cancel)');
  await tryField('#note-composer-title', 'Noor has the keys');
  await tryField('#note-composer-body', 'Noor has the keys.');
  await page.goTo(`${app.origin}/settings#you.topics`);
  await openEditor('[data-action="toggle-interests-editor"][aria-expanded="false"]');
  await tryField('#interest-input', 'Noor has the keys');
  await page.goTo(`${app.origin}/settings#you.rules`);
  await tryField('#rule-text', 'Noor has the keys');
  await page.goTo(`${app.origin}/`);
  await page.until(() => document.querySelector('.brief, [data-brief-board]'));
  await page.run(async () => {
    const { openPassageNote } = await import('/src/reader/highlights/noteWindow.js');
    openPassageNote({ rect: new DOMRect(300, 200, 100, 20), quote: 'A passage', save: (note) => (window.keptNote = note) });
  });
  await tryField('.passage-note textarea', 'Noor has the keys.', { stays: true });
  await page.run(() => document.querySelector('.passage-note').requestSubmit());
  assert.equal(await page.run(() => window.keptNote), 'Noor has the keys.', 'a click on the window of dictation did not close it');
});

test('without the speech model the page offers it, shows how far it is, and then listens', browser, async (t) => {
  const app = await openDictation(t, { isReady: false });
  const page = await app.page('/');
  await showGlanceWidget(page, 'Quick note');
  await page.run(micOf, '#quick-note');
  await page.until(isKind, 'offer');
  assert.match(await page.run(textOf, '.dictation'), /682 MB.*stays on this computer/);
  assert.equal(await page.run(() => document.activeElement.dataset.dictation), 'fetch');
  await page.click('[data-dictation="fetch"]');
  await page.until(has, '.dictation', '205 MB of 682 MB');
  await page.click('[data-dictation="stop-fetch"]');
  await page.until(async () => (await (await fetch('/')).text()) && document.querySelector('.dictation').hidden);
  await page.run(micOf, '#quick-note');
  await page.until(isKind, 'offer');
  app.coming.fails = 'ENOSPC';
  app.coming.gate.resolve();
  await page.click('[data-dictation="fetch"]');
  await page.until(has, '.dictation', 'There is not enough room on this disk.');
  app.coming.fails = '';
  await page.click('[data-dictation="fetch"]');
  await page.until(isKind, 'ready');
  await page.click('[data-dictation="again"]');
  await page.until(has, '.dictation', 'Lunch with Noor');
  await page.click('[data-dictation="done"]');
  await page.until(isKind, 'added');
  assert.equal(await page.run(valueOf, '#quick-note'), 'Lunch with Noor on Friday at noon.');
});

test('when the microphone cannot be used the page says what to do', browser, async (t) => {
  const app = await openDictation(t);
  const page = await app.page('/');
  await showGlanceWidget(page, 'Quick note');
  for (const [name, message, wanted] of [
    ['NotAllowedError', 'Permission denied', /blocked for this page|does not let this browser/], ['NotAllowedError', 'Permission denied by system', /computer does not let this browser/],
    ['NotFoundError', '', /No microphone found/], ['NotReadableError', '', /did not start/],
  ]) {
    await page.run(refuse, name, message);
    await page.run(micOf, '#quick-note');
    await page.until(isKind, 'problem');
    assert.match(await page.run(textOf, '.dictation'), wanted);
    await page.press('Escape');
    assert.equal(await page.run(kind), '');
  }
  await page.run(() => void Object.defineProperty(window, 'isSecureContext', { value: false }));
  await page.run(micOf, '#quick-note');
  assert.match(await page.run(textOf, '.dictation'), /secure page.*https/);
});

test('a connection that drops loses nothing', browser, async (t) => {
  const app = await openDictation(t);
  const page = await app.page('/', { before: 'const real = window.fetch; window.fetch = (path, ...rest) => (window.isAway && String(path).includes("/speech/") ? Promise.reject(new TypeError("away")) : real(path, ...rest));' });
  await showGlanceWidget(page, 'Quick note');
  await page.run(micOf, '#quick-note');
  await page.until(has, '.dictation', 'Lunch with Noor');
  await page.run(() => void (window.isAway = true));
  await page.until(has, '.dictation', 'No connection');
  await page.click('[data-dictation="done"]');
  await page.until(isKind, 'lost');
  assert.match(await page.run(textOf, '.dictation'), /still on this page/);
  await page.run(() => void (window.isAway = false));
  await page.click('[data-dictation="retry"]');
  await page.until(isKind, 'added');
  assert.equal(await page.run(valueOf, '#quick-note'), 'Lunch with Noor on Friday at noon.');
});

test('no words, no room, or no field any more', browser, async (t) => {
  const app = await openDictation(t);
  const page = await app.page('/calendar');
  await showGlanceWidget(page, 'Quick note');
  app.said.words = '';
  await page.run(micOf, '#quick-note');
  await page.until(isKind, 'listening');
  await page.click('[data-dictation="done"]');
  await page.until(has, '.dictation', 'No words heard');
  await page.click('[data-dictation="close"]');

  app.said.words = 'One two three.';
  await page.run(() => (document.querySelector('#quick-note').maxLength = 8));
  await dictate(page, '#quick-note');
  assert.equal(await page.run(valueOf, '#quick-note'), 'One two');
  assert.match(await page.run(textOf, '.dictation'), /did not fit: three/);
  await page.click('[data-dictation="undo"]');
  assert.equal(await page.run(valueOf, '#quick-note'), '');

  await page.run(() => document.activeElement.blur());
  await page.press('n');
  await page.until(() => document.activeElement.id === 'cal-line');
  await page.press('d', { alt: true });
  await page.until(has, '.dictation', 'One two three');
  await page.click('[data-action="close-card"]');
  await page.until(isKind, 'gone');
  assert.match(await page.run(textOf, '.dictation'), /One two three/);
});

test('it ends by itself after the longest time, and after a long silence', browser, async (t) => {
  const app = await openDictation(t);
  // The page itself is off, so that there is one dictation, with less patience.
  const before = `localStorage.setItem('counterphase.web.view.v1', '{"dictation":false}')`;
  const page = await app.page('/', { before });
  const impatient = async (limits) => {
    document.querySelector('.dictation').remove();
    document.body.insertAdjacentHTML('beforeend', '<span><textarea id="own"></textarea><button data-mic>Mic</button></span>');
    const { followDictation } = await import('/src/shared/dictation/page.js');
    const token = sessionStorage.getItem('counterphase.web.server.token.v1');
    followDictation({
      limits, store: { getState: () => ({ dictation: { isOn: true }, server: { speech: { state: 'ready' } } }), subscribe() {} },
      call: async (path, body) => (await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Counterphase-Token': token }, body: JSON.stringify(body) })).json(),
    });
  };
  await page.run(impatient, { seconds: 2 });
  await page.run(micOf, '#own');
  await page.until(has, '.dictation', 'seconds left');
  await page.until(has, '.dictation', 'five minutes');
  assert.equal(await page.run(valueOf, '#own'), 'Lunch with Noor on Friday at noon.');

  const other = await app.page('/', { before });
  await other.run(impatient, { quietMs: 900 });
  await other.run(micOf, '#own');
  await other.until(has, '.dictation', 'nothing was said');
});

test('the setting takes every microphone away, and the demo has none', browser, async (t) => {
  const app = await openDictation(t);
  const page = await app.page('/settings#general.speechModel');
  const shown = () => [...document.querySelectorAll('[data-mic]')].filter((mic) => mic.getClientRects().length).length;
  assert.ok(await page.until(shown));
  assert.match(await page.run(textOf, '#setting-general\\.speechModel'), /On this computer, 682 MB Remove NVIDIA Parakeet TDT 0\.6B v3 \(int8, CC BY 4\.0\), downloaded once from Hugging Face\./);
  await page.click('#control-general\\.dictation');
  await page.until(() => !document.documentElement.hasAttribute('data-dictation'));
  assert.equal(await page.run(shown), 0);
  await page.click('#control-general\\.dictation');
  await page.click('[data-action="remove-speech-model"]');
  await page.until(has, '#setting-general\\.speechModel', 'Not here yet, 682 MB Download model');

  const demo = await openDemo(t);
  const open = await demo.page('/');
  assert.equal(await open.run(shown), 0);
  assert.equal(await open.run(() => document.querySelector('.dictation')), null);
});

test('the microphone keeps its size, and a long word in a title keeps the page as wide as the phone', browser, async (t) => {
  const app = await openDictation(t);
  await app.post('items/state', { notes: [{ id: 'note-local-one', title: 'About the Donaudampfschifffahrtsgesellschaft and the bridge', body: 'First line.', status: 'active', saved: true, pinned: false, read: true }] });
  const page = await app.page('/saved/notes', { width: 390, height: 844 });
  await page.click('[data-library-list="own-notes"] .open');
  await page.until(() => document.querySelector('#note-edit-title'));
  const right = (selector) => document.querySelector(selector).getBoundingClientRect().right;
  assert.ok(await page.run(right, '#note-edit-title') <= 390);
  assert.ok(await page.run(right, '#note-edit-save') <= 390);
  await page.run(async () => {
    const { openPassageNote } = await import('/src/reader/highlights/noteWindow.js');
    openPassageNote({ rect: new DOMRect(30, 200, 100, 20), quote: 'A passage', save() {} });
  });
  const sizes = await page.run(() => [...document.querySelectorAll('[data-mic]')].filter((mic) => mic.getClientRects().length).map((mic) => mic.offsetWidth));
  assert.ok(sizes.length >= 3 && sizes.every((width) => width === 36), `${sizes}`);
});

test('dictation tidies before it appears, respects Settings and search commands, and AI polish honours Undo and typing', browser, async (t) => {
  let polishGate = null;
  let polishReply = 'We were going to check with Nora.';
  const fakeAi = {
    id: 'ai',
    start: () => ({
      askAs: async () => {
        if (polishGate) await polishGate.promise;
        return { text: polishReply, by: 'test' };
      },
    }),
  };
  const app = await openDictation(t, { extraModules: [fakeAi] });
  const configPath = path.join(app.dataDir, 'config.json');
  const current = JSON.parse(await fs.readFile(configPath, 'utf8'));
  await fs.writeFile(configPath, JSON.stringify({ ...current, ai: { type: 'local', server: 'ollama', model: 'llama3' } }, null, 2));

  // 1. Rules tidy Marc's example before it appears (note field does not invoke AI).
  app.said.words = "Thank you, Nora. Um we just wanted to be reassured that everything It's uh on track, uh thank you.";
  const page = await app.page('/');
  await showGlanceWidget(page, 'Quick note');
  await dictate(page, '#quick-note');
  assert.equal(await page.run(valueOf, '#quick-note'), "Thank you, Nora. We just wanted to be reassured that everything's on track. Thank you.");
  await page.click('[data-dictation="undo"]');
  assert.equal(await page.run(valueOf, '#quick-note'), '');

  // 2. Search field commands stay raw even when "Tidy up what I say" is on.
  app.said.words = 'Um, uh, filter by Nora';
  await page.run(() => document.activeElement.blur());
  await page.press('g');
  await dictate(page, '#find-input');
  assert.equal(await page.run(valueOf, '#find-input'), 'Um, uh, filter by Nora');
  await page.press('Escape');

  // 3. Settings choice: "Exactly as I said it" disables tidying; switching back enables it.
  await page.goTo(`${app.origin}/settings#general.dictationTidy`);
  await page.until(has, '#setting-general\\.dictationTidy', 'Tidy up what I say');
  await page.until(has, '#setting-general\\.dictationTidy', 'Exactly as I said it');
  await page.run(() => {
    const sel = document.querySelector('#control-general\\.dictationTidy');
    sel.value = 'raw';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.goTo(`${app.origin}/`);
  await page.until(() => document.documentElement.hasAttribute('data-dictation') && document.querySelector('#quick-note'));
  app.said.words = 'Um, hello Nora.';
  await dictate(page, '#quick-note');
  assert.equal(await page.run(valueOf, '#quick-note'), 'Um, hello Nora.');
  await page.click('[data-dictation="undo"]');
  await page.goTo(`${app.origin}/settings#general.dictationTidy`);
  await page.until(() => document.querySelector('#control-general\\.dictationTidy'));
  await page.run(() => {
    const sel = document.querySelector('#control-general\\.dictationTidy');
    sel.value = 'tidy';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  });

  // 4. Fast AI polish on a non-note field (#cal-line): replaces untouched text, Undo brings back the words as said.
  await page.goTo(`${app.origin}/calendar`);
  await page.until(() => document.documentElement.hasAttribute('data-dictation') && document.querySelector('.cal'));
  await page.run(() => document.activeElement.blur());
  await page.press('n');
  await page.until(() => document.activeElement.id === 'cal-line');
  app.said.words = 'Um, we was going to check with Nora.';
  polishReply = 'We were going to check with Nora.';
  polishGate = Promise.withResolvers();
  await dictate(page, '#cal-line');
  // Words appear immediately after rules without waiting for AI.
  assert.equal(await page.run(valueOf, '#cal-line'), 'We was going to check with Nora');
  polishGate.resolve();
  await page.until(() => document.querySelector('#cal-line').value === 'We were going to check with Nora');
  // Undo brings back the words as said.
  await page.click('[data-dictation="undo"]');
  assert.equal(await page.run(valueOf, '#cal-line'), 'Um, we was going to check with Nora');

  // 5. Typing while AI polish is in flight drops the AI replacement.
  await page.run(() => { const el = document.querySelector('#cal-line'); el.value = ''; el.focus(); });
  polishGate = Promise.withResolvers();
  await dictate(page, '#cal-line');
  assert.equal(await page.run(valueOf, '#cal-line'), 'We was going to check with Nora');
  await page.type(' today');
  assert.equal(await page.run(valueOf, '#cal-line'), 'We was going to check with Nora today');
  polishGate.resolve();
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(await page.run(valueOf, '#cal-line'), 'We was going to check with Nora today');
});

test('the Feed dock dictates into the reader Ask box without submitting a question', browser, async (t) => {
  const { createAskModule } = await import('../server/modules/ask/index.mjs');
  const { aiStandIn } = await import('./mail-page-helpers.mjs');
  const { default: layoutModule } = await import('../server/modules/layout/index.mjs');
  const app = await openDictation(t, { extraModules: [aiStandIn(undefined, { talkClaude: async () => { throw new Error('unexpected conversation'); } }), createAskModule(), layoutModule] });
  app.said.words = 'What changed this week';
  await app.post('layout/change', { askBarOpen: true });
  await app.post('ai/choices', { use: 'main', choice: { type: 'cli', cli: 'claude', model: 'haiku' } });
  const page = await app.page('/feed', { width: 1440, height: 900 });
  await page.click('[data-action="select-item"][data-id]');
  await page.click('#reader-ask-form [data-mic]');
  await page.until(has, '.dictation', 'Done');
  await page.until(() => !document.querySelector('.dictation-words.is-empty'));
  await page.click('[data-dictation="done"]');
  await page.until(isKind, 'added');
  assert.equal(await page.run(valueOf, '#reader-ask-form textarea'), app.said.words);
  assert.equal(await page.run(() => document.querySelectorAll('.ask-turn').length), 0);
});
