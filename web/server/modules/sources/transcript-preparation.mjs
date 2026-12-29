import { EVENTS } from '../../contract.mjs';
import { publicEpisode } from './transcripts.mjs';

const MAX_PENDING = 24;
const MAX_ATTEMPTED = 256;
const MAX_CACHED = 30;

export function createTranscriptPreparation({ store, doors, getFeeds }, settings, load) {
  const cache = new Map();
  const jobs = new Map();
  const attempted = new Set();
  const optedIn = (feed) => settings.value.prepareTranscripts.includes(feed)
    && store.privacy.isSourceOpen(feed) && doors.person.seesSource(feed);
  let draining = false;

  function read(id, revision) {
    const entry = cache.get(id);
    return entry?.revision === revision && (!entry.feed || optedIn(entry.feed)) ? entry.evidence : undefined;
  }

  function remember(id, revision, cues, feed) {
    if (read(id, revision) && (feed || !cache.get(id).feed)) return;
    cache.delete(id);
    cache.set(id, { revision, feed, evidence: { type: 'transcript', text: cues.map(({ text }) => text).join('\n'), cues } });
    if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value);
    store.touch();
  }

  function cancel(job) {
    job.abort.abort();
    if (!job.running) jobs.delete(job.key);
  }

  function forget({ ids }) {
    for (const id of ids) cache.delete(id);
    const gone = new Set(ids);
    for (const job of jobs.values()) if (gone.has(job.id)) cancel(job);
  }

  function revoke(feed) {
    for (const [id, entry] of cache) if (entry.feed === feed) cache.delete(id);
    for (const job of jobs.values()) if (job.feed === feed) cancel(job);
  }

  function choicesChanged() {
    for (const { feed } of cache.values()) if (feed && !optedIn(feed)) revoke(feed);
    for (const job of jobs.values()) if (!optedIn(job.feed)) cancel(job);
  }

  async function drain() {
    if (draining) return;
    draining = true;
    try {
      for (const job of jobs.values()) {
        job.running = true;
        const { id, revision, feed, key, abort } = job;
        const current = () => !abort.signal.aborted && optedIn(feed)
          && publicEpisode({ store, door: doors.person }, id, revision);
        const followed = async () => (await getFeeds()).some(({ url }) => url === feed);
        try {
          if (!current() || !(await followed())) continue;
          const item = current();
          if (!item || read(id, revision)) continue;
          attempted.add(key);
          if (attempted.size > MAX_ATTEMPTED) attempted.delete(attempted.values().next().value);
          const cues = await load(id, item.media, abort.signal);
          if (cues.length && current() && await followed() && current()) remember(id, revision, cues, feed);
        } catch {
          // Preparation is best effort. The episode still offers an explicit load.
        } finally {
          jobs.delete(key);
        }
      }
    } finally {
      draining = false;
    }
  }

  function added({ ids }) {
    for (const id of ids) {
      if (jobs.size >= MAX_PENDING) break;
      const item = publicEpisode({ store, door: doors.person }, id);
      if (!item || !optedIn(item.feedUrl) || item.media.transcript.type === 'text/plain') continue;
      const { revision } = item.media.transcript;
      const key = `${id}:${revision}`;
      if (jobs.has(key) || attempted.has(key) || read(id, revision)) continue;
      jobs.set(key, { id, revision, key, feed: item.feedUrl, abort: new AbortController() });
    }
    void drain();
  }

  store.events.on(EVENTS.itemsAdded, added);
  store.events.on(EVENTS.madePrivate, forget);
  store.events.on(EVENTS.sourceRemoved, forget);
  store.events.on(EVENTS.choicesChanged, choicesChanged);
  return {
    read, remember, revoke,
    /** What is in memory of these, or of all. */
    drop(ids) {
      for (const id of ids ?? [...cache.keys()]) cache.delete(id);
    },
    prepared(id, revision) {
      return Boolean(cache.get(id)?.feed && read(id, revision));
    },
    stop() {
      store.events.off(EVENTS.itemsAdded, added);
      store.events.off(EVENTS.madePrivate, forget);
      store.events.off(EVENTS.sourceRemoved, forget);
      store.events.off(EVENTS.choicesChanged, choicesChanged);
      for (const job of jobs.values()) cancel(job);
      cache.clear();
    },
  };
}
