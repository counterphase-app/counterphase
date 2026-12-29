/** Refresh in the Brief: when it can be used, and what it says. The server decides (server/modules/brief/editions.mjs, `refresh`). */

/** How long "Nothing new since 12:30." stays. */
export const REFRESH_NOTE_MS = 6000;

const time = (at) => new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

/** The server says with `refresh` that editions are written here, and there is one to refresh. */
export const canRefreshBrief = (state) => Boolean(state.isServerMode && !state.isReadOnly && state.server?.brief?.edition?.refresh
  && state.server.brief.edition.paragraphs?.length);

/** Why Refresh waits, or null when it can be used now. */
export function refreshHeld(edition, now = Date.now()) {
  const { availableAt, writing } = edition?.refresh || {};
  if (writing || edition?.state === 'writing') return { why: 'busy', title: 'A new edition is being written.' };
  return availableAt > now ? { why: 'recent', availableAt, title: `You can refresh again at ${time(availableAt)}.` } : null;
}

/** What to keep of an answer that started nothing. */
export const refreshNote = ({ why, since, availableAt, pause }) => ({ why, since, availableAt, pause });
