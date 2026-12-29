/**
 * Counts that move while the person reads, such as "Sorting · 120 of 900", stand inside the list. Each is marked as a
 * live line, so the page can tell a list in which only such a line changed and change that line alone, instead of
 * drawing the whole list again for one number (frame/app.js).
 */
const START = '<!--live-->';
const END = '<!--/live-->';
const LIVE = /<!--live-->([\s\S]*?)<!--\/live-->/g;

/** Marks the HTML of one element as a live line. */
export const liveLine = (html) => (html ? `${START}${html}${END}` : '');

/** The HTML without what its live lines say, and those lines in order. */
export function splitLive(html) {
  const lines = [];
  const frame = html.includes(START) ? html.replace(LIVE, (_, line) => {
    lines.push(line);
    return START + END;
  }) : html;
  return { frame, lines };
}
