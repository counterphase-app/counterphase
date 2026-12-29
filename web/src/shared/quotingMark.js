import { escapeHtml } from './html.js';
import { iconSvg } from './icons.js';
import { quotingWords } from './quoteFallback.js';

/** After a post's words in a row: whom it quotes. Inside the clamped text, so it shows only where there is room. HTML. */
export function renderQuoting(item) {
  const words = item.private || item.extra?.warning ? '' : quotingWords(item);
  // A quote without a comment already reads "Quoting …".
  return words && !/^Quoting /.test(item.title || '') ? ` <span class="quoting">${iconSvg('format-quote', 13)}${escapeHtml(words)}</span>` : '';
}
