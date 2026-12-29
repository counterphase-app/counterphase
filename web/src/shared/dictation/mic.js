import { iconSvg } from '../icons.js';
import { keyCap } from '../shortcuts.js';

export const DICTATE_KEY = '⌥D';

/** Stands beside its text field, in the same element. The styles hide it where dictation is off or cannot work. */
export const renderMic = () => `<button type="button" class="mic" data-mic aria-label="Dictate" aria-pressed="false" title="Dictate (${keyCap(DICTATE_KEY)})">${iconSvg('mic', 16)}</button>`;

/**
 * A text field that has no frame of its own to put a microphone in. This is the way to add one to a new field.
 * With `ai: false` the person's AI never gets the words for a second pass.
 * @param {string} field @param {{ ai?: boolean }} [options]
 */
export const withMic = (field, { ai = true } = {}) => `<span class="mic-field"${ai ? '' : ' data-no-ai="true"'}>${field}${renderMic()}</span>`;
