/**
 * What a trending topic shows when it is pressed, before the Feed opens: the AI's words in full, the items behind it and
 * the ways on. The Brief opens it inside its row, the Feed in a panel under its strip. All of it is on the page already.
 */
import { aiMark } from '../../shared/aiMark.js';
import { focusSoon } from '../../shared/focusSoon.js';
import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { itemClicks } from '../../shared/itemClicks.js';
import { renderTime } from '../../shared/itemTime.js';
import { renderAvatar } from '../../shared/parts.js';
import { hasAi } from '../ask/words.js';
import { distinctAuthorOf, sourceNameOf } from '../feed/tiers.js';
import { orderedTopics } from './trendingPart.js';

export const MAX_ITEMS = 5;

/** A post says who wrote it and where; anything else its source, and its author where that is someone else. */
function namesOf(item) {
  if (item.kind !== 'social') return [sourceNameOf(item), distinctAuthorOf(item)];
  const author = distinctAuthorOf(item);
  return author ? [author, sourceNameOf(item)] : [sourceNameOf(item), item.extra?.network];
}

function renderItem(state, item) {
  const facts = [...namesOf(item).filter(Boolean).map((name) => `<span dir="auto">${escapeHtml(name)}</span>`), renderTime(item.publishedAt)].filter(Boolean);
  return `<li data-key="tm-${escapeHtml(item.id)}"><button type="button" class="tm-item" data-action="topic-item" data-id="${escapeHtml(item.id)}">${renderAvatar(state, item, 'tr-mark')}<span class="tm-text"><b dir="auto">${escapeHtml(item.title)}</b><span class="tm-by">${facts.join(' · ')}</span></span></button></li>`;
}

export function renderTopicMore(state, topic) {
  const rest = topic.items.length - MAX_ITEMS;
  const key = escapeHtml(topic.key);
  return `<div class="tm" id="topic-more" data-key="tm-of-${key}" role="group" aria-label="${escapeHtml(topic.label)}">
${topic.lines.map((line, index) => `<p class="tm-why" dir="auto">${index ? '' : `${aiMark()} `}${escapeHtml(line)}</p>`).join('')}
<ul class="tm-list">${topic.items.slice(0, MAX_ITEMS).map((item) => renderItem(state, item)).join('')}</ul>
${rest > 0 ? `<p class="tm-rest">${rest} more</p>` : ''}
<div class="tm-acts"><button type="button" data-action="show-topic" data-id="${key}">Open in Feed ${iconSvg('forward', 13)}</button>${hasAi(state) ? `<button type="button" data-action="topic-ask" data-id="${key}">Ask about this</button>` : ''}</div></div>`;
}

const buttonOf = (key) => `:is(.tr-open, .tt)[data-id="${CSS.escape(key)}"]`;

/** Closes it, with the focus back on what opened it. */
export function closeTopicMore(store, root) {
  const key = store.peek().feed.openTopic?.key;
  store.openTopicMore(null);
  if (key && root) focusSoon(root, buttonOf(key));
}

/** The side column scrolls when the topic grew past its end. */
const reveal = (root) => requestAnimationFrame(() => root.querySelector('.tr.is-open')?.scrollIntoView({ block: 'nearest' }));

export const topicActions = {
  'topic-toggle'({ store, id, root }) {
    const opens = store.peek().feed.openTopic?.key !== id;
    store.openTopicMore(opens ? id : null);
    if (opens) reveal(root);
  },
  /** From the written edition: the topic opens in the Brief where its row is in view, otherwise in the Feed. */
  'brief-topic-open'({ store, id, root }) {
    if (!root.querySelector(`.tr-open[data-id="${CSS.escape(id)}"]`)?.getClientRects().length) return store.showTopic(id);
    store.openTopicMore(id);
    focusSoon(root, buttonOf(id));
    reveal(root);
  },
  /** An item of the topic: the topic counts as opened, and the item opens as it does anywhere. */
  'topic-item'(context) {
    context.store.noteTopicVisit();
    return itemClicks['select-item'](context);
  },
  'topic-ask'({ store, id }) {
    const topic = orderedTopics(store.getState()).find(({ key }) => key === id);
    if (topic) store.askAboutResults({ label: topic.label, ids: topic.ids });
  },
};
