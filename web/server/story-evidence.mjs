import { createHash } from 'node:crypto';
import { isGrokX } from '../src/shared/xPost.js';
import { socialNetworkOf } from '../src/places/feed/socialNetworks.js';
import { storyEligible } from '../src/places/feed/stories.js';

const STOP = new Set('about after again also been being could first from have into just more most only other over said some than that their them then there these they this those through very were what when where which while will with would your'.split(' '));
const digest = (text) => createHash('sha256').update(text).digest('hex');
const words = (text) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];

const POINT = /^(?:(?:first|second|third|fourth|fifth|finally)\b[,.:]?|(?:item|point|number)\s+(?:\d+|one|two|three|four|five)\b[,.:]?|\d{1,2}[.)])\s+/iu;
const TEASER = /\b(?:stay tuned|keep reading|stick around|before we (?:begin|get|start|dive)|welcome back|you (?:won't|will not) believe|let's (?:get started|dive in))\b/iu;
const PROMOTION = /\b(?:discount code|promo(?:tional)? code|coupon code|affiliate link|(?:use|enter|apply) (?:my|our|the) code|\d+% off|(?:buy|shop|subscribe|sign up) now|(?:like and subscribe|thanks for (?:reading|watching|listening)))\b/iu;
const FRAMING = /\b(?:in (?:this|today's) (?:post|article|video|episode)|(?:today|here) (?:i(?:'m| am| will)|we(?:'re| are| will)) (?:going to |here to )?(?:share|talk|show|cover)|(?:see|catch) you (?:next time|in the next))\b/iu;
const LIST_TITLE = /^(?:\d{1,2}|two|three|four|five|six|seven|eight|nine|ten)\s/iu;
const BOILERPLATE = /^the announcement was made at the (?:weekly|monthly|annual) meeting[.!]?$/iu;
const MAX_PASSAGES = 3;
const MAX_QUOTE = 420;
const rejected = (quote) => TEASER.test(quote) || PROMOTION.test(quote) || FRAMING.test(quote);
const normalise = (text) => text.replace(/\s+/gu, ' ').trim();
const GENERIC = new Set('three four five things thing need know reasons reason changes surprising find out'.split(' '));

function passagesOf(text, cues) {
  if (!cues?.some(({ timeSec, speaker }) => timeSec != null || speaker)) {
    return text.split(/\n+/u).flatMap((line) => line.split(/(?<!\b\d{1,2}\.)(?<=[.!?])\s+/u))
      .map((quote) => ({ quote: normalise(quote) }));
  }
  const passages = [];
  let passage;
  for (const cue of cues) {
    const nearby = passage && passage.speaker === cue.speaker
      && (cue.timeSec == null || cue.timeSec - (passage.endSec ?? passage.timeSec) <= 8);
    if (!nearby || POINT.test(cue.text) || passage.quote.length >= 55
      || passage.quote.length + cue.text.length >= MAX_QUOTE) {
      passage = { quote: cue.text, speaker: cue.speaker, timeSec: cue.timeSec, endSec: cue.endSec };
      passages.push(passage);
    } else {
      passage.quote += ' ' + cue.text;
      passage.endSec = cue.endSec;
    }
  }
  return passages.map(({ quote, speaker, timeSec }) => ({ quote, speaker, timeSec }));
}

function selectPassages(text, cues, title, bodyTitle) {
  const titleWords = words(title);
  const subjects = new Set(titleWords.filter((word) => word.length >= 4 && !STOP.has(word) && !GENERIC.has(word)));
  const seen = new Set();
  const ranked = passagesOf(text, cues).flatMap((passage, index) => {
    const { quote } = passage;
    const point = POINT.test(quote);
    const terms = words(quote);
    const key = terms.join(' ');
    if (quote.length < (point ? 24 : 40) || !/[\p{L}]/u.test(quote) || rejected(quote) || BOILERPLATE.test(quote)
      || (!bodyTitle && key === titleWords.join(' ')) || seen.has(key)) return [];
    seen.add(key);
    const overlap = [...new Set(terms.filter((word) => subjects.has(word)))].length;
    const concrete = /\b\d{2,}\b/u.test(quote) || /(?:[$£€]\d|\d%)/u.test(quote);
    const detail = /\b(?:I|we) (?:use|run|keep|set|move|put|make|save|schedule|switched|replaced|built|stopped|started)\b/iu.test(quote)
      || /\b(?:automatically|locally)\b/iu.test(quote);
    const score = (point ? 20 : 0) + overlap * 3 + (concrete ? 4 : 0) + (detail ? 2 : 0);
    const bounded = quote.length > MAX_QUOTE ? quote.slice(0, MAX_QUOTE - 1).replace(/\s+\S*$/u, '') + '…' : quote;
    return [{ passage: { ...passage, quote: bounded }, score, index }];
  }).sort((a, b) => b.score - a.score || b.index - a.index);
  const specific = ranked.filter(({ score }) => score > 0);
  const selected = LIST_TITLE.test(title) ? ranked : specific.length ? specific : ranked.slice(0, 1);
  const primary = selected.slice(0, MAX_PASSAGES);
  return {
    passages: primary.sort((a, b) => a.index - b.index).map(({ passage }) => passage),
    alternatives: ranked.filter((entry) => !primary.includes(entry)).slice(0, MAX_PASSAGES)
      .map(({ passage }) => passage),
  };
}

// Semantic selection is confined to full-content provenance already visible to automatic sorting.
export const hasStoryBody = (raw, kind = raw.kind) => raw.body && !isGrokX(raw) && (raw.storyBody || kind === 'social');

export function storyBodyRevision(raw) {
  if (!raw || !hasStoryBody(raw)) return null;
  const source = raw.sourceId || raw.feedUrl;
  if (!source) return null;
  return digest(JSON.stringify([source, raw.url, raw.title, raw.author, digest(raw.body)]));
}

export function verifiedStoryQuotes(quotes, sentText, body, continuation = '') {
  if (!Array.isArray(quotes) || !quotes.length || quotes.length > MAX_PASSAGES) return [];
  const original = normalise(body);
  const sent = normalise(sentText);
  const later = normalise(continuation);
  const valid = quotes.flatMap((quote) => {
    if (typeof quote !== 'string' || quote.length < 24 || quote.length > MAX_QUOTE) return [];
    const text = normalise(quote);
    return text.length >= 24 && !rejected(text) && original.includes(text) && (sent.includes(text) || later.includes(text)) ? [text] : [];
  });
  return [...new Set(valid)].sort((a, b) => original.indexOf(a) - original.indexOf(b));
}

const LAUNCH = /\b(?:launch(?:es|ed|ing)?|unveil(?:s|ed|ing)?|demo(?:s|ed)?|demonstrat(?:e[sd]?|ion))\b/iu;
const LAUNCH_SUBJECT = /(?:\b(?:[Uu]nveiled|[Ll]aunched)\s+(?:(?:the|its)\s+)?(\p{Lu}[\p{L}\p{N}]*)(?:\s+(\p{Lu}[\p{L}\p{N}]*))?|\p{Lu}[\p{L}\p{N}]*\s+(\p{Lu}[\p{L}\p{N}]*)\s+launch\b)/u;
const NAME_STOP = new Set('a an and as at but by for i in it of on or so the to we'.split(' '));
const SAME_DAY = 24 * 3600_000;

function launchReferences(text) {
  return text.slice(0, 24_000).split(/\n+|(?<=[.!?])\s+/u).filter((line) => LAUNCH.test(line)).flatMap((line) => {
    const names = new Set();
    const pairs = [];
    let previous;
    for (const word of line.matchAll(/\p{L}[\p{L}\p{N}]*/gu)) {
      const name = word[0].toLowerCase();
      if (name.length < 2 || !/^\p{Lu}/u.test(word[0]) || NAME_STOP.has(name) || STOP.has(name) || LAUNCH.test(name)) continue;
      names.add(name);
      if (previous && /^\s+$/u.test(line.slice(previous.end, word.index))) pairs.push([previous.name, name]);
      previous = { name, end: word.index + word[0].length };
    }
    const target = line.match(LAUNCH_SUBJECT)?.slice(1).filter(Boolean).at(-1)?.toLowerCase();
    return names.size >= 4 ? [{ names, pairs, target }] : [];
  });
}

function sameLaunch(left, right) {
  return left.some((a) => right.some((b) => {
    const shared = new Set([...a.names].filter((name) => b.names.has(name)));
    // A shared organiser and venue can host launches for different products.
    const target = a.target || b.target;
    return shared.size >= 4 && shared.has(target) && (!a.target || !b.target || a.target === b.target)
      && [...a.pairs, ...b.pairs].some(([first, second]) => shared.has(first) && shared.has(second));
  }));
}

export function createStoryEvidence() {
  const cache = new Map();
  const references = new WeakMap();
  // Transcript passages share the lifetime of the bounded source cache.
  const transcripts = new WeakMap();
  const prepare = (item, raw, loaded, selection) => {
    if (!storyEligible(item) || !raw || isGrokX(raw) || !item.sourceUrl) {
      cache.delete(item.id);
      return;
    }
    const source = raw.sourceId || raw.feedUrl;
    const body = loaded?.text || (hasStoryBody(raw, item.kind) ? raw.body : '');
    if (!body || !source) {
      cache.delete(item.id);
      return;
    }
    const transcript = loaded?.type === 'transcript';
    const previous = transcript ? transcripts.get(loaded) : cache.get(item.id);
    if (previous?.body === body && previous.source === source && previous.loaded === loaded && previous.title === item.title && previous.selection === selection) return previous.evidence;

    const text = body.trim();
    const model = !loaded && selection?.revision && selection.revision === storyBodyRevision(raw)
      ? verifiedStoryQuotes(selection.quotes, body, body).map((quote) => ({ quote }))
      : [];
    // Validated model selections take precedence over local fallback passages.
    const { passages, alternatives } = model.length
      ? { passages: model }
      : selectPassages(text, loaded?.cues, item.title, socialNetworkOf(item) === 'mastodon');
    let evidence;
    if (passages.length) {
      const terms = words(text.slice(0, 24_000)).filter((word) => word.length >= 4 && !STOP.has(word));
      const phrases = [...new Set(terms.slice(2).map((word, i) => digest(terms.slice(i, i + 2).concat(word).join(' ')).slice(0, 16)))].slice(0, 160);
      evidence = { ...passages[0], passages, type: loaded?.type || (item.kind === 'social' ? 'post' : 'feed'),
        ...(alternatives?.length ? { alternatives } : {}),
        source: digest(source), copy: digest(words(text).join(' ')), phrases };
      if (!item.extra?.warning) references.set(evidence, launchReferences(text));
    }
    const record = { source, body, loaded, selection, title: item.title, evidence };
    if (transcript) {
      cache.delete(item.id);
      transcripts.set(loaded, record);
    } else {
      cache.set(item.id, record);
      if (cache.size > 1000) cache.delete(cache.keys().next().value);
    }
    return evidence;
  };
  // Project only IDs already visible through this reader's door. The names stay here.
  prepare.localEvents = (items) => {
    const candidates = items.filter(({ publishedAt, storyEvidence }) =>
      Number.isFinite(publishedAt) && publishedAt > 0 && references.get(storyEvidence)?.length)
      .sort((a, b) => b.publishedAt - a.publishedAt);
    const pairs = new Map();
    for (const [index, item] of candidates.entries()) {
      for (let next = index + 1; next < candidates.length; next += 1) {
        const other = candidates[next];
        if (item.publishedAt - other.publishedAt > SAME_DAY) break;
        if (item.storyEvidence.source === other.storyEvidence.source
          || !sameLaunch(references.get(item.storyEvidence), references.get(other.storyEvidence))) continue;
        for (const [from, to] of [[item, other], [other, item]]) {
          if (!pairs.has(from.id)) pairs.set(from.id, []);
          pairs.get(from.id).push(to.id);
        }
      }
    }
    return pairs;
  };
  prepare.forget = ({ ids }) => ids.forEach((id) => cache.delete(id));
  return prepare;
}
