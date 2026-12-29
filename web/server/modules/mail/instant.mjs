/**
 * What a mail is recognised as the moment it is here, by rules alone, for the person's own page: a sign-in or
 * confirmation link, a pickup code, a ticket or booking. Sign-in codes are found beside it (sign-in-codes.mjs).
 * Nothing here is sent anywhere.
 */
import { isSignInLinkMail, pickupCodeOf, signInLinkOf } from '../../sign-in-codes.mjs';
import { parseTicketText } from './tickets.mjs';

const TICKET_WORDS = /\b(?:boarding pass|e-?tickets?|tickets?|booking|reservation|admit one)\b/i;

/** By mail and content, so that listing does not read every mail again. @type {Map<string, object>} */
const known = new Map();

/**
 * @param {{ id: string, title?: string, body?: string, gist?: string }} item
 * @param {() => { rich?: any[] }} read   Gives what is kept of the mail
 * @returns {{ signInLink?: { url: string, kind: 'signin' | 'verify' }, pickupCode?: string, ticket?: 'Boarding pass' | 'Booking' | 'Ticket' }}
 */
export function instantFacts(item, read) {
  const title = item.title || '';
  const text = item.body || item.gist || '';
  const key = `${item.id}|${title.length}|${text.length}`;
  const hit = known.get(key);
  if (hit) return hit;
  let link = signInLinkOf({ subject: title, text });
  // The link of an HTML mail is not in its text. The mail itself is read only for one that says it is such a mail.
  if (!link && isSignInLinkMail({ subject: title, text })) link = signInLinkOf({ subject: title, text, blocks: read().rich });
  const pickupCode = pickupCodeOf(`${title}\n${text}`);
  const ticket = !/^\s*re\s*:/i.test(title) && TICKET_WORDS.test(`${title}\n${text.slice(0, 2000)}`) && parseTicketText({ subject: title, text });
  const facts = {
    ...(link ? { signInLink: link } : {}),
    ...(pickupCode ? { pickupCode } : {}),
    ...(ticket ? { ticket: /boarding pass/i.test(`${title}\n${text}`) ? 'Boarding pass' : /\b(?:booking|reservation)\b/i.test(title) ? 'Booking' : 'Ticket' } : {}),
  };
  if (known.size > 2000) known.delete(known.keys().next().value);
  known.set(key, facts);
  return facts;
}
