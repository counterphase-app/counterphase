import { feedKey } from '../../shared/linkKey.js';
import { OLD_STEPS, SETUP_STEPS } from '../../shared/setupSteps.js';
import { canRecommendModel, cheapModelOf, choiceForOption, sameModelProvider, subscriptionModel } from '../../shared/modelChoices.js';
import { connectedReminderProviders } from './reminderProviders.js';
import { SIGN_IN_NAMES } from '../settings/signInWith.js';

/** What the page says about the setup. Nothing here changes anything. */

export const FEED_PARTS = ['articles', 'podcasts', 'video', 'social'];
const PART_OF_MODULE = { feeds: 'articles', podcasts: 'podcasts', youtube: 'video', social: 'social' };
export const plural = (number, one) => `${number} ${one}${number === 1 ? '' : 's'}`;

export const hasFeed = ({ use }) => FEED_PARTS.some((part) => use[part]);

/** Mail and calendar come before the Feed, each on its own page. */
export function stepsOf() {
  return [...SETUP_STEPS];
}

export const shownStep = (step) => OLD_STEPS[step] || step;

/** @param {1 | -1} direction @returns {string} */
export function stepBeside(state, direction) {
  const steps = stepsOf();
  const current = shownStep(state.start.step);
  return steps[Math.max(0, steps.indexOf(current)) + direction] || state.start.step;
}

/** A page inside a step, with the page that Back returns to. */
export const SUBPAGES = {
  setup: { step: 'welcome', back: '' },
  sorting: { step: 'welcome', back: 'setup' },
  main: { step: 'welcome', back: 'setup' },
  ask: { step: 'welcome', back: 'setup' },
  'sorting-more': { step: 'welcome', back: 'sorting' },
  'main-more': { step: 'welcome', back: 'main' },
  'ask-more': { step: 'welcome', back: 'ask' },
  // The providers, and once something is connected, what is connected. `mail-add` is always the providers.
  mail: { step: 'sources', back: '' },
  'mail-add': { step: 'sources', back: 'mail' },
  'mail-google': { step: 'sources', back: 'mail-add' },
  'mail-outlook': { step: 'sources', back: 'mail-add' },
  'mail-icloud': { step: 'sources', back: 'mail-add' },
  'mail-other': { step: 'sources', back: 'mail-add' },
  'mail-todoist': { step: 'sources', back: 'mail-add' },
  'mail-apple-reminders': { step: 'sources', back: 'mail-add' },
  'mail-accounts': { step: 'sources', back: 'mail' },
  follow: { step: 'sources', back: '' },
  'follow-social': { step: 'sources', back: 'follow' },
  'follow-bluesky': { step: 'sources', back: 'follow-social' },
  'follow-mastodon': { step: 'sources', back: 'follow-social' },
  'follow-x': { step: 'sources', back: 'follow-social' },
  list: { step: 'sources', back: 'follow' },
};
/** Someone who opens a provider wants something from it, also when nothing was chosen before. */
export const accountUseOf = ({ accountUse, subpage, use }) => accountUse || (subpage === 'mail-other'
  ? { mail: true, calendar: false } : use.mail || use.calendar ? { mail: use.mail, calendar: use.calendar } : { mail: true, calendar: true });
export const subpageOf = (start) => (SUBPAGES[start.subpage]?.step === shownStep(start.step) ? start.subpage : '');

/** Models that can be used now, the recommended one first: the host's subscription, other subscriptions, local models, then keys. */
export function usableModels(ai) {
  const rank = ({ option }) => (option.isHost ? 0 : option.choice.type === 'cli' ? 1 : option.choice.type === 'local' || option.isOwn ? 2 : 3);
  return (ai?.options || []).map((option, index) => ({ option, index })).filter(({ option }) => canRecommendModel(option))
    .toSorted((a, b) => rank(a) - rank(b));
}

/** One of a part that is switched off is left out, and so is one that the person follows already. */
const isOffered = ({ use, followed }) => {
  const here = new Set((followed || []).map(feedKey));
  return ({ url, module }) => use[PART_OF_MODULE[module] || 'articles'] && !here.has(feedKey(url));
};
/** The address under which the person has this feed on the page already. */
export const sameIn = (added, url) => added.find((one) => feedKey(one.url) === feedKey(url));
const isOnPage = ({ added, off }) => ({ url }) => added.some((one) => feedKey(one.url) === feedKey(url) && !off.includes(one.url));

/** Well-known sites for the chosen topics. A topic follows nothing by itself: each is off until the person ticks it. */
export function suggestionsOf(start) {
  const all = new Map();
  for (const { label, feeds } of start.topics) if (start.chosen.includes(label)) for (const feed of feeds) if (!all.has(feed.url)) all.set(feed.url, { ...feed, topic: label });
  const isOn = isOnPage(start);
  return [...all.values()].filter(isOffered(start)).map((feed) => ({ ...feed, isOn: isOn(feed) }));
}

/** What the person or their agent named, imported or ticked, once, and whether it is on. */
export function sourcesOf(start) {
  return [...new Map(start.added.map((feed) => [feedKey(feed.url), feed])).values()].filter(isOffered(start)).map((feed) => ({ ...feed, isOn: !start.off.includes(feed.url) }));
}
export const sourcesOn = (start) => sourcesOf(start).filter(({ isOn }) => isOn);

/** What the starter sets brought, without those that the person has now brought in another way: those are theirs. */
export const withoutThose = (sets, urls) => Object.fromEntries(Object.entries(sets || {}).map(([label, some]) => [label, some.filter((url) => !urls.some((one) => feedKey(one) === feedKey(url)))]));

/** The starter sets of the feed catalogue. A set is on when the person added it and all of it still is; one that is followed already is not offered. */
export function startersOf(start) {
  return (start.starters || []).map(({ label, name }) => {
    const feeds = (start.topics.find((topic) => topic.label === label)?.feeds || [])
      .filter(({ url }) => !start.followed.some((one) => feedKey(one) === feedKey(url)));
    return { label, name, feeds, isOn: Boolean(start.starterSets?.[label]) && feeds.every(isOnPage(start)) };
  }).filter(({ feeds }) => feeds.length);
}

/** What an agent put on the page and the person has not taken out. */
export const sourcesFromAgent = (start) => sourcesOn(start).filter(({ url }) => start.agentSources?.includes(url));

export function needsReviewChoice({ ai, isAgain, experienceLimit }) {
  if (isAgain || experienceLimit !== undefined || !ai?.reviewLimits?.length || !ai.chosen || !ai.sortingChosen) return false;
  const model = (choice) => choice.model === 'default'
    ? choice.hostModel || ai.options.find((option) => sameModelProvider(option.choice, choice))?.defaultModel
    : choice.model;
  return !sameModelProvider(ai.chosen, ai.sortingChosen) || model(ai.chosen) !== model(ai.sortingChosen);
}

/** What the first Brief could have: the newest of every source that is on, one of each before a second one. */
export function firstTitles(start, limit = 6) {
  const lists = sourcesOn(start).map(({ url, title }) => (start.newest[url] || []).map((one) => ({ ...one, source: title })));
  const rounds = [0, 1, 2].map((round) => lists.map((list) => list[round]).filter(Boolean).sort((a, b) => b.at - a.at));
  return rounds.flat().slice(0, limit);
}

export const needsAgentConsent = (start) => Boolean(start.openedBy) && start.needsAgentConsent !== false && !start.isAgain && !start.hasBegun;
export const workNeedsAgentConsent = (start) => needsAgentConsent(start) && start.use.tasks && Boolean(start.workScope && start.workScope !== 'off') && !start.agentConsent;
export const WORK_ACCESS_NOTE = 'Task updates require access to shared items and the Counterphase page. Allow access or turn off task updates.';

/** The connected agent named in the Start consent line, or "your agent" if unknown. */
export function consentAgentName(state) {
  if (state.start?.openedBy?.name) return state.start.openedBy.name;
  const agents = (state.server?.agents?.list || []).filter(({ state: at, isMuted }) => (at === 'approved' ? !isMuted : at === 'waiting'));
  const approved = agents.find(({ state: at }) => at === 'approved');
  if (approved?.name) return approved.name;
  if (agents.length === 1 && agents[0].name) return agents[0].name;
  return 'your agent';
}

/** Whether to show the cloud note under Start consent: only when the agent's model is in the cloud (or unknowable). */
export function showsWorkCloudNote(state) {
  const { start } = state;
  const agents = (state.server?.agents?.list || []).filter(({ state: at, isMuted }) => (at === 'approved' ? !isMuted : at === 'waiting'));
  if (start?.openedBy || agents.length > 0) return true;
  const choice = start?.ai?.chosen;
  if (!choice) return true;
  return choice.type !== 'local';
}

/**
 * How far the first Brief is, from what the server says now.
 * @returns {{ isBusy: boolean, hasAnything: boolean, lines: { icon: string, title: string, text: string, state: 'busy' | 'done' | 'problem' }[] }}   Only what is `done` gets a tick
 */
export function progressOf({ start, server, items, frontPage }) {
  const lines = [];
  const add = (icon, title, text, state) => lines.push({ icon, title, text, state });
  const checks = (server.checks || []).filter(({ type }) => !['mail', 'calendar'].includes(type));
  if (checks.length) {
    const waiting = checks.filter(({ state }) => state === 'waiting' || state === 'checking').length;
    const failed = checks.filter(({ state }) => state === 'failed');
    const read = checks.length - waiting;
    const isOne = failed.length === 1;
    add('feed', 'Your sources', waiting ? `${read} of ${checks.length} read` : failed.length ? `${checks.length - failed.length} of ${checks.length} read. ${isOne ? `${failed[0].title} does` : `${failed.length} do`} not answer now. Counterphase tries again by itself.` : `${plural(checks.length, 'source')} read`, waiting ? 'busy' : failed.length ? 'problem' : 'done');
  }
  for (const [part, icon, title, kind, count] of [['mail', 'mail', 'Your mail', 'mail', 'message'], ['calendar', 'calendar', 'Your calendar', 'event', 'event']]) {
    const at = start[part];
    if (!at?.accounts) continue;
    const isWaiting = (server.checks || []).some(({ type, state }) => type === part && (state === 'waiting' || state === 'checking'));
    const number = items.filter((item) => item.kind === kind).length;
    if (at.needAttention) add(icon, title, 'Check the connection in Settings › Accounts & sources.', 'problem');
    else add(icon, title, isWaiting ? 'Reading…' : `Connected, with ${plural(number, count)}`, isWaiting ? 'busy' : 'done');
  }
  const { ai } = server;
  if (ai && ai.state !== 'none' && (lines.length || ai.state !== 'ready')) {
    const isBusy = ai.state === 'working' || Boolean(frontPage?.preparing) || (ai.state === 'ready' && ai.mode === 'background' && ai.waiting > 0);
    const isWell = ['ready', 'working'].includes(ai.state);
    if (isBusy) add('brief', ai.label, ai.waiting ? `Picks what matters and sums it up. ${plural(ai.waiting, 'item')} to go` : 'Picks what matters and sums it up', 'busy');
    else if (isWell) add('brief', ai.label, 'Ready', 'done');
    else add('brief', ai.label || 'Your AI', ai.message || 'It can’t work now.', 'problem');
  } else if (!ai || ai.state === 'none') add('brief', 'No AI yet', 'The Brief shows what is new, without summaries. You can choose an AI in Settings.', 'problem');
  const edition = server.brief?.edition;
  if (edition?.state === 'writing') add('brief', 'Writing your Brief', 'Using eligible sources.', 'busy');
  else if (edition?.state === 'ready') add('brief', 'Your Brief is ready', '', 'done');
  const hasAnything = checks.length > 0 || Boolean(start.mail?.accounts || start.calendar?.accounts);
  return { isBusy: lines.some(({ state }) => state === 'busy'), hasAnything, lines };
}

export function modelLocation(choice) {
  if (!choice) return null;
  return choice.type === 'local' || choice.provider === 'gliner' ? 'local' : 'cloud';
}

/** A model on this computer, GLiNER or a subscription CLI: no money per request. */
export const isUnmeteredChoice = (choice) => modelLocation(choice) === 'local' || choice?.type === 'cli';

export function setupLimits(start) {
  const { chosen, sortingChosen, assistantChosen } = start.ai || {};
  // Unlimited by default on a subscription CLI or this computer; High with a paid key or Jev.
  const unmetered = chosen && [chosen, sortingChosen, assistantChosen].filter(Boolean).every(isUnmeteredChoice);
  const saved = start.usageLevel ?? (start.isAgain ? start.ai?.usageLevel : undefined);
  const usageLevel = saved && !(saved.preset === 'unlimited' && !unmetered)
    ? saved : { preset: unmetered ? 'unlimited' : 'high' };
  const experienceLimit = start.experienceLimit !== undefined ? start.experienceLimit
    : start.isAgain && start.ai?.experienceLimitChosen ? start.ai.experienceLimit : undefined;
  return { usageLevel, experienceLimit };
}

const GLINER = { type: 'decision', provider: 'gliner' };
const JEV = { type: 'decision', provider: 'jev' };
const isCloud = (choice) => modelLocation(choice) === 'cloud';
export const sameChoice = (a, b) => (!a && !b) || (Boolean(a && b) && sameModelProvider(a, b) && (a.model || 'default') === (b.model || 'default'));
/** The plan a signed-in agent uses, by the name the person knows. */
const PLANS = { claude: 'Claude', codex: 'Codex' };
export const planOf = (choice) => (choice?.type === 'cli' ? PLANS[choice.cli] || choice.cli : '');
const modelTitle = (model) => (/^[a-z]+$/.test(model) ? model[0].toUpperCase() + model.slice(1) : model);
const serverOf = (option) => option.label.split(' in ').at(-1);
const optionOf = (ai, choice) => (ai?.options || []).find((one) => sameModelProvider(one.choice, choice));
const explicit = (option) => choiceForOption(option, subscriptionModel(option) || (option.choice.type === 'api' ? option.defaultModel : undefined));

/**
 * The order in which a sorter is recommended; the one place to change it. Decided after the measurement against real items:
 * 'plan-cheap': the cheapest model of the signed-in plan Intelligence uses (Haiku on a Claude plan, Luna on a Codex plan).
 * 'local': a local general model. 'jev': Jev, only when its key is already stored, and then set up but not marked Recommended.
 * 'same': the same model as Intelligence (stored as null). GLiNER is never recommended; it can still be chosen.
 */
export const SORTER_ORDER = Object.freeze(['plan-cheap', 'local', 'jev', 'same']);
/** Sorters that may be set up by the recommendation, or chosen, but are never marked Recommended. */
const NEVER_MARKED = new Set(['gliner', 'jev']);

/**
 * What Counterphase recommends from what it found. Intelligence and Assistant: the subscription of the agent that was
 * plugged in, or the best model found. Sorting follows SORTER_ORDER. `null` for Sorting or Assistant means the same as Intelligence.
 */
export function recommendedSetup(ai) {
  const usable = usableModels(ai);
  const best = usable.find(({ option }) => option.choice.type === 'cli') || usable[0];
  const chosen = best ? explicit(best.option) : null;
  const plans = usable.filter(({ option }) => option.choice.type === 'cli').toSorted((x, y) => Number(y === best) - Number(x === best));
  const planCheap = plans.map(({ option }) => ({ option, model: cheapModelOf(option) })).find(({ model }) => model);
  const local = usable.find(({ option }) => option.choice.type === 'local');
  const pick = {
    'plan-cheap': () => planCheap && choiceForOption(planCheap.option, planCheap.model),
    jev: () => ai?.jevStored && JEV,
    local: () => local?.option.choice,
    same: () => null,
  };
  let sortingChosen = null;
  if (chosen) {
    for (const way of SORTER_ORDER) {
      const choice = pick[way]();
      if (choice !== undefined && choice !== false && (choice !== null || way === 'same')) { sortingChosen = choice; break; }
    }
  }
  if (sortingChosen && sameChoice(sortingChosen, chosen)) sortingChosen = null;
  return { chosen, sortingChosen, assistantChosen: null };
}

/** What is chosen, or else what is recommended. */
export const setupOf = (ai) => (ai?.chosen ? { chosen: ai.chosen, sortingChosen: ai.sortingChosen || null, assistantChosen: ai.assistantChosen || null } : recommendedSetup(ai));
export const ROLE_KEYS = { sorting: 'sortingChosen', main: 'chosen', ask: 'assistantChosen' };
/** The model that does a role: Sorting and Assistant follow Intelligence unless they have their own. */
export const roleModel = (setup, role) => (role === 'main' ? setup.chosen : setup[ROLE_KEYS[role]] || setup.chosen);

/** A model by the name the agent reports: "Claude Sonnet", "GLiNER", "small:4b". */
export function choiceName(ai, choice, between = ' ') {
  if (!choice) return '';
  if (choice.type === 'decision') return choice.provider === 'jev' ? 'Jev' : 'GLiNER';
  const option = optionOf(ai, choice);
  const model = choice.model && choice.model !== 'default' ? choice.model : option?.hostModel || option?.defaultModel || '';
  if (choice.type === 'cli') return `${planOf(choice)}${model ? between + modelTitle(model) : ''}`;
  return model || option?.label || choice.provider || '';
}

/** Short agent name for Screen 1 ("Claude", "Codex", or model/provider name). */
export function agentDisplayName(ai, choice) {
  if (!choice) return '';
  if (choice.type === 'cli') return planOf(choice);
  return choiceName(ai, choice);
}

/** Short model label inside the one-line summary ("Haiku", "Sonnet", "GLiNER", "llama3"). */
function shortModelName(ai, choice) {
  if (!choice) return '';
  if (choice.type === 'decision') return choice.provider === 'jev' ? 'Jev' : 'GLiNER';
  const option = optionOf(ai, choice);
  const model = choice.model && choice.model !== 'default' ? choice.model : option?.hostModel || option?.defaultModel || '';
  if (choice.type === 'cli') return model ? modelTitle(model) : planOf(choice);
  return model || option?.label || choice.provider || '';
}

/** One line describing where the agent runs and which models sort and write. */
export function agentSummaryLine(ai, setup) {
  if (!setup?.chosen) return '';
  const write = setup.chosen;
  const sort = setup.sortingChosen || write;
  const origin = write.type === 'cli' || write.type === 'local' ? 'Found on this computer' : 'API key';
  const sortLabel = shortModelName(ai, sort);
  const writeLabel = shortModelName(ai, write);
  const roles = sameChoice(sort, write) || sortLabel === writeLabel
    ? `${writeLabel} sorts and writes`
    : `${sortLabel} sorts, ${writeLabel} writes`;
  return `${origin} · ${roles}`;
}

/** Connected mail and calendar accounts visible in Setup. */
export const connectedMailAccounts = (start) => [
  ...(start?.mail?.list || []),
  ...(start?.calendar?.list || []),
].filter(({ source }) => source);

/**
 * The same accounts as the person connected them: mail and calendar of one sign-in are one row. Each part has its own
 * permission, so both stay listed in `parts`.
 */
export function connectedAccountRows(start) {
  const rows = [];
  for (const account of connectedMailAccounts(start)) {
    const type = account.type === 'calendar' ? 'calendar' : 'mail';
    const address = account.address || start.accountAddresses?.[account.source] || '';
    const label = SIGN_IN_NAMES[account.signsInWith] || account.label || '';
    const row = rows.find((one) => !one.parts[type] && (address && one.address ? one.address === address : one.label === label));
    if (row) Object.assign(row, { address: row.address || address, parts: { ...row.parts, [type]: account } });
    // An account without a name of its own is called after its address, which stands there already.
    else rows.push({ label: address && address.endsWith(label) ? '' : label, address, parts: { [type]: account } });
  }
  return rows;
}

/** Count of distinct connected sources (feeds, social accounts, X, mail/calendar accounts, reminders) for Screen 2. */
export function connectedSourceCount(state) {
  const { start, server } = state;
  const active = sourcesOn(start);
  const nonSocial = active.filter(({ isPerson }) => !isPerson).length;
  const bsky = active.some(({ isPerson, url }) => isPerson && url.startsWith('social:bluesky:')) ? 1 : 0;
  const mastodon = active.some(({ isPerson, url }) => isPerson && url.startsWith('social:mastodon:')) ? 1 : 0;
  const x = server?.x?.enabled ? 1 : 0;
  const mail = connectedMailAccounts(start).length;
  const reminders = connectedReminderProviders(state).length;
  return nonSocial + bsky + mastodon + x + mail + reminders + (start.followed?.length || 0);
}

/** Mail is connected, and the agent may read none of it. */
export const hasOnlyOwnMail = ({ mail }) => Boolean(mail?.list?.length) && !mail.list.some(({ ai }) => ai === 'agent');

/**
 * Where the setup ends. The Brief takes in calendars, private or not, and mail only of accounts that the agent may read, with or
 * without an AI. Mail that the agent does not read is only in Mail, so with nothing else connected the person finds it there.
 * Sources alone belong in the Feed.
 * @returns {'today' | 'mail' | 'feed'}
 */
export function endOf(start) {
  if (hasOnlyOwnMail(start) && !start.calendar?.list?.length) return 'mail';
  return connectedMailAccounts(start).length ? 'today' : 'feed';
}

/** Open my Feed stays disabled until at least one source, social account or mail account is connected. */
export const hasAnySetupSource = (state) => connectedSourceCount(state) > 0;

/** Why this model, in one line, on the recommended set-up. Empty when there is nothing to say. */
export function reasonOf(ai, role, choice, setup) {
  if (!choice) return '';
  if (role !== 'sorting') return choice.type === 'cli' ? `From your ${planOf(choice)} plan` : '';
  if (choice.provider === 'gliner') return 'Runs on this computer, with no daily limit.';
  if (choice.type === 'local') return `Runs on this computer in ${serverOf(optionOf(ai, choice) || { label: '' })}, with no daily limit.`;
  if (choice.provider === 'jev') return 'Made for ranking, with a small charge per item. Items are sent to the cloud.';
  if (choice.type === 'cli' && setup.chosen?.cli === choice.cli && choice.model === cheapModelOf(optionOf(ai, choice))) return `The smallest model in your ${planOf(choice)} plan, so sorting uses less of it.`;
  return '';
}

/** Sorting draws on the same plan as Intelligence: the same model, or the smallest one of that plan. */
export const sortsOnPlan = (setup) => setup.chosen?.type === 'cli' && (!setup.sortingChosen || (setup.sortingChosen.type === 'cli' && setup.sortingChosen.cli === setup.chosen.cli));

const SIGNED_IN = 'Signed in on this computer';
const HERE = 'On this computer';
const WITH_KEY = 'With an API key';
/** About as many options as a page shows; the rest wait behind “Other models”. */
export const SHORT_LIST = 6;

/** Every option for one role, in groups, the recommended one marked. */
function allRoleChoices(ai, role) {
  const usable = usableModels(ai);
  const signedIn = [];
  const here = [];
  const withKey = [];
  for (const { option, index } of usable) {
    if (option.choice.type === 'cli') {
      // Fable is for Settings and Ask. Setup offers the models that every plan has.
      (option.models || []).forEach((model, at) => model !== 'fable' && signedIn.push({ id: `o${index}-${at}`, name: `${planOf(option.choice)} · ${modelTitle(model)}`, line: 'Your subscription', choice: choiceForOption(option, model), isShort: model === (role === 'sorting' ? cheapModelOf(option) : subscriptionModel(option)) }));
    } else if (option.choice.type === 'local') {
      here.push({ id: `o${index}`, name: option.choice.model, line: `In ${serverOf(option)}`, choice: option.choice, isShort: true });
    } else if (option.models?.length) {
      option.models.forEach((model, at) => withKey.push({ id: `o${index}-${at}`, name: model, line: model === cheapModelOf(option) ? 'Lower cost. Sent to the cloud.' : '', choice: choiceForOption(option, model) }));
    } else withKey.push({ id: `o${index}`, name: option.label, line: '', choice: option.choice });
  }
  if (role === 'sorting') {
    here.unshift(ai?.glinerInstalled ? { id: 'gliner', name: 'GLiNER', line: 'Installed on this computer', choice: GLINER, isShort: true } : { id: 'gliner', name: 'GLiNER', line: 'Not installed', choice: GLINER, isOff: true, isShort: true });
    withKey.unshift(ai?.jevStored ? { id: 'jev', name: 'Jev', line: 'Ranks items for a small charge.', choice: JEV, isShort: true } : { id: 'jev', name: 'Jev', line: 'Ranks items for a small charge. Needs a TypeSafe key.', choice: JEV, isOff: true, needsKey: true, isShort: true });
  }
  const wanted = roleModel(recommendedSetup(ai), role);
  const current = roleModel(setupOf(ai), role);
  const mark = (rows) => rows.map((row) => ({ ...row, isRecommended: !row.isOff && !NEVER_MARKED.has(row.choice.provider) && sameChoice(row.choice, wanted), isCurrent: !row.isOff && sameChoice(row.choice, current) }))
    .toSorted((a, b) => Number(b.isRecommended) - Number(a.isRecommended));
  // Sorting runs all day: what runs here and Jev before any subscription. The others: subscriptions first.
  const order = role === 'sorting' ? [[HERE, here], [WITH_KEY, withKey], [SIGNED_IN, signedIn]] : [[SIGNED_IN, signedIn], [HERE, here], [WITH_KEY, withKey]];
  const groups = order.map(([title, rows]) => ({ title, rows: mark(rows) }));
  // The recommended option comes first on the page.
  return groups.toSorted((a, b) => Number(b.rows.some(({ isRecommended }) => isRecommended)) - Number(a.rows.some(({ isRecommended }) => isRecommended)));
}

/**
 * What one role's page shows: the recommended option, then a short list. `more` is what waits behind “Other models”.
 * @returns {{ shown: { title: string, rows: any[] }[], more: { title: string, rows: any[] }[] }}
 */
export function roleSplit(ai, role) {
  const groups = allRoleChoices(ai, role);
  let room = SHORT_LIST;
  const isShown = new Set();
  // What is recommended or chosen always shows; then the short list, in page order, while there is room.
  for (const pass of [(row) => row.isRecommended || row.isCurrent, (row) => row.isShort]) {
    for (const { rows } of groups) for (const row of rows) if (room > 0 && !isShown.has(row) && pass(row)) { isShown.add(row); room -= 1; }
  }
  return {
    shown: groups.map(({ title, rows }) => ({ title, rows: rows.filter((row) => isShown.has(row)) })),
    more: groups.map(({ title, rows }) => ({ title, rows: rows.filter((row) => !isShown.has(row)) })).filter(({ rows }) => rows.length),
  };
}
/** The groups a role's page shows, or those of its “Other models” page. */
export const roleChoices = (ai, role, isMore = false) => roleSplit(ai, role)[isMore ? 'more' : 'shown'];
export const roleRows = (ai, role) => allRoleChoices(ai, role).flatMap(({ rows }) => rows);
