import { iconSvg } from '../../shared/icons.js';
import { isNarrow } from '../../shared/widths.js';

const SETTLE_MS = 140;
const EDGE = 8;

/** The buttons beside selected text. On a phone they are at the bottom, clear of the buttons of the phone itself. */
export function createSelectionBar({ find, highlight, note, ask, canAsk }) {
  const bar = document.createElement('div');
  bar.className = 'selection-bar';
  bar.hidden = true;
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', 'Selected text');
  bar.innerHTML = `
    <button type="button" data-do="highlight">${iconSvg('marker', 16)}<span>Highlight</span></button>
    <button type="button" data-do="note">${iconSvg('note', 16)}<span>Note</span></button>
    <button type="button" data-do="ask">${iconSvg('ask', 16)}<span>Ask</span></button>`;
  document.body.append(bar);
  let isPressing = false;
  let timer = null;

  const hide = () => {
    bar.hidden = true;
  };
  function show() {
    const passage = isPressing ? null : find();
    if (!passage) return hide();
    bar.hidden = false;
    bar.querySelector('[data-do="ask"]').hidden = !canAsk();
    if (isNarrow()) return Object.assign(bar.style, { left: '', top: '' });
    const box = passage.range.getBoundingClientRect();
    const { width, height } = bar.getBoundingClientRect();
    const above = box.top - height - EDGE;
    const top = Math.min(window.innerHeight - height - EDGE, above > 60 ? above : Math.max(60, box.bottom + EDGE));
    Object.assign(bar.style, { left: `${Math.max(EDGE, Math.min(window.innerWidth - width - EDGE, box.left + box.width / 2 - width / 2))}px`, top: `${top}px` });
  }
  const showSoon = () => {
    clearTimeout(timer);
    timer = setTimeout(show, SETTLE_MS);
  };

  document.addEventListener('selectionchange', showSoon);
  document.addEventListener('pointerdown', (event) => {
    isPressing = !bar.contains(event.target);
  }, true);
  for (const name of ['pointerup', 'pointercancel']) {
    document.addEventListener(name, () => {
      isPressing = false;
      showSoon();
    }, true);
  }
  document.addEventListener('scroll', () => !bar.hidden && !isNarrow() && show(), { capture: true, passive: true });
  // The selection must survive the press.
  bar.addEventListener('pointerdown', (event) => event.preventDefault());
  bar.addEventListener('mousedown', (event) => event.preventDefault());
  bar.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    const passage = button && find();
    hide();
    if (passage) ({ highlight, note, ask })[button.dataset.do](passage);
  });
  return { hide };
}
