/**
 * How Counterphase shows things, beyond the theme and the order of the sections. The server keeps these, so that they are the
 * same in every browser and the person's agent can change them. Without a server they stay in the browser.
 */
const onOff = [[true, 'On'], [false, 'Off']];
const listViews = [['', 'Automatic'], ['cards', 'Cards'], ['list', 'List']];
const amount = [['calm', 'Minimal'], ['balanced', 'Balanced'], ['more', 'Show more']];

/** One choice over the three amounts below: it sets them together, and is not kept by itself. */
export const OVERALL_TITLE = 'How much Counterphase shows';
export const OVERALL_AMOUNTS = Object.freeze([
  { value: 'calm', word: 'minimal', label: 'Minimal', short: 'Minimal', note: 'Only what matters most' },
  { value: 'balanced', word: 'balanced', label: 'Balanced', short: 'Balanced', note: 'The important, and a little more' },
  { value: 'more', word: 'more', label: 'Show more', short: 'More', note: 'A wider selection to browse' },
]);
export const AMOUNT_PLACES = Object.freeze(['brief', 'mail', 'feed']);
/** The one value that all three have, or `custom` when they differ. */
export const overallOf = (amounts) => (amounts.every((amount) => amount === amounts[0]) ? amounts[0] : 'custom');

/** `first` is what counts until somebody chooses. `options` have the value and its name on the page. */
export const FOCUS_TIMER_OPTIONS = [[0, 'Count up'], ...[10, 15, 20, 25, 30, 45, 50, 60].map((minutes) => [minutes, `${minutes} minutes`])];
/** The break after a focus session, as in the Mac app's Pomodoro. */
export const FOCUS_BREAK_OPTIONS = [3, 5, 10, 15, 20, 30].map((minutes) => [minutes, `${minutes}-minute break`]);

export const VIEW_SETTINGS = Object.freeze({
  letters: { title: 'Typeface', first: '', options: [['', 'Standard'], ['sans', 'Sans'], ['serif', 'Serif']] },
  lineLength: { title: 'Line length', first: 'normal', options: [['narrow', 'Short'], ['normal', 'Normal'], ['wide', 'Long']] },
  briefAmount: { title: 'How much the Brief shows', first: 'balanced', options: amount },
  mailAmount: { title: 'How much Mail shows', first: 'balanced', options: amount },
  feedAmount: { title: 'How much Feed shows', first: 'balanced', options: amount },
  opensPanel: { title: 'Side panel', first: false, options: onOff },
  focusMinutes: { title: 'Focus timer', first: 25, options: FOCUS_TIMER_OPTIONS },
  playSpeed: { title: 'Playback speed', first: 1, options: [0.8, 1, 1.25, 1.5, 1.75, 2].map((speed) => [speed, `${speed}×`]) },
  feedLook: { title: 'Feed on a phone', first: 'list', options: [['priority', 'Priority'], ['stories', 'Overview'], ['list', 'All items'], ['cards', 'Cards'], ['flow', 'Flow']] },
  feedLookDesktop: { title: 'Feed on desktop', first: 'list', options: [['priority', 'Priority'], ['stories', 'Overview'], ['list', 'All items'], ['cards', 'Cards'], ['flow', 'Flow']] },
  showsTrending: { title: 'Show Trending in the Feed', first: true, options: onOff },
  wholeArticles: { title: 'Get the full article', first: true, options: onOff },
  summaryOpen: { title: 'Show AI summary open', first: false, options: onOff },
  askBarOpen: { title: 'Show Ask bar open', first: false, options: onOff },
  mailNewsletters: { title: 'Newsletters in Mail', first: '', options: listViews },
  feedPresentation: { title: 'Feed layout', first: '', options: listViews },
  mailGrouping: { title: 'Mail grouped by', first: 'priority', options: [['priority', 'Importance'], ['type', 'Type'], ['topic', 'Topic'], ['sender', 'Sender']] },
  mailPresentation: { title: 'Mail layout', first: '', options: listViews },
});
export const VIEW_FIELDS = Object.freeze(Object.keys(VIEW_SETTINGS));
export const isViewField = (name) => Object.hasOwn(VIEW_SETTINGS, name);
export const DEFAULT_VIEW = Object.freeze(Object.fromEntries(Object.entries(VIEW_SETTINGS).map(([name, { first }]) => [name, first])));
export const isViewValue = (name, value) => VIEW_SETTINGS[name].options.some(([option]) => option === value);

/** "How much Mail shows: Calm" */
export const viewWords = (name, value) => `${VIEW_SETTINGS[name].title}: ${VIEW_SETTINGS[name].options.find(([option]) => option === value)?.[1] ?? ''}`;
