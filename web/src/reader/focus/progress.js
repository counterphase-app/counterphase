/** How far the text in Focus is read: the line under the bar, and "42% · 6 min left" at the foot. */
const WORDS_A_MINUTE = 230;
const counted = new WeakMap();

function wordsOf(text) {
  const { length } = text.textContent;
  const known = counted.get(text);
  if (known?.length === length) return known.words;
  const words = text.textContent.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
  counted.set(text, { length, words });
  return words;
}

export const readLabel = (progress, words) => (progress >= 0.995 ? 'Finished'
  : `${Math.floor(progress * 100)}% · ${Math.max(1, Math.ceil((words * (1 - progress)) / WORDS_A_MINUTE))} min left`);

/** @param {Element} focus @param {Element} column */
export function paintFocusRead(focus, column) {
  const hidden = column.scrollHeight - column.clientHeight;
  const progress = hidden < 8 ? 1 : Math.min(1, Math.max(0, column.scrollTop / hidden));
  focus.style.setProperty('--read', String(progress));
  focus.querySelector('.focus-progress')?.setAttribute('aria-valuenow', String(Math.round(progress * 100)));
  const text = column.querySelector('.prose, .tx, .post-words');
  const left = focus.querySelector('[data-focus-left]');
  const label = text?.textContent.trim() ? readLabel(progress, wordsOf(text)) : '';
  if (left && left.textContent !== label) left.textContent = label;
}
