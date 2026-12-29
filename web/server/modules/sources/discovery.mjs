/** Explicitly approved public search queries. No inputs from Feed, Mail, X or the interest model. */
import { randomUUID } from 'node:crypto';
import { CounterphaseError } from '../../errors.mjs';
import { readRemoval } from '../../privacy.mjs';
import { searchBlueskyPosts } from './social.mjs';

export const DISCOVERY_INTERVAL = 12 * 60 * 60_000;
const MAX_TOPICS = 5;
const PROVIDER = 'bluesky';
const SEARCH_FAILED = 'Bluesky search could not refresh. Counterphase will try again later.';
const SEARCH_PROBLEMS = new Set([
  SEARCH_FAILED,
  'Bluesky requires sign-in for this search.',
  'Public search is unavailable on Bluesky.',
]);
const invalid = (message) => new CounterphaseError(message, 'invalid_request');

// Require a short, single line. Common pasted private inputs are rejected before consent is stored.
function publicQuery(query) {
  return typeof query === 'string' && query.length > 0 && query.length <= 120
    && query === query.trim() && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(query)
    && !/(?:https?:\/\/|\bmailto:|\S+@\S+|\b(?:bearer|password|api[_ -]?key)\s*[:=])/iu.test(query);
}

export function readDiscoveryTopics(saved) {
  return (Array.isArray(saved) ? saved : []).filter((topic) =>
    /^bluesky-search:[a-f0-9-]{36}$/.test(topic?.id)
    && topic.provider === PROVIDER && topic.publicTopic === true
    && typeof topic.enabled === 'boolean' && publicQuery(topic.query),
  ).slice(0, MAX_TOPICS);
}

export function createDiscovery(ctx, settings) {
  const abort = new AbortController();
  let hostPausedUntil = 0;
  let running;
  let changes = Promise.resolve();
  const topics = () => settings.value.discoveryTopics;
  const isOn = () => ctx.store.choices.isOn('social');
  const active = (topic) => !abort.signal.aborted && isOn() && topic.enabled && topics().includes(topic);

  function inTurn(change) {
    const run = changes.then(change);
    changes = run.catch(() => {});
    return run;
  }

  function refresh() {
    running ||= (async () => {
      for (const topic of topics()) {
        const at = ctx.now();
        if (!active(topic) || at < hostPausedUntil || at < (ctx.store.getFeedStatus(topic.id)?.nextAttemptAt || 0)) continue;
        let result;
        try {
          result = await searchBlueskyPosts(topic.query, {
            fetchFn: ctx.fetchFn, signal: abort.signal, now: at,
          });
        } catch {
          result = { problem: SEARCH_FAILED };
        }
        hostPausedUntil = result.pauseUntil || 0;
        await inTurn(async () => {
          if (!active(topic)) return;
          if (!result.problem) {
            const entries = result.entries.map((entry) => ({
              ...entry,
              extra: { ...entry.extra, discoveryProvider: PROVIDER, discoveryTopicId: topic.id, discoveryQuery: topic.query },
            }));
            await ctx.store.upsertItems(topic.id, entries, { complete: true });
          }
          ctx.store.recordCheck(topic.id, {
            lastAttemptAt: at,
            lastSuccessAt: result.problem ? ctx.store.getFeedStatus(topic.id)?.lastSuccessAt || 0 : at,
            nextAttemptAt: Math.max(at + DISCOVERY_INTERVAL, hostPausedUntil),
            ...(result.problem ? {} : { resultCount: result.entries.length }),
            failures: result.problem ? 1 : 0,
            error: result.problem || null,
          });
        });
      }
    })().finally(() => { running = undefined; });
    return running;
  }

  function status() {
    return {
      off: !isOn(),
      topics: topics().map(({ id, query, enabled }) => {
        const check = ctx.store.getFeedStatus(id);
        const error = check?.error;
        return {
          id, query, enabled,
          lastAttemptAt: check?.lastAttemptAt || null,
          lastSuccessAt: check?.lastSuccessAt || null,
          resultCount: check?.resultCount ?? null,
          problem: error ? (SEARCH_PROBLEMS.has(error) ? error : SEARCH_FAILED) : '',
        };
      }),
    };
  }

  async function change(body) {
    await inTurn(async () => {
      const { action, id, provider, query, publicTopic } = body;
      if (action === 'add') {
        if (Object.keys(body).some((key) => !['action', 'provider', 'query', 'publicTopic'].includes(key))
          || provider !== PROVIDER || publicTopic !== true || !publicQuery(query)) {
          throw invalid('Confirm a short public topic for Bluesky. Leave out links, email addresses and private details.');
        }
        if (topics().some((topic) => topic.query.toLowerCase() === query.toLowerCase())) throw invalid('That Bluesky topic is already in your list.');
        if (topics().length >= MAX_TOPICS) throw invalid(`You can keep up to ${MAX_TOPICS} Bluesky topics.`);
        await settings.update((current) => ({
          ...current, discoveryTopics: [...current.discoveryTopics, {
            id: `bluesky-search:${randomUUID()}`, provider, query, publicTopic, enabled: true,
          }],
        }));
      } else {
        const topic = topics().find((entry) => entry.id === id);
        if (!topic || !['pause', 'resume', 'remove'].includes(action)) throw invalid('Choose a saved Bluesky topic and an action.');
        if (action === 'resume' && topic.enabled) return;
        if (action !== 'resume') await ctx.store.removeSource(id, action === 'pause' ? {} : { keepSaved: false, ...readRemoval(body) });
        await settings.update((current) => ({
          ...current,
          discoveryTopics: action === 'remove' ? current.discoveryTopics.filter((entry) => entry !== topic)
            : current.discoveryTopics.map((entry) => entry === topic ? { ...topic, enabled: action === 'resume' } : entry),
        }));
      }
      ctx.store.touch();
    });
    if (body.action === 'add' || body.action === 'resume') void refresh().catch(() => {});
    return status();
  }

  const timer = setInterval(() => void refresh().catch(() => {}), 60_000);
  timer.unref();
  return {
    change, status, refresh,
    sources: () => topics().filter(({ enabled }) => enabled).map(({ id, query }) => ({
      id, title: `Bluesky search · ${query}`, type: 'social', everyMs: DISCOVERY_INTERVAL,
    })),
    async stop() {
      clearInterval(timer);
      abort.abort();
      await Promise.allSettled([running, changes]);
    },
  };
}
