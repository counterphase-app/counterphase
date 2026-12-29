/** Confirmation and Undo words for settings changed by Ask. */
import { SHORTCUT_BY_ID, formatShortcutKey } from '../../../src/shared/shortcuts.js';

const cap = (value) => {
  const text = String(value ?? '');
  return text ? `${text[0].toUpperCase()}${text.slice(1)}` : '';
};

const commandName = (id) => {
  if (id === 'done') return 'Archive';
  const label = SHORTCUT_BY_ID[id]?.label;
  return label ? label.split(',')[0].trim() : String(id);
};

const keyCap = (key) => formatShortcutKey(String(key ?? ''));

const appearanceKind = (value) => {
  const lower = String(value ?? '').toLowerCase();
  return lower === 'dark' || lower === 'light' ? lower : null;
};

/** @param {{ setting: string, title?: string, value?: string, from?: string, keys?: { command: string, from: string, to: string }[] }} change */
export function confirmLine({ setting, title, value, keys }) {
  if (setting === 'appearance') {
    const kind = appearanceKind(value);
    if (kind === 'dark') return 'Dark mode on.';
    if (kind === 'light') return 'Dark mode off.';
  }
  if (setting === 'briefAmount') return `How much to show: ${cap(value)}.`;
  if (setting === 'shortcuts' && Array.isArray(keys) && keys.length) {
    return keys.map(({ command, to }) => `${commandName(command)} is now ${keyCap(to)}.`).join(' ');
  }
  return `${title || setting}: ${cap(value)}.`;
}

/** @param {{ setting: string, title?: string, value?: string, from?: string, keys?: { command: string, from: string, to: string }[] }} change */
export function undoLine({ setting, title, value, from, keys }) {
  if (setting === 'appearance') {
    const kind = appearanceKind(value);
    if (kind === 'dark') return 'Back to light mode.';
    if (kind === 'light') return 'Back to dark mode.';
  }
  if (setting === 'briefAmount') return `Back to ${cap(from)}.`;
  if (setting === 'shortcuts' && Array.isArray(keys) && keys.length) {
    return keys.map(({ command, from: oldKey }) => `${commandName(command)} is back to ${keyCap(oldKey)}.`).join(' ');
  }
  return `${title || setting} is back to ${cap(from)}.`;
}
