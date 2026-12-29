/**
 * Sources that an agent suggests, a pause of learning, and parts of Counterphase to switch on or off. The person decides.
 *
 * Looking up an address can already send something out, because an article could make an agent put private
 * text in it. So this only looks at the text. It never uses the network, and nothing else does until the
 * person has seen the whole address and clicked Add.
 */
import { MODULES } from '../../contract.mjs';
import { CounterphaseError } from '../../errors.mjs';
import { assertFetchableUrl, MAX_URL_LENGTH } from '../../safe-fetch.mjs';
import { looksLikeSecret } from '../../secrets-guard.mjs';
import { settingOf } from './settings/table.mjs';

export const MAX_PENDING = 5;
export const MAX_ADDRESS = 300;
export const SUGGESTION_AGE_MS = 7 * 24 * 3_600_000;
/** Refused ones are remembered until they expire, so that an agent cannot keep asking. */
const MAX_REMEMBERED = 100;

const ACCOUNT_RE = /^@(?:([\w.-]{1,60})@)?([^@/:?#\\]+)$/;
// Spaces, control characters and characters that cannot be seen or that reorder text.
const UNSEEN_RE = /[\s\p{C}\p{Z}ᅟᅠㅤﾠ]/u;

const invalid = (message) => new CounterphaseError(message, 'invalid_request');

/**
 * The address in the exact form that is shown and later used, in plain ASCII, so that no letter can pass for another.
 * @param {unknown} input
 * @param {number} [max]   What is stored can be longer than what was given, because other letters are encoded
 */
export function readAddress(input, max = MAX_ADDRESS) {
  const text = typeof input === 'string' ? input.trim() : '';
  if (!text || text.length > max || UNSEEN_RE.test(text)) throw invalid(`Give a web address or an account name of up to ${MAX_ADDRESS} characters, without spaces.`);
  // `name@example.social` is an account here, as in the form on the page.
  const account = ACCOUNT_RE.exec(/^[\w.-]{1,60}@[^@/]+$/.test(text) ? `@${text}` : text);
  try {
    const url = assertFetchableUrl(account ? `https://${account[2]}` : /^https?:\/\//i.test(text) ? text : `https://${withoutScheme(text)}`);
    const address = account ? `@${account[1] ? `${account[1]}@` : ''}${url.hostname}` : url.href;
    if (looksLikeSecret(url.href) || looksLikeSecret(address)) throw invalid('That address contains a private key or password. Only public sources are supported.');
    return address;
  } catch (err) {
    throw invalid(err instanceof CounterphaseError ? err.message : 'That is not a web address or an account name.');
  }
}

function withoutScheme(text) {
  if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(text)) throw invalid('Only http and https addresses are supported.');
  return text;
}

/**
 * @typedef {{ id: number, at: number, declined?: boolean, address?: string, pauseUntil?: number, modules?: Record<string, boolean>,
 *   setting?: string, value?: any, from?: string, to?: string, sourceAddress?: string, agent?: { id: string, name: string } }} Suggestion
 *   A source, a pause of learning until a time, or modules with whether they should be on. Or another setting of
 *   settings/table.mjs, with what it was and what it would be, in the words of the page. `agent` is who suggested it */

/** @param {Suggestion[]} list */
export const current = (list, at) => list.filter((entry) => at - entry.at < SUGGESTION_AGE_MS);
const isPause = ({ pauseUntil }) => pauseUntil !== undefined;
/** @param {Suggestion[]} list */
export const pending = (list, at) => current(list, at).filter((entry) => !entry.declined && !(entry.pauseUntil <= at));

/**
 * @param {Suggestion[]} list
 * @param {Suggestion} entry
 */
export function withSuggestion(list, entry) {
  const known = current(list, entry.at);
  const pause = isPause(entry) && known.find((other) => isPause(other) && (other.declined || other.pauseUntil > entry.at));
  if (pause) throw invalid(pause.declined ? 'The person chose “Not now” for a pause. They can still pause learning themselves under AI and learning.' : 'A pause is already suggested and waits for the person.');
  const others = entry.modules && known.find((other) => other.modules && JSON.stringify(other.modules) === JSON.stringify(entry.modules));
  if (others) throw invalid(others.declined ? 'The person chose “Not now” for that. They can still change it themselves.' : 'That is already suggested and waits for the person.');
  const setting = entry.setting && known.find((other) => other.setting === entry.setting && (isEqual(other.value, entry.value) || (!other.declined && entry.setting !== 'removeSource')));
  if (setting) throw invalid(setting.declined ? 'The person chose “Not now” for that. They can still change it themselves.' : 'A change of that setting is already suggested and waits for the person.');
  const same = entry.address !== undefined && known.find(({ address }) => address === entry.address);
  if (same) throw invalid(same.declined ? 'The person chose “Not now” for that address. They can still add it themselves under Sources.' : 'That address is already suggested and waits for the person.');
  if (pending(known, entry.at).length >= MAX_PENDING) throw invalid(`${MAX_PENDING} suggestions already wait for the person. They have to answer those first.`);
  return [...known, entry].slice(-MAX_REMEMBERED);
}

const isEqual = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const isSetting = ({ setting, value, from, to }) => settingOf(setting)?.id === setting && settingOf(setting).group === 'ask' && value !== undefined && typeof from === 'string' && typeof to === 'string';
const isModules = (value) => Boolean(value) && Object.entries(value).length > 0 && Object.entries(value).every(([id, on]) => Object.hasOwn(MODULES, id) && typeof on === 'boolean');

/** What was saved, as far as it is still valid. @returns {Suggestion[]} */
export function restoreSuggestions(saved) {
  return (Array.isArray(saved) ? saved : []).filter((entry) => {
    try {
      return Number.isSafeInteger(entry.id) && Number.isFinite(entry.at) && (Number.isSafeInteger(entry.pauseUntil) || isModules(entry.modules) || (typeof entry.setting === 'string' && isSetting(entry)) || readAddress(entry.address, MAX_URL_LENGTH) === entry.address);
    } catch {
      return false;
    }
  });
}
