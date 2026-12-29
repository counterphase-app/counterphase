/** A small window for how the text looks. It stays open while the person tries what suits them. */
import { escapeHtml } from '../shared/html.js';
import { iconSvg } from '../shared/icons.js';
import { openPopover } from '../shared/menu.js';
import { openFocusLook } from './focus/look.js';
import { fontOf, FONTS, SIZES, sizeOf, WIDTHS } from './look.js';

const choice = (field, label, options, value) => `
  <div class="look-row" role="radiogroup" aria-label="${label}"><span>${label}</span><div class="look-choice">${options
    .map(({ id, label: name }) => `<button type="button" role="radio" aria-checked="${id === value}" data-look="${field}" data-value="${id}">${escapeHtml(name)}</button>`).join('')}</div></div>`;

function draw(state) {
  const size = sizeOf(state);
  return `
    <div class="look-row"><span>Size</span><div class="look-choice is-size">
      <button type="button" data-step="-1" aria-label="Smaller text" ${size === 0 ? 'disabled' : ''}>${iconSvg('smaller', 18)}</button>
      <output aria-label="Size of the text">${size + 1} of ${SIZES}</output>
      <button type="button" data-step="1" aria-label="Larger text" ${size === SIZES - 1 ? 'disabled' : ''}>${iconSvg('larger', 18)}</button>
    </div></div>
    ${choice('font', 'Typeface', FONTS, fontOf(state))}
    ${choice('width', 'Line length', WIDTHS, state.look.width)}`;
}

export function openTextLook(anchor, store) {
  if (store.getState().focus.isOpen) return openFocusLook(anchor, store);
  openPopover(anchor, 'Reading appearance', 'look-pop', () => draw(store.getState()), (button) => {
    const { step, look, value } = button.dataset;
    if (step) store.stepTextSize(Number(step));
    else store.setLook({ [look]: value });
  });
}
