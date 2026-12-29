/**
 * Decision 6: routes orders, bookings, confirmations and receipts out of Mail Priority into the Tracking panel
 * (Today, On the way, Bookings, Receipts, Returns, Delivered) without deleting, archiving or hiding any mail.
 *
 * Hard rules enforced here:
 * - Any mail needing a reply or an action from the person ALWAYS stays in Mail Priority, even if its kind is
 *   "booking" or "confirmation".
 * - Sign-in codes and security notices ("New sign-in to your account") are never records and stay out of Tracking.
 * - Private mail has no model `kind`: only local detection (local parcel cards, `bookingFacts`, local receipt)
 *   applies, and anything local detection cannot classify stays in the list.
 * - No additional model calls; everything is derived synchronously from data already in browser state.
 */
import { civil, longDay } from '../calendar/days.js';
import { mailImportance, sourceMailAction, sourceQuestion } from '../../shared/importance.js';
import { deliverySteps } from './deliverySteps.js';
import { bookingFacts, collectionFacts, parcelFacts } from './designFacts.js';
import { isNoReply, mailKind, receiptAmount, recordSubjectStem } from './kinds.js';

const DAY_MS = 86_400_000;
const BOOKING_WINDOW_MS = 21 * DAY_MS;

const SECURITY_RE = /\b(?:new sign[- ]?in|sign[- ]?in (?:code|alert|detected|attempt)|security alert|password (?:reset|changed)|two[- ]factor|2fa|verification code|one[- ]time (?:code|passcode|password)|unauthori[sz]ed (?:access|sign[- ]?in)|suspicious (?:activity|login)|login attempt)\b/i;
const WELCOME_ACCOUNT_RE = /\b(?:welcome\s+(?:to\b|aboard|home|back)|your\s+(?:new\s+)?account\s+(?:is\s+ready|has\s+been\s+created|was\s+created|is\s+set\s+up|is\s+active)|thank(?:s| you)\s+for\s+(?:creating\s+(?:an?|your)\s+account|signing\s+up|registering|joining)|(?:verify|confirm|activate)\s+your\s+(?:email|e-mail|account)|complete\s+your\s+registration|get\s+started\s+with\s+your\s+(?:new\s+)?account|account\s+(?:created|activated|confirmed|welcome|registration)|bienvenue\s+(?:chez|sur|dans|à)|votre\s+compte\s+a\s+[eé]t[eé]\s+cr[eé][eé]|willkommen\s+(?:bei|im|in)|ihr\s+konto\s+wurde\s+erstellt|bienvenido\s+a|benvenuto\s+(?:in|su|a))\b/i;
const CUSTOMER_SERVICE_SENDER_RE = /\b(?:customer\s+(?:service|services|care|support|experience|relations|success|help)|client\s+(?:service|services|care|support)|support\s+team|help\s*desk|service\s+clients?|relations?\s+clients?|kundenservice|kundendienst|atenci[oó]n\s+al\s+cliente|servizio\s+clienti)\b/i;
const CUSTOMER_SERVICE_LOCAL_RE = /^(?:support|help|helpdesk|care|customercare|customer[-_.]?service|customer[-_.]?support|client[-_.]?care|service[-_.]?client|kundenservice|contact|feedback|complaints?|tickets?|cases?|enquir(?:y|ies)|inquir(?:y|ies))(?:[+._-][a-z0-9._-]+)?$/i;
const CUSTOMER_SERVICE_TEXT_RE = /\b(?:(?:support|helpdesk|service)\s+(?:ticket|request|case)|(?:ticket|case|incident|enquiry|inquiry)\s*(?:number|no\.?|id|#|:)\s*[:#]?\s*[a-z0-9-]{3,}|we(?:'ve| have)?\s+received\s+your\s+(?:message|enquiry|inquiry|request|email|question)|thank(?:s| you)\s+for\s+(?:contacting|reaching\s+out|writing\s+to|getting\s+in\s+touch|your\s+(?:message|enquiry|inquiry|patience))|how\s+(?:did\s+we\s+do|was\s+your\s+(?:experience|support))|rate\s+(?:our|your)\s+(?:service|support|experience)|(?:our|the)\s+(?:customer\s+(?:service|care|support)|support)\s+team\s+will|following\s+up\s+on\s+your\s+(?:message|enquiry|inquiry|request|case|ticket)|merci\s+(?:de\s+nous\s+avoir\s+contact[eé]|pour\s+votre\s+message)|votre\s+(?:demande|ticket)\s+(?:n[°o]|#)|vielen\s+dank\s+f[uü]r\s+ihre\s+(?:nachricht|anfrage)|ihre\s+anfrage\s+(?:nr\.?|#))\b/i;
const NON_PARCEL_PAYMENT_RE = /\b(?:school\s+(?:payment|payments|fee|fees|lunch|lunches|dinner|dinners|canteen|trip|trips|club|clubs|milk|transport|bus|tuition|after[- ]?school|breakfast|wraparound|fund)|tuition(?:\s+fees?)?|canteen\s+(?:payment|balance|top[- ]?up|account)|lunch\s+(?:money|payment|balance|account)|parentpay|scopay|schoolmoney|schoolgrid|arbor\s*pay|wisepay|pta\s+(?:payment|contribution|fund|dues)|term\s+fees?|enrol+ment\s+fee|registration\s+fee|membership\s+(?:fee|dues|payment|renewal)|annual\s+dues|charitable\s+donation|donation\s+receipt|council\s+tax|property\s+tax|tax\s+(?:payment|bill)|rent\s+payment|mortgage\s+payment|utility\s+bill|electricity\s+bill|gas\s+bill|water\s+bill|insurance\s+(?:premium|policy|payment)|frais\s+de\s+scolarit[eé]|cantine\s+scolaire|schulgeld|mensa)\b/i;
const SOFTWARE_DELIVERY_NOISE_RE = /\b(?:(?:continuous|content|feature|webhook|message|email|e-mail|push|software|app|sdk|api|code|data|package)\s+delivery|delivered\s+to\s+(?:(?:external|internal|beta|your)\s+)?(?:testers?|users?|devices?|production|staging|review|app\s+review|your\s+inbox|clients?)|on\s+(?:its|the)\s+way\s+to\s+(?:app\s+)?(?:review|production|staging|testers?)|ship(?:ped|ping)?\s+(?:faster|sooner|today|weekly|daily|code|features?|sdks?|apps?|updates?|software|builds?|releases?|versions?|fixes?|to\s+(?:production|testers?|users?|app\s+store|play\s+store))|(?:api|endpoint|transaction|sort|execution|processing)\s+order(?:\s+status)?|order\s+status\s+endpoint)\b/gi;
const DEVELOPER_SENDER_RE = /\b(?:developer\s+(?:program(?:me)?|console|portal|relations|news(?:letter)?|digest|account|center|centre|updates?|support|team|network|community)|app\s+store\s+connect|google\s+play\s+console|play\s+console|testflight|cloud\s+console|api\s+platform)\b/i;
const DEVELOPER_LOCAL_RE = /^(?:developer|developers|devrel|devnews|dev[-_.]?program|dev[-_.]?console|appstoreconnect|playconsole|testflight|api[-_.]?(?:status|updates?|notices?|alerts?))(?:[+._-][a-z0-9._-]+)?$/i;
const DEVELOPER_SUBDOMAIN_RE = /(?:^|\.)(?:developer|developers|dev|appstoreconnect|playconsole|console)\./i;
const SOFTWARE_RELEASE_RE = /\b(?:developer\s+(?:program(?:me)?|console|portal|newsletter|digest|account|preview|release|beta)|app\s+store\s+connect|play\s+console|testflight|app\s+review|waiting\s+for\s+review|on\s+(?:its|the)\s+way\s+to\s+(?:app\s+)?review|delivered\s+to\s+(?:(?:external|internal|beta)\s+)?testers?|external\s+testers?|internal\s+testers?|beta\s+testers?|staged\s+rollout|production\s+rollout|feature\s+rollout|continuous\s+delivery|feature\s+delivery|webhook\s+delivery|software\s+(?:release|rollout|delivery|deployment)|api\s+(?:v\d+|version|release|rollout|migration|deprecation|endpoint|webhook|usage)|sdk\s+\d+(?:\.\d+)*|app\s+(?:update|release|build|submission)\s+[\dv.()]+|build\s+[\w.()-]+\s+(?:has\s+been|is)\s+(?:delivered|uploaded|processed|approved|ready))\b/i;
const SOFTWARE_TOPIC_RE = /\b(?:sdk|api|release|rollout|build|deploy(?:ment)?|app\s+update|console|beta|tester|webhook|endpoint)\b/i;
const CLOUD_INVOICE_RE = /\b(?:cloud\s+(?:billing|invoice|statement|compute|storage|services?|platform|usage|credits?|console|hosting)|aws\b|amazon\s+web\s+services|google\s+cloud|azure\b|api\s+(?:usage|billing|credits?|calls?|tokens?)|compute\s+(?:usage|hours?|instances?)|server\s+hosting|web\s+hosting|saas\s+(?:invoice|subscription|billing)|managed\s+(?:database|hosting|cluster))\b/i;
const CARRIER_NAME_RE = /\b(?:royal\s+mail|parcelforce|dhl|ups|fedex|evri|dpd|yodel|inpost|swiss\s+post|la\s+poste|colissimo|chronopost|correos|seur|gls|tnt|usps|postnl|bpost|mondial\s+relay|poste\s+italiane|an\s+post|postnord|australia\s+post|canada\s+post|purolator|aramex|relais\s+colis|budbee|instabox|brt|mrw|ctt)\b/i;
const INVOICE_WORD_RE = /\b(?:invoices?|factur|rechnung|fattur|statements?\b|relev[ée]|billing|usage\s+statement|payment\s+due)\b/i;
const DEPARTMENT_WORDS = '(?:customer\\s+(?:service|services|care|support|experience|relations|success|help)|client\\s+(?:service|services|care|support)|support(?:\\s+team)?|help\\s*desk|service\\s+clients?|relations?\\s+clients?|kundenservice|kundendienst|atenci[oó]n\\s+al\\s+cliente|servizio\\s+clienti|orders?(?:\\s+(?:team|department|desk|updates?))?|shipping(?:\\s+(?:team|department|updates?))?|delivery(?:\\s+(?:team|department|updates?))?|dispatch(?:\\s+(?:team|department))?|fulfil+ment|returns?(?:\\s+(?:team|department))?|billing(?:\\s+(?:team|department))?|accounts?(?:\\s+(?:team|department))?|sales(?:\\s+(?:team|department))?|no[-\\s]?reply|do[-\\s]?not[-\\s]?reply|notifications?|alerts?|info|contact|team|online\\s+shop|webshop|e-?shop|shop|store|boutique)';
const DEPARTMENT_ONLY_RE = new RegExp(`^${DEPARTMENT_WORDS}$`, 'i');
const DEPARTMENT_PREFIX_RE = new RegExp(`^${DEPARTMENT_WORDS}\\s*(?:[-–—:|@·]|from|at|by|de|von|di)\\s+`, 'i');
const DEPARTMENT_SUFFIX_RE = new RegExp(`(?:\\s*[-–—:|·]\\s*|\\s+)${DEPARTMENT_WORDS}$`, 'i');
const SHIPMENT_EVIDENCE_RE = /\b(?:shipped|dispatched|out for delivery|arriving today|ready (?:for|to) (?:collect|pick)|available for (?:collection|pickup)|in transit|on its way|on the way|has been delivered|was delivered|needs?\s+a\s+delivery\s+choice)\b/i;
const BOOKING_TITLE_RE = /\b(?:booking|reservation|appointment|check-?up|ticket|tickets|flight|hotel|ferry|train|check-?in|table (?:is booked|for)|swimming|concert|theatre|theater|cinema|boarding pass)\b/i;
const ORDER_TITLE_RE = /\b(?:order|parcel|package|delivery|dispatch(?:ed)?|shipped|shipment|tracking|courier|out for delivery|ready (?:to|for) collect)\b/i;
const PASSIVE_RECORD_RE = /\b(?:no (?:further )?action (?:is )?(?:needed|required)|you do not need to reply|no need to reply|paid in full|(?:will|to) be (?:automatically )?(?:debited|charged|collected)|direct debit is set|do not pay)\b/i;
const ACTION_NEEDED_RE = /\b(?:needs?\s+a\s+delivery\s+choice|(?:please|kindly)\s+(?:pick|choose|select|schedule|reschedule|confirm|reply|respond|rsvp|pay|settle|let us know)|confirm\s+your\s+(?:appointment|booking|reservation|check-?up|attendance|order)|someone\s+must\s+be\s+home|must\s+be\s+(?:home|in|present)\s+to\s+sign|signature\s+(?:is\s+)?required|(?:collect|pick up)\s+(?:it|your\s+(?:parcel|package|shipment))?\s*(?:by|before|within)\b|\bor\s+it\s+(?:goes|will\s+be\s+sent)\s+back\b|(?:payment|balance|invoice)\s+(?:is\s+)?(?:overdue|due\s+(?:by|on|before|today|tomorrow|within))|action\s+(?:required|needed))\b/i;
const DUE_TODAY_ORDER_RE = /\b(?:out for delivery|arriving today|due today|delivery today|needs?\s+a\s+delivery\s+choice|did\s+not\s+fit\s+in\s+the\s+(?:box|letterbox|mailbox)|pick\s+a\s+new\s+delivery|someone\s+must\s+be\s+home|ready\s+(?:to|for)\s+collect|awaiting\s+collection)\b/i;
const DELIVERY_CHOICE_RE = /\b(?:needs?\s+a\s+delivery\s+choice|did\s+not\s+fit\s+in\s+the\s+(?:box|letterbox|mailbox|locker)|(?:pick|choose|select|arrange|schedule)\s+a\s+new\s+delivery\s+(?:date|day|time|slot)|missed\s+delivery|delivery\s+attempt(?:ed)?\s+failed|unable\s+to\s+deliver|could\s+not\s+(?:be\s+)?deliver(?:ed)?|redelivery\s+(?:needed|required)|choose\s+(?:a\s+)?delivery\s+(?:option|choice))\b/i;
const SERVICE_LOCAL_RE = /^(?:orders?|deliver(?:y|ies)|dispatch|shipping|tracking|parcels?|courier|receipts?|billing|invoices?|payments?|bookings?|reservations?|appointments?|tables?|tickets?|confirmations?|shop|store|sales|support|help|care|desk|info|hello|contact|office|reception|clinic|practice|studio|team|admin|service|services|accounts?|alerts?|notifications?|notify|mail|mailer|post|system|auto[-_.]?confirm|ship[-_.]?confirm|order[-_.]?update|book|reserve|check[-_.]?in|boxoffice|concierge|returns?|refunds?)(?:[+._-][a-z0-9._-]+)?$/i;
const HARD_RECORD_REF_RE = /\b(?:booking|reservation|order|tracking)\s+(?:(?:reference\b|ref\b\.?|number\b|no\b\.?|id\b|#)\s*[:#]?\s*)?([a-z0-9][a-z0-9-]{2,})\b/gi;
const ORDER_REF_RE = /(?:order|commande|pedido|bestellung|ordine)\s*(?:number|no\.?|n[°o]|ref(?:erence)?\.?|id\b|#|:)?\s*[:#]?\s*([A-Z0-9][A-Z0-9-]{3,24})/gi;
const SHARED_PARENT_DOMAINS = new Set([
  'example.com', 'example.org', 'example.net',
  'shopify.com', 'myshopify.com', 'bigcartel.com', 'squarespace.com', 'wix.com',
  'sendgrid.net', 'mailchimp.com',
]);
const TRACKING_REF_RES = [
  /\b(1Z[0-9A-Z]{16})\b/,
  /\b([A-Z]{2}\d{9}[A-Z]{2})\b/,
  /\b(JJD\d{10,20})\b/,
  /(?:tracking (?:number|no\.?|id|code)|track(?:ing)? ?#|num[ée]ro de suivi|sendungsnummer)\s*[:#]?\s*([A-Z0-9]{8,30})\b/i,
];
const SAME_MERCHANT_FOLD_MS = 10 * DAY_MS;
const SUBJECT_QUOTED_ITEM_RE = /['‘"“]([^'’"”]{3,80})['’"”]/;
const DELIVERED_TEXT_RE = /\b(?:delivered|has been delivered|was handed to\b|parcel was handed to\b|handed to\s+(?:a\s+)?(?:neighbour|neighbor|resident|reception|concierge|you|the\s+recipient)|left (?:with a (?:neighbour|neighbor)|in (?:a |your )?safe place|at (?:the )?(?:front |back )?door|on (?:the )?porch)|has been collected|was collected|parcel collected|successfully collected)\b/i;
const NOT_DELIVERED_TEXT_RE = /\b(?:could\s+not\s+be|was\s+not|has\s+not\s+been|was\s+never|not\s+yet|will\s+be|to\s+be|scheduled\s+to\s+be|expected\s+to\s+be|ready\s+to\s+be)\s+(?:delivered|collected|handed\s+to)\b/gi;
const COLLECT_TEXT_RE = /\b(?:please collect your (?:delivery|parcel|package|order|shipment)|ready (?:for|to) (?:collect|pick)|available for (?:collection|pickup)|awaiting collection)\b/i;
const OUT_FOR_DELIVERY_TEXT_RE = /\b(?:out for delivery|arriving today|en cours de livraison)\b/i;
const SHIPPED_TEXT_RE = /\b(?:shipped|dispatched|on its way|on the way|in transit|has left)\b/i;
const ORDERED_TEXT_RE = /(?:^\s*ordered\s*[:\-]|\b(?:ordered\s*:|order (?:confirmation|confirmed|received|placed)|thank(?:s| you) for your order))/i;
const DELIVERY_CUE_RE = /(?:arriv|expected|estimated|deliver|due)/i;
const LATE_PROMPT_DAYS = 2;
const QUIET_PROBABLY_DELIVERED_DAYS = 10;
const SAME_SHOP_ITEM_WINDOW_MS = 30 * DAY_MS;
const DELIVERED_HIDE_MS = 48 * 3_600_000;
const HTTPS_URL_RE = /https:\/\/[^\s<>"')\]]{8,1000}/gi;
const TRACK_URL_HINT_RE = /\b(?:track|tracking|parcel|package|delivery|shipment|order)\b/i;
const MONTH_NAMES = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MONTH_INDEX = Object.fromEntries(MONTH_NAMES.flatMap((name, i) => [[name, i + 1], [name.slice(0, 3), i + 1]]));
const NATURAL_DAY_MONTH_RE = /\b(?:(?:mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:rs(?:day)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)[,\s]+)?(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b(?:[,\s]+(\d{4}))?/i;
const NATURAL_ISO_RE = /\b(\d{4})-(\d{2})-(\d{2})\b/;
const NATURAL_TIME_RE = /(?:at\s+|,\s*)([01]?\d|2[0-3]):([0-5]\d)\b/i;
const PAYMENT_OVERDUE_OR_TODAY_RE = /\b(?:overdue|past\s+due|(?:payment|balance|invoice|amount)\s+(?:is\s+)?due\s+today|\bdue\s+today\b)\b/i;

const TRACKING_LABELS = Object.freeze({
  today: 'Tracking · Today',
  onTheWay: 'Tracking · On the way',
  bookings: 'Tracking · Bookings',
  receipts: 'Tracking · Receipts',
  returns: 'Tracking · Returns',
  delivered: 'Tracking · Delivered',
});

const shortDateFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });
const bookingDateFmt = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });

function senderName(item) {
  const name = String(item?.author || '').replace(/ <[^<>]*>$/, '').trim();
  return /@privaterelay\.appleid\.com$/i.test(name) ? 'Hide My Email' : name || 'Unknown sender';
}

function isDepartmentLabel(name) {
  const clean = String(name || '').trim();
  return !clean || DEPARTMENT_ONLY_RE.test(clean);
}

function shopNameFromAddr(addr) {
  const org = orgOfAddress(addr);
  if (!org) return '';
  const stem = org.split('.')[0];
  if (!stem) return '';
  return stem
    .split(/[-_.]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

function cleanShopLabel(rawName, addr = '') {
  let clean = String(rawName || '').trim().replace(/^["']+|["']+$/g, '').trim();
  if (clean && !isDepartmentLabel(clean)) {
    const withoutPrefix = clean.replace(DEPARTMENT_PREFIX_RE, '').trim();
    if (withoutPrefix && !isDepartmentLabel(withoutPrefix)) clean = withoutPrefix;
    const withoutSuffix = clean.replace(DEPARTMENT_SUFFIX_RE, '').trim();
    if (withoutSuffix && !isDepartmentLabel(withoutSuffix)) clean = withoutSuffix;
  }
  if (!clean || isDepartmentLabel(clean)) {
    return shopNameFromAddr(addr) || orgOfAddress(addr) || clean || '';
  }
  return clean;
}

function stripSoftwareNoise(text) {
  return String(text || '').replace(SOFTWARE_DELIVERY_NOISE_RE, ' ');
}

function hasStrongShipmentText(item) {
  const raw = `${item?.title || ''}\n${String(item?.body || item?.gist || '').slice(0, 1200)}`;
  if (extractTrackingRef(raw)) return true;
  return SHIPMENT_EVIDENCE_RE.test(stripSoftwareNoise(raw));
}

function hasHardPhysicalCarrierOrTracking(item) {
  const raw = `${item?.title || ''}\n${String(item?.body || item?.gist || '').slice(0, 1200)}`;
  if (extractTrackingRef(raw)) return true;
  const clean = stripSoftwareNoise(raw);
  return CARRIER_NAME_RE.test(`${senderName(item)}\n${clean}`) && SHIPMENT_EVIDENCE_RE.test(clean);
}

/** True for developer programme newsletters, developer console / API notices, and app-store review/tester updates. */
export function isSoftwareOrDeveloperMail(item, detail = null) {
  if (!item) return false;
  if (hasHardPhysicalCarrierOrTracking(item)) return false;
  const title = item.title || '';
  const body = String(item.body || item.gist || '').slice(0, 1200);
  const full = `${title}\n${body}`;
  const name = senderName(item);
  const addr = senderAddress(item, detail);
  const at = addr.indexOf('@');
  const local = at > 0 ? addr.slice(0, at) : '';
  const dom = at > 0 ? addr.slice(at + 1) : '';
  const isDevSender = DEVELOPER_SENDER_RE.test(name)
    || DEVELOPER_LOCAL_RE.test(local)
    || (DEVELOPER_SUBDOMAIN_RE.test(dom) && SOFTWARE_TOPIC_RE.test(full));
  return isDevSender || SOFTWARE_RELEASE_RE.test(full);
}

/** True for cloud/API/SaaS/hosting invoices with no carrier or tracking number (never parcels or Tracking entries). */
export function isCloudInvoiceWithoutCarrier(item, detail = null) {
  if (!item) return false;
  if (hasHardPhysicalCarrierOrTracking(item)) return false;
  const title = item.title || '';
  const body = String(item.body || item.gist || '').slice(0, 1200);
  const full = `${title}\n${body}`;
  const whoAndFull = `${senderName(item)} ${senderAddress(item, detail)}\n${full}`;
  return INVOICE_WORD_RE.test(full) && CLOUD_INVOICE_RE.test(whoAndFull);
}

export function isWelcomeOrServiceMail(item, detail = null) {
  if (!item) return false;
  const title = item.title || '';
  const body = String(item.body || item.gist || '').slice(0, 1200);
  const head = `${title}\n${body.slice(0, 600)}`;
  const full = `${title}\n${body}`;
  if (WELCOME_ACCOUNT_RE.test(head) && !hasStrongShipmentText(item)) return true;
  if (/\b(?:return (?:label|received|request|confirmed)|your return|refund)\b/i.test(head)) return false;
  const name = senderName(item);
  const addr = senderAddress(item, detail);
  const at = addr.indexOf('@');
  const local = at > 0 ? addr.slice(0, at) : '';
  const isSupport = CUSTOMER_SERVICE_SENDER_RE.test(name)
    || CUSTOMER_SERVICE_LOCAL_RE.test(local)
    || CUSTOMER_SERVICE_TEXT_RE.test(full);
  if (isSupport && !hasStrongShipmentText(item)) return true;
  return false;
}

export function isNonParcelPayment(item) {
  if (!item) return false;
  const full = `${item.title || ''}\n${String(item.body || item.gist || '').slice(0, 1200)}`;
  return NON_PARCEL_PAYMENT_RE.test(full) && !extractTrackingRef(full);
}

function cardHasShipment(card, linkedItem) {
  const t = card?.tracker || {};
  if (card?.group === 'returns' || card?.group === 'arriving' || card?.delivered || card?.probablyDelivered) return true;
  if ((t.rank ?? 0) >= 3) return true;
  if (/shipped|dispatched|out for delivery|ready to collect|needs a delivery choice|delivered/i.test(t.status || '')) return true;
  if (t.carrier || t.trackingNumber || t.eta || t.deliveryWindow || t.pickupCode) return true;
  if (linkedItem && hasStrongShipmentText(linkedItem)) return true;
  return false;
}

function recordHasShipment(rec) {
  if (rec.delivered || rec.needsChoice || rec.readyCollect || rec.outForDelivery || rec.rank >= 3) return true;
  if (rec.trackingNumber || rec.etaDay) return true;
  if (rec.facts?.status && !/^ordered$/i.test(rec.facts.status)) return true;
  if (rec.item.activeParcel?.carrier || rec.item.activeParcel?.deliveryWindow || rec.item.activeParcel?.pickupCode) return true;
  return false;
}

function activeInboxItems(state) {
  const accounts = state.server?.mail?.list || [];
  const chosen = accounts.find(({ source }) => source === state.mail?.account)
    || (accounts.length && !accounts.some((a) => a.ai === 'agent') ? accounts[0] : null);
  const sources = chosen
    ? new Set([chosen.source])
    : (accounts.length ? new Set(accounts.filter((a) => a.ai === 'agent').map(({ source }) => source)) : null);
  const byConv = new Map();
  for (const item of state.items || []) {
    if (!item || item.kind !== 'mail' || item.storyLead || item.hiddenBy || item.status !== 'active') continue;
    if (item.mail?.box !== undefined && item.mail.box !== 'inbox') continue;
    if (sources && item.mail && !sources.has(item.mail.account)) continue;
    const key = JSON.stringify([item.mail?.account, item.mail?.conversation || item.id]);
    const prev = byConv.get(key);
    if (!prev || (item.publishedAt || 0) > (prev.publishedAt || 0)) byConv.set(key, item);
  }
  return [...byConv.values()];
}

export function isSecurityNotice(item) {
  if (!item) return false;
  if (item.mail?.signInCode) return true;
  const modelKind = item.private ? '' : (item.mail?.kind || '');
  if (['order', 'booking', 'receipt'].includes(modelKind)) return false;
  const head = `${item.title || ''} ${(item.gist || '').slice(0, 140)}`;
  return SECURITY_RE.test(head);
}

/** Account security alerts (new sign-in, password change, suspicious login), excluding one-time sign-in codes. */
export const isAccountSecurityNotice = (item) => Boolean(item) && !item.mail?.signInCode && isSecurityNotice(item);

function senderAddress(item, detail = null) {
  const candidates = [detail?.from?.address, item?.author];
  for (const raw of candidates) {
    const str = String(raw || '').trim();
    const angle = /<([^<>@\s]+@[^<>@\s]+)>/.exec(str);
    if (angle) return angle[1].toLowerCase();
    if (/^[^\s<>@]+@[^\s<>@]+$/.test(str)) return str.toLowerCase();
  }
  return '';
}

function hasServiceSender(item, detail = null) {
  const addr = senderAddress(item, detail);
  const at = addr.indexOf('@');
  if (at <= 0) return false;
  return SERVICE_LOCAL_RE.test(addr.slice(0, at));
}

function hasHardRecordEvidence(item) {
  if (!item) return false;
  if (bookingFacts(item)) return true;
  const text = `${item.title || ''}\n${String(item.body || item.gist || '').slice(0, 800)}`;
  const hasReference = [...text.matchAll(HARD_RECORD_REF_RE)].some(([, ref]) => /\d/.test(ref) || /^[A-Z]{5,10}$/.test(ref));
  return hasReference || Boolean(receiptAmount(text));
}

/**
 * Guard in code: personal mail from a real person NEVER enters Tracking, whatever `kind` the model returned.
 * Only automated/bulk senders, no-reply/service addresses (orders@, bookings@, appointments@, receipts@, etc.),
 * or mail carrying hard transactional record evidence (structured booking table, order/booking ref,
 * or receipt total) may enter Tracking.
 */
export function isPersonalMail(item, detail = null) {
  if (!item) return true;
  if (item.mail?.isSelf) return true;
  if (item.mail?.isAutomatedOrBulk) return false;
  if (isNoReply(item, detail)) return false;
  if (hasServiceSender(item, detail)) return false;
  if (hasHardRecordEvidence(item)) return false;
  return true;
}

function resolveCalendarDay(year, month, day) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return '';
  if (month < 1 || month > 12 || day < 1 || day > 31) return '';
  const dt = new Date(year, month - 1, day, 12, 0, 0);
  if (dt.getFullYear() !== year || dt.getMonth() !== month - 1 || dt.getDate() !== day) return '';
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function parseNaturalDay(text, baseMs) {
  const base = new Date(Number.isFinite(baseMs) ? baseMs : Date.now());
  const isoMatch = NATURAL_ISO_RE.exec(text);
  if (isoMatch) {
    const day = resolveCalendarDay(Number(isoMatch[1]), Number(isoMatch[2]), Number(isoMatch[3]));
    if (day) return { day, index: isoMatch.index, length: isoMatch[0].length };
  }
  const dm = NATURAL_DAY_MONTH_RE.exec(text);
  if (dm) {
    const d = Number(dm[1]);
    const m = MONTH_INDEX[dm[2].toLowerCase().slice(0, 3)];
    let y = dm[3] ? Number(dm[3]) : base.getFullYear();
    if (!dm[3] && base.getMonth() === 11 && m === 1) y += 1;
    const day = resolveCalendarDay(y, m, d);
    if (day) return { day, index: dm.index, length: dm[0].length };
  }
  return null;
}

function extractBookingTiming(item, now) {
  const structured = bookingFacts(item);
  if (structured && Number.isFinite(structured.at)) {
    return { ...structured, day: civil(structured.at).day };
  }
  const baseMs = Number.isFinite(item.publishedAt) ? item.publishedAt : now;
  const text = `${item.title || ''}\n${String(item.body || item.gist || '').slice(0, 600)}`;
  const found = parseNaturalDay(text, baseMs);
  if (!found) {
    if (/\btoday\b/i.test(text)) {
      const todayIso = civil(baseMs).day;
      const tm = NATURAL_TIME_RE.exec(text);
      const hh = tm ? Number(tm[1]) : 12;
      const mm = tm ? Number(tm[2]) : 0;
      const [y, mo, d] = todayIso.split('-').map(Number);
      const at = new Date(y, mo - 1, d, hh, mm, 0).getTime();
      const time = tm ? `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}` : '';
      return { day: todayIso, at, timing: time ? `${longDay(todayIso)}, ${time}` : longDay(todayIso), service: '', place: '', amount: receiptAmount(text) };
    }
    return structured;
  }
  // Prefer a time right next to the date (e.g. "Thursday 24 December at 08:40" or "Saturday 26 December, 19:30").
  const near = text.slice(found.index, found.index + found.length + 30);
  const tm = NATURAL_TIME_RE.exec(near) || NATURAL_TIME_RE.exec(text);
  const hh = tm ? Number(tm[1]) : 9;
  const mm = tm ? Number(tm[2]) : 0;
  const [y, mo, d] = found.day.split('-').map(Number);
  const at = new Date(y, mo - 1, d, hh, mm, 0).getTime();
  const time = tm ? `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}` : '';
  return {
    day: found.day,
    at,
    timing: time ? `${longDay(found.day)}, ${time}` : longDay(found.day),
    service: structured?.service || '',
    place: structured?.place || '',
    amount: structured?.amount || receiptAmount(text),
  };
}

function paymentIsDueToday(item, now, todayDay) {
  const text = `${item.title || ''}\n${String(item.body || item.gist || '').slice(0, 800)}`;
  if (PAYMENT_OVERDUE_OR_TODAY_RE.test(text)) return true;
  const dueClause = /\b(?:due(?:\s+(?:on|by|before))?|payment\s+due\s*[:\-]?)\s+([^.\n]{3,60})/i.exec(text);
  if (!dueClause) return false;
  const parsed = parseNaturalDay(dueClause[1], item.publishedAt || now);
  return Boolean(parsed && parsed.day <= todayDay);
}

/**
 * True when the mail asks the person to do something (choose, confirm, be home, pay, reply,
 * collect by a date) or was pinned / manually placed.
 * Rule: anything needing the person stays in Mail Priority AND still appears in Tracking (Today / Due).
 * Only records that need nothing leave the Priority list; when unsure, it stays in the list.
 */
export function needsPersonAttention(item, now = Date.now(), detail = null) {
  if (!item) return false;
  if (item.pinned) return true;
  if (['matters', 'recent', 'earlier'].includes(item.sectionChoice)) return true;
  if (item.mail?.isAnswered) return false;

  const modelMatters = !item.private && (item.mail?.lane === 'matters' || item.mail?.group === 'reply');
  const hasAsk = !item.private && Boolean(item.mail?.ask);
  if (modelMatters || hasAsk) return true;
  if (mailImportance(item, now, detail).tier === 'first') return true;
  const text = `${item.title || ''}\n${String(item.body || item.gist || '').slice(0, 800)}`;
  if (!PASSIVE_RECORD_RE.test(text) && (ACTION_NEEDED_RE.test(text) || Boolean(item.mail?.sourceAction || sourceMailAction(text)))) return true;
  if (!isNoReply(item, detail) && !item.mail?.isAutomatedOrBulk && !hasServiceSender(item, detail) && sourceQuestion(item.body)) return true;
  return false;
}

function safeTrackUrl(raw) {
  if (typeof raw !== 'string') return '';
  const clean = raw.replace(/[)>.,;:'"]+$/, '').trim();
  if (!clean.toLowerCase().startsWith('https://')) return '';
  try {
    const u = new URL(clean);
    return u.protocol === 'https:' ? u.href : '';
  } catch {
    return '';
  }
}

function extractBodyTrackUrl(text) {
  const str = String(text || '');
  for (const m of str.matchAll(HTTPS_URL_RE)) {
    const url = safeTrackUrl(m[0]);
    if (!url) continue;
    const before = str.slice(Math.max(0, (m.index ?? 0) - 50), m.index ?? 0);
    if (TRACK_URL_HINT_RE.test(before) || TRACK_URL_HINT_RE.test(url)) return url;
  }
  return '';
}

function isoDayToEpochDays(day) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day || ''));
  if (!m) return null;
  return Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / DAY_MS);
}

function epochDaysToIso(days) {
  const dt = new Date(days * DAY_MS);
  return `${String(dt.getUTCFullYear()).padStart(4, '0')}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

function parseOrderEtaDay(text, publishedAtMs) {
  if (!Number.isFinite(publishedAtMs)) return '';
  const baseDay = civil(publishedAtMs).day;
  const baseDays = isoDayToEpochDays(baseDay);
  if (baseDays === null) return '';
  const str = String(text || '');
  const low = str.toLowerCase();
  const candidates = [];

  for (const m of str.matchAll(new RegExp(NATURAL_ISO_RE.source, 'g'))) {
    const day = resolveCalendarDay(Number(m[1]), Number(m[2]), Number(m[3]));
    if (day) candidates.push([m.index ?? 0, day]);
  }
  for (const m of str.matchAll(new RegExp(NATURAL_DAY_MONTH_RE.source, 'gi'))) {
    const d = Number(m[1]);
    const mo = MONTH_INDEX[m[2].toLowerCase().slice(0, 3)];
    const baseDt = new Date(publishedAtMs);
    let y = m[3] ? Number(m[3]) : baseDt.getFullYear();
    if (!m[3] && baseDt.getMonth() === 11 && mo === 1) y += 1;
    const day = resolveCalendarDay(y, mo, d);
    if (day) candidates.push([m.index ?? 0, day]);
  }
  for (const m of low.matchAll(/\b(today|tomorrow)\b/g)) {
    const delta = m[1] === 'tomorrow' ? 1 : 0;
    candidates.push([m.index ?? 0, epochDaysToIso(baseDays + delta)]);
  }
  candidates.sort((a, b) => a[0] - b[0]);

  let pickedIdx = -1;
  for (let i = 0; i < candidates.length; i += 1) {
    const [pos, day] = candidates[i];
    if (day >= baseDay && DELIVERY_CUE_RE.test(low.slice(Math.max(0, pos - 40), pos))) {
      pickedIdx = i;
      break;
    }
  }
  if (pickedIdx < 0) return '';
  let [pos, chosen] = candidates[pickedIdx];
  for (let j = pickedIdx + 1; j < candidates.length; j += 1) {
    const [nextPos, nextDay] = candidates[j];
    if (nextPos - pos > 32) break;
    if (/(?:-|–|—|\bto\b|\buntil\b|\bor\b)/i.test(low.slice(pos, nextPos)) && nextDay >= chosen) {
      chosen = nextDay;
      pos = nextPos;
    }
  }
  return chosen;
}

function orgOfAddress(addr) {
  const at = String(addr || '').lastIndexOf('@');
  if (at < 0) return '';
  const parts = addr.slice(at + 1).toLowerCase().split('.');
  if (parts.length >= 3 && parts[parts.length - 1].length === 2 && ['co', 'com', 'org', 'ac', 'gov'].includes(parts[parts.length - 2])) {
    return parts.slice(-3).join('.');
  }
  const lastTwo = parts.slice(-2).join('.');
  if (parts.length >= 3 && SHARED_PARENT_DOMAINS.has(lastTwo)) {
    return parts.slice(-3).join('.');
  }
  return lastTwo;
}

function extractQuotedItem(title) {
  const m = SUBJECT_QUOTED_ITEM_RE.exec(String(title || ''));
  if (!m) return '';
  return m[1].replace(/(?:\.{2,}|…)+\s*$/, '').trim();
}

function normaliseItemKey(name) {
  return String(name || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/(?:\.{2,}|…)+/g, ' ')
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normaliseOrderRef(val) {
  return String(val || '').trim().replace(/^#+/, '').replace(/\s+/g, '').toLowerCase();
}

function extractOrderRef(text) {
  for (const m of String(text || '').matchAll(ORDER_REF_RE)) {
    if (m[1] && /\d/.test(m[1])) return normaliseOrderRef(m[1]);
  }
  return '';
}

function normaliseTrackingRef(val) {
  const clean = String(val || '').trim().replace(/^#+/, '').replace(/[\s-]+/g, '').toLowerCase();
  return clean.length >= 6 && /\d/.test(clean) ? clean : '';
}

function extractTrackingRef(text) {
  const str = String(text || '');
  for (const re of TRACKING_REF_RES) {
    const m = re.exec(str);
    if (m && m[1]) {
      const norm = normaliseTrackingRef(m[1]);
      if (norm && norm.replace(/\D/g, '').length >= 6) return norm;
    }
  }
  return '';
}

function sameItemName(a, b) {
  const x = normaliseItemKey(a);
  const y = normaliseItemKey(b);
  if (!x || !y || x.length < 5 || y.length < 5) return false;
  if (x === y) return true;
  const [s, l] = x.length <= y.length ? [x, y] : [y, x];
  return s.length >= 8 && l.startsWith(s);
}

function containsNormPhrase(haystack, needle) {
  return Boolean(haystack && needle && needle.length >= 6 && ` ${haystack} `.includes(` ${needle} `));
}

function sameItemOrSubject(aItem, aSubject, bItem, bSubject) {
  if (sameItemName(aItem, bItem)) return true;
  const x = normaliseItemKey(aItem);
  const y = normaliseItemKey(bItem);
  if (x && !y) return containsNormPhrase(normaliseItemKey(bSubject), x);
  if (y && !x) return containsNormPhrase(normaliseItemKey(aSubject), y);
  return false;
}

function statesDeliveredText(text) {
  return DELIVERED_TEXT_RE.test(String(text || '').replace(NOT_DELIVERED_TEXT_RE, ' '));
}

function formatExpectedDayPhrase(etaDay, todayDay) {
  const etaDays = isoDayToEpochDays(etaDay);
  const todayDays = isoDayToEpochDays(todayDay);
  if (etaDays === null || todayDays === null) return '';
  const diff = etaDays - todayDays;
  if (diff === 0) return 'Arrives today';
  if (diff === 1) return 'Arrives tomorrow';
  if (diff > 1) return `Arrives ${shortDateFmt.format(new Date(etaDays * DAY_MS))}`;
  return `Was due ${shortDateFmt.format(new Date(etaDays * DAY_MS))}`;
}

function parcelIsToday(card, todayDay) {
  if (card.delivered || card.probablyDelivered) return false;
  if (card.group !== 'arriving') return false;
  if (card.briefDay === 'tomorrow') return false;
  if (['today', 'collect', 'late'].includes(card.briefDay)) return true;
  const status = String(card.tracker?.status || '');
  if (/ready to collect|out for delivery|needs a delivery choice/i.test(status)) return true;
  if (card.tracker?.eta && card.tracker.eta === todayDay) return true;
  return false;
}

function parcelSubtitle(card, linkedItem, { needsChoice = false } = {}) {
  const t = card.tracker || {};
  const who = t.merchant || t.carrier || card.subtitle || '';
  if (card.probablyDelivered) {
    return [who, 'Probably delivered'].filter((part, i, arr) => part && arr.indexOf(part) === i).join(' · ');
  }
  if (needsChoice) {
    return [who, 'Needs a delivery choice'].filter((part, i, arr) => part && arr.indexOf(part) === i).join(' · ') || 'Needs a delivery choice';
  }
  const isCollect = /ready to collect/i.test(t.status || '') || card.briefDay === 'collect';
  if (isCollect) {
    const facts = linkedItem ? collectionFacts(linkedItem.body || '', linkedItem.activeParcel) : null;
    const parts = [t.carrier || t.merchant || card.subtitle, facts?.address].filter(Boolean);
    if (parts.length) return parts.join(' · ');
  }
  const statusLower = /out for delivery/i.test(t.status || '')
    ? (t.deliveryWindow ? `out for delivery, ${t.deliveryWindow}` : 'out for delivery')
    : card.delivered
      ? 'Delivered'
      : (card.etaPhrase || t.status || '');
  const parts = [who, statusLower].filter((part, i, arr) => part && arr.indexOf(part) === i);
  return parts.join(' · ') || card.subtitle || '';
}

function isTrackingNumberTitle(title, trackingNumber) {
  const clean = String(title || '').trim();
  const stripped = clean.replace(/^(?:(?:parcel|package|shipment)\s+)?tracking(?:\s+(?:number|no\.?|code|id))?[\s:#-]+/i, '');
  const compact = stripped.replace(/[\s-]/g, '').toLowerCase();
  const number = String(trackingNumber || '').replace(/[\s-]/g, '').toLowerCase();
  return /^\d{8,}$/.test(compact) || Boolean(number && compact === number && /\d/.test(compact));
}

function isPlaceOnlyCardTitle(title, linkedItem) {
  const clean = String(title || '').trim();
  if (!clean || !linkedItem) return false;
  const low = clean.toLowerCase();
  const subject = String(linkedItem.title || '').trim();
  const dash = /^(.+?)\s+[-–—]\s+(.+)$/.exec(subject);
  if (dash && dash[2].trim().toLowerCase() === low) {
    const body = String(linkedItem.body || linkedItem.gist || '').toLowerCase();
    const esc = low.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`\\b(?:this concerns|concerns|location|address|venue|place)\\s*:?\\s*${esc}\\b`, 'i').test(body)) return true;
  }
  return false;
}

function subjectStemTitle(title) {
  const clean = String(title || '').trim().replace(/^(?:(?:re|fw|fwd):\s*)+/i, '').trim();
  const dash = /^(.{6,}?\S)\s+[-–—]\s+\S.*$/.exec(clean);
  return dash && dash[1].trim().split(/\s+/).length >= 2 ? dash[1].trim() : clean;
}

function bookingSubtitle(item, facts, todayDay, now = Date.now()) {
  const who = senderName(item);
  const parts = [];
  if (facts?.timing) {
    if (Number.isFinite(facts.at)) {
      const day = facts.day || civil(facts.at).day;
      const timePart = facts.timing.split(',').slice(1).join(',').trim();
      const dayLabel = day === todayDay ? 'Today' : (day === civil(now + DAY_MS).day ? 'Tomorrow' : bookingDateFmt.format(facts.at));
      parts.push(timePart ? `${dayLabel}, ${timePart}` : dayLabel);
    } else {
      parts.push(facts.timing);
    }
  } else {
    parts.push(who);
  }
  if (facts?.amount) parts.push(facts.amount);
  else if (facts?.place && !parts.includes(facts.place)) parts.push(facts.place);
  if (facts?.timing && !String(item.title || '').toLowerCase().includes(who.toLowerCase()) && !parts.includes(who)) parts.unshift(who);
  return parts.filter(Boolean).join(' · ') || who;
}

function receiptSubtitle(item, now) {
  const who = senderName(item);
  const amount = receiptAmount(`${item.title || ''}\n${item.body || item.gist || ''}`);
  const when = Number.isFinite(item.publishedAt)
    ? (civil(item.publishedAt).day === civil(now).day ? 'Today' : shortDateFmt.format(item.publishedAt))
    : '';
  return [who, amount, when].filter(Boolean).join(' · ');
}

function inspectOrderMail(item, now, needsAction, detail) {
  const facts = parcelFacts(item, item.body || '', now);
  const text = `${item.title || ''}\n${String(item.body || item.gist || '').slice(0, 1200)}`;
  const cleanText = stripSoftwareNoise(text);
  const rawStatus = facts?.status || item.activeParcel?.status || '';
  const delivered = /^delivered\b/i.test(rawStatus) || statesDeliveredText(cleanText);
  const needsChoice = !delivered && (/needs a delivery choice/i.test(rawStatus) || DELIVERY_CHOICE_RE.test(cleanText));
  const readyCollect = !delivered && !needsChoice && (/^ready to collect/i.test(rawStatus) || COLLECT_TEXT_RE.test(cleanText));
  const outForDelivery = !delivered && !needsChoice && !readyCollect && (/out for delivery/i.test(rawStatus) || OUT_FOR_DELIVERY_TEXT_RE.test(cleanText));
  const shipped = !delivered && !needsChoice && !readyCollect && !outForDelivery && (/shipped|dispatched|in transit/i.test(rawStatus) || SHIPPED_TEXT_RE.test(cleanText));

  let rank = 2;
  let status = 'Ordered';
  if (delivered) { rank = 5; status = 'Delivered'; }
  else if (needsChoice) { rank = 4; status = 'Needs a delivery choice'; }
  else if (readyCollect) { rank = 4; status = 'Ready to collect'; }
  else if (outForDelivery) { rank = 4; status = 'Out for delivery'; }
  else if (shipped) { rank = 3; status = 'Shipped'; }
  else if (ORDERED_TEXT_RE.test(text)) { rank = 2; status = 'Ordered'; }

  const steps = deliverySteps(text);
  const stageKnown = rank > 2 || /^ordered/i.test(rawStatus) || ORDERED_TEXT_RE.test(text) || steps.some(({ complete }) => complete);

  const orderNumber = extractOrderRef(text);
  const trackingNumber = normaliseTrackingRef(item.activeParcel?.trackingNumber || '') || extractTrackingRef(text);
  const quoted = extractQuotedItem(item.title);
  const itemName = quoted || (item.activeParcel?.title && !isPlaceOnlyCardTitle(item.activeParcel.title, item) ? item.activeParcel.title : '');
  const etaDay = rank < 5
    ? (item.activeParcel?.etaDate || parseOrderEtaDay(text, item.publishedAt || now))
    : '';
  const trackURL = safeTrackUrl(item.activeParcel?.trackURL || '') || extractBodyTrackUrl(item.body || '');
  const addr = senderAddress(item, detail);
  const shopOrg = orgOfAddress(addr) || cleanShopLabel(senderName(item), addr).toLowerCase();

  return {
    item,
    facts,
    needsAction,
    rank,
    status,
    delivered,
    needsChoice,
    readyCollect,
    outForDelivery,
    stageKnown,
    onVan: steps[2].complete,
    orderNumber,
    trackingNumber,
    itemName,
    subject: item.title || '',
    shopOrg,
    addr,
    conversation: item.mail?.conversation || '',
    etaDay,
    trackURL,
    publishedAt: Number.isFinite(item.publishedAt) ? item.publishedAt : 0,
    mailIds: [item.id],
  };
}

function mergeOrderMailRecords(records) {
  if (records.length < 2) return records;
  const list = records.map((r) => ({ ...r, mailIds: [...r.mailIds] }));
  const absorbed = new Set();

  for (let i = 0; i < list.length; i += 1) {
    if (absorbed.has(i)) continue;
    let cur = list[i];
    let mergedAny = true;
    while (mergedAny) {
      mergedAny = false;
      for (let j = i + 1; j < list.length; j += 1) {
        if (absorbed.has(j)) continue;
        const other = list[j];
        const sameTracking = Boolean(cur.trackingNumber && other.trackingNumber && cur.trackingNumber === other.trackingNumber);
        const sameOrder = Boolean(cur.orderNumber && other.orderNumber && cur.orderNumber === other.orderNumber);
        const conflictingOrders = Boolean(cur.orderNumber && other.orderNumber && cur.orderNumber !== other.orderNumber);
        const conflictingTracking = Boolean(cur.trackingNumber && other.trackingNumber && cur.trackingNumber !== other.trackingNumber);
        const sameConversation = !conflictingOrders && !conflictingTracking && Boolean(cur.conversation && other.conversation && cur.conversation === other.conversation);
        const sameShopItem = !conflictingOrders && !conflictingTracking
          && cur.shopOrg && other.shopOrg && cur.shopOrg === other.shopOrg
          && sameItemOrSubject(cur.itemName, cur.subject, other.itemName, other.subject)
          && Math.abs(cur.publishedAt - other.publishedAt) <= SAME_SHOP_ITEM_WINDOW_MS;
        const curStem = recordSubjectStem(cur.subject);
        const otherStem = recordSubjectStem(other.subject);
        const sameShopSubject = !conflictingOrders && !conflictingTracking
          && cur.shopOrg && other.shopOrg && cur.shopOrg === other.shopOrg
          && Boolean(curStem && otherStem && curStem === otherStem)
          && Math.abs(cur.publishedAt - other.publishedAt) <= SAME_MERCHANT_FOLD_MS;
        if (!sameTracking && !sameOrder && !sameConversation && !sameShopItem && !sameShopSubject) continue;

        const otherWins = other.rank > cur.rank || (other.rank === cur.rank && other.publishedAt > cur.publishedAt);
        const winner = otherWins ? other : cur;
        const loser = otherWins ? cur : other;
        cur = {
          ...winner,
          orderNumber: winner.orderNumber || loser.orderNumber,
          trackingNumber: winner.trackingNumber || loser.trackingNumber,
          itemName: (winner.itemName.length >= loser.itemName.length ? winner.itemName : loser.itemName),
          subject: winner.subject || loser.subject,
          etaDay: winner.rank >= 5 ? '' : (winner.etaDay || loser.etaDay),
          trackURL: winner.trackURL || loser.trackURL,
          stageKnown: winner.stageKnown || loser.stageKnown,
          needsAction: winner.rank >= 5 ? false : (winner.needsAction || loser.needsAction),
          publishedAt: Math.max(cur.publishedAt, other.publishedAt),
          mailIds: [...new Set([...cur.mailIds, ...other.mailIds])],
        };
        list[i] = cur;
        absorbed.add(j);
        mergedAny = true;
      }
    }
  }
  return list.filter((_, idx) => !absorbed.has(idx));
}

function orderEntryFromRecord(rec, now, todayDay, notArrivedIds) {
  const { item, facts, rank, status, delivered, needsChoice, readyCollect, outForDelivery, etaDay, trackURL, needsAction, mailIds } = rec;
  const todayDays = isoDayToEpochDays(todayDay);
  const etaDays = etaDay ? isoDayToEpochDays(etaDay) : null;
  const daysPastEta = etaDays !== null && todayDays !== null ? todayDays - etaDays : null;
  const ageDays = rec.publishedAt > 0 ? (now - rec.publishedAt) / DAY_MS : 0;
  const broughtBack = Boolean(notArrivedIds && mailIds.some((id) => notArrivedIds.has(id)));

  const probablyDelivered = !delivered && !broughtBack && (
    (daysPastEta !== null && daysPastEta > LATE_PROMPT_DAYS)
    || (daysPastEta === null && ageDays > QUIET_PROBABLY_DELIVERED_DAYS)
  );
  const askArrived = !delivered && !probablyDelivered && !needsChoice && daysPastEta !== null && daysPastEta >= 1 && daysPastEta <= LATE_PROMPT_DAYS;

  // Rule 2: a bare Ordered confirmation is NEVER Today unless its stated date is today (or within 2d late).
  const isBareOrdered = rank === 2 && !needsChoice && !readyCollect && !outForDelivery;
  const outForDeliveryFresh = outForDelivery && ageDays <= 1.5;
  const isToday = !delivered && !probablyDelivered && (
    needsChoice
    || readyCollect
    || outForDeliveryFresh
    || (etaDay && etaDay === todayDay)
    || askArrived
    || (needsAction && !isBareOrdered && (!etaDay || etaDay <= todayDay))
  );

  // Order confirmation with no shipment stays under Receipts, never On the way or Today.
  const isUnshipped = !recordHasShipment(rec);
  const group = (delivered || probablyDelivered) ? 'delivered' : isUnshipped ? 'receipts' : isToday ? 'today' : 'onTheWay';
  const expiredDelivered = delivered && rec.publishedAt > 0 && (now - rec.publishedAt) > DELIVERED_HIDE_MS;
  const rawWho = item.activeParcel?.merchant || item.activeParcel?.carrier || senderName(item);
  const who = cleanShopLabel(rawWho, rec.addr || '') || rawWho;
  const etaLabel = etaDay ? formatExpectedDayPhrase(etaDay, todayDay) : '';
  const detail = probablyDelivered
    ? 'Probably delivered'
    : delivered
      ? 'Delivered'
      : needsChoice
        ? 'Needs a delivery choice'
        : isUnshipped
          ? (receiptAmount(`${item.title || ''}\n${item.body || item.gist || ''}`) || 'Order confirmation')
          : (facts?.address || facts?.deadline || item.activeParcel?.deliveryWindow || etaLabel || status);
  const rawTitle = rec.itemName || item.activeParcel?.title;
  const cleanRawTitle = rawTitle && !isDepartmentLabel(rawTitle) && !isPlaceOnlyCardTitle(rawTitle, item) ? rawTitle : '';
  const title = cleanRawTitle && cleanRawTitle !== who ? cleanRawTitle : (item.title || who);

  return {
    id: item.id,
    kind: group === 'receipts' ? 'receipt' : 'parcel',
    icon: group === 'receipts' ? 'receipt' : 'parcel',
    title,
    subtitle: group === 'receipts' ? receiptSubtitle(item, now) : [who, detail].filter((part, i, arr) => part && arr.indexOf(part) === i).join(' · '),
    pickupCode: group === 'today' ? (facts?.code || item.activeParcel?.pickupCode || '') : '',
    ...(group === 'receipts' ? {} : {
      parcel: { rank: Math.max(rank, rec.onVan ? 4 : 0), stageKnown: rec.stageKnown, collect: readyCollect, late: false, etaDay, seller: who, hint: orderHint(rec.orderNumber) },
    }),
    needsChoice,
    probablyDelivered,
    askArrived,
    trackURL,
    card: null,
    mailId: item.id,
    mailIds,
    item,
    sortAt: rec.publishedAt,
    group,
    expiredDelivered,
  };
}

const orderHint = (reference) => (reference ? `Order ${normaliseOrderRef(reference).toUpperCase()}` : '');

/** A known day first, the soonest on top. The rest by newest news. */
function byExpectedDay(a, b) {
  const [first, second] = [a.parcel?.etaDay || '', b.parcel?.etaDay || ''];
  if (first !== second) return !first ? 1 : !second ? -1 : first < second ? -1 : 1;
  return (b.sortAt || 0) - (a.sortAt || 0);
}

function collapseTrackingEntries(entries) {
  if (entries.length < 2) return entries;
  const groups = new Map();
  const order = [];
  for (const entry of entries) {
    const item = entry.item;
    const sender = String(item?.author || '').match(/(?:<([^<>]+@[^<>]+)>|^([^\s<>@]+@[^\s<>@]+))$/)?.slice(1).find(Boolean)?.toLowerCase() || '';
    const stem = item ? recordSubjectStem(item.title) : '';
    const hasUniqueParcelRef = Boolean(entry.card?.tracker?.order || entry.card?.tracker?.trackingNumber);
    const collapsible = Boolean(sender && stem && (!entry.card || entry.needsChoice || !hasUniqueParcelRef));
    const key = collapsible ? JSON.stringify([item.mail?.account || '', sender, stem]) : `id:${entry.id}`;
    if (!groups.has(key)) {
      groups.set(key, []);
      order.push(key);
    }
    groups.get(key).push(entry);
  }
  return order.map((key) => {
    const run = groups.get(key);
    if (run.length === 1) return run[0];
    const lead = run[0];
    const stemTitle = lead.item?.title ? subjectStemTitle(lead.item.title) : lead.title;
    return {
      ...lead,
      title: lead.needsChoice || !lead.card?.tracker?.item || isPlaceOnlyCardTitle(lead.card?.title, lead.item) ? (stemTitle || lead.title) : lead.title,
      count: run.length,
      mailIds: run.map((e) => e.mailId).filter(Boolean),
      subtitle: [lead.subtitle, `${run.length} messages`].filter(Boolean).join(' · '),
    };
  });
}

const trackerMailIds = (tracker) => [...new Set([tracker?.msgId, ...(Array.isArray(tracker?.msgIds) ? tracker.msgIds : [])].filter(Boolean))];

/** Reject a cached parcel whose loaded source message is personal, security, welcome/service, or a non-parcel payment. */
export function trackingCardsForDisplay(state, cards, byId) {
  if (!Array.isArray(cards) || !cards.length) return [];
  const mailById = byId || new Map((state.items || []).filter(item => item.kind === 'mail').map(item => [item.id, item]));
  return cards.filter(({ tracker }) => {
    const source = trackerMailIds(tracker).map(id => mailById.get(id)).find(Boolean);
    if (!source) return true;
    const detail = state.mail?.details?.[source.id];
    return !isSecurityNotice(source) && !isPersonalMail(source, detail) && !isWelcomeOrServiceMail(source, detail) && !isNonParcelPayment(source) && !isSoftwareOrDeveloperMail(source, detail) && !isCloudInvoiceWithoutCarrier(source, detail);
  });
}

/** One model per account scope: the Mail list and the Brief ask for different scopes on the same draw. */
const cachedByAccount = new Map();

/**
 * Build the unified Tracking view and the set of inbox mail IDs routed out of Mail Priority.
 * Memoized by input references + current minute so repeated render reads do zero extra work.
 */
export function buildTrackingModel(state, now = Date.now()) {
  if (state?.trackingBeforeArchive) return state.trackingBeforeArchive;
  const minute = Math.floor(now / 60_000);
  const tracking = state?.server?.tracking || null;
  const items = state?.items || [];
  const account = state?.mail?.account || '';
  const details = state?.mail?.details || null;
  const { key: cachedKey, model: cachedModel } = cachedByAccount.get(account) || {};
  const notArrivedIds = state?.tracking?.notArrivedIds || null;
  if (
    cachedModel
    && cachedKey
    && cachedKey.items === items
    && cachedKey.tracking === tracking
    && cachedKey.account === account
    && cachedKey.details === details
    && cachedKey.notArrivedIds === notArrivedIds
    && cachedKey.minute === minute
  ) {
    return cachedModel;
  }

  const todayDay = civil(now).day;
  const todayDate = new Date(now);
  const thisYear = todayDate.getFullYear();
  const thisMonth = todayDate.getMonth();

  const inbox = activeInboxItems(state || {});
  const inboxById = new Map(inbox.map((item) => [item.id, item]));
  const mailById = new Map(items.filter((i) => i?.kind === 'mail').map((i) => [i.id, i]));

  const today = [];
  const onTheWay = [];
  const bookings = [];
  const receipts = [];
  const returns = [];
  const delivered = [];
  const routedIds = new Set();
  const routedItems = [];
  const byMailId = new Map();
  const coveredMailIds = new Set();

  const markRouted = (item, group) => {
    if (!item || routedIds.has(item.id)) return;
    routedIds.add(item.id);
    routedItems.push(item);
    byMailId.set(item.id, { group, label: TRACKING_LABELS[group] || 'Tracking' });
  };

  const serverOrders = [];

  // 0. Closed / already-delivered mail IDs retired by server Tracking (Rule 1 & 4: never resurrect as active).
  for (const id of tracking?.closedMailIds || []) {
    if (!id) continue;
    coveredMailIds.add(id);
    const inboxItem = inboxById.get(id);
    const source = inboxItem || mailById.get(id);
    if (source && isPersonalMail(source, details?.[id])) continue;
    if (source) {
      const closedRec = inspectOrderMail(source, now, false, details?.[id]);
      serverOrders.push({
        closed: true,
        group: 'delivered',
        entry: null,
        orderNumber: closedRec.orderNumber,
        trackingNumber: closedRec.trackingNumber,
        shopOrg: closedRec.shopOrg,
        itemName: closedRec.itemName,
        subject: closedRec.subject,
        ts: closedRec.publishedAt,
      });
    }
    if (inboxItem && !isSecurityNotice(inboxItem) && !needsPersonAttention(inboxItem, now, details?.[id])) {
      markRouted(inboxItem, 'delivered');
    } else if (!inboxItem) {
      byMailId.set(id, { group: 'delivered', label: TRACKING_LABELS.delivered });
    }
  }

  // 1. Existing server Tracking parcel cards (active + delivered + returns).
  const cards = trackingCardsForDisplay(state, tracking?.cards, mailById);
  for (const card of cards) {
    const t = card?.tracker || {};
    const msgIds = trackerMailIds(t);
    const linkedInbox = msgIds.map((id) => inboxById.get(id)).find(Boolean) || null;
    const linkedItem = linkedInbox || msgIds.map((id) => mailById.get(id)).find(Boolean) || null;

    const linkedText = linkedItem ? `${linkedItem.title || ''}\n${String(linkedItem.body || linkedItem.gist || '').slice(0, 800)}` : '';
    const needsChoice = !card.delivered && !card.probablyDelivered && card.group !== 'returns' && (/needs a delivery choice/i.test(t.status || '') || DELIVERY_CHOICE_RE.test(linkedText));
    const isUnshipped = !card.delivered && !card.probablyDelivered && card.group !== 'returns' && !needsChoice && !cardHasShipment(card, linkedItem);

    let group = 'onTheWay';
    if (card.group === 'returns') group = 'returns';
    else if (card.group === 'delivered' || card.delivered || card.probablyDelivered) group = 'delivered';
    else if (isUnshipped) group = 'receipts';
    else if (needsChoice || parcelIsToday(card, todayDay)) group = 'today';
    else group = 'onTheWay';

    const pickupCode = group === 'today'
      ? (t.pickupCode || (linkedItem ? collectionFacts(linkedItem.body || '', linkedItem.activeParcel).code : '') || '')
      : '';

    const addr = linkedItem ? senderAddress(linkedItem, details?.[linkedItem.id]) : (t.sender ? `x@${t.sender}` : '');
    const cleanMerchant = cleanShopLabel(t.merchant || '', addr);
    const numberTitle = isTrackingNumberTitle(card.title, t.trackingNumber);
    const departmentTitle = isDepartmentLabel(card.title);
    const hasSpecificTitle = Boolean(card.title && card.title !== t.merchant && card.title !== cleanMerchant && card.title !== t.carrier
      && !numberTitle && !departmentTitle && !isPlaceOnlyCardTitle(card.title, linkedItem));
    const trackURL = safeTrackUrl(t.trackURL) || (linkedItem ? extractBodyTrackUrl(linkedItem.body || '') : '');
    const askArrived = Boolean(card.late && t.eta && !card.delivered && !card.probablyDelivered && !needsChoice);
    const cardWithCleanMerchant = cleanMerchant && cleanMerchant !== t.merchant
      ? { ...card, tracker: { ...t, merchant: cleanMerchant } }
      : card;
    const fallbackTitle = cleanMerchant || t.carrier || linkedItem?.title || 'Parcel';
    const entry = {
      id: card.id,
      kind: group === 'receipts' ? 'receipt' : 'parcel',
      icon: group === 'receipts' ? 'receipt' : 'parcel',
      title: hasSpecificTitle ? card.title : (linkedItem?.title && !isUnshipped ? linkedItem.title : (!numberTitle && !departmentTitle && card.title) || fallbackTitle),
      subtitle: group === 'receipts' && linkedItem ? receiptSubtitle(linkedItem, now) : parcelSubtitle(cardWithCleanMerchant, linkedItem, { needsChoice }),
      pickupCode,
      ...(group === 'receipts' || group === 'returns' ? {} : {
        parcel: {
          rank: card.delivered ? 5 : (card.stage || t.rank || 2),
          stageKnown: card.stages?.length === 4,
          collect: /ready to collect/i.test(t.status || '') || card.briefDay === 'collect',
          late: Boolean(card.late),
          etaDay: t.eta || '',
          seller: cleanMerchant || t.carrier || '',
          hint: orderHint(t.order),
        },
      }),
      needsChoice,
      probablyDelivered: Boolean(card.probablyDelivered),
      askArrived,
      trackURL,
      card: group === 'receipts' ? null : cardWithCleanMerchant,
      mailId: t.msgId || linkedItem?.id || null,
      item: linkedItem,
      sortAt: (t.ts || 0) * 1000 || linkedItem?.publishedAt || 0,
      group,
    };

    if (group === 'today') today.push(entry);
    else if (group === 'onTheWay') onTheWay.push(entry);
    else if (group === 'receipts') receipts.push(entry);
    else if (group === 'returns') returns.push(entry);
    else delivered.push(entry);

    const cardOrg = (t.sender ? orgOfAddress(`x@${t.sender}`) : '')
      || (linkedItem ? orgOfAddress(senderAddress(linkedItem, details?.[linkedItem.id])) : '')
      || cleanMerchant.toLowerCase();
    const cardOrder = normaliseOrderRef(t.order)
      || (linkedItem ? inspectOrderMail(linkedItem, now, false, details?.[linkedItem.id]).orderNumber : '');
    const cardTracking = normaliseTrackingRef(t.trackingNumber)
      || (linkedItem ? extractTrackingRef(`${linkedItem.title || ''}\n${String(linkedItem.body || linkedItem.gist || '').slice(0, 1200)}`) : '');
    serverOrders.push({
      closed: false,
      group,
      entry,
      orderNumber: cardOrder,
      trackingNumber: cardTracking,
      shopOrg: cardOrg,
      conversation: linkedItem?.mail?.conversation || '',
      itemName: t.item || (hasSpecificTitle ? entry.title : ''),
      subject: t.subject || linkedItem?.title || '',
      ts: entry.sortAt || 0,
    });

    for (const id of msgIds) {
      coveredMailIds.add(id);
      const inboxItem = inboxById.get(id);
      const source = inboxItem || mailById.get(id);
      if (source && isPersonalMail(source, details?.[id])) continue;
      if (inboxItem && !isSecurityNotice(inboxItem) && !needsPersonAttention(inboxItem, now, details?.[id])) {
        markRouted(inboxItem, group);
      } else if (!inboxItem) {
        byMailId.set(id, { group, label: TRACKING_LABELS[group] || 'Tracking' });
      }
    }
  }

  // 2. Active inbox mail items classified by model `kind` or existing local detection.
  const orderMailRecords = [];
  for (const item of inbox) {
    if (coveredMailIds.has(item.id)) continue;
    if (isSecurityNotice(item)) continue;
    // Guard in code: personal mail from a real person never enters Tracking, whatever `kind` the model returned.
    if (isPersonalMail(item, details?.[item.id])) continue;
    // Guard in code: welcome, customer-service, developer/software release, and cloud-invoice mails never enter Tracking.
    if (isWelcomeOrServiceMail(item, details?.[item.id])) continue;
    if (isSoftwareOrDeveloperMail(item, details?.[item.id])) continue;
    if (isCloudInvoiceWithoutCarrier(item, details?.[item.id])) continue;

    const modelKind = item.private ? '' : (item.mail?.kind || '');
    const localBooking = extractBookingTiming(item, now);
    const localKind = mailKind(item);
    const title = item.title || '';
    const isNewsletter = item.mail?.category === 'newsletter' || item.mail?.lane === 'reading' || localKind === 'newsletter';
    const isNonParcelPay = isNonParcelPayment(item);
    const isOrder = !isNonParcelPay && (modelKind === 'order' || Boolean(item.activeParcel) || (!isNewsletter && localKind === 'delivery'));
    const isBooking = modelKind === 'booking'
      || Boolean(bookingFacts(item))
      || (modelKind === 'confirmation' && BOOKING_TITLE_RE.test(title));
    const isOrderConfirmation = !isNonParcelPay && modelKind === 'confirmation' && !isBooking && ORDER_TITLE_RE.test(title);
    const isReceipt = modelKind === 'receipt' || localKind === 'receipt' || item.mail?.category === 'receipt'
      || (isNonParcelPay && (modelKind === 'order' || modelKind === 'confirmation' || Boolean(receiptAmount(`${title}\n${item.body || item.gist || ''}`))));

    // When unsure (e.g. generic confirmation with no clear booking/order cues), stay in Mail Priority.
    if (!isOrder && !isBooking && !isOrderConfirmation && !isReceipt) continue;

    const hasParcel = isOrder || isOrderConfirmation;
    const needsAction = needsPersonAttention(item, now, details?.[item.id]);

    if (hasParcel) {
      orderMailRecords.push(inspectOrderMail(item, now, needsAction, details?.[item.id]));
      continue;
    }

    if (isBooking) {
      const at = localBooking?.at;
      if (Number.isFinite(at)) {
        const bookingDay = localBooking.day || civil(at).day;
        // Bookings stay in Tracking only until their date has passed.
        if (bookingDay < todayDay) continue;
        // Today is ONLY for bookings happening today; future appointments (even if asking to confirm) belong in Bookings.
        const group = bookingDay === todayDay ? 'today' : 'bookings';
        const entry = {
          id: item.id,
          kind: 'booking',
          icon: 'ticket',
          title: localBooking.service || item.title || senderName(item),
          subtitle: bookingSubtitle(item, localBooking, todayDay, now),
          pickupCode: '',
          card: null,
          mailId: item.id,
          item,
          sortAt: at,
          group,
        };
        if (group === 'today') today.push(entry);
        else bookings.push(entry);
        if (!needsAction) markRouted(item, group);
        continue;
      }
      if (!Number.isFinite(item.publishedAt) || now - item.publishedAt <= BOOKING_WINDOW_MS) {
        const entry = {
          id: item.id,
          kind: 'booking',
          icon: 'ticket',
          title: item.title || senderName(item),
          subtitle: bookingSubtitle(item, null, todayDay, now),
          pickupCode: '',
          card: null,
          mailId: item.id,
          item,
          sortAt: item.publishedAt || now,
          group: 'bookings',
        };
        bookings.push(entry);
        if (!needsAction) markRouted(item, 'bookings');
      }
      continue;
    }

    if (isReceipt) {
      if (needsAction) {
        // Unpaid / overdue bill stays in Priority; only payments due today or overdue enter Tracking · Today.
        if (paymentIsDueToday(item, now, todayDay)) {
          today.push({
            id: item.id,
            kind: 'receipt',
            icon: 'receipt',
            title: item.title || senderName(item),
            subtitle: receiptSubtitle(item, now),
            pickupCode: '',
            card: null,
            mailId: item.id,
            item,
            sortAt: item.publishedAt || 0,
            group: 'today',
          });
        }
        continue;
      }
      const entry = {
        id: item.id,
        kind: 'receipt',
        icon: 'receipt',
        title: item.title || senderName(item),
        subtitle: receiptSubtitle(item, now),
        pickupCode: '',
        card: null,
        mailId: item.id,
        item,
        sortAt: item.publishedAt || 0,
        group: 'receipts',
      };
      receipts.push(entry);
      markRouted(item, 'receipts');
    }
  }

  // 2b. Merge mail-only order records (Rule 1: one order, one line), fold into any matching
  // Step 0/1 server order first so a delivered server card never shows a second raw-subject line,
  // then apply Rules 2 & 3 to remaining mail-only orders.
  const matchServerOrder = (rec) => {
    for (const srv of serverOrders) {
      const sameTracking = Boolean(rec.trackingNumber && srv.trackingNumber && rec.trackingNumber === srv.trackingNumber);
      const sameOrder = Boolean(rec.orderNumber && srv.orderNumber && rec.orderNumber === srv.orderNumber);
      const conflictingOrders = Boolean(rec.orderNumber && srv.orderNumber && rec.orderNumber !== srv.orderNumber);
      const conflictingTracking = Boolean(rec.trackingNumber && srv.trackingNumber && rec.trackingNumber !== srv.trackingNumber);
      const sameConversation = !conflictingOrders && !conflictingTracking && Boolean(rec.conversation && srv.conversation && rec.conversation === srv.conversation);
      const sameShopItem = !conflictingOrders && !conflictingTracking
        && rec.shopOrg && srv.shopOrg && rec.shopOrg === srv.shopOrg
        && sameItemOrSubject(rec.itemName, rec.subject, srv.itemName, srv.subject)
        && Math.abs(rec.publishedAt - srv.ts) <= SAME_SHOP_ITEM_WINDOW_MS;
      if (sameTracking || sameOrder || sameConversation || sameShopItem) return srv;
    }
    if (!rec.itemName && rec.rank < 5 && rec.shopOrg) {
      const single = serverOrders.filter((srv) => {
        if (srv.group !== 'delivered' || !srv.itemName || srv.shopOrg !== rec.shopOrg) return false;
        if (rec.orderNumber && srv.orderNumber && rec.orderNumber !== srv.orderNumber) return false;
        if (rec.publishedAt > srv.ts + 3_600_000) return false;
        return Math.abs(rec.publishedAt - srv.ts) <= SAME_MERCHANT_FOLD_MS;
      });
      if (single.length === 1) return single[0];
    }
    return null;
  };

  for (const rec of mergeOrderMailRecords(orderMailRecords)) {
    const matched = matchServerOrder(rec);
    if (matched) {
      let targetGroup = matched.group;
      if (!matched.closed && rec.delivered && matched.group !== 'delivered' && matched.entry) {
        const bucket = matched.group === 'today' ? today : matched.group === 'onTheWay' ? onTheWay : matched.group === 'receipts' ? receipts : null;
        if (bucket) {
          const idx = bucket.indexOf(matched.entry);
          if (idx >= 0) bucket.splice(idx, 1);
        }
        matched.entry.group = 'delivered';
        matched.entry.kind = 'parcel';
        matched.entry.icon = 'parcel';
        matched.entry.askArrived = false;
        matched.entry.parcel = { ...matched.entry.parcel, rank: 5, stageKnown: true, seller: matched.entry.parcel?.seller || '' };
        matched.entry.needsChoice = false;
        matched.entry.subtitle = [matched.entry.card?.tracker?.merchant || cleanShopLabel(senderName(rec.item), rec.addr || ''), 'Delivered']
          .filter((part, i, arr) => part && arr.indexOf(part) === i).join(' · ');
        delivered.push(matched.entry);
        matched.group = 'delivered';
        targetGroup = 'delivered';
      } else if (!matched.closed && matched.group === 'receipts' && recordHasShipment(rec) && matched.entry) {
        const idx = receipts.indexOf(matched.entry);
        if (idx >= 0) receipts.splice(idx, 1);
        const promoted = orderEntryFromRecord(rec, now, todayDay, notArrivedIds);
        if (promoted.group === 'today') today.push(promoted);
        else if (promoted.group === 'delivered') delivered.push(promoted);
        else onTheWay.push(promoted);
        matched.entry = promoted;
        matched.group = promoted.group;
        targetGroup = promoted.group;
      }
      for (const id of rec.mailIds) {
        const inboxItem = inboxById.get(id);
        if (inboxItem && !needsPersonAttention(inboxItem, now, details?.[id])) {
          markRouted(inboxItem, targetGroup);
        } else if (!inboxItem) {
          byMailId.set(id, { group: targetGroup, label: TRACKING_LABELS[targetGroup] || 'Tracking' });
        }
      }
      continue;
    }

    const entry = orderEntryFromRecord(rec, now, todayDay, notArrivedIds);
    if (!entry.expiredDelivered) {
      if (entry.group === 'today') today.push(entry);
      else if (entry.group === 'delivered') delivered.push(entry);
      else if (entry.group === 'receipts') receipts.push(entry);
      else onTheWay.push(entry);
    }
    for (const id of entry.mailIds) {
      const inboxItem = inboxById.get(id);
      if (inboxItem && !needsPersonAttention(inboxItem, now, details?.[id])) {
        markRouted(inboxItem, entry.group);
      }
    }
  }

  const collapsedToday = collapseTrackingEntries(today);
  const collapsedOnTheWay = collapseTrackingEntries(onTheWay).sort(byExpectedDay);
  bookings.sort((a, b) => a.sortAt - b.sortAt);
  receipts.sort((a, b) => b.sortAt - a.sortAt);
  routedItems.sort((a, b) => (b.publishedAt || 0) - (a.publishedAt || 0));

  const receiptsThisMonth = receipts.filter((entry) => {
    if (!Number.isFinite(entry.sortAt) || entry.sortAt <= 0) return false;
    const dt = new Date(entry.sortAt);
    return dt.getFullYear() === thisYear && dt.getMonth() === thisMonth;
  }).length;

  const hasAny = Boolean(
    collapsedToday.length || collapsedOnTheWay.length || bookings.length || receipts.length || returns.length || delivered.length,
  );

  const model = {
    today: collapsedToday,
    onTheWay: collapsedOnTheWay,
    bookings,
    receipts,
    receiptsThisMonth,
    returns,
    delivered,
    routedIds,
    routedItems,
    byMailId,
    hasAny,
  };
  if (cachedByAccount.size > 4) cachedByAccount.clear();
  cachedByAccount.set(account, { key: { items, tracking, account, details, notArrivedIds, minute }, model });
  return model;
}

export const trackingTodayCount = (state, now = Date.now()) => buildTrackingModel(state, now).today.length;
export const hasTrackingContent = (state, now = Date.now()) => buildTrackingModel(state, now).hasAny;
export const trackingLabelOf = (state, item, now = Date.now()) => (item?.id ? buildTrackingModel(state, now).byMailId.get(item.id)?.label || '' : '');
