/** Which messages belong together. */

/**
 * By the ids in their headers, inside one account. The subject alone is not enough here: "Invoice" is not a conversation.
 * @param {{ id: string, source: string, at: number, thread: string[] }[]} messages
 * @returns {Map<string, string>}   The id of a message -> that of the oldest one in its conversation
 */
export function groupThreads(messages) {
  const parent = new Map();
  const root = (key) => {
    let at = key;
    while (parent.get(at) !== at) at = parent.get(at);
    for (let one = key; one !== at;) {
      const next = parent.get(one);
      parent.set(one, at);
      one = next;
    }
    return at;
  };
  const keysOf = ({ id, source, thread }) => [id, ...thread.map((key) => `${source} ${key}`)];
  for (const message of messages) {
    const keys = keysOf(message);
    for (const key of keys) if (!parent.has(key)) parent.set(key, key);
    for (const key of keys) parent.set(root(key), root(keys[0]));
  }
  const oldest = new Map();
  for (const message of messages) {
    const key = root(message.id);
    const known = oldest.get(key);
    if (!known || message.at < known.at || (message.at === known.at && message.id < known.id)) oldest.set(key, message);
  }
  return new Map(messages.map(({ id }) => [id, oldest.get(root(id)).id]));
}

/**
 * Answered: the mailbox marked this incoming message answered, or the person's own message in the conversation is as
 * new as it or newer. A newer incoming message makes the conversation unanswered again.
 * @param {{ isAnswered?: boolean, at: number }} row   The newest incoming message @param {Array<{ role?: string, at: number }>} all   The conversation
 */
export const isAnsweredIn = (row, all) => Boolean(row.isAnswered) || all.some(({ role, at }) => role === 'sent' && at >= row.at);

export const AUTOMATIC_SENDER = /^(?:no[-_.]?reply|do[-_.]?not[-_.]?reply|notifications?|alerts?|mailer-daemon|postmaster)@/i;

/**
 * A person answered the person's own mail: they wrote in this conversation, and this incoming message, from a real
 * person, came after their newest message. Never true for bulk or automatic mail, or a message the person sent to
 * themselves (the same message is in Sent).
 * @param {{ id: string, isAnswered?: boolean, at: number }} row @param {Array<{ id: string, role?: string, at: number }>} all
 * @param {{ from?: { address?: string }, isBulk?: boolean, unsubscribe?: unknown, isAutomated?: boolean }} data   Of `row`
 */
export function answersPerson(row, all, data = {}) {
  if (data.isBulk || data.unsubscribe || data.isAutomated || AUTOMATIC_SENDER.test(data.from?.address || '')) return false;
  const sent = all.filter(({ role }) => role === 'sent');
  return sent.length > 0 && !sent.some(({ id }) => id === row.id) && !isAnsweredIn(row, all);
}
