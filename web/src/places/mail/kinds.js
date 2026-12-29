export const isSelfNote = item => item.mail?.isSelf || /^(?:fwd?:\s*)?note to self\b/iu.test(item.title || '');

/** Display categories derived from existing mail and carrier metadata. */
export function mailKind(item) {
  const { group, lane, displayCategory } = item.mail || {};
  const category = displayCategory === 'promotion' ? displayCategory : item.mail?.category || displayCategory;
  if (isSelfNote(item)) return 'other';
  if (category === 'promotion') return 'promotion';
  if (item.activeParcel) return 'delivery';
  if (category === 'notification') return 'alert';
  if (category === 'receipt' || category === 'delivery' || category === 'newsletter') return category;
  if (group === 'news' || lane === 'reading') return 'newsletter';
  return group === 'rest' || category === 'other' ? 'other' : 'person';
}

const FURNITURE_START = /^(?:(?:logo\s+)?(?:web version|view (?:this email |this post |it )?(?:in (?:your |a )?browser|online)|(?:read|open) (?:it )?in (?:the )?app|having trouble (?:reading|viewing)(?: this)?(?: email)?)[.!?]?\s*)+/i;
export const isMailFurniture = (text) => Boolean(text.trim()) && !text.trim().replace(FURNITURE_START, '').trim();

export function mailPreview(item, summary) {
  for (const candidate of [summary, item.gist, item.body]) {
    const text = String(candidate || '').trim().replace(FURNITURE_START, '').trim();
    const line = text.split(/\r?\n/).find((part) => part.trim() && !isMailFurniture(part))?.trim();
    if (line && line.toLowerCase() !== String(item.title || '').trim().toLowerCase()) return line;
  }
  return '';
}

const GREETING = /^(?:hi|hello|hey|dear|good (?:morning|afternoon|evening)|morning|evening|bonjour|bonsoir|salut|hallo|guten (?:morgen|tag|abend)|ciao|hola)\b[^.!?\n,:;]{0,40}[,!.:]\s*/iu;
/** A bare greeting is not a first line: the row shows the first sentence with content (design direction (b)). */
export function withoutGreeting(line) {
  const text = String(line || '').trim();
  const rest = text.replace(GREETING, '').trim();
  return rest || text;
}

export function newsletterEdition(item) {
  if (item.mail?.edition) return item.mail.edition;
  const firstLines = String(item.body || item.gist || '').split(/\r?\n/).slice(0, 4).join('\n');
  return /^(?:(?:issue|edition|number|numéro|édition)\s+|n°\s*)#?\d+(?!\d)/imu.exec(firstLines)?.[0] || '';
}

export const replySubject = item => String(item.title || '').replace(/^(?:re:\s*)+/i, '');

export function mailSubject(item) {
  if (mailKind(item) === 'alert' && /^(?:needs attention|alert|notification|account alert)[.!]?$/i.test(String(item.title || '').trim())) {
    return mailPreview(item) || item.title;
  }
  return item.title;
}

export function mailFact(item, text = item.body || item.gist || '') {
  if (mailKind(item) === 'delivery') {
    const { expectedDay, deliveryWindow } = item.activeParcel || {};
    return [item.mail?.deliveryDay || (!/^(?:Late|Collect)$/i.test(expectedDay) && expectedDay), item.mail?.deliveryWindow || deliveryWindow].filter(Boolean).join(' · ');
  }
  if (mailKind(item) !== 'receipt') return '';
  const due = /\b(?:due (?:on|by)|payment due:)\s+((?:\d{1,2}\s+[\p{L}]+(?:\s+\d{4})?|[\p{L}]+\s+\d{1,2}(?:,?\s+\d{4})?|\d{1,4}[-/]\d{1,2}[-/]\d{2,4}))\b/iu.exec(text)?.[1];
  return due ? `Due ${due}` : receiptAmount(text);
}

export function receiptAmount(text) {
  return /\b(?:amount|total)(?: (?:paid|due))?\s*[:\-]?\s*((?:CHF|USD|EUR|GBP|[£€$])\s*\d+(?:[,.]\d+)*)\b/i.exec(text || '')?.[1] || '';

}

const dateKey = (item) => Number.isFinite(item.publishedAt) ? new Date(item.publishedAt).toDateString() : item.id;
const sender = (item) => String(item.author || '').match(/(?:<([^<>]+@[^<>]+)>|^([^\s<>@]+@[^\s<>@]+))$/)?.slice(1).find(Boolean)?.toLowerCase();

/** Match only the same account, sender and literal problem (or edition day). */
export function mailRuns(items, kind) {
  const runs = new Map();
  for (const item of [...items].sort((a, b) => (b.publishedAt || 0) - (a.publishedAt || 0))) {
    const who = sender(item);
    const subject = String(mailSubject(item) || '').trim().replace(/^(?:(?:re|fw|fwd):\s*)+/i, '').toLowerCase();
    const key = who && !item.private && (kind === 'newsletter' || subject)
      ? JSON.stringify([item.mail?.account, who, kind === 'alert' ? subject : dateKey(item)])
      : item.id;
    if (!runs.has(key)) runs.set(key, []);
    runs.get(key).push(item);
  }
  return [...runs.values()];
}

/** Normalised subject stem for grouping repeated near-identical records from one sender. */
export function recordSubjectStem(title) {
  let clean = String(title || '').trim().replace(/^(?:(?:re|fw|fwd):\s*)+/i, '').trim();
  // Strip trailing " - <location/variant>" when at least two words precede it (e.g. "Parcel needs a delivery choice - Aster Library").
  const dash = /^(.{6,}?\S)\s+[-–—]\s+\S.*$/.exec(clean);
  if (dash && dash[1].trim().split(/\s+/).length >= 2) clean = dash[1].trim();
  clean = clean.replace(/(?:#|\border\s+)[a-z0-9-]{3,}\b/gi, '').replace(/\b\d{4,}\b/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
  return clean;
}

const isRepeatableRecord = (item) => Boolean(
  item && !item.private && !item.pinned
  && (item.mail?.isAutomatedOrBulk
    || ['order', 'booking', 'receipt', 'confirmation'].includes(item.mail?.kind)
    || ['delivery', 'receipt', 'alert'].includes(mailKind(item))
    || /\b(?:parcel|delivery|order|booking|receipt|invoice|bill|statement)\b/i.test(item.title || '')),
);

/**
 * Group repeated near-identical records from the same sender (same account, sender address and normalised subject stem)
 * into one row with `mail.repeatCount` so bulk automated notices never crowd the Priority list.
 */
export function collapseRepeatedRecords(items, selectedId = null) {
  if (!Array.isArray(items) || items.length < 2) return items;
  const groups = new Map();
  const order = [];
  for (const item of items) {
    const who = sender(item);
    const stem = isRepeatableRecord(item) ? recordSubjectStem(item.title) : '';
    const key = who && stem ? JSON.stringify([item.mail?.account || '', who, stem]) : `id:${item.id}`;
    if (!groups.has(key)) {
      groups.set(key, []);
      order.push(key);
    }
    groups.get(key).push(item);
  }
  return order.map((key) => {
    const run = groups.get(key);
    if (run.length === 1) return run[0];
    const lead = (selectedId && run.find((one) => one.id === selectedId)) || run[0];
    return { ...lead, mail: { ...lead.mail, repeatCount: run.length, repeatIds: run.map((one) => one.id) } };
  });
}

export function isNoReply(item, detail) {
  const addresses = [item?.author, detail?.from?.address, detail?.replyTo?.address];
  return addresses.some(value => /(?:^|<|\s)(?:no[._-]?reply|do[._-]?not[._-]?reply)(?:\+[^@\s<>]+)?@/i.test(value || ''));
}

const FLOOR_MS = 7 * 86_400_000;
/** Answered by the person's own later message, not only by the mailbox's flag (server: mail/reading.mjs). */
export const isSettledByPerson = (item) => Boolean(item.mail?.isAnswered) && item.mail?.answeredBy !== 'flag';

/**
 * A floor, never a decision (Astra's review, 21 Dec 2026): a fresh message from a real person answering the person
 * stays at least in Updates, whatever the model said, until the person answers it with a message of their own, moves,
 * lowers or archives it. Whether it needs a reply is the model's call.
 */
export function isFreshReplyToPerson(item, now = Date.now()) {
  const mail = item.mail;
  if (!mail || item.kind !== 'mail' || item.status !== 'active' || (mail.box && mail.box !== 'inbox')) return false;
  if (!(mail.answersYou || mail.isReply) || mail.isAutomatedOrBulk || isSettledByPerson(item)) return false;
  if (item.lowered || item.sectionChoice || isNoReply(item) || mailKind(item) !== 'person') return false;
  return Number.isFinite(item.publishedAt) && now - item.publishedAt < FLOOR_MS;
}
