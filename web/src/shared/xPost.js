export const HANDLE_RE = /^[A-Za-z0-9_]{1,15}$/;
const STATUS_ID_RE = /^[0-9]{1,25}$/;
const MAX_URL_LENGTH = 2000;

export const X_HOSTS = new Set([
  'x.com', 'www.x.com', 'mobile.x.com',
  'twitter.com', 'www.twitter.com', 'mobile.twitter.com',
]);

/** X's own pages: a pasted link can point at one, but none is an account. */
export const RESERVED_PATHS = new Set([
  'home', 'explore', 'i', 'search', 'settings', 'intent', 'notifications', 'messages', 'compose', 'hashtag',
  'login', 'logout', 'signup', 'tos', 'privacy', 'share', 'account', 'jobs', 'lists', 'bookmarks', 'communities',
  'premium', 'verified', 'help', 'download', 'who_to_follow',
]);

export const isValidHandle = (value) => typeof value === 'string' && HANDLE_RE.test(value);

export const X_POST_DISCLOSURE = 'Counterphase sends this post’s link to X to load the original.';
export const X_POST_CONSENT = 'show-x-post-v1';

export const X_FRAME_DISCLOSURE = 'X’s own page for this post loads here, with its conversation if X shows one. X sees your network address.';

export const isGrokX = (item) => item?.kind === 'social' && item.extra?.via === 'grok-x';
/** Whether the words of a post are its own, as X gave them, and not Grok's. */
export const isExactX = (item) => isGrokX(item) && Boolean(item.extra.xExact);

export const X_ALWAYS_TITLE = 'X will see each post you open from now on. You can change this in Settings, X.';

const urlOf = (raw) => {
  try {
    return new URL(raw);
  } catch {
    return null;
  }
};

/** The post behind a link to X in a mail or an article, which can still begin with http. */
export const xPostLink = (raw) => parseXPostUrl(String(raw ?? '').trim().replace(/^http:/i, 'https:'));
export const isXAddress = (raw) => X_HOSTS.has(urlOf(raw)?.hostname.toLowerCase());

/** What a page on X that is not a post is called: its own title when it has one, otherwise what its address says. */
export function xPageName(raw, title = '') {
  const own = String(title || '').replace(/\s+[/|]\s+(?:X|Twitter)$/i, '').trim();
  if (own && !/^(?:X|Twitter)\b[\s.:]*(?:It.s what.s happening.*)?$/i.test(own)) return own;
  const url = urlOf(raw);
  const [first = '', second = ''] = (url?.pathname || '').split('/').filter(Boolean);
  const query = url?.searchParams.get('q')?.trim();
  if (first === 'search' && query) return `Search for ${query}`;
  if (first === 'hashtag' && second) {
    try {
      return `#${decodeURIComponent(second)}`;
    } catch {
      return `#${second}`;
    }
  }
  return isValidHandle(first) && !RESERVED_PATHS.has(first.toLowerCase()) ? `@${first}` : 'A page on X';
}

/**
 * Validates and canonicalises an X post URL to `https://x.com/<handle>/status/<id>`
 * or `https://x.com/i/web/status/<id>`. Returns null for anything else.
 * @param {unknown} raw
 * @returns {string | null}
 */
export function parseXPostUrl(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_URL_LENGTH || /[\u0000-\u0020\u007f\\]/.test(trimmed)) return null;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password || parsed.port) return null;
  const host = parsed.hostname.toLowerCase();
  if (!X_HOSTS.has(host)) return null;

  const parts = parsed.pathname.split('/').filter(Boolean);
  if (parts.length >= 4 && parts[0] === 'i' && parts[1] === 'web' && parts[2] === 'status' && STATUS_ID_RE.test(parts[3])) {
    return `https://x.com/i/web/status/${parts[3]}`;
  }
  if (parts.length >= 3 && parts[0] === 'i' && (parts[1] === 'status' || parts[1] === 'statuses') && STATUS_ID_RE.test(parts[2])) {
    return `https://x.com/i/web/status/${parts[2]}`;
  }
  if (parts.length >= 3 && (parts[1] === 'status' || parts[1] === 'statuses') && isValidHandle(parts[0]) && STATUS_ID_RE.test(parts[2])) {
    return `https://x.com/${parts[0]}/status/${parts[2]}`;
  }
  return null;
}

/** @param {unknown} raw @returns {string | null} */
export function statusIdOf(raw) {
  const canonical = parseXPostUrl(raw);
  if (!canonical) return null;
  const parts = new URL(canonical).pathname.split('/').filter(Boolean);
  const id = parts[parts.length - 1] || '';
  return STATUS_ID_RE.test(id) ? id : null;
}

/** @param {unknown} raw @returns {string | null} */
export function handleFromXPostUrl(raw) {
  const canonical = parseXPostUrl(raw);
  if (!canonical) return null;
  const first = new URL(canonical).pathname.split('/').filter(Boolean)[0] || '';
  return first && first !== 'i' ? first : null;
}

export function grokText(item) {
  const text = item.body || '';
  const footer = item.extra?.grokNotice;
  return footer && text.endsWith(`\n\n${footer}`) ? text.slice(0, -footer.length).trimEnd() : text;
}

/** Provenance shared by Feed and MCP, including rows stored with older X metadata. */
export function grokPostOf(item) {
  if (!isGrokX(item)) return null;
  const { xHandle, repostedBy, xKind, xContext } = item.extra;
  const url = parseXPostUrl(item.sourceUrl);
  const handle = handleFromXPostUrl(url) || (isValidHandle(xHandle) ? xHandle : null);
  const reposter = isValidHandle(repostedBy) ? repostedBy : null;
  const role = !url ? 'topic' : reposter ? 'repost' : ['reply', 'quote', 'repost'].includes(xKind) ? xKind : 'post';
  const prefix = reposter && handle ? `@${reposter} reposted @${handle}: ` : handle ? `@${handle}: ` : '';
  const heading = item.title || '';
  return {
    title: prefix && heading.toLowerCase().startsWith(prefix.toLowerCase()) ? heading.slice(prefix.length) : heading,
    role,
    ...(role === 'topic' && { summary: grokText(item).split('\n\n', 1)[0] }),
    url,
    handle: url ? handle : null,
    reposter,
    isExact: isExactX(item),
    context: xContext && ['reply', 'quote', 'repost'].includes(role) ? {
      handle: isValidHandle(xContext.handle) ? xContext.handle : null,
      url: parseXPostUrl(xContext.url),
      summary: typeof xContext.summary === 'string' ? xContext.summary : null,
    } : null,
  };
}
