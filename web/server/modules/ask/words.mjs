/** What the agent of Ask is told while it works, apart from the system prompt (prompt.mjs) and the tools (tools.mjs). */

/** The person asked for a text, and the save has none. */
export const TEXT_FIRST = 'The person asked for a text. Give it in full as summary, so that they can read it in the conversation. Call this again without summary only when they want the item alone.';

/** Asked once more, when the answer only said that a text is ready. */
export const SHOW_THE_TEXT = 'You worked on this just now and answered only that the text is ready or not saved yet. The person can’t see it. Write the whole text in your answer now. Don’t save anything and don’t mention saving.';

/** The result of detailed_note. */
export const NOTE_SHOWN = 'The note is in the conversation in full, with buttons to save, export and copy it. Don’t repeat it. Answer with one short sentence at most.';

export const DETAILED_NOTE = 'Write a detailed, structured note about one item, made for keeping: in short, its sections, key facts, quotations and open questions. Use it when the person asks for a detailed or structured summary, or a full note, of one article, mail, episode or video. It takes a minute, and it appears in the conversation in full. It saves nothing.';

export const PICTURES_HERE = 'Pictures you can show, by writing the name on a line of its own:';
