/** What the person wrote here, in the shape in which the page and the phone show any other mail. */
import { cleanLine } from '../../text.mjs';
import { parsePeople } from './mime.mjs';
import { sizeLabel } from './sync.mjs';

/** In a list: not what was never typed in, and not what is in the mailbox already. @param {import('./outgoing-table.mjs').Outgoing | null} row */
export const unfinished = (row) => Boolean(row && !row.data.isFresh && !['binned', 'gone'].includes(row.state) && row.data.copy !== 'done');

const titleOf = ({ subject }) => cleanLine(subject) || '(no subject)';

export function toListItem({ id, source, state, changedAt, data }, name) {
  const text = data.text.trim();
  return {
    id, kind: 'mail', module: 'mail', author: name ? `To ${name}` : 'No address yet', title: titleOf(data), gist: cleanLine(text.slice(0, 1000), 220), body: text, priority: 'normal', chips: [],
    publishedAt: changedAt, status: 'active', saved: false, pinned: false, userNote: '', read: true, sortOrder: 0,
    mail: { account: source, box: state === 'sent' ? 'sent' : 'drafts', conversation: id, count: 1, hasFiles: Boolean(data.files?.length), isAnswered: false, writing: state === 'text' ? 'sending' : state },
  };
}

/** Only to read. */
export function openAsMail({ id, state, changedAt, data }) {
  const text = [data.text, ...(data.hasQuote && data.quote ? [data.quote.intro, data.quote.text.replace(/^/gm, '> ')] : [])].filter(Boolean).join('\n\n');
  return {
    id, title: titleOf(data), author: '', from: { name: '', address: '' }, to: parsePeople(data.to), cc: parsePeople(data.cc), at: changedAt, text,
    files: (data.files || []).map(({ name, bytes }, n) => ({ n, name, size: sizeLabel(bytes), isAway: true })), pictures: 0,
    box: state === 'sent' ? 'sent' : 'drafts', folder: state === 'sent' ? 'Sent' : 'Drafts', conversation: [],
  };
}
