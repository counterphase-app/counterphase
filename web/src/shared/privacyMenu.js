import { PRIVATE_LINE, alwaysChoices, canBePrivate, isMarked, whyPrivate } from './privacy.js';
import { shortcutLabelOf } from './shortcuts.js';

const settingsEntry = (store, item) => ({ label: 'Privacy settings', icon: 'gear', act: () => store.openSetting(item.private.by === 'account' ? 'mail.accounts' : 'privacy.items') });

function alwaysEntry({ store, state, item }) {
  const choices = alwaysChoices(state, item);
  if (!choices.length) return false;
  const entries = choices.map(({ type, label, note }) => ({ label, note, icon: 'lock', act: () => void store.setPrivate(item.id, true, type) }));
  return {
    label: 'Always private…',
    note: choices.some(({ type }) => type === 'folder') ? 'This sender, domain or folder' : 'This sender or domain',
    icon: 'lock',
    submenu: entries,
    submenuLabel: 'Always private',
    submenuText: ['Always private'],
  };
}

/** Privacy entries without a leading divider (used inside the Privacy… submenu). */
export function privacyMenuItems({ store, state, item }) {
  if (!canBePrivate(state, item)) return [];
  if (item.private && !isMarked(item)) return [settingsEntry(store, item)];
  return [
    { label: item.private ? 'Remove the private mark' : 'Mark as private', icon: 'lock', key: shortcutLabelOf(state.shortcuts, 'private'), act: () => void store.togglePrivate(item.id) },
    alwaysEntry({ store, state, item }),
  ].filter((entry) => entry !== false);
}

/** Behind the dots. @param {{ store: any, state: any, el: HTMLElement, item: any }} context */
export function privacyEntries({ store, state, item }) {
  const items = privacyMenuItems({ store, state, item });
  return items.length ? [null, ...items] : [];
}

/** Behind the lock: what it means, why it is there, and the way out. */
export function privateMenu({ store, state, item }) {
  const isAccount = item.private?.by === 'account';
  return {
    label: 'Private',
    text: [
      isAccount ? 'Private. Counterphase won’t ask your agent to read, sort or summarise this mail.' : PRIVATE_LINE,
      `${whyPrivate(state, item)}. You can read, search and archive as usual.`,
      'Anything an AI read before it was private cannot be taken back.',
    ],
    entries: [
      ...(isMarked(item) ? [{ label: 'Remove the mark', icon: 'close', act: () => void store.setPrivate(item.id, false) }, alwaysEntry({ store, state, item })] : [settingsEntry(store, item)]),
    ].filter(Boolean),
  };
}
