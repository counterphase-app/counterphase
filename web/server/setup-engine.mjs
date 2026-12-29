/**
 * First use. An agent can only suggest what to start with. The person looks at it, changes it and starts, on the page.
 *
 * The suggestion waits in config.json. Nothing in it is followed, and no AI is used, before the person starts.
 */
import { DEFAULT_MODEL } from './ai-choice.mjs';
import { detectAi } from './ai-detect.mjs';
import { loadCatalogue, matchTopics } from './catalogue.mjs';
import { createConfigFile, MAX_FEEDS } from './config.mjs';
import { CounterphaseError } from './errors.mjs';
import { moduleForFeed } from './item-modules.mjs';
import { wallProblem } from './modules/ai/guarded-program.mjs';
import { resolveSource } from './modules/sources/resolve.mjs';
import { safeFetch } from './safe-fetch.mjs';
import { assertNoSecrets, urlCarriesSecret } from './secrets-guard.mjs';
import { readUse } from './setup-parts.mjs';
import { feedKey } from '../src/shared/linkKey.js';
import { cleanLine } from './text.mjs';

/** Both run behind a wall of the system. Antigravity may not be used by another program. */
const USABLE_CLIS = ['claude', 'codex'];
const MAX_TOPICS = 20;
const MAX_ADDRESSES = 20;
const MAX_TOPIC_LENGTH = 60;
const SAYS_NOTHING = new Set(['a', 'about', 'and', 'from', 'i', 'in', 'like', 'love', 'news', 'of', 'on', 'some', 'the', 'to']);
const FIELDS = ['use', 'topics', 'feeds', 'ai', 'workScope'];
const WORK_SCOPES = { 'new_chats': 'new_chats', 'in new chats': 'new_chats', yes: 'new_chats', 'when_asked': 'when_asked', 'only when i ask': 'when_asked', off: 'off', 'turn off': 'off', no: 'off' };
/** Only the person decides about these, and only on the page. */
const PERSONAL = /mail|calendar|contact|account|reminder|privac|password|permission|agent/i;

const invalid = (message, code = 'invalid_input', details) => new CounterphaseError(message, code, details);
const unique = (list) => [...new Set(list)];
/** A site, a channel, a podcast or a public account, by address. `account` is how to add it later. */
async function findSource(address) {
  const { feed, account } = await resolveSource(address, { fetchFn: safeFetch });
  return feed ? { url: feed.url, title: feed.title, module: feed.module } : { url: account.id, title: account.title, module: 'social', account: address };
}
/** Without a scheme, and not the name of a public account. */
const withScheme = (address) => (/^([a-z][a-z0-9+.-]*:|@)/i.test(address) ? address : `https://${address}`);
const uniqueFeeds = (feeds) => [...new Map(feeds.map((feed) => [feedKey(feed.url), feed])).values()];

/**
 * @param {{
 *   dataDir: string,
 *   detect?: typeof detectAi,
 *   findFeedFn?: (address: string) => Promise<{ url: string, title: string, kind?: string, module?: string, account?: string }>,
 *   loadCatalogueFn?: typeof loadCatalogue,
 *   platform?: NodeJS.Platform,
 *   findWallProblem?: typeof wallProblem,
 * }} options
 */
export function createSetupEngine({ dataDir, detect = detectAi, findFeedFn = findSource, loadCatalogueFn = loadCatalogue, platform = process.platform, findWallProblem = wallProblem }) {
  const configFile = createConfigFile(dataDir);

  /** Every AI here that Counterphase can use, the program that asks first. */
  async function listAi() {
    const { clis, local } = await detect();
    const usable = clis.filter(({ id }) => USABLE_CLIS.includes(id));
    const programs = usable.length && !(await findWallProblem(platform)) ? usable : [];
    return [
      ...programs.sort((a, b) => Number(b.isHost) - Number(a.isHost)).map(({ id, label, hostModel }) => ({ label, choice: { type: 'cli', cli: id, model: DEFAULT_MODEL, ...(hostModel ? { hostModel } : {}) } })),
      ...local.flatMap((server) => server.models.map((model) => ({ label: `${model} in ${server.label}`, choice: { type: 'local', server: server.id, model } }))),
    ];
  }

  /** The program that asks is the one that the person already works with. So it is chosen for them, until they choose another one. */
  async function aiOfTheAgent() {
    const { clis } = await detect();
    const host = clis.find(({ isHost }) => isHost);
    return host && (await listAi()).find(({ choice }) => choice.type === 'cli' && choice.cli === host.id);
  }

  /** What an agent has to know, short enough for a small model. */
  async function status() {
    const [config, catalogue, found] = await Promise.all([configFile.read(), loadCatalogueFn(), listAi()]);
    if (hasStarted(config)) return ready();
    if (config.proposal) return waiting(config.proposal);
    return {
      ok: true,
      state: 'new',
      next: 'Ask the person what they want in Counterphase, and what they like to read, watch or listen to. Then run this command again with everything at once, one thing on each line of standard input: first a line such as "use: mail, calendar, feed, tasks", then each topic, web address or public account.',
      readyMadeTopics: catalogue.topics.map(({ label }) => label),
      ai: found.map(({ label }) => label),
      ...(found.length ? {} : { aiMissing: 'Counterphase needs an AI. The page shows the person how to add one.' }),
    };
  }

  const ready = () => ({
    ok: true,
    state: 'ready',
    next: 'Counterphase is already set up. To open it, run the same command with open instead of suggest. Suggest more sources with the tool suggest_sources.',
  });

  const waiting = ({ use, topics, feeds, ai, workScope }) => ({
    ok: true,
    state: 'suggested',
    suggestion: { ...(use ? { use: Object.keys(use).filter((name) => use[name]) } : {}), topics, feeds: feeds.map(({ title, url }) => `${title} (${url})`), ...(ai ? { ai: ai.label } : {}), ...(workScope ? { workScope } : {}) },
    next: 'Nothing is followed yet. The person looks at your suggestion in the browser and starts it there. To open the page again, run the same command with open instead of suggest.',
  });

  /**
   * Keep what the agent suggests, until the person starts. A second suggestion adds to the first.
   * @param {unknown} request
   */
  async function suggest(request) {
    const { use, topics, addresses, ai, workScope } = await readSuggestion(request);
    if (hasStarted(await configFile.read())) throw invalid('Counterphase is already set up, so nothing was changed. Suggest sources with the tool suggest_sources. Everything else is for the person, in Settings.', 'already_set_up');
    const catalogue = await loadCatalogueFn();
    const known = matchEach(catalogue, topics);
    const { feeds, failed } = await findAll(addresses);
    // Finding the feeds takes a while. The person may have started in the meantime.
    const config = await configFile.read();
    if (hasStarted(config)) return ready();
    const before = config.proposal || { topics: [], feeds: [] };
    const chosenAi = ai || before.ai || (await aiOfTheAgent());
    const wanted = use || before.use;
    const scope = workScope || before.workScope;
    const proposal = {
      ...(wanted ? { use: wanted } : {}),
      topics: unique([...before.topics, ...known.flatMap(({ keep }) => keep)]).slice(0, MAX_TOPICS),
      feeds: uniqueFeeds([...before.feeds, ...feeds]).slice(0, MAX_ADDRESSES),
      ...(chosenAi ? { ai: chosenAi } : {}),
      ...(scope ? { workScope: scope } : {}),
      at: Date.now(),
    };
    // Nothing new is no news for the person.
    const says = (one) => JSON.stringify([one.use, one.topics, one.feeds, one.ai, one.workScope]);
    if (says(proposal) !== says(before)) await configFile.write({ ...config, proposal });
    const without = known.filter(({ isReadyMade }) => !isReadyMade).map(({ topic }) => topic);
    return {
      ...waiting(proposal),
      ...(failed.length ? { notFound: failed } : {}),
      ...(without.length ? { topicsWithoutSources: without } : {}),
    };
  }

  async function readSuggestion(request) {
    assertNoSecrets(request, 'A key is entered by the person, in Settings.');
    if (!request || typeof request !== 'object' || Array.isArray(request)) throw invalid('Give one topic or web address on each line.');
    for (const name of Object.keys(request).filter((field) => !FIELDS.includes(field))) {
      if (PERSONAL.test(name)) throw invalid('Nothing was saved. Mail, calendars, contacts, accounts and what an agent may read are for the person alone, in Counterphase itself. Send only what they want in it, topics and web addresses.', 'only_the_person');
      throw invalid(`Nothing was saved, because of "${cleanLine(name, 40)}". Send only a line with "use:", topics and web addresses, one on each line.`);
    }
    const { use, topics = [], feeds = [], ai, workScope } = request;
    const isList = (value, max, length) => Array.isArray(value) && value.length <= max && value.every((entry) => typeof entry === 'string' && entry.trim() && entry.length <= length);
    if (!isList(topics, MAX_TOPICS, 200)) throw invalid(`Give up to ${MAX_TOPICS} topics of a few words each.`);
    if (!isList(feeds, MAX_ADDRESSES, 2000)) throw invalid(`Give up to ${MAX_ADDRESSES} web addresses.`);
    const wanted = use === undefined ? undefined : readUse(use);
    const scope = workScope === undefined ? undefined : readWorkScope(workScope);
    if (!topics.length && !feeds.length && !wanted && !scope) throw invalid('Give at least one topic or address.');
    const addresses = unique(feeds.map((feed) => feed.trim()));
    if (addresses.some((address) => !/^@/.test(address) && urlCarriesSecret(withScheme(address)))) {
      throw invalid('Refused: an address contains a private key or password. Only public sources are supported.', 'secret_refused');
    }
    return { use: wanted, topics: unique(topics.map((topic) => cleanLine(topic, MAX_TOPIC_LENGTH))), addresses, ai: ai === undefined ? undefined : await readAi(ai), workScope: scope };
  }

  function readWorkScope(value) {
    const normalized = typeof value === 'string' ? WORK_SCOPES[value.trim().toLowerCase()] : undefined;
    if (normalized) return normalized;
    throw invalid('Work scope must be one of: new_chats, when_asked, off.');
  }

  async function readAi(label) {
    const found = await listAi();
    const one = typeof label === 'string' && found.find((entry) => entry.label.toLowerCase() === label.trim().toLowerCase());
    if (one) return one;
    throw invalid(found.length ? `The AI must be one of: ${found.map((entry) => entry.label).join(', ')}. Leave it out to let the person choose.` : 'No AI that Counterphase can use was found here. Leave it out. The page shows the person how to add one.', 'not_detected');
  }

  async function findAll(addresses) {
    const checks = await Promise.allSettled(addresses.map((address) => findFeedFn(address)));
    const feeds = [];
    const failed = [];
    checks.forEach(({ status: outcome, value, reason }, index) => {
      if (outcome === 'fulfilled') feeds.push({ url: value.url, title: cleanLine(value.title, 200), module: value.module || moduleForFeed(value.url, value.kind), ...(value.account ? { account: value.account } : {}) });
      else failed.push({ address: addresses[index], reason: reason instanceof CounterphaseError ? reason.message : 'The site could not be read.' });
    });
    return { feeds: uniqueFeeds(feeds), failed };
  }

  /**
   * The person starts with these. Only the page calls this.
   * @param {{ topics: string[], feeds: import('./config.mjs').FeedConfig[], gone?: string[], isSkipped?: boolean, isWithoutAi?: boolean }} chosen   `gone` started before in
   *   the same setup, and the person went back and took it out
   */
  async function begin({ topics, feeds, gone = [], isSkipped = false, isWithoutAi = false }) {
    const { proposal: _answered, isSettingUp: _over, ...config } = await configFile.read();
    const all = new Map([...config.feeds.filter(({ url }) => !gone.includes(url)), ...feeds].map((feed) => [feed.url, feed]));
    if (all.size > MAX_FEEDS) throw invalid(`Up to ${MAX_FEEDS} sources are supported.`, 'too_many_feeds');
    const kept = unique(topics.map((topic) => cleanLine(topic, MAX_TOPIC_LENGTH)).filter(Boolean));
    // "later" is what versions before this one expect.
    await configFile.write({ ...config, ...(isWithoutAi ? { ai: null } : {}), interests: { status: isSkipped && !kept.length ? 'skipped' : 'chosen', topics: kept }, accounts: 'later', feeds: [...all.values()] });
  }

  /** While it is open no AI works. @param {boolean} isOpen */
  async function setOpen(isOpen) {
    const { isSettingUp: _before, ...config } = await configFile.read();
    await configFile.write({ ...config, ...(isOpen ? { isSettingUp: true } : {}) });
  }

  return { status, suggest, setOpen, begin, listAi, read: () => configFile.read(), catalogue: loadCatalogueFn };
}

/** Whether the person ever chose what to start with. Versions before this one only kept the sources. */
export const hasStarted = (config) => config.interests !== null || config.feeds.length > 0;

/**
 * What to keep for every topic: the ready-made ones that fit, and the person's own words when those say more than that,
 * as in "railway maps from history". The AI chooses by them.
 * @returns {{ topic: string, keep: string[], isReadyMade: boolean }[]}
 */
export const matchEach = (catalogue, topics) => topics.map((typed) => {
  const topic = typed.charAt(0).toUpperCase() + typed.slice(1);
  const labels = matchTopics(catalogue, [topic]).topics.map(({ label }) => label);
  const saysMore = labels.length === 1 && topic.toLowerCase().split(/\s+/).filter((word) => !SAYS_NOTHING.has(word)).length > 2 && topic.toLowerCase() !== labels[0].toLowerCase();
  const isReadyMade = labels.length > 0 && !saysMore;
  return { topic, keep: isReadyMade ? labels : [...labels, topic], isReadyMade };
});
