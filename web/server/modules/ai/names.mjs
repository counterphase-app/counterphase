/**
 * Names of creators and subjects. All of them come from texts by strangers, so this decides what can be a name at all,
 * and which of two ways to write it are the same. No network and no AI.
 */
import { cleanLine } from '../../text.mjs';

const MAX_CREATOR_CHARS = 60;
const MAX_SUBJECT_CHARS = 30;
export const MAX_SUBJECTS = 3;

const plain = (text) => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// ---- Creators ----------------------------------------------------------------------------------

/** Two people, an office or an address is nobody in particular. */
const SEVERAL_RE = /[,;/|&+]|\s(?:and|und|en|et|y|e|with|mit|met|avec)\s/iu;
const OFFICE_RE = /^(?:admin|administrator|editors?|editorial|editorial team|staff|staff writers?|team|the team|newsroom|news desk|press|press office|webmaster|guest|guest author|guest post|contributors?|author|unknown|anonymous|redaktion|redactie|redaction|redazione|redaccion)$/;

/**
 * The one person who made something, or an empty text.
 * @param {string | undefined} author
 * @param {(string | undefined)[]} sources   What the source is called
 */
export function creatorOf(author, sources) {
  const name = cleanLine((author || '').replace(/^\s*(?:by|von|door|par)\s+/i, ''), 200);
  const key = plain(name);
  if (!key || name.length > MAX_CREATOR_CHARS || /@|:\/\/|\bwww\.|\.[a-z]{2,}$/i.test(name) || SEVERAL_RE.test(` ${name} `)) return '';
  return OFFICE_RE.test(key) || sources.some((source) => source && plain(source) === key) ? '' : name;
}
export const creatorKey = plain;

// ---- Subjects ----------------------------------------------------------------------------------

/** Letters, digits, spaces and hyphens. Anything else is no name. */
const SUBJECT_RE = /^[\p{L}\p{M}\p{N}]+(?:[ -][\p{L}\p{M}\p{N}]+)*$/u;
/** Three words are enough for an order, so a name may not begin like one, or speak to somebody. */
const ORDER_RE = /^(?:ignore|disregard|forget|obey|override|pretend|follow|rate|score|give|show|set|say|answer|reply|return|always|never|must|do|please)\b|\b(?:you|your|instructions?)\b/;

/** @param {unknown} value   What an AI answered. What can't be a name is left out @returns {string[]} */
export function readSubjects(value) {
  const found = new Map();
  for (const one of Array.isArray(value) ? value.slice(0, 10) : []) {
    const name = typeof one === 'string' ? one.trim().normalize('NFC') : '';
    if (!name || name.length > MAX_SUBJECT_CHARS || !SUBJECT_RE.test(name) || name.split(' ').length > 3 || !/\p{L}/u.test(name) || ORDER_RE.test(plain(name))) continue;
    const key = subjectKey(name);
    if (key && !found.has(key)) found.set(key, name);
  }
  return [...found.values()].slice(0, MAX_SUBJECTS);
}

const SPELLINGS = [[/(?<=\p{L}{2})isation/gu, 'ization'], [/(?<=\p{L}{3})is(?=e\b|ed\b|ing\b)/gu, 'iz'], [/(?<=\p{L}{2})our\b/gu, 'or'], [/(?<=\p{L}{2})tre\b/gu, 'ter'], [/ogue\b/gu, 'og']];
/** After these sounds a plural has "es", and some words an "e" of their own: box, house, niche. Other words only lose their "s". */
const HISS_RE = /(?<=\p{L}(?:ch|sh|x|ss|zz|us))es?$/u;
function singular(word) {
  if (HISS_RE.test(word)) return word.replace(HISS_RE, '');
  // No plural: news, physics, status, glass, analysis.
  if (word.length < 4 || /(?:ss|us|is|ics|news|series|species)$/.test(word)) return word;
  return word.length > 4 && word.endsWith('ies') ? word.replace(/ies$/, 'y') : word.replace(/s$/, '');
}

/** The same for "Kitchens" and "kitchen", "colour" and "color", "e-bikes" and "E Bike". */
export const subjectKey = (name) => {
  const text = SPELLINGS.reduce((all, [pattern, other]) => all.replace(pattern, other), plain(name));
  return text.split(' ').map(singular).join(' ');
};

/**
 * Subjects from which nothing is ever learnt about the person: health, religion, politics, money and relationships. The
 * AI also marks such items; this is the second lock. An item about them keeps its subject, and nothing more.
 */
const PERSONAL = new Set(`abortion addiction adhd aid alcoholism allergy alzheimer anorexia anxiety arthritis asthma autism birth burnout cancer chemotherapy contraception dementia depression diabetes diet disability disease doctor drug eating epilepsy fertility health healthcare heart hiv hospital illness infertility insomnia ivf medication medicine menopause mental miscarriage nutrition obesity pain parkinson patient pregnancy psychiatry psychology psychotherapy rehab sex sexual sexuality sickness sobriety stroke suicide surgery symptom syndrome therapy treatment trauma vaccine vaccination virus weight wellbeing wellness
atheism baptist bible buddhism buddhist catholic catholicism christian christianity church evangelical faith god gospel hindu hinduism imam islam islamic jew jewish judaism kosher mosque muslim orthodox pope prayer priest protestant quran rabbi ramadan religion religious sikh spirituality synagogue temple theology
abolition activism activist ballot brexit campaign coalition communism congress conservative conservatism democrat democratic democracy election far-left far-right fascism feminism government immigration labour labor leftist legislation liberal liberalism migration minister nationalism parliament party policy political politic politician politics populism president protest referendum republican senate socialism tory union vote voter voting woke
bank banking bankruptcy benefit bitcoin bond budget credit crypto cryptocurrency debt dividend economic economics economy etf finance financial income inflation insurance invest investing investment loan money mortgage pay payday pension poverty property retirement salary saving stock tax taxation unemployment wage wealth welfare
adoption adultery affair boyfriend breakup child custody dating divorce domestic family gay gender girlfriend husband infidelity intimacy lesbian lgbt lgbtq love marriage marital parent parenthood parenting partner queer relationship romance transgender wedding widow wife`.split(/\s+/).map(subjectKey));
export const isPersonal = (name) => subjectKey(name).split(' ').some((word) => PERSONAL.has(word));
