/**
 * Plain-words rules (agent-first): sends sentences through `askAi('rule')` first via the shared
 * agent-first layer (cache, daily budget, timeout, privacy gate). `parseSentence` stays as the
 * offline fallback when the agent is absent, over budget, slow, or when private names appear.
 */
import { fits, sameName } from '../../../src/shared/moreLess/match.js';
import { contentHash, createAgentFirst } from '../ai/agent-first.mjs';
import { REWRITE } from './questions.mjs';

/** @typedef {import('../../../src/shared/moreLess/match.js').Fact} Fact */
/** @typedef {{ sources: { value: string, label: string }[], creators: string[], senders: string[] }} Names   Of everything the person has */

export const MAX_SENTENCE = 240;
const KINDS = [
  [/^(?:e-?mails?|mails?|messages?|letters?)\b/i, 'mail'], [/^(?:videos?|clips?|films?)\b/i, 'video'], [/^(?:podcasts?|episodes?|shows?)\b/i, 'podcast'],
  [/^(?:articles?|stories|story|reads?|pieces?)\b/i, 'reading'], [/^(?:posts?|toots?)\b/i, 'social'],
];
const EXCEPT_RE = /[,;]?\s+(?:unless|except(?:\s+(?:for|when|if|from))?|but\s+not|apart\s+from|other\s+than|only\s+if)\s+/i;
const NEVER_RE = /^(?:please\s+)?(?:never\b(?:\s+show(?:\s+me)?)?|(?:don['’]?t|do\s+not)\s+(?:ever\s+)?(?:show|want|send|give)(?:\s+me)?(?:\s+to\s+see)?|hide|no\s+more|stop(?:\s+showing(?:\s+me)?)?|block|no)\s+/i;
const LESS_RE = /^(?:please\s+)?(?:(?:show|give)\s+me\s+|i\s+want(?:\s+to\s+see)?\s+)?(?:less|fewer|not\s+so\s+(?:much|many))\s+/i;
const MORE_RE = /^(?:please\s+)?(?:(?:show|give)\s+me\s+|i\s+want(?:\s+to\s+see)?\s+)?more\s+/i;
const FILLER_RE = /^(?:(?:any|all|the|of|from|about|on|me|stuff|things|anything|everything|news|content)\s+)+/i;
const THIS_SOURCE_RE = /^(?:this|the|that)\s+(?:channel|source|podcast|show|feed|site|website|paper|magazine|newsletter|blog|account|publication)$/i;
const THIS_PERSON_RE = /^(?:this|the|that|same)\s+(?:presenter|host|writer|author|person|speaker|guest|creator|journalist|reporter)$/i;
const THIS_SENDER_RE = /^(?:this|the|that)\s+(?:sender|company|person|shop|address)$/i;
const THIS_TOPIC_RE = /^(?:this|the|that)\s+(?:topic|subject|theme)$/i;

/** What something is like, and not what it is about. Only its content can tell. */
const MANNER_RE = /\b(?:clickbait|advertis\w*|ads|adverts|promotions?|promotional|sponsored|sales\s+talk|gossip|rumou?rs|opinions?|interviews?|reviews?|recaps?|shouting|outrage|angry|boring|shallow|technical|listicles?)\b/i;

const clean = (text) => text.replace(/\s+/g, ' ').trim().replace(/[.!\s]+$/, '');
const withoutLead = (text) => clean(text).replace(/^(?:it(?:['’]s|\s+is|\s+was)?|they(?:['’]re|\s+are)?|that(?:['’]s|\s+is)?|there(?:['’]s|\s+is|\s+are)?|he(?:['’]s)?|she(?:['’]s)?)\s+/i, '').replace(/^(?:an?|the)\s+(?=\S)/i, '');

/**
 * @param {string} text
 * @param {{ names: Names, item?: any }} known   `item` is the open one, for "this channel"
 * @returns {{ effect: 'more' | 'less' | 'never', what: Fact[], about?: string, unless?: import('./book.mjs').Unless } | { problem: string }}
 *   `about` is the part that only the content of an item can tell
 */
export function parseSentence(text, { names, item }) {
  const sentence = clean(text);
  const parts = sentence.split(EXCEPT_RE);
  if (parts.length > 2) return { problem: 'Counterphase can keep one exception per rule. Write two rules.' };
  const effect = NEVER_RE.test(parts[0]) ? 'never' : LESS_RE.test(parts[0]) ? 'less' : MORE_RE.test(parts[0]) ? 'more' : null;
  if (!effect) return { problem: 'Start with “Less”, “Never” or “Don’t show me”, so that it is clear what should happen.' };
  const subject = clean(parts[0].replace({ never: NEVER_RE, less: LESS_RE, more: MORE_RE }[effect], ''));
  const what = readSubject(subject, { names, item });
  if ('problem' in what) return what;
  if (!parts[1]) return { effect, ...what };
  const unless = readException(parts[1], { names, item, isMail: what.what.some(({ by, value }) => by === 'sender' || (by === 'format' && value === 'mail')) });
  return 'problem' in unless ? unless : { effect, ...what, unless };
}

/** "long videos from Harbour Lab about boats" */
function readSubject(text, known) {
  const facts = [];
  let left = text.replace(FILLER_RE, '');
  const size = /^(long|short)\s+/i.exec(left);
  if (size) left = left.slice(size[0].length);
  const kind = KINDS.find(([pattern]) => pattern.test(left));
  if (kind) {
    facts.push({ by: 'format', value: kind[1] });
    left = left.replace(kind[0], '').trim();
  } else if (size) left = text.replace(FILLER_RE, '');
  if (kind && size) facts.push(size[1].toLowerCase() === 'long' ? { by: 'longer', value: { podcast: 59, video: 29 }[kind[1]] ?? 9 } : { by: 'shorter', value: { podcast: 11, video: 4 }[kind[1]] ?? 2 });
  left = readLength(left, facts);
  const isMail = kind?.[1] === 'mail';
  const split = /^(?:(?:that\s+(?:are|is|come)\s+)?(from|by|with|of|about|on)\s+)?(.*?)(?:\s+(about|on)\s+(.+))?$/i.exec(left);
  const [, lead = '', name = '', , topic] = split;
  if (name) {
    const problem = readName(name, { ...known, isMail, lead: lead.toLowerCase(), facts });
    if (problem) return problem;
  }
  if (topic) facts.push(isMail ? { by: 'words', value: [clean(topic)] } : { by: 'topic', value: clean(topic) });
  if (!facts.length) return { problem: 'Say what it is about: a source, a sender, a person, a topic or a kind of item.' };
  const about = facts.find(({ by }) => by === 'about');
  return { what: facts.filter(({ by }) => by !== 'about'), ...(about ? { about: about.value } : {}) };
}

/** "longer than 40 minutes" */
function readLength(text, facts) {
  const match = /\b(?:that\s+(?:are|is|take|last)\s+)?(longer\s+than|over|more\s+than|above|shorter\s+than|under|less\s+than|below)\s+(\d{1,3}|an?|two|three)\s*(minutes?|mins?|hours?|h)\b/i.exec(text);
  if (!match) return text;
  const count = { a: 1, an: 1, two: 2, three: 3 }[match[2].toLowerCase()] ?? Number(match[2]);
  facts.push({ by: /^(?:longer|over|more|above)/i.test(match[1]) ? 'longer' : 'shorter', value: count * (/^h/i.test(match[3]) ? 60 : 1) });
  return clean(text.replace(match[0], ' '));
}

/** Adds what a name stands for. Returns only a problem. */
function readName(name, { names, item, isMail, lead, facts }) {
  const needsItem = (is) => (is ? null : { problem: 'Open the item that you mean first, or write its name.' });
  const found = isMail || ['about', 'on'].includes(lead) ? null : findName(name, names);
  // "The Paper" can be what a source is called.
  if (found) return void facts.push(found);
  if (THIS_SOURCE_RE.test(name) && !isMail) {
    const problem = needsItem(item && item.kind !== 'mail' && item.sources);
    if (!problem) facts.push({ by: 'source', value: item.sources[0], label: item.sourceLabel });
    return problem;
  }
  if (THIS_SENDER_RE.test(name) && (isMail || item?.kind === 'mail')) {
    const problem = needsItem(item?.sender);
    if (!problem) facts.push({ by: 'sender', value: item.sender });
    return problem;
  }
  if (THIS_PERSON_RE.test(name)) {
    const problem = needsItem(item?.author);
    if (!problem) facts.push({ by: 'creator', value: item.author });
    return problem;
  }
  if (THIS_TOPIC_RE.test(name)) {
    const topic = item?.chips?.[0]?.label;
    if (topic) facts.push({ by: 'topic', value: topic });
    return needsItem(topic);
  }
  if (/^this\b/i.test(name)) return needsItem(false);
  if (isMail) return void facts.push(['about', 'on', 'with'].includes(lead) ? { by: 'words', value: [name] } : { by: 'sender', value: name });
  if (MANNER_RE.test(name)) facts.push(/** @type {any} */ ({ by: 'about', value: name }));
  else if (['about', 'on'].includes(lead) || (!lead && name.split(' ').length <= 3 && !facts.length)) facts.push({ by: 'topic', value: name });
  else if (['by', 'with'].includes(lead)) facts.push({ by: 'creator', value: name });
  else facts.push(/** @type {any} */ ({ by: 'about', value: name }));
  return null;
}

/** @param {string} name @param {Names} names @returns {Fact | null} */
export function findName(name, { sources, creators, senders }) {
  const source = sources.find(({ label }) => sameName(label, name));
  if (source) return { by: 'source', ...source };
  const creator = creators.find((one) => sameName(one, name));
  if (creator) return { by: 'creator', value: creator };
  const sender = senders.find((one) => sameName(one, name));
  return sender ? { by: 'sender', value: name } : null;
}

/** Of the exception only what is certain becomes a fact. The rest is judged from the content. */
function readException(text, { names, item, isMail }) {
  const said = withoutLead(text);
  const person = said.replace(/^(?:with|by|from|about)\s+/i, '');
  const unless = { text: said };
  const found = findName(clean(text).replace(/^(?:(?:it['’]?s|it\s+is|they\s+are|they['’]re)\s+)?(?:(?:with|by|from|about)\s+)?/i, ''), names) || findName(person, names);
  if (found) {
    // A presenter is not always named in what the feed sends, so a name that is missing is judged.
    return { ...unless, text: found.by === 'source' ? found.label : person, facts: [found], ...(found.by === 'creator' ? {} : { isPlain: true }) };
  }
  if (THIS_PERSON_RE.test(person) || (THIS_SENDER_RE.test(person) && !isMail)) {
    if (!item?.author) return { problem: 'Open the item that you mean first, or write its name.' };
    return { text: item.author, facts: [{ by: 'creator', value: item.author }] };
  }
  if (THIS_SOURCE_RE.test(person)) {
    if (!item?.sources) return { problem: 'Open the item that you mean first, or write its name.' };
    return { text: item.sourceLabel, facts: [{ by: 'source', value: item.sources[0], label: item.sourceLabel }], isPlain: true };
  }
  if (/^this\b/i.test(person)) return { problem: 'Open the item that you mean first, or write its name.' };
  const facts = [];
  const left = readLength(said, facts);
  const kind = KINDS.find(([pattern]) => pattern.test(said));
  if (facts.length && !left) return { ...unless, facts, isPlain: true };
  if (kind && !said.replace(kind[0], '').trim()) return { ...unless, facts: [{ by: 'format', value: kind[1] }], isPlain: true };
  const mentions = /^(?:the\s+)?(?:subject|title)\s+(?:says|has|contains|mentions)\s+["“']?(.+?)["”']?$/i.exec(said) || /^(?:with|says|mentions|contains)\s+["“'](.+?)["”']/i.exec(said);
  if (mentions) return { ...unless, facts: [{ by: 'words', value: [mentions[1]] }], isPlain: true };
  return unless;
}

/** Every name the person could mean. @param {any[]} items @returns {Names} */
export function collectNames(items) {
  const sources = new Map();
  const creators = new Set();
  const senders = new Set();
  for (const item of items) {
    if (item.kind === 'mail') {
      const name = (item.author || '').replace(/<[^>]*>\s*$/, '').trim();
      if (name) senders.add(name);
      const domain = item.sender?.split('@')[1];
      if (domain) for (const part of [domain, ...domain.split('.').slice(0, -1)]) senders.add(part);
    } else if (item.kind !== 'note' && item.kind !== 'event') {
      if (item.sources?.[0]) sources.set(item.sources[0], item.sourceLabel);
      if (item.author && !sameName(item.author, item.sourceLabel)) creators.add(item.author);
    }
  }
  return { sources: [...sources].map(([value, label]) => ({ value, label })), creators: [...creators], senders: [...senders] };
}

/** A rule is about mail, or could be. @param {{ what: Fact[] }} rule */
export const isAboutMail = ({ what }) => what.some(({ by, value }) => by === 'sender' || (by === 'format' && value === 'mail'));
/** Whether a rule with only these facts would hold for everything. */
export const isTooWide = ({ what, about }, items) => !about && what.length > 0 && items.length >= 10 && items.every((item) => what.every((fact) => fits(fact, item)));

/**
 * Agent-first plain-words rule parser.
 * Sends the sentence through `askAi('rule')` first (via the shared layer's cache, budget and timeout).
 * Falls back immediately to `parseSentence` when offline, absent, over budget, slow, or when
 * the sentence or open item is private / No AI.
 *
 * @param {string} text
 * @param {{ names: Names, item?: any, isFixed?: boolean }} known
 * @param {{
 *   askAi?: Function,
 *   agentFirst?: ReturnType<typeof createAgentFirst>,
 *   privateNames?: { areIn: (text: string) => boolean },
 *   timeoutMs?: number,
 * }} [options]
 */
export async function parseRuleAgentFirst(text, known, { askAi, agentFirst, privateNames, timeoutMs } = {}) {
  const isPrivateContext = Boolean(
    privateNames?.areIn(text)
    || known.item?.private
    || known.item?.isPrivate
    || known.item?.noAi
    || known.item?.ai === 'none'
    || known.item?.ai === 'no-ai',
  );
  // Privacy gate: private names or private / No AI items never leave this computer.
  if (isPrivateContext || known.isFixed || !askAi) {
    return { parsed: parseSentence(text, known), text, source: isPrivateContext ? 'private-local' : 'fallback', fallback: null };
  }

  const runner = agentFirst || createAgentFirst({ ...(timeoutMs !== undefined ? { timeoutMs } : {}) });
  const contentKey = {
    text: text.trim(),
    openKind: known.item?.kind || '',
    openSource: known.item?.sourceLabel || '',
    openAuthor: known.item?.author || '',
  };

  const outcome = await runner.run({
    area: 'rules',
    job: 'rule',
    scope: 'rule',
    cacheKey: contentHash(JSON.stringify(contentKey)),
    contentKey,
    allowWeakOrLocal: true,
    ask: async ({ signal }) => {
      const response = await askAi(
        'rule',
        { ids: [], systemPrompt: REWRITE.systemPrompt, prompt: REWRITE.prompt(text), schema: REWRITE.schema, signal },
        { isAsked: true, fallbackOnError: true },
      );
      return REWRITE.read(response?.text || '');
    },
    fallback: () => parseSentence(text, known),
  });

  if (outcome.source === 'fallback') {
    return { parsed: outcome.value, text, source: 'fallback', fallback: outcome.fallback };
  }

  const rewritten = typeof outcome.value === 'string' ? outcome.value : '';
  if (rewritten) {
    const parsedFromAgent = parseSentence(rewritten, known);
    if (!('problem' in parsedFromAgent)) {
      return { parsed: parsedFromAgent, text: rewritten, source: outcome.source, fallback: null };
    }
  }

  // Agent returned empty or unparseable rewrite; fall back to offline parser so valid explicit rules still work.
  return { parsed: parseSentence(text, known), text, source: 'fallback', fallback: null };
}
