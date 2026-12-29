/**
 * Every setting of Counterphase, for the person's agent. This one list decides what an agent may do, for `list_settings` and
 * `change_settings` alike. A setting of the page that is not here makes tests/agent-settings-table.test.mjs fail.
 *
 * - `now`: how it looks. It changes at once, stands in “Recently changed” and can be undone.
 * - `ask`: what Counterphase does or fetches, or what is known about the person. It becomes a card in the Brief, and the person decides.
 * - `never`: accounts, keys, what an agent or AI may read, where data goes, sending and deleting. Only the person, on the page.
 *
 * An article can talk an agent into something. So when a setting is new and you are in doubt, it is `never`.
 */
import { LABS } from '../../../../src/shared/labs.js';
import { OCCASIONS } from '../../../../src/shared/occasions.js';
import { SAME_AS_DEVICE, AVAILABLE_THEMES, currentLook, kindOfTheme, looksOf } from '../../../../src/shared/themes.js';
import { MODULE_NAMES } from '../../../../src/shared/kinds.js';
import { applyShortcutsPatch, parseShortcutsPatch, summarizeShortcuts } from '../../../../src/shared/shortcuts.js';
import { formatUsageLevel, USAGE_LEVEL_ORDER, USAGE_LEVEL_PRESETS } from '../../../../src/shared/agentFirst.js';
import { migrateUsageLevel } from '../../ai/usage-level.mjs';
import { UPDATE_INTERVAL_CHOICES, UPDATE_WORDS } from '../../../../src/shared/updates.js';
import { SECTION_LABELS, SERVER_DEFAULT_SECTION_IDS } from '../../../../src/state/customization.js';
import { OVERALL_AMOUNTS, OVERALL_TITLE, overallOf, VIEW_SETTINGS } from '../../../../src/state/viewSettings.js';
import { MAX_INTEREST_LENGTH } from '../../../../src/state/interests.js';
import { isOwnNetwork } from '../../../ai-choice.mjs';
import { CLI_MODELS } from '../../../cli-models.mjs';
import { MODULES } from '../../../contract.mjs';
import { looksLikeSecret } from '../../../secrets-guard.mjs';
import { cleanLine } from '../../../text.mjs';
import { readPageRequest, readTopicRequest } from '../requests.mjs';
import { invalid, listOf, nameFrom, oneOf, onOff, readClock, readCountdown, readDay, readTown, several } from './values.mjs';
import { directionTo } from '../../../../src/places/settings/table.js';

/**
 * @typedef {{ layout?: any, brief?: any, mail?: any, calendar?: any, limits?: any, ai?: any, config?: any, modules?: any[], backups?: any, updates?: any, journal?: any }} Now   What counts now
 * @typedef {{ layout: any, brief: any, modules: any[] }} Draft   What will count. A change of group `now` writes in it
 *
 * @typedef {Object} Setting
 * @property {string} id             What an agent calls it
 * @property {string[]} rows         The settings of the page that it stands for. See src/places/settings/table.js
 * @property {string} title          As on the page
 * @property {'now' | 'ask' | 'never'} group
 * @property {string} [about]        How to use it, for the agent
 * @property {string} [where]        Of `never`, and of what is done in another way: the sentence that says how
 * @property {keyof Now} [needs]     The part of Counterphase that has it. Without that part it is not there
 * @property {string[]} [values]
 * @property {(text: string) => any} [read]       Throws when it cannot be used
 * @property {(now: any) => any} [get]
 * @property {(value: any) => string} [say]       For the person
 * @property {(value: any) => string} [word]      For the agent. Without it `say`
 * @property {string | ((value: any) => string)} [note]   Of `ask`: what the person should know before they say yes
 * @property {(now: Now, value: any) => void} [allow]      Of `ask`: throws when, as it is now, only the person can choose this
 * @property {boolean} [isPersonal]               An agent may set it and never hears what it is
 * @property {boolean} [isForApproved]            Only an agent that the person approved hears what it is
 * @property {(draft: Draft, value: any) => void} [change]          Of `now`
 * @property {(value: any) => ['GET' | 'POST', string, any]} [send] Of `ask`: the request that the page would make
 * @property {boolean} [isInBrowser]              Each browser keeps its own, so the page does it when the person accepts
 */

// ---- At once ------------------------------------------------------------------------------------

/** A choice that the layout keeps. */
const view = (id, rows, field, words, about) => {
  const { title, options } = VIEW_SETTINGS[field];
  const kind = typeof options[0][0] === 'boolean' ? onOff : oneOf(options.map(([value, label], at) => [value, label, words?.[at] ?? String(value)]));
  return { id, rows: [rows], title, about, group: 'now', needs: 'layout', ...kind, get: ({ layout }) => layout[field], change: ({ layout }, value) => { layout[field] = value; } };
};

/** One choice over the three amounts. It is kept as those three, so `custom` when they differ. */
const overall = () => {
  const kind = oneOf(OVERALL_AMOUNTS.map(({ value, label, word }) => [value, label, word]));
  return {
    id: 'showAmount', rows: ['general.showAmount'], title: OVERALL_TITLE, about: 'Sets briefAmount, mailAmount and feedAmount together. minimal is the least', group: 'now', needs: 'layout', ...kind,
    say: (value) => (value === 'custom' ? 'Custom' : kind.say(value)),
    word: (value) => (value === 'custom' ? 'custom' : kind.word(value)),
    get: ({ layout }) => overallOf([layout.briefAmount, layout.mailAmount, layout.feedAmount]),
    change: ({ layout }, value) => { layout.briefAmount = value; layout.mailAmount = value; layout.feedAmount = value; },
  };
};

/** A choice of the Brief and the side panel. */
const brief = (id, rows, title, name, kind, more = {}) => ({
  id, rows: [rows], title, group: 'now', needs: 'brief', ...kind, get: (now) => now.brief[name], change: (draft, value) => { draft.brief[name] = value; }, ...more,
});

const theme = (kind, title) => ({
  id: `${kind}Look`, rows: [`modules.${kind}Look`], title, about: `The colours while it is ${kind}. ${AVAILABLE_THEMES.filter((one) => one.kind === kind).map(({ id, label }) => `Use "${id}" for ${label}`).join('. ')}.`, group: 'now', needs: 'layout',
  ...oneOf(AVAILABLE_THEMES.filter((one) => one.kind === kind).map(({ id, label }) => [id, label])),
  get: ({ layout }) => currentLook(looksOf(layout)[kind]),
  change({ layout }, value) {
    layout.looks = { ...looksOf(layout), [kind]: value };
    if (kindOfTheme(layout.theme) === kind) layout.theme = value;
  },
});

const SECTIONS = SERVER_DEFAULT_SECTION_IDS.map((id) => [id, SECTION_LABELS[id]]);
const sectionNames = (ids) => listOf(ids.map((id) => SECTION_LABELS[id]));

/** The same list as in src/panel/widgets.js. */
export const PANEL_PARTS = Object.freeze([
  ['playing', 'Now playing'], ['deliveries', 'Deliveries'], ['pinned', 'Pinned'],
  ['next', 'Up next'], ['tasks', 'Reminders'], ['related', 'Related'], ['month', 'Calendar'], ['weather', 'Weather'], ['bonsai', 'Bonsai'], ['clocks', 'World clocks'],
  ['countdowns', 'Countdown'], ['continue', 'Continue'], ['note', 'Quick note'], ['progress', 'Projects'], ['ai', 'Your AI'],
]);
// Keep accepting the former display names as well as the names shown in Glance.
const PANEL_NAMES = [...PANEL_PARTS, ['tasks', 'Today'], ['month', 'Month'], ['clocks', 'Clocks']];
const panelOf = ({ panel }) => panel || { order: [], folded: [] };
const partNames = (ids) => listOf(ids.map((id) => PANEL_PARTS.find(([part]) => part === id)?.[1]).filter(Boolean));
function showParts(draft, { add = [], remove = [], first = [] }) {
  const { order, folded } = panelOf(draft.brief);
  const next = [...first, ...order.filter((id) => !first.includes(id) && !remove.includes(id)), ...add.filter((id) => !order.includes(id) && !first.includes(id))];
  if (JSON.stringify(next) !== JSON.stringify(order)) draft.brief.panel = { order: next, folded };
}
/** Who adds something wants to see it. */
export const alsoShow = (draft, part) => showParts(draft, { add: [part] });

const topic = (text) => {
  const name = cleanLine(text, 200);
  if (!name || name.length > MAX_INTEREST_LENGTH || !/[\p{L}\p{N}]/u.test(name) || /[<>]|:\/\//.test(name) || looksLikeSecret(name)) throw invalid(`Give topics of at most ${MAX_INTEREST_LENGTH} characters, without links.`);
  return name;
};
const topics = (id, row, title, field, request, about) => ({
  id, rows: [row], title, about, group: 'now', needs: 'layout', ...several(topic), get: ({ layout }) => layout[field], say: listOf,
  change({ layout }, { add, remove }) {
    Object.assign(layout, readTopicRequest({ ...(add.length ? { [request]: add } : {}), ...(remove.length ? { forget: remove } : {}) })(layout));
  },
});

const AT_ONCE = [
  {
    id: 'appearance', rows: ['modules.theme'], title: 'Light or dark', about: '“computer” follows the device', group: 'now', needs: 'layout',
    ...oneOf([[SAME_AS_DEVICE, 'Same as this device'], ['light', 'Light'], ['dark', 'Dark']]),
    get: ({ layout }) => kindOfTheme(layout.theme) || SAME_AS_DEVICE,
    change({ layout }, value) {
      const looks = looksOf(layout);
      // Going to the device and back must not lose how dark looks.
      layout.looks = looks;
      layout.theme = value === SAME_AS_DEVICE ? value : looks[value];
    },
  },
  theme('light', 'Light theme'),
  theme('dark', 'Dark theme'),
  {
    id: 'textSize', rows: ['modules.textSize'], title: 'Text size', about: 'Of what the person reads', group: 'now', needs: 'layout', ...oneOf([['normal', 'Normal'], ['large', 'Large']]),
    get: ({ layout }) => layout.textSize, change: ({ layout }, value) => { layout.textSize = value; },
  },
  view('letters', 'modules.letters', 'letters', ['standard', 'sans', 'serif'], 'The typeface of what the person reads. Not the size'),
  view('lineLength', 'modules.lines', 'lineLength', ['short', 'normal', 'long']),
  {
    id: 'sectionsFirst', rows: ['modules.list'], title: 'Order of the menu', about: 'The sections to put in front, in this order. The others follow as they were', group: 'now', needs: 'layout',
    values: SECTIONS.map(([id]) => id), read: (text) => readNames(text, SECTIONS), get: ({ layout }) => layout.sections, say: sectionNames, word: listOf,
    change(draft, first) {
      draft.layout.sections = readPageRequest({ first })(draft.layout, draft.modules).sections;
    },
  },
  {
    id: 'hiddenSections', rows: ['modules.list'], title: 'Hidden sections', about: 'Names are hidden. With - in front, such as -social, one comes back', group: 'now', needs: 'layout',
    values: SECTIONS.map(([id]) => id), ...several(nameFrom(SECTIONS)), get: ({ layout }) => SERVER_DEFAULT_SECTION_IDS.filter((id) => !layout.sections.includes(id)), say: sectionNames, word: listOf,
    change(draft, { add, remove }) {
      const hide = add.filter((id) => draft.layout.sections.includes(id));
      if (hide.length >= draft.layout.sections.length + remove.length) throw invalid('At least one section has to stay.');
      draft.layout.sections = readPageRequest({ ...(hide.length ? { hide } : {}), ...(remove.length ? { show: remove } : {}), ...(hide.length || remove.length ? {} : { textSize: draft.layout.textSize }) })(draft.layout, draft.modules).sections;
    },
  },
  overall(),
  view('briefAmount', 'brief.density', 'briefAmount', null, 'calm is the least'),
  view('mailAmount', 'mail.density', 'mailAmount', null, 'calm is the least'),
  view('feedAmount', 'feed.density', 'feedAmount', null, 'calm is the least'),
  view('sidePanel', 'modules.panel', 'opensPanel', null, 'Whether it opens by itself next to the page'),
  {
    id: 'sidePanelShows', rows: ['modules.widgets'], title: 'In the side panel', about: 'Names are added. With - in front, such as -related, one goes away', group: 'now', needs: 'brief',
    values: PANEL_PARTS.map(([id]) => id), ...several(nameFrom(PANEL_NAMES)), get: (now) => panelOf(now.brief).order, say: partNames, word: listOf, change: showParts,
  },
  {
    id: 'sidePanelFirst', rows: ['modules.widgets'], title: 'Order of the side panel', about: 'What to put on top, in this order', group: 'now', needs: 'brief',
    values: PANEL_PARTS.map(([id]) => id), read: (text) => readNames(text, PANEL_NAMES), get: (now) => panelOf(now.brief).order, say: partNames, word: listOf, change: (draft, first) => showParts(draft, { first }),
  },
  brief('seasonalTouches', 'brief.seasonal', 'Special days', 'seasonal', onOff),
  brief('greeting', 'brief.greeting', 'Greeting', 'greeting', oneOf([['warm', 'Warm'], ['plain', 'Plain'], ['off', 'Off, show the date']])),
  brief('weatherDegrees', 'modules.weather', 'Degrees', 'unit', oneOf([['c', 'Celsius', 'celsius'], ['f', 'Fahrenheit', 'fahrenheit']])),
  brief('weatherColour', 'modules.weatherColour', 'Colour the weather by conditions', 'weatherColour', onOff),
  {
    ...brief('clocks', 'modules.clocks', 'Clocks', 'clocks', { ...several(readClock, { max: 8 }), say: (list) => listOf(list.map(({ name }) => name)) }),
    about: 'Cities are added. With - in front one goes away',
    change(draft, { add, remove }) {
      const isIn = (list, { zone }) => list.some((one) => one.zone === zone);
      const kept = draft.brief.clocks.filter((one) => !isIn(remove, one));
      draft.brief.clocks = atMost(8, [...kept, ...add.filter((one) => !isIn(kept, one))]);
      if (add.length) alsoShow(draft, 'clocks');
    },
  },
  {
    ...brief('countdowns', 'modules.countdowns', 'Countdown', 'countdowns', { ...several(readCountdown, { max: 8 }), say: (list) => listOf(list.map(({ name, day }) => `${name} ${day}`)) }),
    about: 'What it is and the day, such as “Summer holiday 2027-07-10”. With - in front and only the name, one goes away', isForApproved: true,
    change(draft, { add, remove }) {
      const names = [...remove, ...add.map(({ name }) => name.toLowerCase())];
      draft.brief.countdowns = atMost(8, [...draft.brief.countdowns.filter(({ name }) => !names.includes(name.toLowerCase())), ...add]);
      if (add.length) alsoShow(draft, 'countdowns');
    },
  },
  {
    ...brief('tree', 'modules.tree', 'Bonsai', 'tree', oneOf([['maple', 'Maple'], ['juniper', 'Juniper'], ['cherry', 'Cherry']])),
    change(draft, tree) {
      draft.brief.tree = tree;
      alsoShow(draft, 'bonsai');
    },
  },
  brief('feedGrouping', 'brief.feedGrouping', 'From your feed', 'feedGrouping', oneOf([['groups', 'Read, Watch, Listen'], ['list', 'One list']])),
  view('focusMinutes', 'modules.focus', 'focusMinutes', null, 'Count up or choose a countdown in Focus'),
  view('feedOnPhone', 'feed.look', 'feedLook', null, 'Stories, newest first, cards, or flow (one item at a time)'),
  view('feedOnDesktop', 'feed.lookDesktop', 'feedLookDesktop', null, 'Stories, newest first, cards, or flow (one item at a time)'),
  view('playbackSpeed', 'feed.speed', 'playSpeed', null, 'For podcasts and channels without a speed of their own'),
  view('trending', 'feed.trending', 'showsTrending'),
  view('wholeArticles', 'feed.articles', 'wholeArticles', null, 'Fetches the whole text when the person opens an article and in advance for higher-priority Feed items'),
  view('summaryOpen', 'modules.summaryOpen', 'summaryOpen', null, 'Whether the AI summary above an opened item is open, or one line'),
  view('askBarOpen', 'modules.askBarOpen', 'askBarOpen', null, 'Whether the Ask bar and its suggested questions under an opened item are open, or a small button'),
  topics('moreAbout', 'you.topics', 'More about', 'interests', 'more', 'Topics or sources to see more of. They are added. With - in front, such as -golf, one goes away'),
  topics('lessAbout', 'you.less', 'Less about', 'less', 'less', 'Topics or sources to see less of. They are added. With - in front, such as -golf, one goes away'),
  {
    id: 'shortcuts', rows: ['shortcuts.keys'], title: 'Keyboard shortcuts',
    about: 'Change as “command: key” (e.g. “next: n, note: y”), “-command” to reset one, or “reset” for all',
    group: 'now', needs: 'layout',
    read(text) {
      const parsed = parseShortcutsPatch(text);
      if (!parsed.ok) throw invalid(parsed.message);
      return parsed;
    },
    get: ({ layout }) => layout.shortcuts || {},
    say: summarizeShortcuts,
    word: summarizeShortcuts,
    change({ layout }, patch) {
      const applied = applyShortcutsPatch(layout.shortcuts || {}, patch);
      if (!applied.ok) throw invalid(applied.message);
      layout.shortcuts = applied.shortcuts;
    },
  },
];

// ---- The person decides ---------------------------------------------------------------------------

/** A choice that another part of Counterphase keeps, saved with the request that the page makes. */
const ask = (id, rows, title, needs, name, kind, path, more = {}) => ({
  id, rows: [rows], title, group: 'ask', needs, ...kind, get: (now) => now[needs][name], send: (value) => ['POST', path, { [name]: value }], ...more,
});
const days = (list) => oneOf(list.map((n) => [n, n === 365 ? '1 year' : `${n} days`]));
const CELEBRATIONS = OCCASIONS.map(([id, name]) => [id, name.replace('’', "'")]);
const TABS = ['youtube', 'social', 'podcasts'].map((id) => [id, MODULE_NAMES[id]]);
const READY = Object.keys(MODULES).filter((id) => MODULES[id].isReady !== false).map((id) => [id, MODULE_NAMES[id]]);
const tabsNow = ({ modules }) => modules.filter(({ ownTab }) => ownTab).map(({ id }) => id);

const PROGRAMS = { claude: 'Claude Code', codex: 'Codex' };
const COMPANIES = { claude: 'Anthropic', codex: 'OpenAI' };
/** A model on this computer, or on one in the person's own network. Like `staysLocal` in modules/ai/providers.mjs. */
const isCloud = (choice) => Boolean(choice) && (choice.type === 'cli' || (choice.type === 'api' && !(choice.address && isOwnNetwork(new URL(choice.address).hostname))));
/** What stays on this computer must not go to a company because an agent asked. */
const onlyFromCloud = ({ config }, choice) => {
  if (choice && !isCloud(config.ai)) throw invalid(`This would send what the person reads to the cloud, and now it does not go there. Only the person can choose that, in Counterphase: ${directionTo('ai.use')}.`);
};
/** Only an AI of a program on this computer. A key or an address is for the person, in Settings. */
const aiKind = (canBeNone) => ({
  values: [...Object.entries(CLI_MODELS).flatMap(([cli, models]) => [cli, ...models.map((model) => `${cli} ${model}`)]), ...(canBeNone ? ['none'] : [])],
  read(text) {
    const words = text.toLowerCase().split(/\s+/);
    if (canBeNone && words.join() === 'none') return null;
    const [cli, model = 'default', ...more] = words;
    if (more.length || !Object.hasOwn(CLI_MODELS, cli) || (model !== 'default' && !CLI_MODELS[cli].includes(model))) throw invalid(`Use one of: ${this.values.join(', ')}. The person chooses another AI in ${directionTo('ai.use')}.`);
    return { type: 'cli', cli, model };
  },
  say(choice) {
    if (!choice?.type || choice.type === 'none') return 'None';
    return [PROGRAMS[choice.cli] || choice.provider || choice.server || 'Another AI', choice.model && choice.model !== 'default' ? choice.model : ''].filter(Boolean).join(', ');
  },
});

const SUGGESTED = [
  {
    id: 'addSource', rows: ['feed.sources'], title: 'Add a source', about: 'A web address or account name. Nothing is contacted before the person adds it', group: 'ask', read: (text) => text, special: 'address',
  },
  {
    id: 'removeSource', rows: ['feed.sources'], title: 'Stop following', about: 'The id from “following” in list_sources', group: 'ask', read: (text) => text, special: 'source',
    send: (id) => ['POST', '/api/sources/remove', { id }],
  },
  {
    id: 'rule', rows: ['you.rules'], title: 'Rules', about: 'One sentence, such as “Show me less of NAME unless DESCRIPTION”. Also to mute something. Send it on its own', group: 'ask', read: (text) => text, special: 'rule',
  },
  {
    id: 'goal', rows: ['you.goals'], title: 'Goals', about: 'A plain-words ordering goal, such as “less news, more from my friends”. Previewed and confirmed only by the person. Send it on its own', group: 'ask', read: (text) => text, special: 'goal',
  },
  {
    id: 'modules', rows: ['modules.list'], title: 'Parts of Counterphase', about: 'Names are switched on. With - in front, such as -podcasts, one is switched off', group: 'ask', needs: 'modules',
    values: READY.map(([id]) => id), ...several(nameFrom(READY)), get: ({ modules }) => modules.filter(({ on }) => on).map(({ id }) => id), say: (ids) => listOf(ids.map((id) => MODULE_NAMES[id])), word: listOf, special: 'modules',
  },
  {
    id: 'ownTabs', rows: ['modules.list'], title: 'Parts with their own tab', about: 'Names get a tab of their own. With - in front one goes back to Feed', group: 'ask', needs: 'modules',
    values: TABS.map(([id]) => id), ...several(nameFrom(TABS)), get: tabsNow, say: (ids) => listOf(ids.map((id) => MODULE_NAMES[id])), word: listOf,
    settle: (now, { add, remove }) => TABS.map(([id]) => id).filter((id) => add.includes(id) || (tabsNow(now).includes(id) && !remove.includes(id))),
    send: (ids, { modules }) => ['POST', '/api/choices/modules', { modules: modules.map(({ ready: _ready, ...one }) => ('ownTab' in one ? { ...one, ownTab: ids.includes(one.id) } : one)) }],
  },
  ask('aiWorks', 'ai.when', 'When your AI works', 'ai', 'mode', oneOf([['background', 'In the background'], ['open', 'When I open something'], ['off', 'Paused']]), '/api/ai/settings'),
  {
    id: 'mainAi', rows: ['ai.use', 'ai.choice'], title: 'Which AI you use', group: 'ask', needs: 'config', ...aiKind(false), get: ({ config }) => config.ai ?? null, allow: onlyFromCloud,
    note: ({ cli }) => `What you read, and the mail and calendars that you allow, then go to ${COMPANIES[cli]}.`,
    send: (choice) => ['POST', '/api/ai/choices', { use: 'main', choice }],
  },
  {
    id: 'backupAi', rows: ['ai.choice'], title: 'Backup of your AI', group: 'ask', needs: 'config', ...aiKind(true), get: ({ config }) => config.aiBackup ?? null, allow: onlyFromCloud,
    note: (choice) => (choice ? `When your AI cannot answer, what you read, and the mail and calendars that you allow, go to ${COMPANIES[choice.cli]}.` : ''),
    send: (choice) => ['POST', '/api/ai/choices', { use: 'backup', choice }],
  },
  { id: 'aiHelpsFind', rows: ['ai.find'], title: 'Look further in Find', about: 'Whether it looks further by itself. Each browser has its own', group: 'ask', needs: 'ai', ...onOff, isInBrowser: true },
  {
    id: 'pauseLearning', rows: ['you.pause'], title: 'Pause learning', about: 'Until a day, such as 2027-01-05. Only the person goes on earlier', group: 'ask', needs: 'ai', special: 'pause',
    read: (text) => new Date(`${readDay(text)}T00:00`).getTime(), get: ({ ai }) => ai.learningPause ?? null, say: (pause) => (pause ? (pause.until ? `Until ${new Date(pause.until).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}` : 'Paused') : 'No'),
  },
  { id: 'notifications', rows: ['brief.notifications'], title: 'Notifications', about: 'For events and reminders. Each browser has its own', group: 'ask', ...onOff, isInBrowser: true },
  ask('keepReadMail', 'mail.listDays', 'Show read mail for', 'limits', 'mailDays', days([2, 3, 5, 7, 14, 30]), '/api/keep/limits', { about: 'Days', note: 'Older mail leaves the lists. It stays in your mailbox.' }),
  ask('keepItems', 'feed.keepDays', 'Keep items for', 'limits', 'feedDays', days([2, 3, 5, 7, 14, 30]), '/api/keep/limits', { about: 'Days. Items that were not saved are deleted after that', note: 'Articles, videos and posts. Three days later they are deleted, unless you saved them.' }),
  ask('fullInbox', 'mail.fullInbox', 'Sync entire Inbox', 'mail', 'fullInbox', onOff, '/api/mail/settings'),
  ask('fetchMail', 'mail.days', 'How much mail to fetch', 'mail', 'days', days([30, 90, 365]), '/api/mail/settings', { about: 'Days' }),
  ask('archiveButton', 'mail.done', 'When I archive', 'mail', 'done', oneOf([['archive', 'Archive'], ['bin', 'Delete', 'delete']]), '/api/mail/settings'),
  ask('asksBeforeArchiving', 'mail.section', 'Ask before archiving “Needs a reply”', 'mail', 'asksSection', onOff, '/api/mail/settings'),
  ask('marksMailRead', 'mail.read', 'Mark as read when opened', 'mail', 'marksRead', onOff, '/api/mail/settings'),
  {
    id: 'mailPictures', rows: ['mail.pictures'], title: 'Pictures in mail', group: 'ask', needs: 'mail',
    ...oneOf([['ask', 'Ask each time'], ['load', 'Always show']]),
    get: ({ mail }) => (mail.asksPictures === false ? 'load' : 'ask'),
    send: (value) => ['POST', '/api/mail/settings', { asksPictures: value === 'ask' }],
    note: (value) => (value === 'load' ? 'Pictures load by themselves, which can tell senders you’ve read their mail.' : ''),
  },
  {
    id: 'mailSignAs', rows: ['mail.signAs'], title: 'Sign mail as', about: 'Name put at the end of mail written here, or none', group: 'ask', needs: 'mail',
    read(text) {
      if (/^none$/i.test(text)) return '';
      const name = cleanLine(text, 80);
      if (!name || name.length > 80 || /[<>]|:\/\//.test(name) || looksLikeSecret(name)) throw invalid('Give a short closing name (up to 80 characters, no links), or none.');
      return name;
    },
    get: ({ mail }) => mail.signAs || '',
    say: (value) => value || 'None',
    word: (value) => value || 'none',
    note: (value) => (value ? `Your mail will be signed as ${value}.` : ''),
    send: (value) => ['POST', '/api/mail/settings', { signAs: value }],
  },
  ask('eventAlert', 'brief.alert', 'Alert for new events', 'calendar', 'alert', oneOf([[null, 'None', 'none'], ...[5, 10, 15, 30, 60].map((n) => /** @type {[number, string]} */ ([n, n === 60 ? '1 hour before' : `${n} minutes before`]))]), '/api/calendar/settings', { about: 'Minutes before' }),
  ask('weekStart', 'brief.weekStart', 'The week starts on', 'calendar', 'weekStart', oneOf([['locale', 'As in your country', 'country'], ['monday', 'Monday'], ['sunday', 'Sunday']]), '/api/calendar/settings'),
  {
    id: 'backups', rows: ['data.backup'], title: 'Daily backup', group: 'ask', needs: 'backups', ...onOff,
    get: ({ backups }) => backups.on !== false,
    send: (value) => ['POST', '/api/keep/backups/settings', { on: value }],
    note: (value) => (value ? '' : 'Counterphase will stop making a daily backup on this computer.'),
  },
  {
    id: 'updateCheck', rows: ['general.updateCheck'], title: UPDATE_WORDS.autoCheckTitle, group: 'ask', needs: 'updates', ...onOff,
    get: ({ updates }) => Boolean(updates.enabled),
    note: (value) => (value ? '' : 'Counterphase will stop checking for new versions.'),
    send: (value) => ['POST', '/api/updates/settings', { enabled: value }],
  },
  {
    id: 'updateInterval', rows: ['general.updateInterval'], title: UPDATE_WORDS.intervalTitle, group: 'ask', needs: 'updates',
    ...oneOf(UPDATE_INTERVAL_CHOICES.map(({ value, label }) => [Number(value), label, value])),
    get: ({ updates }) => updates.intervalHours || 6,
    send: (value) => ['POST', '/api/updates/settings', { intervalHours: value }],
  },
  ask('explorePlaces', 'you.explore', 'New sources in the Brief', 'ai', 'explorePlaces', oneOf([[0, '0 of 15 (off)', '0'], [1, '1 of 15', '1'], [2, '2 of 15 (default)', '2'], [3, '3 of 15', '3'], [4, '4 of 15', '4']]), '/api/ai/settings', { get: ({ ai }) => ai.explorePlaces ?? 2 }),
  {
    id: 'agentSorting', rows: ['ai.sortingBudget'], title: 'Automatic requests', about: 'Automatic requests each day: off, low (24), standard (72), high (144) or unlimited. Questions in Ask are counted separately.', group: 'ask', needs: 'ai',
    values: [...USAGE_LEVEL_ORDER],
    read(text) {
      const key = cleanLine(String(text || ''), 40).toLowerCase();
      if (Object.hasOwn(USAGE_LEVEL_PRESETS, key)) return { preset: key };
      if (/^\d+$/.test(key)) {
        const limit = Number(key);
        if (Number.isInteger(limit) && limit >= 0 && limit <= 200) {
          const migrated = migrateUsageLevel({ agentSortingBudget: limit });
          return migrated.preset === 'custom' ? { preset: 'custom', limit: migrated.limit } : { preset: migrated.preset };
        }
      }
      throw invalid(`Use one of: ${USAGE_LEVEL_ORDER.join(', ')}.`);
    },
    get: ({ ai }) => migrateUsageLevel(ai),
    say: formatUsageLevel,
    word: (level) => (level?.preset === 'custom' ? String(level.limit) : level?.preset || 'standard'),
    send: (value) => ['POST', '/api/ai/settings', { usageLevel: value }],
  },
  {
    id: 'localLabels', rows: ['you.labels'], title: 'Labels', group: 'ask', needs: 'ai', ...onOff,
    get: ({ ai }) => !ai.localLabels?.off,
    send: (value) => ['POST', '/api/ai/labels/off', { off: !value }],
  },
  {
    id: 'learningOff', rows: ['you.learningOff'], title: 'Turn learning off', group: 'ask', needs: 'ai', ...onOff,
    get: ({ ai }) => Boolean(ai.learningOff),
    send: (value) => ['POST', '/api/ai/learning/off', { off: value }],
    note: (value) => (value ? 'Counterphase stops learning and sorts without what it has learnt. Your topics and rules stay.' : ''),
  },
  ask('journal', 'brief.journal', 'Journal', 'journal', 'enabled', onOff, '/api/journal/settings', { get: ({ journal }) => Boolean(journal.enabled) }),
  ask('journalWindow', 'brief.journalWindow', 'When Journal appears', 'journal', 'window', oneOf([['all', 'All day'], ['morning', 'Morning'], ['afternoon', 'Afternoon'], ['evening', 'Evening']]), '/api/journal/settings', { get: ({ journal }) => journal.window || 'all' }),
  ask('journalPrompt', 'brief.journalPrompt', 'Journal question of the day', 'journal', 'showPrompt', onOff, '/api/journal/settings', { get: ({ journal }) => journal.showPrompt !== false }),
  { id: 'dictation', rows: ['general.dictation'], title: 'Dictation', about: 'Microphone in text fields. Each browser has its own', group: 'ask', ...onOff, isInBrowser: true, note: (value) => (value ? 'Uses your microphone in this browser when you dictate.' : '') },
  { id: 'dictationTidy', rows: ['general.dictationTidy'], title: 'Tidy what I say', about: 'Tidy up filler words or keep exact words. Each browser has its own', group: 'ask', ...oneOf([['tidy', 'Tidy up what I say'], ['raw', 'Exactly as I said it']]), isInBrowser: true },
  {
    id: 'weatherPlace', rows: ['modules.weather'], title: 'Weather', about: 'A town, such as “Lyon, France”, or none', group: 'ask', needs: 'brief', special: 'town', isPersonal: true,
    note: (town) => (town ? 'Only when you say yes, the name of the town goes to Open-Meteo, to find it.' : ''),
    read: readTown, get: (now) => now.brief.place, say: (place) => (typeof place === 'string' ? place : place ? [place.name, place.region].filter(Boolean).join(', ') : 'No place'),
  },
  ask('firstName', 'brief.name', 'Your first name', 'brief', 'name', {
    read(text) {
      const name = cleanLine(text, 100);
      // It stands in the greeting, so it may be nothing that reads like a sentence.
      if (!/^\p{L}[\p{L}\p{M}'’ -]{0,39}$/u.test(name) || name.split(/\s+/).length > 4) throw invalid('Give only a first name: letters, spaces, hyphens and apostrophes, at most 40.');
      return name;
    },
    say: (name) => name || 'None',
  }, '/api/brief/choices', { about: 'For the greeting', isPersonal: true }),
  ask('birthday', 'brief.days', 'Your birthday', 'brief', 'birthday', {
    read(text) {
      if (/^none$/i.test(text)) return '';
      const [, month, day] = /^(?:\d{4}-)?(\d\d)-(\d\d)$/.exec(text) || [];
      if (!month) throw invalid('Write the month and the day, such as 05-24, or none.');
      return readDay(`2028-${month}-${day}`).slice(5);
    },
    say: (value) => (value ? new Date(`2028-${value}T12:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' }) : 'None'),
  }, '/api/brief/choices', { about: 'Month and day, such as 05-24', isPersonal: true }),
  {
    id: 'celebrates', rows: ['brief.days'], title: 'Days to mark', about: 'Names are added. With - in front one goes away', group: 'ask', needs: 'brief', isPersonal: true,
    values: CELEBRATIONS.map(([id]) => id), ...several(nameFrom(CELEBRATIONS)), get: (now) => now.brief.days, say: (ids) => listOf(ids.map((id) => CELEBRATIONS.find(([one]) => one === id)?.[1])),
    settle: (now, { add, remove }) => CELEBRATIONS.map(([id]) => id).filter((id) => add.includes(id) || (now.brief.days.includes(id) && !remove.includes(id))),
    send: (value) => ['POST', '/api/brief/choices', { days: value }],
  },
  {
    id: 'startsWithComputer', rows: [], title: 'Start with the computer', group: 'ask',
    where: 'Ask the person in this conversation. After a yes, run the script of the Counterphase skill with “service install”. “service uninstall” stops it.',
  },
  { id: 'updates', rows: ['general.about'], title: 'Updates', group: 'ask', where: `Ask the person first; updates run through the Counterphase skill or ${directionTo('general.about')}.` },
  { id: 'browsers', rows: ['general.browser'], title: 'Remembered browsers', group: 'ask', where: `Ask the person to manage browsers in ${directionTo('general.browser')}.` },
  { id: 'log', rows: ['data.changes', 'data.history', 'privacy.mailChanges'], title: 'Recently changed and the history', group: 'ask', where: `Ask the person to check or undo in ${directionTo('data.changes')}, or ${directionTo('data.history')}.` },
  { id: 'setup', rows: ['general.setup'], title: 'Open Setup again', group: 'ask', where: `Ask the person to run setup again in ${directionTo('general.setup')}.` },
  { id: 'speechModel', rows: ['general.speechModel'], title: 'Speech on this computer', group: 'ask', where: `Ask the person to download or remove it in ${directionTo('general.speechModel')}.` },
  { id: 'briefParts', rows: ['brief.parts'], title: 'Parts of the Brief', group: 'ask', where: 'Ask the person to reorder or hide parts with the three dots on the Brief.' },
  { id: 'calendars', rows: ['brief.calendars', 'brief.newReminders', 'brief.newIn', 'brief.lists'], title: 'Which calendars and lists show', group: 'ask', where: `Ask the person to choose calendars and lists in ${directionTo('brief.calendars')}.` },
  { id: 'whatWasLearnt', rows: ['you.learning', 'you.felt', 'you.hidden'], title: 'What Counterphase has learnt', group: 'ask', where: `Ask the person to review or forget items in ${directionTo('you.learning')}.` },
  { id: 'algorithmFiles', rows: ['you.overrides'], title: 'Edit the ordering as a file', group: 'ask', where: `Use propose_override; the person confirms in ${directionTo('you.overrides')}.` },
  { id: 'favouritesRankHigher', rows: ['feed.favouritesRankHigher'], title: 'Favourites rank higher', about: 'Whether items from starred favourites move up within their group while still sorted', group: 'ask', where: `Ask the person to switch it in ${directionTo('feed.favouritesRankHigher')}.` },
];

// ---- Only the person ------------------------------------------------------------------------------

/** How a refusal begins. A list of settings says it once, over all of them. */
export const ONLY_PERSON = 'Only the person can change this, in Counterphase: ';

/**
 * The person is sent to the first of the rows, in the words the page has for it.
 * @param {string} id @param {string[]} rows @param {string} title
 * @param {{ before?: string, after?: string, instead?: string }} [more]  What stands before and after the direction,
 *   or instead of it for what has no row.
 */
const never = (id, rows, title, { before = '', after = '', instead = '' } = {}) => ({ id, rows, title, group: /** @type {const} */ ('never'), where: `${ONLY_PERSON}${before}${instead || directionTo(rows[0])}${after}.` });

const PERSON_ONLY = [
  never('mailTabMarker', ['mail.tabMarker'], 'Show a dot on the browser tab'),
  never('accounts', ['mail.accounts'], 'Mail and calendar accounts'),
  never('monthlyApiLimit', ['usage.monthly'], 'Monthly limit'),
  never('keys', ['ai.keys'], 'Keys'),
  never('whatAgentsRead', ['privacy.agents'], 'What your agent or AI may read, such as mail'),
  never('socialAccounts', ['feed.socialAccounts'], 'Bluesky and Mastodon'),
  never('askMemory', ['ai.memory'], 'Ask may read Claude Code’s memory'),
  never('askSeesScreen', ['ai.screen'], 'Ask may read this page'),
  never('privateItems', ['privacy.items'], 'Private items', { before: 'the lock of an item, or ' }),
  never('mailAttachFolders', ['mail.attachFolders'], 'Folders agents may attach files from', { after: '. Only the person chooses which folders an agent may read' }),
  never('sendingAndDeleting', [], 'Yes to sending or deleting', { instead: 'the question that Counterphase shows each time' }),
  never('phone', ['general.phone'], 'Pairing an iPhone', { after: ', or `counterphase phone` in a terminal' }),
  never('whereDataGoes', ['privacy.where'], 'Where your data goes'),
  ...LABS.map(({ id, title }) => never(id, [`labs.${id}`], title)),
  never('agents', ['privacy.connected'], 'Names and rights of agents'),
  never('taskApps', ['integrations.taskApps'], 'Reminders and tasks'),
  never('readLanguages', ['mail.readLanguages'], 'Languages I read'),
  never('agentSessions', ['privacy.sessions'], 'Agent sessions'),
  never('deleteData', ['data.deleteAll', 'data.storage'], 'Deleting data'),
  never('backupRestoreExport', ['data.restore', 'data.export'], 'Restore or export backups'),
  never('cardTints', ['modules.cardTints'], 'Colour cards by type', { after: '. Each browser has its own' }),
  never('x', ['feed.x'], 'X', { after: '. It costs money' }),
  never('shareTasks', ['brief.work'], 'Tasks and projects', { after: '. Once that is on, the tasks themselves go through update_work' }),
  never('peopleRecord', ['you.people'], 'People'),
  never('favouritesList', ['feed.favouritesList'], 'Your favourites'),
  never('replacesSeen', ['feed.replacesSeen'], 'Move down what I skip'),
  never('labelRules', ['you.labelRules'], 'Label rules'),
  never('learningReset', ['you.learningReset'], 'Reset learning'),
  never('resortPlaces', ['you.resort'], 'Re-sort Feed and Mail', { after: '. Re-sorting uses AI requests' }),
  never('journalFiles', ['brief.journalFiles'], 'Where entries are kept', { after: '. It writes files on this computer' }),
  never('journalShare', ['brief.journalShare'], 'Let your agent read your journal', { after: '. Your journal is private by default' }),
  never('notesFolder', ['data.notesFolder'], 'Notes folder', { after: '. It writes files on this computer' }),
];

/** @type {readonly any[]} */
export const SETTINGS = Object.freeze([...AT_ONCE, ...SUGGESTED, ...PERSON_ONLY]);

/** Rows of the page that are no setting: they show something, or do something once. */
export const NO_SETTING = Object.freeze(['general.navigation', 'general.replyCount', 'widgets.glance', 'privacy.privateNotes', 'general.whatItDoes', 'general.projects', 'modules.agent', 'modules.changes', 'ai.usage', 'ai.grokUsage', 'feed.refresh', 'feed.youtubeWindow', 'data.kept', 'data.snapshot', 'data.demo']);

/** What an agent without a name may change: what `change_page` always allowed, and nothing more. */
export const WITHOUT_NAME = Object.freeze(['appearance', 'textSize', 'sectionsFirst', 'hiddenSections']);

const plain = (text) => String(text).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
/** By its name for agents, by its title or by its place on the page. */
export function settingOf(name) {
  const key = plain(name);
  return SETTINGS.find(({ id }) => plain(id) === key) || SETTINGS.find(({ title }) => plain(title) === key) || SETTINGS.find(({ rows }) => rows.length === 1 && plain(rows[0]) === key);
}

/** In this order, each once. */
function readNames(text, list) {
  const { add, remove } = several(nameFrom(list)).read(text);
  if (remove.length) throw invalid('Give only the names to put in front.');
  return add;
}

function atMost(max, list) {
  if (list.length > max) throw invalid(`Up to ${max} fit. Take one away first, with - in front of its name.`);
  return list;
}
