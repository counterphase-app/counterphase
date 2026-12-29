/**
 * The setup, for the page: step by step as in the Mac app, or on one screen with what an agent suggested. Only the person can
 * start with it. Nothing is followed and no AI works before that. What they connect themselves on the way counts at once, and
 * does not end the setup.
 */
import { NOT_APPROVED } from '../../agents/current.mjs';
import { CLIS } from '../../ai-detect.mjs';
import { isSubscriptionPausePercent } from '../../../src/shared/subscriptionUsage.js';
import { feedKey } from '../../../src/shared/linkKey.js';
import { STEP_NAMES } from '../../../src/shared/setupSteps.js';
import { MAX_FEEDS } from '../../config.mjs';
import { CounterphaseError } from '../../errors.mjs';
import { moduleOfFeed } from '../../item-modules.mjs';
import { createSetupEngine, hasStarted, matchEach } from '../../setup-engine.mjs';
import { PARTS, makeUse } from '../../setup-parts.mjs';
import { cleanLine } from '../../text.mjs';
import { readOpml } from '../sources/opml.mjs';
import { MAX_ACCOUNTS } from '../sources/library.mjs';
import { resolveSource } from '../sources/resolve.mjs';
import { isUnmeteredChoice, isUsageLevel } from '../ai/usage-level.mjs';
import { discoverSetupSources, firstThreadBrief, isSetupHost, setupHostLabel } from './agent-setup.mjs';
import { createNewest } from './newest.mjs';
import { isAi, isList, isUse, MAX_CHOSEN, newRecord, readPatch, restoreRecord, WORK_SCOPES } from './record.mjs';
import { directionTo } from '../../../src/places/settings/table.js';

const LOOKS_LIKE_ADDRESS = /^https?:\/\/\S+$|^@\S+$|^[\w.-]+@[\w.-]+$|^[\w-]+(\.[\w-]+)+([/?#]\S*)?$/i;

const invalid = (message = 'That request is not valid.') => new CounterphaseError(message, 'invalid_request');
const conflict = (message) => new CounterphaseError(message, 'conflict');

/** @param {Partial<Parameters<typeof createSetupEngine>[0]>} [options]  For tests @returns {import('../../contract.mjs').ServerModule} */
export const createStartModule = (options = {}, { webOnly = false } = {}) => ({ id: 'start', start: (ctx) => start(ctx, options, webOnly) });
export default createStartModule();
// Web setup keeps the guided flow and never grants an opener access.
export const webStart = createStartModule({}, { webOnly: true });

/** @param {import('../../contract.mjs').ModuleContext} ctx */
async function start(ctx, options, webOnly = false) {
  const engine = createSetupEngine({ dataDir: ctx.dataDir, ...options });
  const newest = createNewest(ctx);
  const saved = (await ctx.settings.read()) || {};
  /** What stands on the first Brief, because it was skipped. Versions before this one asked for all of it. */
  let asks = saved.asksAccounts === true ? (Array.isArray(saved.asks) ? saved.asks : ['mail', 'calendar', 'work']) : [];
  /** Who set up Counterphase before there was a record has none, and never gets one by itself. */
  let record = restoreRecord(saved.setup);
  /** What the person looked up or was shown, by address. A later suggestion takes nothing of it away. */
  const shown = new Map((record?.found || []).map((source) => [source.url, source]));
  const isOpen = () => Boolean(record) && !record.isDone;

  // ---- What is kept ----------------------------------------------------------------------------

  let turn = Promise.resolve();
  /** One at a time, so that a double click or a second tab does not start twice. @template T @param {() => Promise<T>} work @returns {Promise<T>} */
  function inTurn(work) {
    const result = turn.then(work);
    turn = result.then(() => {}, () => {});
    return result;
  }

  /** It counts when it is on disk, and then every open page hears of it. */
  async function write({ nextRecord = record, nextAsks = asks }) {
    const counted = nextRecord && { ...nextRecord, seq: (record?.seq || 0) + 1 };
    await ctx.settings.write({ asksAccounts: nextAsks.length > 0, asks: nextAsks, ...(counted ? { setup: counted } : {}) });
    record = counted;
    asks = nextAsks;
    ctx.store.touch();
    ctx.agents?.tell();
  }
  const change = (patch) => write({ nextRecord: { ...record, ...patch } });

  /**
   * Only for someone who never chose anything. After that an account, or what an agent does, does not end it. This is written before
   * the server says that it runs, so that it never meets a command of an agent that writes in the same file.
   */
  let mayBeNew = !record && !hasStarted(await engine.read()) && !ctx.accounts.all().length;
  if (mayBeNew) {
    await engine.setOpen(true);
    void inTurn(async () => {
      const isNew = Boolean((await engine.read()).proposal) || !(await ctx.getFollowed()).length;
      if (isNew) await write({ nextRecord: newRecord() });
      else await engine.setOpen(false);
    }).catch(() => {}).finally(() => { mayBeNew = false; });
  }

  /** Only the agent that brought the person here can be let in with the start, and only the first time. Another one waits for its own yes. */
  const opener = () => (webOnly || !isOpen() || record.isAgain ? undefined : agentsHere().find(({ id }) => id === record.openedBy));
  const unfollow = ctx.agents?.whenOpened((id) => inTurn(async () => {
    if (!webOnly && isOpen() && !record.isAgain && !record.hasBegun && record.openedBy !== id) await change({ openedBy: id, agentConsent: false });
  }));

  /** A suggestion fills in a setup that the person did not touch yet. Otherwise it waits until they ask for it. */
  async function hear({ isAsked = false } = {}) {
    const { proposal } = await engine.read();
    if (!isOpen() || record.hasBegun || !proposal || (webOnly && record.isAgain)) return;
    for (const feed of proposal.feeds) shown.set(feed.url, feed);
    if ((!isAsked && record.isTouched) || proposal.at === record.tookAt) {
      if (proposal.at !== record.heardAt) await change({ heardAt: proposal.at });
      return;
    }
    await change({
      way: webOnly ? 'steps' : 'one', step: 'welcome', isTouched: false, use: proposal.use || makeUse((name) => name !== 'tasks'), chosen: proposal.topics, named: proposal.topics, added: proposal.feeds.map(({ url }) => url), suggested: proposal.feeds.map(({ url }) => url), off: [], starterSets: {},
      found: keep(proposal.feeds.map(({ url }) => url)), ai: /** @type {any} */ (proposal.ai)?.choice || null, tookAt: proposal.at, heardAt: proposal.at,
      ...(proposal.workScope ? { workScope: proposal.workScope, workConsentFromChat: true } : {}),
    });
  }
  const keep = (urls) => urls.map((url) => shown.get(url)).filter(Boolean);

  // ---- For the page ----------------------------------------------------------------------------

  const forPage = ({ url, title, ...feed }) => ({ url, title, module: feed.account ? 'social' : moduleOfFeed({ url, ...feed }), ...(isPerson(feed) ? { isPerson: true } : {}) });
  /** Chosen from the list of people that they follow. One that was named has a name there instead of the whole account. */
  const isPerson = ({ account }) => typeof account === 'object';
  const followed = async () => new Set((await ctx.getFollowed?.()) || []);

  async function state() {
    if (!isOpen()) return { needed: false };
    await hear();
    const [{ proposal }, catalogue, all] = await Promise.all([engine.read(), engine.catalogue(), followed()]);
    const { isAgain, hasBegun, way, step, seq, use, chosen, named, off, ai, sortingAi, assistantAi, usageLevel, experienceLimit, agentConsent, withoutAi, tookAt, started, missed, workScope, workConsentFromChat, priorityText, priorityGoal, jobMode } = record;
    const mine = new Set(started.map(({ url }) => url));
    const agent = opener();
    const needsAgentConsent = agent?.state === 'waiting' && !hasBegun;
    const cli = Object.keys(CLIS).find((id) => CLIS[id].label === agent?.program);
    return {
      needed: true, isAgain, hasBegun, way, step, seq, use, chosen, named, off, missed, workScope, workConsentFromChat, priorityText, priorityGoal, jobMode,
      // Who came from an agent has an AI already.
      ai: ai || (cli ? { type: 'cli', cli } : null),
      sortingAi, assistantAi, usageLevel, experienceLimit, agentConsent: needsAgentConsent && agentConsent === true && record.consentAgent === agent.id, needsAgentConsent, withoutAi,
      subscriptionPausePercent: record.subscriptionPausePercent ?? null,
      openedBy: agent ? { id: agent.id, name: agent.name } : null,
      added: keep(record.added).map(forPage),
      // Those stay. They are no part of what can be taken out here.
      followed: [...all].filter((url) => !mine.has(url)),
      topics: catalogue.topics.map(({ label, feeds }) => ({ label, feeds: feeds.map(forPage) })),
      starters: (catalogue.starter || []).map((id) => catalogue.topics.find((topic) => topic.id === id)).map(({ label, short }) => ({ label, name: short || label })),
      // Which of them the person added, and what only they brought. What a file or an address brought is not theirs to take out.
      starterSets: record.starterSets,
      // Only what an agent really put on the page, and that is still there: the page names it.
      agentSources: record.suggested.filter((url) => record.added.includes(url)),
      hasNewer: (!webOnly || !isAgain) && Boolean(proposal) && !hasBegun && proposal.at !== tookAt,
    };
  }

  async function save({ consentAgent, ...patch }) {
    if (!isOpen()) throw conflict('Counterphase is already set up.');
    if (Array.isArray(patch?.added)) for (const feed of (await engine.catalogue()).topics.flatMap(({ feeds }) => feeds)) if (patch.added.includes(feed.url) && !shown.has(feed.url)) shown.set(feed.url, feed);
    if (patch.agentConsent === true) {
      const agent = opener();
      if (agent?.state !== 'waiting' || agent.id !== consentAgent || record.hasBegun) {
        throw conflict('Agent access changed. Reload setup to review access.');
      }
    }
    const given = readPatch(record, patch, (url) => shown.has(url));
    // Mail and calendar can be connected from Screen 2 ("What do you follow?"), so switch their modules on there.
    if (given.step === 'sources' || (record.step === 'sources' && given.use)) await switchModules({ ...record.use, ...given.use }, (name, on) => on && ['mail', 'calendar'].includes(name));
    await change({ ...given, ...(given.step && record.hasBegun ? { reopenedStep: true } : {}), ...(given.agentConsent === true ? { consentAgent } : {}), ...(given.added ? { found: keep(given.added) } : {}), isTouched: true });
    return { seq: record.seq };
  }

  /** One thing that the person typed: a topic, or the address of a site, channel, podcast or public account. */
  async function find({ text }) {
    const typed = cleanLine(typeof text === 'string' ? text : '', 2000);
    if (!typed) throw invalid('Type a topic or a web address.');
    if (!LOOKS_LIKE_ADDRESS.test(typed)) {
      const [{ keep: topics }] = matchEach(await engine.catalogue(), [cleanLine(typed, 60)]);
      return { topics };
    }
    const { feed, account } = await resolveSource(typed, ctx);
    const source = feed ? { url: feed.url, title: feed.title, module: feed.module } : { url: account.id, title: account.title, module: 'social', account: typed };
    shown.set(source.url, source);
    return { source: forPage(source) };
  }

  /** The list of a feed reader, to choose from. Nothing is contacted, and nothing followed, before the person starts. */
  async function importList({ text }) {
    const { feeds, refused } = readOpml(text);
    const all = await followed();
    const known = new Set([...all].map(feedKey));
    // One that is on the page already, also from a starter set, keeps the address that it has there.
    const here = new Map((record?.added || []).map((url) => [feedKey(url), url]));
    const fresh = feeds.filter(({ url }) => !known.has(feedKey(url))).map((feed) => ({ ...feed, url: here.get(feedKey(feed.url)) ?? feed.url }));
    const offer = fresh.slice(0, Math.max(0, MAX_FEEDS - all.size));
    // The names in the person's own file count, also over those of a starter set. What they brought before keeps its name.
    const fromSets = new Set(Object.values(record?.starterSets || {}).flat());
    const isTheirs = (url) => shown.has(url) && record?.added.includes(url) && !fromSets.has(url);
    for (const feed of offer) if (!isTheirs(feed.url)) shown.set(feed.url, feed);
    return { sources: offer.map(({ url }) => forPage(shown.get(url))), known: feeds.length - fresh.length, refused, left: fresh.length - offer.length, max: MAX_FEEDS };
  }

  /** People that the person ticked after they signed in. Nothing is followed yet. */
  async function choosePeople({ id, ids }) {
    if (typeof id !== 'string' || !isList(ids, MAX_ACCOUNTS)) throw invalid(`Up to ${MAX_ACCOUNTS} people are supported.`);
    const { people } = await asPerson('GET', `/api/sources/people?${new URLSearchParams({ id })}`);
    const wanted = new Set(ids);
    const chosen = people.filter((one) => wanted.has(one.id)).map((account) => ({ url: account.id, title: account.title, module: 'social', account }));
    for (const source of chosen) shown.set(source.url, source);
    return { sources: chosen.map(forPage) };
  }

  /** Every feed that the page can offer, by address. */
  async function offered() {
    const [{ proposal }, catalogue] = await Promise.all([engine.read(), engine.catalogue()]);
    const known = catalogue.topics.flatMap(({ label, feeds }) => feeds.map((feed) => ({ ...feed, topic: label })));
    const all = new Map(known.map((feed) => [feed.url, feed]));
    // A name from the person's own file, or from an agent, stands over the one in the catalogue.
    for (const feed of [...(proposal?.feeds || []), ...(record?.started || []), ...shown.values()]) all.set(feed.url, { ...all.get(feed.url), ...feed });
    return all;
  }

  async function look({ feeds }) {
    if (!isList(feeds, MAX_CHOSEN)) throw invalid();
    const known = await offered();
    return { newest: await newest.of(feeds.filter((url) => known.has(url) && !known.get(url).account)) };
  }

  // ---- The start -------------------------------------------------------------------------------

  const asPerson = (method, path, body) => ctx.request(method, path, body, 'person');

  /**
   * The topics chosen here are also "Your topics" in Settings, where the person can change them. Sorting reads both; without
   * this Settings said there were none (Test 6 walkthrough). Up to six, as Settings allows; what was there stays first.
   * @param {string[]} topics
   */
  async function keepAsYourTopics(topics) {
    if (!topics.length) return;
    const had = (await asPerson('GET', '/api/layout/state').catch(() => null))?.layout?.interests;
    if (!Array.isArray(had)) return;
    const next = [...had];
    for (const topic of topics) if (!next.some((one) => one.toLowerCase() === String(topic).toLowerCase())) next.push(String(topic));
    if (next.length === had.length) return;
    await asPerson('POST', '/api/layout/change', { interests: next.slice(0, 6) }).catch(() => {});
  }

  /** @param {import('../../setup-parts.mjs').Use} use @param {(name: string, on: boolean) => boolean} [isMeant] */
  async function switchModules(use, isMeant = () => true) {
    const { modules } = await asPerson('GET', '/api/choices/modules');
    const wanted = new Map(Object.entries(PARTS).filter(([name, id]) => id && isMeant(name, use[name])).map(([name, id]) => [id, use[name]]));
    const next = modules.map(({ ready: _ready, ...one }) => ({ ...one, on: wanted.get(one.id) ?? one.on }));
    if (next.some(({ on }, at) => on !== modules[at].on)) await asPerson('POST', '/api/choices/modules', { modules: next });
  }

  const workStatus = async () => (await ctx.moduleStatus?.(ctx.doors.person))?.work;
  const hasWork = async () => Boolean(await workStatus());
  const workIsOn = async () => Boolean((await workStatus())?.isOn);
  const agentsHere = () => (ctx.agents?.list() || []).filter(({ state: at, isMuted }) => (!isMuted && (at === 'approved' || at === 'waiting')));

  /** What the person sees on the page at that moment is what starts. They can go back and do it again: only what this setup started can then be taken out. */
  async function begin({ topics = [], feeds = [], ai, sortingAi, assistantAi, jobMode, usageLevel, automaticLimit, experienceLimit, subscriptionPausePercent = record?.subscriptionPausePercent, use = record?.use, agent = '', workScope = record?.workScope }) {
    if (!isOpen() || (record.hasBegun && !record.reopenedStep)) throw conflict('Counterphase is already set up.');
    if (jobMode !== undefined && !['recommended', 'custom'].includes(jobMode)) throw invalid();
    if (!isList(topics, MAX_CHOSEN) || !isList(feeds, MAX_FEEDS + MAX_ACCOUNTS) || ai === undefined || !isAi(ai) || (sortingAi !== undefined && !isAi(sortingAi)) || (assistantAi !== undefined && !isAi(assistantAi)) || (experienceLimit !== undefined && ![null, 0, 8, 24, 48, 72].includes(experienceLimit)) || (automaticLimit !== undefined && ![0, 8, 24, 72, 144, 200].includes(automaticLimit)) || !isUse(use) || typeof agent !== 'string' || (workScope !== undefined && !WORK_SCOPES.includes(workScope))) throw invalid();
    if (usageLevel !== undefined && !isUsageLevel(usageLevel)) throw invalid();
    if (subscriptionPausePercent !== undefined && !isSubscriptionPausePercent(subscriptionPausePercent)) throw invalid();
    const openingAgent = opener();
    if (agent && openingAgent?.id !== agent) throw conflict(`That agent did not open this page. You can let it in under ${directionTo('privacy.connected')}.`);
    const setsPermissions = !record.isAgain && !record.hasBegun;
    if (agent && (!setsPermissions || record.agentConsent !== true || record.consentAgent !== agent)) throw conflict('Allow access to shared items and the Counterphase page first.');
    const effectiveScope = use.tasks ? workScope : 'off';
    const wantsWork = setsPermissions && effectiveScope !== 'off';
    if (wantsWork && record.openedBy && (!openingAgent || (openingAgent.state === 'waiting' && !agent))) {
      throw conflict('Allow the agent access to shared items and the Counterphase page, or turn off task updates.');
    }
    const [known, all, config] = await Promise.all([offered(), followed(), engine.read()]);
    const chosen = feeds.map((url) => known.get(url));
    if (!chosen.every(Boolean)) throw invalid('One of those sources is no longer known. Reload the page and choose again.');
    const gone = record.started.filter(({ url }) => !feeds.includes(url));
    // What stays followed, and then each feed once.
    const here = new Set([...all].filter((url) => !gone.some((one) => one.url === url)).map(feedKey));
    const fresh = chosen.filter(({ url }) => !here.has(feedKey(url)) && here.add(feedKey(url)));
    const isSocial = (url) => url.startsWith('social:');
    for (const [most, isMeant, name] of /** @type {const} */ ([[MAX_FEEDS, (url) => !isSocial(url), 'sources'], [MAX_ACCOUNTS, isSocial, 'people']])) {
      if ([...all].filter(isMeant).length - gone.filter(({ url }) => isMeant(url)).length + fresh.filter(({ url }) => isMeant(url)).length > most) throw conflict(`Up to ${most} ${name} are supported. Take some out first.`);
    }
    // A new profile whose roles all run on a subscription CLI or this computer starts with Unlimited; with a paid key or
    // Jev it starts with High. The plan-share pause, the provider's limits and a paid key's money budget stay the guards.
    const roles = [ai, sortingAi, assistantAi].filter(Boolean);
    const unmetered = roles.length > 0 && roles.every(isUnmeteredChoice);
    const localDefault = usageLevel?.preset === 'unlimited' || (usageLevel === undefined
      && automaticLimit === undefined && !record.isAgain && unmetered);
    const level = localDefault ? { preset: 'unlimited' } : usageLevel
      ?? (!record.isAgain && automaticLimit === undefined ? { preset: 'high' } : undefined);
    const localOnly = localDefault && roles.every((choice) => choice.type === 'local');
    // First what can be refused, so that nothing is half done.
    if (ai) await asPerson('POST', '/api/ai/choices', { use: 'setup', roles: { intelligence: ai, sorting: sortingAi, assistant: assistantAi, jobMode, localOnlySetup: localOnly && !record.isAgain } });
    if (ai && (level !== undefined || experienceLimit !== undefined || (!record.isAgain && automaticLimit !== undefined))) {
      await asPerson('POST', '/api/ai/settings', {
        ...(level !== undefined ? { usageLevel: level, ...(localDefault ? { localUnlimitedDefault: true } : {}) } : !record.isAgain && automaticLimit !== undefined ? { agentSortingBudget: automaticLimit } : {}),
        ...(experienceLimit !== undefined ? { experienceLimit } : {}),
      });
    }
    if (ai && [ai, sortingAi, assistantAi].some((choice) => choice?.type === 'cli') && subscriptionPausePercent !== undefined) {
      await asPerson('POST', '/api/ai/settings', { subscriptionPausePercent });
    }
    await switchModules(use);
    await engine.begin({
      topics, gone: gone.map(({ url }) => url), feeds: fresh.filter(({ account }) => !account).map(({ account: _account, ...feed }) => feed), isSkipped: !feeds.length, isWithoutAi: !ai && !record.isAgain,
    });
    await keepAsYourTopics(topics);
    // The AI looks at its settings only when there is something to read. Without a source it would not know that the setup is over.
    await ctx.request('GET', '/api/ai/status', undefined, 'person');
    const missed = [];
    for (const { url, account } of gone) await (account ? asPerson('POST', '/api/sources/remove', { id: url }) : ctx.store.removeSource(url, { keepSaved: false, keepOwn: true, fromBackups: false, followed: all.keys() })).catch(() => {});
    // An account, or a feed that the person once took out under Sources.
    const wasRemoved = new Set(config.feeds.map(({ url }) => url).filter((url) => !all.has(url)));
    const people = fresh.filter(isPerson);
    if (people.length) await asPerson('POST', '/api/sources/follow', { accounts: people.map(({ account }) => account) }).catch(() => missed.push(`${people.length} people`));
    for (const { url, account, title } of fresh.filter((one) => !isPerson(one) && (one.account || wasRemoved.has(one.url)))) {
      await asPerson('POST', '/api/sources/add', { address: account || url }).catch(() => missed.push(title));
    }
    // Only a new approval can grant page access here. Settings owns changes to existing permissions.
    if (agent && openingAgent.state === 'waiting') await ctx.agents.approveFromSetup(agent);
    if (wantsWork && await hasWork()) {
      await asPerson('POST', '/api/work/settings', { isOn: true, scope: effectiveScope });
    }
    const kept = chosen.filter((one) => !missed.includes(isPerson(one) ? `${people.length} people` : one.title));
    await change({
      hasBegun: true, reopenedStep: false, isTouched: true, subscriptionPausePercent, usageLevel, experienceLimit, use, chosen: topics, ai, sortingAi: sortingAi ?? null, assistantAi: assistantAi ?? null, topics, missed, workScope: effectiveScope, withoutAi: !ai, started: kept.filter(({ url }) => fresh.some((one) => one.url === url) || record.started.some((one) => one.url === url)),
      agentConsent: false, step: 'sources',
    });
    return { started: kept.length, missed };
  }

  /** The Brief asks once for what was skipped, and not for what was done or switched off. */
  async function finish() {
    if (!isOpen()) return {};
    if (!record.hasBegun && !record.isAgain) throw conflict('Choose your AI first, or leave that for later.');
    const has = (type) => ctx.accounts.list(type).length > 0;
    const { use, isAgain } = record;
    const skipped = [use.mail && !has('mail') && 'mail', use.calendar && !has('calendar') && 'calendar'].filter((one) => typeof one === 'string');
    await write({ nextRecord: { ...newRecord(), isDone: true, agentFlow: record.agentFlow }, nextAsks: isAgain ? asks : skipped });
    if (!isAgain) await asPerson('POST', '/api/brief/greeting', { first: true }).catch(() => {});
    return {};
  }

  /** From Settings. It begins with what is there now, and closing it changes nothing. */
  async function again() {
    if (isOpen()) return {};
    const [config, work] = await Promise.all([engine.read(), workStatus()]);
    const isOn = Boolean(work?.isOn);
    const workScope = work?.scope || (isOn ? 'new_chats' : 'off');
    const topics = config.interests?.topics || [];
    await write({
      nextRecord: newRecord({
        isAgain: true, isTouched: true, withoutAi: !config.ai?.type || ['none', 'skipped'].includes(config.ai.type), workScope, workConsentFromChat: false, use: makeUse((name) => (name === 'tasks' ? ctx.store.choices.isOn('progress') || isOn : ctx.store.choices.isOn(PARTS[name]))), chosen: topics, named: topics, ai: config.ai?.type && !['none', 'skipped'].includes(config.ai.type) ? config.ai : null, sortingAi: config.aiFor?.sorting || null, assistantAi: config.aiFor?.ask || null,
      }),
    });
    return {};
  }

  /**
   * How far the setup is, for the agent that helps with it. Until the person approved it, it hears only which step comes next:
   * not what they have, connected or get. When the setup is over there is nothing left to say before approval.
   * @param {unknown} agent   Null until the person approved it
   */
  async function agentState(agent) {
    if (!agent && !isOpen()) throw new CounterphaseError(NOT_APPROVED, 'agent_not_approved');
    if (!isOpen()) {
      if (!record?.agentFlow) return { state: 'existing' };
      const status = (await ctx.moduleStatus?.(ctx.doors.agents))?.ai;
      const brief = firstThreadBrief(ctx.doors.agents, status?.frontPage);
      return { state: brief ? 'first_brief' : 'waiting_for_items', waiting: asks, ...(brief ? { brief } : {}) };
    }
    if (record.agentFlow) {
      const sorting = agent && record.hasBegun ? (await ctx.moduleStatus?.(ctx.doors.agents))?.ai : null;
      return {
        state: record.hasBegun ? 'waiting_for_finish' : 'waiting_for_browser',
        step: record.step,
        // What the person sees, for the agent to repeat: Intelligence, Mail and calendar, Feed, Priorities.
        stepName: STEP_NAMES[record.step] || '',
        ...(agent ? { waiting: ['mail', 'calendar'].filter((name) => record.use[name] && !ctx.accounts.list(name).length) } : {}),
        intelligence: record.agentFlow.intelligence,
        ...(sorting ? { sorting: { working: sorting.state === 'working', waiting: sorting.waiting } } : {}),
      };
    }
    if (record.isTouched || record.isAgain || record.hasBegun || record.tookAt || (await engine.read()).proposal) return { state: 'browser_setup_in_progress' };
    return { state: 'choose_sources', sources: await discoverSetupSources(ctx, { hasCounts: Boolean(agent) }) };
  }

  const HOST_SETUP_MODELS = {
    claude: { intelligence: 'sonnet', sorting: 'haiku' },
    codex: { intelligence: 'gpt-6.2-sol', sorting: 'gpt-6-luna' },
  };

  async function prepareAgent({ sources, host, allowIntelligence, confirmed }, agent) {
    if (!Array.isArray(sources) || sources.some((name) => !Object.hasOwn(PARTS, name) || name === 'tasks')
        || (host !== null && !isSetupHost(host)) || typeof allowIntelligence !== 'boolean' || confirmed !== true) throw invalid();
    const before = await agentState(agent);
    if (before.state !== 'choose_sources') return before;
    // Nothing named in the chat: the person chooses on the page, with the parts that every new setup has.
    const use = sources.length ? makeUse((name) => sources.includes(name)) : record.use;
    let ai = null;
    let sortingAi;
    if (host && allowIntelligence) {
      const result = await asPerson('POST', '/api/ai/setup-probe', { host }).catch(() => null);
      if (result?.verified) {
        const preset = HOST_SETUP_MODELS[host];
        ai = { type: 'cli', cli: host, model: preset ? preset.intelligence : 'default' };
        if (preset?.sorting) sortingAi = { type: 'cli', cli: host, model: preset.sorting };
      }
    }
    await change({
      step: ai ? 'sources' : 'welcome', use, ai, ...(sortingAi ? { sortingAi, jobMode: 'custom' } : {}), isTouched: true,
      agentFlow: { intelligence: ai ? setupHostLabel(host) : allowIntelligence ? 'unavailable' : null },
    });
    return agentState(agent);
  }

  const route = (method, name, work, fromCLI = false) => ({
    method, path: `/api/start/${name}`, door: fromCLI ? /** @type {const} */ ('none') : /** @type {const} */ ('person'),
    // An agent helps with the setup before anyone could approve it. These two say nothing about the person until then.
    ...(fromCLI ? { onlyPage: true, asksPerson: method === 'POST', beforeApproval: true } : {}),
    async handle({ body, by, agent }) {
      if (fromCLI && by !== 'agent') throw new CounterphaseError('This command is for local setup.', 'not_allowed');
      if (method === 'POST' && (!body || typeof body !== 'object' || Array.isArray(body))) throw invalid();
      return { body: { ok: true, ...(await work(body, agent)) } };
    },
  });
  const inOrder = (work) => (body, agent) => inTurn(() => work(body, agent));

  return {
    routes: [
      route('GET', 'agent-state', inOrder((_body, agent) => agentState(agent)), true), route('POST', 'agent-prepare', inOrder(prepareAgent), true),
      route('GET', 'state', inOrder(state)), route('POST', 'save', inOrder(save)), route('POST', 'take', inOrder(async () => { await hear({ isAsked: true }); return state(); })),
      route('POST', 'find', find), route('POST', 'import', importList), route('POST', 'people', choosePeople), route('POST', 'newest', look),
      route('POST', 'begin', inOrder(begin)), route('POST', 'finish', inOrder(finish)), route('POST', 'again', inOrder(again)),
      route('POST', 'accounts-later', inOrder(() => write({ nextAsks: [] }).then(() => ({})))),
      // The command of an agent wrote a suggestion, and says so. It is read from the file, and the answer says nothing about the person.
      { method: 'POST', path: '/api/start/suggested', door: 'none', beforeApproval: true, handle: async () => { await inTurn(() => hear()); return { body: { ok: true } }; } },
    ],
    status: (door) => (door.name === 'person' ? { needed: isOpen() || mayBeNew, seq: record?.seq || 0, asksAccounts: asks.length > 0, asks } : {}),
    stop: async () => {
      unfollow?.();
      newest.stop();
      await turn;
    },
  };
}
