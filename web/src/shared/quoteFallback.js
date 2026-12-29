/**
 * Mastodon also writes a quote post into its words, as "RE:" and the address of the quoted post, for apps that cannot
 * show a quote. That line is never the person's own words. It is taken out once, when a post comes into the store, so
 * that no list, title, search or model sees it. The address stays with the post, for the reader.
 */
import { cleanAddress, isSocialPostAddress, siteName } from './itemType.js';

const FIRST_LINE = /^\s*(?:RE|QT):\s*(https:\/\/\S+)(?:\s+|$)/;
/** Some servers put it last. There it is only taken out of a post that is known to quote another. */
const LAST_LINE = /\n\s*(?:RE|QT):\s*(https:\/\/\S+)\s*$/;
const STARTS_WITH_IT = /^(?:RE|QT):\s*https:/;
const TITLE_CHARS = 110;

/** A post on its network, also in the forms of GoToSocial and Pleroma. */
const isPost = (address) => isSocialPostAddress(address) || /^https:\/\/[^/]+\/(?:@[^/]+\/statuses\/\w+|objects\/[\w-]+)\/?$/.test(address);

/** The words without that line, and the address it gave. `isQuote` when the network said that the post quotes another. */
export function splitQuoteLine(text, { isQuote = false } = {}) {
  const words = String(text || '');
  const found = FIRST_LINE.exec(words) || (isQuote ? LAST_LINE.exec(words) : null);
  const address = found ? cleanAddress(found[1]) : '';
  if (!address || !(isQuote || isPost(address))) return { words, address: '' };
  return { words: `${words.slice(0, found.index)}${words.slice(found.index + found[0].length)}`.trim(), address };
}

/** Who wrote a post and on which server, as far as its address says. */
export function writerOfAddress(address) {
  const server = siteName(address);
  if (!server) return [];
  const path = new URL(address).pathname;
  if (server === 'bsky.app') {
    const actor = /^\/profile\/([^/]+)\//.exec(path)?.[1] || '';
    return [actor && !actor.startsWith('did:') ? `@${actor}` : '', server];
  }
  if (['x.com', 'twitter.com', 'mobile.twitter.com'].includes(server)) return [`@${path.split('/')[1]}`, server];
  const name = (/^\/@([^/]+)\//.exec(path) || /^\/users\/([^/]+)\//.exec(path))?.[1];
  // A Mastodon handle names its server already.
  return name ? [`@${name.includes('@') ? name : `${name}@${server}`}`] : [server];
}

/** "Quoting @odo" for a quote post, or ''. Of a stored post or of the page's item. */
export function quotingWords(item) {
  const quote = item?.post?.quote || item?.extra?.post?.quote;
  const address = item?.extra?.quotedUrl || '';
  if (!quote && !address) return '';
  const handle = quote?.handle || writerOfAddress(address)[0] || '';
  const name = handle.startsWith('@') ? `@${handle.slice(1).split('@')[0]}` : quote?.author;
  return `Quoting ${name || 'a post'}`;
}

const oneLine = (text) => String(text || '').replace(/\s+/gu, ' ').trim();
/** As the sources cut a title: after a whole word where there is one. */
const truncate = (text, max) => {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\uD800-\uDBFF]$/, '').trimEnd()}…`;
};

/** @template {{ kind?: string, url?: string, title?: string, excerpt?: string, body?: string, extra?: any }} T @param {T} entry   @returns {T} the same one when there is nothing to take out */
export function withoutQuoteFallback(entry) {
  if (!entry || !(entry.kind === 'social' || ((entry.kind || 'reading') === 'reading' && isSocialPostAddress(entry.url)))) return entry;
  const { postText, ...extra } = entry.extra || {};
  const options = { isQuote: Boolean(extra.post?.quote) };
  const said = splitQuoteLine(postText, options);
  const body = splitQuoteLine(entry.body, options);
  const quotedUrl = said.address || body.address;
  if (!quotedUrl) return entry;
  const own = postText === undefined ? body.words : said.words;
  const quoting = quotingWords({ extra: { ...extra, quotedUrl } });
  const line = oneLine(own || body.words);
  // A title or a second line that was cut from the old words is cut again from the new ones. A warning stays.
  const title = !entry.title || STARTS_WITH_IT.test(entry.title) ? truncate(line, TITLE_CHARS) || quoting : entry.title;
  const excerpt = STARTS_WITH_IT.test(entry.excerpt || '') ? truncate(line, 280)
    : !entry.excerpt?.startsWith('…') ? entry.excerpt
      : title.endsWith('…') && !line.endsWith(title) ? truncate(`…${line.slice(title.length - 1).trimStart()}`, 280) : '';
  return {
    ...entry,
    title,
    excerpt: excerpt || (line ? '' : quoting),
    body: body.words || quoting,
    extra: { ...extra, ...(said.words ? { postText: said.words } : {}), quotedUrl },
  };
}
