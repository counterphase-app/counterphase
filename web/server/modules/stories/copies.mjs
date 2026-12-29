/** Local evidence for copies of one publication. Topic and event similarity are deliberately separate. */
import { elementsIn, parseHtml, textIn } from '../reading/html-tree.mjs';

const HOURS = 3600_000;
const SHORTENERS = new Set(['t.co', 'bit.ly', 'tinyurl.com', 'buff.ly', 'ow.ly', 'lnkd.in', 'ift.tt', 'trib.al']);
const TRACKING = /^(?:utm_.+|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|igshid|mkt_tok|_hsenc|_hsmi)$/i;
const CORRECTION = /\b(?:correction|corrigendum|retraction|fact[- ]check|clarification|updated|update)\b/i;
const words = (text = '') => text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];

export function storyUrl(value) {
  if (typeof value !== 'string' || value.length > 4096) return '';
  try {
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return '';
    const host = url.hostname.replace(/^www\./, '').replace(/\.$/, '');
    const path = url.pathname.replace(/\/+$/, '');
    if (SHORTENERS.has(host) || /(?:^|\/)(?:click|track|redirect|ls\/click|cl0)(?:\/|$)/i.test(path)) return '';
    for (const key of [...url.searchParams.keys()]) if (TRACKING.test(key)) url.searchParams.delete(key);
    url.searchParams.sort();
    if (!path && !url.search || /^(?:\/index\.(?:html?|php)|\/home)$/i.test(path) && !url.search) return '';
    const fragment = /^#(?:!|\/)/.test(url.hash) ? url.hash : '';
    return host + (url.port ? ':' + url.port : '') + path + url.search + fragment;
  } catch {
    return '';
  }
}

function localRedirect(value) {
  if (typeof value !== 'string' || value.length > 4096) return '';
  try {
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return '';
    const host = url.hostname.replace(/^www\./, '');
    const path = url.pathname;
    return SHORTENERS.has(host) || /(?:^|\/)(?:click|track|redirect|ls\/click|cl0)(?:\/|$)/i.test(path)
      ? 'redirect:' + url.href : '';
  } catch {
    return '';
  }
}

const boilerplate = /\b(?:unsubscribe|preferences|view (?:in|on) (?:your )?(?:browser|web)|privacy policy|terms of (?:use|service)|share (?:this|on)|forward to|follow us|sign up|manage subscription)\b/i;
const cleanTail = (url) => url.replace(/[.,;!?\])]+$/, '');

export function storyLinks(text = '', html = '', preview = '') {
  const links = new Map();
  const add = (url) => {
    const key = storyUrl(url);
    if (typeof url === 'string' && /^https?:\/\//i.test(url) && url.length <= 4096 && !links.has(key || url)) links.set(key || url, url);
  };
  add(preview);
  if (html) {
    for (const node of elementsIn(parseHtml(html.slice(0, 200_000)))) {
      if (node.name !== 'a' || !node.attrs.href) continue;
      const label = textIn(node).trim();
      if (label && !boilerplate.test(label)) add(node.attrs.href);
    }
  } else {
    for (const match of (text ?? '').slice(0, 40_000).matchAll(/https?:\/\/[^\s<>"']+/gi)) add(cleanTail(match[0]));
  }
  return [...links.values()].slice(0, 32);
}

const NO_PHRASES = new Uint32Array(0);

/**
 * Every five words in a row, each as one number, in order and once. The words themselves took up to 230 KB of memory for
 * a long article, and every article has them for as long as it is kept.
 */
function shingles(body) {
  const terms = words(body.slice(0, 18_000));
  if (terms.length < 100) return NO_PHRASES;
  const codes = terms.map((term) => {
    let code = 0x811c9dc5;
    for (let i = 0; i < term.length; i += 1) code = Math.imul(code ^ term.charCodeAt(i), 0x01000193);
    return code;
  });
  const phrases = new Uint32Array(codes.length - 4);
  for (let i = 0; i < phrases.length; i += 1) {
    let code = 0;
    for (let n = i; n < i + 5; n += 1) {
      code = Math.imul(code ^ codes[n], 0x9e3779b1);
      code ^= code >>> 15;
    }
    phrases[i] = code;
  }
  return phrases.sort().filter((code, i, all) => !i || code !== all[i - 1]);
}

function commonPhrases(a, b) {
  let common = 0;
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i] === b[j]) common += 1;
    const from = a[i];
    if (from <= b[j]) i += 1;
    if (b[j] <= from) j += 1;
  }
  return common;
}

function describe(item, article) {
  const kind = item.kind || 'reading';
  if (!['reading', 'social', 'mail'].includes(kind) || kind === 'mail' && !item.storyMail
    || item.extra?.warning || CORRECTION.test(item.title)) return null;
  const body = article?.text || item.body || '';
  const full = Boolean(article?.text || item.storyBody || kind === 'mail' && body.length >= 900);
  const original = storyUrl(item.url);
  const authorText = item.extra?.postText || body;
  const linkKeys = (urls) => [...new Set(urls.map((url) => storyUrl(url) || localRedirect(url) || url))];
  const links = kind === 'mail' ? linkKeys(item.storyMail.links)
    : kind === 'social' && words(authorText.replace(/https?:\/\/\S+/gi, '')).length <= 45
      ? linkKeys(storyLinks(authorText, '', item.extra?.link?.url)) : [];
  const resolved = storyUrl(article?.finalUrl);
  const own = [...new Set([original, resolved && localRedirect(item.url), resolved, storyUrl(article?.canonical)].filter(Boolean))];
  const title = words(item.title);
  const phrases = full && kind === 'reading' ? shingles(body) : NO_PHRASES;
  // A deterministic sample of five-word phrases keeps candidate lookup bounded.
  const probes = [...phrases.subarray(0, 12)];
  const titleKeys = kind === 'reading' && title.length >= 8 ? [title.slice(0, 5).join(' '), title.slice(-5).join(' ')] : [];
  return {
    id: item.id, item, kind, own, links, full, length: body.length, title, phrases,
    keys: [...new Set([...own, ...links].map((url) => 'url:' + url).concat(titleKeys.map((key) => 'title:' + key), probes.map((key) => 'text:' + key)))],
  };
}

function sameArticle(a, b) {
  const aSource = a.item.sourceId || a.item.feedUrl;
  const bSource = b.item.sourceId || b.item.feedUrl;
  if (aSource === bSource && a.item.guid !== b.item.guid) return false;
  if (a.own.some((url) => b.own.includes(url))) return true;
  if (Math.abs(a.item.publishedAt - b.item.publishedAt) > 36 * HOURS) return false;
  const aText = a.title.join(' ');
  const bText = b.title.join(' ');
  if (a.title.filter((word) => /\d/.test(word)).join(' ') !== b.title.filter((word) => /\d/.test(word)).join(' ')) return false;
  if (Math.abs(a.item.publishedAt - b.item.publishedAt) <= 8 * HOURS && a.title.length >= 8 && b.title.length >= 8
    && (aText === bText || aText.startsWith(bText + ' ') && a.title.length === b.title.length + 1
      || bText.startsWith(aText + ' ') && b.title.length === a.title.length + 1)) return true;
  if (!a.phrases.length || !b.phrases.length) return false;
  const common = commonPhrases(a.phrases, b.phrases);
  return common / (a.phrases.length + b.phrases.length - common) >= 0.9;
}

const intersects = (left, right) => left.some((key) => right.includes(key));

function refersTo(copy, articles) {
  return articles.some((article) => intersects(copy.links, article.own));
}

/** Use a full version first, then a favourite, then the longest version. */
export function preferStory(a, b, favourite = () => false) {
  return Number(b.full) - Number(a.full)
    || Number(favourite(b.item)) - Number(favourite(a.item))
    || Number(b.kind === 'reading') - Number(a.kind === 'reading')
    || b.length - a.length || a.item.publishedAt - b.item.publishedAt || a.id.localeCompare(b.id);
}

/** Each item is fingerprinted once. New arrivals search only their URL, title and phrase postings. */
export function createStoryCopies() {
  const records = new Map();
  const postings = new Map();
  const articleGroups = new Map();
  const cached = new Map();
  const eligible = (record, permitted) => record && permitted(record.item);
  function invalidate(id) {
    const group = cached.get(id);
    for (const member of group?.members || []) cached.delete(member.id);
  }

  function invalidateLinks(keys) {
    for (const key of keys) {
      if (!key.startsWith('url:')) continue;
      for (const id of postings.get(key) || []) invalidate(id);
    }
  }

  function remove(id) {
    const record = records.get(id);
    if (!record) return;
    invalidate(id);
    invalidateLinks(record.keys);
    const group = articleGroups.get(id);
    if (group) {
      group.splice(group.indexOf(record), 1);
      articleGroups.delete(id);
    }
    for (const key of record.keys) {
      const ids = postings.get(key);
      if (ids?.delete(id) && !ids.size) postings.delete(key);
    }
    records.delete(id);
  }

  function add(item, article, permitted) {
    const record = describe(item, article);
    if (!record) return;
    records.set(item.id, record);
    if (!eligible(record, permitted)) return;
    invalidateLinks(record.keys);
    if (record.kind === 'reading') {
      const candidates = new Set();
      for (const key of record.keys) {
        const nearby = postings.get(key);
        if (!nearby || !key.startsWith('url:') && nearby.size > 32) continue;
        for (const id of nearby) candidates.add(id);
      }
      const matches = [...new Set([...candidates].map((id) => articleGroups.get(id)).filter(Boolean))]
        .filter((group) => group.every((other) => sameArticle(record, other)));
      // A weak bridge between otherwise distinct articles supplies no new group.
      const group = matches.length === 1 ? matches[0] : [];
      if (group.length) invalidate(group[0].id);
      group.push(record);
      articleGroups.set(record.id, group);
    }
    for (const key of record.keys) {
      if (!postings.has(key)) postings.set(key, new Set());
      postings.get(key).add(record.id);
    }
  }

  function groupFor(id) {
    if (cached.has(id)) return cached.get(id);
    const record = records.get(id);
    let articles = articleGroups.get(id);
    if (!articles && record?.links.length === 1) {
      const groups = new Set([...(postings.get('url:' + record.links[0]) || [])].map((other) => articleGroups.get(other)).filter(Boolean));
      if (groups.size === 1) articles = [...groups][0];
    }
    if (!articles) return null;
    const keys = new Set(articles.flatMap(({ own }) => own));
    const candidates = [...new Set([...keys].flatMap((url) => [...(postings.get('url:' + url) || [])]))]
      .map((one) => records.get(one)).filter((one) => one.kind !== 'reading' && refersTo(one, articles));
    // One newsletter can be a copy of the article. A second edition is never folded into another email.
    const singleMail = candidates.filter((one) => one.kind === 'mail' && one.links.length === 1
      && words(one.item.title).join(' ') === articles[0].title.join(' '));
    const unique = (one) => one.links.length === 1 && new Set([...(postings.get('url:' + one.links[0]) || [])]
      .map((other) => articleGroups.get(other)).filter(Boolean)).size === 1;
    const members = [...articles, ...candidates.filter((one) => unique(one)
      && (one.kind === 'social' || singleMail.length === 1 && one === singleMail[0]))];
    const mentions = candidates.filter((one) => one.kind === 'mail' && !members.includes(one));
    const group = { members, mentions };
    for (const one of members) cached.set(one.id, group);
    return members.some((one) => one.id === id) ? group : null;
  }

  return { add, remove, groupFor };
}
