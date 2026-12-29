import { subpageOf } from './model.js';

/** Something the person typed that is still there. What the form filled in by itself is not. */
const isTyped = (field) => !['checkbox', 'radio', 'hidden', 'file', 'submit', 'button'].includes(field.type) && field.value.trim() !== '' && field.value !== field.defaultValue;

/** Escape goes back a page inside a step, as Back does. Never out of the setup, and never over what was typed. @param {any} start @param {Document} [page] */
export function canLeaveStartPage(start, page = globalThis.document) {
  if (!subpageOf(start) || !page || start.isBusy) return false;
  // After the sign-in the form asks what to bring in: the address and the password wait behind it.
  if (page.querySelector('.start [data-step="choose"]')) return false;
  return ![.../** @type {NodeListOf<HTMLInputElement>} */ (page.querySelectorAll('.start :is(input, textarea)'))].some(isTyped);
}
