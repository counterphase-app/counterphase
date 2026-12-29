/** Changeable keyboard shortcuts: clash, reserved keys, reset, typing guard, agent + undo, dynamic UI and browser flow. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { renderAppHtml } from '../src/frame/app.js';
import { handleKeydown } from '../src/frame/keyboard.js';
import { renderShortcuts } from '../src/frame/shortcuts.js';
import { renderBrief } from '../src/places/brief/views.js';
import { renderMenu } from '../src/frame/menu.js';
import { renderCommands } from '../src/reader/commands.js';
import { renderToast } from '../src/shared/noticeView.js';
import {
  applyShortcutsPatch,
  findShortcutClash,
  formatShortcutKey,
  isMacPlatform,
  keyCap,
  keyFromEvent,
  normalizeSavedShortcuts,
  parseKeyText,
  parseShortcutsPatch,
  shownKeysOf,
  validateShortcutMap,
} from '../src/shared/shortcuts.js';
import { renderMic } from '../src/shared/dictation/mic.js';
import { openSettings } from './agent-settings-helpers.mjs';
import { NO_BROWSER } from './browser.mjs';
import { openDemo } from './page-helpers.mjs';
import { openDemoStore } from './settings-helpers.mjs';

test('off the Mac, shortcuts are shown in words; on a Mac, in its symbols', (t) => {
  const before = globalThis.window;
  t.after(() => { globalThis.window = before; });
  const on = (platform) => { globalThis.window = { navigator: { platform } }; };
  on('Win32');
  assert.equal(formatShortcutKey('Y'), 'Shift+Y');
  assert.equal(formatShortcutKey('ArrowLeft+shift'), 'Shift+←');
  assert.deepEqual(shownKeysOf({}, 'find'), ['G', 'Ctrl+K']);
  assert.match(renderMic(), /title="Dictate \(Alt\+D\)"/);
  assert.equal(keyCap('⌥+'), 'Alt+Plus');
  on('MacIntel');
  assert.equal(formatShortcutKey('Y'), '⇧Y');
  assert.deepEqual(shownKeysOf({}, 'find'), ['G', '⌘K']);
  assert.match(renderMic(), /title="Dictate \(⌥D\)"/);
});

test('clash detection catches overlapping scopes, names the clashing command, and allows disjoint scopes and swaps', () => {
  // Default map is completely clash-free.
  assert.equal(validateShortcutMap({}).ok, true);

  // Remapping Next (j) to e clashes with Done, or restore (e).
  const clash = findShortcutClash({}, 'next', 'e');
  assert.ok(clash);
  assert.equal(clash.command.id, 'done');
  assert.equal(clash.command.label, 'Done, or restore');

  // Remapping Reply (mail) to e clashes with Done (item).
  const mailClash = findShortcutClash({}, 'reply', 'e');
  assert.equal(mailClash?.command.id, 'done');

  // Calendar Edit (e) does NOT clash with Done (e) because calendar has no selected item,
  // but Calendar Today (t) DOES clash with Find (g) if moved to g.
  assert.equal(findShortcutClash({}, 'calendarEdit', 'e'), null);
  assert.equal(findShortcutClash({}, 'calendarToday', 'g')?.command.id, 'find');

  // Moving Save off b/q frees both b and q for another command.
  assert.equal(findShortcutClash({}, 'done', 'q')?.command.id, 'save');
  assert.equal(findShortcutClash({ save: 'u' }, 'done', 'q'), null);
  assert.equal(findShortcutClash({ save: 'u' }, 'done', 'b'), null);

  // Atomic swap via patch works without false self-clash.
  const swap = parseShortcutsPatch('next: k, previous: j');
  assert.equal(swap.ok, true);
  const applied = applyShortcutsPatch({}, swap);
  assert.equal(applied.ok, true);
  assert.deepEqual(applied.shortcuts, { next: 'k', previous: 'j' });

  // Reset-one clash: if done took j while next was on u, resetting next to j is refused cleanly.
  const resetClash = findShortcutClash({ next: 'u', done: 'j' }, 'next', 'j');
  assert.equal(resetClash?.command.id, 'done');
});

test('reserved browser/system keys, Esc, Tab, Enter and digits are refused everywhere', () => {
  // KeyboardEvent capture checks
  assert.deepEqual(keyFromEvent({ key: 'Shift', shiftKey: true }), { ignore: true });
  assert.deepEqual(keyFromEvent({ key: 'Escape' }), { cancel: true });

  for (const ev of [
    { key: 'Tab' },
    { key: 'Enter' },
    { key: '1' },
    { key: '0' },
    { key: 'F5' },
    { key: 'F12' },
    { key: 'Home' },
    { key: 'r', metaKey: true },
    { key: 'w', ctrlKey: true },
    { key: 'k', metaKey: true },
    { key: 'a', altKey: true },
  ]) {
    const res = keyFromEvent(ev);
    assert.equal(res.ok, false, JSON.stringify(ev));
    assert.ok(res.message);
  }

  // Valid Shift+letter and plain letter capture
  assert.deepEqual(keyFromEvent({ key: 'u' }), { ok: true, key: 'u' });
  assert.deepEqual(keyFromEvent({ key: 'U', shiftKey: true }), { ok: true, key: 'U' });
  assert.deepEqual(keyFromEvent({ key: 'ArrowLeft', shiftKey: true }), { ok: true, key: 'ArrowLeft+shift' });

  // Agent text parser rejects reserved keys
  for (const bad of ['next: esc', 'next: escape', 'next: tab', 'next: enter', 'next: 1', 'next: f5', 'next: cmd+r', 'next: ctrl+w', 'next: alt+j', 'next: ⌘k']) {
    const parsed = parseShortcutsPatch(bad);
    assert.equal(parsed.ok, false, bad);
  }
});

test('modifier error messages follow platform: Command/Option on Mac, Ctrl/Alt elsewhere', () => {
  assert.equal(isMacPlatform({ platform: 'MacIntel' }), true);
  assert.equal(isMacPlatform({ userAgentData: { platform: 'macOS' } }), true);
  assert.equal(isMacPlatform({ platform: 'Win32' }), false);
  assert.equal(isMacPlatform({ platform: 'Linux x86_64' }), false);

  // Mac wording
  assert.equal(keyFromEvent({ key: 'r', metaKey: true }, { isMac: true }).message, 'Shortcuts with Command belong to your browser or computer.');
  assert.equal(keyFromEvent({ key: 'a', altKey: true }, { isMac: true }).message, 'Shortcuts with Option belong to your computer.');
  assert.equal(parseKeyText('cmd+r', { isMac: true }).message, 'Shortcuts with Command belong to your browser or computer.');
  assert.equal(parseKeyText('opt+a', { isMac: true }).message, 'Shortcuts with Option belong to your computer.');

  // Windows / Linux wording
  assert.equal(keyFromEvent({ key: 'r', ctrlKey: true }, { isMac: false }).message, 'Shortcuts with Ctrl belong to your browser or computer.');
  assert.equal(keyFromEvent({ key: 'a', altKey: true }, { isMac: false }).message, 'Shortcuts with Alt belong to your computer.');
  assert.equal(parseKeyText('ctrl+w', { isMac: false }).message, 'Shortcuts with Ctrl belong to your browser or computer.');
  assert.equal(parseKeyText('alt+j', { isMac: false }).message, 'Shortcuts with Alt belong to your computer.');
});

test('typing in fields never triggers custom shortcuts, and recording captures keys safely before app shortcuts', async () => {
  const store = await openDemoStore();
  store.setSection('mail');
  const firstId = store.getState().selectedItem.id;
  assert.equal(store.setShortcutKey('next', 'u').ok, true);

  // Typing 'u' in an input, textarea, select or contentEditable never advances selection.
  for (const target of [
    { tagName: 'INPUT', type: 'text' },
    { tagName: 'TEXTAREA' },
    { tagName: 'SELECT' },
    { tagName: 'DIV', isContentEditable: true },
  ]) {
    assert.equal(handleKeydown({ key: 'u', target }, store), false);
    assert.equal(store.getState().selectedItem.id, firstId);
  }

  // Outside a field, 'u' triggers Next and old 'j' does not.
  assert.equal(handleKeydown({ key: 'j', target: { tagName: 'BODY' } }, store), false);
  assert.equal(store.getState().selectedItem.id, firstId);
  assert.equal(handleKeydown({ key: 'u', target: { tagName: 'BODY' } }, store), true);
  assert.notEqual(store.getState().selectedItem.id, firstId);

  // Recording mode in Settings captures '?' without opening shortcuts overlay, keeps capturing on fixed keys (kind: 'fixed')
  // and clashes (kind: 'clash'), and cancels on Esc without leaving Settings or showing Esc's fixed-key message.
  store.openSetting('shortcuts.keys');
  store.startShortcutRecording('done');
  assert.equal(handleKeydown({ key: 'Tab', target: { tagName: 'SPAN' } }, store), true);
  assert.equal(store.getState().shortcutRecording?.id, 'done');
  assert.equal(store.getState().shortcutRecording?.kind, 'fixed');
  assert.equal(store.getState().shortcutRecording?.error, 'Tab moves between controls, so it can’t be changed.');

  assert.equal(handleKeydown({ key: '?', shiftKey: true, target: { tagName: 'SPAN' } }, store), true);
  assert.equal(store.getState().showShortcuts, false, 'did not open shortcuts overlay while recording');
  assert.equal(store.getState().shortcutRecording?.kind, 'clash');
  assert.match(store.getState().shortcutRecording?.error || '', /already used for “These shortcuts”/);

  assert.equal(handleKeydown({ key: 'Escape', target: { tagName: 'SPAN' } }, store), true);
  assert.equal(store.getState().shortcutRecording, null);
  assert.equal(store.getState().section, 'settings', 'Esc cancelled recording without leaving Settings');
  assert.equal(parseKeyText('esc').message, 'Esc goes back a step, so it can’t be changed.');
});

test('help overlay, menus, Brief footer, tooltips and Undo toast reflect remapped keys', async () => {
  const store = await openDemoStore();
  assert.equal(store.setShortcutKey('next', 'u').ok, true);
  assert.equal(store.setShortcutKey('done', 'i').ok, true);
  assert.equal(store.setShortcutKey('find', 'y').ok, true);
  assert.equal(store.setShortcutKey('undo', 'U').ok, true);
  assert.equal(store.setShortcutKey('switchLook', 'I').ok, true);

  store.setSection('today');
  const state = store.getState();
  const overlay = renderShortcuts(state);
  assert.match(overlay, /<kbd>U<\/kbd> <kbd>↓<\/kbd><\/dt><dd>Next/);
  assert.match(overlay, /<kbd>I<\/kbd><\/dt><dd>Done, or restore/);
  assert.match(overlay, /<kbd>Y<\/kbd> <kbd>⌘K<\/kbd><\/dt><dd>Find anything/);
  assert.match(overlay, /<kbd>⇧U<\/kbd> <kbd>⌘Z<\/kbd><\/dt><dd>Undo/);

  const menu = renderMenu(state);
  assert.match(menu, /data-action="open-find"[^>]*title="Find \(Y\)"/);
  assert.match(overlay, /<kbd>⇧I<\/kbd><\/dt><dd>Light or dark/);

  const brief = renderBrief(state);
  assert.match(brief, /<span>Find anything<\/span><kbd>Y<\/kbd>/);
  assert.match(brief, /title="Done \(I\)"/);

  const mailItem = state.items.find((one) => one.kind === 'mail') || state.items[0];
  const cmds = renderCommands(state, mailItem);
  assert.match(cmds, /title="(Done|Restore) \(I\)"/);

  const toast = renderToast({ message: 'Done', canUndo: true }, state);
  assert.match(toast, /Undo <kbd>⇧U<\/kbd>/);

  // Reset one, Reset all, and Undo of Reset all
  assert.equal(store.resetShortcut('done').ok, true);
  assert.equal(store.getState().shortcuts.done, undefined);
  assert.equal(store.getState().shortcuts.next, 'u');

  const beforeResetAll = { ...store.getState().shortcuts };
  store.resetAllShortcuts();
  assert.deepEqual(store.getState().shortcuts, {});
  assert.equal(store.getState().toast?.message, 'Shortcuts reset.');
  assert.equal(store.getState().toast?.undoAction, 'undo-shortcuts');
  const resetToastHtml = renderToast(store.getState().toast, store.getState());
  assert.match(resetToastHtml, /Shortcuts reset\./);
  assert.match(resetToastHtml, /data-action="undo-shortcuts">Undo<\/button>/);
  assert.match(renderShortcuts(store.getState()), /<kbd>J<\/kbd> <kbd>↓<\/kbd><\/dt><dd>Next/);

  assert.equal(store.undoShortcutsReset(), true);
  assert.deepEqual(store.getState().shortcuts, beforeResetAll);
});

test('agent changes shortcuts with clash/reserved validation, undo restores defaults, and overrides survive restart', async (t) => {
  const app = await openSettings(t);
  const agent = await app.addAgent('Codex');

  // Agent clash is refused with the clashing command name; nothing changes.
  const clash = await agent.set({ shortcuts: 'next: e' });
  assert.equal(clash.status, 400);
  assert.match(clash.message, /E is already used for “Done, or restore”/);
  assert.match(clash.message, /Nothing was changed\.$/);

  // Agent reserved keys and hostile input are refused; nothing changes.
  for (const bad of ['next: esc', 'next: tab', 'next: cmd+r', 'next: 1', 'next: f5', '__proto__: u', 'next: <script>']) {
    const res = await agent.set({ shortcuts: bad });
    assert.equal(res.status, 400, bad);
  }
  assert.deepEqual((await app.sync()).shortcuts, {});

  // Valid agent remap + atomic swap succeeds, updates open page, appears in Recently changed, and Undo reverts it.
  const ok = await agent.set({ shortcuts: 'next: k, previous: j' });
  assert.equal(ok.status, 200, ok.message);
  let state = await app.sync();
  assert.deepEqual(state.shortcuts, { next: 'k', previous: 'j' });
  assert.match(state.toast?.message || '', /^Your agent: Set Next to K, set Previous to J/);

  const changes = (await app.changes()).filter(({ undone }) => !undone);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].by, 'agent');
  assert.equal(changes[0].agent, 'Codex');

  // Undo restores defaults on server and open page.
  await app.page.store.undoCustomization();
  state = await app.sync();
  assert.deepEqual(state.shortcuts, {});

  // Apply again and verify modules/layout.json persists it cleanly, and obsolete saved keys are safely stripped on load.
  assert.equal((await agent.set({ shortcuts: 'next: u' })).status, 200);
  const layoutFile = path.join(app.dataDir, 'modules', 'layout.json');
  const saved = JSON.parse(await fs.readFile(layoutFile, 'utf8'));
  assert.deepEqual(saved.layout.shortcuts, { next: 'u' });

  // Simulate an update removing an obsolete command ID while keeping valid user overrides (including swaps).
  assert.deepEqual(normalizeSavedShortcuts({ next: 'k', previous: 'j', removedOldCmd: 'z', badKey: 'Escape' }), { next: 'k', previous: 'j' });
});

test('Settings Shortcuts section works end-to-end in a real browser (clash, reserved, save, reload, overlay, reset)', { skip: NO_BROWSER, timeout: 120_000 }, async (t) => {
  const demo = await openDemo(t);
  const page = await demo.page();
  await page.goTo(`${demo.origin}/settings#shortcuts.keys`);
  await page.until(() => document.getElementById('shortcut-change-next'));

  // 0. Keyboard-reachable: focus row trigger and press Enter to start recording, Esc to cancel.
  await page.run(() => document.getElementById('shortcut-change-next').focus());
  await page.press('Enter');
  await page.until(() => document.getElementById('shortcut-capture-next'));
  await page.press('Escape');
  await page.until(() => !document.getElementById('shortcut-capture-next'));

  // 1. Click row on Next, press fixed keys (1, Tab, Enter) -> inline dim message (not red), still capturing.
  await page.click('#shortcut-change-next');
  await page.until(() => document.getElementById('shortcut-capture-next'));
  await page.press('1');
  await page.until(() => /0–9 switch places, so they can’t be changed\./.test(document.querySelector('.shortcut-error.is-fixed')?.textContent || ''));

  await page.press('Tab');
  await page.until(() => /Tab moves between controls, so it can’t be changed\./.test(document.querySelector('.shortcut-error.is-fixed')?.textContent || ''));

  await page.press('Enter');
  await page.until(() => /Enter opens the selected item, so it can’t be changed\./.test(document.querySelector('.shortcut-error.is-fixed')?.textContent || ''));

  const fixedCheck = await page.run(() => {
    const note = document.querySelector('.shortcut-error.is-fixed');
    const style = note ? getComputedStyle(note) : null;
    const probe = document.createElement('span');
    probe.style.color = 'var(--dim)';
    document.body.append(probe);
    const dimColor = getComputedStyle(probe).color;
    probe.style.color = 'var(--overdue)';
    const redColor = getComputedStyle(probe).color;
    probe.remove();
    return {
      stillCapturing: Boolean(document.getElementById('shortcut-capture-next')),
      role: note?.getAttribute('role'),
      color: style?.color,
      dimColor,
      redColor,
    };
  });
  assert.equal(fixedCheck.stillCapturing, true, 'row stays in capture mode after fixed key');
  assert.equal(fixedCheck.role, 'status');
  assert.equal(fixedCheck.color, fixedCheck.dimColor, 'fixed-key note uses dim text');
  assert.notEqual(fixedCheck.color, fixedCheck.redColor, 'fixed-key note is not red');

  // 2. Press clashing key (e) -> ink text with dim warning icon (not red); cannot swap cleanly because Calendar also uses E.
  await page.press('e');
  await page.until(() => /E is already used for “Done, or restore”\./.test(document.querySelector('.shortcut-error.is-clash')?.textContent || ''));
  const nonSwapCheck = await page.run(() => ({
    swapButton: document.getElementById('shortcut-swap-next'),
  }));
  assert.equal(nonSwapCheck.swapButton, null, 'no Swap keys button when a third command also uses the key');

  // 2b. Press swappable clashing key (k) -> ink text with dim warning icon + Swap keys button; still capturing.
  await page.press('k');
  await page.until(() => /K is already used for “Previous”\./.test(document.querySelector('.shortcut-error.is-clash')?.textContent || ''));
  const clashCheck = await page.run(() => {
    const err = document.querySelector('.shortcut-error.is-clash');
    const icon = err?.querySelector('.shortcut-warn-icon');
    const swap = document.getElementById('shortcut-swap-next');
    const probe = document.createElement('span');
    probe.style.color = 'var(--ink)';
    document.body.append(probe);
    const inkColor = getComputedStyle(probe).color;
    probe.style.color = 'var(--overdue)';
    const redColor = getComputedStyle(probe).color;
    probe.remove();
    return {
      stillCapturing: Boolean(document.getElementById('shortcut-capture-next')),
      hasIcon: Boolean(icon?.querySelector('svg')),
      swapText: swap?.textContent?.trim(),
      role: err?.getAttribute('role'),
      color: err ? getComputedStyle(err).color : null,
      inkColor,
      redColor,
    };
  });
  assert.equal(clashCheck.stillCapturing, true);
  assert.equal(clashCheck.hasIcon, true, 'clash message shows warning icon');
  assert.equal(clashCheck.swapText, 'Swap keys', 'clash offers Swap keys when valid');
  assert.equal(clashCheck.role, 'alert');
  assert.equal(clashCheck.color, clashCheck.inkColor, 'clash message uses ink text');
  assert.notEqual(clashCheck.color, clashCheck.redColor, 'clash message is not red');

  // 2c. Click Swap keys -> swaps Next (K) and Previous (J), shows "Swapped J and K." toast with Undo, and Undo puts both back.
  await page.click('#shortcut-swap-next');
  await page.until(() => document.querySelector('[data-shortcut-id="next"] .shortcut-caps')?.textContent.includes('K')
    && document.querySelector('[data-shortcut-id="previous"] .shortcut-caps')?.textContent.includes('J')
    && document.querySelector('[data-action="undo-shortcuts"]')
    && document.querySelector('.toast')?.textContent?.includes('Swapped J and K.'));
  await page.click('[data-action="undo-shortcuts"]');
  await page.until(() => document.querySelector('[data-shortcut-id="next"] .shortcut-caps')?.textContent.includes('J')
    && document.querySelector('[data-shortcut-id="previous"] .shortcut-caps')?.textContent.includes('K'));

  // 3. Click row on Next and press valid free key (u) -> saved, keycap updates to U, inline message gone.
  await page.click('#shortcut-change-next');
  await page.until(() => document.getElementById('shortcut-capture-next'));
  await page.press('u');
  await page.until(() => document.querySelector('[data-shortcut-id="next"] .shortcut-caps')?.textContent.includes('U'));
  assert.equal(await page.run(() => document.querySelector('.shortcut-error')), null);

  // 5. Persists across page reload.
  await page.run(() => location.reload());
  await page.until(() => document.querySelector('[data-shortcut-id="next"] .shortcut-caps')?.textContent.includes('U'));

  // 6. Help overlay (?) shows the remapped key U for Next.
  await page.goTo(`${demo.origin}/mail`);
  await page.until(() => document.querySelector('.item-card'));
  await page.press('?', { shift: true });
  await page.until(() => document.querySelector('.overlay-card'));
  const overlayText = await page.run(() => document.querySelector('.overlay-card').textContent);
  assert.match(overlayText, /U\s*↓\s*Next/);
  await page.press('Escape');
  await page.until(() => !document.querySelector('.overlay-card'));

  // 7. Remapped key U advances to next mail; old J does nothing; typing u in search does not trigger Next.
  const firstTitle = await page.run(() => document.querySelector('.detail-title')?.textContent);
  await page.press('j');
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(await page.run(() => document.querySelector('.detail-title')?.textContent), firstTitle, 'old key j no longer moves');

  await page.press('u');
  await page.until((prev) => document.querySelector('.detail-title')?.textContent !== prev, firstTitle);
  const secondTitle = await page.run(() => document.querySelector('.detail-title')?.textContent);

  await page.press('/');
  await page.until(() => document.activeElement?.id === 'search-input');
  await page.press('u');
  assert.equal(await page.run(() => document.getElementById('search-input').value), 'u');
  await page.press('Escape');

  // 8. Reset one and Reset all in Settings -> Shortcuts.
  await page.goTo(`${demo.origin}/settings#shortcuts.keys`);
  await page.until(() => document.getElementById('shortcut-reset-next'));
  await page.click('#shortcut-reset-next');
  await page.until(() => document.querySelector('[data-shortcut-id="next"] .shortcut-caps')?.textContent.includes('J'));

  // Remap two and test Reset all.
  await page.click('#shortcut-change-next');
  await page.until(() => document.getElementById('shortcut-capture-next'));
  await page.press('u');
  await page.until(() => document.querySelector('[data-shortcut-id="next"] .shortcut-caps')?.textContent.includes('U'));

  await page.click('#shortcut-change-done');
  await page.until(() => document.getElementById('shortcut-capture-done'));
  await page.press('i');
  await page.until(() => document.querySelector('[data-shortcut-id="done"] .shortcut-caps')?.textContent.includes('I'));

  await page.click('#reset-all-shortcuts');
  await page.until(() => document.querySelector('[data-shortcut-id="next"] .shortcut-caps')?.textContent.includes('J')
    && document.querySelector('[data-shortcut-id="done"] .shortcut-caps')?.textContent.includes('E')
    && document.querySelector('[data-action="undo-shortcuts"]'));

  // Undo restores both remapped shortcuts.
  await page.click('[data-action="undo-shortcuts"]');
  await page.until(() => document.querySelector('[data-shortcut-id="next"] .shortcut-caps')?.textContent.includes('U')
    && document.querySelector('[data-shortcut-id="done"] .shortcut-caps')?.textContent.includes('I'));

  // The look shortcut can be remapped too: the new key switches the look, and the help ('?') shows it.
  // (The menu "Settings and more" of the integrated design has theme choices of its own and no shortcut list.)
  await page.click('#shortcut-change-switchLook');
  await page.until(() => document.getElementById('shortcut-capture-switchLook'));
  await page.press('I', { shift: true });
  await page.until(() => document.querySelector('[data-shortcut-id="switchLook"] .shortcut-caps')?.textContent.includes('⇧I'));
  await page.goTo(`${demo.origin}/mail`);
  await page.until(() => document.querySelector('.item-card'));
  const theme = await page.run(() => document.documentElement.dataset.theme);
  await page.press('I', { shift: true });
  await page.until((before) => document.documentElement.dataset.theme !== before, theme);
  await page.press('?', { shift: true });
  await page.until(() => document.querySelector('.overlay-card'));
  assert.match(await page.run(() => document.querySelector('.overlay-card').textContent), /⇧I/);
  await page.press('Escape');

  assert.deepEqual(page.problems, []);
});
