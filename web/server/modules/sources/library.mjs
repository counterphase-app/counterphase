/** The sources the person follows: those chosen in setup, plus what was added and minus what was removed here. */
import { feedKey } from '../../../src/shared/linkKey.js';
import { MAX_FEEDS } from '../../config.mjs';
import { EVENTS } from '../../contract.mjs';
import { moduleOfFeed } from '../../item-modules.mjs';
import { CounterphaseError } from '../../errors.mjs';
import { readRemoval } from '../../privacy.mjs';
import { readOpml } from './opml.mjs';
import { resolveSource } from './resolve.mjs';
import { isAccount } from './social.mjs';

export const MAX_ACCOUNTS = 300;
/** @type {Record<string, string>} */
const TITLES = { feeds: 'Feed', youtube: 'YouTube', podcasts: 'Podcasts', social: 'Social' };
const conflict = (message) => new CounterphaseError(message, 'conflict');

/**
 * @param {import('../../contract.mjs').ModuleContext} ctx
 * @param {Awaited<ReturnType<typeof import('./settings.mjs').openSettings>>} settings
 * @param {ReturnType<typeof import('./poller.mjs').createPoller>} poller
 * @param {(id: string) => void} revokeTranscripts
 */
export function createLibrary(ctx, settings, poller, revokeTranscripts) {
  const chosenInSetup = async () => (await ctx.readConfig()).feeds;

  /** Setup's feeds with the person's changes from the browser. */
  function feeds(fromSetup, value = settings.value) {
    const kept = fromSetup.filter((feed) => !value.removedFeeds.includes(feed.url));
    const known = new Set(kept.map((feed) => feed.url));
    return [...kept, ...value.feeds.filter((feed) => !known.has(feed.url))];
  }

  /** @param {import('../../door.mjs').Door} door */
  async function list(door) {
    const added = new Map(settings.value.feeds.map((feed) => [feed.url, feed]));
    // Also for a feed that was never checked, because it is switched off.
    const modules = new Map();
    /** A publication that was once added as a podcast is not one. */
    const typeOf = (feed, status) => {
      if (moduleOfFeed(feed, status) === 'podcasts') return 'podcast';
      const type = added.get(feed.url)?.type;
      return type && type !== 'podcast' ? type : 'feed';
    };
    const listedFeeds = feeds(await chosenInSetup()).map((feed) => {
      modules.set(feed.url, feed.module);
      const status = ctx.store.getFeedStatus(feed.url);
      return {
        id: feed.url,
        type: typeOf(feed, status),
        ...(door.name === 'person' && (moduleOfFeed(feed, status) === 'podcasts' || settings.value.prepareTranscripts.includes(feed.url))
          ? { prepareTranscripts: settings.value.prepareTranscripts.includes(feed.url) } : {}),
        title: feed.title,
        address: feed.url,
        ...(status?.error ? { problem: status.error } : {}),
      };
    });
    const accounts = settings.value.accounts.map(({ id, type, title, handle }) => {
      const problem = ctx.store.getFeedStatus(id)?.error;
      return { id, type, title, address: handle, ...(problem ? { problem } : {}) };
    });
    return [...listedFeeds, ...accounts].filter(({ id }) => door.knowsSource(id, modules.get(id)))
      .map((source) => (door.seesSource(source.id, modules.get(source.id)) ? source : { ...source, off: true }));
  }

  async function addAccount(account) {
    await settings.update((value) => {
      if (value.accounts.some(({ id }) => id === account.id)) throw conflict(`You already follow ${account.title}.`);
      if (value.accounts.length >= MAX_ACCOUNTS) throw conflict(`Up to ${MAX_ACCOUNTS} accounts are supported. Remove one first.`);
      return { ...value, accounts: [...value.accounts, account] };
    });
    await poller.refresh({ only: account.id });
    recordAdded(account.id, account.title);
    return account.title;
  }

  async function addFeed(feed) {
    const fromSetup = await chosenInSetup();
    await settings.update((value) => {
      const current = feeds(fromSetup, value);
      if (current.some(({ url }) => feedKey(url) === feedKey(feed.url))) throw conflict(`You already follow ${feed.title}.`);
      if (current.length >= MAX_FEEDS) throw conflict(`Up to ${MAX_FEEDS} feeds are supported. Remove one first.`);
      return {
        ...value,
        removedFeeds: value.removedFeeds.filter((url) => url !== feed.url),
        feeds: fromSetup.some(({ url }) => url === feed.url) ? value.feeds : [...value.feeds, feed],
      };
    });
    ctx.store.touch();
    recordAdded(feed.url, feed.title);
    return feed.title;
  }

  /** For “Recently changed”. An agent can't add one, so this is the person. */
  const recordAdded = (id, title) => {
    ctx.store.markDeleted('source', id, false);
    ctx.store.recordChange({
      kind: 'source', by: 'person', label: 'Added the source', title, before: { [`source:${id}`]: false }, after: { [`source:${id}`]: true }, undo: { path: '/api/sources/remove', body: { id } },
    });
  };

  return {
    feeds,
    list,

    async setTranscriptPreparation(id, on, door) {
      const fromSetup = await chosenInSetup();
      await settings.update((value) => {
        const feed = feeds(fromSetup, value).find(({ url }) => url === id);
        if (on && (!feed || moduleOfFeed(feed, ctx.store.getFeedStatus(id)) !== 'podcasts'
          || !door.seesSource(id, feed.module) || !ctx.store.privacy.isSourceOpen(id))) {
          throw conflict('Choose a public podcast you follow.');
        }
        const known = new Set(feeds(fromSetup, value).map(({ url }) => url));
        const prepareTranscripts = value.prepareTranscripts.filter((url) => url !== id && known.has(url));
        return { ...value, prepareTranscripts: on ? [...prepareTranscripts, id] : prepareTranscripts };
      });
      if (!on) revokeTranscripts(id);
      ctx.store.touch();
    },

    /** Returns the name of what was added. */
    async add(address) {
      // Bringing back a feed from setup needs no lookup.
      const removed = settings.value.removedFeeds.includes(address) && (await chosenInSetup()).find((feed) => feed.url === address);
      if (removed) return addFeed(removed);
      const found = await resolveSource(address, ctx);
      const module = found.account ? 'social' : found.feed.module;
      if (!ctx.store.choices.isOn(module)) throw conflict(`${TITLES[module]} is switched off. Switch it on first.`);
      return found.account ? addAccount(found.account) : addFeed(found.feed);
    },

    /** People from a list that the person chose from. Their posts come in one by one. @param {unknown} accounts @returns {Promise<{ added: number, left: number }>}   `left` did not fit */
    async follow(accounts) {
      if (!Array.isArray(accounts) || accounts.length > 2000 || !accounts.every(isAccount)) throw new CounterphaseError('That request is not valid.', 'invalid_request');
      if (!ctx.store.choices.isOn('social')) throw conflict('Social is switched off. Switch it on first.');
      let fresh = [];
      let left = 0;
      await settings.update((value) => {
        const here = new Set(value.accounts.map(({ id }) => id));
        const wanted = [...new Map(accounts.map((one) => [one.id, one])).values()].filter(({ id }) => !here.has(id));
        fresh = wanted.slice(0, Math.max(0, MAX_ACCOUNTS - here.size));
        left = wanted.length - fresh.length;
        return { ...value, accounts: [...value.accounts, ...fresh] };
      });
      for (const { id } of fresh) ctx.store.markDeleted('source', id, false);
      if (fresh.length) {
        ctx.store.events.emit('sources-followed', { accounts: fresh });
        ctx.store.touch();
        void poller.refresh().catch(() => {});
      }
      return { added: fresh.length, left };
    },

    /** @param {unknown} text   An OPML file @returns {Promise<{ added: number, known: number, refused: number, left: number }>}   `left` did not fit */
    async importAll(text) {
      const { feeds: found, refused } = readOpml(text);
      const fromSetup = await chosenInSetup();
      let fresh = [];
      let known = 0;
      let left = 0;
      await settings.update((value) => {
        const current = feeds(fromSetup, value);
        const here = new Set(current.map(({ url }) => feedKey(url)));
        const wanted = found.filter(({ url }) => !here.has(feedKey(url)));
        fresh = wanted.slice(0, Math.max(0, MAX_FEEDS - current.length));
        known = found.length - wanted.length;
        left = wanted.length - fresh.length;
        const urls = new Set(fresh.map(({ url }) => url));
        const before = new Set(fromSetup.map(({ url }) => url));
        return { ...value, removedFeeds: value.removedFeeds.filter((url) => !urls.has(url)), feeds: [...value.feeds, ...fresh.filter(({ url }) => !before.has(url))] };
      });
      for (const { url } of fresh) ctx.store.markDeleted('source', url, false);
      if (fresh.length) ctx.store.touch();
      return { added: fresh.length, known, refused, left };
    },

    /** The addresses of the feeds that are followed. */
    addresses: async () => feeds(await chosenInSetup()).map(({ url }) => url),

    /**
     * When the person removes it, its items go too, and nothing brings those back. An agent, and Ask, only stop following it: the
     * items are not shown any more, and “Recently changed” has the way back.
     * @param {string} id @param {string} by @param {import('../../door.mjs').Door} door @param {any} [choice]   See `readRemoval`
     */
    async remove(id, by, door, choice) {
      const source = (await list(door)).find((entry) => entry.id === id);
      if (!source) throw new CounterphaseError('You do not follow that source any more.', 'not_found');
      const isAgent = by !== 'person';
      const fromSetup = await chosenInSetup();
      const topic = feeds(fromSetup).find(({ url }) => url === id)?.topic;
      ctx.store.events.emit(EVENTS.sourceLeaving, { id, title: source.title, by, ...(topic ? { topic } : {}) });
      await settings.update((value) => ({
        ...value,
        accounts: value.accounts.filter((account) => account.id !== id),
        prepareTranscripts: value.prepareTranscripts.filter((url) => url !== id),
        feeds: value.feeds.filter((feed) => feed.url !== id),
        removedFeeds: fromSetup.some((feed) => feed.url === id) ? [...new Set([...value.removedFeeds, id])] : value.removedFeeds,
      }));
      revokeTranscripts(id);
      if (!isAgent) {
        const followed = feeds(fromSetup).map(({ url }) => url);
        await ctx.store.removeSource(id, { keepSaved: false, followed, ...readRemoval(choice) });
      } else {
        // The backups are a way to get back what an agent removed.
        if (source.type === 'mastodon' || source.type === 'bluesky') await ctx.store.removeSource(id, { fromBackups: false });
        ctx.store.recordChange({
          kind: 'source', by, label: 'Removed the source', title: source.title, before: { [`source:${id}`]: true }, after: { [`source:${id}`]: false }, undo: { path: '/api/sources/add', body: { address: source.address } },
        });
      }
      ctx.store.touch();
      return { title: source.title, address: source.address };
    },
  };
}
