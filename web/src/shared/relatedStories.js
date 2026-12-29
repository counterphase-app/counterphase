// Callers supply the items permitted on their surface, including event members.
export const canRelateStory = (item) => item?.id && !item.private && !item.localLabel?.localOnly
  && !item.hiddenBy && !item.lowered;

export const preparedSummary = (item) =>
  !item.private && !item.localLabel?.localOnly && item.kind !== 'social' && item.summaryBy ? item.gist?.trim() || '' : '';

const phrase = (value) => String(value || '').normalize('NFKC').toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

const BROAD_SUBJECTS = new Set([
  'artificial intelligence', 'climate change', 'consumer electronics', 'current events',
  'machine learning', 'mobile phones', 'product design', 'social media', 'software development',
  'stock market', 'tech news', 'world news',
]);
const specific = (key) => key.includes(' ') && !BROAD_SUBJECTS.has(key);
const contains = (text, key) => ` ${text} `.includes(` ${key} `);

function describe(item) {
  const subjects = new Map((item.subjects || []).map((label) => [phrase(label), label]));
  const headline = phrase(item.title);
  const text = phrase([item.title, preparedSummary(item) || item.gist].join(' '));
  const topics = new Map((item.chips || []).filter(({ tone }) => tone === 'grey')
    .map(({ label }) => [phrase(label), label]));
  return { item, subjects, headline, text, topics, event: item.groupLead || item.id };
}

function connection(a, b) {
  if (a.event === b.event || a.item.alsoIn?.some(({ id }) => id === b.item.id)
    || b.item.alsoIn?.some(({ id }) => id === a.item.id)) return { reason: 'Same event', score: 4 };

  // A specific named subject can link an unsorted post if its text names it.
  // A broad or single-word tag needs a separate, more specific signal.
  for (const [key, label] of [...a.subjects, ...b.subjects]) {
    if (!specific(key)) continue;
    if (a.subjects.has(key) && b.subjects.has(key)) return { reason: `Both cover ${label}`, score: 3 };
    if (a.subjects.has(key) ? contains(b.text, key) : contains(a.text, key)) {
      return { reason: `Both cover ${label}`, score: 2 };
    }
  }
  // Classification labels can be broad. Require the same phrase in both headlines.
  for (const [key, label] of [...a.topics, ...b.topics]) {
    if (specific(key) && contains(a.headline, key) && contains(b.headline, key)) {
      return { reason: `Both cover ${label}`, score: 1 };
    }
  }
  return null;
}

function storyUrl(item) {
  try {
    const url = new URL(item.sourceUrl);
    if (!['https:', 'http:'].includes(url.protocol)) return '';
    url.hash = '';
    for (const key of [...url.searchParams.keys()]) {
      if (/^utm_|^(?:fbclid|gclid)$/i.test(key)) url.searchParams.delete(key);
    }
    url.searchParams.sort();
    return url.href.replace(/\/$/, '');
  } catch {
    return '';
  }
}

function sourceKey(item) {
  const socialAuthor = item.kind === 'social' ? item.extra?.xHandle || item.author : '';
  return phrase(item.extra?.network) + ':' + phrase(socialAuthor || item.sourceLabel || item.author || item.sourceId);
}

export function createRelatedStories(items) {
  const stories = items.filter(canRelateStory).map(describe);
  return function relatedTo(item, { exclude = new Set(), limit = 3 } = {}) {
    if (!canRelateStory(item) || limit <= 0) return [];
    const lead = describe(item);
    const used = new Set([item.id]);
    const urls = new Set([storyUrl(item)].filter(Boolean));
    const headlines = new Set([lead.headline].filter(Boolean));
    const sources = new Set([sourceKey(item)]);
    const matches = stories.flatMap((story) => {
      if (story.item.id === item.id || exclude.has(story.item.id)) return [];
      const evidence = connection(lead, story);
      return evidence ? [{ ...story, ...evidence }] : [];
    }).sort((a, b) => b.score - a.score);

    const related = [];
    for (const { item: candidate, headline, reason } of matches) {
      const url = storyUrl(candidate);
      const source = sourceKey(candidate);
      if (used.has(candidate.id) || urls.has(url) || headlines.has(headline) || sources.has(source)) continue;
      related.push({ item: candidate, reason });
      used.add(candidate.id);
      if (url) urls.add(url);
      if (headline) headlines.add(headline);
      sources.add(source);
      if (related.length >= limit) break;
    }
    return related;
  };
}
