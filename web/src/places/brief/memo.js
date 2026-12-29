import { playableOf } from '../../player/playable.js';
import { escapeHtml } from '../../shared/html.js';
import { iconSvg, voiceWaveSvg } from '../../shared/icons.js';
import { whyOf } from '../../shared/parts.js';
import { preparedSummary } from '../../shared/relatedStories.js';
import { renderTray, rowClasses } from '../../shared/row.js';
import { isGrokX } from '../../shared/xPost.js';
import { creatorName } from '../../shared/showName.js';
import { canPlayStoryExcerpt, isExcerptTime } from '../feed/excerpt-playback.js';
import { groupStories, selectStoryExcerpts, storyEligible } from '../feed/stories.js';
import { favouriteSet, isFavouriteItem } from '../feed/tiers.js';

const STORY_LIMIT = 3;
const PERSPECTIVE_LIMIT = 2;

export function memoOf(state, feed) {
  const favourites = favouriteSet(state.feed?.favourites);
  const rank = (item) => isFavouriteItem(item, favourites) ? 0 : whyOf(state, item) ? 1 : 2;
  const candidates = feed.filter((item) => storyEligible(item) && !item.lowered && !item.extra?.warning
    && !isGrokX(item) && (item.storyEvidence || preparedSummary(item)));
  const positions = new Map(candidates.map((item, index) => [item.id, rank(item) * candidates.length + index]));
  const priority = (a, b) => positions.get(a.id) - positions.get(b.id);
  const stories = groupStories(candidates).map((group) => group.sort(priority))
    .sort(([a], [b]) => priority(a, b)).slice(0, STORY_LIMIT)
    .map((group) => selectStoryExcerpts(group.slice(0, PERSPECTIVE_LIMIT)));
  const featured = new Set(stories.flatMap((group) => group.map(({ id }) => id)));
  return { stories, later: feed.filter(({ id }) => !featured.has(id)) };
}

function shortCopy(text) {
  const line = text?.replace(/\s+/gu, ' ').trim() || '';
  return line.length > 260 ? line.slice(0, 261).replace(/\s+\S*$/u, '').slice(0, 260) + '…' : line;
}

function renderPerspective(state, item, isLead) {
  const id = escapeHtml(item.id);
  const evidence = item.storyEvidence;
  const passage = evidence?.passages?.[0] || evidence;
  const quote = passage?.quote?.trim();
  const summary = preparedSummary(item);
  const byline = [...new Set([creatorName(item), item.sourceLabel].filter(Boolean))].join(' · ');
  const credit = passage?.speaker && ![creatorName(item), item.sourceLabel].includes(passage.speaker) ? passage.speaker : '';
  const open = (label, cls = '', aria = '') => `<button type="button" class="${cls}" data-action="select-item" data-id="${id}"${aria ? ` aria-label="${aria}"` : ` aria-current="${state.selectedId === item.id}"`}>${label}</button>`;
  const title = open(escapeHtml(item.title), 'open brief-citation');
  const play = !state.isReadOnly && playableOf(item, state);
  const playExcerpt = isExcerptTime(passage?.timeSec) && canPlayStoryExcerpt(item, state);
  const isPlaying = state.podcast?.playingId === item.id;
  // The episode reader already offers the publisher's own transcript when available.
  const hasTranscript = item.kind === 'podcast' && (item.transcript?.length
    || (state.isServerMode && !state.isReadOnly && item.transcriptRevision));
  const time = playExcerpt ? `${Math.floor(passage.timeSec / 60)}:${String(Math.floor(passage.timeSec % 60)).padStart(2, '0')}` : '';
  const format = item.kind === 'video' ? 'Watch' : 'Listen';
  const media = play
    ? `<button type="button" data-action="pod-play" data-id="${id}" aria-label="${isPlaying ? 'Pause' : format} ${escapeHtml(item.title)}">${iconSvg(isPlaying ? 'pause' : 'play', 13)} ${isPlaying ? 'Pause' : format}</button>`
    : '';
  const reason = isLead ? whyOf(state, item) : '';
  return `<div class="${rowClasses(state, item, 'item-card brief-perspective')}" id="item-${id}" data-id="${id}" data-key="${id}">
    <p class="brief-prose">${title}${byline ? ` <span class="brief-credit">${escapeHtml(byline)}</span>` : ''}
      ${quote ? `<span class="brief-evidence">${credit ? `${escapeHtml(credit)} · ` : ''}<q>${escapeHtml(shortCopy(quote))}</q></span>`
        : summary ? `<span class="brief-evidence"><span class="brief-credit">AI summary · </span>${escapeHtml(shortCopy(summary))}</span>`
          : ''}</p>
    ${media || hasTranscript || time ? `<div class="brief-formats">
      ${hasTranscript ? open('Read transcript', '', `Read transcript for ${escapeHtml(item.title)}`) : ''}
      ${media}
      ${time ? `<button type="button" data-action="story-play-excerpt" data-id="${id}" data-sec="${passage.timeSec}" aria-label="Play ${escapeHtml(item.title)} from ${time}">Play from ${time}</button>` : ''}
    </div>` : ''}
    ${reason ? `<p class="brief-pick-reason">${escapeHtml(reason)}</p>` : ''}
    ${renderTray(state, item)}
  </div>`;
}

export function renderMemo(state, stories, menu) {
  if (!stories.length) return '';
  return `<section class="brief-paper" aria-labelledby="brief-memo-title">
    <header class="brief-paper-head">${voiceWaveSvg(16)}<h2 id="brief-memo-title">Worth your time</h2>${menu}</header>
    <ol class="brief-memo-list" role="list">
      ${stories.map((group) => `<li data-key="memo-${escapeHtml(group[0].id)}"><span class="brief-memo-number" data-format="${escapeHtml(group[0].kind)}" aria-hidden="true">${iconSvg(['video', 'podcast', 'social'].includes(group[0].kind) ? group[0].kind : 'reading', 16)}</span>${group.map((item, index) => renderPerspective(state, item, index === 0)).join('')}</li>`).join('')}
    </ol>
  </section>`;
}
