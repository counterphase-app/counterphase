/**
 * Parcel tracking rules, JSON-LD ParcelDelivery parser, item-name guard, and grouping/presentation logic.
 * Faithful port of CounterphaseCore/Trackers.swift, CounterphaseUI/Side/TrackingModel.swift,
 * CounterphaseUI/Brief/BriefDayRows.swift, and CounterphaseUI/Runtime/RuntimeTracking.swift.
 *
 * Used both as the rules fallback when AI is off/unavailable/privacy-restricted, and for verifying
 * structured facts (item names, dates, tracking links, duplicates, grouping) on agent-extracted parcels.
 */

export const WINDOW_DAYS = 30;
export const DELIVERED_KEEP_SEC = 48 * 3600;
export const STALE_AFTER_SEC = 30 * 86_400;
export const LATE_PROMPT_DAYS = 2;
export const BRIEF_LATE_CUTOFF_DAYS = 2;
/** "Out for delivery" or "Ready to collect" is news of one day. Older than this, it is no longer today's. */
export const OUT_FOR_DELIVERY_FRESH_SEC = 36 * 3600;
/** A parcel with no date ahead and no news for this long is unclear: it may have come without a mail saying so. */
export const QUIET_AFTER_SEC = 5 * 86_400;
/** An undated order with no news for more than 10 days is treated as Probably delivered. */
export const QUIET_PROBABLY_DELIVERED_DAYS = 10;
export const QUIET_PROBABLY_DELIVERED_SEC = QUIET_PROBABLY_DELIVERED_DAYS * 86_400;
export const SAME_SHOP_ITEM_FOLD_SEC = 30 * 86_400;

/**
 * Whether a parcel can no longer be trusted to be on its way: today's step from days ago, a date gone by with no news
 * since, or no known state. Such a parcel never goes on the Brief or a day of the calendar; it stays, last, in the panel.
 */
export function needsCheck(t, nowSec, todayIso = '') {
  if (t.kind === 'return' || t.rank >= 5) return false;
  if (t.status === 'Needs a delivery choice') return false;
  if (!t.status) return true;
  const quiet = nowSec - (t.ts || 0);
  if (t.rank === 4) return nowSec - (t.stageTimes?.[4] ?? t.ts ?? 0) > OUT_FOR_DELIVERY_FRESH_SEC;
  const hasDateAhead = Boolean(t.eta) && Boolean(todayIso) && t.eta >= todayIso;
  return !hasDateAhead && quiet > QUIET_AFTER_SEC;
}
export const SAME_MERCHANT_FOLD_SEC = 10 * 86_400;

export const TRACKING_GROUPS = Object.freeze(['arriving', 'onTheWay', 'delivered', 'returns']);

/** Known carriers: [key, displayName]. Short keys (<= 4 chars) match uppercase-only in text. */
export const CARRIERS = Object.freeze([
  ['royal mail', 'Royal Mail'],
  ['royalmail', 'Royal Mail'],
  ['parcelforce', 'Parcelforce'],
  ['dhl', 'DHL'],
  ['ups', 'UPS'],
  ['fedex', 'FedEx'],
  ['evri', 'Evri'],
  ['hermes', 'Evri'],
  ['dpd', 'DPD'],
  ['yodel', 'Yodel'],
  ['inpost', 'InPost'],
  ['amazon', 'Amazon'],
  ['swiss post', 'Swiss Post'],
  ['post.ch', 'Swiss Post'],
  ['la poste', 'La Poste'],
  ['laposte', 'La Poste'],
  ['colissimo', 'Colissimo'],
  ['chronopost', 'Chronopost'],
  ['correos', 'Correos'],
  ['seur', 'SEUR'],
  ['gls', 'GLS'],
  ['tnt', 'TNT'],
  ['usps', 'USPS'],
  ['postnl', 'PostNL'],
  ['bpost', 'bpost'],
  ['mondial relay', 'Mondial Relay'],
  ['dhl express', 'DHL'],
  ['dhl parcel', 'DHL'],
  ['dhl paket', 'DHL'],
  ['dpd local', 'DPD'],
  ['poste italiane', 'Poste Italiane'],
  ['an post', 'An Post'],
  ['postnord', 'PostNord'],
  ['australia post', 'Australia Post'],
  ['auspost', 'Australia Post'],
  ['canada post', 'Canada Post'],
  ['purolator', 'Purolator'],
  ['aramex', 'Aramex'],
  ['relais colis', 'Relais Colis'],
  ['packstation', 'DHL'],
  ['budbee', 'Budbee'],
  ['instabox', 'Instabox'],
  ['brt', 'BRT'],
  ['mrw', 'MRW'],
  ['ctt', 'CTT'],
]);

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const CARRIER_PATTERNS = CARRIERS.map(([key, name]) => ({
  key,
  name,
  isShort: key.length <= 4,
  re: new RegExp(`\\b${escapeRe(key.length <= 4 ? key.toUpperCase() : key)}\\b`),
}));

/** Delivery attempt failed or awaits a new delivery choice from the recipient. */
export const DELIVERY_CHOICE_RE = /\b(?:needs?\s+a\s+delivery\s+choice|did\s+not\s+fit\s+in\s+the\s+(?:box|letterbox|mailbox|locker)|(?:pick|choose|select|arrange|schedule)\s+a\s+new\s+delivery\s+(?:date|day|time|slot)|missed\s+delivery|delivery\s+attempt(?:ed)?\s+failed|unable\s+to\s+deliver|could\s+not\s+(?:be\s+)?deliver(?:ed)?|redelivery\s+(?:needed|required)|choose\s+(?:a\s+)?delivery\s+(?:option|choice))\b/i;

const DELIVERED_RE = /\b(?:delivered|has been delivered|was handed to\b|parcel was handed to\b|handed to\s+(?:a\s+)?(?:neighbour|neighbor|resident|reception|concierge|you|the\s+recipient)|left (?:with a (?:neighbour|neighbor)|in (?:a |your )?safe place|at (?:the )?(?:front |back )?door|on (?:the )?porch)|has been collected|was collected|parcel collected|successfully collected|livr[ée]e?\b|entregado|zugestellt|consegnato)\b/i;
const NOT_DELIVERED_RE = /\b(?:could\s+not\s+be|was\s+not|has\s+not\s+been|was\s+never|not\s+yet|will\s+be|to\s+be|scheduled\s+to\s+be|expected\s+to\s+be|ready\s+to\s+be)\s+(?:delivered|collected|handed\s+to)\b/gi;

const SOFTWARE_DELIVERY_NOISE_RE = /\b(?:(?:continuous|content|feature|webhook|message|email|e-mail|push|software|app|sdk|api|code|data|package)\s+delivery|delivered\s+to\s+(?:(?:external|internal|beta|your)\s+)?(?:testers?|users?|devices?|production|staging|review|app\s+review|your\s+inbox|clients?)|on\s+(?:its|the)\s+way\s+to\s+(?:app\s+)?(?:review|production|staging|testers?)|ship(?:ped|ping)?\s+(?:faster|sooner|today|weekly|daily|code|features?|sdks?|apps?|updates?|software|builds?|releases?|versions?|fixes?|to\s+(?:production|testers?|users?|app\s+store|play\s+store))|(?:api|endpoint|transaction|sort|execution|processing)\s+order(?:\s+status)?|order\s+status\s+endpoint)\b/gi;
const AMAZON_NON_CARRIER_RE = /\b(?:amazon\s+(?:web\s+services|developer|appstore|cloud|bedrock|s3|ec2|ses|sns|aws)|aws\.amazon|developer\.amazon)\b/i;

function stripNonPhysicalNoise(text) {
  return String(text ?? '').replace(STEPPER_RE, ' ').replace(SOFTWARE_DELIVERY_NOISE_RE, ' ');
}

export function statesDelivered(text) {
  return DELIVERED_RE.test(stripNonPhysicalNoise(text).replace(NOT_DELIVERED_RE, ' '));
}

/** (rank, status, pattern). The furthest stage mentioned in a mail wins. */
const STAGES = [
  [5, 'Delivered', DELIVERED_RE],
  [4, 'Ready to collect', /\b(please collect your (?:delivery|parcel|package|order|shipment)|ready (for|to) (collect|pick)|available for (collection|pickup)|ready (?:for collection|in (?:your )?(?:parcel )?locker|at (?:the )?(?:pickup|collection) point|at (?:your )?(?:parcel )?locker)|parcel ready (?:in|at)|disponible en point relais|pr[êe]t [àa] [êe]tre retir|listo para recoger|abholbereit(?: in der packstation)?|packstation abholbereit|inpost (?:parcel )?locker|mondial relay (?:pickup|point relais))/i],
  [4, 'Needs a delivery choice', DELIVERY_CHOICE_RE],
  [4, 'Out for delivery', /\b(out for delivery|arriving today|en cours de livraison|en reparto|in zustellung|in consegna)/i],
  [3, 'Shipped', /\b(shipped|dispatched|on its way|on the way|in transit|has left|exp[ée]di[ée]e?|en camino|versandt|versendet|unterwegs|spedito)/i],
  [2, 'Ordered', /(?:^\s*ordered\s*[:\-]|\b(?:ordered\s*:|order (?:confirmation|confirmed|received|placed)|thank(?:s| you) for your order|we(?:'ve| have) received your order|your order\s+(?:(?:has\s+been|is)\s+(?:confirmed|received|placed|processing|being\s+prepared)|#\s*[a-z0-9-]{3,})|commande (?:confirm|re[çc]ue)|confirmation de commande|pedido (?:confirmado|recibido)|bestellbest[äa]tigung|conferma d.ordine))/i],
];

/**
 * Three or more stage labels in a row: the step names of an order's progress bar, not news of a stage.
 * Mac commit b96c2085: "a shop's order progress bar is not news of delivery".
 */
const STEPPER_RE = /\b(?:ordered|order placed|confirmed|dispatched|shipped|in transit|out for delivery|arriving today|delivered)(?:[\s·•|>›→/-]+(?:ordered|order placed|confirmed|dispatched|shipped|in transit|out for delivery|arriving today|delivered)){2,}\b/gi;

const RETURN_RE = /\b(return (label|received|request|confirmed)|your return|refund|retour\b|remboursement|devoluci[óo]n|reembolso|r[üu]cksendung|erstattung|reso\b|rimborso)/i;
const REFUND_RE = /\b(refund(ed)?|remboursement|reembolso|erstattung|rimborso)\b/i;
const ORDER_NO_RE = /(?:order|commande|pedido|bestellung|ordine|reference|ref\.?|n[°o]\.?)\s*(?:number|no\.?|n[°o]|ref(?:erence)?\.?|id\b|#|:)?\s*[:#]?\s*([A-Z0-9][A-Z0-9-]{4,24})/gi;

function extractOrderNumber(text) {
  for (const m of String(text ?? '').matchAll(ORDER_NO_RE)) {
    if (m[1] && /\d/.test(m[1])) return m[1];
  }
  return '';
}
const CUE_RE = /(arriv|expected|estimated|deliver|livraison|livr[ée]|pr[ée]vu|entrega|llega|zustell|liefer|consegn)/i;
const DIGIT_RUN_RE = /\d+/g;
const REPLY_STRIP_RE = /^(\s*(re|aw|sv|antw|tr|rv|fwd?|wg)\s*:)+/i;

const BILL_RE = /\b(invoices?|factur|rechnung|fattur|statements?\b|relev[ée]|payment due)/i;
const PARCEL_RE = /\b(parcels?|packages?|colis|paquetes?|paket|pakete|pacchi|pacco|sendung|shipment|env[íi]o|spedizione)\b/i;

/** Well-known retail/shop org domains (shared between parcel pre-filter and local receipt sorting). */
export const KNOWN_SHOP_DOMAINS = Object.freeze(new Set([
  'amazon.com', 'amazon.co.uk', 'amazon.de', 'amazon.fr', 'amazon.es', 'amazon.it',
  'ebay.com', 'ebay.co.uk', 'ebay.de', 'ebay.fr', 'etsy.com', 'shopify.com', 'apple.com',
  'johnlewis.com', 'argos.co.uk', 'currys.co.uk', 'marksandspencer.com', 'next.co.uk',
  'asos.com', 'ikea.com', 'zalando.com', 'zalando.co.uk', 'zalando.de', 'zalando.ch', 'zalando.fr',
  'galaxus.ch', 'digitec.ch', 'brack.ch', 'migros.ch', 'coop.ch',
  'fnac.com', 'cdiscount.com', 'decathlon.com', 'decathlon.co.uk', 'decathlon.fr',
  'zara.com', 'uniqlo.com', 'hm.com', 'boots.com', 'waitrose.com', 'ocado.com',
  'sainsburys.co.uk', 'tesco.com', 'waterstones.com', 'bookshop.org',
  'thomann.de', 'mediamarkt.de', 'saturn.de', 'otto.de', 'elcorteingles.es',
  'bol.com', 'coolblue.nl', 'wayfair.co.uk', 'wayfair.com', 'screwfix.com', 'diy.com',
  'very.co.uk', 'ao.com', 'selfridges.com', 'libertylondon.com', 'fortnumandmason.com',
  'nike.com', 'adidas.com', 'adidas.co.uk', 'patagonia.com', 'rei.com',
  'target.com', 'walmart.com', 'bestbuy.com', 'costco.co.uk', 'costco.com',
  'aliexpress.com', 'temu.com', 'shein.com',
]));

const FREEMAIL_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'icloud.com', 'me.com', 'mac.com', 'outlook.com', 'hotmail.com',
  'live.com', 'yahoo.com', 'yahoo.fr', 'yahoo.es', 'yahoo.co.uk', 'proton.me', 'protonmail.com',
  'gmx.ch', 'gmx.de', 'gmx.net', 'bluewin.ch', 'hotmail.fr', 'hotmail.es', 'msn.com', 'aol.com',
  'pm.me', 'fastmail.com', 'hispeed.ch', 'sunrise.ch', 'web.de', 'orange.fr', 'free.fr',
  'telefonica.net', 'hey.com',
]);

const SHOP_DISPATCH_LOCAL_RE = /^(?:orders?|dispatch|shipping|delivery|tracking|parcels?|courier|ship[-_.]?confirm|order[-_.]?update|auto[-_.]?confirm|fulfil+ment|bestellung|commandes?|pedidos?|ordini)$/i;

/**
 * Order/shipping/delivery/return words across EN, FR, ES, DE, IT for parcel pre-filtering.
 * Deliberately avoids casual bare "order" (e.g. "in order to meet on Sunday").
 */
const PARCEL_PREFILTER_WORD_RE = new RegExp(
  '(?:^\\s*ordered\\b|\\b(?:'
  + 'your order|order\\s*(?:#|no\\.?|number|id|confirmed|confirmation|received|placed|update|summary|status)|'
  + 'thank(?:s| you) for your order|'
  + 'shipped|shipping|shipment|dispatched|dispatch|delivered|delivery|out for delivery|'
  + 'arriving (?:today|tomorrow)|arrives (?:today|tomorrow)|ready (?:for|to) (?:collect|collection|pick|pickup)|'
  + 'available for (?:collection|pickup)|parcel|package|courier|in transit|on its way|on the way|'
  + 'tracking(?: number| no\\.?| id| code| update)?|track (?:your|my|package|parcel|order|shipment)|'
  + 'return (?:label|received|request|confirmed)|your return|refund(?:ed)?|'
  + 'colis|livraison|livr[ée]e?|exp[ée]di[ée]e?|exp[ée]dition|suivi de (?:colis|commande|livraison)|num[ée]ro de suivi|'
  + 'votre commande|commande (?:confirm|re[çc]ue)|confirmation de commande|n[°o]\\s*de commande|retour de colis|remboursement|'
  + 'paquete|env[ií]o|enviado|entrega|entregado|en reparto|en camino|seguimiento|'
  + '(?:su|tu) pedido|pedido (?:confirmado|recibido)|confirmaci[óo]n de pedido|devoluci[óo]n|reembolso|'
  + 'paket|pakete|sendung|zustellung|zugestellt|versandt|versendet|lieferung|abholbereit|sendungsverfolgung|sendungsnummer|'
  + '(?:ihre|deine) bestellung|bestellbest[äa]tigung|bestellnummer|r[üu]cksendung|erstattung|'
  + 'pacco|pacchi|spedizione|spedito|consegna|consegnato|tracciamento|'
  + 'il tuo ordine|conferma d[\'’]?ordine|numero d[\'’]?ordine|rimborso'
  + ')\\b)',
  'i',
);

/** UPS, S10 (Royal Mail, La Poste, Swiss Post and other posts), DHL JJD, and a number after a tracking label. */
const TRACKING_NUMBER_RES = [
  /\b1Z[0-9A-Z]{16}\b/g,
  /\b[A-Z]{2}\d{9}[A-Z]{2}\b/g,
  /\bJJD\d{10,20}\b/g,
  /(?:tracking (?:number|no\.?|id|code)|track(?:ing)? ?#|num[ée]ro de suivi|n[°o] de suivi|n[úu]mero de (?:seguimiento|env[íi]o)|sendungsnummer|trackingnummer|sendungsverfolgungsnummer|numero di (?:tracciamento|spedizione)|codice di tracciamento)\s*[:#]?\s*([A-Z0-9]{8,30})\b/gi,
];

/** Obvious non-tracking numbers that tracking-label regexes should never return. */
const ISO_DATE_TOKEN_RE = /^(?:\d{8}|\d{4}[-/]\d{1,2}[-/]\d{1,2})$/;
const PHONE_TOKEN_RE = /\+|\(0\)|^0\d{9,}$/;

function isValidTrackingToken(token) {
  if (!token) return false;
  if (PHONE_TOKEN_RE.test(token)) return false;
  if (ISO_DATE_TOKEN_RE.test(token)) return false;
  return token.replace(/\D/g, '').length >= 6;
}

const MONTH_NAMES = [
  [1, 'january jan janvier janv enero ene januar gennaio gen'],
  [2, 'february feb fevrier fev febrero februar febbraio'],
  [3, 'march mar mars marzo marz maerz'],
  [4, 'april apr avril avr abril abr aprile'],
  [5, 'may mai mayo maggio mag'],
  [6, 'june jun juin junio juni giugno giu'],
  [7, 'july jul juillet juil julio juli luglio lug'],
  [8, 'august aug aout agosto ago'],
  [9, 'september sep sept septembre septiembre setiembre settembre'],
  [10, 'october oct octobre octubre oktober okt ottobre ott'],
  [11, 'november nov novembre noviembre'],
  [12, 'december dec decembre diciembre dic dezember dez dicembre'],
].map(([k, list]) => [k, list.split(' ')]);

const WEEKDAY_NAMES = [
  [0, 'monday mon lundi lun lunes montag lunedi'],
  [1, 'tuesday tue tues mardi martes dienstag martedi'],
  [2, 'wednesday wed mercredi mer miercoles mittwoch mercoledi'],
  [3, 'thursday thu thur thurs jeudi jeu jueves donnerstag giovedi'],
  [4, 'friday fri vendredi ven viernes vie freitag venerdi'],
  [5, 'saturday sat samedi sam sabado samstag sabato'],
  [6, 'sunday sun dimanche dim domingo dom sonntag domenica'],
].map(([k, list]) => [k, list.split(' ')]);

const RELATIVE_WORDS = [
  ['today', 0], ['tomorrow', 1], ["aujourd'hui", 0], ['demain', 1],
  ['hoy', 0], ['manana', 1], ['heute', 0], ['morgen', 1], ['oggi', 0], ['domani', 1],
];

const MONTH_MAP = {};
const MONTH_ORDER = [];
for (const [k, names] of MONTH_NAMES) {
  for (const n of names) {
    if (n.length <= 2) continue;
    if (MONTH_MAP[n] === undefined) MONTH_ORDER.push(n);
    MONTH_MAP[n] = k;
  }
}
MONTH_ORDER.sort((a, b) => b.length - a.length);

const WEEKDAY_MAP = {};
const WEEKDAY_ORDER = [];
for (const [k, names] of WEEKDAY_NAMES) {
  for (const n of names) {
    if (n.length <= 3) continue;
    if (WEEKDAY_MAP[n] === undefined) WEEKDAY_ORDER.push(n);
    WEEKDAY_MAP[n] = k;
  }
}

const RELATIVE_MAP = Object.fromEntries(RELATIVE_WORDS);
const MONTHS_ALT = MONTH_ORDER.join('|');
const DAY_MONTH_RE = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th|er|\\.)?\\s+(?:de\\s+|of\\s+)?(${MONTHS_ALT})\\b\\.?(?:\\s+(\\d{4}))?`, 'g');
const MONTH_DAY_RE = new RegExp(`\\b(${MONTHS_ALT})\\b\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s+(\\d{4}))?`, 'g');
const NUMERIC_DATE_RE = /\b(\d{1,2})[./](\d{1,2})[./](\d{2,4})\b/g;
const RELATIVE_RE = new RegExp(`\\b(${RELATIVE_WORDS.map(([w]) => escapeRe(w)).join('|')})\\b`, 'g');
const WEEKDAY_RE = new RegExp(`\\b(${WEEKDAY_ORDER.join('|')})\\b`, 'g');

const SHORT_WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const EVIDENCE = Object.freeze({
  carrier: 1,
  trackLink: 2,
  trackingNumber: 4,
  markup: 8,
  parcelWord: 16,
});

export const VERDICTS = Object.freeze(['parcel', 'bill', 'booking', 'subscription', 'other']);

const STATUS_TO_RANK = Object.freeze({
  Ordered: 2,
  Shipped: 3,
  'Needs a delivery choice': 4,
  'Out for delivery': 4,
  'Ready to collect': 4,
  Delivered: 5,
  'Return in progress': 3,
  Refunded: 5,
});

export function rankOfStatus(status, kind = 'delivery') {
  if (STATUS_TO_RANK[status]) return STATUS_TO_RANK[status];
  return kind === 'return' ? 3 : 2;
}

/** Accents off, lower case, curly apostrophe straight. */
export function fold(s) {
  return String(s ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replaceAll('\u2019', "'");
}

/** Email domain (part after `@`), lowercased. */
export function emailDomain(addr) {
  const s = String(addr ?? '').trim();
  const at = s.lastIndexOf('@');
  if (at < 0) return '';
  return s.slice(at + 1).replace(/[>\s]+$/g, '').toLowerCase();
}

/** Last two labels (three for co.uk-style); exact port of Categoriser.orgDomain. */
export function orgDomain(addr) {
  const dom = emailDomain(addr);
  if (!dom) return '';
  const parts = dom.split('.');
  if (parts.length >= 3 && parts[parts.length - 1].length === 2 && ['co', 'com', 'org', 'ac', 'gov'].includes(parts[parts.length - 2])) {
    return parts.slice(-3).join('.');
  }
  return parts.slice(-2).join('.');
}

/** Exact port of Pipeline.subjectKey. */
export function subjectKey(subject) {
  const k = String(subject ?? '').replace(REPLY_STRIP_RE, '').trim().toLowerCase();
  return k.length >= 8 ? k : '';
}

/** Civil calendar date helper (year, month 1..12, day 1..31), timezone-free after resolution. */
export function makeDate(year, month, day) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const ms = Date.UTC(year, month - 1, day);
  const dt = new Date(ms);
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() + 1 !== month || dt.getUTCDate() !== day) return null;
  const iso = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return {
    year,
    month,
    day,
    days: Math.floor(ms / 86_400_000),
    weekday: (dt.getUTCDay() + 6) % 7, // Mon=0..Sun=6
    iso,
  };
}

export function parseIsoDate(iso) {
  if (typeof iso !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!m) return null;
  return makeDate(Number(m[1]), Number(m[2]), Number(m[3]));
}

export function addDays(d, delta) {
  const dt = new Date((d.days + delta) * 86_400_000);
  return makeDate(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

/** Resolve a Unix timestamp (seconds) into a civil date in the given IANA timezone. */
export function dateFromTimestamp(tsSec, timeZone = 'UTC') {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date(tsSec * 1000));
    const y = Number(parts.find((p) => p.type === 'year')?.value);
    const mo = Number(parts.find((p) => p.type === 'month')?.value);
    const da = Number(parts.find((p) => p.type === 'day')?.value);
    return makeDate(y, mo, da);
  } catch {
    const dt = new Date(tsSec * 1000);
    return makeDate(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
  }
}

export function formatCivilDate(d, pattern) {
  if (!d) return '';
  if (pattern === 'EEE') return SHORT_WEEKDAYS[d.weekday];
  if (pattern === 'd MMM') return `${d.day} ${SHORT_MONTHS[d.month - 1]}`;
  if (pattern === 'EEE d MMM') return `${SHORT_WEEKDAYS[d.weekday]} ${d.day} ${SHORT_MONTHS[d.month - 1]}`;
  return d.iso;
}

/** Detect carrier name from sender or body text. */
export function detectCarrier(fromName, fromAddr, text) {
  const hay = `${fromName || ''} ${fromAddr || ''}`.toLowerCase();
  const str = String(text ?? '');
  const low = str.toLowerCase();
  const amazonIsCloudOrDev = AMAZON_NON_CARRIER_RE.test(`${hay}\n${str}`);
  for (const [key, name] of CARRIERS) {
    if (key === 'amazon' && amazonIsCloudOrDev) continue;
    if (hay.includes(key)) return name;
  }
  for (const { key, re, name, isShort } of CARRIER_PATTERNS) {
    if (key === 'amazon' && amazonIsCloudOrDev) continue;
    if (re.test(isShort ? str : low)) return name;
  }
  return '';
}

/** Every (position, date) written in `text`, resolved against `sentSec` in `timeZone`. */
export function findDates(text, sentSec, timeZone = 'UTC') {
  const low = fold(text);
  const base = dateFromTimestamp(sentSec, timeZone);
  if (!base) return [];
  const near = (d, mo, y) => {
    const years = y ? [Number(y)] : [base.year, base.year + 1];
    for (const rawYear of years) {
      const year = rawYear > 99 ? rawYear : 2000 + rawYear;
      const dt = makeDate(year, mo, d);
      if (!dt) continue;
      const diff = dt.days - base.days;
      if (diff >= -2 && diff <= 60) return dt;
    }
    return null;
  };
  const out = [];
  for (const m of low.matchAll(DAY_MONTH_RE)) {
    const dt = near(Number(m[1]), MONTH_MAP[m[2]], m[3]);
    if (dt) out.push([m.index, dt]);
  }
  for (const m of low.matchAll(MONTH_DAY_RE)) {
    const dt = near(Number(m[2]), MONTH_MAP[m[1]], m[3]);
    if (dt) out.push([m.index, dt]);
  }
  for (const m of low.matchAll(NUMERIC_DATE_RE)) {
    const mo = Number(m[2]);
    if (mo <= 12) {
      const dt = near(Number(m[1]), mo, m[3]);
      if (dt) out.push([m.index, dt]);
    }
  }
  for (const m of low.matchAll(RELATIVE_RE)) {
    out.push([m.index, addDays(base, RELATIVE_MAP[m[1]])]);
  }
  for (const m of low.matchAll(WEEKDAY_RE)) {
    const delta = ((WEEKDAY_MAP[m[1]] - base.weekday) % 7 + 7) % 7;
    out.push([m.index, addDays(base, delta)]);
  }
  return out;
}

/**
 * The delivery date the mail states, if stated within 40 chars after a delivery cue word.
 * When the mail states a date window (e.g. "15–17 December" or "15 Dec to 17 Dec"), returns the end date.
 * Always resolved against `sentSec` (the mail's own date), never against the read/sync time.
 */
export function expectedDate(text, sentSec, timeZone = 'UTC') {
  const low = fold(text);
  const day = dateFromTimestamp(sentSec, timeZone);
  if (!day) return null;
  const all = findDates(text, sentSec, timeZone).sort((a, b) => a[0] - b[0]);
  let bestIdx = -1;
  for (let i = 0; i < all.length; i += 1) {
    const [pos, dt] = all[i];
    if (dt.days >= day.days && CUE_RE.test(low.slice(Math.max(0, pos - 40), pos))) {
      bestIdx = i;
      break;
    }
  }
  if (bestIdx < 0) return null;
  let [pos, chosen] = all[bestIdx];
  for (let j = bestIdx + 1; j < all.length; j += 1) {
    const [nextPos, nextDt] = all[j];
    if (nextPos - pos > 32) break;
    const between = low.slice(pos, nextPos);
    if (/(?:-|–|—|\bto\b|\buntil\b|\bor\b)/i.test(between) && nextDt.days >= chosen.days) {
      chosen = nextDt;
      pos = nextPos;
    }
  }
  return chosen;
}

/** Extract the first valid tracking number from text, or "". */
export function extractTrackingNumber(text) {
  const str = String(text ?? '');
  for (let i = 0; i < TRACKING_NUMBER_RES.length; i += 1) {
    for (const m of str.matchAll(TRACKING_NUMBER_RES[i])) {
      const tok = i === TRACKING_NUMBER_RES.length - 1 ? (m[1] || '') : (m[0] || '');
      if (isValidTrackingToken(tok)) return tok;
    }
  }
  return '';
}

export function hasTrackingNumber(text) {
  return Boolean(extractTrackingNumber(text));
}

const PROMOTIONAL_RE = /\b(free (?:next[- ]?day |standard |express |shipping|delivery)|free shipping when you spend|free delivery on orders over|orders? over|when you spend|shop now|\d{1,3}\s*%\s*off|promo code|discount code|voucher code|unsubscribe)\b/i;
const DIGITAL_DELIVERY_RE = /\b(digital download|e[- ]?book|ebook|software license key|license key|gift card (?:delivered|sent) (?:by|via) email|your streaming subscription|streaming subscription|download (?:is )?ready|download your)\b/i;
const WELCOME_ACCOUNT_RE = /\b(?:welcome\s+(?:to\b|aboard|home|back)|your\s+(?:new\s+)?account\s+(?:is\s+ready|has\s+been\s+created|was\s+created|is\s+set\s+up|is\s+active)|thank(?:s| you)\s+for\s+(?:creating\s+(?:an?|your)\s+account|signing\s+up|registering|joining)|(?:verify|confirm|activate)\s+your\s+(?:email|e-mail|account)|complete\s+your\s+registration|get\s+started\s+with\s+your\s+(?:new\s+)?account|account\s+(?:created|activated|confirmed|welcome|registration)|bienvenue\s+(?:chez|sur|dans|à)|votre\s+compte\s+a\s+[eé]t[eé]\s+cr[eé][eé]|willkommen\s+(?:bei|im|in)|ihr\s+konto\s+wurde\s+erstellt|bienvenido\s+a|benvenuto\s+(?:in|su|a))\b/i;
const CUSTOMER_SERVICE_SENDER_RE = /\b(?:customer\s+(?:service|services|care|support|experience|relations|success|help)|client\s+(?:service|services|care|support)|support\s+team|help\s*desk|service\s+clients?|relations?\s+clients?|kundenservice|kundendienst|atenci[oó]n\s+al\s+cliente|servizio\s+clienti)\b/i;
const CUSTOMER_SERVICE_LOCAL_RE = /^(?:support|help|helpdesk|care|customercare|customer[-_.]?service|customer[-_.]?support|client[-_.]?care|service[-_.]?client|kundenservice|contact|feedback|complaints?|tickets?|cases?|enquir(?:y|ies)|inquir(?:y|ies))(?:[+._-][a-z0-9._-]+)?$/i;
const CUSTOMER_SERVICE_TEXT_RE = /\b(?:(?:support|helpdesk|service)\s+(?:ticket|request|case)|(?:ticket|case|incident|enquiry|inquiry)\s*(?:number|no\.?|id|#|:)\s*[:#]?\s*[a-z0-9-]{3,}|we(?:'ve| have)?\s+received\s+your\s+(?:message|enquiry|inquiry|request|email|question)|thank(?:s| you)\s+for\s+(?:contacting|reaching\s+out|writing\s+to|getting\s+in\s+touch|your\s+(?:message|enquiry|inquiry|patience))|how\s+(?:did\s+we\s+do|was\s+your\s+(?:experience|support))|rate\s+(?:our|your)\s+(?:service|support|experience)|(?:our|the)\s+(?:customer\s+(?:service|care|support)|support)\s+team\s+will|following\s+up\s+on\s+your\s+(?:message|enquiry|inquiry|request|case|ticket)|merci\s+(?:de\s+nous\s+avoir\s+contact[eé]|pour\s+votre\s+message)|votre\s+(?:demande|ticket)\s+(?:n[°o]|#)|vielen\s+dank\s+f[uü]r\s+ihre\s+(?:nachricht|anfrage)|ihre\s+anfrage\s+(?:nr\.?|#))\b/i;
const NON_PARCEL_PAYMENT_RE = /\b(?:school\s+(?:payment|payments|fee|fees|lunch|lunches|dinner|dinners|canteen|trip|trips|club|clubs|milk|transport|bus|tuition|after[- ]?school|breakfast|wraparound|fund)|tuition(?:\s+fees?)?|canteen\s+(?:payment|balance|top[- ]?up|account)|lunch\s+(?:money|payment|balance|account)|parentpay|scopay|schoolmoney|schoolgrid|arbor\s*pay|wisepay|pta\s+(?:payment|contribution|fund|dues)|term\s+fees?|enrol+ment\s+fee|registration\s+fee|membership\s+(?:fee|dues|payment|renewal)|annual\s+dues|charitable\s+donation|donation\s+receipt|council\s+tax|property\s+tax|tax\s+(?:payment|bill)|rent\s+payment|mortgage\s+payment|utility\s+bill|electricity\s+bill|gas\s+bill|water\s+bill|insurance\s+(?:premium|policy|payment)|frais\s+de\s+scolarit[eé]|cantine\s+scolaire|schulgeld|mensa)\b/i;
const DEVELOPER_SENDER_RE = /\b(?:developer\s+(?:program(?:me)?|console|portal|relations|news(?:letter)?|digest|account|center|centre|updates?|support|team|network|community)|app\s+store\s+connect|google\s+play\s+console|play\s+console|testflight|cloud\s+console|api\s+platform)\b/i;
const DEVELOPER_LOCAL_RE = /^(?:developer|developers|devrel|devnews|dev[-_.]?program|dev[-_.]?console|appstoreconnect|playconsole|testflight|api[-_.]?(?:status|updates?|notices?|alerts?))(?:[+._-][a-z0-9._-]+)?$/i;
const DEVELOPER_SUBDOMAIN_RE = /(?:^|\.)(?:developer|developers|dev|appstoreconnect|playconsole|console)\./i;
const SOFTWARE_RELEASE_RE = /\b(?:developer\s+(?:program(?:me)?|console|portal|newsletter|digest|account|preview|release|beta)|app\s+store\s+connect|play\s+console|testflight|app\s+review|waiting\s+for\s+review|on\s+(?:its|the)\s+way\s+to\s+(?:app\s+)?review|delivered\s+to\s+(?:(?:external|internal|beta)\s+)?testers?|external\s+testers?|internal\s+testers?|beta\s+testers?|staged\s+rollout|production\s+rollout|feature\s+rollout|continuous\s+delivery|feature\s+delivery|webhook\s+delivery|software\s+(?:release|rollout|delivery|deployment)|api\s+(?:v\d+|version|release|rollout|migration|deprecation|endpoint|webhook|usage)|sdk\s+\d+(?:\.\d+)*|app\s+(?:update|release|build|submission)\s+[\dv.()]+|build\s+[\w.()-]+\s+(?:has\s+been|is)\s+(?:delivered|uploaded|processed|approved|ready))\b/i;
const SOFTWARE_TOPIC_RE = /\b(?:sdk|api|release|rollout|build|deploy(?:ment)?|app\s+update|console|beta|tester|webhook|endpoint)\b/i;
const CLOUD_SERVICE_RE = /\b(?:cloud\s+(?:billing|invoice|statement|compute|storage|services?|platform|usage|credits?|console|hosting)|aws\b|amazon\s+web\s+services|google\s+cloud|azure\b|api\s+(?:usage|billing|credits?|calls?|tokens?)|compute\s+(?:usage|hours?|instances?)|server\s+hosting|web\s+hosting|saas\s+(?:invoice|subscription|billing)|managed\s+(?:database|hosting|cluster))\b/i;
const SHIPMENT_STAGE_RE = /\b(?:shipped|dispatched|out for delivery|arriving today|ready (?:for|to) (?:collect|pick)|available for (?:collection|pickup)|in transit|on its way|on the way|has been delivered|was delivered|exp[eé]di[eé]e?|en cours de livraison|versandt|versendet|zugestellt|enviado|entregado|spedito|consegnato)\b/i;

const DEPARTMENT_WORDS = '(?:customer\\s+(?:service|services|care|support|experience|relations|success|help)|client\\s+(?:service|services|care|support)|support(?:\\s+team)?|help\\s*desk|service\\s+clients?|relations?\\s+clients?|kundenservice|kundendienst|atenci[oó]n\\s+al\\s+cliente|servizio\\s+clienti|orders?(?:\\s+(?:team|department|desk|updates?))?|shipping(?:\\s+(?:team|department|updates?))?|delivery(?:\\s+(?:team|department|updates?))?|dispatch(?:\\s+(?:team|department))?|fulfil+ment|returns?(?:\\s+(?:team|department))?|billing(?:\\s+(?:team|department))?|accounts?(?:\\s+(?:team|department))?|sales(?:\\s+(?:team|department))?|no[-\\s]?reply|do[-\\s]?not[-\\s]?reply|notifications?|alerts?|info|contact|team|online\\s+shop|webshop|e-?shop|shop|store|boutique)';
const DEPARTMENT_ONLY_RE = new RegExp(`^${DEPARTMENT_WORDS}$`, 'i');
const DEPARTMENT_PREFIX_RE = new RegExp(`^${DEPARTMENT_WORDS}\\s*(?:[-–—:|@·]|from|at|by|de|von|di)\\s+`, 'i');
const DEPARTMENT_SUFFIX_RE = new RegExp(`(?:\\s*[-–—:|·]\\s*|\\s+)${DEPARTMENT_WORDS}$`, 'i');

/** True when `name` is purely a generic sender department label (never a valid order/shop title). */
export function isDepartmentName(name) {
  const clean = String(name ?? '').trim();
  return !clean || DEPARTMENT_ONLY_RE.test(clean);
}

/** Derive a clean human-readable shop name from an email address domain. */
export function shopNameFromAddress(addr) {
  const dom = emailDomain(addr);
  if (!dom) return '';
  const org = orgDomain(addr);
  const parts = dom.split('.');
  let stem = '';
  if (SHARED_PARENT_DOMAINS.has(org) && parts.length >= 3) {
    stem = parts[parts.length - 3];
  } else if (org) {
    stem = org.split('.')[0];
  } else {
    stem = parts[0] || '';
  }
  if (!stem || /^(?:mail|email|notify|noreply|no-reply|send|mg|em|e|m|www|shop|store)$/.test(stem)) {
    const alt = parts.find((p) => p && !/^(?:mail|email|notify|noreply|send|mg|em|e|m|www|com|org|net|co|uk|de|fr|es|it|ch|nl|io|app|example)$/.test(p));
    if (alt) stem = alt;
  }
  return stem
    .split(/[-_.]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

/** Strip department labels from a sender/merchant name; fall back to the domain's shop name if nothing remains. */
export function cleanShopName(rawName, fromAddr = '') {
  let clean = String(rawName ?? '').trim().replace(/^["']+|["']+$/g, '').trim();
  if (clean && !isDepartmentName(clean)) {
    const withoutPrefix = clean.replace(DEPARTMENT_PREFIX_RE, '').trim();
    if (withoutPrefix && !isDepartmentName(withoutPrefix)) clean = withoutPrefix;
    const withoutSuffix = clean.replace(DEPARTMENT_SUFFIX_RE, '').trim();
    if (withoutSuffix && !isDepartmentName(withoutSuffix)) clean = withoutSuffix;
  }
  if (!clean || isDepartmentName(clean)) {
    const fromDom = shopNameFromAddress(fromAddr);
    if (fromDom) return fromDom;
    return orgDomain(fromAddr) || clean || 'Delivery';
  }
  return clean.slice(0, 60);
}

function localPartOf(addr) {
  const raw = String(addr ?? '').trim();
  const at = raw.lastIndexOf('@');
  if (at <= 0) return '';
  return raw.slice(0, at).replace(/^.*<|"|'/g, '').trim().toLowerCase();
}

function hasHardShipmentProof(mail, body) {
  const markup = mail.markup || (mail.html ? parseParcelMarkup(mail.html) : null);
  if (markup) return true;
  if (extractTrackingNumber(body)) return true;
  const cleanBody = stripNonPhysicalNoise(body);
  const carrier = detectCarrier(mail.fromName, mail.fromAddr, cleanBody);
  if (carrier && SHIPMENT_STAGE_RE.test(cleanBody)) return true;
  return false;
}

const BULK_MAIL_RE = /\b(?:unsubscribe|view (?:this (?:email|newsletter) )?(?:in (?:your )?browser|online)|manage (?:your )?(?:email )?(?:preferences|subscriptions?)|you(?:'re| are) receiving this|se d[ée]sabonner|abbestellen|abmelden|darse de baja|annulla (?:l')?iscrizione)\b/i;

const ORDER_NOUNS = '(?:order|parcel|package|shipment|delivery|purchase|return|refund|commande|colis|livraison|retour|pedido|paquete|env[ií]o|entrega|devoluci[óo]n|reembolso|bestellung|sendung|paket|lieferung|r[üu]cksendung|ordine|pacco|spedizione|consegna|reso|rimborso)';
/** Words a shop or carrier writes to the person about their own order. A headline that says "shipped" has none. */
const MERCHANT_ORDER_RE = new RegExp([
  // "your order", "your Acme parcel", "votre commande", "ihre Sendung"
  `\\b(?:your|votre|su|tu|ihre|deine|il tuo|il suo|la tua|la sua|vostro)\\s+(?:[\\p{L}\\p{N}.&'’-]+\\s+){0,2}?${ORDER_NOUNS}(?![\\p{L}])`,
  // "Your garden hose has been dispatched"
  `\\byour\\s+(?:[\\p{L}\\p{N}.&'’-]+\\s+){1,5}?(?:(?:has|have)\\s+(?:now\\s+)?(?:been\\s+)?(?:shipped|dispatched|delivered|refunded)|(?:is|are)\\s+(?:now\\s+)?(?:on (?:its|the) way|out for delivery|ready (?:to|for) (?:collect|collection|pickup))|will (?:arrive|be delivered))`,
  // Shop subjects and confirmations.
  `(?:^|\\n)\\s*(?:ordered|shipped|dispatched|delivered|out for delivery|arriving (?:today|tomorrow))\\s*:`,
  `\\border\\s+(?:confirmation|confirmed|received|placed|shipped|dispatched)\\b`,
  `\\bthank(?:s| you) for (?:your |the )?(?:order|purchase)\\b`,
  `\\bwe(?:'ve| have)? (?:received your (?:order|return)|(?:shipped|dispatched|sent) your|refunded|issued (?:a|your) refund)\\b`,
  `\\breturn (?:label|request)\\b`,
  `\\b(?:confirmation de commande|commande (?:confirm|re[çc]ue)|pedido (?:confirmado|recibido)|bestellbest[äa]tigung|conferma d.ordine)`,
  // A parcel itself in one of its stages: "Parcel out for delivery", "Colis expédié".
  `\\b(?:parcel|package|shipment|colis|paquete|paket|sendung|pacco)\\s+(?:(?:has been|is|was|will be|a [ée]t[ée]|est|wurde|ist)\\s+)?(?:shipped|dispatched|delivered|out for delivery|arriving|on (?:its|the) way|ready|awaiting|in transit|exp[ée]di|livr[ée]|enviado|entregado|zugestellt|versandt|spedito|consegnato)`,
].join('|'), 'iu');

/** An order number written as one: an order word, then a reference with a digit in it. "Issue no. 1234" is not. */
const STATED_ORDER_NO_RE = /\b(?:order|commande|pedido|bestellung|bestellnummer|ordine)\s*(?:number|no\.?|n[°o]|ref(?:erence)?\.?|id\b|#|:)?\s*[:#]?\s*(?=[A-Z0-9-]*\d)[A-Z0-9][A-Z0-9-]{4,24}/i;

/** True when the sender is itself a carrier, by its name or its domain ("startups" is not UPS). */
function isCarrierSender(fromName, fromAddr) {
  const labels = emailDomain(fromAddr).split('.');
  const name = fold(fromName);
  return CARRIERS.some(([key]) => labels.includes(key.replaceAll(' ', '')) || new RegExp(`\\b${escapeRe(key)}\\b`).test(name));
}

/**
 * Real evidence of an order: ParcelDelivery markup, a tracking or order number, a carrier as the sender, or words to the
 * person about their own order. A stage word ("shipped", "on its way") is not evidence, nor is a company name that is
 * also a carrier, nor a link with "track" in it, since newsletters have all three. In mail that is not a newsletter or
 * marketing, a carrier named as the one bringing it, or a direct parcel tracking link, also counts.
 */
export function hasOrderEvidence(mail) {
  if (!mail || typeof mail !== 'object') return false;
  const bodyText = mail.text || mail.snippet || '';
  const body = `${mail.subject || ''}\n${bodyText}`;
  if (mail.markup || (mail.html && parseParcelMarkup(mail.html))) return true;
  if (extractTrackingNumber(body) || STATED_ORDER_NO_RE.test(body)) return true;
  if (isCarrierSender(mail.fromName, mail.fromAddr)) return true;
  const clean = stripNonPhysicalNoise(body);
  if (MERCHANT_ORDER_RE.test(clean)) return true;
  if (mail.category === 'newsletter' || mail.category === 'promotion' || BULK_MAIL_RE.test(body)) return false;
  // A missed delivery or a new day to choose, about a parcel.
  if (DELIVERY_CHOICE_RE.test(clean) && PARCEL_RE.test(clean)) return true;
  const carriedBy = /\b(?:via|with|by|carrier:?|courier:?)\s+([^\n]{2,30})/gi;
  for (const m of clean.matchAll(carriedBy)) {
    if (CARRIER_PATTERNS.some(({ re, isShort }) => re.test(isShort ? m[1] : m[1].toLowerCase()))) return true;
  }
  const trackLink = mail.trackLink || extractTrackLink({ html: mail.html || '', text: bodyText, sender: mail.fromAddr || '' });
  return Boolean(trackLink && !looksTrackedUrl(trackLink) && /\b(?:parcel|package|shipment|order)\b/i.test(clean));
}

/** True for developer programme newsletters, developer console / API notices, and app-review / tester updates. */
export function isSoftwareOrDeveloperMail(mail) {
  if (!mail || typeof mail !== 'object') return false;
  const subj = mail.subject || '';
  const bodyText = mail.text || mail.snippet || '';
  const body = `${subj}\n${bodyText}`;
  if (hasHardShipmentProof(mail, body)) return false;
  const dom = emailDomain(mail.fromAddr || '');
  const isDevSender = DEVELOPER_SENDER_RE.test(mail.fromName || '')
    || DEVELOPER_LOCAL_RE.test(localPartOf(mail.fromAddr || ''))
    || (DEVELOPER_SUBDOMAIN_RE.test(dom) && SOFTWARE_TOPIC_RE.test(body));
  return isDevSender || SOFTWARE_RELEASE_RE.test(body);
}

/** True for cloud/API/SaaS/hosting invoices or usage statements with no physical carrier or tracking proof. */
export function isCloudInvoiceMail(mail) {
  if (!mail || typeof mail !== 'object') return false;
  const subj = mail.subject || '';
  const bodyText = mail.text || mail.snippet || '';
  const body = `${subj}\n${bodyText}`;
  if (hasHardShipmentProof(mail, body)) return false;
  const whoAndBody = `${mail.fromName || ''} ${mail.fromAddr || ''}\n${body}`;
  const isBillLike = BILL_RE.test(body) || /\b(?:billing|usage\s+statement|monthly\s+bill|receipt)\b/i.test(body);
  return isBillLike && CLOUD_SERVICE_RE.test(whoAndBody);
}

/** True for account welcome / onboarding / verification emails (never an order or shipment). */
export function isWelcomeOrAccountMail(mail) {
  if (!mail || typeof mail !== 'object') return false;
  const subj = mail.subject || '';
  const bodyText = mail.text || mail.snippet || '';
  const head = `${subj}\n${bodyText.slice(0, 600)}`;
  if (!WELCOME_ACCOUNT_RE.test(head)) return false;
  return !hasHardShipmentProof(mail, `${subj}\n${bodyText}`);
}

/** True for customer-service / support-desk / ticket emails (never an order, even when mentioning one). */
export function isCustomerServiceMail(mail) {
  if (!mail || typeof mail !== 'object') return false;
  const subj = mail.subject || '';
  const bodyText = mail.text || mail.snippet || '';
  const body = `${subj}\n${bodyText}`;
  if (RETURN_RE.test(`${subj} ${(mail.snippet || '').slice(0, 200)}`)) return false;
  const isSupportSender = CUSTOMER_SERVICE_SENDER_RE.test(mail.fromName || '')
    || CUSTOMER_SERVICE_LOCAL_RE.test(localPartOf(mail.fromAddr || ''));
  const isSupportText = CUSTOMER_SERVICE_TEXT_RE.test(body);
  if (!isSupportSender && !isSupportText) return false;
  return !hasHardShipmentProof(mail, body);
}

/** True for school payments, tuition, canteen, fees, taxes, rent, utilities, donations (never a parcel). */
export function isNonParcelPaymentMail(mail) {
  if (!mail || typeof mail !== 'object') return false;
  const subj = mail.subject || '';
  const bodyText = mail.text || mail.snippet || '';
  const body = `${subj}\n${bodyText}`;
  if (!NON_PARCEL_PAYMENT_RE.test(body)) return false;
  return !hasHardShipmentProof(mail, body);
}

/**
 * True for marketing blasts that merely mention delivery perks, purely digital deliveries,
 * account welcome mails, customer-service/support mails, and non-parcel payments (school fees, etc.).
 * Requires the absence of hard parcel/shipment proof so genuine shipped parcels always survive.
 */
export function isPromotionalOrNonParcel(mail) {
  if (!mail || typeof mail !== 'object') return false;
  if (isWelcomeOrAccountMail(mail)) return true;
  if (isCustomerServiceMail(mail)) return true;
  if (isNonParcelPaymentMail(mail)) return true;
  if (isSoftwareOrDeveloperMail(mail)) return true;
  if (isCloudInvoiceMail(mail)) return true;
  const subj = mail.subject || '';
  const bodyText = mail.text || mail.snippet || '';
  const body = `${subj}\n${bodyText}`;
  const markup = mail.markup || (mail.html ? parseParcelMarkup(mail.html) : null);
  const trackLink = mail.trackLink || extractTrackLink({ html: mail.html || '', text: bodyText, sender: mail.fromAddr || '' });
  const hasHardSignal = Boolean(
    extractTrackingNumber(body)
    || (typeof trackLink === 'string' && trackLink.toLowerCase().startsWith('https://'))
    || markup
  );
  if (PROMOTIONAL_RE.test(body) && !hasHardSignal && !new RegExp(ORDER_NO_RE.source, 'i').test(body)) return true;
  if (DIGITAL_DELIVERY_RE.test(body) && !hasHardSignal && !detectCarrier(mail.fromName, mail.fromAddr, body)) return true;
  return false;
}

const TIME_UNIT = String.raw`(?:\d{1,2}:\d{2}(?:\s*(?:am|pm))?|\d{1,2}\s*(?:am|pm)|\d{1,2}h\d{2})`;
const DELIVERY_WINDOW_RE = new RegExp(
  String.raw`(?:between\s+)?(${TIME_UNIT})\s*(?:-|–|—|\bto\b|\band\b|\buntil\b)\s*(${TIME_UNIT})`,
  'gi',
);

function parseWindowTime(raw) {
  let s = String(raw ?? '').trim().toLowerCase();
  if (!s) return null;
  let meridiem = '';
  const mm = /(am|pm)\b/.exec(s);
  if (mm) {
    meridiem = mm[1];
    s = s.replace(/(am|pm)\b/g, '').trim();
  }
  let hour = null;
  let minute = 0;
  let m = /^(\d{1,2}):(\d{2})$/.exec(s);
  if (m) {
    hour = Number(m[1]);
    minute = Number(m[2]);
  } else {
    m = /^(\d{1,2})h(\d{2})$/.exec(s);
    if (m) {
      hour = Number(m[1]);
      minute = Number(m[2]);
    } else {
      m = /^(\d{1,2})$/.exec(s);
      if (m) hour = Number(m[1]);
    }
  }
  if (hour === null || hour > 23 || minute > 59) return null;
  if (meridiem === 'pm' && hour < 12) hour += 12;
  if (meridiem === 'am' && hour === 12) hour = 0;
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

/**
 * Extract an explicit delivery time window, e.g. "between 10:00 and 12:00" -> "10:00–12:00".
 * Only returns a window when stated near a delivery/arrival cue; otherwise "".
 */
export function extractDeliveryWindow(text) {
  const str = String(text ?? '');
  for (const m of str.matchAll(DELIVERY_WINDOW_RE)) {
    const start = parseWindowTime(m[1]);
    const end = parseWindowTime(m[2]);
    if (!start || !end) continue;
    const idx = m.index ?? 0;
    const before = str.slice(Math.max(0, idx - 80), idx);
    const after = str.slice(idx, idx + 80);
    if (!CUE_RE.test(before) && !CUE_RE.test(after)) continue;
    return `${start}–${end}`;
  }
  return '';
}

const PICKUP_CODE_RE = /\b(?:collection code|pickup code|pick[- ]?up code|locker\s*(?:pin|code)|code de retrait|c[óo]digo de recogida|abholcode|collection pin|pickup pin)\s*[:#]?\s*([A-Z0-9]{4,12})\b/i;

/** Extract a collection/locker code ONLY when explicitly labelled; unlabelled numbers are ignored. */
export function extractPickupCode(text) {
  const m = PICKUP_CODE_RE.exec(String(text ?? ''));
  return m ? (m[1] || '') : '';
}

/** Normalise a tracking number for cross-domain duplicate folding. */
export function normalizeTrackingNumber(value) {
  return String(value ?? '').replace(/[\s-]+/g, '').toUpperCase();
}

/** True when one name holds the other ("Amazon.co.uk" and "Amazon"), ignoring case and accents. */
export function sameName(a, b) {
  const x = fold(a).trim();
  const y = fold(b).trim();
  if (!x || !y) return false;
  return x.includes(y) || y.includes(x);
}

/**
 * Whether `addr` belongs to a known retail/shop domain (or optional extra known shop domains).
 * Unwraps Apple Hide My Email / Private Relay addresses when present.
 */
export function isKnownShop(addr, extraDomains = null) {
  const org = orgDomain(addr);
  if (!org) return false;
  if (KNOWN_SHOP_DOMAINS.has(org)) return true;
  if (extraDomains && typeof extraDomains.has === 'function' && extraDomains.has(org)) return true;
  return false;
}

/** Whether `addr` looks like a shop/dispatch/order sender address on a non-freemail domain. */
export function hasShopSender(addr, extraDomains = null) {
  if (isKnownShop(addr, extraDomains)) return true;
  const dom = emailDomain(addr);
  if (!dom || FREEMAIL_DOMAINS.has(dom)) return false;
  const raw = String(addr ?? '').trim();
  const at = raw.lastIndexOf('@');
  if (at <= 0) return false;
  const local = raw.slice(0, at).replace(/^.*<|"|'/g, '').trim().toLowerCase();
  return SHOP_DISPATCH_LOCAL_RE.test(local);
}

/**
 * Cheap pre-filter for the parcel tracking agent job: returns true only when the mail carries
 * at least one delivery/order/return evidence signal (carrier, tracking number, tracking link,
 * JSON-LD ParcelDelivery markup, known shop / dispatch sender, or order/shipping/delivery/return
 * words in EN/FR/ES/DE/IT). Ordinary personal/shared mail with no sign of a parcel returns false
 * so it is skipped without spending an agent call.
 */
export function hasParcelEvidence(mail, { extraShopDomains = null, allowBareShopDomain = true } = {}) {
  if (!mail || typeof mail !== 'object') return false;
  if (isPromotionalOrNonParcel(mail)) return false;
  const subj = mail.subject || '';
  const bodyText = mail.text || mail.snippet || '';
  const body = `${subj}\n${bodyText}`;
  const cleanBody = stripNonPhysicalNoise(body);
  const head = `${subj} ${(mail.snippet || bodyText).slice(0, 400)}`;
  const markup = mail.markup || (mail.html ? parseParcelMarkup(mail.html) : null);
  if (markup) return true;
  const carrier = detectCarrier(mail.fromName, mail.fromAddr, cleanBody);
  const hasNum = hasTrackingNumber(body);
  const trackLink = (typeof mail.trackLink === 'string' && mail.trackLink.toLowerCase().startsWith('https://'))
    || Boolean(extractTrackLink({ html: mail.html || '', text: bodyText, sender: mail.fromAddr || '' }));
  if (BILL_RE.test(head) && !carrier && !hasNum && !trackLink) return false;
  if (mail.category === 'delivery') return true;
  if (carrier || hasNum || trackLink) return true;
  if (allowBareShopDomain && hasShopSender(mail.fromAddr, extraShopDomains)) return true;
  if (PARCEL_RE.test(cleanBody) || RETURN_RE.test(cleanBody) || PARCEL_PREFILTER_WORD_RE.test(cleanBody)) return true;
  for (const [, status, re] of STAGES) {
    if (status === 'Delivered' ? statesDelivered(cleanBody) : re.test(cleanBody)) return true;
  }
  return false;
}

/**
 * Physical-shipment evidence check used to guard model delivery verdicts:
 * true only when the mail carries a known carrier, a valid tracking number, ParcelDelivery markup,
 * an HTTPS parcel tracking link, or physical-order dispatch/shipped/out-for-delivery/collection/return
 * wording after stripping software/developer noise ("ship", "deploy", "release", "delivered to", "rollout", "build").
 */
export function hasPhysicalShipmentEvidence(mail, body = '') {
  if (!mail || typeof mail !== 'object') return false;
  if (isPromotionalOrNonParcel(mail)) return false;
  const text = body || `${mail.subject || ''}\n${mail.text || mail.snippet || ''}`;
  if (hasHardShipmentProof(mail, text)) return true;
  const head = `${mail.subject || ''} ${(mail.snippet || mail.text || '').slice(0, 400)}`;
  if (BILL_RE.test(head)) return false;
  const clean = stripNonPhysicalNoise(text);
  if (detectCarrier(mail.fromName, mail.fromAddr, clean)) return true;
  if (typeof mail.trackLink === 'string' && mail.trackLink.toLowerCase().startsWith('https://')) return true;
  if (extractTrackLink({ html: mail.html || '', text: mail.text || mail.snippet || '', sender: mail.fromAddr || '' })) return true;
  if (PARCEL_RE.test(clean) || RETURN_RE.test(clean)) return true;
  for (const [rank, status, re] of STAGES) {
    if (rank >= 2 && (status === 'Delivered' ? statesDelivered(clean) : re.test(clean))) return true;
  }
  return false;
}

/** The second signals one mail carries (bitmask of EVIDENCE). */
export function evidenceFlags(mail, body, carrier) {
  let e = 0;
  if (carrier) e |= EVIDENCE.carrier;
  if (typeof mail.trackLink === 'string' && mail.trackLink.toLowerCase().startsWith('https://')) e |= EVIDENCE.trackLink;
  if (hasTrackingNumber(body)) e |= EVIDENCE.trackingNumber;
  if (mail.markup) e |= EVIDENCE.markup;
  if (mail.category === 'delivery' && PARCEL_RE.test(body)) e |= EVIDENCE.parcelWord;
  return e;
}

/** Heuristic: does an HTTPS URL look like a click-tracker? (Port of LinkExtractor.looksTracked) */
export function looksTrackedUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase();
    const path = u.pathname.toLowerCase();
    if (/^(click|clicks|links?|track|trk|go|email|e|r|t|u|ct|ml)\./.test(host)) return true;
    if (/(sendgrid|mailchimp|list-manage|mandrillapp|exacttarget|salesforce|braze|klaviyo|hubspot|sparkpost|postmark|awstrack|mailgun|customeriomail|outbound)\./.test(host)) return true;
    if (/\/(track|click|c|r|l|redirect|go)\//.test(path) && (u.search.length > 40 || path.length > 48)) return true;
    return false;
  } catch {
    return false;
  }
}

const TRACK_LINK_VERB_RE = /\b(track|tracking|suivre|suivi|seguimiento|verfolgen|traccia|parcel|package|delivery|shipment)\b/i;

/**
 * Extract an HTTPS tracking link from mail HTML or plain text (never fetches anything).
 * Prefers a track link matching the sender's org domain, else any track link.
 */
export function extractTrackLink({ html = '', text = '', sender = '' } = {}) {
  const senderOrg = orgDomain(sender);
  const candidates = [];
  const seen = new Set();
  const push = (href, label = '') => {
    if (typeof href !== 'string') return;
    const clean = href.replace(/&amp;/g, '&').replace(/[)>.,;:'"]+$/, '').trim();
    if (!clean.toLowerCase().startsWith('https://') || seen.has(clean)) return;
    let url;
    try {
      url = new URL(clean);
    } catch {
      return;
    }
    if (url.protocol !== 'https:') return;
    seen.add(clean);
    const matchesVerb = TRACK_LINK_VERB_RE.test(label) || TRACK_LINK_VERB_RE.test(`${url.hostname}${url.pathname}`);
    if (!matchesVerb) return;
    const hostOrg = orgDomain(`x@${url.hostname}`);
    const matchesSender = Boolean(senderOrg && hostOrg === senderOrg);
    const tracked = looksTrackedUrl(clean);
    candidates.push({ url: clean, matchesSender, tracked });
  };

  if (html) {
    const anchorRe = /<a\b[^>]*\bhref\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi;
    for (const m of html.matchAll(anchorRe)) {
      const href = m[1] || m[2] || m[3] || '';
      const label = (m[4] || '').replace(/<[^>]+>/g, ' ').trim();
      push(href, label);
    }
  }
  if (text) {
    const urlRe = /https:\/\/[^\s<>"')\]]{8,1000}/gi;
    for (const m of text.matchAll(urlRe)) {
      const idx = m.index ?? 0;
      const before = text.slice(Math.max(0, idx - 60), idx);
      push(m[0], before);
    }
  }
  const direct = candidates.filter((c) => !c.tracked);
  const picked = direct.find((c) => c.matchesSender) || direct[0] || candidates.find((c) => c.matchesSender) || candidates[0];
  return picked ? picked.url : null;
}

const SCRIPT_LD_RE = /<script[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script\s*>/gi;

const MARKUP_STAGES = Object.freeze({
  OrderDelivered: [5, 'Delivered'],
  OrderPickupAvailable: [4, 'Ready to collect'],
  OrderInTransit: [3, 'Shipped'],
  OrderProcessing: [2, 'Ordered'],
  OrderPaymentDue: [2, 'Ordered'],
});

export function markupStage(markup) {
  return (markup?.status && MARKUP_STAGES[markup.status]) || null;
}

/**
 * Parse the first schema.org ParcelDelivery JSON-LD block in HTML (read-only; nothing is fetched).
 * Exact port of ParcelMarkup.parse(html:).
 */
export function parseParcelMarkup(html) {
  if (typeof html !== 'string' || !html.toLowerCase().includes('ld+json')) return null;
  for (const m of html.matchAll(SCRIPT_LD_RE)) {
    let raw = (m[1] || '').trim();
    if (raw.startsWith('<!--')) raw = raw.slice(4);
    if (raw.endsWith('-->')) raw = raw.slice(0, -3);
    let json;
    try {
      json = JSON.parse(raw.trim());
    } catch {
      continue;
    }
    const found = findParcelMarkup(json);
    if (found) return found;
  }
  return null;
}

function findParcelMarkup(node) {
  if (Array.isArray(node)) {
    for (const n of node) {
      const f = findParcelMarkup(n);
      if (f) return f;
    }
    return null;
  }
  if (!node || typeof node !== 'object') return null;
  const rawType = node['@type'];
  const names = Array.isArray(rawType) ? rawType : typeof rawType === 'string' ? [rawType] : [];
  const types = names.map((t) => String(t).split('/').pop());
  if (types.includes('ParcelDelivery')) return buildParcelMarkup(node);
  if (node['@graph']) return findParcelMarkup(node['@graph']);
  return null;
}

function markupText(v) {
  let s = null;
  if (typeof v === 'string') s = v;
  else if (typeof v === 'number') s = String(v);
  else if (Array.isArray(v)) {
    for (const el of v) {
      const t = markupText(el);
      if (t) return t;
    }
    return null;
  } else if (v && typeof v === 'object') {
    s = markupText(v.name);
  }
  if (!s) return null;
  const t = s.trim();
  return t ? t.slice(0, 80) : null;
}

function buildParcelMarkup(o) {
  const m = {
    item: markupText(o.itemShipped),
    expectedUntil: null,
    trackingURL: markupText(o.trackingUrl),
    trackingNumber: markupText(o.trackingNumber),
    carrier: markupText(o.carrier) || markupText(o.provider),
    merchant: null,
    orderNumber: null,
    status: null,
  };
  const arr = markupText(o.expectedArrivalUntil) || markupText(o.expectedArrivalFrom);
  if (arr && arr.length >= 10) {
    const day = arr.slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(day)) m.expectedUntil = day;
  }
  const order = o.partOfOrder && typeof o.partOfOrder === 'object' ? o.partOfOrder : null;
  m.orderNumber = markupText(order?.orderNumber);
  m.merchant = markupText(order?.merchant) || markupText(order?.seller);
  const rawStatus = markupText(order?.orderStatus)
    || markupText(o.deliveryStatus && typeof o.deliveryStatus === 'object' ? o.deliveryStatus.name : null)
    || markupText(o.deliveryStatus);
  m.status = rawStatus ? rawStatus.split('/').pop() : null;
  return m;
}

const SUBJECT_QUOTED_ITEM_RE = /['‘"“]([^'’"”]{3,80})['’"”]/;

/** Extract a quoted item title from shop subjects such as `Ordered: 'Ceramic kettle…'`. */
export function extractSubjectQuotedItem(subject) {
  const m = SUBJECT_QUOTED_ITEM_RE.exec(String(subject ?? ''));
  if (!m) return null;
  const cleaned = m[1].replace(/(?:\.{2,}|…)+\s*$/, '').trim();
  if (cleaned.length < 3 || !/[\p{L}\p{N}]/u.test(cleaned)) return null;
  if (REJECTED_ITEM_NAMES.has(fold(cleaned))) return null;
  return cleaned.slice(0, 60);
}

/** Normalise an item name for same-shop order merging. */
export function normaliseItemMatch(item) {
  return fold(String(item ?? ''))
    .replace(/(?:\.{2,}|…)+/g, ' ')
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normaliseOrderRef(order) {
  return String(order ?? '').trim().replace(/^#+/, '').replace(/\s+/g, '').toLowerCase();
}

function containsNormPhrase(haystack, needle) {
  return Boolean(haystack && needle && needle.length >= 6 && ` ${haystack} `.includes(` ${needle} `));
}

function sameItemMatch(a, b) {
  const x = normaliseItemMatch(a?.item || a?.matchItem || '');
  const y = normaliseItemMatch(b?.item || b?.matchItem || '');
  if (x && y && x.length >= 5 && y.length >= 5) {
    if (x === y) return true;
    const [shorter, longer] = x.length <= y.length ? [x, y] : [y, x];
    return shorter.length >= 8 && longer.startsWith(shorter);
  }
  if (x && !y) return containsNormPhrase(normaliseItemMatch(b?.subject || ''), x);
  if (y && !x) return containsNormPhrase(normaliseItemMatch(a?.subject || ''), y);
  return false;
}

const SHARED_PARENT_DOMAINS = new Set([
  'example.com', 'example.org', 'example.net',
  'shopify.com', 'myshopify.com', 'bigcartel.com', 'squarespace.com', 'wix.com',
  'sendgrid.net', 'mailchimp.com',
]);

function shopDomainOf(dom) {
  const clean = String(dom || '').toLowerCase();
  if (!clean) return '';
  const org = orgDomain(`x@${clean}`) || clean;
  if (SHARED_PARENT_DOMAINS.has(org)) {
    const parts = clean.split('.');
    return parts.length >= 3 ? parts.slice(-3).join('.') : '';
  }
  return org;
}

function trackerOrg(t) {
  if (t.sender) return shopDomainOf(t.sender);
  const k = String(t.key || '');
  const bar = k.indexOf('|');
  const prefix = bar > 0 ? k.slice(0, bar) : '';
  return SHARED_PARENT_DOMAINS.has(prefix) ? '' : prefix;
}

function sameShop(a, b) {
  const oa = trackerOrg(a);
  const ob = trackerOrg(b);
  if (oa && ob) return oa === ob || Boolean(a.merchant && b.merchant && sameName(a.merchant, b.merchant));
  return Boolean(a.merchant && b.merchant && sameName(a.merchant, b.merchant));
}

/**
 * One mail to a prototype tracker observation, or null when not about something in transit.
 * Exact port of Trackers.observe.
 */
export function observeTracker(m, text = '', timeZone = 'UTC') {
  const subj = m.subject || '';
  const bodyText = text || m.text || m.snippet || '';
  const body = `${subj}\n${bodyText}`;
  // Strip progress bar steppers and software-delivery phrases before stage matching.
  const head = stripNonPhysicalNoise(`${subj} ${(bodyText || m.snippet || '').slice(0, 1200)}`);
  let stage = null;
  for (const [rank, status, re] of STAGES) {
    if (status === 'Delivered' ? statesDelivered(head) : re.test(head)) {
      stage = [rank, status];
      break;
    }
  }
  let kind = 'delivery';
  if (RETURN_RE.test(`${subj} ${(m.snippet || '').slice(0, 200)}`)) {
    kind = 'return';
    if (!stage) stage = [3, 'Return in progress'];
    if (REFUND_RE.test(head)) stage = [5, 'Refunded'];
  }
  if (!stage) return null;
  const order = extractOrderNumber(body);
  const eta = stage[0] < 5 ? expectedDate(body, m.ts, timeZone) : null;
  const org = orgDomain(m.fromAddr || '');
  const quotedItem = extractSubjectQuotedItem(subj);
  const fallback = quotedItem
    ? `item:${normaliseItemMatch(quotedItem).slice(0, 40)}`
    : subjectKey(subj.replace(DIGIT_RUN_RE, '')).slice(0, 40);
  const trackingNumber = extractTrackingNumber(body);
  return {
    key: `${org}|${order ? order.toLowerCase() : fallback}`,
    merchant: cleanShopName(m.fromName, m.fromAddr),
    carrier: detectCarrier(m.fromName, m.fromAddr, body),
    status: stage[1],
    rank: stage[0],
    kind,
    order,
    trackingNumber,
    eta: eta ? eta.iso : '',
    msgId: m.id,
    sourceId: m.sourceId || '',
    refs: [{ accountId: m.sourceId || '', messageId: m.id }],
    thread: Array.isArray(m.thread) ? [...m.thread] : [],
    ts: m.ts,
    late: null,
    item: quotedItem,
    subject: subj,
    trackURL: null,
    stageTimes: null,
    check: null,
    sender: null,
    source: 'rules',
  };
}

/**
 * One mail to a tracker under the side panel's accuracy rules, or null when it is not a tracker.
 * Exact port of Trackers.parse.
 */
export function parseTracker(m, text = '', timeZone = 'UTC') {
  const bodyText = text || m.text || m.snippet || '';
  if (isPromotionalOrNonParcel({ ...m, text: bodyText })) return null;
  const subj = m.subject || '';
  const body = `${subj}\n${bodyText}`;
  const head = `${subj} ${(m.snippet || '').slice(0, 200)}`;
  const org = orgDomain(m.fromAddr || '');
  const markup = m.markup || (m.html ? parseParcelMarkup(m.html) : null);
  const trackLink = m.trackLink || extractTrackLink({ html: m.html || '', text: bodyText, sender: m.fromAddr || '' });
  const enriched = { ...m, markup, trackLink };

  let t = observeTracker(enriched, bodyText, timeZone);
  if (!t) {
    if (!markup) return null;
    const stage = markupStage(markup) || [3, 'Shipped'];
    const order = markup.orderNumber || '';
    const fallback = subjectKey(subj.replace(DIGIT_RUN_RE, '')).slice(0, 40);
    t = {
      key: `${org}|${order ? order.toLowerCase() : fallback}`,
      merchant: cleanShopName(m.fromName, m.fromAddr),
      carrier: detectCarrier(m.fromName, m.fromAddr, body),
      status: stage[1],
      rank: stage[0],
      kind: 'delivery',
      order,
      trackingNumber: markup.trackingNumber || extractTrackingNumber(body),
      eta: '',
      msgId: m.id,
      sourceId: m.sourceId || '',
      refs: [{ accountId: m.sourceId || '', messageId: m.id }],
      thread: Array.isArray(m.thread) ? [...m.thread] : [],
      ts: m.ts,
      late: null,
      item: null,
      subject: subj,
      trackURL: null,
      stageTimes: null,
      check: null,
      sender: null,
      source: 'rules',
    };
  }

  // Sending domain (not org): "Not a delivery" on one shop must not silence a whole platform.
  const dom = emailDomain(m.fromAddr || '');
  t.sender = dom || org;

  if (markup) {
    if (markup.item) t.item = markup.item;
    if (!t.carrier && markup.carrier) t.carrier = markup.carrier;
    if (!t.order && markup.orderNumber) t.order = markup.orderNumber;
    if (!t.trackingNumber && markup.trackingNumber) t.trackingNumber = markup.trackingNumber;
    const ms = markupStage(markup);
    if (ms && ms[0] > t.rank && t.kind === 'delivery') {
      t.rank = ms[0];
      t.status = ms[1];
    }
    const day = dateFromTimestamp(m.ts, timeZone)?.iso || '';
    if (!t.eta && t.rank < 5 && markup.expectedUntil && markup.expectedUntil >= day) {
      t.eta = markup.expectedUntil;
    }
    if (markup.trackingURL && markup.trackingURL.toLowerCase().startsWith('https://')) {
      t.trackURL = markup.trackingURL;
    }
  }
  if (!t.trackURL && trackLink && trackLink.toLowerCase().startsWith('https://')) {
    t.trackURL = trackLink;
  }

  const ev = evidenceFlags(enriched, body, t.carrier);
  const billInSubject = BILL_RE.test(subj);
  const bill = billInSubject || BILL_RE.test(head) || BILL_RE.test(bodyText.slice(0, 400));
  if (bill && ev === 0) return null;
  if (t.kind === 'delivery' && t.rank >= 3 && ev === 0) {
    if (m.category === 'receipt') {
      t.rank = 2;
      t.status = 'Ordered';
    } else {
      t.check = 'evidence';
    }
  } else if (bill && billInSubject) {
    t.check = 'bill';
  }
  if (sameName(t.merchant, t.carrier)) t.carrier = '';
  const deliveryWindow = extractDeliveryWindow(body);
  const pickupCode = extractPickupCode(body);
  if (deliveryWindow) t.deliveryWindow = deliveryWindow;
  if (pickupCode) t.pickupCode = pickupCode;
  t.stageTimes = { [t.rank]: m.ts };
  // Kept only where the person has confirmed or renamed it (see buildTrackingView).
  if (!hasOrderEvidence({ ...enriched, text: bodyText })) t.weak = true;
  return t;
}

/** Normalise one message reference to `{ accountId, messageId }`. */
function oneRef(ref, fallbackSourceId = '') {
  if (ref && typeof ref === 'object') {
    return {
      accountId: ref.accountId || ref.sourceId || fallbackSourceId || '',
      messageId: ref.messageId || ref.msgId || '',
    };
  }
  return { accountId: fallbackSourceId || '', messageId: String(ref ?? '') };
}

/**
 * Every source mail a tracker came from, each with its own account id, so a message id shared by
 * two accounts never resolves to the wrong account. Falls back to the legacy flat
 * `msgIds` + single `sourceId` for trackers that predate per-message references.
 */
export function refsOf(t) {
  if (Array.isArray(t.refs) && t.refs.length) {
    const out = t.refs.map((r) => oneRef(r, t.sourceId)).filter((r) => r.messageId);
    if (out.length) return out;
  }
  const ids = Array.isArray(t.msgIds) && t.msgIds.length ? t.msgIds : (t.msgId ? [t.msgId] : []);
  return ids.filter(Boolean).map((messageId) => ({ accountId: t.sourceId || '', messageId }));
}

/** Union of two trackers' mail references, keyed by accountId + messageId. Never mutates inputs. */
export function mergeRefs(a, b) {
  const seen = new Set();
  const out = [];
  for (const r of [...refsOf(a), ...refsOf(b)]) {
    const key = `${r.accountId}\u0000${r.messageId}`;
    if (!r.messageId || seen.has(key)) continue;
    seen.add(key);
    out.push({ accountId: r.accountId || '', messageId: r.messageId });
  }
  return out;
}

/**
 * Collect open trackers from delivery/order mail, newest update per key, merged chronologically.
 * Exact port of Trackers.collect.
 */
export function collectTrackers(rows, nowSec, timeZone = 'UTC', parser = parseTracker) {
  const order = [];
  const seen = new Map();
  const cutoff = nowSec - WINDOW_DAYS * 86_400;
  const sorted = rows
    .map((row, idx) => ({ row, idx }))
    .filter(({ row }) => row.ts >= cutoff && row.junk !== true)
    .sort((a, b) => a.row.ts - b.row.ts || a.idx - b.idx);

  for (const { row } of sorted) {
    const parsed = parser(row, row.text || '', timeZone);
    if (!parsed) continue;
    const t = {
      ...parsed,
      refs: refsOf(parsed),
      msgIds: Array.isArray(parsed.msgIds) && parsed.msgIds.length ? [...parsed.msgIds] : [parsed.msgId],
      stageTimes: parsed.stageTimes ? { ...parsed.stageTimes } : null,
    };
    const old = seen.get(t.key);
    if (old) {
      t.refs = mergeRefs(old, t);
      t.msgIds = [...new Set([...(old.msgIds || [old.msgId]), ...t.msgIds])];
      if (!t.order) t.order = old.order;
      if (!t.trackingNumber) t.trackingNumber = old.trackingNumber || '';
      if (!t.carrier && !sameName(t.merchant, old.carrier)) t.carrier = old.carrier;
      if (!t.eta) t.eta = t.rank < 5 ? old.eta : '';
      if (t.rank < old.rank && t.kind === old.kind) {
        t.status = old.status;
        t.rank = old.rank;
      }
      if (!t.item) t.item = old.item;
      if (!t.trackURL) t.trackURL = old.trackURL;
      if (!t.deliveryWindow && old.deliveryWindow) t.deliveryWindow = old.deliveryWindow;
      if (!t.pickupCode && old.pickupCode) t.pickupCode = old.pickupCode;
      if (old.check === null || t.check === null) t.check = null;
      t.weak = Boolean(old.weak && t.weak);
      if (old.stageTimes) {
        t.stageTimes = { ...(t.stageTimes || {}), ...old.stageTimes };
      }
    } else {
      order.push(t.key);
    }
    seen.set(t.key, t);
  }

  const today = dateFromTimestamp(nowSec, timeZone);
  const out = [];
  for (const k of order) {
    out.push(seen.get(k));
  }

  const folded = foldSameOrderAndItemDuplicates(out);
  for (const t of folded) {
    const eta = parseIsoDate(t.eta);
    const daysPast = eta && today ? today.days - eta.days : 0;
    t.late = Boolean(eta) && t.rank < 5 && daysPast >= 1 && daysPast <= LATE_PROMPT_DAYS;
  }

  return folded
    .map((item, idx) => ({ item, idx }))
    .sort((a, b) => {
      const ka = a.item.rank >= 5 ? 1 : 0;
      const kb = b.item.rank >= 5 ? 1 : 0;
      if (ka !== kb) return ka - kb;
      if (a.item.ts !== b.item.ts) return b.item.ts - a.item.ts;
      return a.idx - b.idx;
    })
    .map(({ item }) => item);
}

const REJECTED_ITEM_NAMES = new Set(['none', 'unknown', 'n/a', 'item', 'your order', 'order']);
const PLACE_SUFFIX_RE = /\b(?:street|road|lane|avenue|drive|close|way|place|square|court|gardens?|park|bridge|wharf|mill|hall|house|library|studio|theatre|theater|station|hill|steps|village|centre|center|building|office|depot|branch|locker)\b/i;

/**
 * Item-name guard (exact port of Trackers.checkedItemName):
 * kept only when 1..5 words, <= 60 chars, no newlines, not generic, not a place/context suffix,
 * and every word/number appears in the mail.
 */
export function checkedItemName(proposal, mailText) {
  if (typeof proposal !== 'string') return null;
  let name = proposal.trim();
  name = name.replace(/^["'“”‘’.`]+|["'“”‘’.`]+$/g, '').trim();
  if (!name || name.includes('\n') || name.length > 60) return null;
  const words = name.split(/\s+/).filter(Boolean);
  if (words.length < 1 || words.length > 5) return null;
  const lowered = fold(name);
  if (REJECTED_ITEM_NAMES.has(lowered) || isDepartmentName(name)) return null;

  const rawText = String(mailText || '');
  const hayFolded = fold(rawText);
  const hayWords = new Set(hayFolded.match(/[a-z0-9]+/g) || []);
  const hayInts = new Set((hayFolded.match(/\d+/g) || []).map((n) => n.replace(/^0+(?=\d)/, '')));

  for (const w of words) {
    const parts = fold(w).match(/[a-z0-9]+/g) || [];
    for (const part of parts) {
      if (!hayWords.has(part)) return null;
      if (/^\d+$/.test(part) && !hayInts.has(part.replace(/^0+(?=\d)/, ''))) return null;
    }
  }
  // Reject bare place/context names that only appear after "This concerns <name>" or a subject dash suffix.
  const escaped = escapeRe(lowered);
  const inContextOnly = new RegExp(`\\b(?:this concerns|concerns|location|address|venue|place)\\s*:?\\s*${escaped}\\b`, 'i').test(hayFolded);
  if (inContextOnly) {
    const withoutContext = hayFolded
      .replace(new RegExp(`^[^\\n]*?\\s+[-–—]\\s+${escaped}\\s*$`, 'im'), ' ')
      .replace(new RegExp(`\\b(?:this concerns|concerns|location|address|venue|place)\\s*:?\\s*${escaped}\\b`, 'gi'), ' ');
    if (!new RegExp(`\\b${escaped}\\b`, 'i').test(withoutContext)) return null;
  }
  if (PLACE_SUFFIX_RE.test(lowered) && new RegExp(`^[^\\n]*?\\s+[-–—]\\s+${escaped}\\s*$`, 'im').test(hayFolded)) {
    const withoutDash = hayFolded.replace(new RegExp(`[-–—]\\s+${escaped}\\b`, 'gi'), ' ');
    if (!new RegExp(`\\b${escaped}\\b`, 'i').test(withoutDash)) return null;
  }
  return name;
}

/**
 * Verify that an agent-reported tracking number actually appears in the mail text.
 */
export function checkedTrackingNumber(proposal, mailText) {
  if (typeof proposal !== 'string') return '';
  const cleaned = proposal.trim().replace(/^#+/, '').replace(/\s+/g, '');
  if (cleaned.length < 6 || cleaned.length > 35 || !/\d/.test(cleaned)) return '';
  const hay = String(mailText ?? '').replace(/[\s-]+/g, '').toLowerCase();
  const needle = cleaned.replace(/[\s-]+/g, '').toLowerCase();
  return hay.includes(needle) ? cleaned : '';
}

/**
 * Merge two trackers belonging to the same order. Furthest stage wins (Ordered < Shipped <
 * Out for delivery / Ready to collect / Needs a delivery choice < Delivered / Collected);
 * on equal rank, newest mail wins. Keeps all mail refs and best metadata from both.
 */
function mergeTwoTrackers(a, b) {
  const bWins = b.rank > a.rank || (b.rank === a.rank && (b.ts || 0) > (a.ts || 0));
  const winner = bWins ? b : a;
  const other = bWins ? a : b;
  const merged = {
    ...winner,
    refs: mergeRefs(a, b),
    msgIds: [...new Set([...(a.msgIds || [a.msgId]), ...(b.msgIds || [b.msgId])].filter(Boolean))],
    thread: [...new Set([...(a.thread || []), ...(b.thread || [])].filter(Boolean))],
    ts: Math.max(a.ts || 0, b.ts || 0),
    stageTimes: { ...(other.stageTimes || {}), ...(winner.stageTimes || {}) },
  };
  // Keep deterministic key: prefer the entry with an order number so marks stay stable across intake orders.
  if (a.order && !winner.order) merged.key = a.key;
  else if (b.order && !winner.order) merged.key = b.key;
  else merged.key = a.key;

  if (!merged.order && other.order) merged.order = other.order;
  if (!merged.trackingNumber && other.trackingNumber) merged.trackingNumber = other.trackingNumber;
  if (!merged.subject && other.subject) merged.subject = other.subject;
  const aItem = (a.item || '').trim();
  const bItem = (b.item || '').trim();
  if (aItem && bItem) merged.item = aItem.length >= bItem.length ? aItem : bItem;
  else merged.item = aItem || bItem || null;

  const winnerIsCarrier = Boolean(detectCarrier(winner.merchant, '', '')) && !detectCarrier(other.merchant, '', '');
  if (winnerIsCarrier && other.merchant) {
    if (!merged.carrier && !sameName(other.merchant, winner.merchant)) merged.carrier = winner.merchant;
    merged.merchant = other.merchant;
  } else if (!merged.merchant && other.merchant) {
    merged.merchant = other.merchant;
  }
  const otherCarrier = other.carrier || (detectCarrier(other.merchant, '', '') ? other.merchant : '');
  if (!merged.carrier && otherCarrier && !sameName(merged.merchant, otherCarrier)) merged.carrier = otherCarrier;

  if (!merged.trackURL && other.trackURL) merged.trackURL = other.trackURL;
  if (merged.rank >= 5) {
    merged.eta = '';
    merged.late = false;
  } else if (!merged.eta && other.eta) {
    merged.eta = other.eta;
  }
  if (!merged.deliveryWindow && other.deliveryWindow) merged.deliveryWindow = other.deliveryWindow;
  if (!merged.pickupCode && other.pickupCode) merged.pickupCode = other.pickupCode;
  if (a.check === null || b.check === null) merged.check = null;
  merged.weak = Boolean(a.weak && b.weak);
  if (!merged.sender && other.sender) merged.sender = other.sender;
  return merged;
}

function sameThread(a, b) {
  if (!Array.isArray(a?.thread) || !a.thread.length || !Array.isArray(b?.thread) || !b.thread.length) return false;
  if (a.sourceId && b.sourceId && a.sourceId !== b.sourceId) return false;
  const setA = new Set(a.thread);
  return b.thread.some((id) => setA.has(id));
}

function sameSubjectStem(a, b) {
  const sa = subjectKey(String(a?.subject || '').replace(DIGIT_RUN_RE, ''));
  const sb = subjectKey(String(b?.subject || '').replace(DIGIT_RUN_RE, ''));
  return Boolean(sa && sb && sa === sb);
}

/**
 * One order, one line (Rule 1): merge trackers with the same normalised tracking number, the same
 * order number, the same conversation thread, or the same shop + same item/subject stem within 30 days.
 * Furthest stage wins regardless of mail intake order.
 */
export function foldSameOrderAndItemDuplicates(list) {
  const result = list.map((t) => ({
    ...t,
    refs: refsOf(t),
    msgIds: Array.isArray(t.msgIds) && t.msgIds.length ? [...t.msgIds] : [t.msgId],
    thread: Array.isArray(t.thread) ? [...t.thread] : [],
    stageTimes: t.stageTimes ? { ...t.stageTimes } : null,
  }));
  const absorbed = new Set();

  for (let i = 0; i < result.length; i += 1) {
    if (absorbed.has(i)) continue;
    let cur = result[i];
    let mergedAny = true;
    while (mergedAny) {
      mergedAny = false;
      const curTn = cur.trackingNumber ? normalizeTrackingNumber(cur.trackingNumber) : '';
      const curOrd = normaliseOrderRef(cur.order);
      for (let j = i + 1; j < result.length; j += 1) {
        if (absorbed.has(j)) continue;
        const other = result[j];
        if (other.kind !== cur.kind) continue;

        const otherTn = other.trackingNumber ? normalizeTrackingNumber(other.trackingNumber) : '';
        const otherOrd = normaliseOrderRef(other.order);

        const sameTracking = Boolean(curTn.length >= 6 && otherTn.length >= 6 && curTn === otherTn);
        const sameOrder = Boolean(curOrd && otherOrd && curOrd === otherOrd && (sameShop(cur, other) || Boolean(cur.carrier || other.carrier) || (curOrd.length >= 6 && /\d/.test(curOrd))));
        const conflictingOrders = Boolean(curOrd && otherOrd && curOrd !== otherOrd);
        const conflictingTracking = Boolean(curTn.length >= 6 && otherTn.length >= 6 && curTn !== otherTn);
        const conflictingItems = Boolean((cur.item || '').trim() && (other.item || '').trim() && !sameItemMatch(cur, other));
        const sharedThread = !conflictingOrders && !conflictingTracking && sameThread(cur, other);
        const sameShopItem = !conflictingOrders && !conflictingTracking
          && sameShop(cur, other)
          && sameItemMatch(cur, other)
          && Math.abs((cur.ts || 0) - (other.ts || 0)) <= SAME_SHOP_ITEM_FOLD_SEC;
        const sameShopSubject = !conflictingOrders && !conflictingTracking && !conflictingItems
          && sameShop(cur, other)
          && sameSubjectStem(cur, other)
          && Math.abs((cur.ts || 0) - (other.ts || 0)) <= SAME_MERCHANT_FOLD_SEC;

        if (!sameTracking && !sameOrder && !sharedThread && !sameShopItem && !sameShopSubject) continue;
        cur = mergeTwoTrackers(cur, other);
        result[i] = cur;
        absorbed.add(j);
        mergedAny = true;
      }
    }
  }

  return result.filter((_, idx) => !absorbed.has(idx));
}

/**
 * Fold delivery trackers that share the same normalised tracking number into one parcel.
 */
export function foldSameTrackingNumberDuplicates(list) {
  return foldSameOrderAndItemDuplicates(list);
}

/**
 * Fold a generic merchant-only delivery update into the single open delivery from the same
 * merchant within 10 days that has a product name (Mac commit 1d379674).
 */
export function foldSameMerchantDuplicates(list) {
  const result = list.map((t) => ({ ...t, refs: refsOf(t), stageTimes: t.stageTimes ? { ...t.stageTimes } : null }));
  const absorbed = new Set();

  for (let i = 0; i < result.length; i += 1) {
    if (absorbed.has(i)) continue;
    const t = result[i];
    if (t.kind !== 'delivery' || !t.merchant) continue;
    const hasItem = Boolean((t.item || '').trim());
    if (hasItem) continue;
    const tOrd = normaliseOrderRef(t.order);
    const matches = [];
    for (let j = 0; j < result.length; j += 1) {
      if (j === i || absorbed.has(j)) continue;
      const other = result[j];
      if (other.kind !== 'delivery' || !other.merchant) continue;
      if (!sameShop(t, other)) continue;
      if (!(other.item || '').trim()) continue;
      if (Math.abs(t.ts - other.ts) > SAME_MERCHANT_FOLD_SEC) continue;
      // An active update arriving well after a Delivered mail is a newer order, not an earlier stage of the delivered one.
      if (other.rank >= 5 && t.rank < 5 && t.ts > other.ts + 3600) continue;
      const oOrd = normaliseOrderRef(other.order);
      if (tOrd && oOrd && tOrd !== oOrd) continue;
      matches.push(j);
    }
    if (matches.length === 1) {
      const target = matches[0];
      const orig = result[target];
      const merged = { ...orig, refs: refsOf(orig), stageTimes: orig.stageTimes ? { ...orig.stageTimes } : null };
      merged.msgIds = [...new Set([...(orig.msgIds || [orig.msgId]), ...(t.msgIds || [t.msgId])])];
      if (t.rank > merged.rank) {
        merged.rank = t.rank;
        merged.status = t.status;
        merged.ts = Math.max(merged.ts, t.ts);
        merged.msgId = t.msgId;
        merged.sourceId = t.sourceId || merged.sourceId;
      }
      merged.refs = mergeRefs(merged, t);
      merged.weak = Boolean(orig.weak && t.weak);
      if (!merged.order && t.order) merged.order = t.order;
      if (!merged.trackingNumber && t.trackingNumber) merged.trackingNumber = t.trackingNumber;
      if (!merged.carrier && t.carrier && !sameName(merged.merchant, t.carrier)) merged.carrier = t.carrier;
      if (!merged.eta || (t.rank > orig.rank && t.eta)) merged.eta = t.eta;
      if (!merged.trackURL && t.trackURL) merged.trackURL = t.trackURL;
      if (!merged.deliveryWindow && t.deliveryWindow) merged.deliveryWindow = t.deliveryWindow;
      if (!merged.pickupCode && t.pickupCode) merged.pickupCode = t.pickupCode;
      if (t.stageTimes) {
        merged.stageTimes = { ...t.stageTimes, ...(merged.stageTimes || {}) };
      }
      result[target] = merged;
      absorbed.add(i);
    }
  }

  return foldSameTrackingNumberDuplicates(result.filter((_, idx) => !absorbed.has(idx)));
}

// ---- TrackingModel & BriefDayRows pure presentation helpers -------------------------------------

export function isTrackerExpired(tracker, mark, nowSec) {
  if (mark?.state === 'received') return nowSec - mark.at > DELIVERED_KEEP_SEC;
  if (tracker.rank >= 5) return nowSec - (tracker.stageTimes?.[5] ?? tracker.ts) > DELIVERED_KEEP_SEC;
  return nowSec - tracker.ts > STALE_AFTER_SEC;
}

/**
 * Rule 3 ageing (without asking the model again):
 * Treated as Probably delivered when (a) stated delivery date or window is more than 2 days in the past,
 * or (b) it has no stated date and the last mail about it is more than 10 days old.
 * Suppressed when the person pressed "Not arrived?".
 */
export function isProbablyDelivered(t, mark, nowSec, todayDate) {
  if (!t || t.kind === 'return' || t.rank >= 5) return false;
  if (mark?.state === 'not_arrived' || mark?.state === 'received') return false;
  const eta = parseIsoDate(t.eta);
  if (eta && todayDate) {
    return todayDate.days - eta.days > LATE_PROMPT_DAYS;
  }
  return (nowSec - (t.ts || 0)) > QUIET_PROBABLY_DELIVERED_SEC;
}

export function groupOfTracker(t, received, todayDate, unclear = false, probablyDelivered = false) {
  if (t.kind === 'return') return 'returns';
  if (received || t.rank >= 5 || probablyDelivered) return 'delivered';
  if (unclear) return 'onTheWay';
  if (t.rank === 4 || t.late === true) return 'arriving';
  const eta = parseIsoDate(t.eta);
  if (eta && todayDate) {
    const diff = eta.days - todayDate.days;
    if (diff === 0) return 'arriving';
  }
  return 'onTheWay';
}

export function sortCards(cards, group) {
  const indexed = cards.map((card, idx) => ({ card, idx }));
  if (group === 'arriving' || group === 'onTheWay') {
    indexed.sort((a, b) => {
      if (Boolean(a.card.needsCheck) !== Boolean(b.card.needsCheck)) return a.card.needsCheck ? 1 : -1;
      if (a.card.late !== b.card.late) return a.card.late ? -1 : 1;
      const ea = a.card.tracker.eta || '9999';
      const eb = b.card.tracker.eta || '9999';
      if (ea !== eb) return ea < eb ? -1 : 1;
      if (a.card.tracker.ts !== b.card.tracker.ts) return b.card.tracker.ts - a.card.tracker.ts;
      return a.idx - b.idx;
    });
  } else {
    indexed.sort((a, b) => (b.card.tracker.ts - a.card.tracker.ts) || (a.idx - b.idx));
  }
  return indexed.map(({ card }) => card);
}

/** An item name with no letter or digit, such as `{}` from a muddled answer, names nothing (Test 7: "F {}"). */
const namesItem = (item) => typeof item === 'string' && /[\p{L}\p{N}]/u.test(item);

export function trackerTitle(t) {
  if (namesItem(t.item) && !isDepartmentName(t.item)) return t.item.trim();
  return cleanShopName(t.merchant, t.sender ? `x@${t.sender}` : '');
}

export function cardSubtitle(card) {
  const t = card.tracker;
  if (card.probablyDelivered) {
    const who = [namesItem(t.item) ? t.merchant : '', t.carrier].filter((part, i, arr) => part && arr.indexOf(part) === i);
    return [...(who.length ? who : [t.merchant].filter(Boolean)), 'Probably delivered'].join(' · ');
  }
  const parts = [];
  if (namesItem(t.item)) parts.push(t.merchant);
  if (t.carrier) parts.push(t.carrier);
  if (parts.length) return parts.join(' · ');
  if (t.kind === 'return') return t.rank >= 5 ? 'Refund' : 'Return';
  return card.received ? 'Marked delivered' : t.status;
}

export function cardInitial(card) {
  const m = /[\p{L}\p{N}]/u.exec(card.tracker.merchant || '');
  return m ? m[0].toUpperCase() : '•';
}

export function cardHelp(card) {
  const order = card.tracker.order ? `Order ${card.tracker.order} · ` : '';
  return `${order}Opens the mail (↩)`;
}

/**
 * "Arrives today", "Arrives tomorrow", "Arrives Fri 4 Dec", "Was due Mon", "Was due 20 Nov", or null.
 * Port of TrackingModel.etaPhrase with Comms final wording.
 */
export function etaPhrase(card, nowSec, timeZone = 'UTC') {
  const t = card.tracker;
  if (card.delivered || t.kind !== 'delivery') return null;
  const eta = parseIsoDate(t.eta);
  if (!eta) return null;
  const today = dateFromTimestamp(nowSec, timeZone);
  if (!today) return null;
  const diff = eta.days - today.days;
  if (diff < 0 || t.late === true) {
    return `Was due ${formatCivilDate(eta, diff >= -6 ? 'EEE' : 'd MMM')}`;
  }
  if (diff === 0) return 'Arrives today';
  if (diff === 1) return 'Arrives tomorrow';
  return `Arrives ${formatCivilDate(eta, 'EEE d MMM')}`;
}

/** The timeline's four stages, each with its date when a mail showed it. */
export function stagesOf(card, timeZone = 'UTC') {
  const t = card.tracker;
  const names = [
    [2, 'Ordered'],
    [3, 'Shipped'],
    [4, t.status === 'Ready to collect' ? 'Ready to collect' : 'Out for delivery'],
    [5, 'Delivered'],
  ];
  return names.map(([rank, name]) => {
    const reached = card.stage >= rank;
    let help = name;
    const stageTs = t.stageTimes?.[rank];
    if (stageTs) {
      help += ` · ${formatCivilDate(dateFromTimestamp(stageTs, timeZone), 'EEE d MMM')}`;
    } else if (rank === 5 && card.received && card.receivedAt) {
      help += ` · ${formatCivilDate(dateFromTimestamp(card.receivedAt, timeZone), 'EEE d MMM')}`;
    } else if (!reached) {
      help += ' · not yet';
    }
    return { rank, name, reached, help };
  });
}

export function tabLabelOf(cards) {
  const arriving = cards.filter((c) => c.group === 'arriving').length;
  if (arriving > 0) return `${arriving} arriving`;
  const onTheWay = cards.filter((c) => c.group === 'onTheWay').length;
  if (onTheWay > 0) return `${onTheWay} on the way`;
  const returns = cards.filter((c) => c.group === 'returns').length;
  if (returns > 0) return returns === 1 ? '1 return' : `${returns} returns`;
  return cards.length ? 'Tracking' : null;
}

/**
 * Brief-on-the-day classification (Mac commit 35957f56 + f20719ae):
 * Returns 'late' | 'collect' | 'today' | 'tomorrow' | null.
 * Parcels whose expected date is > 7 days in the past drop out of the Brief.
 */
export function briefDayOf(card, nowSec, timeZone = 'UTC') {
  const t = card.tracker;
  if (card.delivered || t.kind === 'return' || card.needsCheck) return null;
  const today = dateFromTimestamp(nowSec, timeZone);
  if (!today) return null;
  const eta = parseIsoDate(t.eta);
  if (eta && today.days - eta.days > BRIEF_LATE_CUTOFF_DAYS) return null;
  if (card.late) return 'late';
  if (t.rank === 4) return t.status === 'Ready to collect' ? 'collect' : 'today';
  if (!eta) return null;
  const diff = eta.days - today.days;
  if (diff === 0) return 'today';
  if (diff === 1) return 'tomorrow';
  return null;
}

/** Build the full grouped card view from resolved trackers + local marks. */
export function buildTrackingView(rawTrackers, marks, { nowSec, timeZone = 'UTC', hasAi = false, askingKeys = new Set(), askedKeys = new Set() }) {
  const taughtNotDelivery = new Set();
  for (const [k, v] of Object.entries(marks)) {
    if (k.startsWith('sender|') && v?.state === 'not_delivery') {
      taughtNotDelivery.add(k.slice(7));
    }
  }
  const verdictOf = (key) => marks[`model|${key}`]?.state || null;
  const cachedNameOf = (key) => {
    const rename = marks[`rename|${key}`]?.state;
    if (typeof rename === 'string' && rename.trim()) return rename.trim();
    const cached = marks[`name|${key}`]?.state;
    return typeof cached === 'string' && cached.trim() ? cached.trim() : null;
  };

  const today = dateFromTimestamp(nowSec, timeZone);
  const closedMailIds = new Set();
  const recordClosed = (t) => {
    if (t.msgId) closedMailIds.add(t.msgId);
    if (Array.isArray(t.msgIds)) {
      for (const id of t.msgIds) if (id) closedMailIds.add(id);
    }
  };

  // Enrich cached names and fold same-order/same-item trackers before expiry so a Delivered mail closes its order.
  const enriched = rawTrackers.map((t0) => {
    const t = { ...t0 };
    const customOrCached = cachedNameOf(t.key);
    if (marks[`rename|${t.key}`]?.state) {
      t.item = customOrCached;
    } else if (!t.item && customOrCached) {
      t.item = customOrCached;
    }
    return t;
  });

  const mergedRaw = foldSameOrderAndItemDuplicates(
    enriched.filter((t) => !(t.sender && taughtNotDelivery.has(t.sender))),
  );
  const preExpiry = [];
  for (const t of mergedRaw) {
    if (marks[t.key]?.state === 'hidden') {
      recordClosed(t);
      continue;
    }
    if (t.check !== null && t.check !== undefined) {
      if (verdictOf(t.key) !== 'parcel') continue;
      t.check = null;
    }
    preExpiry.push(t);
  }

  // Fold generic same-shop updates BEFORE expiry so an expired Delivered order still absorbs its earlier order mail into closedMailIds.
  const foldedAll = foldSameMerchantDuplicates(preExpiry);
  const folded = [];
  for (const t of foldedAll) {
    // No order evidence: a newsletter or advert, unless the person confirmed or renamed it.
    if (t.weak && !marks[t.key]?.state && !marks[`rename|${t.key}`]?.state) continue;
    if (isTrackerExpired(t, marks[t.key], nowSec)) {
      recordClosed(t);
      continue;
    }
    const eta = parseIsoDate(t.eta);
    const daysPast = eta && today ? today.days - eta.days : 0;
    t.late = Boolean(eta) && t.rank < 5 && daysPast >= 1 && daysPast <= LATE_PROMPT_DAYS;
    folded.push(t);
  }
  const cards = folded.map((t) => {
    const mark = marks[t.key];
    const received = mark?.state === 'received';
    const probablyDelivered = !received && t.rank < 5 && isProbablyDelivered(t, mark, nowSec, today);
    const delivered = received || t.rank >= 5 || probablyDelivered;
    const unclear = !delivered && needsCheck(t, nowSec, today?.iso || '');
    const eta = parseIsoDate(t.eta);
    const daysPast = eta && today ? today.days - eta.days : 0;
    const late = !delivered && !unclear && Boolean(eta) && daysPast >= 1 && daysPast <= LATE_PROMPT_DAYS;
    const group = groupOfTracker(t, received, today, unclear, probablyDelivered);
    const card = {
      id: t.key,
      tracker: t,
      group,
      received,
      receivedAt: received ? mark.at : null,
      probablyDelivered,
      delivered,
      late,
      needsCheck: unclear,
      stage: delivered ? 5 : Math.max(2, t.rank),
      title: trackerTitle(t),
      subtitle: '',
      initial: '',
      etaPhrase: null,
      stages: [],
      help: '',
      briefDay: null,
      trackedUrl: Boolean(t.trackURL && looksTrackedUrl(t.trackURL)),
    };
    card.subtitle = cardSubtitle(card);
    card.initial = cardInitial(card);
    card.etaPhrase = etaPhrase(card, nowSec, timeZone);
    card.stages = stagesOf(card, timeZone);
    card.help = cardHelp(card);
    card.briefDay = briefDayOf(card, nowSec, timeZone);
    return card;
  });

  const groups = [];
  for (const g of TRACKING_GROUPS) {
    const list = sortCards(cards.filter((c) => c.group === g), g);
    if (list.length) groups.push({ group: g, cards: list });
  }

  const checking = hasAi
    ? rawTrackers.filter((t) =>
        !t.weak
        && t.check != null
        && verdictOf(t.key) == null
        && !(t.sender && taughtNotDelivery.has(t.sender))
        && marks[t.key]?.state !== 'hidden'
        && (askingKeys.has(t.key) || !askedKeys.has(t.key))).length
    : 0;

  // Deliveries due today for the Brief: due today, out for delivery / ready to collect, or late (<= 2d).
  const BRIEF_ORDER = { late: 0, collect: 1, today: 2 };
  const dueToday = cards
    .filter((c) => c.briefDay === 'today' || c.briefDay === 'collect' || c.briefDay === 'late')
    .sort((a, b) => (BRIEF_ORDER[a.briefDay] - BRIEF_ORDER[b.briefDay]) || ((a.tracker.eta || '9999').localeCompare(b.tracker.eta || '9999')) || (b.tracker.ts - a.tracker.ts));

  return {
    groups,
    cards: groups.flatMap((g) => g.cards),
    closedMailIds: [...closedMailIds],
    dueToday,
    checking,
    tabLabel: tabLabelOf(cards),
    counts: {
      total: cards.length,
      arriving: cards.filter((c) => c.group === 'arriving').length,
      onTheWay: cards.filter((c) => c.group === 'onTheWay').length,
      delivered: cards.filter((c) => c.group === 'delivered').length,
      returns: cards.filter((c) => c.group === 'returns').length,
      dueToday: dueToday.length,
    },
  };
}
