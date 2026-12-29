import { isGrokX, statusIdOf } from '../../shared/xPost.js';
import { isYouTubeVideo } from '../../shared/youtubePresentation.js';
import { socialNetworkOf, socialNetworkLabel } from './socialNetworks.js';

// Match publisher text and direct event evidence. Titles never count as evidence.
const WINDOW = 7 * 86400_000;
const KINDS = new Set(['reading', 'social', 'video', 'podcast']);
export const storyEligible = (item) => KINDS.has(item.kind) && item.status === 'active'
  && !item.private && !item.localLabel?.localOnly && !item.hiddenBy;

export function storyPlatform(item) {
  const network = socialNetworkOf(item);
  if (network) return socialNetworkLabel(network);
  return {
    reading: item.isRss ? 'RSS' : 'Article',
    podcast: 'Podcast',
    video: isYouTubeVideo(item) ? 'YouTube' : 'Video',
    social: 'Post',
  }[item.kind];
}

export const newestFirst = (a, b) => (b.publishedAt || 0) - (a.publishedAt || 0) || a.id.localeCompare(b.id);

// Both readers receive the worker's order after ranking and explicit rules.
const orderOf = (item) => Number.isFinite(item.sortOrder) ? item.sortOrder : Infinity;
export const storyOrder = (a, b) => orderOf(a) - orderOf(b) || newestFirst(a, b);

export function feedTier(item) {
  if (item.pinned || item.sectionChoice === 'for-you') return 0;
  if (item.lowPriority || item.lowered || item.sectionChoice === 'more' || item.agentPriority === 'low') return 2;
  return item.pagePlace != null || item.forYouPick || item.priority === 'lifted' || item.agentPriority === 'high' ? 0 : 1;
}
export const priorityOrder = (a, b) => feedTier(a) - feedTier(b) || storyOrder(a, b);

const repost = (item) => Boolean(item.extra?.repostedBy || item.extra?.xKind === 'repost');
const originalFirst = (a, b) => Number(repost(a)) - Number(repost(b));

export function distinctXPosts(items) {
  const posts = new Map();
  for (const item of items) {
    const id = isGrokX(item) && statusIdOf(item.sourceUrl);
    if (!id) continue;
    const previous = posts.get(id);
    if (!previous || originalFirst(item, previous) < 0
      || (repost(item) === repost(previous) && previous.extra?.topicId && !item.extra?.topicId)) {
      posts.set(id, item);
    }
  }
  return items.filter((item) => {
    const id = isGrokX(item) && statusIdOf(item.sourceUrl);
    return !id || posts.get(id) === item;
  });
}

export function storyCommentary(items) {
  return distinctXPosts(items.filter((item) => storyEligible(item) && isGrokX(item) && statusIdOf(item.sourceUrl)))
    .sort(storyOrder);
}

function distinctStories(items) {
  const urls = new Set();
  const copies = new Set();
  return items.filter((item) => storyEligible(item) && !isGrokX(item)).sort((a, b) => originalFirst(a, b) || newestFirst(a, b)).filter((item) => {
    const copy = item.storyEvidence?.copy;
    if ((item.sourceUrl && urls.has(item.sourceUrl)) || (copy && copies.has(copy))) return false;
    if (item.sourceUrl) urls.add(item.sourceUrl);
    if (copy) copies.add(copy);
    return true;
  });
}

export function groupStories(items) {
  const groups = [];
  const byPhrase = new Map();
  const byLead = new Map();
  // Match in publication order so ranking cannot change the time window or membership.
  for (const item of distinctStories(items).sort(newestFirst)) {
    const evidence = item.storyEvidence;
    const matches = new Map();
    const canJoin = ([lead]) => lead.storyEvidence.source !== evidence.source && lead.publishedAt - item.publishedAt <= WINDOW;
    for (const phrase of evidence?.phrases || []) {
      for (const group of byPhrase.get(phrase) || []) {
        if (!canJoin(group)) continue;
        matches.set(group, (matches.get(group) || 0) + 1);
      }
    }
    for (const id of evidence ? item.storyEvents?.same || [] : []) {
      const group = byLead.get(id);
      if (group && canJoin(group)) matches.set(group, Infinity);
    }
    const different = new Set(item.storyEvents?.different);
    const permits = (group) => group.every((other) =>
      !different.has(other.id) && !other.storyEvents?.different?.includes(item.id));
    const local = new Set(item.storyEvents?.local);
    const match = [...matches].sort((a, b) => b[1] - a[1])
      .find(([group, score]) => score >= 2 && permits(group))?.[0]
      || [...local].map((id) => byLead.get(id)).find((group) => group && canJoin(group)
        && group.every(({ id }) => local.has(id)) && permits(group));
    if (match) {
      match.push(item);
    } else {
      const group = [item];
      groups.push(group);
      if (evidence) byLead.set(item.id, group);
      for (const phrase of evidence?.phrases || []) {
        if (!byPhrase.has(phrase)) byPhrase.set(phrase, []);
        byPhrase.get(phrase).push(group);
      }
    }
  }
  for (const group of groups) group.sort((a, b) => originalFirst(a, b) || storyOrder(a, b));
  return groups.sort(([a], [b]) => storyOrder(a, b));
}

// Choose within the evidence already permitted to this reader, keeping each passage intact.
export function selectStoryExcerpts(group) {
  if (group.length < 2) return group;
  const seen = new Set();
  const keyOf = (quote) => quote.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.join(' ');
  return group.map((item, index) => {
    const evidence = item.storyEvidence;
    if (!evidence) return item;
    const primary = evidence.passages || [evidence];
    const passages = [];
    for (const passage of [...primary, ...(evidence.alternatives || [])]) {
      if (passages.length >= primary.length) break;
      const key = keyOf(passage.quote);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      passages.push(passage);
    }
    // If the lead only supplies shared context, keep it and add one lead-specific
    // fallback. Model-selected evidence never carries local alternatives.
    if (index === 0 && passages.length < 3 && evidence.alternatives?.length) {
      const otherKeys = new Set(group.slice(1).flatMap(({ storyEvidence: other }) => other
        ? [...(other.passages || [other]), ...(other.alternatives || [])].map(({ quote }) => keyOf(quote))
        : []));
      if (passages.every(({ quote }) => otherKeys.has(keyOf(quote)))) {
        const finding = evidence.alternatives.find(({ quote }) => {
          const key = keyOf(quote);
          return key && !seen.has(key) && !otherKeys.has(key);
        });
        if (finding) {
          passages.push(finding);
          seen.add(keyOf(finding.quote));
        }
      }
    }
    return { ...item, storyEvidence: passages.length ? { ...passages[0], type: evidence.type, passages } : undefined };
  });
}
