/** The conversations of Ask. Only this feature reads them, and only for the person: no agent and no other program gets one. */
import { openTable } from '../../database.mjs';

/** Not one of the numbered steps, so that an earlier version still opens the database and leaves it alone. */
export const ASK_TABLES = 'CREATE TABLE IF NOT EXISTS ask_conversations (id TEXT PRIMARY KEY, data TEXT NOT NULL);';

/** For the copies: a conversation goes with everything that its agent was given. @param {import('node:sqlite').DatabaseSync} db @param {(id: string) => boolean} isGone */
export function forgetConversations(db, isGone) {
  const table = openTable(db, 'ask_conversations');
  for (const [id, { refs = [] }] of table.read()) if (refs.some(isGone)) table.remove(id);
}
