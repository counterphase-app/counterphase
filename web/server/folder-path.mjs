/**
 * Normalises a user-pasted folder path (from Finder "Copy as Pathname",
 * Terminal drag-and-drop, file:// URLs, or ~ shorthand) into a plain path
 * string. Leaves all safety checks (absolute, inside home, not hidden, no
 * symlink escape) to the caller.
 */
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const QUOTE_PAIRS = [
  ["'", "'"],
  ['"', '"'],
  ['\u2018', '\u2019'],
  ['\u201c', '\u201d'],
];

/**
 * Strips one pair of surrounding straight or curly quotes, unescapes shell
 * backslashes, converts file:// URLs, and expands leading ~.
 * @param {string} raw
 * @returns {string}
 */
export function normalizeFolderPath(raw) {
  if (typeof raw !== 'string') return '';
  let value = raw.trim();
  if (!value) return '';

  for (const [open, close] of QUOTE_PAIRS) {
    if (value.length >= 2 && value.startsWith(open) && value.endsWith(close)) {
      value = value.slice(1, -1).trim();
      break;
    }
  }
  if (!value) return '';

  if (/^file:\/\//i.test(value)) {
    try {
      value = fileURLToPath(value);
    } catch {
      return value;
    }
  } else {
    value = value.replace(/\\(.)/g, '$1');
  }

  if (value === '~') {
    return os.homedir();
  }
  if (value.startsWith('~/')) {
    return `${os.homedir()}${value.slice(1)}`;
  }
  return value;
}
