/** What Ask wrote for keeping: a summary for the notes folder, or a note. It always stands in the conversation, whatever became of the save. */
/** Words of a person who wants a text to read. A save without one would leave them with nothing. */
export const ASKS_FOR_TEXT = /\b(summar\w*|recap|overview|outline|digest|key points|takeaways|write|draft)\b/i;

const MAX_TALK = 280;
const SAVE_RE = /\b(sav(?:e|ed|ing)|notes? folder|obsidian|vault)\b/i;
const READY_RE = /\b(ready|prepared|written|made|done|waiting|not (?:yet )?(?:been )?saved|n[o'’]t (?:been )?saved(?: yet)?)\b/i;
const bare = (text) => String(text || '').replace(/[\s*_#>`-]+/g, ' ').trim();

/**
 * @param {import('./book.mjs').Turn} turn
 * @returns {{ id: string, text: string, title?: string, item?: string, isInAnswer?: true }[]}   `isInAnswer`: the answer has these words already
 */
export function textsOf(turn) {
  const answer = bare(turn.answer);
  return [
    ...turn.cards.filter(({ kind, summary }) => kind === 'save-notes' && summary).map(({ id, ids = [], summary }) => ({ id, text: summary, ...(ids[0] ? { item: ids[0] } : {}) })),
    ...(turn.texts || []),
  ].map((one) => (answer.includes(bare(one.text)) ? { ...one, isInAnswer: /** @type {const} */ (true) } : one));
}

/** An answer that only says that a text is ready or saved, when the person asked for that text and nothing shows it. */
export const isLostText = (turn) => ASKS_FOR_TEXT.test(turn.text || '') && !textsOf(turn).length
  && turn.answer.trim().length > 0 && turn.answer.length <= MAX_TALK && SAVE_RE.test(turn.answer) && READY_RE.test(turn.answer);
