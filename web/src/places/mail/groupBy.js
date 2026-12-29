/**
 * Mail grouped by type, topic or sender, for the "Group" menu above the list. Everything comes from what the page already
 * knows about each mail: rules, the sorter's existing answer, labels, and who the person wrote to. Nothing is asked.
 */
import { isNoReply, isSelfNote, mailKind } from './kinds.js';
import { latestMailUpdates } from './designFacts.js';
import { keepGroups } from './inboxReview.js';
import { inboxOf, mailSenderKey } from './list.js';
import { isAccountSecurityNotice } from './trackingRoute.js';
import { senderName } from './views.js';

/** `priority` is the ordinary view, which the menu calls Importance. */
export const INBOX_GROUPINGS = Object.freeze({ priority: 'Importance', type: 'Type', topic: 'Topic', sender: 'Sender' });
export const isInboxGrouping = (value) => Object.hasOwn(INBOX_GROUPINGS, value);
export const inboxGroupingOf = (state) => (isInboxGrouping(state.mail?.inboxGrouping) ? state.mail.inboxGrouping : 'priority');

export const MAIL_TYPES = Object.freeze([
  ['people', 'People'],
  ['organisations', 'Organisations'],
  ['deliveries', 'Deliveries and orders'],
  ['money', 'Receipts and money'],
  ['bookings', 'Bookings'],
  ['signin', 'Sign-in codes and links'],
  ['newsletters', 'Newsletters'],
  ['notifications', 'Notifications'],
  ['other', 'Other'],
]);
const TOPICS = [['work', 'Work'], ['family', 'Family'], ['money', 'Money'], ['health', 'Health'], ['home', 'Home'], ['school', 'School'], ['travel', 'Travel'], ['clubs', 'Clubs']];
/** The sorter's type and the group it goes to. */
const SORTED_GROUPS = { person: 'people', organisation: 'organisations', order: 'deliveries', money: 'money', booking: 'bookings', signin: 'signin', newsletter: 'newsletters', promotion: 'other', notification: 'notifications', other: 'other' };
/** A code or link older than this no longer works. */
export const CODE_DEAD_MS = 24 * 3_600_000;

const LINK_RE = /(?<!\p{L})(?:magic link|(?:sign|log)[- ]?in link|(?:confirm|verify|activate) your (?:e-?mail|account)|lien de connexion|anmeldelink|enlace de acceso)(?!\p{L})/iu;
const RESET_RE = /(?<!\p{L})(?:(?:reset|change|forgot(?:ten)?) your password|password (?:reset|changed)|mot de passe|passwort|contraseña)(?!\p{L})/iu;
const CODE_RE = /(?<!\p{L})(?:(?:verification|security|sign[- ]?in|log[- ]?in|access|one[- ]time) (?:code|passcode|password)|passcode|code de (?:vérification|connexion|sécurité)|(?:bestätigungs|sicherheits|anmelde)code|código de (?:verificación|acceso|seguridad))(?!\p{L})/iu;
const ORDER_RE = /(?<!\p{L})(?:ordered|(?:your|new) order|order (?:confirm\p{L}*|received|placed|number|no\.?|#)|(?:for|of) your order|commande|bestellung|bestellbestätigung|pedido|ordine)(?!\p{L})/iu;
const PAID_RE = /(?<!\p{L})(?:receipt|invoice|refund|paid|facture|reçu|rechnung|quittung|factura|recibo|fattura|ricevuta)(?!\p{L})/iu;
const MONEY_RE = /(?<!\p{L})(?:(?:bank|account|monthly|card|billing|annual) statement|your (?:\p{L}+ )?(?:statement|bill|payslip)|(?:subscription|membership|policy|plan|insurance) (?:renewal|renews|will renew|expires)|(?:auto[- ]?)?renewal (?:notice|reminder)|direct debit|payment (?:due|reminder|received|failed)|relevé|prélèvement|kontoauszug|lastschrift)(?!\p{L})/iu;

/**
 * The type of a mail: what the sorter said, or rules for old, private and unsorted mail. A mail in which rules found a
 * code stays a sign-in mail whatever the sorter said, because only those rows are drawn without the code. The order of the checks matters: somebody the
 * person knows comes before what a subject sounds like.
 */
export function mailTypeOf(item) {
  const mail = item.mail || {};
  const title = String(item.title || '');
  if (isSelfNote(item)) return 'other';
  if (mail.signInCode) return 'signin';
  const kind = mailKind(item);
  const isBulk = Boolean(mail.isAutomatedOrBulk);
  const sender = mail.senderType || (isBulk || isNoReply(item) ? 'robot' : 'person');
  const isPersonal = sender === 'person' && !isBulk && mail.direct !== false;
  if (!isPersonal && (mail.isSignIn || CODE_RE.test(title))) return 'signin';
  if (Object.hasOwn(SORTED_GROUPS, mail.sortedType || '')) return SORTED_GROUPS[mail.sortedType];
  if (isPersonal && (mail.youWrote || mail.answersYou || item.personFavourite || mail.personScore > 0)) return 'people';
  if (!isPersonal && kind !== 'newsletter' && kind !== 'promotion'
    && (isAccountSecurityNotice(item) || LINK_RE.test(title) || RESET_RE.test(title))) return 'signin';
  // A word such as "weekly" in a letter from somebody is not a newsletter. Only the sorter may say so about a person.
  if (isPersonal && mail.sortState !== 'model' && !item.activeParcel && ['newsletter', 'alert', 'promotion'].includes(kind)) return 'people';
  if (kind === 'promotion') return 'other';
  if (mail.kind === 'booking') return 'bookings';
  if (kind === 'delivery' || mail.kind === 'order' || (kind === 'receipt' && ORDER_RE.test(title) && !PAID_RE.test(title))) return 'deliveries';
  if (kind === 'receipt' || mail.kind === 'receipt' || (!isPersonal && kind !== 'newsletter' && MONEY_RE.test(title))) return 'money';
  if (kind === 'newsletter') return 'newsletters';
  if (isPersonal) return 'people';
  if (sender !== 'robot' && (mail.youWrote || (!isBulk && kind !== 'alert'))) return 'organisations';
  if (kind === 'alert' || sender === 'robot') return 'notifications';
  return 'other';
}

const SIGN_IN_WORDS = [[CODE_RE, 'Sign-in code'], [RESET_RE, 'Password change'], [LINK_RE, 'Sign-in link']];
/**
 * A sign-in mail as its row may show it: who and when, and what sort of mail it is. Subjects often hold the code, and
 * labels for screen readers repeat the subject, so the row is drawn from a copy without the mail's own words.
 */
export function withoutSignInWords(item) {
  if (mailTypeOf(item) !== 'signin') return item;
  const { mail } = item;
  const linkTitle = mail?.signInLink && !mail.signInCode ? (mail.signInLink.kind === 'verify' ? 'Confirm your address' : 'Sign-in link') : '';
  const title = linkTitle || (mail?.signInCode || mail?.isSignIn) && 'Sign-in code' || SIGN_IN_WORDS.find(([words]) => words.test(item.title))?.[1] || 'Security notice';
  // The code and the link stay: the row offers them in a chip of its own, not in the mail's words.
  const { account, box, conversation, count, isAnswered, senderType, signInCode, signInLink } = mail || {};
  return {
    ...item, title, gist: '', body: '', why: '', overview: '', storyCopies: undefined,
    mail: { account, box, conversation, count, isAnswered, senderType, category: 'notification', ...(signInCode ? { signInCode } : {}), ...(signInLink ? { signInLink } : {}) },
  };
}

/** Many senders share these domains, so the domain does not say who writes. */
const SHARED_DOMAIN_RE = /(?:^|\.)(?:gmail\.com|googlemail\.com|outlook\.[a-z.]+|hotmail\.[a-z.]+|live\.[a-z.]+|yahoo\.[a-z.]+|icloud\.com|me\.com|mac\.com|aol\.com|gmx\.[a-z]+|proton\.me|protonmail\.com|privaterelay\.appleid\.com|substack\.com|beehiiv\.com|buttondown\.(?:com|email)|ghost\.io|mailchimpapp\.net|mcsv\.net|sendgrid\.net|amazonses\.com|googlegroups\.com|groups\.io)$/;
function organisationOf(domain) {
  const labels = domain.split('.');
  const isTwoPart = labels.length > 2 && labels.at(-1).length === 2 && /^(?:co|com|org|net|ac|gov|edu|or|ne)$/.test(labels.at(-2));
  return labels.slice(isTwoPart ? -3 : -2).join('.');
}

/** A person by address, an organisation by its domain, so that its orders and its news are one group. */
function senderIdentity(item) {
  const address = mailSenderKey(item);
  const domain = /@([^@\s]+)$/.exec(address)?.[1];
  const isPerson = mailTypeOf(item) === 'people' || (item.mail?.senderType === 'person' && !item.mail.isAutomatedOrBulk);
  return !domain || isPerson || SHARED_DOMAIN_RE.test(domain) ? address || item.id : organisationOf(domain);
}

/** The words that all the names of one sender begin with ("Acme Orders", "Acme News"), or the newest name. */
function sharedName(items) {
  const names = [...new Set(items.map((item) => senderName(item).trim()).filter(Boolean))];
  if (names.length < 2) return names[0] || 'Unknown sender';
  const words = names.map((name) => name.split(/\s+/));
  const end = words[0].findIndex((word, at) => words.some((other) => other[at]?.toLowerCase() !== word.toLowerCase()));
  return words[0].slice(0, end < 0 ? undefined : end).join(' ').replace(/[\s,:|–—-]+$/u, '') || names[0];
}

/** The person's own label rule, then the sorter's topic, then the local label. */
function topicOf(item) {
  const { label, action } = item.localLabel || {};
  const isTopic = (value) => TOPICS.some(([topic]) => topic === value);
  return [action === 'person-rule' ? label : '', item.mail?.sortedTopic, label].find(isTopic) || '';
}

const byTime = (a, b) => (b.publishedAt || 0) - (a.publishedAt || 0);

function collect(items, keyOf) {
  const found = new Map();
  for (const item of items) {
    const key = keyOf(item);
    if (!found.has(key)) found.set(key, []);
    found.get(key).push(item);
  }
  return found;
}

const group = (id, title, items, more = {}) => ({
  id, part: id, cap: 'held', title, section: 'grouped', tone: 'mail', rowKind: 'compact', isStrictCap: true, batchSize: 10,
  moreLabel: (n) => `Show ${n} more`, items, ...more,
});

/** The groups with something in them, in their order, each newest first. */
export function groupedMail(items, mode, now = Date.now()) {
  const sorted = [...items].sort(byTime);
  if (mode === 'type') {
    const found = collect(sorted, mailTypeOf);
    return MAIL_TYPES.flatMap(([type, title]) => {
      const rows = found.get(type) || [];
      if (type !== 'signin') return rows.length ? [group(`type-${type}`, title, rows)] : [];
      const isDead = (item) => now - (item.publishedAt || 0) >= CODE_DEAD_MS;
      const fresh = rows.filter((item) => !isDead(item));
      const dead = rows.filter(isDead);
      return [
        ...(fresh.length ? [group('type-signin', title, fresh)] : []),
        // Quiet: it starts folded.
        ...(dead.length ? [group('type-signin-old', 'Older codes', dead, { isQuiet: true })] : []),
      ];
    });
  }
  if (mode === 'topic') {
    const found = collect(sorted, topicOf);
    return [...TOPICS, ['', 'No topic']].flatMap(([label, title]) => (found.has(label) ? [group(`topic-${label || 'none'}`, title, found.get(label))] : []));
  }
  const senders = [...collect(sorted, senderIdentity)];
  const single = senders.filter(([, rows]) => rows.length === 1).flatMap(([, rows]) => rows);
  return [
    // An address is a stranger's text and ends up in attributes, so it is encoded.
    ...senders.filter(([, rows]) => rows.length > 1).map(([key, rows]) => group(`sender-${encodeURIComponent(key)}`, sharedName(rows), rows)),
    ...(single.length ? [group('sender-single', 'One-off senders', single, { isQuiet: senders.length > single.length })] : []),
  ];
}

/** The rows of the inbox in a grouped view. Unlike Importance it also has what waits in Tracking. */
export function groupedInboxRows(state, now = Date.now()) {
  const groups = groupedMail(latestMailUpdates(inboxOf(state)), inboxGroupingOf(state), now);
  return keepGroups(groups.flatMap(({ items }) => items), groups);
}
