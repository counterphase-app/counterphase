import { hasGrokUsage } from './grokUsage.js';
import { PHONE_APP_AVAILABLE } from '../../shared/release.js';
import { ticksOf } from '../../shared/occasions.js';
import { AMOUNT_HELP, DENSITIES, densityOf, overallAmountOf } from '../../frame/view.js';
import { TREES } from '../../panel/bonsai/care.js';
import { widgetsFor } from '../../panel/widgets.js';
import { choicesOf } from '../brief/settings.js';
import { hiddenPartNames, hidePart } from '../brief/parts.js';
import { JOURNAL_WINDOWS } from '../journal/views.js';
import { countTasks } from '../work/views.js';
import { CALENDAR_SETTINGS } from '../calendar/settings.js';
import { MAIL_LOG_SETTING, MAIL_SETTINGS } from '../mail/settings.js';
import { SPEEDS } from '../../player/state.js';
import { DICTATION_SETTINGS } from '../../shared/dictation/settings.js';
import {
  AGENT_SORTING_HELP,
  AGENT_SORTING_TITLE,
  formatUsageLevel,
  parseUsageLevelKey,
  usageLevelFromStatus,
  usageLevelKey,
  usageLevelOptions,
  WITHOUT_AI_LABEL,
} from '../../shared/agentFirst.js';
import { PRIVATE_NOTE } from '../../shared/privacy.js';
import { fontOf, FONTS, WIDTHS } from '../../reader/look.js';
import { appearanceOf, looksOf, SAME_AS_DEVICE, AVAILABLE_THEMES, currentLook } from '../../shared/themes.js';
import { DATA_SETTINGS, FEED_DAYS, MAIL_DAYS } from '../keep/settings.js';
import { hiddenItems } from '../algorithm/ruleViews.js';
import { pauseTime } from '../algorithm/suggestions.js';
import { FOCUS_TIMER_OPTIONS, OVERALL_AMOUNTS, OVERALL_TITLE } from '../../state/viewSettings.js';
import { shortcutLabelOf } from '../../shared/shortcuts.js';
import { RELEASE_STAGE, UPDATE_INTERVAL_CHOICES, UPDATE_WORDS } from '../../shared/updates.js';
import { ANSWERS } from './answers.js';
import { goesTo } from './where.js';
import { isLabOn, LABS } from '../../shared/labs.js';

/** The sections of Settings, in their order. A section without a setting that does something now is not shown. */
export const SETTING_SECTIONS = Object.freeze([
  { id: 'general', title: 'General', icon: 'gear' },
  { id: 'accounts', title: 'Accounts & sources', icon: 'link' },
  { id: 'brief', title: 'Brief & Feed', icon: 'feed' },
  { id: 'mail', title: 'Mail & Agenda', icon: 'mail' },
  { id: 'you', title: 'Your priorities', icon: 'sliders' },
  { id: 'ai', title: 'AI & limits', icon: 'brief' },
  { id: 'privacy', title: 'Privacy & agents', icon: 'lock' },
  { id: 'data', title: 'Data & storage', icon: 'folder' },
]);

/**
 * What stands in each section, in the order of the page. `rows` are in view, `advanced` stand behind the one disclosure at
 * the end of the section. General also has Labs and About at the foot of what is in view. Every setting is here once.
 */
export const SECTION_ROWS = Object.freeze({
  general: {
    rows: ['general.showAmount', 'modules.theme', 'modules.lightLook', 'modules.darkLook', 'modules.textSize', 'brief.name', 'brief.notifications', 'mail.tabMarker', 'general.dictation', 'general.speechModel', 'widgets.glance', 'modules.widgets', 'general.setup'],
    labs: LABS.map(({ id }) => `labs.${id}`),
    about: ['general.about', 'general.updateCheck'],
    advanced: ['general.navigation', 'modules.cardTints', 'general.dictationTidy', 'general.browser', 'brief.density', 'mail.density', 'feed.density', 'general.replyCount', 'general.updateInterval',
      'modules.letters', 'modules.lines', 'modules.summaryOpen', 'modules.askBarOpen', 'modules.focus', 'modules.panel', 'modules.weather', 'modules.weatherColour', 'modules.clocks', 'modules.countdowns',
      'modules.list', 'modules.tree', 'modules.agent', 'modules.changes', 'general.whatItDoes', 'general.projects', 'shortcuts.keys'],
  },
  accounts: {
    rows: ['mail.accounts', 'integrations.taskApps', 'feed.sources', 'feed.favouritesList', 'feed.socialAccounts', 'feed.x', 'general.phone'],
    advanced: ['feed.favouritesRankHigher', 'feed.refresh'],
  },
  brief: {
    rows: ['brief.parts', 'brief.journal', 'brief.journalWindow', 'brief.journalPrompt', 'brief.journalFiles', 'brief.seasonal', 'brief.days', 'brief.work'],
    advanced: ['brief.greeting', 'feed.articles', 'feed.keepDays', 'brief.feedGrouping', 'feed.look', 'feed.lookDesktop', 'feed.trending', 'feed.speed', 'feed.youtubeWindow', 'feed.replacesSeen'],
  },
  mail: {
    rows: ['mail.read', 'mail.pictures', 'mail.signAs', 'mail.fullInbox', 'brief.calendars', 'brief.lists', 'brief.newIn', 'brief.newReminders', 'brief.alert'],
    advanced: ['mail.listDays', 'mail.days', 'mail.done', 'mail.section', 'mail.readLanguages', 'brief.weekStart'],
  },
  you: {
    rows: ['you.topics', 'you.less', 'you.rules', 'you.hidden', 'you.goals', 'you.people', 'you.learning', 'you.felt', 'you.pause', 'you.learningOff', 'you.learningReset'],
    advanced: ['you.resort', 'you.labels', 'you.labelRules', 'you.overrides', 'you.explore'],
  },
  ai: {
    rows: ['ai.use', 'ai.sortingBudget', 'ai.usage', 'ai.grokUsage', 'usage.monthly', 'ai.keys'],
    advanced: ['ai.find'],
  },
  privacy: {
    rows: ['privacy.items', 'privacy.privateNotes', 'privacy.agents', 'privacy.connected', 'mail.attachFolders', 'brief.journalShare', 'ai.memory', 'ai.screen', 'privacy.where', 'privacy.sessions'],
  },
  data: {
    rows: ['data.kept', 'data.storage', 'data.changes', 'privacy.mailChanges', 'data.history', 'data.backup', 'data.restore', 'data.export', 'data.notesFolder', 'data.snapshot', 'data.demo', 'data.deleteAll'],
  },
});

const isServer = (state) => Boolean(state.isServerMode);
const isDemo = (state) => !state.isServerMode && !state.isReadOnly;
const has = (placeId) => (state) => state.places.some(({ id }) => id === placeId);
const options = (list) => list.map(({ id, label }) => ({ value: id, label }));
const themeLook = (kind, title, synonyms) => ({
  id: `modules.${kind}Look`, title, note: '', synonyms,
  control: { kind: 'choice', options: options(AVAILABLE_THEMES.filter((theme) => theme.kind === kind)), value: (state) => currentLook(looksOf(state)[kind]), set: ({ store }, value) => store.setThemeLook(value) },
});
const countFollowed = ({ chosen }) => ['feeds', 'youtube', 'social', 'podcasts'].reduce((sum, id) => sum + (chosen?.sources?.[id] || 0), 0);
const PAUSES = [['no', 'No'], ['1', 'For a day'], ['7', 'For a week'], ['30', 'For 30 days'], ['until', 'Until I turn it on']];
const pausedUntil = ({ server }) => server.ai.learningPause?.until;
/** Of the AI that has least left. */
function leftOf({ server }) {
  const shares = server.ai.usage.ais.flatMap(({ windows = [] }) => windows).map(({ leftShare }) => leftShare).filter(Number.isFinite);
  return shares.length ? `${Math.round(Math.min(...shares) * 100)}% left` : 'Not known yet';
}
const open = (label, hook) => ({ kind: 'button', label, run: ({ hooks }) => hooks[hook]?.() });
const usageLevelOf = ({ server }) => usageLevelFromStatus(server?.ai);

const density = (placeId, title, synonyms, note = 'A list always offers the rest with one click.') => ({
  id: `${placeId}.density`,
  title,
  note,
  synonyms: ['less', 'fewer', 'calm', 'balanced', 'essentials', 'standard', 'more', 'short', 'long list', 'density', 'busy', 'quiet', ...synonyms],
  isShown: has(placeId),
  control: { kind: 'choice', options: options(DENSITIES), value: (state) => densityOf(state, placeId), set: ({ store }, value) => store.setDensity(placeId, value) },
});

/**
 * Every setting, once. The pages, the search and the web addresses all come from this table.
 *
 * `control` is a `choice`, a `switch`, a `button`, a `link`, or `custom` with its own HTML from customControls.js. `value` gives the
 * current value in words for the search. `isShown` leaves out what does nothing here.
 */
export const SETTINGS = Object.freeze([
  {
    id: 'general.showAmount', title: OVERALL_TITLE,
    note: (state) => OVERALL_AMOUNTS.find(({ value }) => value === overallAmountOf(state))?.note || 'Each place has its own amount. Choose one to set all three.',
    synonyms: ['minimal', 'minimalist', 'balanced', 'show more', 'less', 'more', 'amount', 'how much to show', 'overall', 'calm', 'density', 'busy', 'quiet'],
    control: {
      kind: 'choice',
      options: (state) => [...OVERALL_AMOUNTS, ...(overallAmountOf(state) === 'custom' ? [{ value: 'custom', label: 'Custom' }] : [])],
      value: overallAmountOf,
      set: ({ store }, value) => { if (value !== 'custom') store.setOverallAmount(value); },
    },
  },
  {
    id: 'general.navigation', title: 'Navigation',
    note: 'Choose where navigation appears in a wide window.',
    synonyms: ['sidebar', 'top bar', 'layout'],
    control: { kind: 'choice', options: options([{ id: 'top', label: 'Top bar' }, { id: 'sidebar', label: 'Left sidebar' }]),
      value: (state) => state.navigationLayout, set: ({ store }, value) => store.setNavigationLayout(value) },
  },
  {
    id: 'general.replyCount', title: 'Show how many replies are waiting',
    note: 'Show the count beside Mail in this browser.',
    synonyms: ['badge', 'number', 'mail'],
    isShown: (state) => has('mail'),
    control: { kind: 'switch', value: (state) => state.showReplyCount !== false, set: ({ store }, value) => store.setShowReplyCount(value) },
  },
  {
    id: 'general.browser', title: 'This browser', note: 'Stay signed in here, or forget the browsers you used.',
    synonyms: ['device', 'sign in', 'log in', 'remember', 'forget', 'link', 'session', 'stay signed in', 'log out'],
    isShown: isServer, control: open('Manage', 'openBrowser'),
  },
  {
    id: 'general.phone', title: 'iPhone',
    note: PHONE_APP_AVAILABLE ? 'Pair the app and see the same items on your phone.' : 'See the connection, turn it off or unpair.',
    synonyms: ['device', 'phone', 'pair', 'mobile', 'app', 'code', 'sync', 'tailscale', 'connect'],
    // Without an iPhone app, only for someone who turned the connection on in a terminal.
    isShown: (state) => Boolean(state.server?.phone) && (PHONE_APP_AVAILABLE || state.server.phone.state !== 'off'),
    value: ({ server }) => ({ off: 'Off', waiting: 'Not paired', connected: 'Connected', away: 'Not connected' })[server.phone.state] || 'Needs you',
    control: open('Manage', 'openPhone'),
  },
  {
    id: 'shortcuts.keys', title: 'Keyboard shortcuts', note: '',
    synonyms: ['keys', 'keyboard', 'hotkey', 'command', 'shortcut', 'remap', 'keybinding'],
    value: (state) => {
      const count = Object.keys(state.shortcuts || {}).length;
      return count ? `${count} changed` : 'Defaults';
    },
    control: { kind: 'custom', name: 'shortcuts' },
  },
  {
    // Deferred with the other entry points Marc set aside on 21 December (docs/DEFERRED.md).
    id: 'general.whatItDoes', title: 'What Counterphase can do', note: 'Explore Brief, Feed, Mail and Agenda.', isShown: () => false,
    synonyms: ['guide', 'features', 'help', 'tour', 'overview', 'what it can do', 'places', 'capabilities'],
    control: { kind: 'button', label: 'Open', action: 'open-what-it-does', run: ({ store }) => store.setSection('what-it-does') },
  },
  {
    id: 'general.projects', title: 'Projects', note: '',
    // Deferred (docs/DEFERRED.md).
    isShown: () => false,
    control: { kind: 'button', label: 'Open', run: ({ store }) => store.setSection('progress') },
  },
  ...DICTATION_SETTINGS,
  {
    id: 'general.setup', title: 'Open Setup again', note: 'Your current choices are filled in.',
    synonyms: ['setup', 'set up', 'start again', 'first use', 'welcome', 'begin', 'onboarding', 'steps', 'guide'],
    isShown: isServer, control: { kind: 'button', label: 'Go through the setup again', run: ({ store }) => void store.startAgain() },
  },
  {
    id: 'general.updateCheck', title: UPDATE_WORDS.autoCheckTitle, note: UPDATE_WORDS.autoCheckNote,
    synonyms: ['update', 'updates', 'version', 'automatic', 'check for updates', 'release'],
    isShown: (state) => Boolean(state.server?.updates?.applicable),
    control: { kind: 'switch', value: ({ server }) => Boolean(server.updates?.enabled), set: ({ store }, enabled) => void store.setUpdateSettings({ enabled }) },
  },
  {
    id: 'general.updateInterval', title: UPDATE_WORDS.intervalTitle, note: UPDATE_WORDS.intervalNote,
    synonyms: ['update', 'updates', 'interval', 'hours', 'frequency', 'check'],
    isShown: (state) => Boolean(state.server?.updates?.applicable && state.server.updates.enabled),
    control: {
      kind: 'choice',
      options: UPDATE_INTERVAL_CHOICES,
      value: ({ server }) => String(server.updates?.intervalHours || 6),
      set: ({ store }, value) => void store.setUpdateSettings({ intervalHours: Number(value) }),
    },
  },
  {
    id: 'general.about', title: RELEASE_STAGE ? `Counterphase · ${RELEASE_STAGE}` : 'Counterphase', note: 'Counterphase runs on this computer and collects no analytics. With a cloud model, shared text is sent to the cloud. Problem reports are never sent automatically.',
    synonyms: ['about', 'version', 'update', 'upgrade', 'new version', 'check for updates', 'help', 'bug', 'report a problem', 'request a feature', 'feature request', 'suggest an idea', 'something is broken', 'github', 'feedback', 'contact', 'question'],
    isShown: isServer, value: ({ server }) => {
      const version = server.updates?.currentVersion || server.version;
      const base = version ? `Version ${version}` : 'From a source folder';
      return RELEASE_STAGE ? `${base} · ${RELEASE_STAGE}` : base;
    },
    control: { kind: 'custom', name: 'about' },
  },
  {
    id: 'modules.list', title: 'What you see', note: 'Switch off what you do not use. The order here is the order in the menu and of the number keys.',
    synonyms: ['tabs', 'menu', 'sidebar', 'order', 'hide', 'show', 'remove', 'module', 'place', 'section', 'youtube', 'podcasts', 'social', 'calendar', 'notes', 'own tab', 'feed'],
    isShown: (state) => state.canCustomizeLayout, control: { kind: 'custom', name: 'modules' },
  },
  {
    id: 'modules.theme', title: 'Light or dark', note: '“Same as this device” turns dark when your device does.',
    synonyms: ['appearance', 'theme', 'dark mode', 'night', 'system', 'automatic', 'computer', 'colour', 'color', 'look'],
    control: {
      kind: 'choice', options: [{ value: SAME_AS_DEVICE, label: 'Same as this device' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }],
      value: appearanceOf, set: ({ store }, value) => store.setAppearance(value),
    },
  },
  themeLook('light', 'Light theme', ['light look', 'light', 'paper', 'latte', 'white', 'cream', 'warm', 'theme', 'colour', 'color', 'look']),
  themeLook('dark', 'Dark theme', ['dark look', 'dark', 'black', 'mocha', 'macchiato', 'graphite', 'night', 'theme', 'colour', 'color', 'look']),
  {
    id: 'modules.cardTints', title: 'Colour cards by type', note: 'Videos, podcasts and posts get a light colour in this browser.',
    synonyms: ['tint cards by kind', 'tint', 'background', 'cards by kind', 'feed cards', 'plain', 'neutral', 'accent'],
    isShown: (state) => isServer(state) && has('feed')(state),
    control: { kind: 'switch', value: ({ feed }) => feed.tintsCards, set: ({ store }, value) => store.setCardTints(value) },
  },
  {
    id: 'modules.textSize', title: 'Text size', note: 'Of what you read. The rest follows the text size of your browser.',
    synonyms: ['font', 'bigger', 'larger', 'small', 'read', 'zoom', 'letters'],
    control: { kind: 'choice', options: [{ value: 'normal', label: 'Normal' }, { value: 'large', label: 'Large' }], value: ({ readerScale }) => readerScale, set: ({ store }, value) => store.setReaderScale(value) },
  },
  {
    id: 'modules.letters', title: 'Typeface', note: 'For articles and mail.',
    synonyms: ['letters', 'font', 'serif', 'sans', 'typeface', 'read', 'book'],
    control: { kind: 'choice', options: options(FONTS), value: (state) => fontOf({ look: state.look }), set: ({ store }, value) => store.setLook({ font: value }) },
  },
  {
    id: 'modules.lines', title: 'Line length', note: 'For articles and mail.',
    synonyms: ['length of the lines', 'line length', 'width', 'column', 'narrow', 'wide', 'margin', 'read'],
    control: { kind: 'choice', options: options(WIDTHS), value: ({ look }) => look.width, set: ({ store }, value) => store.setLook({ width: value }) },
  },
  {
    id: 'modules.summaryOpen', title: 'Show AI summary open', note: 'Above what you open. Off: one line.',
    synonyms: ['ai summary', 'minimise', 'collapse', 'hide', 'summary', 'read'], isShown: isServer,
    control: { kind: 'switch', value: ({ summaryOpen }) => summaryOpen, set: ({ store }, value) => store.setSummaryOpen(value) },
  },
  {
    id: 'modules.askBarOpen', title: 'Show Ask bar open', note: 'Under what you open, with suggested questions. Off: a small button.',
    synonyms: ['ask', 'minimise', 'collapse', 'hide', 'questions', 'suggestions', 'chips', 'read'], isShown: isServer,
    control: { kind: 'switch', value: ({ askBarOpen }) => askBarOpen, set: ({ store }, value) => store.setAskBarOpen(value) },
  },
  {
    id: 'modules.focus', title: 'Focus timer', note: (state) => `Count up or choose a countdown. Press ${shortcutLabelOf(state.shortcuts, 'focus')} on an open item for Focus.`,
    synonyms: ['pomodoro', 'minutes', 'break', 'concentrate', 'clock', 'distraction', 'session'],
    isShown: (state) => !state.isReadOnly,
    control: { kind: 'choice', options: FOCUS_TIMER_OPTIONS.map(([minutes, label]) => ({ value: String(minutes), label })), value: ({ focus }) => String(focus.minutes), set: ({ store }, value) => store.setFocusMinutes(Number(value)) },
  },
  {
    id: 'modules.panel', title: 'Side panel', note: (state) => `Opens next to the page when there is room. The ${shortcutLabelOf(state.shortcuts, 'panel')} key does the same.`,
    synonyms: ['right', 'glance', 'widget', 'sidebar', 'column', 'summary'],
    control: { kind: 'switch', value: ({ panel }) => panel.opensByItself, set: ({ store }, value) => store.setPanelChoice(value) },
  },
  {
    id: 'modules.widgets', title: 'In the side panel', note: 'Drag a section by its name to move it.',
    synonyms: ['widget', 'glance', 'month', 'quick note', 'up next', 'continue', 'related', 'order'],
    value: (state) => `${widgetsFor(state).filter(({ id }) => state.panel.order.includes(id)).length} of ${widgetsFor(state).length}`, control: { kind: 'custom', name: 'widgets' },
  },
  {
    id: 'modules.weather', title: 'Weather', note: 'The forecast comes from Open-Meteo. They get the name or postcode that you search for here, and then only where the place is to about 10 kilometres, at most once an hour. For a British or Canadian postcode, its first half goes to Zippopotam.us instead. They see the internet address of your server, as every website does.',
    synonyms: ['postcode', 'zip', 'forecast', 'temperature', 'rain', 'sun', 'place', 'city', 'town', 'celsius', 'fahrenheit', 'location', 'open-meteo'],
    isShown: (state) => Boolean(choicesOf(state)), value: (state) => choicesOf(state).place?.name || 'No place', control: { kind: 'custom', name: 'weatherPlace' },
  },
  {
    id: 'modules.weatherColour', title: 'Colour the weather by conditions', note: 'The weather card in the side panel takes the colour of the sky: blue when it is clear, grey in rain, dark at night.',
    synonyms: ['weather', 'sky', 'gradient', 'blue', 'night', 'forecast', 'background', 'color', 'grey'],
    isShown: (state) => Boolean(choicesOf(state)),
    control: { kind: 'switch', value: (state) => choicesOf(state).weatherColour !== false, set: ({ store }, value) => void store.chooseForBrief({ weatherColour: value }) },
  },
  {
    id: 'modules.tree', title: 'Bonsai', note: 'It grows while you read and finish things here, and waits when you are away. Another tree keeps the growth.',
    synonyms: ['tree', 'plant', 'maple', 'juniper', 'cherry', 'water', 'grow'],
    isShown: (state) => Boolean(choicesOf(state)), value: (state) => TREES.find(({ id }) => id === choicesOf(state).tree)?.name || 'None', control: { kind: 'custom', name: 'trees' },
  },
  {
    id: 'modules.clocks', title: 'Clocks', note: 'The time in other cities, in the side panel.',
    synonyms: ['time zone', 'world clock', 'time', 'city', 'abroad'],
    isShown: (state) => Boolean(choicesOf(state)), value: (state) => choicesOf(state).clocks.map(({ name }) => name).join(', ') || 'None', control: { kind: 'custom', name: 'clocks' },
  },
  {
    id: 'modules.countdowns', title: 'Countdown', note: 'The days until something, in the side panel.',
    synonyms: ['days left', 'holiday', 'trip', 'until', 'date'],
    isShown: (state) => Boolean(choicesOf(state)), value: (state) => choicesOf(state).countdowns.map(({ name }) => name).join(', ') || 'None', control: { kind: 'custom', name: 'countdowns' },
  },
  {
    id: 'modules.agent', title: 'Layout from your agent', note: 'Look at a layout that your agent proposed, or paste one.',
    synonyms: ['json', 'proposal', 'customise', 'customize', 'config', 'import layout', 'agent'],
    isShown: (state) => state.canCustomizeLayout && !state.isServerMode,
    control: {
      kind: 'button', label: 'Open',
      run({ store }) {
        store.toggleCustomization(true);
        store.toggleCustomizationAdvanced(true);
      },
    },
  },
  {
    id: 'modules.changes', title: 'Latest changes', note: 'What you, or your agent, changed about the page.',
    synonyms: ['history', 'undo', 'reset', 'defaults', 'agent', 'back'],
    isShown: (state) => Boolean(state.server?.layout) || state.canUndoCustomization || state.isCustomized, control: { kind: 'custom', name: 'changes' },
  },
  {
    id: 'widgets.glance', title: 'Glance widgets', note: 'Choose widgets, their size, order and when they appear.',
    synonyms: ['widget', 'glance', 'panel'],
    isShown: isServer,
    control: { kind: 'button', label: 'Edit widgets', run: ({ store }) => {
      store.openPanel('glance');
      if (!store.getState().panel.editing) store.editGlance();
    } },
  },
  {
    id: 'ai.use', title: 'Your AI', note: 'Which AI does what, its backup, when it works and how much it may do in a day.',
    synonyms: ['claude', 'codex', 'model', 'limit', 'usage', 'tokens', 'cost', 'background', 'summaries', 'summary', 'agent', 'pause', 'backup', 'ollama', 'lm studio', 'local', 'gemini', 'chatgpt', 'intelligence', 'sorting'],
    isShown: (state) => Boolean(state.server?.ai),
    value: ({ server }) => {
      if (server.ai.roles?.withoutAi) return WITHOUT_AI_LABEL;
      if (server.ai.roles && (!server.ai.roles.sorting?.available || !server.ai.roles.intelligence?.available || server.ai.roles.assistant?.available === false)) return 'Needs you';
      return ({ working: 'Working', ready: 'On', off: 'Paused', none: 'Not connected', paused: 'Waiting', limit: 'On, daily limit reached' })[server.ai.state] || 'Needs you';
    },
    control: open('Manage', 'openAi'),
  },
  {
    id: 'ai.sortingBudget', title: AGENT_SORTING_TITLE, note: AGENT_SORTING_HELP(),
    synonyms: ['agent sorting', 'sorting limit', 'daily budget', 'daily calls', 'daily level', 'daily limit', 'usage level', 'automatic requests', 'low', 'standard', 'high', 'unlimited', 'off', 'sort', 'fallback', 'times a day'],
    isShown: (state) => Boolean(state.server?.ai),
    value: (state) => formatUsageLevel(usageLevelOf(state)),
    control: {
      kind: 'choice',
      options: (state) => usageLevelOptions(usageLevelOf(state)),
      value: (state) => usageLevelKey(usageLevelOf(state)),
      set: ({ store }, value) => void store.setAi('settings', { usageLevel: parseUsageLevelKey(value) }),
    },
  },
  {
    id: 'ai.usage', title: 'Usage and limits', note: 'See what Counterphase used and when your plan limits reset.',
    synonyms: ['claude', 'codex', 'usage', 'limit', 'allowance', 'left', 'remaining', 'session', 'week', 'cost', 'tokens', 'reset', 'credit', 'spend'],
    isShown: (state) => Boolean(state.server?.ai?.usage), value: leftOf, control: { kind: 'custom', name: 'aiUsage' },
  },
  {
    id: 'ai.grokUsage', title: 'Grok usage',
    synonyms: ['x', 'xai', 'grok', 'usage', 'cost', 'spend', 'balance'],
    isShown: (state) => hasGrokUsage(state.server?.x), control: { kind: 'custom', name: 'grokUsage' },
  },
  {
    id: 'usage.monthly', title: 'Monthly limit', note: 'For AI you pay by use, in US dollars. Empty means no limit.',
    synonyms: ['monthly api limit', 'api limit', 'budget', 'spending', 'dollars'],
    isShown: (state) => Boolean(state.server?.ai),
    control: { kind: 'custom', name: 'aiMonthly', inSearch: true },
  },
  {
    id: 'ai.keys', title: 'Keys', note: 'For AI you pay by use.',
    synonyms: ['keys and monthly amount', 'api', 'key', 'openai', 'anthropic', 'gemini', 'openrouter', 'budget', 'money', 'price', 'cost', 'limit', 'pay', 'own address', 'server'],
    isShown: (state) => Boolean(state.server?.ai), value: ({ server }) => (server.ai.usage?.budget ? `$${server.ai.usage.budget.monthly} a month` : ''), control: { kind: 'button', label: 'Manage', run: ({ hooks }) => hooks.openAi?.('keys') },
  },
  {
    id: 'ai.find', title: 'Look further in Find', note: 'Your AI searches on when the first results are vague. Off: only when you ask.',
    synonyms: ['your ai helps to find', 'search', 'smart', 'find', 'automatic', 'look further'],
    isShown: (state) => Boolean(state.server?.ai), control: { kind: 'switch', value: (state) => state.find.startsItself, set: ({ store }, value) => store.setFindHelp(value) },
  },
  {
    id: 'ai.memory', title: 'Ask may read Claude Code’s memory', note: 'With a cloud model, what it reads goes to the cloud. Ask says when it used it.',
    synonyms: ['your agent’s memory in ask', 'ask', 'remember', 'memory', 'claude', 'context', 'conversation'],
    isShown: (state) => Boolean(state.server?.ask), control: { kind: 'switch', value: (state) => state.server.ask.memory, set: ({ store }, value) => void store.setAskMemory(value) },
  },
  {
    id: 'ai.screen', title: 'Ask may read this page', note: 'The Counterphase page you are on, never private items.',
    synonyms: ['ask sees your screen', 'ask', 'context', 'this', 'look', 'open item', 'selection'],
    isShown: (state) => Boolean(state.server?.ask), control: { kind: 'switch', value: (state) => state.ask.seesScreen, set: ({ store }, value) => store.setAskScreen(value) },
  },
  {
    id: 'mail.accounts', title: 'Mail and calendar accounts', note: 'Connect or remove an account, and choose what your agent may read.',
    synonyms: ['gmail', 'google', 'outlook', 'microsoft', 'imap', 'icloud', 'add', 'password', 'connect mail', 'inbox', 'sign in', 'check mail', 'reconnect', 'mail folders'],
    isShown: (state) => Boolean(state.server?.mail),
    value: ({ server }) => (server.mail.needAttention ? 'Needs you' : server.mail.accounts ? `${server.mail.accounts} connected` : 'Connect mail'),
    control: open('Manage', 'openMail'),
  },
  MAIL_DAYS,
  // The same choice sets how strict sorting is, see server/modules/ai/selectivity.mjs. Words: words-first-run-2-2026-12-20.md, section 5.
  density('mail', 'How much Mail shows', ['mails', 'inbox', 'strict', 'selective'], 'Also sets how strict sorting is. The rest is always one click away.'),
  ...MAIL_SETTINGS,
  density('brief', 'How much the Brief shows', ['today', 'front page', 'morning', 'how much the brief shows'], AMOUNT_HELP),
  {
    id: 'brief.work', title: 'Tasks and projects', note: 'Everything you’re working on with your agent.',
    synonyms: ['to do', 'today', 'project', 'agent', 'claude code', 'codex', 'list', 'plan', 'share'],
    isShown: (state) => Boolean(state.server?.work), value: (state) => (state.server.work.isUsed ? `${countTasks(state) || 'No'} open` : 'Not used yet'), control: { kind: 'custom', name: 'work' },
  },
  {
    id: 'brief.parts', title: 'Parts of the Brief', note: 'Move them on the Brief itself, with the three dots beside each name.',
    synonyms: ['show the brief', 'prepare brief', 'section', 'order', 'hide', 'show', 'move', 'needs you', 'today', 'projects', 'pinned', 'calendar', 'feed'],
    isShown: (state) => Boolean(choicesOf(state)), value: (state) => hiddenPartNames(state), control: { kind: 'custom', name: 'briefParts' },
  },
  {
    id: 'brief.feedGrouping', title: 'From your feed', note: 'Show articles, videos and podcasts in three groups or as one list.',
    synonyms: ['read', 'watch', 'listen', 'groups', 'one list', 'feed', 'brief'],
    isShown: (state) => Boolean(choicesOf(state)),
    control: { kind: 'choice', options: [{ value: 'groups', label: 'Read, Watch, Listen' }, { value: 'list', label: 'One list' }], value: (state) => choicesOf(state).feedGrouping || 'groups', set: ({ store }, value) => void store.chooseForBrief({ feedGrouping: value }) },
  },
  {
    id: 'brief.journal', title: 'Journal', note: 'A quiet daily field in your Brief. Private on this computer by default.',
    synonyms: ['diary', 'journal', 'write', 'daily', 'reflection', 'private'],
    isShown: (state) => Boolean(state.server?.journal),
    control: {
      kind: 'switch',
      value: (state) => Boolean(state.server.journal.enabled),
      set: ({ store }, enabled) => {
        void store.setJournalSettings({ enabled });
        if (enabled && choicesOf(store.getState())?.parts?.hidden?.includes('journal')) {
          void store.chooseForBrief({ parts: hidePart(store.getState(), 'journal', false) });
        }
      },
    },
  },
  {
    id: 'brief.journalWindow', title: 'When Journal appears', note: 'Choose when the Journal field is shown in your Brief.',
    synonyms: ['journal', 'morning', 'afternoon', 'evening', 'all day', 'time'],
    isShown: (state) => Boolean(state.server?.journal?.enabled),
    control: {
      kind: 'choice',
      options: JOURNAL_WINDOWS,
      value: (state) => state.server.journal.window || 'all',
      set: ({ store }, window) => void store.setJournalSettings({ window }),
    },
  },
  {
    id: 'brief.journalPrompt', title: 'Journal question of the day', note: 'Show one quiet question above the field, or leave it blank.',
    synonyms: ['journal', 'prompt', 'question'],
    isShown: (state) => Boolean(state.server?.journal?.enabled),
    control: { kind: 'switch', value: (state) => state.server.journal.showPrompt !== false, set: ({ store }, showPrompt) => void store.setJournalSettings({ showPrompt }) },
  },
  {
    id: 'brief.journalFiles', title: 'Where entries are kept', note: 'Choose whether to keep a copy of your journal as daily Markdown files on this computer, open the folder or export.',
    synonyms: ['journal', 'files', 'folder', 'markdown', 'obsidian', 'export', 'copy', 'backup', 'where', 'saved'],
    isShown: (state) => Boolean(state.server?.journal?.enabled),
    value: (state) => (state.server.journal.copyToFiles && state.server.journal.copyFolder
      ? (state.server.journal.folderIsObsidian ? `Obsidian (${state.server.journal.folderVaultName})` : state.server.journal.copyFolder)
      : 'Counterphase only'),
    control: { kind: 'custom', name: 'journalFiles' },
  },
  {
    id: 'brief.journalShare', title: 'Let your agent read your journal', note: 'This setting shares journal text, links and transcripts with your agent. If it uses a cloud model, those are sent to the cloud.',
    synonyms: ['journal', 'private', 'agent', 'share'],
    isShown: (state) => Boolean(state.server?.journal?.enabled),
    control: { kind: 'switch', value: (state) => Boolean(state.server.journal.shareWithAgent), set: ({ store }, shareWithAgent) => void store.setJournalSettings({ shareWithAgent }) },
  },
  {
    id: 'brief.greeting', title: 'Greeting', note: 'The line on top of the Brief. Warm is mostly plain, with something kinder now and then. Click it there for another one.',
    synonyms: ['welcome', 'good morning', 'hello', 'message', 'plain', 'warm'],
    isShown: (state) => Boolean(choicesOf(state)),
    control: { kind: 'choice', options: [{ value: 'warm', label: 'Warm' }, { value: 'plain', label: 'Plain' }, { value: 'off', label: 'Off, show the date' }], value: (state) => choicesOf(state).greeting, set: ({ store }, value) => void store.chooseForBrief({ greeting: value }) },
  },
  {
    id: 'brief.name', title: 'Your first name', note: 'For the greeting. It stays on this computer and is not sent to your AI.',
    synonyms: ['who', 'call me', 'greeting', 'me'],
    isShown: (state) => Boolean(choicesOf(state)), value: (state) => choicesOf(state).name || 'None', control: { kind: 'custom', name: 'briefName' },
  },
  {
    id: 'brief.seasonal', title: 'Special days', note: 'A greeting on the Brief and a small mark in Agenda. Minimal leaves out the countdown and Agenda’s named rows.',
    synonyms: ['seasonal touches', 'seasonal', 'holiday', 'festival', 'christmas', 'occasions', 'emoji', 'greeting'],
    isShown: (state) => Boolean(choicesOf(state)), control: { kind: 'switch', value: (state) => choicesOf(state).seasonal !== false, set: ({ store }, seasonal) => void store.chooseForBrief({ seasonal }) },
  },
  {
    id: 'brief.days', title: 'Days to mark', note: 'Days ticked to start with come from your region. The greeting keeps to general words for them, or says nothing. To be greeted by name, tick the day yourself (untick it first if need be).',
    synonyms: ['holiday', 'birthday', 'christmas', 'easter', 'eid', 'diwali', 'hanukkah', 'lunar new year', 'festival', 'thanksgiving', 'halloween'],
    isShown: (state) => Boolean(choicesOf(state)), value: (state) => `${ticksOf(choicesOf(state), navigator.language).length} chosen`, control: { kind: 'custom', name: 'briefDays' },
  },
  ...CALENDAR_SETTINGS,
  {
    id: 'feed.favouritesRankHigher', title: 'Favourites rank higher',
    note: 'Items from your favourites move up when they are about things you care about. They are still sorted, and never all shown.',
    synonyms: ['favourites', 'favorites', 'star', 'rank', 'higher', 'sources', 'authors', 'writers'],
    isShown: has('feed'),
    control: {
      kind: 'switch',
      value: ({ feed }) => feed?.favouritesRankHigher !== false,
      set: ({ store }, value) => void store.setFavouritesRankHigher(value),
    },
  },
  {
    id: 'feed.replacesSeen', title: 'Move down what I skip',
    note: 'After three visits. Works only while learning is on.',
    synonyms: ['replace top picks i keep scrolling past', 'rotate', 'don’t miss', 'worth knowing', 'highlighted', 'new', 'seen', 'scroll', 'same', 'refresh'],
    isShown: (state) => has('feed')(state) && typeof state.server?.ai?.replacesSeen === 'boolean',
    control: { kind: 'switch', value: ({ server }) => server.ai.replacesSeen, set: ({ store }, value) => void store.setAi('settings', { replacesSeen: value }) },
  },
  {
    id: 'feed.favouritesList', title: 'Your favourites', note: '',
    synonyms: ['favourite', 'favourites', 'favorites', 'starred', 'sources', 'authors', 'writers', 'edit'],
    isShown: (state) => has('feed')(state) && !state.isReadOnly,
    value: ({ feed }) => (feed?.favourites?.length ? String(feed.favourites.length) : 'None yet'),
    control: { kind: 'custom', name: 'favouritesList' },
  },
  {
    id: 'feed.sources', title: 'Sources', note: 'Websites, podcasts, YouTube channels and social accounts.',
    synonyms: ['add', 'rss', 'subscribe', 'follow', 'website', 'blog', 'channel', 'podcast', 'youtube', 'mastodon', 'bluesky', 'unsubscribe', 'stop following'],
    isShown: isServer, value: (state) => `${countFollowed(state) || 'None'}${countFollowed(state) ? '' : ' yet'}`, control: open('Manage', 'openSources'),
  },
  {
    id: 'feed.socialAccounts', title: 'Bluesky and Mastodon', note: 'Sign in to like, reply and share. Only you can send.',
    synonyms: ['reply, like and boost', 'bluesky', 'mastodon', 'sign in', 'repost', 'favourite', 'answer', 'comment', 'app password', 'account', 'post'],
    isShown: (state) => isServer(state) && Boolean(state.server?.socialActions),
    value: ({ server: { socialActions } }) => [socialActions.bluesky && 'Bluesky', socialActions.mastodon && 'Mastodon'].filter(Boolean).join(', ') || 'Not signed in',
    control: open('Manage', 'openSocial'),
  },
  {
    id: 'feed.x', title: 'X', note: 'Looks up people and topics twice a day with your own xAI key. Searches you type in Find go to xAI.',
    synonyms: ['x through grok', 'x', 'twitter', 'grok', 'xai', 'social', 'posts', 'budget', 'limit', 'show posts in x’s own view', 'embed', 'always show'],
    isShown: (state) => Boolean(state.server?.x),
    value: ({ server }) => (!server.x?.enabled ? 'Off' : server.x.lastErrorKind === 'auth' ? 'Needs attention' : 'On'),
    control: open('Manage', 'openX'),
  },
  {
    id: 'feed.refresh', title: 'Check for new items', note: 'Counterphase also does this by itself.',
    synonyms: ['refresh', 'update', 'reload', 'sync', 'fetch', 'new'],
    isShown: isServer, control: { kind: 'button', label: (state) => (state.server.refreshing ? 'Checking…' : 'Check now'), run: ({ hooks }) => hooks.refreshServer?.() },
  },
  FEED_DAYS,
  // The same choice sets how strict sorting is, see server/modules/ai/selectivity.mjs. Words: words-first-run-2-2026-12-20.md, section 5.
  density('feed', 'How much Feed shows', ['articles', 'items', 'how much to show', 'strict', 'selective'], 'Sets how many items appear and how strict sorting is. The rest is always one click away.'),
  {
    id: 'feed.look', title: 'Feed on a phone', note: 'A list, cards, or one item at a time.',
    synonyms: ['flow', 'list', 'swipe', 'scroll', 'mobile', 'cards', 'view'],
    isShown: has('feed'),
    control: { kind: 'choice', options: [{ value: 'list', label: 'List' }, { value: 'cards', label: 'Cards' }, { value: 'flow', label: 'Flow' }], value: ({ flow }) => flow.phoneLook, set: ({ store }, value) => store.setFeedLook(value, { device: 'phone' }) },
  },
  {
    id: 'feed.lookDesktop', title: 'Feed on desktop', note: 'A list with a reader pane, cards, or one item at a time.',
    synonyms: ['flow', 'list', 'cards', 'grid', 'desktop', 'view', 'magazine'],
    isShown: has('feed'),
    control: { kind: 'choice', options: [{ value: 'list', label: 'List' }, { value: 'cards', label: 'Cards' }, { value: 'flow', label: 'Flow' }], value: ({ flow }) => flow.desktopLook, set: ({ store }, value) => store.setFeedLook(value, { device: 'desktop' }) },
  },
  {
    id: 'feed.trending', title: 'Show Trending in the Feed', note: 'Topics that several of your sources write about now, in one row at the top. The Brief has its own switch for Trending.',
    synonyms: ['trends', 'popular', 'topics', 'hot', 'stories', 'news'],
    isShown: (state) => isServer(state) && has('feed')(state),
    control: { kind: 'switch', value: ({ feed }) => feed.showsTrending, set: ({ store }, value) => store.setTrending(value) },
  },
  {
    id: 'feed.articles', title: 'Get the full article', note: 'From the publisher, when you open it. Important ones come in advance.',
    synonyms: ['whole articles', 'full text', 'article', 'reader', 'reading', 'clean', 'website', 'fetch', 'offline'],
    isShown: isServer, control: { kind: 'switch', value: ({ getsArticles }) => getsArticles, set: ({ store }, value) => store.setGetsArticles(value) },
  },
  {
    id: 'feed.speed', title: 'Playback speed', note: 'For podcasts and channels without a speed of their own.',
    synonyms: ['podcast', 'faster', 'slower', 'audio', 'listen', 'rate', 'video'],
    isShown: (state) => !state.isReadOnly,
    control: { kind: 'choice', options: SPEEDS.map((speed) => ({ value: String(speed), label: `${speed}×` })), value: ({ podcast }) => String(podcast.speed), set: ({ store }, value) => store.setPodcastSpeed(Number(value)) },
  },
  {
    id: 'feed.youtubeWindow', title: 'Play YouTube videos in a window', note: 'A small window of your browser, where YouTube knows you if you are signed in there.',
    synonyms: ['youtube', 'video', 'popup', 'pop out', 'window', 'premium', 'account', 'ads', 'sign in'],
    isShown: (state) => isServer(state) && !state.isReadOnly,
    control: { kind: 'switch', value: ({ podcast }) => podcast.youtubeInWindow, set: ({ store }, value) => store.setYouTubeInWindow(value) },
  },
  {
    id: 'you.topics', title: 'Your topics', note: '',
    synonyms: ['interests', 'more', 'like', 'follow', 'subject', 'algorithm', 'favourites', 'favorites', 'prefer'],
    value: ({ interests }) => (interests.length ? interests.join(', ') : 'None yet'), control: { kind: 'custom', name: 'topics' },
  },
  {
    id: 'you.less', title: 'Less about', note: 'Topics that you, or your agent, asked to see less of.',
    synonyms: ['hide', 'mute', 'block', 'not interested', 'dislike', 'fewer', 'topic'],
    isShown: ({ less }) => Boolean(less?.length), value: ({ less }) => less.join(', '), control: { kind: 'custom', name: 'less' },
  },
  {
    id: 'you.rules', title: 'Rules', note: 'Say what you want less of, or never, and what should still come through.',
    synonyms: ['filter', 'mute', 'hide', 'block', 'unless', 'except', 'exception', 'never', 'less', 'sentence', 'spam', 'sender', 'channel'],
    isShown: ({ rules }) => Boolean(rules), value: ({ rules }) => String(rules.list.filter(({ origin }) => origin === 'words').length || 'None yet'), control: { kind: 'custom', name: 'rules' },
  },
  {
    id: 'you.felt', title: 'More and less', note: 'What you said about single items, and what Counterphase made of it.',
    synonyms: ['like', 'dislike', 'thumbs', 'more like this', 'less like this', 'taste'],
    isShown: ({ rules }) => Boolean(rules?.list.some(({ origin }) => origin === 'click')), value: ({ rules }) => rules.list.filter(({ origin }) => origin === 'click').map(({ label }) => label).join(', '), control: { kind: 'custom', name: 'felt' },
  },
  {
    id: 'you.hidden', title: 'Hidden by rules', note: 'Rules hide items from your lists. You can still find them in search.',
    synonyms: ['missing', 'gone', 'lost', 'where is', 'show again', 'filtered'],
    isShown: (state) => hiddenItems(state).length > 0, value: (state) => String(hiddenItems(state).length), control: { kind: 'custom', name: 'hidden' },
  },
  {
    id: 'you.goals', title: 'Goals', note: 'Describe how you want your Brief and Feed ordered in plain words, and preview what moves before saving.',
    synonyms: ['goal', 'goals', 'less news', 'more friends', 'preview', 'priority', 'priorities', 'ranking goal'],
    isShown: (state) => Boolean(state.server?.ai),
    value: ({ goals, server }) => {
      const pending = goals?.data?.proposals?.length ?? server.ai.goals?.proposals ?? 0;
      if (pending) return `${pending} to review`;
      const count = goals?.data?.goals?.filter((g) => g.enabled !== false).length ?? server.ai.goals?.count ?? 0;
      return count ? `${count} active` : 'None yet';
    },
    control: { kind: 'custom', name: 'goals' },
  },
  {
    id: 'you.resort', title: 'Re-sort Feed and Mail', note: 'Sorts recent items and conversations again with your current preferences.',
    synonyms: ['sort again', 're-sort', 'sort', 'priority'],
    isShown: (state) => Boolean(state.server?.ai && state.server.ai.mode === 'background'),
    control: { kind: 'button', label: 'Re-sort', run: ({ store }) => store.resortPlaces() },
  },
  {
    id: 'you.people', title: 'People', note: 'The people who matter to you, kept on this computer. Accounts and bylines stay separate until you join them.',
    synonyms: ['people', 'person', 'family', 'vip', 'important', 'contacts', 'identities', 'join', 'split', 'why this', 'favourite people', 'favourite senders', 'creators'],
    isShown: (state) => Boolean(state.server?.people),
    value: ({ server }) => (server.ai?.learningOff || server.people.mode === 'off' ? 'Off' : server.people.mode === 'paused' ? 'Paused' : String(server.people.count || 'None yet')),
    control: { kind: 'custom', name: 'people' },
  },
  {
    id: 'you.explore', title: 'New sources in the Brief', note: (state) => `${state.server?.ai?.explorePlaces ?? 2} of 15 places. A goal can change this.`,
    synonyms: ['discovery in the brief', 'explore', 'discovery', 'new', 'variety', 'serendipity', 'brief', 'places', 'surprise'],
    isShown: (state) => Boolean(state.server?.ai),
    control: {
      kind: 'choice',
      options: [
        { value: '0', label: '0 of 15 (off)' },
        { value: '1', label: '1 of 15' },
        { value: '2', label: '2 of 15 (default)' },
        { value: '3', label: '3 of 15' },
        { value: '4', label: '4 of 15' },
      ],
      value: ({ server }) => String(server.ai.explorePlaces ?? 2),
      set: ({ store }, value) => void store.setAi('settings', { explorePlaces: Number(value) }),
    },
  },
  {
    id: 'you.learning', title: 'What Counterphase has learnt', note: 'Counterphase uses your activity in Feed to learn what to show you. If your agent uses a cloud model, the learning details it uses are sent to the cloud.',
    synonyms: ['learn', 'forget', 'history', 'tracking', 'taste', 'reading time', 'delete', 'not true', 'wrong', 'creator', 'author', 'subject'],
    isShown: (state) => Boolean(state.server?.ai), value: (state) => (state.server.ai.learningOff ? 'Off' : state.server.ai.learningPause ? 'Paused' : 'Learning'), control: { kind: 'custom', name: 'taste' },
  },
  {
    id: 'you.labels', title: 'Labels', note: 'Labels mail and feed items as work, family, money, health or unknown. Your agent labels accounts you share (sent to the cloud if your agent uses a cloud model); private items, accounts you keep private and fallback without an agent use local rules on this computer only.',
    synonyms: ['labels', 'local labels', 'classify', 'categories', 'family', 'health', 'money'],
    isShown: (state) => Boolean(state.server?.ai),
    control: {
      kind: 'switch',
      value: ({ server }) => !server.ai.localLabels?.off,
      set: ({ store }, on) => void store.setLocalLabelsOff(!on),
    },
  },
  {
    id: 'you.labelRules', title: 'Label rules', note: 'Your own sender and domain rules always win over your agent and automatic labels. Only you can confirm family. Health, money and family labels stay on this computer for that item and your rules only.',
    synonyms: ['label rules', 'clear labels', 'sender label', 'domain label', 'kinship', 'local label rules'],
    isShown: (state) => Boolean(state.server?.ai),
    value: ({ localLabels, server }) => {
      const count = localLabels?.data?.rules?.length ?? server.ai.localLabels?.rulesCount ?? 0;
      return count ? `${count} ${count === 1 ? 'rule' : 'rules'}` : 'None yet';
    },
    control: { kind: 'custom', name: 'localLabels' },
  },
  {
    id: 'you.pause', title: 'Pause learning', note: 'Pauses learning from your activity. Counterphase keeps what it has already learnt.',
    synonyms: ['stop learning', 'stop tracking', 'incognito', 'holiday', 'for a while', 'guest', 'record', 'watch'],
    isShown: (state) => Boolean(state.server?.ai),
    control: {
      kind: 'choice',
      options: (state) => [...PAUSES.map(([value, label]) => ({ value, label })), ...(pausedUntil(state) ? [{ value: 'now', label: `Until ${pauseTime(pausedUntil(state))}` }] : [])],
      value: ({ server }) => (server.ai.learningPause ? (server.ai.learningPause.until ? 'now' : 'until') : 'no'),
      set: ({ store }, value) => void (value === 'no' ? store.setAi('learning/resume') : store.setAi('learning/pause', { until: value === 'until' ? null : Date.now() + Number(value) * 86_400_000 })),
    },
  },
  {
    id: 'you.learningOff', title: 'Turn learning off', note: 'Stops learning and stops using what Counterphase has learnt to rank items. Your topics, rules and More/Less stay.',
    synonyms: ['off', 'disable learning', 'turn off learning', 'algorithm off', 'no learning'],
    isShown: (state) => Boolean(state.server?.ai),
    control: {
      kind: 'switch',
      value: ({ server }) => Boolean(server.ai.learningOff),
      set: ({ store }, value) => void store.setLearningOff(value),
    },
  },
  {
    id: 'you.learningReset', title: 'Reset learning', note: 'Clears everything Counterphase has learnt. Your topics, rules, More/Less and saved items stay.',
    synonyms: ['reset learning', 'clear learning', 'wipe learning', 'start over'],
    isShown: (state) => Boolean(state.server?.ai),
    control: { kind: 'button', label: 'Reset learning', action: 'reset-learning' },
  },
  {
    id: 'you.overrides', title: 'Edit the ordering as a file', note: 'For people who like JSON.',
    synonyms: ['algorithm files', 'jsonc', 'overrides', 'algorithm.jsonc', 'rules.jsonc', 'people.jsonc', 'weights', 'revisions'],
    isShown: (state) => Boolean(state.server?.ai),
    value: ({ overrides, server }) => {
      if (overrides?.data?.files && Object.values(overrides.data.files).some((f) => f.error)) return 'Last good kept';
      if (server.ai.overrides?.hasErrors) return 'Last good kept';
      const rev = overrides?.data?.revisionCount ?? server.ai.overrides?.revisionCount ?? 0;
      return rev ? `${rev} ${rev === 1 ? 'revision' : 'revisions'}` : 'Defaults';
    },
    control: { kind: 'custom', name: 'overrides' },
  },
  {
    id: 'privacy.privateNotes', title: 'Keep private notes out of your AI',
    note: 'Always on. Private notes stay out of model requests.',
    synonyms: ['intelligence', 'locked', 'notes', 'ai'],
    control: { kind: 'locked' },
  },
  {
    id: 'privacy.items', title: 'Private items', note: PRIVATE_NOTE.replace('include it', 'include these'),
    synonyms: ['lock', 'secret', 'hidden', 'hide from ai', 'confidential', 'mark', 'no ai'],
    isShown: (state) => Boolean(state.chosen) || state.items.some((item) => item.private),
    value: ({ items }) => String(items.filter((item) => item.private).length || 'None'), control: { kind: 'custom', name: 'privateItems' },
  },
  {
    id: 'privacy.connected', title: 'Connected agents', note: 'Which agents use Counterphase, each with its own name.',
    synonyms: ['agent', 'mcp', 'key', 'claude code', 'codex', 'antigravity', 'approve', 'mute', 'block', 'rename', 'remove', 'disconnect', 'revoke'],
    isShown: (state) => Boolean(state.server?.agents),
    value: ({ server: { agents: { list } } }) => { const waiting = list.filter(({ state }) => state === 'waiting').length; return waiting ? `${waiting} to approve` : String(list.filter(({ state }) => state === 'approved').length || 'None'); },
    control: { kind: 'custom', name: 'agents' },
  },
  {
    id: 'integrations.taskApps', title: 'Reminders and tasks', note: 'Connect Apple Reminders or Todoist to see what is due in Agenda, Brief and Glance, tick things off, or add a task from an item.',
    synonyms: ['todoist', 'task', 'tasks', 'task app', 'task apps', 'reminders', 'apple reminders', 'token', 'to-do', 'todo', 'reminder', 'apple', 'to do', 'due'],
    isShown: isServer,
    value: ({ taskApps }) => {
      const on = [
        taskApps?.todoist?.connected && (taskApps.todoist.firstName ? `Todoist (${taskApps.todoist.firstName})` : 'Todoist'),
        taskApps?.appleReminders?.available && taskApps?.appleReminders?.connected && 'Apple Reminders',
      ].filter(Boolean);
      return on.length ? on.join(', ') : 'Not connected';
    },
    control: { kind: 'custom', name: 'taskApps' },
  },
  {
    id: 'privacy.sessions', title: 'Agent sessions', note: 'Choose which projects and sessions to show from T3 Code, Claude Code and Codex.',
    synonyms: ['project sources', 'agent sessions', 'claude', 'claude code', 'codex', 't3', 't3 code', 'transcript', 'rollout', 'attention', 'reminder', 'notices', 'working'],
    isShown: (state) => Boolean(state.server?.sessions),
    value: ({ server: { sessions: { sources = {} } } }) => {
      const on = [sources.claude && 'Claude Code', sources.codex && 'Codex'].filter(Boolean);
      return on.length ? on.join(', ') : 'Off';
    },
    control: { kind: 'custom', name: 'sessions' },
  },
  {
    id: 'privacy.agents', title: 'Accounts your agents may read', note: 'Choose which mail accounts and calendars to share.',
    synonyms: ['what you share with your agent', 'share', 'access', 'permission', 'mcp', 'agent', 'mail', 'ai access'],
    isShown: (state) => Boolean(state.server?.mail?.accounts),
    value: ({ server: { mail: { list = [] } } }) => `${list.filter(({ ai }) => ai === 'agent').length} of ${list.length}`, control: open('Manage', 'openMail'),
  },
  {
    id: 'privacy.where', title: 'Where your data goes', note: 'See which services Counterphase contacts and what each receives.',
    synonyms: ['privacy', 'share', 'company', 'cloud', 'send', 'sent', 'who sees', 'who gets my data', 'servers', 'services', 'third party', 'telemetry', 'statistics', 'internet', 'openai', 'anthropic', 'google'],
    isShown: isServer, value: (state) => `${goesTo(state).length} places`, control: { kind: 'custom', name: 'where' },
  },
  ...DATA_SETTINGS,
  {
    id: 'data.notesFolder', title: 'Notes folder', note: 'Save articles, mail, videos, episodes and notes as Markdown files in a folder on this computer, such as an Obsidian vault.',
    synonyms: ['obsidian', 'vault', 'markdown', 'knowledge', 'notes folder', 'export', 'save'],
    isShown: (state) => Boolean(state.server?.knowledge),
    value: (state) => (state.server.knowledge.folder ? (state.server.knowledge.isObsidian ? `Obsidian (${state.server.knowledge.vaultName})` : state.server.knowledge.folder) : 'Not chosen'),
    control: { kind: 'custom', name: 'notesFolder' },
  },
  MAIL_LOG_SETTING,
  {
    id: 'data.snapshot', title: 'Import a snapshot', note: 'Open a Counterphase file. It stays in memory and is gone when you close the page.',
    synonyms: ['file', 'open', 'json', 'export', 'restore', 'backup'],
    isShown: (state) => !state.isServerMode && !state.isLiveMode, control: { kind: 'button', label: 'Choose a file', run: ({ files }) => files.snapshot.click() },
  },
  {
    id: 'data.demo', title: 'Start the demo again', note: 'Your notes and changes in this demo go away.',
    synonyms: ['reset', 'clear', 'delete', 'clean', 'restart'],
    isShown: isDemo, control: { kind: 'button', label: 'Start again', action: 'reset-demo' },
  },
  // One switch for each entry of shared/labs.js.
  ...LABS.map(({ id, title, note, synonyms }) => ({
    id: `labs.${id}`, title, note, synonyms: [...synonyms, 'labs', 'experiment', 'experiments', 'experimental', 'beta'],
    isShown: isServer,
    control: { kind: 'switch', value: (state) => isLabOn(state, id), set: ({ store }, value) => void store.setLab(id, value) },
  })),
]);

const PLACE_OF = new Map(Object.entries(SECTION_ROWS).flatMap(([section, groups]) => Object.entries(groups)
  .flatMap(([group, ids]) => ids.map((id) => [id, { section, isAdvanced: group === 'advanced' }]))));
/** An address of a section from before, such as /settings#modules, opens the one that took it over. */
const SECTION_ALIASES = { modules: 'general', notifications: 'general', widgets: 'general', labs: 'general', shortcuts: 'general', agenda: 'mail', feed: 'accounts', integrations: 'accounts', usage: 'ai' };
export const sectionIdOf = (id) => SECTION_ALIASES[id] || id;
/** The section of a setting, or of an answer: the one of the setting that it is in. */
export const sectionOf = (id) => (PLACE_OF.get(id) ?? PLACE_OF.get(ANSWERS.find((answer) => answer.id === id)?.within))?.section ?? sectionIdOf(id.split('.')[0]);
export const isAdvancedSetting = (id) => Boolean(PLACE_OF.get(id)?.isAdvanced);
/** Under which key the browser keeps whether “Advanced” of a section is open. */
export const advancedKey = (section) => `settings-advanced-${section}`;
/**
 * Where a setting stands, in the words of the page, for a sentence that sends the person there. Every such sentence is
 * built from this table, so it cannot keep an old name.
 */
export function directionTo(id) {
  const row = SETTINGS.find((setting) => setting.id === id);
  if (!row) throw new Error(`There is no setting ${id}`);
  const section = SETTING_SECTIONS.find((entry) => entry.id === sectionOf(id)).title;
  return `Settings, ${section}, ${isAdvancedSetting(id) ? 'Advanced, ' : ''}“${row.title}”`;
}
/** A setting, or an answer that only the search shows. */
export const settingOf = (id) => [...SETTINGS, ...ANSWERS].find((entry) => entry.id === id);
const ARCHIVED_SETTINGS = new Set([
  'modules.list', 'modules.widgets', 'modules.tree',
  'modules.agent', 'modules.changes', 'brief.work', 'privacy.sessions',
]);

export const isArchivedSetting = (id, state) => state.isServerMode && (
  ARCHIVED_SETTINGS.has(id) || sectionOf(id) === 'saved'
);

export const settingsShown = (state) => SETTINGS.filter(({ id, isShown }) => !isArchivedSetting(id, state) && (!isShown || isShown(state)));
export const sectionsShownIn = (state) => {
  const used = new Set(settingsShown(state).map(({ id }) => sectionOf(id)));
  return SETTING_SECTIONS.filter(({ id }) => used.has(id));
};

export const noteOf = ({ note }, state) => (typeof note === 'function' ? note(state) : note);
/** A list that depends on what is there now, such as a pause that has a time. */
export const optionsOf = ({ options }, state) => (typeof options === 'function' ? options(state) : options);

/** The current value in words. */
export function valueOf(setting, state) {
  const { control, value } = setting;
  if (value) return value(state);
  if (control.kind === 'switch') return control.value(state) ? 'On' : 'Off';
  if (control.kind === 'choice') return optionsOf(control, state).find((option) => option.value === control.value(state))?.label || '';
  return '';
}
