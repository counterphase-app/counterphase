/**
 * Counting: which feed items could be about one subject, because several sources started to use the same words. It only
 * finds groups. Whether one is about a real subject, and what that is called, is for the AI. See verdicts.mjs.
 */
import { cleanLine } from '../../text.mjs';

const DAY_MS = 86_400_000;
export const WINDOW_MS = DAY_MS;
export const WIDE_WINDOW_MS = 2 * DAY_MS;
export const RECENT_MS = WIDE_WINDOW_MS;
export const SPARSE_GROUPS = 3;
export const MIN_SOURCES = 2;
export const MIN_STORIES = 2;
export const MAX_GROUPS = 12;
/** How much more a day than before, when older baseline history exists. */
const MIN_RISE = 2.5;
const SAME = 0.5;
const WORD_RE = /[\p{L}\p{M}\p{N}]+(?:['’][\p{L}]+)?/gu;
const FEED_KINDS = ['reading', 'video', 'podcast', 'social'];

/** Words that say nothing about a subject, in the languages of most feeds. Short words never count. */
const GLUE = new Set(`a am an and any are as at be but by can day did do few for get got had has he her him his how i if in is it its let may me my new no nor not now of off on one or our out own per say she so the to too top two up us use via vs was way we who why yes yet you
about above after again against almost alone along already also although always among another around away back because been before behind being below best better between both bring brings came cannot come comes could days does doing done down during each early even ever every everyone everything fewer find finds first from full gets getting give gives goes going good great half have having here high home hour hours into itself just keep keeps know last later least left less like little long look looks made make makes making many maybe mean means might minutes more morning most much must near need needs never next night none nothing once only open other others over part people perhaps place rather read really right said same says second seem seems several shall should show shows since small some someone something soon start started starts still such take takes tell tells than that their them then there these they thing things think this those though three through time times today together told tomorrow toward turn turns twice under until upon used using very want wants watch week weeks well went were what when where whether which while whole whose will with within without woman work works world would year years yesterday your youre
according across added adds allow allows announced announces asked based became become becomes began begin behind believe build building built call called calls change changed changes claim claims close create created cut cuts despite died dies end ended ends expected explains face faces fall fell follow following follows former found grow growing grows head held help helps hold hit hits include includes including issue issues join kept kill killed kills large lead leader leaders leads leaving live lives lost major move moved moves moving number offer offers open opens order part pay plan plans point power push puts raise raises reach reached report reported reports rise rises rising role rule runs says sell sends sent series service sets shown side sign start state states stop stops story talk talks tested tests trying turned used user users ways whose win wins worked writes written
episode podcast video videos review interview newsletter update updates news live
aber alle allem allen aller alles auch beim bereits dann dass dein deine denn deren dich diese diesem diesen dieser dieses doch dort durch eben eine einem einen einer eines etwas euch euer fast gegen hatte haben hier ihre ihrem ihren ihrer immer jahr jahre jede jedem jeden jeder jetzt kann kein keine können könnte machen macht mehr mein meine menschen muss müssen nach neue neuen neuer nicht nichts noch nochmals oder ohne schon sehr sein seine seinem seinen seiner seit sich sind soll sollen sollte sondern über unser unsere unter viel viele vielen vier wann warum weil welche wenn werden wieder wird wurde wurden zeit zwei zwischen zum
ainsi alors après aussi autre autres avant avec avoir bien cela celle celui cette chez comme comment contre dans depuis deux donc elle elles encore entre être fait faire leur leurs mais même moins notre nous parce pendant plus pour pourquoi quand quel quelle quoi sans ses sont sous sur tous tout toute toutes très trop votre vous
allo alla anche ancora anni anno avere altri altro come con cosa così dalla dalle degli della delle dello dopo dove dove essere fare hanno molto nella nelle nello nostro ogni perché più prima quando quanto quella quelle quello questa queste questi questo senza sono sopra sotto stato sulla sulle tutti tutto una
ahora algo antes años aquí cada como cómo contra cual cuando desde donde dónde durante ella ellos entre esta está están este esto estos hace hacer hasta para pero porque puede que sido sin sobre solo también tanto tiene todo todos tras una unos
aan alles andere altijd deze door echt een geen goed haar hebben heeft hier hoe hun jaar kan komt kunnen maar meer met mijn moet naar niet nieuwe nog ons onze ook over onder sinds toch tussen uit van veel voor waar waarom wanneer want wat weer wordt worden zijn zich zoals zonder`.split(/\s+/));

/** Broad single words that belong inside pairs ("stock market") but never seed a topic alone. */
const GENERIC_SEEDS = new Set([
  'market', 'industry', 'business', 'company', 'product', 'service', 'system', 'feature',
  'device', 'model', 'world', 'global', 'country', 'state', 'policy', 'report', 'study',
  'update', 'version', 'release', 'launch', 'price', 'cost', 'growth', 'deal', 'plan',
]);

const clean = (word) => word.toLowerCase().replace(/['’]s?$/, '');
/** “Lamps” and “lamp” are one word. */
export const stem = (word) => (word.length > 5 ? word.replace(/(?:es|s|en|n)$/, '') : word.replace(/s$/, ''));
/** Also “G20”, and a year. Other numbers say nothing. */
const isWord = (word) => (/^\p{N}+$/u.test(word) ? word.length === 4 : /\p{N}/u.test(word) ? word.length > 2 : word.length >= 4) && !GLUE.has(word);

const isUpper = (ch) => ch !== ch.toLowerCase() && ch === ch.toUpperCase();
const isLetter = (ch) => /\p{L}/u.test(ch);
const isStrongName = (raw) => {
  const letters = [...raw].filter(isLetter);
  const hasDigits = /\p{N}/u.test(raw);
  if (!letters.length) return false;
  const mixed = letters.slice(1).some(isUpper);
  const acronym = letters.length >= 2 && letters.every(isUpper);
  const alnum = letters.length > 0 && hasDigits;
  return mixed || acronym || alnum;
};
const startsUpper = (raw) => {
  const first = [...raw].find(isLetter);
  return Boolean(first && isUpper(first));
};

/** The telling words of a text, in the form in which they are compared. @param {string} text */
export const tellingWords = (text) => (text.match(WORD_RE) || []).map(clean).filter(isWord).map(stem);

/** The words and pairs of words of one item, noting whether each is a proper name or a pair. */
function termsOf({ title, gist = '' }) {
  /** @type {Map<string, { isName: boolean, isPair: boolean }>} */
  const terms = new Map();
  const add = (key, isName, isPair) => {
    const prev = terms.get(key);
    if (!prev) terms.set(key, { isName, isPair });
    else if (isName && !prev.isName) terms.set(key, { isName: true, isPair: prev.isPair });
  };
  for (const text of [title, gist]) {
    if (!text) continue;
    const allTokens = text.match(WORD_RE) || [];
    const real = allTokens.filter((token) => {
      const lower = clean(token);
      return !/^\p{N}+$/u.test(lower) && !GLUE.has(lower) && !GLUE.has(stem(lower));
    });
    const capitals = real.filter(startsUpper).length;
    const titleCase = real.length >= 3 && capitals / real.length > 0.6;
    // A pair never crosses the end of a sentence.
    for (const part of text.split(/[.,:;!?()"“”…|]+|\s[-–—]\s/)) {
      let before = '';
      let beforeName = false;
      for (const token of part.match(WORD_RE) || []) {
        const word = clean(token);
        const pureNumber = /^\p{N}+$/u.test(word);
        const name = !pureNumber && !GLUE.has(word) && !GLUE.has(stem(word)) && (isStrongName(token) || (startsUpper(token) && !titleCase));
        const allowed = isWord(word) || (name && word.length >= 2);
        const key = allowed ? stem(word) : '';
        if (key) add(key, name, false);
        if (key && before && before !== key) add(`${before} ${key}`, beforeName || name, true);
        before = key;
        beforeName = name;
      }
    }
  }
  return terms;
}

export const isRecent = ({ publishedAt }, now, windowMs = RECENT_MS) => publishedAt <= now + 3_600_000 && now - publishedAt <= windowMs;
/** Places where everybody has their own feed at the same address. */
const SHARED_HOSTS = ['youtube.com', 'reddit.com', 'medium.com', 'feedburner.com', 'google.com', 'github.com', 'github.io', 'bsky.app', 'acast.com', 'anchor.fm', 'libsyn.com', 'simplecast.com', 'megaphone.fm', 'buzzsprout.com', 'soundcloud.com', 'transistor.fm', 'captivate.fm', 'podbean.com', 'spreaker.com', 'omnycontent.com', 'rsshub.app', 'tumblr.com'];
function publisherOf(feedUrl, kind) {
  const host = URL.parse(feedUrl)?.hostname.replace(/^(?:www|feeds?|rss)\d*\./, '');
  return !host || kind === 'social' || SHARED_HOSTS.some((one) => host === one || host.endsWith(`.${one}`)) ? feedUrl : host;
}
/** Two feeds can have the same name, and several feeds of one site are one source. */
export const sourceOf = ({ feedUrl, sourceId, sourceLabel, kind }) => (feedUrl && publisherOf(feedUrl, kind)) || sourceId || sourceLabel;
export const sourcesOf = (items) => new Set(items.map(sourceOf)).size;
const newest = (items) => [...items].sort((a, b) => b.publishedAt - a.publishedAt || a.id.localeCompare(b.id));

/** @typedef {{ key: string, items: any[] }} Group   The newest item first */

function findInWindow(usable, now, windowMs, { max = MAX_GROUPS, refine = (items) => items } = {}) {
  /** @type {Map<string, { recent: any[], older: number, isName: boolean, isPair: boolean }>} */
  const found = new Map();
  const older = usable.filter((item) => now - item.publishedAt > windowMs);
  for (const item of usable) {
    const inWindow = isRecent(item, now, windowMs);
    for (const [key, meta] of termsOf(item)) {
      const term = found.get(key) || { recent: [], older: 0, isName: false, isPair: meta.isPair };
      if (meta.isName) term.isName = true;
      found.set(key, term);
      if (inWindow) term.recent.push(item);
      else term.older += 1;
    }
  }
  const oldest = older.reduce((least, { publishedAt }) => Math.min(least, publishedAt), now);
  const olderDays = Math.min(14, Math.max(1, (now - windowMs - oldest) / DAY_MS));
  const windowDays = Math.max(1, windowMs / DAY_MS);

  const candidates = [];
  for (const [key, term] of found) {
    if (!term.isPair && !term.isName && GENERIC_SEEDS.has(key)) continue;
    const sources = sourcesOf(term.recent);
    const needed = term.isPair || term.isName ? MIN_SOURCES : MIN_SOURCES + 1;
    if (sources < needed || term.recent.length < MIN_STORIES) continue;
    const rise = (term.recent.length / windowDays) / (term.older / olderDays + 0.15);
    if (term.older > 0 && rise < MIN_RISE) continue;
    const weight = term.isPair ? 1.8 : term.isName ? 1.3 : 1;
    candidates.push({ key, items: newest(term.recent), score: sources * Math.min(rise, 12) * weight });
  }
  candidates.sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));
  /** @type {Group[]} */
  const groups = [];
  for (const { key, items: list } of candidates) {
    if (groups.length === max) break;
    const items = refine(list);
    if (items.length && !groups.some((other) => isSame(other.items.map(({ id }) => id), items.map(({ id }) => id)))) groups.push({ key, items });
  }
  return groups;
}

const usableOf = (items, now) => items.filter((item) => FEED_KINDS.includes(item.kind) && !item.private && !item.hiddenBy && Number.isFinite(item.publishedAt) && item.publishedAt <= now + 3_600_000);

/** The words of a title, and which of them stand side by side in it. */
function titleWords(item) {
  const words = tellingWords(item.title || '');
  return { words: new Set(words), pairs: new Set(words.slice(1).map((word, at) => `${words[at]} ${word}`)) };
}

/**
 * Whether two titles tell of one subject without an AI to say so: three telling words in common, or, looser, two. A fixed
 * expression ("prime minister", "artificial intelligence") is one thing they share, so two words side by side in both don't do.
 */
function tellTheSame(a, b, isLoose) {
  const shared = [...a.words].filter((word) => b.words.has(word));
  if (shared.length >= 3) return true;
  if (!isLoose || shared.length < 2) return false;
  const [one, other] = shared;
  return ![`${one} ${other}`, `${other} ${one}`].some((pair) => a.pairs.has(pair) && b.pairs.has(pair));
}

/** Of a group that shares a word: the most sources around one title that tells the same as the others. Empty without two sources. */
function closest(items, wordsOf, isLoose) {
  let best = [];
  for (const item of items) {
    const near = items.filter((other) => other === item || tellTheSame(wordsOf(item), wordsOf(other), isLoose));
    if (sourcesOf(near) > sourcesOf(best) || (sourcesOf(near) === sourcesOf(best) && near.length > best.length)) best = near;
  }
  return sourcesOf(best) >= MIN_SOURCES ? best : [];
}

/**
 * The name of a counted topic: the words that its titles share, as one of them has them. The words that all share; when
 * that is fewer than two, those that the two closest titles of two sources share.
 */
function sharedName(items, wordsOf) {
  const common = (list) => [...wordsOf(list[0]).words].filter((word) => list.every((item) => wordsOf(item).words.has(word)));
  let shared = common(items);
  if (shared.length < 2) {
    shared = items.flatMap((a) => items.filter((b) => sourceOf(a) !== sourceOf(b)).map((b) => common([a, b])))
      .reduce((best, one) => (one.length > best.length ? one : best), []);
  }
  if (shared.length < 2) return '';
  const names = items.map((item) => {
    const tokens = String(item.title || '').match(WORD_RE) || [];
    const seen = new Set();
    const at = tokens.flatMap((token, index) => {
      const [word] = tellingWords(token);
      if (!shared.includes(word) || seen.has(word)) return [];
      seen.add(word);
      return [index];
    });
    return { words: at.map((index) => tokens[index]), span: at.at(-1) - at[0] };
  }).filter(({ words }) => words.length === shared.length);
  const best = names.sort((a, b) => a.span - b.span)[0];
  if (!best) return '';
  const name = cleanLine(best.words.join(' '), 90);
  return name[0].toUpperCase() + name.slice(1);
}

export const MORE_TOPICS = 8;
/**
 * Topics by counting alone, over everything there is, to stand under those of the AI. It has to be sure of itself: the
 * titles tell the same. `reserve` topics are only for a page with fewer than three: two days in place of one, then looser.
 * @param {any[]} items   Of the agents' door @param {number} now
 * @returns {{ key: string, name: string, ids: string[], asked: string[], reserve?: true }[]}
 */
export function countTopics(items, now) {
  const usable = usableOf(items, now);
  const cache = new Map();
  const wordsOf = (item) => cache.get(item.id) || cache.set(item.id, titleWords(item)).get(item.id);
  const out = [];
  for (const [windowMs, isLoose] of [[WINDOW_MS, false], [WIDE_WINDOW_MS, false], [WIDE_WINDOW_MS, true]]) {
    const isReserve = windowMs !== WINDOW_MS || isLoose;
    if (isReserve && out.length >= SPARSE_GROUPS) break;
    for (const { key, items: list } of findInWindow(usable, now, windowMs, { max: MORE_TOPICS, refine: (found) => closest(found, wordsOf, isLoose) })) {
      const ids = list.map(({ id }) => id);
      if (out.length >= MORE_TOPICS || out.some((other) => isSame(other.ids, ids))) continue;
      const name = sharedName(list, wordsOf);
      if (!name) continue;
      out.push({ key, name, ids, asked: ids, ...(isReserve ? { reserve: true } : {}) });
    }
  }
  return out;
}

/**
 * Looks at the last 24 hours first, and widens to 48 hours when fewer than 3 groups are found.
 * @param {any[]} items   Of the agents' door, as the list has them @param {number} now
 * @returns {Group[]} The widest and newest first
 */
export function findGroups(items, now) {
  const usable = usableOf(items, now);
  const narrow = findInWindow(usable, now, WINDOW_MS);
  if (narrow.length >= SPARSE_GROUPS) return narrow;
  const wide = findInWindow(usable, now, WIDE_WINDOW_MS);
  return wide.length >= narrow.length ? wide : narrow;
}

/** Two names for the same stories. @param {string[]} a @param {string[]} b */
export const isSame = (a, b) => b.filter((id) => a.includes(id)).length / Math.min(a.length, b.length) >= SAME;
