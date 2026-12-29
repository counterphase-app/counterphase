/**
 * Canonical section title, Comms-approved wording and helpers for P2 ("Done when").
 * Zero imports so both the server and the web client share one source.
 */

export const DONE_LOOKS_LIKE_LABEL = 'Done when';
export const LATEST_UPDATE_LABEL = 'Latest update';
export const DONE_LOOKS_LIKE_PLACEHOLDER = 'the deck is sent to Sam';
export const DONE_LOOKS_LIKE_ADD_MENU_LABEL = `Add “${DONE_LOOKS_LIKE_LABEL}”`;
export const DONE_LOOKS_LIKE_REMOVE_MENU_LABEL = `Remove “${DONE_LOOKS_LIKE_LABEL}”`;
export const DONE_LOOKS_LIKE_EDIT_LABEL = 'Edit';
export const DONE_LOOKS_LIKE_ADD_LABEL = 'Add';
export const NOT_THE_GOAL_LABEL = 'Not the goal';
export const NOT_THE_GOAL_TITLE = 'Tell your agent this isn’t the goal';

/** Max characters and lines for "Done looks like". */
export const DONE_LOOKS_LIKE_MAX_CHARS = 600;
export const DONE_LOOKS_LIKE_MAX_LINES = 3;
export const GOAL_NOTE_MAX_CHARS = 500;

/**
 * Formats the change line verbatim per Comms:
 * - Edited by the person: `Edited by you at {time}`
 * - Changed by an agent: `Changed by {agent} at {time} · was “{previous}”`
 * - Changed, no agent name: `Changed at {time} · was “{previous}”`
 * @param {{ by?: 'agent' | 'person', agent?: string, time: string, previous?: string }} change
 */
export function formatDoneLooksLikeChange({ by, agent, time, previous }) {
  if (by === 'person') return `Edited by you at ${time}`;
  const prev = String(previous || '').replace(/\s*\n+\s*/g, ' ').trim();
  if (agent) return `Changed by ${agent} at ${time} · was “${prev}”`;
  return `Changed at ${time} · was “${prev}”`;
}

/** Verbatim Comms message sent to the agent when the person edits "Done looks like". */
export function agentMessageOnEdit(newText) {
  const flat = String(newText || '').replace(/\s*\n+\s*/g, ' ').trim();
  return `The person changed “${DONE_LOOKS_LIKE_LABEL}” to: “${flat}”. Follow this as the goal, and don’t change it back without asking.`;
}

/** Verbatim Comms message sent to the agent when the person presses "Not the goal". */
export function agentMessageOnNotTheGoal(note = '') {
  const trimmed = String(note || '').replace(/\s*\n+\s*/g, ' ').trim();
  if (trimmed) {
    return `The person marked “${DONE_LOOKS_LIKE_LABEL}” as not the goal: “${trimmed}”. Confirm what done should look like before continuing.`;
  }
  return `The person marked “${DONE_LOOKS_LIKE_LABEL}” as not the goal. Pause and ask what done should look like before continuing.`;
}
