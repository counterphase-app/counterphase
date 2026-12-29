/**
 * Trending on the Brief: the topics the Feed knows now, read only. Nothing here looks for topics or asks a model.
 * The order is shared with the strip at the top of the Feed (feed/trendingStrip.js): most sources first, then the newest.
 * Two spellings of one source are one source (Mac app, FeedTrends). In the Brief a topic the person has opened goes under
 * the others, until it grew by two items.
 */
import { renderTime } from '../../shared/itemTime.js';
import { aiMark } from '../../shared/aiMark.js';
import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { renderAvatar } from '../../shared/parts.js';
import { MIN_SOURCES, MIN_STORIES } from '../feed/trending.js';
import { isPartOn } from './social.js';
import { renderTopicMore } from './topicMore.js';
import { renderTopicThumbs } from './feedback.js';

export const MAX_TOPICS = 3;
/** Fixed heights, in pixels, that the style sheet (brief.css, "Trending") keeps: the heading, the card's edge, a row, and a row with the AI line. */
const HEIGHT = Object.freeze({ heading: 34, edge: 2, row: 54, rowWithLine: 72 });
const GROWTH = 2;
const FORGET_MS = 4 * 24 * 3_600_000;

/** @typedef {{ opened: { key: string, ids: string[], at: number }[] }} TopicMemory */
/** @returns {TopicMemory} */
export const noTopicMemory = () => ({ opened: [] });

export const readTopicMemory = (value) => (Array.isArray(value?.opened) ? { opened: value.opened } : noTopicMemory());

const sourceKey = (item) => String(item.sourceLabel || item.author || item.id).toLowerCase().split(/\s+/).filter(Boolean).join(' ');

/** The server names a topic by its items, so a topic that grew has another key: half of the smaller set in common is the same topic. */
export function isSameTopic(a, b) {
  if (a.key === b.key) return true;
  const known = new Set(a.ids);
  return b.ids.filter((id) => known.has(id)).length / Math.max(1, Math.min(a.ids.length, b.ids.length)) >= 0.5;
}
const hasGrown = (record, topic) => topic.ids.filter((id) => !record.ids.includes(id)).length >= GROWTH;
/** Known, and not news again since. `records` has the newest first. */
const isKnown = (records, topic) => {
  const same = records.find((one) => isSameTopic(one, topic));
  return Boolean(same) && !hasGrown(same, topic);
};

/** Every topic there is to show, in order. `sources` has the newest item of each source; `items` has those first, then the rest, newest first. */
export function orderedTopics(state) {
  if (!state.feed?.trending?.length) return [];
  const byId = new Map(state.items.filter((item) => !item.private && !item.hiddenBy).map((item) => [item.id, item]));
  const { opened } = readTopicMemory(state.briefTopics);
  return state.feed.trending.map((topic) => {
    const items = topic.ids.map((id) => byId.get(id)).filter(Boolean);
    const ids = items.map(({ id }) => id);
    const newest = [...items].sort((a, b) => (b.publishedAt || 0) - (a.publishedAt || 0));
    const seen = new Set();
    const sources = newest.filter((item) => !seen.has(sourceKey(item)) && seen.add(sourceKey(item)));
    return {
      key: topic.key, label: topic.label, why: topic.new || topic.why || '', lines: [...new Set([topic.new, topic.why].filter(Boolean))], ids,
      sources, items: [...sources, ...newest.filter((item) => !sources.includes(item))],
      at: Math.max(0, ...items.map(({ publishedAt }) => publishedAt || 0)),
      isOpened: isKnown(opened, { key: topic.key, ids }),
    };
  }).filter(({ ids, sources }) => ids.length >= MIN_STORIES && sources.length >= MIN_SOURCES)
    .sort((a, b) => b.sources.length - a.sources.length || b.at - a.at);
}

/** The Brief's order: what was opened goes under the others. In the Feed a card keeps its place, also after a visit. */
export function trendingTopics(state) {
  if (!isPartOn(state, 'trending')) return [];
  return orderedTopics(state).sort((a, b) => Number(a.isOpened) - Number(b.isOpened));
}

/** @param {TopicMemory} memory */
export function noteOpened(memory, topic, now = Date.now()) {
  return { opened: [{ key: topic.key, ids: [...topic.ids], at: now }, ...memory.opened.filter((one) => !isSameTopic(one, topic) && now - one.at < FORGET_MS)].slice(0, 40) };
}

const count = (number, one, many) => `${number} ${number === 1 ? one : many}`;

/** The small marks of up to three sources. */
export const topicMarks = (state, topic) => `<span class="tr-marks" aria-hidden="true">${topic.sources.slice(0, 3).map((item) => renderAvatar(state, item, 'tr-mark')).join('')}</span>`;
export const sourceCount = (topic) => count(topic.sources.length, 'source', 'sources');

/** One row; only the first has the AI's line. A press opens it in place (topicMore.js). */
export function renderTrendingTopic(state, topic, index) {
  const newest = Math.max(topic.at || 0, ...topic.sources.map(({ publishedAt }) => publishedAt || 0));
  const time = newest ? ` · ${renderTime(newest)}` : '';
  const isOpen = state.feed?.openTopic?.key === topic.key;
  return `<li class="tr${isOpen ? ' is-open' : ''}" data-key="tr-${escapeHtml(topic.key)}" data-id="${escapeHtml(topic.key)}" data-row="${index + 1}"><button type="button" class="tr-open" data-action="topic-toggle" data-id="${escapeHtml(topic.key)}" aria-expanded="${isOpen}"${isOpen ? ' aria-controls="topic-more"' : ''}>
<b dir="auto">${escapeHtml(topic.label)}</b>
${topic.why && index === 0 && !isOpen ? `<span class="tr-why">${aiMark()}<span>${escapeHtml(topic.why)}</span></span>` : ''}
<span class="tr-meta">${topicMarks(state, topic)}<span class="tr-facts">${sourceCount(topic)} · ${count(topic.ids.length, 'item', 'items')}${time}</span></span></button>${iconSvg('forward', 13)}${renderTopicThumbs(state, topic)}${isOpen ? renderTopicMore(state, topic) : ''}</li>`;
}

/**
 * The part at the top of the side column. Its box gives way when the column is short, down to two rows, and height
 * queries on it show as many whole rows as fit, up to three. With a topic open (`has-open`) it is as tall as it needs and the column scrolls. "All N" is there when the Feed has more topics than the rows shown.
 */
export function renderTrendingPart(state, most = MAX_TOPICS) {
  const all = trendingTopics(state);
  if (!all.length) return '';
  // Without the Feed's strip there is no link to the other topics, so none is left out.
  const max = state.feed.showsTrending === false ? MAX_TOPICS : most;
  const rows = all.slice(0, max);
  const heightOf = (n) => HEIGHT.heading + HEIGHT.edge + (rows[0].why ? HEIGHT.rowWithLine : HEIGHT.row) + (n - 1) * HEIGHT.row;
  const scope = '.route-design .bd .bd-trend';
  const style = rows.map((_, index) => `@container trend (min-height: ${heightOf(index + 1)}px){${scope} .tr[data-row="${index + 1}"]{display:grid}${index + 1 === all.length ? `${scope} .bd-all.if-cut{display:none}` : ''}}`).join('');
  // The link leads to the strip of the Feed, so without that strip there is nothing to lead to.
  const link = state.feed.showsTrending === false ? ''
    : `<button type="button" class="bd-all${all.length > max ? '' : ' if-cut'}" data-action="brief-trending-all">All ${all.length} ${iconSvg('forward', 13)}</button>`;
  const hasOpen = rows.some(({ key }) => key === state.feed.openTopic?.key);
  return `<div class="bd-trend${hasOpen ? ' has-open' : ''}" style="--trend: ${heightOf(rows.length)}px; --trend-least: ${heightOf(Math.min(2, rows.length))}px"><style>${style}</style><section class="bd-trending" aria-labelledby="part-trending"><div class="bd-h"><h2 id="part-trending">Trending</h2>${link}</div>
<ul class="tr-list">${rows.map((topic, index) => renderTrendingTopic(state, topic, index)).join('')}</ul></section></div>`;
}
