/**
 * Dictation and transcripts of episodes. Sound becomes words on this computer, with a model that is fetched once. No sound
 * is sent anywhere (the text of an episode's transcript goes to the AI feature for its summary), and only the person's own page can use it: not an agent, and not the AI. Dictation writes nothing. A
 * transcript of an episode is made when the person asks, see episodes.mjs.
 */
import { EVENTS } from '../../contract.mjs';
import { CounterphaseError } from '../../errors.mjs';
import { summariseFromTranscript } from '../ai/from-transcript.mjs';
import { whyNotTranscribed } from '../sources/made-transcripts.mjs';
import { createEngine } from './engine.mjs';
import { findDecoder } from './decode.mjs';
import { createEpisodeJobs } from './episodes.mjs';
import { createHearing } from './hearing.mjs';
import { openModel } from './model.mjs';
import { openAutoShows } from './shows.mjs';
import { acceptPolish } from './tidy.mjs';

const POLISH_TIMEOUT_MS = 1500;
const POLISH_SYSTEM = [
  'You clean up dictated speech.',
  'Only remove remaining hesitation words, fix grammar or broken sentence starts, and fix punctuation.',
  'Never add new information, never answer questions, and never change names, numbers, dates, addresses, emails, links or quotes.',
  'Return only the cleaned text, with no explanation and no extra quotes.',
].join(' ');

/**
 * @param {{ model?: Partial<Parameters<typeof openModel>[0]>, engine?: Partial<Parameters<typeof createEngine>[0]> & { words?: any }, forgetAfterMs?: number, polishTimeoutMs?: number,
 *   episodes?: Partial<Parameters<typeof createEpisodeJobs>[0]>, summaryEveryMs?: number }} [options]   For tests
 * @returns {import('../../contract.mjs').ServerModule}
 */
export const createSpeechModule = (options = {}) => ({ id: 'speech', start: (ctx) => start(ctx, options) });
export default createSpeechModule();

async function start(ctx, options) {
  /** @type {Awaited<ReturnType<typeof openAutoShows>> | null} */
  let auto = null;
  // When the model has arrived, what waits for it can start.
  const modelChanged = () => {
    ctx.store.touch();
    void auto?.pump();
  };
  const model = await openModel({ dataDir: ctx.dataDir, onChange: modelChanged, ...options.model });
  const engine = options.engine?.words ? /** @type {ReturnType<typeof createEngine>} */ (options.engine) : createEngine({ dir: model.dir, ...options.engine });
  const hearing = createHearing({ engine, forgetAfterMs: options.forgetAfterMs });
  const polishTimeoutMs = options.polishTimeoutMs ?? POLISH_TIMEOUT_MS;

  /** Fast AI repair: only for local models or API keys (CLIs take seconds to start), and never blocking. */
  async function polish({ text, allowAi }) {
    const clean = typeof text === 'string' ? text.trim() : '';
    if (!allowAi || !clean) return { text: clean, changed: false };
    const config = await ctx.readConfig().catch(() => null);
    const choice = config?.aiFor?.speech || config?.ai;
    // Claude Code and Codex take seconds to start a fresh process; leave them out for instant dictation repair.
    if (choice?.type !== 'local' && choice?.type !== 'api') return { text: clean, changed: false };
    try {
      const answer = await ctx.askAi('speech', {
        ids: [],
        systemPrompt: POLISH_SYSTEM,
        prompt: clean,
        signal: AbortSignal.timeout(polishTimeoutMs),
      }, { isAsked: true });
      const accepted = acceptPolish(clean, answer?.text);
      return accepted ? { text: accepted, changed: true } : { text: clean, changed: false };
    } catch {
      return { text: clean, changed: false };
    }
  }

  let isStopped = false;
  const episodes = createEpisodeJobs({
    dataDir: ctx.dataDir, engine, isDictating: hearing.isOpen, onChange: ctx.store.touch,
    summarise: (id, { isAuto }) => summariseFromTranscript(ctx.request, id, { isAuto, isStopped: () => isStopped, every: options.summaryEveryMs }),
    keep: (id, url, cues) => ctx.keepMadeTranscript(id, url, cues),
    onAutoSound: (seconds) => auto?.spend(seconds), onAutoEnded: (id) => auto?.ended(id), onIdle: () => void auto?.pump(),
    ...options.episodes,
  });
  await episodes.clean().catch(() => {});

  const isPublic = (feed) => ctx.store.privacy.isSourceOpen(feed);
  auto = await openAutoShows({
    settings: ctx.settings, jobs: episodes, isModelReady: model.isReady, decoder: options.episodes?.decoder || findDecoder, isPublic,
    isSeen: (feed) => ctx.doors.person.seesSource(feed),
    getItem: (id) => ctx.doors.person.getItem(id),
    async podcast(feed) {
      const { sources = [] } = await ctx.request('GET', '/api/sources/list', undefined, 'person');
      const source = sources.find(({ id, type }) => id === feed && type === 'podcast');
      // As the list has them, items do not say which feed they are of. Asked for one by one, they do.
      return source && { title: source.title, items: ctx.doors.person.listItems(await ctx.getFeeds()).map(({ id }) => ctx.doors.person.getItem(id)).filter((item) => item?.kind === 'podcast' && item.feedUrl === feed) };
    },
    mayTranscribe: (item) => !whyNotTranscribed(item, ctx.store.privacy.isPrivate(item.id)) && !ctx.transcriptOf?.(item.id),
    onChange: ctx.store.touch,
  });
  const arrived = ({ ids }) => auto.arrived(ids);
  const madePrivate = ({ ids }) => {
    auto.forget(ids);
    for (const id of ids) episodes.cancelAuto(id);
  };
  const removed = ({ sourceId }) => auto.off(sourceId);
  const choicesChanged = () => auto.checkPrivate();
  const listeners = [[EVENTS.itemsAdded, arrived], [EVENTS.madePrivate, madePrivate], [EVENTS.sourceRemoved, removed], [EVENTS.choicesChanged, choicesChanged]];
  for (const [name, listen] of listeners) ctx.store.events.on(name, listen);

  const standing = () => ({ ...model.describe(), auto: auto.view(), ...(episodes.view() ? { job: episodes.view() } : {}) });
  const describe = () => ({ ok: true, ...standing() });
  const route = (method, name, work) => ({
    method, path: `/api/speech/${name}`, door: /** @type {const} */ ('person'),
    handle: async ({ body, door }) => ({ body: { ok: true, ...(await work(body || {}, door)) } }),
  });
  async function remove() {
    if (hearing.isOpen()) throw new CounterphaseError('Someone is dictating. Try again in a moment.', 'conflict');
    if (episodes.isRunning()) throw new CounterphaseError('An episode is being transcribed. Cancel that first.', 'conflict');
    await engine.stop();
    await model.remove();
  }

  /** The person pressed "Transcribe on this computer" on an episode. Another feature can't do this for them. */
  async function transcribeEpisode({ id }, door) {
    const item = typeof id === 'string' ? door.getItem(id) : null;
    const why = whyNotTranscribed(item, item && ctx.store.privacy.isPrivate(id));
    if (why) throw new CounterphaseError(why, 'conflict');
    if (!model.isReady()) throw new CounterphaseError('The speech model is not on this computer yet.', 'conflict');
    await episodes.start({ id, title: item.title, url: item.media.url, durationSec: item.media.durationSec });
    return describe();
  }

  return {
    routes: [
      route('GET', 'status', describe),
      route('POST', 'fetch', () => {
        model.fetch();
        return describe();
      }),
      route('POST', 'fetch/stop', async () => {
        await model.stop();
        return describe();
      }),
      route('POST', 'remove', async () => {
        await remove();
        return describe();
      }),
      route('POST', 'start', (body) => {
        if (!model.isReady()) throw new CounterphaseError('The speech model is not on this computer yet.', 'conflict');
        return hearing.start(body);
      }),
      route('POST', 'add', hearing.add),
      route('POST', 'finish', hearing.finish),
      route('POST', 'polish', polish),
      route('POST', 'drop', (body) => {
        hearing.drop(body);
        return {};
      }),
      { ...route('POST', 'transcribe', transcribeEpisode), onlyPage: true },
      { ...route('POST', 'shows', async ({ id, on }) => {
        await auto.set(id, on);
        return describe();
      }), onlyPage: true },
      { ...route('POST', 'transcribe/cancel', ({ id }) => {
        episodes.cancel(String(id));
        return describe();
      }), onlyPage: true },
    ],
    /** For Ask and its suggested questions: whether this episode could be transcribed here. */
    canTranscribeItem(id) {
      const item = ctx.doors.agents.getItem(id);
      return model.describe().state !== 'unsupported' && !whyNotTranscribed(item, ctx.store.privacy.isPrivate(id));
    },
    status: (door) => (door.name === 'person' ? standing() : {}),
    caches: () => (model.describe().state === 'unsupported' ? [] : [{ id: 'model', name: 'Speech model', note: 'Dictation and transcripts need it. It is fetched again when you ask.', size: model.size, clear: remove }]),
    async stop() {
      isStopped = true;
      auto.stop();
      for (const [name, listen] of listeners) ctx.store.events.off(name, listen);
      await episodes.stop();
      hearing.stop();
      await model.stop();
      await engine.stop();
    },
  };
}
