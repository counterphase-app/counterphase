import { importantMail, inboxConversation, settledMail } from '../mail/list.js';

/**
 * A fresh written edition when the person comes back to the Brief (Test 8.1, item 8, Marc's decision (b)): after 30
 * minutes or more away from it, if the edition no longer agrees with Waiting for you, the page asks the server for one.
 * Only on that return, never in the background, never while the person reads or has a row open. The server writes at
 * most one in 30 minutes, in the slot there is (server/modules/brief/editions.mjs, `fresh`).
 */
export const FRESH_AWAY_MS = 30 * 60_000;
export const FRESH_EVERY_MS = 30 * 60_000;

/** The mail the written edition names: what its mail paragraphs cite. */
export const namedMail = (edition) => [...new Set((edition?.paragraphs || [])
  .filter(({ section }) => section === 'mail').flatMap(({ ids }) => ids || []))];

/**
 * Why the written edition no longer agrees with Waiting for you, or '' when it does:
 * - 'archived': a mail it names left the inbox;
 * - 'replied': a mail it names was answered;
 * - 'conversation': a mail that needs the person arrived since, in a conversation it names;
 * - 'outranks': a mail that needs the person arrived since and stands above a mail it names (or it names none).
 * `waiting` is Waiting for you in its order: every shared account, as the Brief shows it.
 */
export function editionDisagreement(state, waiting = [], now = Date.now()) {
  const edition = state.server?.brief?.edition;
  if (!edition?.paragraphs?.length) return '';
  const named = namedMail(edition);
  const byId = new Map(state.items.map((item) => [item.id, item]));
  const settled = settledMail(state, now);
  for (const id of named) {
    const item = byId.get(id);
    if (!item || item.status !== 'active' || (item.mail?.box && item.mail.box !== 'inbox')) return 'archived';
    if (settled(item)) return 'replied';
  }
  const since = edition.cutoff ?? edition.at ?? 0;
  const namedSet = new Set(named);
  const threads = new Set(named.map((id) => inboxConversation(byId.get(id))));
  const lowestNamed = waiting.findLastIndex(({ id }) => namedSet.has(id));
  for (const [rank, item] of waiting.entries()) {
    if (namedSet.has(item.id) || (item.publishedAt || 0) <= since) continue;
    if (threads.has(inboxConversation(item))) return 'conversation';
    if (!named.length || rank < lowestNamed) return 'outranks';
  }
  return '';
}

/** What keeps a fresh edition back: a row open in place, a reply being written, the whole edition or an item being read. */
export const isReadingBrief = (state) => Boolean(Object.values(state.briefSummaries || {}).some((one) => one.isOpen) || state.briefOpenId || state.briefReplyId || state.briefLonger || state.feed?.openTopic || state.mobileDetailOpen);

/**
 * Follows whether the person looks at the Brief. `look(view)` is called with every published view; `ask(reason)` is
 * called at most once for each return of 30 minutes or more, and at most once in FRESH_EVERY_MS.
 */
export function watchBriefReturn({ now = Date.now, ask }) {
  let lookingSince = null;
  let leftAt = null;
  let returned = false;
  let askedAt = -Infinity;
  return function look(view, { isVisible = true } = {}) {
    const at = now();
    const isLooking = view.section === 'today' && isVisible && view.isServerMode !== false;
    if (!isLooking) {
      if (lookingSince !== null) leftAt = at;
      lookingSince = null;
      return '';
    }
    if (lookingSince === null) {
      lookingSince = at;
      returned = leftAt !== null && at - leftAt >= FRESH_AWAY_MS;
      leftAt = null;
    }
    // A row open, a reply or the whole edition: the return waits until the person is done.
    if (!returned || isReadingBrief(view)) return '';
    returned = false;
    if (at - askedAt < FRESH_EVERY_MS) return '';
    const reason = editionDisagreement(view, view.waitingMail ?? importantMail(view, at), at);
    if (!reason) return '';
    askedAt = at;
    ask(reason);
    return reason;
  };
}
