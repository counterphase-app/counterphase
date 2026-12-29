/**
 * Customisable keyboard shortcuts: canonical command registry, key formatting, reserved-key rules,
 * clash detection and agent text parsing. Pure, zero DOM, shared between web client and server.
 */

const POLLUTION_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export const SHORTCUT_GROUPS = Object.freeze([
  { id: 'move', title: 'Move and open' },
  { id: 'item', title: 'This item' },
  { id: 'play', title: 'While it plays' },
  { id: 'calendar', title: 'Calendar' },
  { id: 'all', title: 'Everywhere' },
]);

/**
 * Every customisable command in Counterphase.
 *
 * `defaultKey` is the primary canonical key. `defaultAlts` work only while the command keeps its default
 * (so moving it frees them). `fixedKeys` stay active alongside the primary key even after remapping
 * (such as ↑/↓ for Previous/Next and Enter for Open). `fixedShown` are extra caps shown in the overview.
 *
 * @typedef {'move' | 'item' | 'play' | 'calendar' | 'all'} ShortcutGroup
 * @typedef {'move' | 'item' | 'mail' | 'saved' | 'brief' | 'play' | 'calendar' | 'all'} ShortcutScope
 * @typedef {{
 *   id: string,
 *   label: string,
 *   group: ShortcutGroup,
 *   scope: ShortcutScope,
 *   placeLabel?: string,
 *   defaultKey: string,
 *   defaultAlts?: readonly string[],
 *   defaultShown?: readonly string[],
 *   fixedKeys?: readonly string[],
 *   fixedShown?: readonly string[],
 * }} ShortcutCommand
 */

/** @type {readonly ShortcutCommand[]} */
export const SHORTCUT_COMMANDS = Object.freeze([
  // Move and open
  { id: 'next', label: 'Next', group: 'move', scope: 'move', defaultKey: 'j', fixedKeys: ['arrowdown'], fixedShown: ['↓'] },
  { id: 'previous', label: 'Previous', group: 'move', scope: 'move', defaultKey: 'k', fixedKeys: ['arrowup'], fixedShown: ['↑'] },
  { id: 'open', label: 'Open', group: 'move', scope: 'move', defaultKey: 'o', fixedKeys: ['enter', ' '], fixedShown: ['Enter'] },
  { id: 'mailJustIn', label: 'Just in', group: 'move', scope: 'mail', placeLabel: 'Mail', defaultKey: 'J' },

  // This item
  { id: 'done', label: 'Done, or restore', group: 'item', scope: 'item', defaultKey: 'e' },
  { id: 'later', label: 'Later, or back', group: 'item', scope: 'item', defaultKey: 'l' },
  { id: 'save', label: 'Save, or remove', group: 'item', scope: 'item', defaultKey: 'b', defaultAlts: ['q'], defaultShown: ['Q', 'B'] },
  { id: 'pin', label: 'Pin to Brief', group: 'item', scope: 'item', defaultKey: 'p' },
  { id: 'addToBrief', label: 'Add to today’s Brief', group: 'item', scope: 'item', defaultKey: 'B' },
  { id: 'private', label: 'Toggle private status', group: 'item', scope: 'item', defaultKey: 'L' },
  { id: 'reply', label: 'Reply', group: 'item', scope: 'mail', placeLabel: 'Mail', defaultKey: 'r' },
  { id: 'replyAll', label: 'Reply all', group: 'item', scope: 'mail', placeLabel: 'Mail', defaultKey: 'R' },
  { id: 'forward', label: 'Forward', group: 'item', scope: 'mail', placeLabel: 'Mail', defaultKey: 'F' },
  { id: 'newMessage', label: 'New message', group: 'item', scope: 'mail', placeLabel: 'Mail', defaultKey: 'c' },
  { id: 'markRead', label: 'Mark as read, or unread', group: 'item', scope: 'mail', placeLabel: 'Mail', defaultKey: 'm' },
  { id: 'readingView', label: 'Read in Focus', group: 'item', scope: 'mail', placeLabel: 'Mail and articles', defaultKey: 't' },
  { id: 'removeSaved', label: 'Remove from Saved', group: 'item', scope: 'saved', placeLabel: 'Library', defaultKey: 'backspace', defaultAlts: ['delete'] },
  { id: 'saveToNotes', label: 'Save to notes folder', group: 'item', scope: 'item', defaultKey: 'S' },
  { id: 'more', label: 'More like this', group: 'item', scope: 'item', defaultKey: '+', defaultAlts: ['='] },
  { id: 'less', label: 'Less like this', group: 'item', scope: 'item', defaultKey: '-', defaultAlts: ['−'] },
  { id: 'openOriginal', label: 'Open the original', group: 'item', scope: 'item', defaultKey: 'w' },
  { id: 'share', label: 'Share', group: 'item', scope: 'item', defaultKey: 'H' },
  { id: 'highlight', label: 'Highlight the selected text', group: 'item', scope: 'item', defaultKey: 'h' },
  { id: 'focus', label: 'Focus: only this', group: 'item', scope: 'item', defaultKey: 'f' },
  { id: 'note', label: 'New note, or a note on this item', group: 'item', scope: 'item', defaultKey: 'n' },

  // While it plays
  { id: 'playPause', label: 'Play or pause', group: 'play', scope: 'play', defaultKey: ' ' },
  { id: 'playPauseAny', label: 'Play or pause what is on', group: 'play', scope: 'all', defaultKey: 'P' },
  { id: 'skipBack', label: 'Back 15 seconds', group: 'play', scope: 'play', defaultKey: 'arrowleft' },
  { id: 'skipForward', label: 'Forward 30 seconds', group: 'play', scope: 'play', defaultKey: 'arrowright' },
  { id: 'prevChapter', label: 'Previous chapter', group: 'play', scope: 'play', defaultKey: 'ArrowLeft+shift' },
  { id: 'nextChapter', label: 'Next chapter', group: 'play', scope: 'play', defaultKey: 'ArrowRight+shift' },
  { id: 'slower', label: 'Slower', group: 'play', scope: 'play', defaultKey: '[' },
  { id: 'faster', label: 'Faster', group: 'play', scope: 'play', defaultKey: ']' },

  // Calendar
  { id: 'calendarToday', label: 'Today', group: 'calendar', scope: 'calendar', placeLabel: 'Calendar', defaultKey: 't' },
  { id: 'calendarView', label: 'Next view', group: 'calendar', scope: 'calendar', placeLabel: 'Calendar', defaultKey: 'v' },
  { id: 'calendarTick', label: 'Tick off a reminder', group: 'calendar', scope: 'calendar', placeLabel: 'Calendar', defaultKey: 'x' },
  { id: 'calendarEdit', label: 'Edit, or move to another day', group: 'calendar', scope: 'calendar', placeLabel: 'Calendar', defaultKey: 'e', defaultAlts: ['d'] },
  { id: 'calendarAdd', label: 'Add an event or a reminder', group: 'calendar', scope: 'calendar', placeLabel: 'Calendar', defaultKey: 'n' },
  { id: 'calendarRemove', label: 'Remove from the calendar', group: 'calendar', scope: 'calendar', placeLabel: 'Calendar', defaultKey: 'backspace', defaultAlts: ['delete'] },

  // Everywhere
  { id: 'find', label: 'Find anything', group: 'all', scope: 'all', defaultKey: 'g', fixedShown: ['⌘K'] },
  { id: 'library', label: 'Open Library', group: 'all', scope: 'all', defaultKey: 'Y' },
  { id: 'search', label: 'Search here', group: 'all', scope: 'all', defaultKey: '/' },
  { id: 'toggleRest', label: 'Show or hide everything else', group: 'all', scope: 'brief', placeLabel: 'Brief', defaultKey: 'a' },
  { id: 'refreshBrief', label: 'Write a new edition', group: 'all', scope: 'brief', placeLabel: 'Brief', defaultKey: 'R' },
  { id: 'ask', label: 'Ask about this', group: 'all', scope: 'all', defaultKey: 'a' },
  { id: 'summary', label: 'Summary of this item', group: 'all', scope: 'all', defaultKey: 's' },
  { id: 'panel', label: 'Side panel', group: 'all', scope: 'all', defaultKey: ']' },
  { id: 'undo', label: 'Undo', group: 'all', scope: 'all', defaultKey: 'z', fixedShown: ['⌘Z'] },
  { id: 'settings', label: 'Settings', group: 'all', scope: 'all', defaultKey: ',', fixedShown: ['⌘,'] },
  { id: 'switchLook', label: 'Light or dark', group: 'all', scope: 'all', defaultKey: 'D' },
  { id: 'shortcuts', label: 'These shortcuts', group: 'all', scope: 'all', defaultKey: '?' },
]);

export const SHORTCUT_BY_ID = Object.freeze(Object.fromEntries(SHORTCUT_COMMANDS.map((cmd) => [cmd.id, cmd])));
export const DEFAULT_SHORTCUTS = Object.freeze({});

const ALLOWED_SYMBOLS = new Set(Array.from("/?,.;'[]\\-+=`!@#$%^&*()_{}|:\"<>~"));
const BARE_MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'OS', 'CapsLock', 'Fn', 'Dead', 'Unidentified', 'Process', 'Compose']);
const SYSTEM_KEYS = new Set([
  'Home', 'End', 'PageUp', 'PageDown', 'Insert', 'PrintScreen', 'ScrollLock', 'Pause', 'ContextMenu', 'Clear',
  'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12',
]);
const CANONICAL_SPECIALS = new Set([
  ' ', 'backspace', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright',
  'ArrowUp+shift', 'ArrowDown+shift', 'ArrowLeft+shift', 'ArrowRight+shift',
]);

/** Whether the current environment is macOS (works in browsers and Node). */
export function isMacPlatform(env) {
  if (typeof env === 'boolean') return env;
  const nav = env ?? globalThis.navigator;
  const plat = nav?.userAgentData?.platform || nav?.platform || nav?.userAgent || '';
  if (plat) return /mac|iphone|ipad|ipod|darwin/i.test(plat);
  return typeof process !== 'undefined' && process.platform === 'darwin';
}

const primaryModifierName = (isMac) => (isMac ? 'Command' : 'Ctrl');
const secondaryModifierName = (isMac) => (isMac ? 'Option' : 'Alt');
const primaryModifierMessage = (isMac) => `Shortcuts with ${primaryModifierName(isMac)} belong to your browser or computer.`;
const secondaryModifierMessage = (isMac) => `Shortcuts with ${secondaryModifierName(isMac)} belong to your computer.`;
const INVALID_KEY_MESSAGE = 'Use a letter, symbol, Space, Backspace or an arrow key, with or without Shift.';

/** Pairs that intentionally share their default key (different contexts: episode player vs panel; Brief front page vs Ask). */
const ALLOWED_DEFAULT_PAIRS = new Set(['faster|panel', 'panel|faster', 'ask|toggleRest', 'toggleRest|ask']);

/**
 * Whether two scopes can both be active on the same screen.
 * Calendar has no selected item, so calendar commands only overlap with calendar, move and all.
 */
function scopesOverlap(a, b) {
  if (a === b) return true;
  if (a === 'all' || b === 'all' || a === 'move' || b === 'move') return true;
  if (a === 'calendar' || b === 'calendar') return false;
  if (a === 'mail' && ['saved', 'brief', 'play'].includes(b)) return false;
  if (b === 'mail' && ['saved', 'brief', 'play'].includes(a)) return false;
  if (a === 'saved' && b === 'brief') return false;
  if (b === 'saved' && a === 'brief') return false;
  return true;
}

/**
 * Key symbols are a Mac’s. In a browser elsewhere the same keys are written out, as in “Shift+Y”. Every shortcut that is
 * shown goes through here. Without a window, as in the server and in tests, the symbols stay.
 */
export function keyCap(cap) {
  if (!globalThis.window || isMacPlatform(globalThis.window.navigator)) return cap;
  return cap.replace('⌥+', 'Alt+Plus').replace(/⇧/g, 'Shift+').replace(/⌥/g, 'Alt+').replace(/⌘/g, 'Ctrl+');
}

/** Human-readable cap for a canonical key (as shown in kbd tags, tooltips, menus and Settings). */
export function formatShortcutKey(key) {
  return keyCap(macCap(key));
}

function macCap(key) {
  if (key === ' ') return 'Space';
  if (key === 'backspace' || key === 'delete') return '⌫';
  if (key === 'arrowup') return '↑';
  if (key === 'arrowdown') return '↓';
  if (key === 'arrowleft') return '←';
  if (key === 'arrowright') return '→';
  if (key === 'ArrowUp+shift') return '⇧↑';
  if (key === 'ArrowDown+shift') return '⇧↓';
  if (key === 'ArrowLeft+shift') return '⇧←';
  if (key === 'ArrowRight+shift') return '⇧→';
  if (key === '-') return '−';
  if (/^[A-Z]$/.test(key)) return `⇧${key}`;
  if (/^[a-z]$/.test(key)) return key.toUpperCase();
  return String(key);
}

/** Whether `key` is a valid, non-reserved canonical key string. */
export function isValidCanonicalKey(key) {
  if (typeof key !== 'string' || !key.length) return false;
  if (CANONICAL_SPECIALS.has(key)) return true;
  if (/^[a-zA-Z]$/.test(key)) return true;
  if (key.length === 1 && ALLOWED_SYMBOLS.has(key)) return true;
  return false;
}

/** Primary canonical key currently bound to `id`. */
export function shortcutKeyOf(shortcuts, id) {
  const cmd = SHORTCUT_BY_ID[id];
  if (!cmd) return '';
  const custom = shortcuts && typeof shortcuts === 'object' ? shortcuts[id] : undefined;
  return typeof custom === 'string' && isValidCanonicalKey(custom) ? custom : cmd.defaultKey;
}

/** Primary display label for `id` (e.g. `'E'`, `'⇧D'`, `'Space'`). */
export function shortcutLabelOf(shortcuts, id) {
  const key = shortcutKeyOf(shortcuts, id);
  return key ? formatShortcutKey(key) : '';
}

/** All runtime keys that trigger `id`, given current overrides. */
export function runtimeKeysOf(shortcuts, id) {
  const cmd = SHORTCUT_BY_ID[id];
  if (!cmd) return [];
  const custom = shortcuts && typeof shortcuts === 'object' ? shortcuts[id] : undefined;
  const isCustom = typeof custom === 'string' && isValidCanonicalKey(custom) && custom !== cmd.defaultKey;
  const primary = isCustom ? custom : cmd.defaultKey;
  const primaryList = primary === 'backspace' ? ['backspace', 'delete'] : [primary];
  const alts = isCustom ? [] : (cmd.defaultAlts || []);
  const fixed = cmd.fixedKeys || [];
  return [...new Set([...primaryList, ...alts, ...fixed])];
}

/** Display caps shown in the `?` shortcuts overlay for `id`. */
export function shownKeysOf(shortcuts, id) {
  const cmd = SHORTCUT_BY_ID[id];
  if (!cmd) return [];
  const custom = shortcuts && typeof shortcuts === 'object' ? shortcuts[id] : undefined;
  const isCustom = typeof custom === 'string' && isValidCanonicalKey(custom) && custom !== cmd.defaultKey;
  if (!isCustom && cmd.defaultShown) return cmd.defaultShown.map(keyCap);
  const caps = [];
  if (cmd.id === 'open') {
    if (cmd.fixedShown) caps.push(...cmd.fixedShown.map(keyCap));
    caps.push(formatShortcutKey(isCustom ? custom : cmd.defaultKey));
    return [...new Set(caps)];
  }
  caps.push(formatShortcutKey(isCustom ? custom : cmd.defaultKey));
  if (cmd.fixedShown) caps.push(...cmd.fixedShown.map(keyCap));
  return [...new Set(caps)];
}

/** Keys owned by `cmd` for clash detection (excludes open's Space fallback so Space stays free for Play or pause). */
function ownedKeysForClash(shortcuts, cmd) {
  const keys = runtimeKeysOf(shortcuts, cmd.id);
  if (cmd.id === 'open') return keys.filter((k) => k !== ' ');
  return keys;
}

/**
 * Find the first command that clashes with binding `id` to `canonicalKey` under `shortcuts`.
 * Returns `null` if there is no clash, or `{ command, key }` if there is one.
 */
export function findShortcutClash(shortcuts, id, canonicalKey) {
  const target = SHORTCUT_BY_ID[id];
  if (!target) return null;
  const candidateMap = { ...(shortcuts || {}) };
  if (canonicalKey === target.defaultKey) delete candidateMap[id];
  else candidateMap[id] = canonicalKey;
  const targetKeys = ownedKeysForClash(candidateMap, target);

  for (const other of SHORTCUT_COMMANDS) {
    if (other.id === id) continue;
    if (!scopesOverlap(target.scope, other.scope)) continue;
    const otherKeys = ownedKeysForClash(candidateMap, other);
    for (const key of targetKeys) {
      if (!otherKeys.includes(key)) continue;
      const bothDefault = !candidateMap[id] && !candidateMap[other.id];
      if (bothDefault && ALLOWED_DEFAULT_PAIRS.has(`${id}|${other.id}`)) continue;
      return { command: other, key };
    }
  }
  return null;
}

/**
 * Validate a whole shortcuts override map (for ServerLayout and atomic multi-key swaps).
 * Returns a clean canonical map (with defaults stripped) or throws `{ message, code }`.
 */
export function validateShortcutMap(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, code: 'invalid_shortcuts', message: 'Keyboard shortcuts must be an object mapping command names to keys.' };
  }
  const clean = {};
  for (const [id, rawKey] of Object.entries(input)) {
    if (POLLUTION_KEYS.has(id) || !Object.hasOwn(SHORTCUT_BY_ID, id)) {
      return { ok: false, code: 'unknown_shortcut', message: `Unknown shortcut command “${id}”.` };
    }
    if (typeof rawKey !== 'string') {
      return { ok: false, code: 'invalid_key', message: `Shortcut for ${SHORTCUT_BY_ID[id].label} must be a key name.` };
    }
    const check = checkReservedKey(rawKey);
    if (!check.ok) return check;
    if (check.key !== SHORTCUT_BY_ID[id].defaultKey) clean[id] = check.key;
  }

  for (const cmd of SHORTCUT_COMMANDS) {
    const key = shortcutKeyOf(clean, cmd.id);
    const clash = findShortcutClash(clean, cmd.id, key);
    if (clash) {
      return {
        ok: false,
        code: 'clash',
        command: clash.command,
        key: clash.key,
        message: `${formatShortcutKey(clash.key)} is already used for “${clash.command.label}”.`,
      };
    }
  }
  return { ok: true, shortcuts: clean };
}

/** Check whether a raw key string is reserved or invalid. */
export function checkReservedKey(rawKey) {
  if (rawKey === 'Escape') return { ok: false, code: 'reserved', message: 'Esc goes back a step, so it can’t be changed.' };
  if (rawKey === 'Tab') return { ok: false, code: 'reserved', message: 'Tab moves between controls, so it can’t be changed.' };
  if (rawKey === 'Enter') return { ok: false, code: 'reserved', message: 'Enter opens the selected item, so it can’t be changed.' };
  if (/^[0-9]$/.test(rawKey)) return { ok: false, code: 'reserved', message: '0–9 switch places, so they can’t be changed.' };
  if (SYSTEM_KEYS.has(rawKey)) return { ok: false, code: 'reserved', message: `${rawKey} belongs to your browser or computer.` };
  if (!isValidCanonicalKey(rawKey)) {
    return { ok: false, code: 'invalid_key', message: INVALID_KEY_MESSAGE };
  }
  return { ok: true, key: rawKey };
}

/**
 * Read a browser KeyboardEvent during shortcut recording.
 * Returns `{ ignore: true }` for bare modifier presses, `{ cancel: true }` for plain Escape,
 * `{ ok: true, key }` for a valid assignable key, or `{ ok: false, code, message }`.
 */
export function keyFromEvent(event, { isMac = isMacPlatform() } = {}) {
  const key = event?.key || '';
  if (!key || BARE_MODIFIERS.has(key)) return { ignore: true };
  if (event.metaKey || event.ctrlKey) {
    return { ok: false, code: 'reserved_modifier', message: primaryModifierMessage(isMac) };
  }
  if (event.altKey) {
    return { ok: false, code: 'reserved_modifier', message: secondaryModifierMessage(isMac) };
  }
  if (key === 'Escape') return { cancel: true };
  if (key === 'Tab') return checkReservedKey('Tab');
  if (key === 'Enter') return checkReservedKey('Enter');
  if (SYSTEM_KEYS.has(key)) return checkReservedKey(key);
  if (/^[0-9]$/.test(key)) return checkReservedKey(key);
  if (key === 'Backspace' || key === 'Delete') return { ok: true, key: 'backspace' };
  if (key === ' ') return { ok: true, key: ' ' };
  if (/^Arrow(Up|Down|Left|Right)$/.test(key)) {
    return { ok: true, key: event.shiftKey ? `${key}+shift` : key.toLowerCase() };
  }
  if (/^[a-zA-Z]$/.test(key)) {
    return { ok: true, key: event.shiftKey ? key.toUpperCase() : key.toLowerCase() };
  }
  if (key.length === 1 && ALLOWED_SYMBOLS.has(key)) {
    return { ok: true, key };
  }
  return { ok: false, code: 'invalid_key', message: INVALID_KEY_MESSAGE };
}

/**
 * Parse a key written as text by an agent or CLI (e.g. `"j"`, `"shift+d"`, `"⇧L"`, `"space"`, `"left"`, `"backspace"`).
 * Rejects reserved browser/system combinations such as `"cmd+r"`, `"ctrl+w"`, `"esc"`, `"tab"`, `"enter"`, `"1"`, `"f5"`.
 */
export function parseKeyText(raw, { isMac = isMacPlatform() } = {}) {
  const text = String(raw ?? '').trim();
  if (!text) return { ok: false, code: 'invalid_key', message: INVALID_KEY_MESSAGE };
  const lower = text.toLowerCase();

  if (/^(reset|default|defaults)$/.test(lower)) return { ok: true, reset: true };
  if (/(^|[+\s-])(cmd|command|meta|ctrl|control|super|win|⌘|⌃)([+\s-]|$)/i.test(text)) {
    return { ok: false, code: 'reserved_modifier', message: primaryModifierMessage(isMac) };
  }
  if (/(^|[+\s-])(alt|opt|option|⌥)([+\s-]|$)/i.test(text)) {
    return { ok: false, code: 'reserved_modifier', message: secondaryModifierMessage(isMac) };
  }
  if (/^(esc|escape)$/.test(lower)) return checkReservedKey('Escape');
  if (/^(tab|shift\+tab)$/.test(lower)) return checkReservedKey('Tab');
  if (/^(enter|return|↩|↵)$/.test(lower)) return checkReservedKey('Enter');
  if (/^f([1-9]|1[0-2])$/.test(lower)) return checkReservedKey(lower.toUpperCase());
  if (/^(home|end|pageup|pagedown|insert|printscreen|scrolllock|pause|contextmenu|clear)$/.test(lower)) {
    const found = [...SYSTEM_KEYS].find((k) => k.toLowerCase() === lower);
    return checkReservedKey(found || text);
  }
  if (/^[0-9]$/.test(text)) return checkReservedKey(text);

  // Shift prefix: "shift+d", "shift-d", "shift d", "⇧d", "⇧D", "shift+left", "⇧←"
  const shiftMatch = /^(?:shift[+\s-]+|⇧)(.+)$/i.exec(text);
  if (shiftMatch) {
    const rest = shiftMatch[1].trim();
    if (/^[a-zA-Z]$/.test(rest)) return { ok: true, key: rest.toUpperCase() };
    const arrow = parseArrowName(rest);
    if (arrow) return { ok: true, key: `${arrow}+shift` };
    if (rest.length === 1 && ALLOWED_SYMBOLS.has(rest)) return { ok: true, key: rest };
    return { ok: false, code: 'invalid_key', message: INVALID_KEY_MESSAGE };
  }

  if (lower === 'space' || lower === 'spacebar' || text === ' ') return { ok: true, key: ' ' };
  if (/^(backspace|delete|del|⌫)$/.test(lower)) return { ok: true, key: 'backspace' };
  const arrow = parseArrowName(text);
  if (arrow) return { ok: true, key: arrow.toLowerCase() };

  const namedSymbol = {
    plus: '+', minus: '-', dash: '-', comma: ',', period: '.', dot: '.', slash: '/',
    question: '?', bracketleft: '[', bracketright: ']', semicolon: ';', quote: "'", backslash: '\\', equal: '=', equals: '=',
    '−': '-',
  }[lower];
  if (namedSymbol) return { ok: true, key: namedSymbol };

  if (/^[a-zA-Z]$/.test(text)) return { ok: true, key: text };
  if (text.length === 1 && ALLOWED_SYMBOLS.has(text)) return { ok: true, key: text };
  return { ok: false, code: 'invalid_key', message: INVALID_KEY_MESSAGE };
}

function parseArrowName(text) {
  const lower = text.toLowerCase();
  if (['arrowup', 'up', '↑'].includes(lower)) return 'ArrowUp';
  if (['arrowdown', 'down', '↓'].includes(lower)) return 'ArrowDown';
  if (['arrowleft', 'left', '←'].includes(lower)) return 'ArrowLeft';
  if (['arrowright', 'right', '→'].includes(lower)) return 'ArrowRight';
  return null;
}

const plain = (text) => String(text).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** Look up a shortcut command by its id or human label. */
/** What people call a command that has another name here: archiving a mail is Done. */
const SHORTCUT_ALIASES = Object.freeze({ archive: 'done' });

export function commandOf(name) {
  const key = plain(name);
  if (!key) return undefined;
  const named = SHORTCUT_ALIASES[key] || key;
  return SHORTCUT_COMMANDS.find((cmd) => plain(cmd.id) === named) || SHORTCUT_COMMANDS.find((cmd) => plain(cmd.label) === named);
}

/**
 * Parse an agent `change_settings` value for `shortcuts`.
 * Accepts `"reset"` / `"defaults"`, or comma-separated entries such as `"next: n, note: y"`, `"-next"`, `"done: shift+d"`.
 * Note: handles `","` as a key value cleanly (e.g. `"settings: ,"` or `"settings: comma"`).
 */
export function parseShortcutsPatch(text, options = {}) {
  const raw = String(text ?? '').trim();
  if (!raw) return { ok: false, code: 'invalid_key', message: 'Give one or more “command: key” pairs, or “reset”.' };
  if (/^(reset|defaults?)$/i.test(raw)) return { ok: true, resetAll: true, entries: [] };

  // Split on commas that are followed by a command token (so `settings: ,` isn't split into an empty piece).
  const parts = [];
  let start = 0;
  for (let i = 0; i < raw.length; i += 1) {
    if (raw[i] === ',') {
      const before = raw.slice(start, i);
      const after = raw.slice(i + 1);
      // If `before` ends with `:` or `=` (like `settings: ,`), this comma is the key itself!
      if (/[:=]\s*$/.test(before) && (!after.trim() || after.trimStart().startsWith(','))) continue;
      if (before.trim()) parts.push(before.trim());
      start = i + 1;
    }
  }
  if (raw.slice(start).trim()) parts.push(raw.slice(start).trim());
  if (!parts.length || parts.length > 20) {
    return { ok: false, code: 'invalid_key', message: 'Give 1 to 20 “command: key” entries, separated by commas, or “reset”.' };
  }

  const seen = new Set();
  const entries = [];
  for (const part of parts) {
    if (/^[-−–]\s*[a-zA-Z]/.test(part) && !/[:=]/.test(part)) {
      const name = part.replace(/^[-−–]\s*/, '');
      const cmd = commandOf(name);
      if (!cmd) return { ok: false, code: 'unknown_shortcut', message: `Unknown shortcut “${name}”.` };
      if (seen.has(cmd.id)) return { ok: false, code: 'duplicate', message: `Name each shortcut once (“${cmd.id}”).` };
      seen.add(cmd.id);
      entries.push({ id: cmd.id, reset: true });
      continue;
    }
    const match = /^([^:=]+?)\s*[:=]\s*(.+)$/.exec(part);
    if (!match) {
      return { ok: false, code: 'invalid_key', message: `Write each change as “command: key”, such as “next: n” or “-next” to reset.` };
    }
    const [, rawName, rawValue] = match;
    const cmd = commandOf(rawName);
    if (!cmd) return { ok: false, code: 'unknown_shortcut', message: `Unknown shortcut “${rawName.trim()}”.` };
    if (seen.has(cmd.id)) return { ok: false, code: 'duplicate', message: `Name each shortcut once (“${cmd.id}”).` };
    seen.add(cmd.id);
    const parsed = parseKeyText(rawValue, options);
    if (!parsed.ok) return parsed;
    entries.push(parsed.reset ? { id: cmd.id, reset: true } : { id: cmd.id, key: parsed.key });
  }
  return { ok: true, resetAll: false, entries };
}

/** Apply a parsed patch onto `current` shortcuts map and validate the resulting map. */
export function applyShortcutsPatch(current, patch) {
  const next = patch.resetAll ? {} : { ...(current || {}) };
  for (const entry of patch.entries || []) {
    if (entry.reset) delete next[entry.id];
    else next[entry.id] = entry.key;
  }
  return validateShortcutMap(next);
}

/** Format the current custom overrides for display or agent output. */
export function summarizeShortcuts(shortcuts) {
  const entries = Object.entries(shortcuts || {}).filter(([id]) => Object.hasOwn(SHORTCUT_BY_ID, id));
  if (!entries.length) return 'Defaults';
  return entries.map(([id, key]) => `${id}: ${formatShortcutKey(key)}`).join(', ');
}

/** Clean a stored shortcut map safely, preserving valid swaps while dropping obsolete/invalid entries on update. */
export function normalizeSavedShortcuts(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const candidate = {};
  for (const [id, key] of Object.entries(raw)) {
    if (POLLUTION_KEYS.has(id) || !Object.hasOwn(SHORTCUT_BY_ID, id)) continue;
    if (typeof key !== 'string' || !isValidCanonicalKey(key)) continue;
    if (key === SHORTCUT_BY_ID[id].defaultKey) continue;
    candidate[id] = key;
  }
  const whole = validateShortcutMap(candidate);
  if (whole.ok) return whole.shortcuts;
  const kept = {};
  for (const [id, key] of Object.entries(candidate)) {
    if (findShortcutClash(kept, id, key)) continue;
    kept[id] = key;
  }
  return kept;
}
