/**
 * Trending at the top of the Feed: one row of topics that several sources write about. It shows the topics of the Brief,
 * most sources first, and asks nothing. A press opens the topic in a panel under the row; from there
 * "Open in Feed" filters the Feed to it in place (`feed.topic`), named by a chip in the filter bar. The topics only change with the page's own refresh (`findTopics` in state.js), and the row keeps
 * one height, so nothing under it moves. "More" opens the next topics under it, quieter, and the way to Ask.
 */
import { escapeHtml } from '../../shared/html.js';
import { focusSoon } from '../../shared/focusSoon.js';
import { iconSvg } from '../../shared/icons.js';
import { renderTime } from '../../shared/itemTime.js';
import { COLLAPSED_TOPICS } from './trending.js';
import { renderTopicMore } from '../brief/topicMore.js';
import { isFavouritesOnly } from './sourceFilter.js';
import { hasAi } from '../ask/words.js';
import { orderedTopics, sourceCount, topicMarks } from '../brief/trendingPart.js';

export const STRIP_TOPICS = COLLAPSED_TOPICS;
/** Typed into Ask, never sent. */
export const ASK_TRENDING = 'What else is trending in my Feed?';

/** Only over the whole Feed: not in a search, a source, a topic or another of its lists. */
const isWholeFeed = (state) => state.section === 'feed' && state.statusFilter === 'active' && !state.query?.trim()
  && !state.feed.topic && !state.feed.sourceFilter && !isFavouritesOnly(state);

export function renderTrendingStrip(state) {
  if (!state.feed?.showsTrending || !isWholeFeed(state)) return '';
  const all = orderedTopics(state);
  if (!all.length) return '';
  const fold = (label) => `<button type="button" data-key="tts-fold" data-action="fold-trending" aria-label="${label} Trending" aria-expanded="${label === 'Hide'}">${label}</button>`;
  if (state.feed.foldsTrending) {
    return `<section class="tts is-folded" data-key="trending-strip" aria-label="Trending"><p>Trending · ${all.length} ${all.length === 1 ? 'topic' : 'topics'} · ${fold('Show')}</p></section>`;
  }
  const rest = all.slice(STRIP_TOPICS);
  const canAsk = hasAi(state) && !state.isReadOnly;
  const isWhole = Boolean(state.feed.trendingExpanded) && (rest.length > 0 || canAsk);
  const more = rest.length || canAsk
    ? `<button type="button" data-key="tts-more" data-action="toggle-trending-more" aria-expanded="${isWhole}" aria-label="${isWhole ? 'Less' : 'More'} Trending">${isWhole ? 'Less' : 'More'}</button>` : '';
  const isOpen = ({ key }) => key === state.feed.openTopic?.key;
  const cards = (topics) => topics.map((topic) => renderCard(state, topic, isOpen(topic))).join('');
  const panel = (topics) => { const open = topics.find(isOpen); return open ? renderTopicMore(state, open) : ''; };
  const first = all.slice(0, STRIP_TOPICS);
  return `<section class="tts" data-key="trending-strip" aria-labelledby="tts-title"><header><h2 id="tts-title">Trending</h2>${more}${fold('Hide')}</header>
<ul class="tts-row">${cards(first)}</ul>${panel(first)}${isWhole ? `<div class="tts-rest" data-key="tts-rest">${rest.length ? `<ul class="tts-rows" aria-label="More topics">${rest.map((topic) => renderCard(state, topic, isOpen(topic), isOpen(topic) ? renderTopicMore(state, topic) : '')).join('')}</ul>` : '<p>No other topic has two sources right now.</p>'}${canAsk ? '<button type="button" class="tts-ask" data-action="ask-trending">Ask what else is trending</button>' : ''}</div>` : ''}</section>`;
}

/** `under` is the open topic in the wrapping rows: a cell of its own, the full width, right under the row of its card. */
const renderCard = (state, topic, isOpen, under = '') => `<li data-key="tt-${escapeHtml(topic.key)}"><button type="button" class="tt" data-action="topic-toggle" data-id="${escapeHtml(topic.key)}" aria-expanded="${isOpen}"${isOpen ? ' aria-controls="topic-more"' : ''}>
<b dir="auto">${escapeHtml(topic.label)}</b>
<span class="tr-meta">${topicMarks(state, topic)}<span class="tr-facts">${sourceCount(topic)}${topic.at ? ` · ${renderTime(topic.at, { form: 'short' })}` : ''}</span>${iconSvg('forward', 13)}</span></button></li>${under ? `<li class="tts-under" data-key="tts-under">${under}</li>` : ''}`;

/** The filter chip while the Feed shows one topic. */
export function renderTopicChip({ feed }) {
  if (!feed?.topic) return '';
  const label = escapeHtml(feed.topic.label);
  return `<span class="sf chip topic-chip"><span class="sf-ic" aria-hidden="true">${iconSvg('trend', 15)}</span><em class="sf-name" dir="auto">Trending: ${label}</em><button type="button" class="sf-clear" data-action="show-all-of-feed" aria-label="Clear Trending: ${label}" title="Show the whole Feed (Esc)">${iconSvg('close', 14)}</button></span>`;
}

/** Back to the whole Feed. The list returns to its place by itself (frame/app.js); the focus goes back to the card. */
export function leaveTopic(store, root) {
  const key = store.peek().feed.topic?.key;
  store.showAllOfFeed();
  if (key && root) focusSoon(root, `.tt[data-id="${CSS.escape(key)}"]`);
}
