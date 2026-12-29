/** Deterministic held-back category, lane and Worth reading fallback when no agent verdict is present. */
import { isKnownShop } from '../tracking/rules.mjs';

export const HELD_CATEGORIES = Object.freeze(['newsletter', 'promotion', 'notification', 'receipt', 'delivery', 'other']);
export const MAIL_LANES = Object.freeze(['matters', 'recent', 'earlier', 'reading', 'held']);

const DELIVERY_RE = /\b(out for delivery|dispatched|shipped|shipment|tracking(?: number| update)?|parcel|courier|royal mail|dpd|dhl|ups|fedex|evri|hermes|arriving (?:today|tomorrow|mon|tue|wed|thu|fri|sat|sun)|order is on its way|on its way|delivered)\b/i;
const DELIVERY_SENDER_RE = /^(dispatch|shipping|tracking|delivery|parcels?|courier)@/i;

/** Carries over Mac Categoriser.swift (commit 1f67a577): order confirmations sort as Receipts, not Notifications. */
const RECEIPT_RE = /(^\s*ordered\b|\b(receipt|invoice|payment (?:received|confirmation|successful)|order (?:confirmation|confirmed|received|placed)|thank(?:s| you) for (?:your )?(?:order|payment|purchase)|your purchase|purchase confirmation|billing statement|electricity statement|gas statement|monthly bill|tax invoice|order (?:no\.?|number|#)\s*[a-z0-9-]+|charged|paid [£$€]|subscription renewed|your receipt|re[çc]u|facture|confirmation de (?:commande|paiement)|commande confirm[ée]e?|recibo|factura|confirmaci[óo]n de (?:pedido|pago)|rechnung|quittung|bestellbest[äa]tigung|ricevuta|fattura|conferma d['’]?ordine)\b)/i;
const RECEIPT_SENDER_RE = /^(billing|receipts?|invoices?|payments?|orders?|auto[-_.]?confirm)@/i;

const PROMO_RE = /\b(\d{1,2}%\s*off|flash sale|clearance|voucher|coupon|promo(?:tional)? code|2 for 1|two[- ]for[- ]one|save [£$€]\d+|limited[- ]time|ends (?:midnight|tonight|sunday|soon)|exclusive (?:offer|deal|discount)|shop now|black friday|cyber monday|deals? from [£$€]|getaways from [£$€])\b/i;
const PROMO_SENDER_RE = /^(offers?|deals?|promo|promotions?|marketing|sales?|shop)@/i;

const NOTIFICATION_RE = /\b(new sign[- ]?in|security alert|verification code|one[- ]time (?:code|passcode)|password reset|reset your password|new login|new device|storage summary|new repl(?:y|ies) in|mentioned you|commented on|weekly (?:ride|activity|usage) report|automated notice|account alert)\b/i;
const NOTIFICATION_SENDER_RE = /^(no-?reply|donotreply|alerts?|notifications?|notify|security|system|mailer-daemon)@/i;

const NEWSLETTER_RE = /\b(newsletter|digest|dispatch|weekly|issue #?\d+|essay|roundup|substack|beehiiv|buttondown)\b/i;
const NEWSLETTER_SENDER_RE = /^(newsletter|digest|editor|letters?|post|notes|weekly|atlas|substack)@/i;

const REPLY_PREFIX_RE = /^\s*(?:re|aw|sv|antw|tr|rv)\s*:/i;
const URGENT_OR_PROBLEM_RE = /\b(urgent|asap|action required|response required|payment failed|payment declined|card declined|problem with|issue with|cancelled|canceled|dispute|fraud|unauthori[sz]ed|please (?:confirm|reply|respond|review|sign)|verify your (?:identity|payment|order)|deadline)\b/i;

const RELAY_TWO_PART_TLDS = new Set(['co.uk', 'org.uk', 'ac.uk', 'com.au', 'co.nz', 'co.jp', 'com.br', 'co.za']);
const RELAY_TLDS = new Set([
  'com', 'net', 'org', 'uk', 'fr', 'de', 'es', 'it', 'nl', 'ch', 'be', 'at', 'ca', 'au', 'us', 'eu', 'io', 'co',
  'shop', 'store', 'app', 'news', 'media', 'info',
]);

/**
 * Unwrap an Apple Hide My Email / Private Relay sender address (port of Categoriser.unwrapHideMyEmail, Mac commit 8c809f53).
 * Returns null for ordinary addresses.
 */
export function unwrapHideMyEmail(addr = '') {
  const clean = senderKeyOf(addr);
  const at = clean.lastIndexOf('@');
  if (at <= 0) return null;
  const local = clean.slice(0, at);
  const host = clean.slice(at + 1);
  if (host !== 'privaterelay.appleid.com' && host !== 'icloud.com') return null;
  const marker = local.indexOf('_at_');
  if (marker <= 0) return null;
  const origLocal = local.slice(0, marker);
  const parts = local.slice(marker + 4).split('_').filter(Boolean);
  if (parts.length < 4) return null;
  if (parts.length >= 5) {
    for (let i = parts.length - 4; i >= 1; i -= 1) {
      if (RELAY_TWO_PART_TLDS.has(`${parts[i]}.${parts[i + 1]}`)) {
        return `${origLocal}@${parts.slice(0, i + 2).join('.')}`;
      }
    }
  }
  for (let i = parts.length - 3; i >= 1; i -= 1) {
    if (RELAY_TLDS.has(parts[i])) {
      return `${origLocal}@${parts.slice(0, i + 1).join('.')}`;
    }
  }
  return null;
}

/** Normalised sender address for deduplication and open-history lookup. */
export function senderKeyOf(authorOrAddress = '') {
  const raw = String(authorOrAddress || '').trim();
  const angle = /<([^<>]+)>/.exec(raw);
  return (angle ? angle[1] : raw).trim().toLowerCase();
}

/** Effective sender address, unwrapping Apple Hide My Email / Private Relay when used. */
export function effectiveSenderKey(authorOrAddress = '') {
  const key = senderKeyOf(authorOrAddress);
  return unwrapHideMyEmail(key) || key;
}

/**
 * Classify a mail into one of the six Mac held-back categories.
 * @param {{ from?: { address?: string }, author?: string, title?: string, excerpt?: string, isBulk?: boolean, hasUnsubscribe?: boolean }} mail
 * @returns {'newsletter' | 'promotion' | 'notification' | 'receipt' | 'delivery' | 'other'}
 */
export function classifyCategory({ from, author = '', title = '', excerpt = '', isBulk = false, hasUnsubscribe = false } = {}) {
  const addr = effectiveSenderKey(from?.address || author);
  const text = `${title}\n${excerpt}`;

  const bulk = isBulk || hasUnsubscribe;
  if (bulk && /\b(how did we do|rate your (?:purchase|experience|order)|how many stars|leave a review|feedback survey|discover what['’]s new|new arrivals|shop (?:the|our)|last (?:few )?places|book now|soldes|profitez de|dernières places)\b/i.test(title)) return 'promotion';
  if ((DELIVERY_SENDER_RE.test(addr) && !(bulk && NEWSLETTER_RE.test(text))) || DELIVERY_RE.test(text)) return 'delivery';
  // Guard from Mac Categoriser.swift: promotional mail with unsubscribe is not a receipt.
  if ((RECEIPT_SENDER_RE.test(addr) || RECEIPT_RE.test(text)) && !(PROMO_RE.test(title) && (hasUnsubscribe || isBulk))) return 'receipt';
  if (PROMO_SENDER_RE.test(addr) || PROMO_RE.test(text)) return 'promotion';
  if (NOTIFICATION_RE.test(text)) return 'notification';
  if (/\bconfirm your (?:email|account)\b/i.test(title)) return 'notification';
  if (NEWSLETTER_SENDER_RE.test(addr) || NEWSLETTER_RE.test(text)) return 'newsletter';
  if (bulk) return 'other';
  if (NOTIFICATION_SENDER_RE.test(addr)) return 'notification';
  return 'other';
}

/**
 * Whether a mail is a plain receipt/order confirmation from a known shop (safe to sort locally).
 * Rejects replies, multi-message support threads, promotions, security alerts, and urgent/problem notices.
 */
export function isPlainShopReceipt({
  from,
  author = '',
  title = '',
  excerpt = '',
  isBulk = false,
  hasUnsubscribe = false,
  isReply = false,
  conversationSize = 1,
  knownShopDomains = null,
} = {}) {
  const addr = effectiveSenderKey(from?.address || author);
  if (!addr || !isKnownShop(addr, knownShopDomains)) return false;
  if (isReply || conversationSize > 1 || REPLY_PREFIX_RE.test(title)) return false;
  const text = `${title}\n${excerpt}`;
  if (PROMO_SENDER_RE.test(addr) || PROMO_RE.test(title)) return false;
  if (NOTIFICATION_RE.test(text) || URGENT_OR_PROBLEM_RE.test(text)) return false;
  const category = classifyCategory({ from: { address: addr }, author, title, excerpt, isBulk, hasUnsubscribe });
  return category === 'receipt';
}

/**
 * The seen/read flag alone earns zero (L3/L4).
 * Kept for compatibility; callers should use `buildReadSenders` backed by L4 reading ratios.
 */
export function buildOpenedSenders() {
  return {
    hasOpenedBefore: () => false,
    hasReadBefore: () => false,
    readingScoreOf: () => 0,
  };
}

/**
 * Newsletter reading lookup backed solely by L4 Focus reading ratios (never the IMAP `\Seen` flag).
 * @param {Awaited<ReturnType<typeof import('./learning-state.mjs').openMailLearning>> | null} learning
 * @param {{ at?: number, learningOff?: boolean }} [options]
 */
export function buildReadSenders(learning, { at = Date.now(), learningOff = false } = {}) {
  return {
    hasOpenedBefore: () => false,
    hasReadBefore(authorOrAddress, currentId = '') {
      if (!learning || learningOff) return false;
      return learning.hasReadNewsletter(authorOrAddress, { at, learningOff, excludeId: currentId });
    },
    readingScoreOf(authorOrAddress, currentId = '') {
      if (!learning || learningOff) return 0;
      return learning.readingScoreOf(authorOrAddress, { at, learningOff, excludeId: currentId });
    },
    readRatioSummaryOf(authorOrAddress, currentId = '') {
      if (!learning || learningOff || typeof learning.readRatioSummaryOf !== 'function') return null;
      return learning.readRatioSummaryOf(authorOrAddress, { at, learningOff, excludeId: currentId });
    },
  };
}

/**
 * Deterministic sorting fallback when no AI is configured or sorting is unavailable.
 * @param {{ id: string, isAnswered?: boolean }} row
 * @param {{ from?: { address?: string }, author?: string, title?: string, excerpt?: string, isBulk?: boolean, unsubscribe?: object }} data
 * @param {ReturnType<typeof buildReadSenders>} reader
 */
export function deterministicSort(row, data, reader) {
  if (row.isAnswered) return { group: 'good' };
  const isBulk = Boolean(data.isBulk || data.unsubscribe);
  const category = classifyCategory({
    from: data.from,
    author: data.author,
    title: data.title,
    excerpt: data.excerpt,
    isBulk,
    hasUnsubscribe: Boolean(data.unsubscribe),
  });
  if (isBulk) {
    if (category === 'promotion') return { group: 'news', category: 'promotion', worthReading: false };
    if (category === 'receipt' || category === 'delivery' || category === 'notification') return { group: 'rest', category, worthReading: false };
    if (category === 'other') return { group: 'rest', category, worthReading: false };
    const effective = category;
    const worthReading = effective === 'newsletter' && Boolean(reader?.hasReadBefore?.(data.from?.address || data.author, row.id));
    return { group: 'news', category: effective, worthReading };
  }
  if (category === 'receipt' || category === 'delivery' || category === 'notification') return { group: 'rest', category, worthReading: false };
  if (category === 'promotion') return { group: 'news', category: 'promotion', worthReading: false };
  return { group: 'good' };
}

/**
 * Fallback lane rule used only when there is no agent-chosen lane on a mail.
 * @param {{ group?: string, category?: string, worthReading?: boolean, isAnswered?: boolean }} mail
 * @param {{ lowered?: boolean, isOlderThanWeek?: boolean }} [options]
 * @returns {'matters' | 'recent' | 'earlier' | 'reading' | 'held'}
 */
export function fallbackLaneOf(mail = {}, { lowered = false, isOlderThanWeek = false } = {}) {
  if (mail.group === 'news' || mail.group === 'rest') {
    const category = HELD_CATEGORIES.includes(mail.category) ? mail.category : (mail.group === 'news' ? 'newsletter' : 'other');
    if (!lowered && !mail.isAnswered && mail.group === 'news' && category === 'newsletter' && mail.worthReading === true && !isOlderThanWeek) {
      return 'reading';
    }
    return 'held';
  }
  if (mail.group === 'reply' && !mail.isAnswered && !lowered && !isOlderThanWeek) return 'matters';
  if (mail.isAnswered || isOlderThanWeek) return 'earlier';
  return 'recent';
}
