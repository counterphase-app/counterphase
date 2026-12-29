import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import {
  formatShortcutKey,
  SHORTCUT_COMMANDS,
  SHORTCUT_GROUPS,
  shortcutKeyOf,
  shownKeysOf,
} from '../../shared/shortcuts.js';

/** Custom Settings control: list every command with its key, record a new key, reset one or reset all. */
export function renderShortcutsControl(state) {
  const shortcuts = state.shortcuts || {};
  const recording = state.shortcutRecording;
  const customCount = Object.keys(shortcuts).length;
  const isReadOnly = Boolean(state.isReadOnly);

  return `
    <div class="shortcuts-settings">
      <div class="shortcuts-bar">
        <p class="setting-note">Choose a command and press its new key, or reset to the defaults. Esc cancels.</p>
        <div class="shortcuts-bar-actions">
          <button type="button" class="btn" data-action="toggle-shortcuts">Show overview</button>
          <button type="button" class="btn" id="reset-all-shortcuts" data-action="reset-all-shortcuts" ${customCount && !isReadOnly ? '' : 'disabled'}>Reset all</button>
        </div>
      </div>
      ${SHORTCUT_GROUPS.map(({ id: groupId, title }) => {
        const rows = SHORTCUT_COMMANDS.filter((cmd) => cmd.group === groupId);
        if (!rows.length) return '';
        return `
          <div class="shortcuts-group">
            <h3>${escapeHtml(title)}</h3>
            <ul class="choice-list shortcuts-list">
              ${rows.map((cmd) => renderRow(cmd, shortcuts, recording, isReadOnly)).join('')}
            </ul>
          </div>`;
      }).join('')}
    </div>`;
}

function renderRow(cmd, shortcuts, recording, isReadOnly) {
  const isRecording = recording?.id === cmd.id;
  const isCustom = Boolean(shortcuts[cmd.id]);
  const caps = shownKeysOf(shortcuts, cmd.id);
  const currentKey = shortcutKeyOf(shortcuts, cmd.id);
  const defaultCap = formatShortcutKey(cmd.defaultKey);
  const err = isRecording && recording.error ? recording.error : '';
  const isFixed = isRecording && recording.kind === 'fixed';

  const labelHtml = `
    <span class="shortcut-label">
      ${isCustom ? '<span class="shortcut-dot" aria-hidden="true"></span><span class="sr-only">Changed. </span>' : ''}
      <b>${escapeHtml(cmd.label)}</b>
      ${cmd.placeLabel ? `<span class="shortcut-scope">${escapeHtml(cmd.placeLabel)}</span>` : ''}
    </span>`;

  if (isRecording) {
    const messageHtml = !err
      ? ''
      : isFixed
        ? `<p class="shortcut-error is-fixed" role="status">${escapeHtml(err)}</p>`
        : `<p class="shortcut-error is-clash" role="alert"><span class="shortcut-warn-icon" aria-hidden="true">${iconSvg('need', 14)}</span><span>${escapeHtml(err)}</span>${recording.swap ? `<button type="button" class="shortcut-swap" id="shortcut-swap-${cmd.id}" data-action="swap-shortcut">Swap keys</button>` : ''}</p>`;
    return `
      <li class="shortcut-row is-recording ${isCustom ? 'is-custom' : ''}" data-key="shortcut-${cmd.id}" data-shortcut-id="${cmd.id}">
        <div class="shortcut-main">
          ${labelHtml}
          <span class="shortcut-controls">
            <span class="shortcut-capture" role="status" aria-live="polite" tabindex="0" id="shortcut-capture-${cmd.id}">Press a key…</span>
            <button type="button" class="btn" data-action="cancel-shortcut-recording">Cancel</button>
          </span>
        </div>
        ${messageHtml}
      </li>`;
  }

  const capsHtml = `<span class="shortcut-caps" aria-label="Key: ${escapeHtml(formatShortcutKey(currentKey))}">${caps.map((cap) => `<kbd>${escapeHtml(cap)}</kbd>`).join(' ')}</span>`;
  const triggerInner = `
    ${labelHtml}
    <span class="shortcut-right">
      ${isReadOnly ? '' : '<span class="shortcut-change-hint" aria-hidden="true">Change</span>'}
      ${capsHtml}
    </span>`;

  return `
    <li class="shortcut-row ${isCustom ? 'is-custom' : ''}" data-key="shortcut-${cmd.id}" data-shortcut-id="${cmd.id}">
      <div class="shortcut-main">
        ${isReadOnly
          ? `<div class="shortcut-trigger is-readonly">${triggerInner}</div>`
          : `<button type="button" class="shortcut-trigger" id="shortcut-change-${cmd.id}" data-action="record-shortcut" data-id="${cmd.id}" aria-label="Change shortcut for ${escapeHtml(cmd.label)}, currently ${escapeHtml(formatShortcutKey(currentKey))}">${triggerInner}</button>`}
        ${isCustom && !isReadOnly ? `<button type="button" class="shortcut-reset" id="shortcut-reset-${cmd.id}" data-action="reset-shortcut" data-id="${cmd.id}" title="Reset to ${escapeHtml(defaultCap)}" aria-label="Reset ${escapeHtml(cmd.label)} to ${escapeHtml(defaultCap)}">Reset</button>` : ''}
        ${isReadOnly ? '' : '<span class="shortcut-chevron" aria-hidden="true">›</span>'}
      </div>
    </li>`;
}
