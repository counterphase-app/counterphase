/**
 * One mail as Ask may read it, in the inbox or archived. Whether it may is decided here each time, by the same rules as
 * everywhere: the account, the rules and marks, and the conversation. Nothing in here is reachable from outside this server.
 */
import { CounterphaseError } from '../../errors.mjs';
import { rememberSignInCode, signInMail, signInCodeOf, withoutSignInCodes } from '../../sign-in-codes.mjs';
import { MAX_WHOLE_MAIL_CHARS, readableMail } from './sort-prompt.mjs';

/** What the person wrote or threw away. */
const ASIDE = ['sent', 'drafts', 'bin', 'junk'];
const MAX_KEPT = 24;

/** @param {{ doors: any, privacy: any, table: any, reading: any, load: (id: string) => Promise<{ text: string }>, isIssue?: (id: string) => boolean }} parts   `load` gives all of a mail, from the mailbox */
export function createAgentMail({ doors, privacy, table, reading, load, isIssue = () => false }) {
  /** Cleaned answers for mail that is only here in part. In memory only. @type {Map<string, { kept: string, answer: { text: string, note?: string } }>} */
  const loaded = new Map();

  /** @param {string} id @returns {{ refused: 'private' | 'aside' } | { title: string, kept: string, isPart: boolean, place?: any } | null}   Null when it is no mail that is here */
  function look(id) {
    if (typeof id !== 'string') return null;
    const own = doors.person.getItem(id);
    // What is an item is there for an agent only when the agents' door has it.
    if (own) {
      if (own.kind !== 'mail') return null;
      const item = doors.agents.getItem(id);
      return item && privacy.isSourceOpen(item.sourceId) ? { title: own.title, kept: own.body, isPart: reading.isPart(id) } : { refused: 'private' };
    }
    const places = table.places(id);
    if (!places.length) return null;
    const place = reading.placeOf(id);
    if (!doors.agents.seesSource(place.source)) return { refused: 'private' };
    const rows = table.lightById(id) || [];
    // One mail can be in several folders. Private in one of them is private.
    const all = [place, ...places.map((one) => {
      const row = rows.find(({ n }) => n === one.n);
      return { ...one, role: row?.role ?? '', shownIn: row?.folder ?? one.folder };
    })];
    if (all.some((one) => reading.privateMark(one).private)) return { refused: 'private' };
    if (all.some(({ role }) => ASIDE.includes(role))) return { refused: 'aside' };
    return { title: place.data.title, kept: place.data.text ?? place.data.excerpt, isPart: true, place };
  }

  /** Sign-in mail is told by the mail itself: the agents' door took the code out already. */
  function answerOf(id, title, text) {
    const code = signInMail({ subject: title, text });
    if (code) {
      rememberSignInCode(code.code);
      return { text: '', note: 'This mail has a sign-in code, so its text is withheld from you.' };
    }
    const found = readableMail(text, MAX_WHOLE_MAIL_CHARS, { isIssue: isIssue(id) });
    return { text: found.text, ...(found.isStart ? { note: 'This is only the start of a longer mail. You can’t get the rest.' } : found.text ? {} : { note: 'This mail has no text of its own.' }) };
  }

  function keep(id, { title, kept }, text) {
    loaded.delete(id);
    if (loaded.size >= MAX_KEPT) loaded.delete(loaded.keys().next().value);
    loaded.set(id, { kept, answer: answerOf(id, title, text) });
  }

  return {
    look, keep,
    forget: (id) => void loaded.delete(id),
    /** Why a mail that is here is not for an agent. @param {string} id @returns {'private' | 'aside' | ''} */
    refusal: (id) => look(id)?.refused || '',
    /** An archived mail that an agent may see, without its text. Null for everything else, also for what is an item: that comes from the agents' door. @param {string} id */
    item(id) {
      const found = look(id);
      if (!found?.place) return null;
      const code = signInCodeOf({ subject: found.title, text: found.kept });
      if (code) rememberSignInCode(code.code);
      const { kind, module, sourceLabel, author, timestampLabel, publishedAt, read } = reading.asItem({ ...found.place, folder: found.place.shownIn });
      return { id, kind, module, title: withoutSignInCodes(found.title), sourceLabel, author, timestampLabel, publishedAt, read, status: 'archived', gist: '', body: '', isAway: true };
    },
    /** The pictures that stand in a mail, in its order, for an answer about it. The page draws one only when the person let the pictures of that mail load. @param {string} id @returns {{ part: string, words: string, isMail: true }[]} */
    pictures(id) {
      const found = look(id);
      if (!found || found.refused || signInMail({ subject: found.title, text: found.kept })) return [];
      return reading.picturesIn(id).map(({ key, words }) => ({ part: key, words, isMail: true }));
    },
    /** @param {string} id @returns {Promise<{ text: string, note?: string }>} */
    async text(id) {
      const check = () => {
        const found = look(id);
        if (!found || found.refused) throw new CounterphaseError('This mail is not there for you.', 'not_found');
        return found;
      };
      const found = check();
      const here = answerOf(id, found.title, found.kept);
      if (!found.isPart || (!here.text && signInMail({ subject: found.title, text: found.kept })) || here.text.length >= MAX_WHOLE_MAIL_CHARS) return here;
      if (loaded.get(id)?.kept !== found.kept) {
        const whole = await load(id).catch(() => null);
        // It can have become private while the mailbox answered.
        check();
        if (!whole) return { text: here.text, note: here.text ? 'The rest of this mail could not be loaded just now, so this is only a part of it.' : 'The text of this mail could not be loaded just now.' };
        return answerOf(id, found.title, whole.text);
      }
      return loaded.get(id).answer;
    },
  };
}
