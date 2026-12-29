/**
 * X handle parsing and validation.
 * Pure functions, no network or storage.
 */

import { RESERVED_PATHS, X_HOSTS, isValidHandle } from '../../../src/shared/xPost.js';
export { HANDLE_RE, RESERVED_PATHS, X_HOSTS, isValidHandle } from '../../../src/shared/xPost.js';
export const MAX_HANDLES_PER_CALL = 20;
export const MAX_FAVOURITE_PEOPLE = 100;

/**
 * Parses "@name", "name", "x.com/name", or "https://twitter.com/name/status/1" into a handle.
 * @param {unknown} input
 * @returns {{ kind: 'empty' } | { kind: 'handle', handle: string } | { kind: 'invalid', reason: string }}
 */
export function parseHandle(input) {
  if (typeof input !== 'string') return { kind: 'empty' };
  let text = input.trim();
  if (!text) return { kind: 'empty' };
  let isLink = false;
  for (const prefix of ['https://', 'http://']) {
    if (text.toLowerCase().startsWith(prefix)) {
      text = text.slice(prefix.length);
      isLink = true;
      break;
    }
  }
  const lower = text.toLowerCase();
  const host = [...X_HOSTS].find((h) => lower === h || lower.startsWith(`${h}/`));
  if (host) {
    const rest = text.slice(host.length).replace(/^\/+/, '');
    const first = rest.split(/[/?#]/)[0] || '';
    if (!first) return { kind: 'invalid', reason: 'Paste a link to an account, like x.com/name.' };
    if (RESERVED_PATHS.has(first.toLowerCase())) return { kind: 'invalid', reason: `x.com/${first} is a page on X, not an account.` };
    const candidate = first.startsWith('@') ? first.slice(1) : first;
    return isValidHandle(candidate)
      ? { kind: 'handle', handle: candidate }
      : { kind: 'invalid', reason: 'X handles use letters, numbers and _, up to 15 characters.' };
  }
  if (isLink || text.includes('/')) {
    return { kind: 'invalid', reason: 'That is not an X link. Paste x.com/name or type @name.' };
  }
  if (text.startsWith('@')) text = text.slice(1);
  text = text.split('?')[0] || '';
  if (RESERVED_PATHS.has(text.toLowerCase()) && text.toLowerCase() === 'i') {
    return { kind: 'invalid', reason: 'X handles use letters, numbers and _, up to 15 characters.' };
  }
  return isValidHandle(text)
    ? { kind: 'handle', handle: text }
    : { kind: 'invalid', reason: 'X handles use letters, numbers and _, up to 15 characters.' };
}

/** @param {unknown} input @returns {string | null} */
export function normaliseHandle(input) {
  const parsed = parseHandle(input);
  return parsed.kind === 'handle' ? parsed.handle : null;
}

/**
 * Splits a comma- or whitespace-separated list into unique handles (case-insensitively) and invalid entries.
 * @param {string} text
 * @returns {{ handles: string[], invalid: string[] }}
 */
export function parseHandleList(text) {
  const handles = [];
  const invalid = [];
  const seen = new Set();
  for (const part of String(text || '').split(/[,\s]+/).filter(Boolean)) {
    const handle = normaliseHandle(part);
    if (handle) {
      const key = handle.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        handles.push(handle);
      }
    } else {
      invalid.push(part);
    }
  }
  return { handles, invalid };
}

/**
 * Splits validated handles into batches of at most 20 (xAI's `allowed_x_handles` limit), capped at 100 people.
 * @param {string[]} rawHandles
 * @returns {string[][]}
 */
export function batchHandles(rawHandles) {
  const clean = [];
  const seen = new Set();
  for (const raw of Array.isArray(rawHandles) ? rawHandles : []) {
    const handle = normaliseHandle(raw);
    if (!handle) continue;
    const key = handle.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    clean.push(handle);
    if (clean.length >= MAX_FAVOURITE_PEOPLE) break;
  }
  const batches = [];
  for (let i = 0; i < clean.length; i += MAX_HANDLES_PER_CALL) {
    batches.push(clean.slice(i, i + MAX_HANDLES_PER_CALL));
  }
  return batches;
}
