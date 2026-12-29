import { SETTING_SECTIONS, sectionOf, settingOf } from './table.js';

/** Design, 16 Dec 2026: the ask names what was asked for and where it lives. Words: Comms, 16 Dec 2026; the quotes keep a title such as “Set up” apart from the sentence. */
export const NEEDS_SETTINGS = 'Open Settings to continue?';

/** @param {string} [row] A Settings row, such as general.browser. */
export function settingsAskLine(row) {
  const setting = row ? settingOf(row) : null;
  const section = row ? SETTING_SECTIONS.find(({ id }) => id === sectionOf(row)) : null;
  return setting?.title && section ? `“${setting.title}” is in Settings › ${section.title}. Open it?` : NEEDS_SETTINGS;
}
