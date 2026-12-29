/** What can be done from Find, with the words that people use for it. What is a choice is found among the settings. */
import { wordsIn } from '../../shared/find/words.js';

const isServer = (state) => state.isServerMode;
const canChange = (state) => !state.isReadOnly;
const has = (id) => (state) => state.places.some(({ sections }) => sections.includes(id));
const canPlan = (state) => isServer(state) && has('event')(state);

/** @typedef {{ id: string, title: string, icon: string, synonyms: string, exists: (state: any) => boolean, run: (context: { store: any, hooks: any }) => void }} Command */
/** @type {readonly Command[]} */
export const COMMANDS = Object.freeze([
  {
    id: 'note', title: 'New note', icon: 'note', synonyms: 'write add create jot memo', exists: (state) => canChange(state) && has('note')(state),
    run({ store }) {
      store.setSection('note');
      store.toggleComposer(true);
    },
  },
  {
    id: 'entry', title: 'Add an event or a reminder', icon: 'calendar', synonyms: 'new create calendar appointment meeting task todo remind me', exists: canPlan,
    run({ store }) {
      store.setSection('event');
      store.openCard({ kind: 'add', text: '', meaning: null });
    },
  },
  { id: 'saved-feed', title: 'Library', icon: 'saved', synonyms: 'saved bookmarks read later notes highlights in progress history', exists: (state) => isServer(state) && !has('saved')(state), run: ({ store }) => store.openLibrary('saved') },
  { id: 'archive', title: 'Archive', icon: 'archive', synonyms: 'finished done', exists: isServer, run: ({ store }) => store.goTo({ section: 'feed', status: 'done' }) },
  { id: 'pinned', title: 'Pinned', icon: 'pin', synonyms: 'pins', exists: isServer, run: ({ store }) => {
    store.goTo({ section: 'today', status: 'active' });
    if (!store.getState().pinsOpen) store.togglePins();
  } },
  { id: 'source', title: 'Add a source', icon: 'feed', synonyms: 'new feed follow subscribe website podcast channel rss youtube', exists: isServer, run: ({ hooks }) => hooks.openSources?.() },
  { id: 'refresh', title: 'Check for new items', icon: 'resume', synonyms: 'refresh reload update fetch sync now mail feeds', exists: isServer, run: ({ hooks }) => hooks.refreshServer?.() },
  { id: 'undo', title: 'Undo the last change', icon: 'undo', synonyms: 'back revert restore mistake', exists: canChange, run: ({ store }) => store.undo() },
  { id: 'panel', title: 'Show or hide the side panel', icon: 'panel', synonyms: 'sidebar right summary open close', exists: () => true, run: ({ store }) => store.togglePanel() },
  { id: 'look', title: 'Switch between light and dark', icon: 'theme', synonyms: 'dark mode night theme appearance colour color black white', exists: canChange, run: ({ store }) => store.switchLook() },
  { id: 'keys', title: 'Keyboard shortcuts', icon: 'text', synonyms: 'keys hotkeys help commands', exists: () => true, run: ({ store }) => store.toggleShortcuts(true) },
]);

/** Every word begins a word of the title or of what people call it. */
export function findCommands(state, query) {
  const words = wordsIn(query);
  if (!words.length) return [];
  return COMMANDS.filter(({ title, synonyms, exists }) => {
    const own = wordsIn(`${title} ${synonyms}`);
    return exists(state) && words.every((word) => own.some((one) => one.startsWith(word)));
  });
}
