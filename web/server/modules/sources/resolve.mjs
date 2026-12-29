/** Find out what kind of source an address is. Nothing is saved here. */
import { CounterphaseError } from '../../errors.mjs';
import { findFeed } from '../../feed-finder.mjs';
import { moduleForFeed } from '../../item-modules.mjs';
import { urlCarriesSecret } from '../../secrets-guard.mjs';
import { findAccount, parseAccount } from './social.mjs';

const invalid = (message) => new CounterphaseError(message, 'invalid_request');

/**
 * @param {unknown} input   What the person typed
 * @param {{ fetchFn: import('../../contract.mjs').ModuleContext['fetchFn'] }} options
 * @returns {Promise<{ feed: { url: string, title: string, type: string, module: string } } | { account: import('./social.mjs').Account }>}
 */
export async function resolveSource(input, { fetchFn }) {
  const address = cleanAddress(input);
  const url = parseUrl(address);
  // Two names that people try first, and that no search on the web can answer.
  if (/^@[\w-]{1,40}$/.test(address)) throw invalid('Add the network to that name: @name.bsky.social for Bluesky, or @name@mastodon.social for Mastodon. People on X are added under X.');
  if (url && /^(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/.test(url.hostname)) throw invalid('X does not let other apps read posts freely. Set up X to follow people there.');
  const youtube = url && isYouTube(url);
  const wanted = youtube ? null : parseAccount(address);
  try {
    const account = wanted && (await findAccount(wanted, fetchFn));
    if (account) return { account };
    const feedAddress = youtube ? youtubeAddress(url) : (await applePodcastFeed(url, fetchFn)) || address;
    const feed = await findFeed(feedAddress, { fetchFn }).catch(async (err) => {
      // A Bluesky handle can be a domain of the person's own, typed without "@". Only a bare name with no feed is asked about.
      const handle = address.toLowerCase();
      if (!/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/.test(handle) || !['no_feed_found', 'http_status'].includes(err.code)) throw err;
      const found = await findAccount({ type: 'bluesky', actor: handle, isCertain: false }, fetchFn).catch(() => null);
      if (found) throw Object.assign(new Error('bluesky'), { account: found });
      throw err;
    });
    // A publisher can redirect to an address that holds a key.
    if (urlCarriesSecret(feed.url)) throw secretRefused();
    return { feed: { url: feed.url, title: feed.title, type: youtube ? 'youtube' : feed.kind === 'podcast' ? 'podcast' : 'feed', module: moduleForFeed(feed.url, feed.kind) } };
  } catch (err) {
    if (err.account) return { account: err.account };
    if (err.code === 'invalid_request' || !(err instanceof CounterphaseError)) throw err;
    if (youtube && ['no_feed_found', 'http_status'].includes(err.code)) {
      throw invalid('YouTube did not name a public feed for that channel. Open the channel on youtube.com and copy its address.');
    }
    if (err.code === 'no_feed_found') throw invalid('That site does not offer a feed. Try the address of its blog, podcast or news page.');
    // A name alone, such as name.example, can also be a Bluesky account.
    const handle = /^[\w-]+(?:\.[\w-]+)+$/.test(address) ? ' No Bluesky account was found by that name either: a handle looks like @name.bsky.social.' : '';
    throw invalid(err.code === 'http_status' ? `${err.message} Check the address.${handle}` : err.message);
  }
}

const secretRefused = () => invalid('That address contains a private key or password. Only public sources are supported.');

function cleanAddress(input) {
  const address = typeof input === 'string' ? input.trim() : '';
  if (!address) throw invalid('Type an address first.');
  if (address.length > 2000 || /\s/.test(address)) throw invalid('That is not a web address or an account name.');
  // `name@example.social` is an account here, not a sign-in.
  if (!parseAccount(address)?.isCertain && urlCarriesSecret(/^[a-z][a-z0-9+.-]*:/i.test(address) ? address : `https://${address}`)) throw secretRefused();
  return address;
}

function parseUrl(address) {
  try {
    const url = new URL(/^https?:\/\//i.test(address) ? address : `https://${address}`);
    return url.hostname.includes('.') ? url : null;
  } catch {
    return null;
  }
}

const isYouTube = ({ hostname }) => /^(?:(?:www|m)\.)?youtube\.com$/.test(hostname) || hostname === 'youtu.be';

/** The public feed, or the channel page that names it in its header like any other website. */
function youtubeAddress(url) {
  const feed = (name, id) => `https://www.youtube.com/feeds/videos.xml?${name}=${id}`;
  if (url.hostname !== 'youtu.be') {
    if (url.pathname === '/feeds/videos.xml') return `https://www.youtube.com${url.pathname}${url.search}`;
    const channelId = /^\/channel\/(UC[\w-]{22})(?:\/|$)/.exec(url.pathname)?.[1];
    if (channelId) return feed('channel_id', channelId);
    const listId = url.pathname === '/playlist' && /^[\w-]{10,60}$/.exec(url.searchParams.get('list') || '')?.[0];
    if (listId) return feed('playlist_id', listId);
    const channelPage = /^\/(?:@[^/]{1,100}|(?:c|user)\/[^/]{1,100})/.exec(url.pathname)?.[0];
    if (channelPage) return `https://www.youtube.com${channelPage}`;
  }
  throw invalid('That is not a YouTube channel. Open the channel and copy its address, such as youtube.com/@name.');
}

/** Most people only know the Apple Podcasts page of a show. Apple's public lookup names the publisher's feed. */
async function applePodcastFeed(url, fetchFn) {
  const id = url?.hostname === 'podcasts.apple.com' && /\/id(\d{4,15})(?:\/|$)/.exec(url.pathname)?.[1];
  if (!id) return null;
  const answer = await readJson(`https://itunes.apple.com/lookup?id=${id}&entity=podcast`, fetchFn);
  const feedUrl = answer?.results?.[0]?.feedUrl;
  if (typeof feedUrl !== 'string') throw invalid('Apple does not name a public feed for that show. Use the address of the show’s own website.');
  return feedUrl;
}

/** The parsed body, or null when there is no such page. */
async function readJson(url, fetchFn) {
  const result = await fetchFn(url, { headers: { Accept: 'application/json' }, maxBytes: 3 * 1024 * 1024 });
  if (result.status !== 200) return null;
  try {
    return JSON.parse(result.body.toString('utf8'));
  } catch {
    return null;
  }
}
