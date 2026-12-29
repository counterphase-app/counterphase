/** The colours of the page. The person chooses light, dark or the same as the device, and how light and dark look. */
export const SAME_AS_DEVICE = 'computer';

export const THEMES = Object.freeze([
  { id: 'light', label: 'Paper', kind: 'light' },
  { id: 'paper', label: 'Mist', kind: 'light' },
  { id: 'latte', label: 'Latte', kind: 'light' },
  { id: 'macchiato', label: 'Macchiato', kind: 'dark' },
  { id: 'black', label: 'Ink', kind: 'dark' },
  { id: 'mocha', label: 'Mocha', kind: 'dark' },
  { id: 'graphite', label: 'Harbour', kind: 'dark' },
]);
// Older preferences and imported layouts retain their IDs for undo and export.
const previous = new Map([['latte', 'light'], ['macchiato', 'graphite'], ['mocha', 'graphite']]);
export const currentLook = (id) => previous.get(id) ?? id;
export const AVAILABLE_THEMES = THEMES.filter(({ id }) => !previous.has(id));
export const DEFAULT_LOOKS = Object.freeze({ light: 'light', dark: 'black' });

export const kindOfTheme = (id) => THEMES.find((theme) => theme.id === id)?.kind;
export const isTheme = (id) => id === SAME_AS_DEVICE || Boolean(kindOfTheme(id));
export const isLooks = (value) => Boolean(value) && Object.keys(value).length === 2 && ['light', 'dark'].every((kind) => typeof value[kind] === 'string' && kindOfTheme(value[kind]) === kind);

/** An agent can choose one theme for now. That is then the look of its kind. @param {{ theme: string, looks: { light: string, dark: string } }} state */
export const looksOf = ({ theme, looks }) => (kindOfTheme(theme) ? { ...looks, [kindOfTheme(theme)]: theme } : looks);

/** @returns {'computer' | 'light' | 'dark'} */
export const appearanceOf = ({ theme }) => kindOfTheme(theme) || SAME_AS_DEVICE;
export const shownTheme = (state) => currentLook(state.theme === SAME_AS_DEVICE ? state.looks[state.isDeviceDark ? 'dark' : 'light'] : state.theme);

/** Tells at once and after each change whether the device is dark. Returns how to stop. */
export function followDevice(tell) {
  const dark = window.matchMedia('(prefers-color-scheme: dark)');
  const onChange = () => tell(dark.matches);
  onChange();
  dark.addEventListener('change', onChange);
  return () => dark.removeEventListener('change', onChange);
}
