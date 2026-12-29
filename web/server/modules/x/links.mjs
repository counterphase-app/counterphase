/**
 * Link validation for X posts and cited web pages.
 * Rejects non-https schemes, credentials, ports, lookalike domains, local hosts and non-status paths.
 */
export { parseXPostUrl, statusIdOf, handleFromXPostUrl } from '../../../src/shared/xPost.js';

const MAX_URL_LENGTH = 2000;
const ASCII_HOST_RE = /^[a-z0-9.-]+$/;
const IPV4_RE = /^[0-9.]+$/;

/**
 * Validates an https web page URL: real public ASCII host, no credentials, not localhost/LAN/IP.
 * @param {unknown} raw
 * @returns {string | null}
 */
export function parseWebUrl(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_URL_LENGTH) return null;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;
  const host = parsed.hostname.toLowerCase();
  if (!host.includes('.') || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return null;
  if (host.startsWith('[') || IPV4_RE.test(host) || !ASCII_HOST_RE.test(host)) return null;
  if (host.startsWith('.') || host.endsWith('.') || host.includes('..')) return null;
  return parsed.href;
}
