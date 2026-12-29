import { sourceContainsClaim } from '../../shared/source-sentence.js';
import { isSocialPost } from '../../shared/socialSummary.js';
import { feedTitle } from '../../shared/importance.js';
import { creatorName } from '../../shared/showName.js';

export function feedPublisher(item, type) {
  const label = item.publisherName || item.sourceLabel || item.author || '';
  // A podcast is named by its show, a video by its channel (not a link-aggregator submitter).
  if (type === 'podcast') return creatorName({ ...item, itemType: 'podcast' }) || label;
  if (type === 'video') return (!item.extra?.linkedVideo && item.author) || label;
  if (!/^(?:international|world|global)?\s*home\s*page$/i.test(label)) return label;
  try {
    return new URL(item.sourceUrl).hostname.replace(/^www\./i, '') || label;
  } catch {
    return label;
  }
}

export function cleanListSentence(value) {
  const text = String(value || '').trim();
  if (/<[a-z!/]|https?:\/\/|\bwww\.|\b(?:support our work|view (?:online|in browser)|account (?:no\.?|number))\b/i.test(text)) return '';
  return text.replace(/:[\w+-]+:/g, '').replace(/\s+/gu, ' ').trim();
}

const line = (value) => (value || '').replace(/\s+/gu, ' ').trim();
const fold = (value) => line(value).normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}\s]/gu, '');

export function feedSummary(item, title) {
  if (isSocialPost(item) || item.extra?.warning || (item.private && item.summaryBy)) return '';
  if (item.overview || item.summaryBy) return supportedFeedSummary(item);
  const summary = cleanListSentence(item.excerpt || item.gist);
  const key = fold(summary);
  const headline = fold(title);
  const stripped = fold(feedTitle({ ...item, title: summary }));
  return key && key !== fold(item.sourceLabel) && stripped !== headline && !(headline && key.startsWith(headline)) ? summary : '';
}


/** An extract can be shown only when the current source still contains it. */
export function supportedFeedSummary(item) {
  if (isSocialPost(item) || item.private || item.localLabel?.localOnly || item.extra?.warning) return '';
  if (item.overview) return item.overview;
  if (!item.summaryBy) return '';
  const summary = cleanListSentence(item.gist);
  const title = fold(feedTitle(item));
  if (!summary || summary.length > 320 || (title && fold(summary).startsWith(title))) return '';
  return sourceContainsClaim(item.body || item.excerpt, summary) ? summary : '';
}
