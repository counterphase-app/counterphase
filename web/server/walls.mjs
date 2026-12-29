/**
 * Pages that stand in front of what a person asked for: consent, sign-in and bot checks, and the go-between pages of
 * news aggregators. The one list of them. A wall is never shown as if it were the page, and never answered: nothing here
 * accepts, signs in or sends anything.
 */
const WALL_HOSTS = new Set(['consent.google.com', 'consent.youtube.com', 'accounts.google.com', 'consent.yahoo.com', 'challenges.cloudflare.com', 'geo.captcha-delivery.com']);
/** Only for an address that a redirect led to: a story can live under such a path too. */
const WALL_PATH = /^\/(?:consent|sorry|sign-?in|log-?in|cdn-cgi\/challenge-platform)(?:\/|$)/i;
const WALL_TITLE = /^(?:before you continue|just a moment|attention required)\b/i;

const parse = (address) => {
  try { return new URL(address); } catch { return null; }
};
const hostOf = (url) => url.hostname.toLowerCase().replace(/\.$/, '');

/** A story link of Google News: it names no publisher, and leads there only in a browser. */
export function isAggregatorLink(address) {
  const url = parse(address);
  return Boolean(url) && hostOf(url) === 'news.google.com' && /^\/(?:rss\/)?(?:articles|read)\//.test(url.pathname);
}

/** A consent, sign-in or bot-check page by its own address: only a person may go on from there. */
export function asksThePerson(address) {
  const url = parse(address);
  return Boolean(url) && (WALL_HOSTS.has(hostOf(url)) || WALL_PATH.test(url.pathname));
}

/** @param {string} address Where a request ended @param {string} [asked] What was asked for */
export function isWallAddress(address, asked = address) {
  const url = parse(address);
  if (!url) return false;
  if (WALL_HOSTS.has(hostOf(url)) || isAggregatorLink(address)) return true;
  const from = parse(asked);
  return Boolean(from) && from.href !== url.href && WALL_PATH.test(url.pathname) && !WALL_PATH.test(from.pathname);
}

export const isWallTitle = (title) => WALL_TITLE.test(String(title || '').trim());
