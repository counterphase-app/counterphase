import { grokPostOf, statusIdOf } from '../../shared/xPost.js';
import { newestFirst } from './stories.js';

const DAY = 86_400_000;
const PER_STORY = 2;
const COMMON = new Set('about after also been being could from have here into just like more only over said some than that their them then there these they this those very were what when where which will with would your'.split(' '));
const words = (text) => (text || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
const significant = (word) => word.length >= 4 && !COMMON.has(word);

// Require a shared phrase outside the search terms and new detail in the post.
function postMatch(text, query, passages) {
  const queryWords = new Set(words(query));
  const terms = words(text).filter(significant);
  const key = words(text).join(' ');
  return passages.some((passage) => {
    const passageKey = words(passage).join(' ');
    if (passageKey.includes(key) || key.includes(passageKey)) return false;
    const sourceTerms = words(passage).filter(significant);
    if (new Set(terms.filter((term) => !sourceTerms.includes(term))).size < 2) return false;
    const source = ` ${sourceTerms.join(' ')} `;
    return terms.some((_, index) => {
      const phrase = terms.slice(index, index + 4);
      return phrase.length === 4 && new Set(phrase).size === 4 && phrase.every((word) => !queryWords.has(word))
        && source.includes(` ${phrase.join(' ')} `);
    });
  });
}

function topicMatch(query, passages) {
  // Treat only a plain, specific phrase as a topic. Never interpret search syntax.
  if (!/^[\p{L}\p{N}][\p{L}\p{N} .’'-]*$/u.test(query)) return false;
  const terms = words(query);
  return new Set(terms.filter(significant)).size >= 2 && passages.some((passage) =>
    ` ${words(passage).join(' ')} `.includes(` ${terms.join(' ')} `));
}

export function storyDiscoveries(groups, commentary, state) {
  const entries = new Map();
  const attachedX = new Set();
  if (!state.isServerMode || state.isReadOnly || state.isLiveMode || state.isSnapshotMode) return { entries, attachedX };

  const visible = state.visibleItems;
  const knownUrls = new Set(visible.filter((item) => !item.extra?.discoveryProvider).map((item) => item.sourceUrl));
  const knownStatuses = new Set(groups.flat().map((item) => statusIdOf(item.sourceUrl)).filter(Boolean));
  const sources = groups.map((group) => ({ group, reports: group.filter((item) => item.storyEvidence && !item.extra?.warning) }));
  function attach(item, type, within, matches, entry) {
    const found = sources.filter(({ reports }) => reports.some((report) => item.sourceUrl !== report.sourceUrl
      && Math.abs(report.publishedAt - item.publishedAt) <= within
      && matches((report.storyEvidence.passages || [report.storyEvidence]).map(({ quote }) => quote))));
    if (found.length !== 1) return false;
    const key = found[0].group[0].id;
    const discoveries = entries.get(key) || { bluesky: [], x: [] };
    if (discoveries[type].length >= PER_STORY) return false;
    discoveries[type].push(entry);
    entries.set(key, discoveries);
    return true;
  }

  const discovery = state.server?.sources?.discovery;
  if (discovery && !discovery.off) {
    const topics = new Map(discovery.topics.filter((topic) => topic.enabled).map((topic) => [topic.id, topic.query]));
    const seenText = [];
    for (const item of visible.filter((item) => item.extra?.discoveryProvider === 'bluesky').sort(newestFirst)) {
      const { extra, sourceUrl } = item;
      const query = topics.get(extra.discoveryTopicId);
      if (!query || query !== extra.discoveryQuery || item.status !== 'active' || item.private?.by !== 'account'
        || item.localLabel?.localOnly || item.hiddenBy || extra.warning || extra.repostedBy
        || !/^https:\/\/bsky\.app\/profile\/[\w.:-]+\/post\/[\w.~-]+$/.test(sourceUrl)
        || knownUrls.has(sourceUrl)) continue;
      // Older cache entries combine the post and its embeds. Use only their opening paragraph.
      const fallback = item.body?.split(/\n\s*\n/u, 1)[0].trim();
      const text = extra.discoveryText ?? (/^(?:Quoting |Image[: ]|Video[: ])|https?:\/\//iu.test(fallback) ? '' : fallback);
      const terms = new Set(words(text).filter(significant));
      if (!terms.size || !item.author || seenText.some((shown) =>
        [...terms].filter((term) => shown.has(term)).length >= 0.8 * Math.max(terms.size, shown.size))) continue;
      if (attach(item, 'bluesky', DAY, (passages) => postMatch(text, query, passages), { item, text })) {
        knownUrls.add(sourceUrl);
        seenText.push(terms);
      }
    }
  }

  const x = state.server?.x;
  if (x?.enabled && x.hasConsent) {
    const topics = new Map(x.topics.filter((topic) => topic.enabled && topic.publicTopic).map((topic) => [topic.id, topic.query]));
    for (const item of commentary) {
      const query = topics.get(item.extra.topicId);
      if (!query || item.extra.warning || knownStatuses.has(statusIdOf(item.sourceUrl))) continue;
      const { url, handle } = grokPostOf(item);
      if (attach(item, 'x', 7 * DAY, (passages) => topicMatch(query, passages), { item, url, handle, query })) attachedX.add(item.id);
    }
  }
  return { entries, attachedX };
}
