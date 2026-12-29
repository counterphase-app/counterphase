/**
 * Public Mastodon and Bluesky accounts, read without signing in through each network's own public API.
 * Everything that arrives is hostile text. It leaves here as plain text and checked addresses.
 */
import { splitQuoteLine } from '../../../src/shared/quoteFallback.js';
import { CounterphaseError } from '../../errors.mjs';
import { cleanLine, cleanParagraphs, clip, htmlToText, safeHttpUrl } from '../../text.mjs';

const BLUESKY_API = 'https://public.api.bsky.app/xrpc';
const MAX_POSTS = 20;
const MAX_POST_CHARS = 12_000;
const TITLE_CHARS = 110;
const HOST_RE = /^(?=.{4,200}$)(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/;
const DID_RE = /^did:[a-z]+:[\w.:-]{1,100}$/;
const SENSITIVE_LABELS = ['porn', 'sexual', 'nudity', 'graphic-media', 'gore', '!warn'];

const invalid = (message) => new CounterphaseError(message, 'invalid_request');
const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const list = (value) => (Array.isArray(value) ? value.filter(isRecord) : []);
const text = (value) => (typeof value === 'string' ? value : '');

/**
 * @typedef {Object} Account
 * @property {string} id          Also the source id in the store
 * @property {'mastodon' | 'bluesky'} type
 * @property {string} host        Where the posts come from
 * @property {string} accountId
 * @property {string} handle      For example `@name@example.social`
 * @property {string} title
 */

/**
 * Which account an address or handle could mean. `isCertain` is false for a web address that may be something else.
 * @param {string} address
 */
export function parseAccount(address) {
  const bluesky = (actor) => ({ type: 'bluesky', actor, isCertain: true });
  const mastodon = (name, host, isCertain) => (HOST_RE.test(host) ? { type: 'mastodon', name, host, isCertain } : null);
  let match = /^@?([\w.-]{1,60})@([^@/]+)$/.exec(address);
  if (match) return mastodon(match[1], match[2].toLowerCase(), true);
  match = /^@([^@/]+)$/.exec(address) || /^([a-z0-9-]+\.bsky\.social)$/i.exec(address);
  if (match) return HOST_RE.test(match[1].toLowerCase()) ? bluesky(match[1].toLowerCase()) : null;

  let url;
  try {
    url = new URL(/^https?:\/\//i.test(address) ? address : `https://${address}`);
  } catch {
    return null;
  }
  if (url.hostname === 'bsky.app') {
    const actor = /^\/profile\/(did:[a-z]+:[\w.:-]{1,100}|[^/]+)/.exec(decodeURIComponent(url.pathname))?.[1].toLowerCase();
    return actor && (actor.startsWith('did:') || HOST_RE.test(actor)) ? bluesky(actor) : null;
  }
  // Every Mastodon server shows profiles at /@name, and accounts from elsewhere at /@name@example.social.
  match = /^\/@([\w.-]{1,60})(?:@([^@/]+))?\/?$/.exec(url.pathname);
  return match ? mastodon(match[1], (match[2] || url.hostname).toLowerCase(), false) : null;
}

/**
 * @param {NonNullable<ReturnType<typeof parseAccount>>} wanted
 * @param {import('../../contract.mjs').ModuleContext['fetchFn']} fetchFn
 * @returns {Promise<Account | null>}   null when an uncertain address is not an account
 */
export async function findAccount(wanted, fetchFn) {
  const account = wanted.type === 'bluesky' ? await findBluesky(wanted.actor, fetchFn) : await findMastodon(wanted, fetchFn);
  if (!account && wanted.isCertain) throw invalid(`No public account was found with that name. Check the spelling: it looks like ${wanted.type === 'bluesky' ? '@name.bsky.social' : '@name@mastodon.social'}.`);
  return account;
}

async function findMastodon({ name, host, isCertain }, fetchFn) {
  const lookup = async (server) => {
    try {
      const { status, value } = await readApi(`https://${server}/api/v1/accounts/lookup?acct=${encodeURIComponent(name)}`, fetchFn);
      if (isCertain && [401, 403].includes(status)) throw invalid('That server does not show accounts to people who are not signed in.');
      return isRecord(value) && /^[\w-]{1,60}$/.test(text(value.id)) && /^[\w.-]{1,60}$/.test(text(value.username)) ? { server, value } : null;
    } catch (err) {
      if (err.code === 'invalid_request') throw err;
      return null;
    }
  };
  let found = await lookup(host);
  if (!found && isCertain) {
    // The name can live at example.com while the server is social.example.com.
    const answer = await readApi(`https://${host}/.well-known/webfinger?resource=${encodeURIComponent(`acct:${name}@${host}`)}`, fetchFn).catch(() => null);
    const self = safeHttpUrl(text(list(answer?.value?.links).find((link) => link.rel === 'self')?.href));
    const server = self && new URL(self).hostname;
    if (server && server !== host) found = await lookup(server);
  }
  if (!found) return null;
  const { username } = found.value;
  return {
    id: `social:mastodon:${found.server}:${username.toLowerCase()}`,
    type: 'mastodon',
    host: found.server,
    accountId: found.value.id,
    handle: `@${username}@${found.server}`,
    title: personName(found.value.display_name) || username,
  };
}

async function findBluesky(actor, fetchFn) {
  const { value } = await readApi(`${BLUESKY_API}/app.bsky.actor.getProfile?actor=${encodeURIComponent(actor)}`, fetchFn);
  const account = blueskyAccount(value);
  if (account && wantsSignIn(value)) throw invalid('That person only shows their posts to people who are signed in to Bluesky.');
  return account;
}

/** @returns {Account | null} */
function blueskyAccount(value) {
  const handle = text(value?.handle).toLowerCase();
  if (!DID_RE.test(text(value?.did)) || !HOST_RE.test(handle)) return null;
  return {
    id: `social:bluesky:${value.did}`,
    type: 'bluesky',
    host: new URL(BLUESKY_API).hostname,
    accountId: value.did,
    handle: `@${handle}`,
    title: personName(value.displayName) || handle,
  };
}

const hasLabel = (value, names) => list(value?.labels).some((label) => names.includes(label.val));
/** People on Bluesky can ask not to be shown outside the signed-in network. */
const wantsSignIn = (profile) => hasLabel(profile, ['!no-unauthenticated']);
const personName = (value) => cleanLine(text(value).replace(/:[\w-]{2,40}:/g, ''), 80);

/** More people than this are not read: nobody chooses from a longer list. */
const MAX_FOLLOWED = 2000;

/** Whom this person follows, from the public list. @param {string} did @returns {Promise<{ people: Account[], hidden: number }>}   `hidden` is how many only show their posts to who is signed in */
export async function readBlueskyFollows(did, fetchFn) {
  if (!DID_RE.test(text(did))) throw invalid('Bluesky did not say who you are. Try again.');
  const people = new Map();
  let hidden = 0;
  for (let cursor = '', page = 0; page < MAX_FOLLOWED / 100; page += 1) {
    const { status, value } = await readApi(`${BLUESKY_API}/app.bsky.graph.getFollows?${new URLSearchParams({ actor: did, limit: '100', ...(cursor ? { cursor } : {}) })}`, fetchFn);
    if (status !== 200 || !isRecord(value)) throw invalid('Bluesky did not show whom you follow. Try again in a moment.');
    for (const one of list(value.follows)) {
      const account = blueskyAccount(one);
      if (account && wantsSignIn(one)) hidden += 1;
      else if (account) people.set(account.id, account);
    }
    cursor = text(value.cursor);
    if (!cursor) break;
  }
  return { people: [...people.values()], hidden };
}

/** Posts are then read from the person's own server, which has those of everyone they follow. @param {string} host @param {string} token @returns {Promise<{ people: Account[], hidden: number }>} */
export async function readMastodonFollows(host, token, fetchFn) {
  const read = (url) => readApi(url, fetchFn, undefined, { Authorization: `Bearer ${token}` });
  const me = (await read(`https://${host}/api/v1/accounts/verify_credentials`)).value;
  if (!/^[\w-]{1,60}$/.test(text(me?.id))) throw invalid(`${host} did not say who you are. Try again.`);
  const people = new Map();
  const path = `/api/v1/accounts/${me.id}/following`;
  for (let url = `https://${host}${path}?limit=80`, page = 0; url && page < MAX_FOLLOWED / 80; page += 1) {
    const { status, value, headers } = await read(url);
    if (status !== 200 || !Array.isArray(value)) throw invalid(`${host} did not show whom you follow. Try again in a moment.`);
    for (const one of list(value)) {
      const [, username, at = host] = /^([\w.-]{1,60})(?:@([^@/]+))?$/.exec(text(one.acct)) || [];
      const home = at.toLowerCase();
      if (!username || !HOST_RE.test(home) || !/^[\w-]{1,60}$/.test(text(one.id))) continue;
      const id = `social:mastodon:${home}:${username.toLowerCase()}`;
      people.set(id, { id, type: 'mastodon', host, accountId: one.id, handle: `@${username}@${home}`, title: personName(one.display_name) || username });
    }
    const next = /<([^<>]+)>;\s*rel="?next"?/.exec(text(headers.link))?.[1];
    // Only its place in the list is taken over. The token goes nowhere else.
    const after = next && URL.canParse(next) ? new URL(next).searchParams.get('max_id') : '';
    url = after ? `https://${host}${path}?${new URLSearchParams({ limit: '80', max_id: after })}` : '';
  }
  return { people: [...people.values()], hidden: 0 };
}

/**
 * The person's own Mastodon server. Someone added by name is read from their own server, so only who came in with the
 * person's follows is read from another one. '' when nothing says so, or when two servers do.
 * @param {Account[]} accounts
 */
export function mastodonServerOf(accounts) {
  const servers = new Set(accounts.filter((one) => isAccount(one) && one.type === 'mastodon' && one.id.split(':')[2] !== one.host).map(({ host }) => host));
  return servers.size === 1 ? [...servers][0] : '';
}

/** One that the page sends back, or that was kept. @returns {value is Account} */
export function isAccount(value) {
  return isRecord(value) && Object.keys(value).length === 6 && [value.id, value.handle, value.title].every((one) => typeof one === 'string' && one.length <= 400) && (value.type === 'bluesky'
    ? value.host === new URL(BLUESKY_API).hostname && DID_RE.test(text(value.accountId)) && value.id === `social:bluesky:${value.accountId}`
    : value.type === 'mastodon' && HOST_RE.test(text(value.host)) && /^[\w-]{1,60}$/.test(text(value.accountId)) && /^social:mastodon:[a-z0-9.-]{4,200}:[\w.-]{1,60}$/.test(value.id));
}

/**
 * @param {Account} account
 * @param {{ fetchFn: import('../../contract.mjs').ModuleContext['fetchFn'], signal?: AbortSignal, now: number }} options
 * @returns {Promise<{ entries: import('../../contract.mjs').SourceEntry[], pauseUntil: number }>}
 */
export async function fetchPosts(account, { fetchFn, signal, now }) {
  const url = account.type === 'mastodon'
    ? `https://${account.host}/api/v1/accounts/${account.accountId}/statuses?limit=${MAX_POSTS}&exclude_replies=true`
    : `${BLUESKY_API}/app.bsky.feed.getAuthorFeed?actor=${encodeURIComponent(account.accountId)}&limit=${MAX_POSTS}&filter=posts_no_replies`;
  const { status, value, headers } = await readApi(url, fetchFn, signal);
  const pauseUntil = rateLimitPause(status, headers, now);
  const posts = account.type === 'mastodon' ? value : value?.feed;
  if (status !== 200 || !Array.isArray(posts)) {
    const message = {
      400: 'That account is not available any more.', 401: 'The server now asks for a sign-in.', 403: 'The server now asks for a sign-in.',
      404: 'That account is not available any more.', 410: 'That account is not available any more.', 429: 'The server asked for a pause. Counterphase tries again later.',
    }[status] || 'The server did not answer as expected.';
    throw Object.assign(new CounterphaseError(message, 'social_status'), { pauseUntil });
  }
  const entries = [];
  for (const post of list(posts).slice(0, MAX_POSTS)) {
    const entry = account.type === 'mastodon' ? mastodonEntry(post, account.host) : blueskyEntry(post);
    const publishedAt = Date.parse(entry?.date);
    if (!entry?.externalId || !Number.isFinite(publishedAt)) continue;
    entries.push(toEntry(entry, Math.min(publishedAt, now), account));
  }
  return { entries, pauseUntil };
}

/** Search the public endpoint directly. A sign-in requirement does not trigger a fallback. */
export async function searchBlueskyPosts(query, { fetchFn, signal, now }) {
  const params = new URLSearchParams({ q: query, sort: 'latest', limit: '10' });
  const { status, value, headers } = await readApi(
    `${BLUESKY_API}/app.bsky.feed.searchPosts?${params}`, fetchFn, signal, undefined, { maxRedirects: 0 },
  );
  const pauseUntil = rateLimitPause(status, headers, now);
  if ([401, 403].includes(status)) return { problem: 'Bluesky requires sign-in for this search.', pauseUntil };
  if ([404, 405, 501].includes(status)) return { problem: 'Public search is unavailable on Bluesky.', pauseUntil };
  if (status !== 200 || !Array.isArray(value?.posts)) {
    return { problem: 'Bluesky search could not refresh. Counterphase will try again later.', pauseUntil };
  }
  const entries = new Map();
  for (const post of value.posts.slice(0, 10)) {
    const entry = blueskyEntry({ post });
    const publishedAt = Date.parse(entry?.date);
    if (!entry?.author || !Number.isFinite(publishedAt)) continue;
    if (!post.uri.startsWith(`at://${post.author.did}/`)) continue;
    const postItem = toEntry(entry, Math.min(publishedAt, now), {
      type: 'bluesky', handle: entry.handle, title: entry.author,
    });
    // Keep authored text distinct from quoted posts and previews in the Feed body.
    postItem.extra.discoveryText = entry.warning ? '' : clip(entry.message, MAX_POST_CHARS);
    entries.set(entry.externalId, postItem);
  }
  return { entries: [...entries.values()], pauseUntil };
}

/** With `access` in it, it goes to that one address and no further. */
async function readApi(url, fetchFn, signal, access, options = {}) {
  const result = await fetchFn(url, { headers: { Accept: 'application/json', ...access }, maxBytes: 3 * 1024 * 1024, ...options, ...(access ? { maxRedirects: 0 } : {}), ...(signal ? { signal } : {}) });
  let value = null;
  try {
    if (result.status === 200) value = JSON.parse(result.body.toString('utf8'));
  } catch {
    // Some other kind of site answered.
  }
  return { status: result.status, headers: result.headers, value };
}

/** Both networks say how many requests are left and when the count starts again. */
function rateLimitPause(status, headers, now) {
  const header = (name) => text(headers[name] || headers[`x-${name}`]).trim();
  const remaining = header('ratelimit-remaining');
  if (![429, 503].includes(status) && !(remaining && Number(remaining) < 2)) return 0;
  const toTime = (value) => (/^\d{9,11}$/.test(value) ? Number(value) * 1000 : /^\d{1,6}$/.test(value) ? now + Number(value) * 1000 : Date.parse(value));
  const times = [text(headers['retry-after']).trim(), header('ratelimit-reset')].filter(Boolean).map(toTime).filter((time) => time > now);
  // Never longer than a day, whatever the server says.
  return Math.min(now + 86_400_000, times.length ? Math.max(...times) : now + 15 * 60_000);
}

/** The same form for both networks. Posts have no title, so the first words become one. */
function toEntry({ externalId, author, handle, repostedBy, warning, message, details, url, picture, avatar, link, post }, publishedAt, account) {
  const body = clip([message, ...details].filter(Boolean).join('\n\n'), MAX_POST_CHARS) || 'This post has no text. Open the original to see it.';
  const line = cleanLine(message || body, 1000);
  const title = warning ? `Content warning: ${cleanLine(warning, TITLE_CHARS)}` : clip(line, TITLE_CHARS);
  // The second line continues the first, and never shows what is behind a warning.
  const excerpt = !warning && title.endsWith('…') && !line.endsWith(title) ? clip(`…${line.slice(title.length - 1).trimStart()}`, 280) : '';
  return {
    externalId,
    kind: 'social',
    sourceLabel: account.handle,
    title,
    author: author || account.title,
    excerpt,
    body,
    ...(url ? { url } : {}),
    // What is behind a warning is not shown before the person asks for it.
    ...(picture && !warning ? { picture } : {}),
    publishedAt,
    extra: {
      ...(message ? { postText: clip(message, MAX_POST_CHARS) } : {}),
      ...(avatar ? { avatar } : {}),
      ...(link ? { link } : {}),
      ...(post ? { post } : {}),
      network: account.type === 'mastodon' ? 'Mastodon' : 'Bluesky',
      ...(handle ? { handle } : {}),
      ...(repostedBy ? { repostedBy } : {}),
      ...(warning ? { warning: cleanLine(warning, 300) } : {}),
    },
  };
}

const MAX_IMAGES = 4;
const MAX_QUOTE_CHARS = 1000;
const count = (value) => (Number.isSafeInteger(value) && value > 0 ? value : 0);
/** Only what is there, so that a plain post stays small. */
const filled = (value) => Object.fromEntries(Object.entries(value).filter(([, one]) => (Array.isArray(one) ? one.length : one && (typeof one !== 'object' || Object.keys(one).length))));
/** @param {{ kind: string, url: string, full?: string, alt?: unknown }[]} media */
const picturesOf = (media) => media.filter(({ url }) => url).slice(0, MAX_IMAGES)
  .map(({ kind, url, full, alt }) => filled({ kind, url, full: full !== url && full, alt: cleanLine(text(alt), 1000) }));

const describeMedia = (kind, description) => {
  const alt = cleanLine(text(description), 1000);
  return alt ? `${kind}: ${alt}` : `${kind} without a description`;
};
const describeLink = (url, title, message) => (url && !message.includes(url) ? [cleanLine(text(title), 200), url].filter(Boolean).join('\n') : '');

// Mastodon writes custom emoji as :name: in the text and lists them beside it; they would show as code.
function withoutCustomEmoji(value, emojis) {
  const names = new Set(list(emojis).map((emoji) => text(emoji?.shortcode)).filter(Boolean));
  if (!names.size) return value;
  return value.replace(/:([\w-]{1,60}):/g, (code, name) => (names.has(name) ? '' : code)).replace(/[ \t]{2,}/g, ' ').replace(/ +$/gm, '').replace(/^ +/gm, '').trim();
}

function mastodonEntry(status, host = '') {
  const post = isRecord(status.reblog) ? status.reblog : status;
  const message = withoutCustomEmoji(htmlToText(text(post.content)), post.emojis);
  const person = isRecord(post.account) ? post.account : {};
  const kinds = { image: 'Image', gifv: 'Animation', video: 'Video', audio: 'Audio' };
  const quoted = isRecord(post.quote?.quoted_status) ? post.quote.quoted_status : null;
  const quotedText = quoted ? clip(withoutCustomEmoji(htmlToText(text(quoted.content)), quoted.emojis), MAX_QUOTE_CHARS) : '';
  const idOf = (value) => (/^[\w-]{1,60}$/.test(text(value)) ? `${host}/${value}` : '');
  return {
    externalId: text(status.id),
    date: text(status.created_at),
    author: personName(person.display_name) || cleanLine(text(person.username), 80),
    handle: cleanLine(text(person.acct), 120) && `@${cleanLine(text(person.acct), 120)}`,
    repostedBy: post === status ? '' : personName(status.account?.display_name) || cleanLine(text(status.account?.username), 80),
    warning: cleanLine(text(post.spoiler_text), 300) || (post.sensitive === true ? 'Sensitive pictures' : ''),
    message,
    details: [
      quoted ? `Quoting ${personName(quoted.account?.display_name) || 'another post'}:\n${splitQuoteLine(quotedText).words}` : '',
      ...list(post.media_attachments).slice(0, 10).map((media) => describeMedia(kinds[media.type] || 'File', media.description)),
      list(post.poll?.options).length ? `Poll: ${list(post.poll.options).slice(0, 10).map((option) => cleanLine(text(option.title), 100)).join(' / ')}` : '',
      describeLink(safeHttpUrl(text(post.card?.url)), post.card?.title, message),
    ],
    url: safeHttpUrl(text(post.url)) || safeHttpUrl(text(post.uri)),
    avatar: safeHttpUrl(text(person.avatar_static || person.avatar)),
    link: socialLink(post.card?.url, post.card?.title),
    picture: safeHttpUrl(text(list(post.media_attachments).find((media) => media.type !== 'audio' && text(media.preview_url))?.preview_url)),
    post: filled({
      id: idOf(post.id),
      replyTo: idOf(post.in_reply_to_id),
      images: picturesOf(list(post.media_attachments).filter(({ type }) => type !== 'audio').map((media) => ({
        kind: media.type === 'image' ? 'image' : 'video', url: safeHttpUrl(text(media.preview_url)),
        full: media.type === 'image' ? safeHttpUrl(text(media.url)) : '', alt: media.description,
      }))),
      // Something behind a warning is not shown in a quote either.
      quote: quoted && !text(quoted.spoiler_text) && quoted.sensitive !== true && filled({
        author: personName(quoted.account?.display_name) || cleanLine(text(quoted.account?.username), 80),
        handle: cleanLine(text(quoted.account?.acct), 120) && `@${cleanLine(text(quoted.account.acct), 120)}`,
        text: quotedText,
        url: safeHttpUrl(text(quoted.url)),
        avatar: safeHttpUrl(text(quoted.account?.avatar_static || quoted.account?.avatar)),
        picture: safeHttpUrl(text(list(quoted.media_attachments).find((media) => media.type !== 'audio' && text(media.preview_url))?.preview_url)),
      }),
      linkPicture: safeHttpUrl(text(post.card?.image)),
      mentions: list(post.mentions).slice(0, 50).map((one) => ({ name: cleanLine(text(one.username), 80), url: safeHttpUrl(text(one.url)) })).filter(({ name, url }) => name && url),
      counts: filled({ replies: count(post.replies_count), reposts: count(post.reblogs_count), likes: count(post.favourites_count) }),
    }),
  };
}

const POST_KEY_RE = /^at:\/\/[^/]+\/app\.bsky\.feed\.post\/([\w.~-]{1,60})$/;

function blueskyEntry({ post, reason }) {
  if (!isRecord(post) || !isRecord(post.record) || !isRecord(post.author) || wantsSignIn(post.author)) return null;
  if (!DID_RE.test(text(post.author.did))) return null;
  const isRepost = text(reason?.$type).endsWith('#reasonRepost');
  const key = POST_KEY_RE.exec(text(post.uri))?.[1];
  if (!key) return null;
  const message = cleanParagraphs(withFullLinks(text(post.record.text), post.record.facets));
  const details = [];
  let quote = null;
  const describe = (embed) => {
    if (!isRecord(embed)) return;
    for (const image of list(embed.images).slice(0, 10)) details.push(describeMedia('Image', image.alt));
    if (text(embed.$type).startsWith('app.bsky.embed.video')) details.push(describeMedia('Video', embed.alt));
    if (isRecord(embed.external)) details.push(describeLink(safeHttpUrl(text(embed.external.uri)), embed.external.title, message));
    const quoted = isRecord(embed.record?.record) ? embed.record.record : embed.record;
    const quotedMedia = list(quoted?.embeds)[0];
    const quotedPicture = blueskyPicture(quotedMedia) || blueskyPicture(quotedMedia?.media);
    if (isRecord(quoted) && isRecord(quoted.value) && (text(quoted.value.text) || quotedPicture) && !wantsSignIn(quoted.author)) {
      const words = clip(cleanParagraphs(text(quoted.value.text)), MAX_QUOTE_CHARS);
      const handle = cleanLine(text(quoted.author?.handle), 120);
      const author = personName(quoted.author?.displayName) || handle;
      details.push(words ? `Quoting ${author || 'another post'}:\n${words}` : `Quoting ${author || 'another post'}`);
      const quotedKey = POST_KEY_RE.exec(text(quoted.uri))?.[1];
      if (!quote && !hasLabel(quoted, SENSITIVE_LABELS)) quote = filled({
        author, handle: handle && `@${handle}`, text: words,
        url: quotedKey && DID_RE.test(text(quoted.author?.did)) ? `https://bsky.app/profile/${quoted.author.did}/post/${quotedKey}` : '',
        avatar: safeHttpUrl(text(quoted.author?.avatar)),
        picture: quotedPicture,
      });
    }
    describe(embed.media);
  };
  describe(post.embed);
  return {
    externalId: isRepost ? `repost:${post.uri}` : post.uri,
    date: isRepost ? text(reason.indexedAt) : text(post.record.createdAt) || text(post.indexedAt),
    author: personName(post.author.displayName) || cleanLine(text(post.author.handle), 80),
    handle: `@${cleanLine(text(post.author.handle), 120)}`,
    repostedBy: isRepost ? personName(reason.by?.displayName) || cleanLine(text(reason.by?.handle), 80) : '',
    warning: hasLabel(post, SENSITIVE_LABELS) ? 'Sensitive content' : '',
    message,
    details,
    url: `https://bsky.app/profile/${post.author.did}/post/${key}`,
    avatar: safeHttpUrl(text(post.author.avatar)),
    link: socialLink(post.embed?.external?.uri, post.embed?.external?.title),
    picture: blueskyPicture(post.embed) || blueskyPicture(post.embed?.media),
    post: filled({
      id: text(post.uri),
      replyTo: POST_KEY_RE.test(text(post.record.reply?.parent?.uri)) ? post.record.reply.parent.uri : '',
      images: [post.embed, post.embed?.media].filter(isRecord).map(blueskyImages).find((found) => found.length) || [],
      quote,
      linkPicture: safeHttpUrl(text(post.embed?.external?.thumb || post.embed?.media?.external?.thumb)),
      counts: filled({ replies: count(post.replyCount), reposts: count(post.repostCount), likes: count(post.likeCount) }),
    }),
  };
}

function socialLink(address, title) {
  const url = safeHttpUrl(text(address));
  return url ? { url, title: cleanLine(text(title), 200) } : undefined;
}

const blueskyPicture = (embed) => safeHttpUrl(text(list(embed?.images)[0]?.thumb) || text(embed?.thumbnail) || text(embed?.external?.thumb));

const blueskyImages = (embed) => picturesOf(list(embed.images).length
  ? list(embed.images).map((image) => ({ kind: 'image', url: safeHttpUrl(text(image.thumb)), full: safeHttpUrl(text(image.fullsize)), alt: image.alt }))
  : [{ kind: 'video', url: safeHttpUrl(text(embed.thumbnail)), alt: embed.alt }]);

/** Bluesky shortens addresses in the text and keeps the full one beside it, at positions counted in bytes. */
function withFullLinks(message, facets) {
  const bytes = Buffer.from(message);
  const links = list(facets)
    .map((facet) => ({
      start: facet.index?.byteStart,
      end: facet.index?.byteEnd,
      url: safeHttpUrl(text(list(facet.features).find((feature) => feature.$type === 'app.bsky.richtext.facet#link')?.uri)),
    }))
    .filter(({ start, end, url }) => url && Number.isInteger(start) && Number.isInteger(end) && start >= 0 && start < end && end <= bytes.length)
    .sort((a, b) => a.start - b.start);
  let result = '';
  let position = 0;
  for (const { start, end, url } of links) {
    if (start < position) continue;
    const label = bytes.subarray(start, end).toString();
    // A shortened address is replaced. Other words keep their text, with the address after them.
    const isAddress = /^(?:https?:\/\/)?[\w-]+(?:\.[\w-]+)+(?:[/?#…]|\.\.\.|$)/i.test(label);
    result += `${bytes.subarray(position, start)}${isAddress ? url : `${label} (${url})`}`;
    position = end;
  }
  return result + bytes.subarray(position).toString();
}
