/**
 * What mail is signed with: the setting “Sign mail as”, or an account's own text in its place. It is the person's own text.
 * While there is none, a first value is suggested from what is here already (their own sent mail, or their name on it). No
 * model is asked, no mailbox is read for it, and nothing is used before the person says so.
 */
import { isClosing, isNameLine, isSignOff, MAX_SIGNATURE } from '../../../src/shared/mail-signature.js';
import { sourceOfAccount } from '../../account-book.mjs';
import { CounterphaseError } from '../../errors.mjs';
import { cleanLine } from '../../text.mjs';
import { stripQuotedAndSignatures } from '../ai/field-projection.mjs';

const MAX_SENT = 30;
/** A name that closes only one mail says too little. */
const MIN_TIMES = 2;
/** Below the name there can be a job, a phone number and an address. */
const CLOSING_LINES = 6;

const tidy = (line) => line.trim().replace(/^[-–—\s]+|[,;!\s]+$/gu, '').replace(/([^.\s]{2,})\.$/u, '$1');
const words = (name) => name.toLowerCase().split(/\s+/).filter((word) => word.length > 1);

/** The name that closes one mail, or ''. @param {string} text @param {string} display */
export function closingName(text, display = '') {
  const lines = stripQuotedAndSignatures(text).split('\n').map((line) => line.trim()).filter(Boolean);
  const own = new Set(words(display));
  for (let at = lines.length - 1; at >= Math.max(0, lines.length - CLOSING_LINES); at -= 1) {
    const inline = /^([^,]+),\s*(\S.*)$/u.exec(lines[at]);
    if (inline && isClosing(inline[1]) && isNameLine(tidy(inline[2]))) return tidy(inline[2]);
    const name = tidy(lines[at]);
    if (!at || !isNameLine(name)) continue;
    // A comma also ends the greeting, so it only counts further down.
    if (isClosing(lines[at - 1]) || (at > 1 && isSignOff(lines[at - 1])) || words(name).some((word) => own.has(word))) return name;
  }
  return '';
}

/** @param {{ texts: string[], display?: string }} known @returns {string}   '' when nothing is clear */
export function suggestSignature({ texts, display = '' }) {
  const found = new Map();
  for (const text of texts) {
    const name = closingName(text, display);
    if (name) found.set(name.toLowerCase(), { name, times: (found.get(name.toLowerCase())?.times || 0) + 1 });
  }
  const [first, second] = [...found.values()].sort((a, b) => b.times - a.times);
  if (first?.times >= MIN_TIMES && first.times > (second?.times || 0)) return first.name;
  const name = cleanLine(display, 80);
  return name.includes('@') ? '' : name;
}

/** @param {{ table: any, book: any, signAs: () => string }} parts   `signAs`: the name for every account without its own */
export function createSignatures({ table, book, signAs }) {
  const ideas = new Map();
  const accountOf = (source) => book.list('mail').find((account) => sourceOfAccount(account) === source);

  function ideaOf(source) {
    const from = table.contentVersion();
    const known = ideas.get(source);
    if (known?.from === from) return known.idea;
    const sent = table.recentByRole(source, 'sent', MAX_SENT).map(({ n }) => table.read(n)?.data).filter(Boolean);
    const display = sent.find((data) => data.from?.name)?.from.name || '';
    const idea = suggestSignature({ texts: sent.map((data) => data.text || ''), display });
    ideas.set(source, { from, idea });
    return idea;
  }

  return {
    /** What the person's page is told of one account. @param {string} source */
    shown(source) {
      const { text = '', asked = false } = accountOf(source)?.signature || {};
      if (text) return { signature: text };
      const idea = signAs() ? '' : ideaOf(source);
      return idea ? { signatureIdea: idea, ...(asked ? { signatureAsked: true } : {}) } : {};
    },
    /** Every signature, so that none goes out with a draft. */
    texts: () => [...book.list('mail').map(({ signature }) => signature?.text || ''), signAs()].filter(Boolean),
    /** An empty text goes back to the name for every account. `asked`: not suggested again while a mail is written. @param {{ account?: unknown, text?: unknown, asked?: unknown }} body */
    async set({ account: source, text, asked }) {
      if ((text !== undefined && (typeof text !== 'string' || text.length > MAX_SIGNATURE)) || (asked !== undefined && asked !== true) || (text === undefined && !asked)) {
        throw new CounterphaseError(`A signature can have ${MAX_SIGNATURE} characters at most.`, 'invalid_request');
      }
      const account = accountOf(source);
      if (!account) throw new CounterphaseError('That account is not connected.', 'not_found');
      await book.update((all) => all.map((one) => (one.id !== account.id ? one
        : { ...one, signature: { text: text === undefined ? one.signature?.text || '' : text.replace(/\r\n?/g, '\n').trim(), asked: true } })));
    },
  };
}
