/**
 * Mail that waits for a reply, as lines of "Needs you" in the Brief. One for each conversation, newest first. What an AI
 * understood of it never stands with a private mail: there it is only who wrote.
 */
import { cleanLine } from '../../text.mjs';

const nameOf = (author = '') => cleanLine(author, 200).replace(/\s*<[^<>]*>$/, '');

/** Mail of the person's own that did not go out, or perhaps did. @param {import('./outgoing-table.mjs').Outgoing[]} rows */
export const outgoingNeeds = (rows) => rows.filter(({ state }) => state === 'refused' || state === 'unsure').map(({ id, state, data }) => ({
  id: `mail:${id}`, kind: /** @type {const} */ ('mail'), title: cleanLine(data.subject) || '(no subject)',
  detail: state === 'refused'
    ? (data.problem?.kind === 'overdue' ? 'A message waited more than 24 hours and wasn’t sent. It’s in Drafts.' : 'Your mail was not sent. It is in Drafts.')
    : 'Counterphase can’t confirm this was sent. Check your Sent folder before sending again.',
}));

/** @param {any[]} items   As the door in use sees them @param {{ done?: string }} settings @param {(source: string) => boolean} hasBin */
export function mailNeeds(items, settings, hasBin) {
  const conversations = new Map();
  const waiting = items.filter(({ kind, status, mail }) => kind === 'mail' && status === 'active' && mail?.box === 'inbox');
  for (const item of [...waiting].sort((a, b) => b.publishedAt - a.publishedAt)) {
    const key = item.mail.conversation;
    if (conversations.has(key)) conversations.get(key).ids.push(item.id);
    else conversations.set(key, { head: item, ids: [item.id] });
  }
  return [...conversations.values()].filter(({ head }) => head.mail.group === 'reply' && !head.mail.isAnswered && !head.mail.signInCode).map(({ head, ids }) => {
    const ask = !head.private && head.mail.ask;
    const toBin = settings.done === 'bin' && hasBin(head.mail.account);
    return {
      id: `mail:${head.id}`, kind: /** @type {const} */ ('mail'), item: head.id, title: head.title, detail: [nameOf(head.author), ask].filter(Boolean).join('. '),
      actions: [{ label: toBin ? 'Delete' : 'Archive', icon: toBin ? 'trash' : 'archive', path: '/api/mail/act', body: { ids, to: toBin ? 'bin' : 'archive' } }],
    };
  });
}
