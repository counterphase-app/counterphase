import { canAskAbout } from '../../places/ask/dock.js';
import { isEpisodeOf } from '../../player/playable.js';
import { keyCap } from '../../shared/shortcuts.js';
import { openDrawer } from './drawer.js';

const plays = (state) => isEpisodeOf(state);
const id = (state) => state.selectedItem.id;

/**
 * The keys in Focus. Every other plain key does nothing there, so that a slip of the hand cannot change an item. The
 * space bar, the arrows and the page keys scroll the text.
 * @type {readonly { keys: string[], shown: string[], label: string, when?: (state: any) => boolean, run: (context: { store: any, state: any, hooks: any }) => void }[]}
 */
export const FOCUS_KEYS = Object.freeze([
  { keys: ['f'], shown: ['F', 'Esc'], label: 'Leave Focus', run: ({ store }) => store.toggleFocus(false) },
  { keys: ['j'], shown: ['J'], label: 'Next item', run: ({ store }) => store.stepFocus(1) },
  { keys: ['k'], shown: ['K'], label: 'Previous item', run: ({ store }) => store.stepFocus(-1) },
  { keys: ['e'], shown: ['E'], label: 'Done, and the next one', run: ({ store }) => store.doneInFocus() },
  { keys: ['t'], shown: ['T'], label: 'Start or pause the timer', run: ({ store }) => store.toggleFocusTimer() },
  { keys: ['r'], shown: ['R'], label: 'Reset the timer', run: ({ store }) => store.resetFocusTimer() },
  { keys: ['s'], shown: ['S'], label: 'Background sound on or off', when: (state) => !plays(state), run: ({ store }) => void store.toggleFocusAmbient() },
  { keys: ['h'], shown: ['H'], label: 'Highlight the selected text', when: (state) => state.isServerMode, run: ({ hooks }) => hooks.highlightSelected?.() },
  { keys: ['d'], shown: ['D'], label: 'Show or hide highlights and notes', when: (state) => state.isServerMode, run: ({ store }) => store.toggleHighlightsDrawer() },
  { keys: ['n'], shown: ['N'], label: 'Add a note', when: (state) => !plays(state), run: ({ store, state, hooks }) => (state.isServerMode && !state.hasHighlightsDrawer
    ? void openDrawer(store).then(() => hooks.focusNote?.()) : hooks.focusNote?.()) },
  { keys: ['+', '=', '>'], shown: ['+'], label: 'Larger text', when: (state) => !plays(state), run: ({ store }) => store.stepFocusSize(1) },
  { keys: ['-', '−', '<'], shown: ['−'], label: 'Smaller text', when: (state) => !plays(state), run: ({ store }) => store.stepFocusSize(-1) },
  { keys: ['a'], shown: [keyCap('A')], label: 'Show or hide Ask', when: (state) => Boolean(state.server?.ask) && !state.isReadOnly && (!state.selectedItem || canAskAbout(state, state.selectedItem)), run: ({ store }) => store.toggleFocusAsk() },
  { keys: ['z'], shown: ['Z'], label: 'Undo', run: ({ store }) => store.undo() },
  { keys: ['?'], shown: ['?'], label: 'Keyboard shortcuts', run: ({ store }) => store.toggleShortcuts() },
  { keys: [' '], shown: ['Space'], label: 'Play or pause', when: plays, run: ({ store, state }) => store.togglePodcastPlay(id(state)) },
  { keys: ['arrowleft'], shown: ['←'], label: 'Back 15 seconds', when: plays, run: ({ store, state }) => store.skipPodcast(id(state), -15) },
  { keys: ['arrowright'], shown: ['→'], label: 'Forward 30 seconds', when: plays, run: ({ store, state }) => store.skipPodcast(id(state), 30) },
  { keys: ['['], shown: ['['], label: 'Slower', when: plays, run: ({ store }) => store.stepPodcastSpeed(-1) },
  { keys: [']'], shown: [']'], label: 'Faster', when: plays, run: ({ store }) => store.stepPodcastSpeed(1) },
]);

const SCROLLS = new Set([' ', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'pageup', 'pagedown', 'home', 'end', 'tab', 'enter']);

/** @returns {{ run: (context: any) => void } | 'browser' | null}   What a key does in Focus. Null: nothing at all */
export function focusKey(key, state) {
  const lower = key.toLowerCase();
  return FOCUS_KEYS.find((row) => row.keys.includes(lower) && (!row.when || row.when(state))) || (SCROLLS.has(lower) ? 'browser' : null);
}
