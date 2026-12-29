/**
 * Leaves a newsletter, only after the person asked for it and only as its header says (RFC 8058): one request to the
 * address there, with fixed words. Nothing in the text of a mail is used, and no page is opened or followed.
 */
import { CounterphaseError } from '../../errors.mjs';
import { clip } from '../../text.mjs';

const ONE_CLICK = 'List-Unsubscribe=One-Click';
const ANSWER_MS = 20_000;

/** Where the request goes, for a mail that can be used for it. @param {{ role: string, data: import('./table.mjs').MailData }} place */
export function leaveAt({ role, data }) {
  if (!data.unsubscribe || ['sent', 'drafts', 'junk'].includes(role)) return '';
  try {
    return new URL(data.unsubscribe.url).hostname;
  } catch {
    return '';
  }
}

/**
 * @param {{ changes: ReturnType<typeof import('./change-table.mjs').openChangeTable>, placeOf: (id: string) => any, isMarked: (place: any) => boolean, fetchFn: typeof import('../../safe-fetch.mjs').safeFetch, now: () => number, labelOf: (source: string) => string }} parts
 *   `isMarked`: the person made this mail itself private, so nobody outside hears of it
 */
export function createUnsubscribe({ changes, placeOf, isMarked, fetchFn, now, labelOf }) {
  /** One request at a time for each address, however often the person clicks. @type {Map<string, Promise<any>>} */
  const running = new Map();

  function keep(place, sender, patch) {
    const { source, id, n, at, data } = place;
    changes.record({
      source, at: now(), kind: 'unsubscribe', title: clip(data.from.name || sender, 200), count: 1, account: labelOf(source), sender,
      mails: [{ n, id, at, externalId: data.externalId, messageId: data.messageId }], ...patch,
    });
  }

  async function ask(place) {
    const host = leaveAt(place);
    const sender = place.data.from.address.toLowerCase();
    const refuse = (message) => {
      keep(place, sender, { state: 'refused', message, isNoted: true });
      throw new CounterphaseError(message, 'unavailable');
    };
    const answer = await fetchFn(place.data.unsubscribe.url, { form: ONE_CLICK, timeoutMs: ANSWER_MS, maxBytes: 256 * 1024 }).catch((err) =>
      refuse(err.code === 'private_address' ? `${host} is not a public address, so nothing was sent.` : `${host} did not answer, so you may still get this mail. Try again later.`));
    if (answer.status < 200 || answer.status > 299) refuse(`${host} did not accept the request. Nothing else was tried.`);
    keep(place, sender, { state: 'done' });
    return { state: 'done', at: host };
  }

  return {
    /** @param {{ id: string }} asked */
    unsubscribe({ id } = {}) {
      if (typeof id !== 'string') throw new CounterphaseError('Choose which mail.', 'invalid_request');
      const place = placeOf(id);
      if (!leaveAt(place) || isMarked(place)) throw new CounterphaseError('This mail has no safe way to unsubscribe.', 'conflict');
      const { url } = place.data.unsubscribe;
      if (!running.has(url)) running.set(url, ask(place).finally(() => running.delete(url)));
      return running.get(url);
    },
  };
}

/** When the person left this sender, or undefined. */
export const leftAt = (changes, address) =>
  changes.list().find(({ kind, state, sender }) => kind === 'unsubscribe' && state === 'done' && sender === address.toLowerCase())?.at;
