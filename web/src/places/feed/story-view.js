import { renderNothingYet } from '../../shared/emptyState.js';
import { renderAge } from '../../shared/series.js';
import { SUMMARY_PRIORITY_LIMIT } from '../../shared/feed-decision.js';
import { inProgressItems } from '../saved/inProgress.js';
import { densityOf, disclosureOpen, feedSectionOpen } from '../../frame/view.js';
import { renderListRows } from '../../shared/listWindow.js';
import { creatorName } from '../../shared/showName.js';
import { supportedFeedSummary } from './row-copy.js';
import { renderDesignFeedRow } from './design-row.js';
import { renderTypeRow } from './type-row.js';
import { feedArchiveButton } from './selection.js';
import { renderAvatar } from '../../shared/parts.js';
import { renderThumb } from '../../reader/pictures.js';
import { playableOf } from '../../player/playable.js';
import { canPlayStoryExcerpt, isExcerptTime } from './excerpt-playback.js';
import { escapeHtml, isSafeExternalHref } from '../../shared/html.js';
import { originMark } from '../../shared/origin.js';
import { isYouTubeVideo, youtubePreview } from '../../shared/youtubePresentation.js';
import { iconSvg } from '../../shared/icons.js';
import { grokPostOf } from '../../shared/xPost.js';
import { storyDiscoveries } from './story-discovery.js';
import { socialNetworkOf } from './socialNetworks.js';
import { feedListOf, feedLookOf, feedPresentationOf } from './flow/state.js';
import { EMPTY_TOP_FAULT, FOLDED_SHOWN, feedHoldScope, priorityTiers, renderedPriorityPlaces, UNSORTED_SHOWN } from './priority-tiers.js';
import { holdFeedOrder, renderHeldUpdate } from '../../shared/listHold.js';
import { isSortedItem, isSortingOff } from '../../shared/sorted.js';
import { listLine, sortingJobsOf, stageOf, unsortedHeading } from '../../shared/sortingStatus.js';
import { renderSortingLine, renderUnsortedAction, renderUnsortedHeading } from '../../design/sortingViews.js';
import { finishedTimes } from '../../frame/sortingWatch.js';
import { distinctXPosts, groupStories, newestFirst, selectStoryExcerpts, storyCommentary, storyEligible, storyOrder, storyPlatform } from './stories.js';
import { renderSourceFilterEmpty, renderXSocialEmpty, sourceMenuDataFor } from './sourceFilter.js';

const VISIBLE_PERSPECTIVES = 1;

const dateOf = (item) => renderAge(item, 'wide', 'story-date');

function original(url, title, label = 'Open original') {
  if (!isSafeExternalHref(url)) return '';
  return `<a class="story-original" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" aria-label="Open original: ${escapeHtml(title)}">${escapeHtml(label)}</a>`;
}

function bookmark(item, state) {
  if (state.isReadOnly) return '';
  const action = item.saved ? 'Remove from Saved' : 'Save for later';
  return `<button type="button" class="story-bookmark" data-action="save" data-id="${escapeHtml(item.id)}" aria-pressed="${Boolean(item.saved)}" aria-label="${action}: ${escapeHtml(item.title)}" title="${action}">${iconSvg('saved', 17)}</button>`;
}

function shortContext(text, limit = 200) {
  const line = text?.replace(/\s+/gu, ' ').trim() || '';
  return line.length > limit ? line.slice(0, limit + 1).replace(/\s+\S*$/u, '').slice(0, limit) + '…' : line;
}

function contextOf(item) {
  if (item.extra?.warning) return '';
  const ai = supportedFeedSummary(item);
  const evidence = isYouTubeVideo(item)
    ? youtubePreview({ ...item, summaryBy: undefined, gist: item.summaryBy ? '' : item.gist })
    : item.excerpt || (item.summaryBy ? '' : item.gist);
  const excerpt = ai || shortContext(evidence);
  if (!excerpt || [item.author, item.sourceLabel].includes(excerpt) || item.title?.startsWith(excerpt)) return '';
  return `<p class="story-context">${escapeHtml(excerpt)}</p>`;
}

function grokPerspective(item, grok, state, heading = 'h3') {
  const { role, handle, reposter, context, url, title, summary, isExact } = grok;
  const labels = { post: 'Post', reply: 'Reply', quote: 'Quote post', repost: 'Repost' };
  const label = url ? [handle && `@${handle}`, labels[role]].filter(Boolean).join(' · ') : title;
  const credit = context && `${{ reply: 'Replying to', quote: 'Quoting', repost: 'Original post by' }[role]} ${context.handle ? `@${context.handle}` : 'another post'}`;
  return `<div class="story-perspective story-grok" data-key="perspective-${escapeHtml(item.id)}" data-story-id="${escapeHtml(item.id)}">
    <${heading}><button type="button" data-action="select-item" data-id="${escapeHtml(item.id)}" aria-current="${item.id === state.selectedId}">${escapeHtml(label)}</button></${heading}>
    ${bookmark(item, state)}
    <div class="story-links">
      <p class="story-byline"><span aria-hidden="true">${originMark(state, item)}</span>${escapeHtml([url ? item.sourceLabel || 'X via Grok' : 'Topic summary by Grok', reposter && `Reposted by @${reposter}`].filter(Boolean).join(' · '))} · ${dateOf(item)}</p>
      ${original(url, label)}
      ${context?.url ? `<a class="story-context-link" href="${escapeHtml(context.url)}" target="_blank" rel="noopener noreferrer">${role === 'reply' ? 'Open parent post' : 'Open referenced post'}</a>` : ''}
    </div>
    ${url ? `<p class="story-grok-wording">${isExact ? '' : '<span>Grok’s wording</span> · '}${escapeHtml(item.excerpt || title)}</p>` : `<p>${escapeHtml(summary)}</p>`}
    ${credit ? `<p class="story-byline">${escapeHtml(credit)}${context.summary ? `${isExact ? '' : ' · Grok’s wording'} · ${escapeHtml(context.summary)}` : ''}</p>` : ''}
  </div>`;
}

function perspective(item, { heading, state, passageLimit = 0, disclosePassages = false, date = '', showPost = false }) {
  const { storyEvidence: evidence, title, author, sourceLabel, id } = item;
  const { selectedId } = state;
  const attribution = [...new Set([author, sourceLabel].filter(Boolean))].join(' · ');
  const byline = [attribution, storyPlatform(item)].filter(Boolean).join(' · ');
  const post = showPost && passageLimit && ['mastodon', 'bluesky'].includes(socialNetworkOf(item))
    && !item.private && !item.localLabel?.localOnly && !item.extra?.warning && item.body;
  const headingText = post ? byline : title;
  const passages = !item.private && !item.localLabel?.localOnly && !item.extra?.warning && passageLimit && evidence ? evidence.passages || [evidence] : [];
  const summary = !post && supportedFeedSummary(item) ? contextOf(item) : '';
  const visible = passages.slice(0, passageLimit).filter(({ quote }) => showPost || !title?.includes(quote));
  const more = disclosePassages ? passages.slice(passageLimit) : [];
  const renderPassage = ({ quote, speaker, timeSec }, compact = false) => {
    const time = isExcerptTime(timeSec)
      ? `${Math.floor(timeSec / 60)}:${String(Math.floor(timeSec % 60)).padStart(2, '0')}` : '';
    // Who speaks is credited unless the name above already says it. A podcast is named by its show, so its host is.
    const credit = [creatorName(item), sourceLabel].includes(speaker) ? '' : speaker;
    const caption = [credit, evidence.type === 'transcript' && 'Transcript excerpt'].filter(Boolean).join(' · ');
    const timestamp = time && canPlayStoryExcerpt(item, state)
      ? `<button type="button" class="story-play-excerpt" data-action="story-play-excerpt" data-id="${escapeHtml(id)}" data-sec="${timeSec}" aria-label="Play ${escapeHtml(title)} from ${time}">Play from ${time}</button>`
      : time;
    return `<figure><blockquote>${escapeHtml(compact ? shortContext(quote) : quote)}</blockquote>
      ${caption || timestamp ? `<figcaption>${escapeHtml(caption)}${caption && timestamp ? ' · ' : ''}${timestamp || ''}</figcaption>` : ''}</figure>`;
  };
  if (state.isServerMode) return `<div data-key="perspective-${escapeHtml(id)}">
    ${renderDesignFeedRow(state, item)}
    <div class="story-perspective">${visible.map(passage => renderPassage(passage, true)).join('')}
    ${original(item.sourceUrl, title)}
    ${more.length ? `<details data-key="more-excerpts"><summary>More excerpts (${more.length})</summary>
      ${more.map(passage => renderPassage(passage)).join('')}</details>` : ''}</div>
  </div>`;
  const kind = ['video', 'podcast', 'social'].includes(item.kind) ? item.kind : 'reading';
  const media = kind === 'video' || kind === 'podcast';
  const showArt = media || (heading === 'h2' && date && !disclosePassages);
  const art = showArt && !item.extra?.warning && !item.localLabel?.localOnly ? renderThumb(item) : '';
  const playing = state.podcast?.playingId === id;
  const play = media && !state.isReadOnly && playableOf(item, state)
    ? `<button type="button" class="story-play" data-action="pod-play" data-id="${escapeHtml(id)}" aria-label="${playing ? 'Pause' : 'Play'} ${escapeHtml(title)}">${iconSvg(playing ? 'pause' : 'play', 15)}</button>` : '';
  return `<div class="story-perspective" draggable="${!state.isReadOnly && !item.private}" data-format="${kind}" data-key="perspective-${escapeHtml(id)}" data-story-id="${escapeHtml(id)}">
    ${bookmark(item, state)}
    ${art || `<span class="format-disc" aria-hidden="true">${iconSvg(kind, 16)}</span>`}${play}
    <${heading}${post ? ' class="story-byline"' : ''}><button type="button" data-action="select-item" data-id="${escapeHtml(id)}" aria-current="${id === selectedId}">${post ? `<span aria-hidden="true">${originMark(state, item)}</span>` : ''}${escapeHtml(headingText)}</button></${heading}>
    <div class="story-meta">${date || !post ? `<p class="story-byline">${byline && !post ? `<span aria-hidden="true">${originMark(state, item)}</span>${escapeHtml(byline)}` : ''}
      ${date && byline && !post ? ' · ' : ''}${date}</p>` : ''}${original(item.sourceUrl, headingText)}</div>
    ${post ? `<figure><blockquote>${escapeHtml(shortContext(post))}</blockquote></figure>`
      : summary || (visible.length ? visible.map((passage) => renderPassage(passage, true)).join('') : contextOf(item))}
    ${!post && more.length ? `<details data-key="more-excerpts"><summary>More excerpts (${more.length})</summary>
      ${more.map((passage) => renderPassage(passage)).join('')}</details>` : ''}
  </div>`;
}

function discoverySections(discovery, heading, state) {
  if (!discovery) return '';
  const { bluesky, x } = discovery;
  return `${bluesky.length ? `<section class="story-related story-bluesky">
    <${heading}>From Bluesky search</${heading}>
    <div class="story-voices">${bluesky.map(({ item, text }) => {
      const excerpt = text.length > 280 ? text.slice(0, 279).replace(/\s+\S*$/u, '') + '…' : text;
      const byline = [...new Set([item.author, item.extra.handle].filter(Boolean))].join(' · ');
      return `<div class="story-perspective" data-key="discovery-${escapeHtml(item.id)}">
        ${bookmark(item, state)}
        <figure><blockquote>${escapeHtml(excerpt)}</blockquote><figcaption>${escapeHtml(byline)}</figcaption></figure>
        ${original(item.sourceUrl, byline)}
      </div>`;
    }).join('')}</div>
  </section>` : ''}
  ${x.length ? `<section class="story-related story-x-topics">
    <${heading}>Related topics on X</${heading}>
    <div class="story-voices">${x.map(({ item, url, handle, query }) => {
      const label = [query, handle && `@${handle}`].filter(Boolean).join(' · ');
      return `<div class="story-perspective" data-key="perspective-${escapeHtml(item.id)}" data-story-id="${escapeHtml(item.id)}">${original(url, label, label)}${bookmark(item, state)}</div>`;
    }).join('')}</div>
  </section>` : ''}`;
}

function story(group, state, discovery) {
  const { selectedId } = state;
  const [lead, ...related] = selectStoryExcerpts(group);
  const newest = group.reduce((first, item) => newestFirst(first, item) <= 0 ? first : item);
  const visible = related.slice(0, VISIBLE_PERSPECTIVES);
  const more = related.slice(visible.length);
  const voice = (item) => perspective(item, { heading: 'h3', state, passageLimit: 1, showPost: true });
  const additional = more.length + (discovery?.bluesky.length || 0) + (discovery?.x.length || 0);
  return `<article class="story-entry" data-key="story-${escapeHtml(newest.id)}">
    ${perspective(lead, { heading: 'h2', state, passageLimit: 1, showPost: true, disclosePassages: true, date: dateOf(lead) })}
    ${visible.length ? `<section class="story-related" aria-label="Related perspectives">
      <div class="story-voices">${visible.map(voice).join('')}</div>
    </section>` : ''}
    ${additional ? `<details class="story-more" data-key="more-perspectives"${more.some(({ id }) => id === selectedId) ? ' open' : ''}>
      <summary>More perspectives (${additional})</summary>
      ${more.length ? `<div class="story-voices">${more.map(voice).join('')}</div>` : ''}
      ${discoverySections(discovery, 'h3', state)}
    </details>` : ''}
  </article>`;
}

// Require matching identity and substantial original wording on two networks.
// Grok's wording and content behind warnings aren't identity or text evidence.
function withoutCrossPosts(items) {
  const seen = new Map();
  const duplicates = new Set();
  for (const item of items.filter(storyEligible).sort(storyOrder)) {
    const network = socialNetworkOf(item);
    if (!['mastodon', 'bluesky'].includes(network) || item.extra?.warning || item.extra?.repostedBy) continue;
    const handle = item.extra?.handle?.toLowerCase().match(/^@([^@.]+)/u)?.[1];
    const author = item.author?.trim().toLowerCase();
    const body = item.body?.replace(/\s+/gu, ' ').trim();
    if (!handle || !author || !body || body.length < 80 || !Number.isFinite(item.publishedAt)) continue;
    const key = JSON.stringify([handle, author, body]);
    const matches = seen.get(key) || [];
    if (matches.some((other) => socialNetworkOf(other) !== network
      && Math.abs(other.publishedAt - item.publishedAt) <= 86400_000)) duplicates.add(item.id);
    else {
      matches.push(item);
      seen.set(key, matches);
    }
  }
  return items.filter(({ id }) => !duplicates.has(id));
}

function railSection(label, items, render, extraClass = '', limit = 2) {
  if (!items.length) return '';
  return `<section class="story-supporting ${extraClass}" aria-label="${label}" data-key="${label}">
    <h2>${label === 'YouTube' ? iconSvg('video', 18) + ' Watch' : label === 'Podcasts' ? iconSvg('podcast', 18) + ' Listen' : label}</h2>
    ${items.slice(0, limit).map(render).join('')}
    ${items.length > limit && extraClass === 'story-commentary'
      ? `<details data-key="more-x"><summary>More posts (${items.length - limit})</summary>${items.slice(limit).map(render).join('')}</details>` : ''}
  </section>`;
}

/**
 * A quiet day has a few items below an empty top. Hundreds below with nothing on top is a fault: Counterphase does not
 * know what the person likes, so it says so and offers the place to tell it.
 */
export function renderEmptyTop(count) {
  const items = `${count.toLocaleString('en-GB')} ${count === 1 ? 'item' : 'items'}`;
  if (count < EMPTY_TOP_FAULT) return `<p class="priority-empty-top mute">Nothing stands out right now. ${items} below.</p>`;
  return `<div class="sst priority-empty-top priority-empty-fault" role="status">
    <span>None of the ${items} below stood out. Counterphase doesn’t know enough about what you like yet.</span>
    <button type="button" class="b sst-act" data-action="open-setting" data-id="you">Choose what you like</button>
  </div>`;
}

function priorityRow(state, item, importance, layout = 'row') {
  return renderTypeRow(state, item, {}, { importance, layout });
}

/**
 * A long folded section draws only its first rows; "Show all N" draws the rest when asked, so hundreds of rows are never
 * put on the page at once.
 */
const LIST_SHOWN = 30;

function foldedRows(state, list, key, render) {
  const whole = state.view?.whole?.includes?.(key);
  // The open item is always drawn, also past the first rows (Test 7, B2).
  const selected = list.findIndex((item) => item.id === state.selectedId) + 1;
  const shown = whole ? list : list.slice(0, Math.max(FOLDED_SHOWN, selected));
  const rest = list.length - shown.length;
  return render(shown) + (rest > 0 ? `<button type="button" class="more priority-show-all" data-action="show-whole" data-id="${key}" data-key="${key}-all">Show all ${list.length.toLocaleString('en-GB')}</button>` : '');
}

/** A section under the best picks: its whole bar is the button, and it is closed until the person opens it. */
function foldedSection(state, list, { cls, dataKey, header, title }, content) {
  const isOpen = feedSectionOpen(state, header, list);
  return `<details class="${cls}" data-key="${dataKey}" data-remember="${header}"${isOpen ? ' open' : ''}><summary class="fold" aria-expanded="${isOpen}"><span class="lgs priority-avatars">${list.slice(0, 3).map(item => renderAvatar(state, item)).join('')}</span>${title}<span class="mute" style="font-weight: 400;">${list.length}</span><span class="push mute fold-show" style="font-weight: 500;">Show</span><span class="push mute fold-hide" style="font-weight: 500;">Hide</span></summary>${feedArchiveButton(state, list)}${content}</details>`;
}

export function listenGroups(state, items) {
  const going = inProgressItems(items);
  const queued = (state.podcast?.queue || []).map((id) => items.find((item) => item.id === id)).filter((item) => item && !going.includes(item));
  const taken = new Set([...going, ...queued].map((item) => item.id));
  const fresh = items.filter((item) => !taken.has(item.id)).sort(newestFirst);
  return { going, queued, fresh };
}

export function listenScreenRows(state, items) {
  const { going, queued, fresh } = listenGroups(state, items);
  return [...going, ...queued, ...fresh];
}

export function renderStories(state) {
  const { visibleItems } = state;
  const empty = renderSourceFilterEmpty(state) || renderXSocialEmpty(state) || renderNothingYet(state) || '<div class="empty-state"><h3>No items to show</h3></div>';
  if (feedLookOf(state) !== 'stories') {
    const isListen = feedListOf(state.section) === 'listen' && (state.statusFilter || 'active') === 'active';
    if (!visibleItems.length) return empty;
    const items = distinctXPosts(visibleItems);
    if (feedLookOf(state) === 'priority' && !state.query?.trim() && state.section === 'feed') {
      const job = sortingJobsOf(state.server).feed;
      const sorting = {
        sortingOff: isSortingOff(job),
        amount: state.view?.density ? densityOf(state, 'feed') : 'balanced',
        favourites: state.feed?.favourites,
        favouritesRankHigher: state.feed?.favouritesRankHigher !== false,
        keepDays: state.keep?.limits?.feedDays,
      };
      const hold = state.feed?.sortHold;
      const arrange = (list) => priorityTiers(list, state.interests, sorting);
      const { tiers } = hold
        ? holdFeedOrder(hold, items, arrange, (item) => isSortedItem(item, sorting), {
          visible: state.isServerMode, scope: feedHoldScope(state, sorting), openedId: state.revealId === state.openedId ? state.openedId : null,
        })
        : { tiers: arrange(items) };
      if (hold) hold.rendered = renderedPriorityPlaces(tiers);
      const { first, knowing, more = [], lower, unsorted, reasons = new Map() } = tiers;
      const finishedAt = finishedTimes().feed;
      const displayTotal = Number.isFinite(finishedAt) && stageOf(job) === 'done' ? sourceMenuDataFor(state).total : undefined;
      const status = renderSortingLine(listLine(job, 'feed', { finishedAt, displayTotal, counted: false }), 'feed') + (hold ? renderHeldUpdate(hold, 'feed') : '');
      // Rows on top carry the reason of the one decision (shared/feed-decision.js), so the person can tell why.
      const rows = (list, layout, name) => {
        const markup = renderListRows(state, name, list, item => priorityRow(state, item, reasons.get(item.id) ? { tier: 'second', reason: reasons.get(item.id) } : null, layout),
          { estimate: feedPresentationOf(state) === 'cards' && layout !== 'low' ? 146 : 92 });
        return feedPresentationOf(state) === 'cards' && layout !== 'low' ? `<div class="pcs">${markup}</div>` : markup;
      };
      const leadClass = feedPresentationOf(state) === 'list' ? 'feed-flat' : 'pcs';
      const hasSelected = (list) => list.some(item => item.id === state.selectedId);
      const emptyTop = !first.length && !knowing.length && !more.length && !unsorted.length && (!job || ['done', 'off'].includes(job.state));
      const shownUnsorted = unsorted.slice(0, UNSORTED_SHOWN);
      const moreUnsorted = unsorted.slice(UNSORTED_SHOWN);
      // Held rows retain their positions. Their status still comes from the live items.
      const stillUnsorted = unsorted.filter(item => !isSortedItem(item, sorting)).length;
      const heading = unsortedHeading(job, 'feed', { shown: stillUnsorted, held: unsorted.length - stillUnsorted });
      const summaryTop = [...first.map(({ item }) => item), ...knowing].slice(0, SUMMARY_PRIORITY_LIMIT).map(({ id }) => id);
      return `${status}<div class="priority-list" data-summary-top="${escapeHtml(JSON.stringify(summaryTop))}">
        ${first.length ? `<h2 class="g1">Don’t miss${feedArchiveButton(state, first.map(({ item }) => item))}</h2><div class="${leadClass}">${first.map(({ item, importance }, index) => priorityRow(state, item, importance, index ? 'half' : 'hero')).join('')}</div>` : ''}
        ${knowing.length ? `<h2 class="g2">Worth knowing${feedArchiveButton(state, knowing)}</h2>${rows(knowing, 'row', 'feed-knowing')}` : ''}
        ${more.length ? foldedSection(state, more, { cls: 'priority-more', dataKey: 'show-more', header: 'feed-show-more', title: 'Other good choices' }, foldedRows(state, more, 'feed:show-more', (list) => rows(list, 'row', 'feed-more'))) : ''}
        ${emptyTop && lower.length ? renderEmptyTop(lower.length) : ''}
        ${lower.length ? foldedSection(state, lower, { cls: 'priority-lower', dataKey: 'lower-priority', header: 'feed-lower-priority', title: 'Lower priority' }, foldedRows(state, lower, 'feed:lower', (list) => rows(list, 'low', 'feed-lower'))) : ''}
        ${unsorted.length ? `<section class="priority-unsorted" aria-label="Not sorted yet" data-key="not-sorted-yet">
          <h2 class="g2">${renderUnsortedHeading(heading)}${renderUnsortedAction(heading, 'feed')}${feedArchiveButton(state, unsorted)}</h2>${rows(shownUnsorted, 'row', 'feed-unsorted-top')}
          ${moreUnsorted.length ? `<details class="priority-unsorted-more" data-key="not-sorted-more" data-remember="feed-not-sorted-more" ${disclosureOpen(state, 'feed-not-sorted-more', hasSelected(moreUnsorted)) ? 'open' : ''}><summary class="more">Show all ${unsorted.length}</summary>${rows(moreUnsorted, 'row', 'feed-unsorted-rest')}</details>` : ''}
        </section>` : ''}
      </div>`;
    }
    // Listen & watch, as the design has it: what you were part-way through, what you queued, then what is new.
    if (isListen && !state.query?.trim()) {
      const { going, queued, fresh } = listenGroups(state, items);
      const key = `feed:list:${state.section}:new`;
      const shownFresh = state.view?.whole?.includes?.(key) ? fresh : fresh.slice(0, Math.max(LIST_SHOWN, fresh.findIndex(({ id }) => id === state.selectedId) + 1));
      const cards = feedPresentationOf(state) === 'cards';
      const group = (title, list, id) => list.length ? `<h2 class="g2" id="listen-${id}">${title} <span class="mute">${list.length}</span></h2><div class="listen-group${cards ? ' pcs' : ''}" role="group" aria-labelledby="listen-${id}">${renderListRows(state, `listen-${id}`, list, item => priorityRow(state, item, null, 'row'), { estimate: cards ? 146 : 100 })}</div>` : '';
      const moreFresh = fresh.length - shownFresh.length;
      return `<div class="priority-list listen-list">${group('Continue', going, 'continue')}${group('Up next', queued, 'next')}${group(going.length || queued.length ? 'New' : 'Newest first', shownFresh, 'new')}</div>${moreFresh > 0
        ? `<button type="button" class="more priority-show-all feed-show-more" data-action="show-whole" data-id="${key}" data-key="${key}-more" aria-label="Show more: ${moreFresh.toLocaleString('en-GB')} more items">Show more</button>` : ''}`;
    }
    // Never hundreds at once (design of 21 December): the first 30, then Show more.
    const key = `feed:list:${state.section}:${state.statusFilter || 'active'}`;
    const sorted = items.sort(newestFirst);
    const shown = state.view?.whole?.includes?.(key) ? sorted : sorted.slice(0, Math.max(LIST_SHOWN, sorted.findIndex(({ id }) => id === state.selectedId) + 1));
    const more = sorted.length - shown.length;
    const cards = feedPresentationOf(state) === 'cards';
    const estimate = cards ? (state.section === 'reading' ? 225 : 146) : 92;
    return `<div class="priority-list${cards ? ' pcs' : ''}">${renderListRows(state, key, shown, item => priorityRow(state, item, null, 'row'), { estimate })}</div>${more > 0
      ? `<button type="button" class="more priority-show-all feed-show-more" data-action="show-whole" data-id="${key}" data-key="${key}-more" aria-label="Show more: ${more.toLocaleString('en-GB')} more items">Show more</button>` : ''}`;

  }
  const items = withoutCrossPosts(visibleItems);
  const isRailItem = (item) => ['mastodon', 'bluesky'].includes(socialNetworkOf(item))
    || ['Podcast', 'YouTube'].includes(storyPlatform(item));
  const groups = groupStories(items).filter((group) => group.length > 1 || !isRailItem(group[0]));
  const allCommentary = storyCommentary(items);
  const { entries, attachedX } = storyDiscoveries(groups, allCommentary, { ...state, visibleItems: items });
  const used = new Set(groups.flat().map(({ id }) => id));
  for (const { bluesky } of entries.values()) {
    for (const { item } of bluesky) used.add(item.id);
  }
  const latest = items.filter((item) => storyEligible(item) && !used.has(item.id)).sort(newestFirst);
  const commentary = allCommentary.filter(({ id }) => !attachedX.has(id)).sort(newestFirst);
  const favourites = (item) => !item.extra?.topicId && item.sourceLabel === 'X via Grok';
  const grok = (item) => grokPerspective(item, grokPostOf(item), state);
  const row = (item) => perspective(item, { heading: 'h3', state, passageLimit: 1, showPost: true, disclosePassages: true });
  const posts = railSection('X favourites', commentary.filter(favourites), grok, 'story-commentary')
    + railSection('Mastodon', latest.filter((item) => socialNetworkOf(item) === 'mastodon'), row)
    + railSection('Bluesky', latest.filter((item) => socialNetworkOf(item) === 'bluesky'), row)
    + railSection('X commentary', commentary.filter((item) => !favourites(item)), grok, 'story-commentary', 5);
  const media = railSection('YouTube', latest.filter((item) => storyPlatform(item) === 'YouTube'), row, 'story-watch', 3)
    + railSection('Podcasts', latest.filter((item) => item.kind === 'podcast'), row, 'story-listen', 3);
  const rail = (media ? `<div class="story-media">${media}</div>` : '')
    + (posts ? `<div class="story-posts"><h2>${iconSvg('social', 18)} Posts</h2>${posts}</div>` : '');
  const hasTopicSummary = items.some((item) => storyEligible(item) && grokPostOf(item)?.role === 'topic');
  if (!groups.length && !rail && !hasTopicSummary) return empty;
  return `<div class="story-feed story-overview" data-key="story-overview">
    ${groups.length ? `<div class="story-stack"><h2>${iconSvg('reading', 18)} Read</h2>${renderListRows(state, 'feed-stories', groups, group => story(group, state, entries.get(group[0].id)), { keyOf: group => group[0].id, idsOf: group => group.map(({ id }) => id), estimate: 230 })}</div>` : ''}
    ${rail || hasTopicSummary ? `<aside class="story-rail" aria-label="Latest from your sources">
      ${rail}
      ${hasTopicSummary ? '<p class="story-byline">Grok topic summaries are available in <button type="button" class="story-newest-link" data-action="feed-look" data-look="list">All items</button>.</p>' : ''}
    </aside>` : ''}
  </div>`;
}
