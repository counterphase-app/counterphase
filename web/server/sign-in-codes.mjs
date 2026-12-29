/**
 * One-time sign-in and verification codes in mail, found here without any model and never sent to one.
 *
 * A code counts only beside words that say it is one (English, French, Spanish, German, Italian, as the Mac app's
 * categoriser recognised security mail), so order numbers, tracking numbers, amounts, dates and telephone numbers are
 * left alone. Everything that goes to a model passes `withoutSignInCodes`, and the last door before a model
 * (ai/jobs.mjs `dispatch`) also removes every code found recently, whatever path the text took.
 *
 * Sign-in links and pickup codes are held to the same rule: everything here that takes a code out takes them out too.
 */
import { ONE_TIME_URL } from '../src/shared/urlCredentials.js';

/** Words that announce a code, within the same sentence. */
const CODE_WORDS = String.raw`(?:verification|security|confirmation|sign[- ]?in|log[- ]?in|login|one[- ]time|single[- ]use|access|authentication|auth|2fa|otp|passcode|pass code|pin|code de (?:v[ée]rification|s[ée]curit[ée]|connexion|confirmation)|code (?:à usage unique|temporaire|unique)|votre code|ton code|c[óo]digo(?: de (?:verificaci[óo]n|seguridad|acceso))?|best[äa]tigungscode|sicherheitscode|anmeldecode|codice(?: di (?:verifica|sicurezza|accesso))?|code)`;
/** The code itself: 4 to 8 digits, possibly split once by a space or a dash, or 6 to 8 letters and digits with at least two digits. */
const CODE = String.raw`(?:\d{3,4}[ -]\d{3,4}|\d{4,8}|(?=[A-Z0-9]*\d[A-Z0-9]*\d)[A-Z0-9]{6,8})`;
/** What must not be read as a code even beside such words. */
const NOT_A_CODE = /^(?:19|20)\d{2}$/;
const BEFORE = new RegExp(String.raw`\b${CODE_WORDS}\b[^.\n\d]{0,40}?(?:is|est|es|ist|è|:|-|=)?\s*[«"“'(]?\s*(${CODE})(?![\w-])`, 'giu');
const AFTER = new RegExp(String.raw`(?<![\w-])(${CODE})\s*[»"”')]?\s*(?:is your|est votre|est ton|es tu|ist ihr|è il tuo)\b[^.\n]{0,40}?\b${CODE_WORDS}\b`, 'giu');
/** "Use 739201 to sign in." */
const TO_USE = new RegExp(String.raw`(?<![\w-])(${CODE})\s+(?:to (?:sign|log)[- ]?in|to verify|pour vous (?:connecter|identifier)|para (?:iniciar sesi[óo]n|verificar))(?!\p{L})`, 'giu');
/** Amounts, orders and parcels: a number right after these is never a code. */
const NEAR_NOT_CODE = /(?:order|commande|pedido|bestellung|ordine|tracking|suivi|parcel|colis|invoice|facture|ref(?:erence)?|n[o°º]\.?|#|€|\$|£|eur|usd|gbp|tel|phone|t[ée]l[ée]phone)\s*[:#]?\s*$/i;

const clean = (value) => String(value ?? '');
const digitsOf = (value) => value.replace(/[ -]/g, '');

function* codesIn(text) {
  for (const pattern of [BEFORE, AFTER, TO_USE]) {
    pattern.lastIndex = 0;
    for (const match of text.matchAll(pattern)) {
      const code = match[1];
      const at = match.index + match[0].lastIndexOf(code);
      if (NOT_A_CODE.test(code) || NEAR_NOT_CODE.test(text.slice(Math.max(0, at - 16), at))) continue;
      yield code;
    }
  }
}

/**
 * The code a mail carries, or null. @param {{ subject?: string, title?: string, text?: string, body?: string }} mail
 * @returns {{ code: string } | null}
 */
export function signInCodeOf(mail) {
  const subject = clean(mail?.subject ?? mail?.title);
  const text = clean(mail?.text ?? mail?.body ?? mail?.excerpt);
  for (const part of [subject, text]) {
    for (const code of codesIn(part)) return { code };
  }
  // "Enter this code to sign in." with the code on a line of its own below: only where the subject says what it is.
  if (SECURITY_SUBJECT.test(subject) && !OFFER.test(subject)) {
    const alone = ALONE.exec(text.slice(0, 2000))?.[1];
    if (alone && !NOT_A_CODE.test(alone)) return { code: alone };
  }
  return null;
}

/** A line that holds a code and nothing else. */
const ALONE = /^[^\S\n]*(\d{3}[ -]?\d{3}|\d{4,8})[^\S\n]*$/m;

/** A code that opens a parcel locker or collection point, only where it is named as one. */
const PICKUP = /(?<!\p{L})(?:(?:collection|pick[- ]?up|locker) (?:code|pin)|code de retrait|c[óo]digo de recogida|abholcode|codice (?:di )?ritiro)\s*(?:is|est|es|ist|è|:|#|-)?\s*((?=[A-Z0-9-]*\d)[A-Z0-9][A-Z0-9-]{2,10}[A-Z0-9])(?![\w-])/giu;

/** @param {string} text @returns {string} The pickup code, or ''. */
export function pickupCodeOf(text) {
  PICKUP.lastIndex = 0;
  return PICKUP.exec(clean(text))?.[1] || '';
}

const URL_RE = /\bhttps?:\/\/[^\s"'<>\\`]*[^\s"'<>\\`.,;:!?)\]}]/gi;
/** A subject, or the start of a text, that says the mail is there to sign in or to confirm an address with a link. */
const LINK_SUBJECT = /(?<!\p{L})(?:magic link|sign[- ]?in|log[- ]?in|(?:confirm|verify|activate) (?:your |my )?(?:new )?(?:e-?mail|account|address)|(?:e-?mail|account) (?:confirmation|verification)|lien de connexion|connexion|(?:confirmez|v[ée]rifiez|activez) (?:votre )?(?:adresse|compte|e-?mail)|anmeld(?:en|elink|ung)|best[äa]tigen sie|(?:e-?mail-adresse|konto) best[äa]tigen|inici(?:a|ar) sesi[óo]n|enlace de acceso|(?:confirma|verifica) tu (?:correo|cuenta)|accedi|(?:conferma|verifica) (?:il tuo |la tua )?(?:indirizzo|account|e-?mail))(?!\p{L})/iu;
const LINK_TEXT = /(?<!\p{L})(?:magic link|(?:sign|log)[- ]?in link|(?:click|tap|use|follow) [^.\n]{0,40}?(?:link|button) [^.\n]{0,30}?(?:sign|log)[- ]?in|(?:confirm|verify|activate) your (?:e-?mail|account|address)|lien de connexion|anmeldelink|enlace de acceso)(?!\p{L})/iu;
/** Words of the link or button itself. */
const ACTION = /(?<!\p{L})(?:sign(?: me)?[- ]?in|log(?: me)?[- ]?in|magic link|confirm|verify|activate|connexion|connecter|confirmer|confirmez|v[ée]rifier|anmelden|best[äa]tigen|iniciar sesi[óo]n|confirmar|verificar|accedi|conferma)(?!\p{L})/iu;
const NOT_THE_LINK = /unsubscribe|privacy|preferences|help|support|terms|d[ée]sabonn|abmelden|did(?: not|n['’]t)/i;
/** News of something that happened, which asks for nothing to be opened. */
const ALERT = /(?<!\p{L})(?:new (?:sign[- ]?in|log[- ]?in|device)|security alert|password (?:was )?(?:changed|reset)|reset (?:your )?password|forgot)(?!\p{L})/iu;
const CONFIRMS = /(?<!\p{L})(?:confirm|verif|activat|confirmez|v[ée]rifi|activez|best[äa]tig|confirma|conferma)/iu;

/** Whether a mail is there for its sign-in or confirmation link. Generous: it decides what is kept from a model. */
export function isSignInLinkMail(mail) {
  const subject = clean(mail?.subject ?? mail?.title);
  return LINK_SUBJECT.test(subject) || LINK_TEXT.test(clean(mail?.text ?? mail?.body ?? mail?.excerpt).slice(0, 1200));
}

/** The links of a mail with the words that stand for each: from the blocks of its HTML, and addresses written in its text. */
function linksOf(text, blocks) {
  const found = [];
  const words = (node) => (typeof node === 'string' ? node : Array.isArray(node) ? node.map(words).join('') : node?.alt || words(node?.c || ''));
  const visit = (node) => {
    if (Array.isArray(node)) node.forEach(visit);
    else if (node?.t === 'a' && node.href) found.push({ url: node.href, label: words(node.c) });
    else if (node?.c) visit(node.c);
  };
  visit(blocks || []);
  let before = '';
  for (const line of text.split('\n')) {
    for (const [url] of line.matchAll(URL_RE)) found.push({ url, label: `${line.replace(URL_RE, '').trim() || before}` });
    if (line.trim()) before = line;
  }
  return found.filter(({ url }) => /^https?:\/\//i.test(url));
}

/**
 * The one link a sign-in or address confirmation mail is about, for the person to open, or null: also when several links
 * could be it, because a wrong one is worse than none.
 * @param {{ subject?: string, title?: string, text?: string, body?: string, blocks?: any[], isReply?: boolean }} mail
 * @returns {{ url: string, kind: 'signin' | 'verify' } | null}
 */
export function signInLinkOf(mail) {
  const subject = clean(mail?.subject ?? mail?.title);
  const text = clean(mail?.text ?? mail?.body ?? mail?.excerpt).slice(0, 4000);
  if (mail?.isReply || REPLY.test(subject) || OFFER.test(subject) || ALERT.test(subject) || !isSignInLinkMail({ subject, text })) return null;
  const links = linksOf(text, mail?.blocks).filter(({ url, label }) => !NOT_THE_LINK.test(label) && !NOT_THE_LINK.test(url));
  let named = new Set(links.filter(({ label }) => ACTION.test(label)).map(({ url }) => url));
  if (!named.size) named = new Set(links.filter(({ url }) => ONE_TIME_URL.test(url)).map(({ url }) => url));
  if (named.size !== 1) return null;
  const [url] = named;
  const says = `${subject}\n${links.find((one) => one.url === url).label}`;
  return { url, kind: CONFIRMS.test(says) && !/sign[- ]?in|log[- ]?in|magic|connexion|anmeld|sesi[óo]n|accedi/i.test(says) ? 'verify' : 'signin' };
}

/** Whether a mail holds anything that is never sent to a model: a code, a pickup code, or a link that signs in. */
export function holdsSignInSecret(mail) {
  const text = clean(mail?.text ?? mail?.body ?? mail?.excerpt);
  return Boolean(signInCodeOf(mail) || pickupCodeOf(text) || isSignInLinkMail(mail) || (text.match(URL_RE) || []).some((url) => ONE_TIME_URL.test(url)));
}

/**
 * One field of a mail as a model or an agent may have it. In a mail that is there for its link, no address stays.
 * @param {string} value @param {boolean} isLinkMail  `isSignInLinkMail` of the whole mail
 */
export function withoutSignInSecrets(value, isLinkMail) {
  return withoutSignInCodes(isLinkMail ? clean(value).replace(URL_RE, '[link]') : value);
}

/**
 * Subjects of security mail, as the Mac app's categoriser recognised them (English, French, Spanish, German, Italian),
 * and the words of an offer, which make a "code" a discount instead.
 */
const SECURITY_SUBJECT = /(?<!\p{L})(?:verification|verify|security|one[- ]time|otp|2fa|two[- ]factor|sign[- ]?in|log[- ]?in|login|new device|password|passcode|code|confirm your (?:email|account)|v[ée]rification|s[ée]curit[ée]|connexion|mot de passe|c[óo]digo|verificaci[óo]n|inicio de sesi[óo]n|contrase[ñn]a|best[äa]tigungscode|sicherheitscode|anmeldung|anmeldecode|passwort|codice|accesso)(?!\p{L})/iu;
const STRONG_TEXT = /(?<!\p{L})(?:verification code|security code|sign[- ]?in code|log[- ]?in code|login code|one[- ]time (?:code|password|passcode)|confirmation code|code de (?:v[ée]rification|s[ée]curit[ée]|connexion|confirmation)|code à usage unique|c[óo]digo de (?:verificaci[óo]n|seguridad|acceso)|best[äa]tigungscode|sicherheitscode|anmeldecode|codice di (?:verifica|sicurezza|accesso))(?!\p{L})/iu;
const OFFER = /%|(?<!\p{L})(?:off|sale|save|discount|promo(?:tion)?|coupon|voucher|offers?|deals?|gift|r[ée]duction|soldes|remise|offres?|promo|bon d'achat|descuento|oferta|rabatt|gutschein|angebot|sconto|offerta)(?!\p{L})/iu;
const REPLY = /^\s*(?:re|aw|sv|antw|r|rif)\s*:/i;

/** Whether a subject says that it is security mail, and not an offer. */
export function isSecuritySubject(subject) {
  return SECURITY_SUBJECT.test(clean(subject)) && !OFFER.test(clean(subject));
}

/**
 * The code of a one-time sign-in or verification mail, for showing it to the person, or null. Stricter than
 * `signInCodeOf`: the subject says it is security mail (or the start of the text names the code), it is not a reply,
 * and it is not an offer.
 * @param {{ subject?: string, title?: string, text?: string, body?: string, excerpt?: string, isReply?: boolean }} mail
 */
export function signInMail(mail) {
  const subject = clean(mail?.subject ?? mail?.title);
  const text = clean(mail?.text ?? mail?.body ?? mail?.excerpt);
  if (mail?.isReply || REPLY.test(subject) || OFFER.test(subject)) return null;
  if (!SECURITY_SUBJECT.test(subject) && !STRONG_TEXT.test(text.slice(0, 400))) return null;
  const found = signInCodeOf({ subject, text: text.slice(0, 2000) });
  // "Your collection code" is for a locker, not for signing in.
  return found && found.code !== pickupCodeOf(`${subject}\n${text}`) ? found : null;
}

/** Recently found codes, for the last door before a model. Kept only in memory, for 30 minutes. */
const recent = new Map();
const KEEP_MS = 30 * 60_000;
let recentVersion = 0;
let cachedRecent = null;

function patternForCodes(codes) {
  const parts = [];
  const seen = new Set();
  for (const code of codes) {
    const loose = escape(code).replace(/\\?[ -]/g, '[ -]?');
    if (!seen.has(loose)) {
      seen.add(loose);
      parts.push(loose);
    }
    const bare = digitsOf(code);
    if (bare !== code && bare.length >= 4) {
      const escapedBare = escape(bare);
      if (!seen.has(escapedBare)) {
        seen.add(escapedBare);
        parts.push(escapedBare);
      }
    }
  }
  if (!parts.length) return null;
  parts.sort((a, b) => b.length - a.length);
  return new RegExp(`(?<![\\w-])(?:${parts.join('|')})(?![\\w-])`, 'g');
}

function recentPattern(at) {
  if (!recent.size) return null;
  if (cachedRecent && cachedRecent.version === recentVersion && at <= cachedRecent.minSeen + KEEP_MS) {
    return cachedRecent.regex;
  }
  const active = [];
  let minSeen = Infinity;
  let allActive = true;
  for (const [code, seen] of recent) {
    if (at - seen <= KEEP_MS) {
      active.push(code);
      if (seen < minSeen) minSeen = seen;
    } else {
      allActive = false;
    }
  }
  const regex = patternForCodes(active);
  if (allActive) cachedRecent = { version: recentVersion, minSeen, regex };
  return regex;
}

export function rememberSignInCode(code, at = Date.now()) {
  if (!code) return;
  const existed = recent.has(code);
  recent.set(code, at);
  let deleted = false;
  for (const [one, seen] of recent) {
    if (at - seen > KEEP_MS) {
      recent.delete(one);
      deleted = true;
    }
  }
  if (!existed || deleted) {
    recentVersion += 1;
    cachedRecent = null;
  } else if (cachedRecent && at < cachedRecent.minSeen) {
    cachedRecent = null;
  }
}

export function recentSignInCodesVersion() {
  return recentVersion;
}

const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const PLACEHOLDER = '[code]';

/**
 * The text without any sign-in code in it: found beside its words, or remembered.
 * @param {string} value @param {{ at?: number, placeholder?: (code: string) => string }} [options]   `placeholder` is what stands in for a code
 */
export function withoutSignInCodes(value, { at = Date.now(), placeholder = () => PLACEHOLDER } = {}) {
  const hide = (/** @type {string} */ code) => placeholder(code);
  let text = clean(value);
  if (!text) return text;
  // A link that signs in, and a code for a locker, by their own words.
  const own = (/** @type {string} */ secret, /** @type {string} */ word) => (placeholder(secret) === PLACEHOLDER ? word : placeholder(secret));
  text = text.replace(URL_RE, (url) => (ONE_TIME_URL.test(url) ? own(url, '[link]') : url))
    .replace(PICKUP, (whole, code) => whole.replace(code, () => own(code, PLACEHOLDER)));
  const localOnly = [];
  const seenLocal = new Set();
  for (const code of codesIn(text)) {
    if (seenLocal.has(code)) continue;
    seenLocal.add(code);
    const seen = recent.get(code);
    if (seen === undefined || at - seen > KEEP_MS) localOnly.push(code);
  }
  const recentRe = recentPattern(at);
  if (recentRe) {
    recentRe.lastIndex = 0;
    text = text.replace(recentRe, hide);
  }
  if (localOnly.length) {
    const localRe = patternForCodes(localOnly);
    if (localRe) text = text.replace(localRe, hide);
  }
  return text;
}
