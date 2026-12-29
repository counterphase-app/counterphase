/**
 * What the search of Settings finds besides the settings themselves: what is kept and for how long, and the choices that
 * are inside a window. They are not on the page as a setting of their own, so each says which one it is `within`. `hasRow`
 * means that it has a row of its own there, and `opens` opens the window.
 */
import { KEPT } from '../keep/words.js';

const modeOf = (state) => state.server?.ai?.mode;
const hasAi = (state) => Boolean(state.server?.ai);
const canRun = (state) => hasAi(state) && !['none', 'unsupported'].includes(state.server.ai.state);
const openAi = ({ hooks }) => hooks.openAi?.('choices');

/** One for each row of “What is kept, and for how long”. */
const kept = KEPT.map(({ id, title, stays, then, words }) => ({
  id: `data.kept-${id}`, within: 'data.kept', hasRow: true, title: `${title}: how long it stays`, note: then, synonyms: [...words, 'how long', 'keep', 'kept', 'stay', 'delete', 'older'],
  isShown: (state) => Boolean(state.keep?.limits), value: ({ keep }) => stays(keep.limits), control: { kind: 'custom' },
}));

const ai = [
  {
    id: 'ai.when', within: 'ai.use', title: 'When your AI works', note: 'In the background, only when you open something, or not at all.',
    synonyms: ['background', 'automatic summaries', 'summarise', 'pause ai', 'stop ai', 'switch off ai', 'turn off summaries', 'save tokens'],
    isShown: canRun, opens: openAi,
    control: {
      kind: 'choice', options: [{ value: 'background', label: 'In the background' }, { value: 'open', label: 'When I open something' }, { value: 'off', label: 'Paused' }],
      value: modeOf, set: ({ store }, value) => void store.setAi('settings', { mode: value }),
    },
  },
  {
    id: 'ai.choice', within: 'ai.use', title: 'Which AI you use, and a backup', note: 'Another one for a single job is possible too.',
    synonyms: ['change ai', 'model', 'main ai', 'backup model', 'claude', 'codex', 'ollama', 'lm studio', 'local model', 'ai per job', 'runs out', 'sonnet', 'haiku'],
    isShown: hasAi, opens: openAi, value: ({ server }) => server.ai.label || 'None yet', control: { kind: 'button', label: 'Manage', run: openAi },
  },
];

/** @type {any[]} */
export const ANSWERS = Object.freeze([...kept, ...ai]);
export const answersShown = (state) => ANSWERS.filter(({ isShown }) => isShown(state));
