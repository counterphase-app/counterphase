/** Sources other than plain articles, starred favourites, and adding and removing sources in the browser. */
import path from 'node:path';

import { LABS } from '../../../src/shared/labs.js';
import { EVENTS } from '../../contract.mjs';
import { CounterphaseError } from '../../errors.mjs';
import { catchUpStatus, changeFolded, finishCatchUp, forgetInCatchUp, reopenCatchUp } from './catch-up.mjs';
import { createDiscovery } from './discovery.mjs';
import { captionedUrl, createCaptions } from './captions.mjs';
import { openMadeTranscripts, TRANSCRIPTS_DIR } from './made-transcripts.mjs';
import { createLibrary } from './library.mjs';
import { writeOpml } from './opml.mjs';
import { createPlayback } from './playback.mjs';
import { createPoller, INTERVAL_MS } from './poller.mjs';
import { normalizeFavourites, openSettings } from './settings.mjs';
import { createSignIn, LANDING } from './sign-in.mjs';
import { mastodonServerOf } from './social.mjs';
import { createTranscriptLoader, publicEpisode, transcriptRoute } from './transcripts.mjs';
import { createTranscriptPreparation } from './transcript-preparation.mjs';

/** @type {import('../../contract.mjs').ServerModule} */
export default {
  id: 'sources',
  async start(ctx) {
    const settings = await openSettings(ctx.settings);
    const discovery = createDiscovery(ctx, settings);
    const loadTranscript = createTranscriptLoader(ctx.fetchFn);
    const transcripts = createTranscriptPreparation(ctx, settings, loadTranscript);
    // Those made on this computer, and the captions of videos, are kept on disk. See made-transcripts.mjs.
    const made = await openMadeTranscripts({
      dir: path.join(ctx.dataDir, TRANSCRIPTS_DIR), isHeld: ctx.store.isHeldByPerson, now: ctx.now,
      onGone(ids) {
        transcripts.drop(ids);
        ctx.store.touch();
      },
    });
    /** What a kept transcript of this item is of: the sound of an episode, or the page of a YouTube video. '' for neither. */
    const madeFrom = (item) => (item?.kind === 'podcast' && !item.sourceId && !item.media?.transcript ? item.media?.url || '' : captionedUrl(item));
    /** The one kept here that this door may show for an item, or null. Never of a private item. */
    function madeHere(door, id) {
      const item = door.getItem(id);
      const url = madeFrom(item);
      if (!url || ctx.store.privacy.isPrivate(id)) return null;
      const about = made.about(id, url);
      return about && { ...about, read: () => made.read(id) };
    }
    const captions = createCaptions(ctx, made, () => settings.value.labs.includes('youtubeCaptions'));
    const forgetMade = ({ ids = [] }) => void made.remove(ids).catch(() => {});
    ctx.store.events.on(EVENTS.madePrivate, forgetMade);
    ctx.store.events.on(EVENTS.sourceRemoved, forgetMade);
    const playback = createPlayback(ctx, settings);
    const poller = createPoller(ctx, () => settings.value.accounts);
    // How far they were in an episode, and that they finished it, goes with the episode.
    const forgetPlayback = ({ ids, own }) => {
      if (!own) return;
      const gone = new Set(ids);
      const without = (record) => Object.fromEntries(Object.entries(record).filter(([id]) => !gone.has(id)));
      const { positions, history, watched } = settings.value;
      if (![...Object.keys(positions), ...Object.keys(history), ...watched].some((id) => gone.has(id))) return;
      void settings.update((value) => ({ ...value, positions: without(value.positions), positionsAt: without(value.positionsAt), history: without(value.history), watched: value.watched.filter((id) => !gone.has(id)) })).catch(() => {});
    };
    ctx.store.events.on(EVENTS.sourceRemoved, forgetPlayback);
    // Also of an account, and of the items that stay: removal promises that the history of a source goes at once.
    const forgetCatchUp = ({ ids = [], kept = [] } = {}) => {
      if (!settings.value.catchUp && !settings.value.catchUpFolded.length) return;
      void settings.update((value) => {
        // A folded name that is not a favourite came from the source itself, so it goes with it.
        const favourites = new Set(value.favourites.map((name) => name.trim().toLowerCase()));
        return { ...value, catchUp: forgetInCatchUp(value.catchUp, [...ids, ...kept]), catchUpFolded: value.catchUpFolded.filter((key) => favourites.has(key)) };
      }).then(() => ctx.store.touch()).catch(() => {});
    };
    ctx.store.events.on(EVENTS.sourceRemoved, forgetCatchUp);
    // A star and a folded section are kept by name, so they move with a source that gets its site's name.
    ctx.store.events.on(EVENTS.sourceNamed, ({ was, now }) => {
      const fold = (name) => name.trim().toLowerCase();
      if (!settings.value.favourites.some((name) => fold(name) === fold(was))) return;
      const renamed = (names, to) => [...new Set(names.map((name) => (fold(name) === fold(was) ? to : name)))];
      void settings.update((value) => ({ ...value, favourites: renamed(value.favourites, now), catchUpFolded: renamed(value.catchUpFolded, fold(now)) })).then(() => ctx.store.touch()).catch(() => {});
    });
    const library = createLibrary(ctx, settings, poller, transcripts.revoke);
    const signIn = createSignIn(ctx);
    void discovery.refresh().catch(() => {});
    void poller.refresh().catch(() => {});
    const get = (name, answer, door = 'caller') => ({ method: 'GET', path: `/api/sources/${name}`, door, handle: async (request) => ({ body: await answer(request) }) });
    const post = (name, answer, door = 'caller') => ({ method: 'POST', path: `/api/sources/${name}`, door, handle: async (request) => ({ body: await answer({ ...request, body: request.body || {} }) }) });

    async function updateFavourites({ body }) {
      if (typeof body.rankHigher === 'boolean' || typeof body.favouritesRankHigher === 'boolean') {
        const rankHigher = typeof body.rankHigher === 'boolean' ? body.rankHigher : body.favouritesRankHigher;
        await settings.update((current) => ({ ...current, favouritesRankHigher: rankHigher }));
        ctx.store.touch();
        return { ok: true, favourites: settings.value.favourites, favouritesRankHigher: settings.value.favouritesRankHigher };
      }
      if (Array.isArray(body.favourites)) {
        const next = normalizeFavourites(body.favourites);
        await settings.update((current) => ({ ...current, favourites: next }));
        ctx.store.touch();
        return { ok: true, favourites: settings.value.favourites };
      }
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (!name) throw new CounterphaseError('Enter a source or writer to star.', 'invalid_request');
      const key = name.toLowerCase();
      await settings.update((current) => {
        const has = current.favourites.some((entry) => entry.toLowerCase() === key);
        const on = typeof body.on === 'boolean' ? body.on : !has;
        const without = current.favourites.filter((entry) => entry.toLowerCase() !== key);
        return { ...current, favourites: on ? [...without, name] : without };
      });
      ctx.store.touch();
      return { ok: true, favourites: settings.value.favourites };
    }

    /** Folding or opening a favourite's section in Catch up. */
    async function foldCatchUp({ fold, open }) {
      if ([fold, open].some((list) => list !== undefined && !Array.isArray(list))) {
        throw new CounterphaseError('Say which favourites to fold or open.', 'invalid_request');
      }
      let changed = false;
      await settings.update((current) => {
        const catchUpFolded = changeFolded(current.catchUpFolded, { fold, open });
        changed = catchUpFolded.join('\n') !== current.catchUpFolded.join('\n');
        return { ...current, catchUpFolded };
      });
      if (changed) ctx.store.touch();
      return { ok: true, changed, folded: settings.value.catchUpFolded };
    }

    /** "Catch up" in the Feed: the person finished, or took that finish back. */
    async function changeCatchUp({ body }) {
      if (body.fold !== undefined || body.open !== undefined) return foldCatchUp(body);
      const reopening = body.reopen !== undefined;
      if (!reopening && !Number.isInteger(body.from)) {
        throw new CounterphaseError('Say which mark this finishes.', 'invalid_request');
      }
      let changed = false;
      await settings.update((current) => {
        const catchUp = reopening ? reopenCatchUp(current.catchUp, body.reopen) : finishCatchUp(current.catchUp, body);
        changed = catchUp !== current.catchUp;
        return { ...current, catchUp };
      });
      if (changed) ctx.store.touch();
      return { ok: true, changed, catchUp: catchUpStatus(settings.value.catchUp) };
    }

    /**
     * The newest posts of the person who wrote one, when the person asks under it. It is the ordinary check of that
     * account, with its own limits: nothing about anybody who is not followed, and nothing for a private post.
     */
    async function checkAuthor({ body: { id } }) {
      const item = typeof id === 'string' ? ctx.doors.agents.getItem(id) : null;
      if (item?.kind !== 'social') throw new CounterphaseError('This is not there any more.', 'not_found');
      const account = settings.value.accounts.find((one) => one.id === item.sourceId);
      if (!account || item.extra?.repostedBy) throw new CounterphaseError('Newer posts can only be checked for people you follow here.', 'conflict');
      const before = ctx.store.getFeedStatus(account.id)?.lastAttemptAt;
      await poller.refresh({ manual: true, only: account.id });
      const status = ctx.store.getFeedStatus(account.id);
      if (status?.error) return { state: 'failed', message: status.error };
      return { state: status?.lastAttemptAt === before ? 'soon' : 'checked' };
    }

    return {
      /** For sorting, which sends only whether an item is from one of them. */
      favourites: () => settings.value.favourites,
      favouritesRankHigher: () => settings.value.favouritesRankHigher !== false,
      routes: [
        get('discovery', () => discovery.status(), 'person'),
        post('discovery', ({ body }) => discovery.change(body), 'person'),
        get('list', async ({ door }) => ({ sources: await library.list(door) })),
        get('export', async ({ door }) => ({
          text: writeOpml((await library.list(door)).filter(({ id }) => ctx.store.privacy.isSourceOpen(id))),
        }), 'person'),
        get('favourites', async () => ({ favourites: settings.value.favourites }), 'person'),
        post('favourites', updateFavourites, 'person'),
        post('catch-up', changeCatchUp, 'person'),
        // An agent can only suggest one, see the layout feature.
        post('add', async ({ body: { address }, door }) => ({ added: await library.add(address), sources: await library.list(door) }), 'person'),
        /** The list of a feed reader. Nothing is looked up first: one that does not answer says so in the list. */
        post('import', async ({ body: { text }, door }) => ({ ...(await library.importAll(text)), sources: await library.list(door) }), 'person'),
        /** The page of Bluesky or Mastodon to sign in on, then how far that is, and the people to choose from. */
        post('sign-in', ({ body }) => signIn.begin(body), 'person'),
        { ...get('people', ({ query }) => signIn.read(query.get('id') || '')), door: 'person' },
        post('follow', async ({ body: { accounts }, door }) => ({ ...(await library.follow(accounts)), sources: await library.list(door) }), 'person'),
        post('author', checkAuthor, 'person'),
        post('remove', async ({ body, by, door }) => ({ removed: await library.remove(body.id, by, door, body), sources: await library.list(door) })),
        // What removing something would take, for the question before it. Also for an account of mail or a calendar.
        get('removal', async ({ query }) => {
          const id = query.get('id') || '';
          return ctx.store.countSource(id, { followed: await library.addresses() });
        }, 'person'),
        // The server's own refresh covers feeds. This one covers accounts.
        post('refresh', async ({ body, by }) => {
          const [failed] = await Promise.all([poller.refresh({ manual: true }), by === 'person' && discovery.refresh()]);
          return { ok: true, ...(by === 'person' && body.report === true && failed ? { failed: true } : {}) };
        }, 'none'),
        get('chapters', async ({ query, door, by }) => ({
          chapters: await playback.chapters(query.get('id'), door, { embedded: by === 'person' && query.get('embedded') === '1' }),
        })),
        get('audio-url', async ({ query, door }) => playback.resolveAudio(query.get('id'), door), 'person'),
        post('prepare-transcripts', async ({ body: { id, on }, door }) => {
          if (typeof id !== 'string' || typeof on !== 'boolean') {
            throw new CounterphaseError('Choose a podcast and whether to prepare transcripts.', 'invalid_request');
          }
          await library.setTranscriptPreparation(id, on, door);
          return { prepareTranscripts: on };
        }, 'person'),
        transcriptRoute(ctx.store, loadTranscript, transcripts, madeHere),
        // The switches of Labs. Only the person, on the page: no agent turns one on.
        { ...post('labs', async ({ body: { id, on } }) => {
          if (!LABS.some((one) => one.id === id) || typeof on !== 'boolean') throw new CounterphaseError('Choose a switch of Labs, on or off.', 'invalid_request');
          await settings.update((current) => ({ ...current, labs: [...current.labs.filter((one) => one !== id), ...(on ? [id] : [])] }));
          ctx.store.touch();
          return { on };
        }, 'person'), onlyPage: true, maxBodyBytes: 1024 },
        // Asking for captions, which the switch “YouTube captions” has to allow. Only the person, on the page.
        { ...post('captions', async ({ body: { id }, door }) => {
          await captions.fetch(id, door);
          return { ok: true };
        }, 'person'), onlyPage: true, maxBodyBytes: 1024 },
        post('position', async ({ body, by, door }) => {
          await playback.savePosition(body, door, by);
          return { ok: true };
        }),
        post('history', async ({ body, door }) => {
          await playback.updateHistory(body, door);
          return { ok: true };
        }, 'person'),
      ],
      hasPreparedTranscript: transcripts.prepared,
      /** For Ask: the text of a transcript that the player has already, of a public episode. Never fetches. */
      transcriptOf(id) {
        const item = publicEpisode({ store: ctx.store, door: ctx.doors.agents }, id);
        if (item) return transcripts.read(id, item.media.transcript.revision)?.text;
        return madeHere(ctx.doors.agents, id)?.read()?.map(({ text }) => text).join('\n');
      },
      /** The same with the times, for the moments of an episode. Nothing for a transcript without times. */
      transcriptCuesOf(id) {
        const item = publicEpisode({ store: ctx.store, door: ctx.doors.agents }, id);
        const cues = item ? transcripts.read(id, item.media.transcript.revision)?.cues : madeHere(ctx.doors.agents, id)?.read();
        return cues?.filter(({ timeSec }) => Number.isFinite(timeSec));
      },
      /** For Ask and its suggested questions: whether there is a transcript, the publisher's or a kept one, and whether captions could be asked for. */
      transcriptStanding(id) {
        const item = ctx.doors.agents.getItem(id);
        const kept = madeHere(ctx.doors.agents, id);
        const has = Boolean(item?.kind === 'podcast' && item.media?.transcript) || Boolean(kept);
        return { has, canFetchCaptions: !has && captions.canFetch(id), ...(kept ? { madeAt: kept.at } : {}) };
      },
      /** For the speech feature: what it transcribed. False when the episode may no longer have it. */
      async keepMadeTranscript(id, url, cues) {
        const item = ctx.doors.person.getItem(id);
        if (!item || item.media?.url !== url || item.media.transcript || ctx.store.privacy.isPrivate(id)) return false;
        await made.keep(id, url, cues);
        ctx.store.touch();
        return true;
      },
      caches: () => [{
        id: 'transcripts', name: 'Transcripts',
        note: 'Made on this computer, or taken from YouTube’s captions. Kept for 30 days, or longer for what you saved or noted, up to 20 MB. Clearing keeps your notes and highlights. Transcript text of public episodes and videos is sent to the model you chose for summaries, and private items never are.',
        size: made.size,
        async clear() {
          await made.clear();
          transcripts.drop();
          ctx.store.touch();
        },
      }],
      preparedTranscriptText: (id, revision) => (transcripts.prepared(id, revision) ? transcripts.read(id, revision)?.text : undefined),
      landing: { path: LANDING, land: signIn.land },
      feeds: (feeds) => library.feeds(feeds),
      sources: () => [...settings.value.accounts.map(({ id, type, title }) => ({ id, type, title, everyMs: INTERVAL_MS })), ...discovery.sources()],
      status: (door) => {
        if (door.name !== 'person') return {};
        const networks = [];
        for (const { id, type } of settings.value.accounts) {
          if ((type === 'bluesky' || type === 'mastodon') && !networks.includes(type) && door.seesSource(id)) {
            networks.push(type);
          }
        }
        const mastodonServer = mastodonServerOf(settings.value.accounts);
        return {
          favourites: settings.value.favourites,
          ...(settings.value.catchUp ? { catchUp: catchUpStatus(settings.value.catchUp) } : {}),
          ...(settings.value.catchUpFolded.length ? { catchUpFolded: settings.value.catchUpFolded } : {}),
          ...(mastodonServer ? { mastodonServer } : {}),
          ...(settings.value.favouritesRankHigher === false ? { favouritesRankHigher: false } : {}),
          ...(settings.value.labs.length ? { labs: settings.value.labs } : {}),
          networks,
          discovery: discovery.status(),
        };
      },
      decorate: (items, door) => playback.decorate(items, door).map((item) => {
        if (item.private) return item;
        const url = item.kind === 'video' ? captionedUrl(item) : item.kind === 'podcast' ? item.media?.url : '';
        const own = url && !item.transcriptRevision && made.about(item.id, url);
        // A video's words stay out of Stories, which play passages of sound.
        if (own && item.kind === 'video') return { ...item, transcriptRevision: own.revision, transcriptMadeAt: own.at };
        if (own) {
          // Its words are only in Stories once the person opened it, like a publisher's.
          const storyText = transcripts.read(item.id, own.revision);
          // The page offers to transcribe the new episodes of this show too.
          const showFeed = door.name === 'person' ? door.getItem(item.id)?.feedUrl : undefined;
          return { ...item, transcriptRevision: own.revision, transcriptMadeAt: own.at, ...(showFeed ? { showFeed } : {}), ...(storyText ? { storyText } : {}) };
        }
        if (!item.transcriptRevision) return item;
        const transcript = transcripts.read(item.id, item.transcriptRevision);
        if (!transcript) return item;
        return { ...item, storyText: transcript };
      }),
      stop() {
        ctx.store.events.off(EVENTS.sourceRemoved, forgetPlayback);
        ctx.store.events.off(EVENTS.sourceRemoved, forgetCatchUp);
        ctx.store.events.off(EVENTS.madePrivate, forgetMade);
        ctx.store.events.off(EVENTS.sourceRemoved, forgetMade);
        captions.stop();
        made.stop();
        transcripts.stop();
        return Promise.all([poller.stop(), discovery.stop()]);
      },
    };
  },
};
