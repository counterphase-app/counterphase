/**
 * Whether an item is the newest known of its show, channel, source or account. The server works that out from what is
 * stored (web/server/series.mjs) and says nothing at all about private items, so neither does the page.
 */
import { escapeHtml } from './html.js';
import { renderTime } from './itemTime.js';

export const latestMark = () => '<span class="nw-latest">Latest</span>';

/** What a row's `age` is: its time, and whether to say "Latest" beside it. */
export function ageOf(item, form = 'wide') {
  if (!Number.isFinite(item?.publishedAt)) return '';
  return { at: item.publishedAt, form, isLatest: Boolean(item.series?.latest) && !item.private };
}

/** The same as HTML, for places that lay out their own line. */
export function renderAge(item, form = 'wide', className = '') {
  const time = renderTime(item?.publishedAt, { form, className });
  return time && item.series?.latest && !item.private ? `${latestMark()}${time}` : time;
}

/**
 * "2 newer": opens that source, newest first. Not in a list that already is that source. A lead of Don't miss says
 * "2 older" instead, for what folds behind it.
 */
export function renderNewer(state, item, older = 0) {
  const count = item.private ? 0 : older || item.series?.newer;
  const way = older ? 'older' : 'newer';
  if (!count || state?.feed?.sourceFilter?.kind === 'source' && state.section !== 'today') return '';
  const name = (['social', 'video'].includes(item.kind) && item.author) || item.sourceLabel || 'this source';
  const number = count > 9 ? '9+' : count;
  const words = `${number} ${way} from ${name}`;
  return `<button type="button" class="nw-newer" data-action="open-newer" data-id="${escapeHtml(item.id)}" aria-label="${escapeHtml(words)}" title="${escapeHtml(words)}">${number} ${way}</button>`;
}

/** "2 newer" and the time end a line. With the link the actions come before it, so it never moves and is never replaced. */
export const endOfLine = (newer, time, actions) => newer ? `${actions}${newer}${time}` : `${time}${actions}`;
