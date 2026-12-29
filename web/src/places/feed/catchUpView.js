/**
 * Catch up, drawn: the filter in the Feed's row, the list by source, the end of the round, and what it adds to the
 * reading pane. It asks for no summary itself: a row with `select-item` is what the list already reports for one.
 */
import { renderQuoting } from '../../shared/quotingMark.js';
import { designSurface } from '../../design/production.js';
import { chaptersFromNotes, chaptersOf } from '../../player/chapters.js';
import { playableOf } from '../../player/playable.js';
import { rowDetail } from '../../player/views.js';
import { summaryIsPrivate } from '../../reader/openedSummary.js';
import { aiMark } from '../../shared/aiMark.js';
import { escapeHtml as esc, formatTime } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { identityName, identityOf } from '../../shared/identity.js';
import { initialsOf } from '../../shared/initials.js';
import { feedTitle } from '../../shared/importance.js';
import { renderTime, timeWords } from '../../shared/itemTime.js';
import { hasPlayable, itemType, withoutAddresses } from '../../shared/itemType.js';
import { renderAvatar } from '../../shared/parts.js';
import { shortcutLabelOf } from '../../shared/shortcuts.js';
import { isCatchUp } from './catchUpOpen.js';
import { catchUpLayout, catchUpRound, isTallyOf } from './catchUpRound.js';
import { feedSummary, supportedFeedSummary } from './row-copy.js';
import { feedSourceNameOf, isFromFavourite } from './sourceFilter.js';
import { favouriteSet, foldName } from './tiers.js';
import { renderManageFavourites } from './views.js';

const KINDS = Object.freeze({
  article: ['reading', 'Article'], video: ['video', 'Video'], podcast: ['podcast', 'Podcast'],
  post: ['social', 'Post'], newsletter: ['newsletter', 'Newsletter'],
});
const WORDS_A_MINUTE = 230;

const plural = (number, word) => `${number} ${word}${number === 1 ? '' : 's'}`;
const listWords = (words) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`);
const span = (minutes) => (minutes < 60 ? `${minutes} min` : `${Math.round(minutes / 60)} h`);

/**
 * A moment that stays true while the page stands: "07:10" today, else "yesterday 18:40", "Tuesday 20:15" or
 * "10 Dec 18:40". Never "5 min ago", which would be wrong a minute later.
 */
function momentWords(at, now = Date.now()) {
  const date = new Date(at);
  const clock = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  if (date.toDateString() === new Date(now).toDateString()) return clock;
  const day = timeWords(at, now, 'short');
  return `${day === 'Yesterday' ? 'yesterday' : day} ${clock}`;
}

const finishedWords = (at) => {
  const words = momentWords(at);
  return /^\d/.test(words) && words.length === 5 ? `at ${words}` : words;
};

/** The first filter of the Feed's row, with how much is waiting. */
export function renderCatchUpTab(state) {
  if (!state.isServerMode) return '';
  const count = catchUpRound(state).remaining;
  return `<button type="button" class="cu-tab" data-action="catch-up" aria-pressed="${isCatchUp(state)}">Catch up${count ? `<span class="cu-count" aria-label="${count} new">${count}</span>` : ''}</button>`;
}

/**
 * What a row says about its item. A post is its own words. Otherwise the summary the app writes for rows on screen,
 * with its mark; until there is one, or with no AI, the publisher's own description without it.
 */
export function catchUpText(item, { longer = false } = {}) {
  if (itemType(item) === 'post') {
    const words = item.extra?.warning || item.extra?.postText || item.body || item.excerpt || item.title || '';
    return { post: withoutAddresses(words) || feedTitle(item), text: '', isAi: false, basis: '' };
  }
  const written = supportedFeedSummary(item);
  if (written) {
    const type = itemType(item);
    const spoken = item.overviewWriter?.from === 'transcript';
    const basis = spoken ? '' : type === 'video' ? 'From description' : type === 'podcast' ? 'From show notes' : '';
    return { post: '', text: (longer && item.contextSummary?.text) || written, isAi: true, basis };
  }
  // A private item keeps to the row's own rule: nothing that was written about it.
  if (item.private && item.summaryBy) return { post: '', text: '', isAi: false, basis: '' };
  const own = feedSummary({
    ...item, overview: '', summaryBy: '', gist: item.summaryBy ? '' : item.gist,
    excerpt: item.excerpt || String(item.body || '').slice(0, 400),
  }, feedTitle(item));
  return { post: '', text: own, isAi: false, basis: '' };
}

/** U is Up next here, unless the person gave U to something else. */
const upNextKey = (state) => (Object.values(state.shortcuts || {}).includes('u') ? '' : 'U');

const mark = (name, round = false, shown = name) => `<span class="cu-mark tone-${identityOf(name)}${round ? ' is-round' : ''}" aria-hidden="true">${esc(initialsOf(shown) || '?')}</span>`;

/** A source's face is the one drawn everywhere, with its site's picture. A favourite who is a person keeps their letters. */
const sourceMark = (state, item, name) => (item && item.kind !== 'social' && foldName(item.sourceLabel) === foldName(name)
  ? renderAvatar(state, item, 'cu-mark') : '');

const kindOf = (item) => {
  const type = itemType(item);
  const [icon, label] = KINDS[type];
  return `<span class="cu-kind c-${type}">${iconSvg(icon, 12)}<b>${label}</b></span>`;
};

function row(state, item, options) {
  const id = esc(item.id);
  const isOn = item.id === state.selectedId;
  const type = itemType(item);
  const { post, text, isAi, basis } = catchUpText(item, options);
  const length = type === 'post' ? '' : rowDetail(item);
  const action = (name, icon, label, key) => `<button type="button" class="cu-ib" data-action="${name}" data-id="${id}" aria-label="${label}" title="${label}${key ? ` (${esc(key)})` : ''}">${iconSvg(icon, 15)}</button>`;
  return `<div class="cu-row${isOn ? ' on' : ''}" data-id="${id}" data-key="catch-up-${id}">
    <button type="button" class="cu-main" data-action="select-item" data-id="${id}"${isOn ? ' aria-current="true"' : ''}>
      <span class="cu-meta">${kindOf(item)}${length ? `<span>${esc(length)}</span>` : ''}${renderTime(item.publishedAt, { form: 'wide' })}${item.private ? `<span class="cu-private">${iconSvg('lock', 12)}Private</span>` : ''}${basis ? `<span class="cu-basis">${basis}</span>` : ''}</span>
      ${post ? `<span class="cu-post" dir="auto">${esc(post)}${renderQuoting(item)}</span>` : `<span class="cu-title" dir="auto">${esc(feedTitle(item))}</span>
      ${text ? `<span class="cu-gist${options?.longer ? ' is-long' : ''}" dir="auto">${isAi ? aiMark() : ''}${esc(text)}</span>` : ''}`}
      ${options?.why ? `<span class="cu-why" dir="auto">Worth your time: ${esc(options.why)}</span>` : ''}
    </button>
    <span class="cu-acts">${action('select-item', 'external', 'Open', 'Enter')}${state.isReadOnly ? '' : `${hasPlayable(item) ? action('catch-up-next', 'queueAdd', 'Up next', upNextKey(state)) : ''}${action('save', 'saved', 'Save', shortcutLabelOf(state.shortcuts, 'save'))}${action('done', 'done', 'Done', shortcutLabelOf(state.shortcuts, 'done'))}`}</span>
  </div>`;
}

/** The next item of a busy source, as a title only. Not `select-item`, so no summary is asked for a line without one. */
const titleLine = (state, item) => `<button type="button" class="cu-next${item.id === state.selectedId ? ' on' : ''}" data-action="open-report" data-id="${esc(item.id)}" data-key="catch-up-${esc(item.id)}">${kindOf(item)}<span dir="auto">${esc(feedTitle(item))}</span>${renderTime(item.publishedAt, { form: 'wide' })}</button>`;

/** What this favourite has been saying this week. Nothing stands here until there are sentences to show. */
function saidThisWeek(said) {
  return said ? `<div class="cu-week"><p dir="auto">${aiMark()}${esc(said.saying)}</p><small>from ${said.count} items this week</small></div>` : '';
}

function group(state, { key, name, full, lines, hidden, items, why, isFolded }, options) {
  const count = items.length;
  const isPerson = full[0]?.kind === 'social';
  const more = hidden.length ? `<button type="button" class="cu-more" data-action="catch-up-more" data-key="${esc(key)}">${hidden.length} more${options.density === 'calm' ? ` from ${esc(name)}` : ''} ${iconSvg('down', 13)}</button>` : '';
  const who = `${sourceMark(state, full[0], name) || mark(identityName(full[0]) || name, isPerson, name)}<b dir="auto">${esc(name)}</b><span class="cu-star" title="Favourite">${iconSvg('starFill', 12)}</span><span class="cu-mute">${count} new</span>`;
  // The header row folds the section. What has been said this week stays in view.
  const title = state.isReadOnly ? `<span class="cu-fold">${who}</span>`
    : `<button type="button" class="cu-fold" data-action="catch-up-fold" data-group="${esc(key)}" data-key="catch-up-fold-${esc(key)}" aria-expanded="${!isFolded}">${who}<span class="cu-chevron">${iconSvg('down', 13)}</span></button>`;
  return `<section class="cu-group${isFolded ? ' is-folded' : ''}" aria-label="${esc(name)}">
    <header class="cu-src">${title}
      ${state.isReadOnly ? '' : `<button type="button" class="cu-link" data-action="catch-up-done" data-key="${esc(key)}">${iconSvg('done', 14)}${count === 1 ? 'All done' : `All ${count} done`}</button>`}</header>
    ${saidThisWeek(state.catchUp.week?.[key])}
    ${isFolded ? '' : `${full.map((item) => row(state, item, { ...options, why: why.get(item.id) })).join('')}${lines.map((item) => titleLine(state, item)).join('')}${more}`}
  </section>`;
}

/** "Fold all" and "Open all", each while there is something for it to do. */
function foldAll(state, layout) {
  if (state.isReadOnly) return '';
  const button = (on, label) => `<button type="button" class="cu-link" data-action="catch-up-fold-all" data-on="${on}" data-key="catch-up-fold-all-${on}">${label}</button>`;
  return `<div class="cu-folds">${layout.some(({ isFolded }) => !isFolded) ? button(true, 'Fold all') : ''}${layout.some(({ isFolded }) => isFolded) ? button(false, 'Open all') : ''}</div>`;
}

/** About how long what is on screen takes to read, and everything in full. */
function timesOf(layout, options) {
  const shown = layout.filter(({ isFolded }) => !isFolded).flatMap(({ full, lines }) => [
    ...full.map((item) => { const { post, text } = catchUpText(item, options); return `${post || `${feedTitle(item)} ${text}`}`; }),
    ...lines.map((item) => feedTitle(item)),
  ]).join(' ');
  const seconds = layout.flatMap(({ items }) => items).reduce((sum, item) => {
    if (item.durationSec) return sum + item.durationSec;
    return sum + 60 * (item.readMinutes || Math.max(1, Math.round(String(item.body || '').split(/\s+/u).length / WORDS_A_MINUTE)));
  }, 0);
  return { shown: Math.max(1, Math.round(shown.split(/\s+/u).length / WORDS_A_MINUTE)), full: Math.max(1, Math.round(seconds / 60)) };
}

function status(round, layout, options, isFirst) {
  const chosen = round.total - round.remaining;
  // Before the first finish there is no moment to name.
  const from = isFirst ? 'The last 3 days.' : `Since ${momentWords(round.since)}.`;
  const times = timesOf(layout, options);
  const hasMore = layout.some(({ lines, hidden, isFolded }) => isFolded || lines.length || hidden.length);
  const about = hasMore ? `About ${span(times.shown)} for what is shown, ${span(times.full)} in full.` : `about ${span(times.shown)}.`;
  const words = chosen ? `${chosen} of ${round.total} done with.`
    : `${round.remaining} new from ${plural(layout.length, 'favourite')}${hasMore ? `. ${about}` : `, ${about}`}`;
  return `<div class="cu-status">
    <p><b>${from}</b> ${words}</p>
    <span class="cu-progress" role="progressbar" aria-label="Chosen" aria-valuemin="0" aria-valuemax="${round.total}" aria-valuenow="${chosen}"><i style="width:${Math.round((chosen / round.total) * 100)}%"></i></span>
  </div>`;
}

/** The favourite feeds that could not be checked, so that "everything" stays honest. */
function failedSources(state) {
  const set = favouriteSet(state.feed?.favourites);
  return (state.server?.checks || []).filter(({ id, title, type, state: how }) => how === 'failed' && !['mail', 'calendar'].includes(type)
    && (set.has(foldName(title)) || state.items.some((item) => item.sourceId === id && isFromFavourite(item, set))))
    .map(({ title }) => title);
}

const failedLine = (names) => (names.length
  ? `<p class="cu-failed" role="status">${iconSvg('eye', 14)}<span>${esc(listWords(names))} could not be checked.</span></p>` : '');

const chooseButton = '<button type="button" class="cu-pill" data-action="manage-favourites">Choose favourites</button>';

function ending(state, tally, at, failed) {
  const choices = tally && [
    tally.saved ? `${tally.saved} saved` : '',
    tally.queued ? `${tally.queued} in Up next` : '',
    tally.done ? `${tally.done} done` : '',
  ].filter(Boolean).join(', ');
  const failedSet = new Set(failed.map(foldName));
  // Favourites that changed since the finish: nothing is new from any of them, and the old counts are about others.
  const favourites = state.feed?.favourites || [];
  const isSame = isTallyOf(tally, favourites);
  const quiet = (isSame ? tally?.quiet || [] : favourites).filter((name) => !failedSet.has(foldName(name)));
  const canUndo = !state.isReadOnly && state.undoStack?.at(-1)?.catchUp;
  return `<div class="cu-end">
    <span class="cu-tick">${iconSvg('check', 24)}</span>
    <h2>You are caught up</h2>
    ${tally && isSame ? `<p>${plural(tally.items, 'item')} from ${plural(tally.sources, 'favourite')}. Finished ${esc(finishedWords(at))}.${choices ? `<br>${choices}.` : ''}</p>` : ''}
    <p class="cu-mute">${quiet.length && quiet.length <= 6 ? `Nothing new from ${esc(listWords(quiet).replace(/ and ([^,]+)$/, ' or $1'))}.<br>` : !isSame && quiet.length ? `Nothing new from your ${plural(quiet.length, 'favourite')}.<br>` : ''}New items will wait here.</p>
    <div class="cu-end-acts"><button type="button" class="cu-pill" data-action="nav" data-section="feed">Show all of Feed</button>${canUndo ? `<button type="button" class="cu-pill" data-action="undo">${iconSvg('undo', 15)}Undo last</button>` : ''}</div>
  </div>`;
}

function nothing(title, words) {
  return `<div class="cu-end">
    <h2>${title}</h2>
    <p class="cu-mute">${words}</p>
    <div class="cu-end-acts">${chooseButton}<button type="button" class="cu-pill" data-action="nav" data-section="feed">Show all of Feed</button></div>
  </div>`;
}

const keyHints = (state) => {
  const key = (label, id) => `<span><kbd>${esc(shortcutLabelOf(state.shortcuts, id))}</kbd>${label}</span>`;
  return `<p class="cu-keys" aria-hidden="true"><span><kbd>${esc(shortcutLabelOf(state.shortcuts, 'next'))} ${esc(shortcutLabelOf(state.shortcuts, 'previous'))}</kbd>Move</span><span><kbd>Enter</kbd>Open</span>${key('Save', 'save')}${upNextKey(state) ? '<span><kbd>U</kbd>Up next</span>' : ''}${key('Done', 'done')}${key('Undo', 'undo')}</p>`;
};

/** The list column under the Feed's filter row. */
export function renderCatchUp(state) {
  const round = catchUpRound(state);
  const point = state.server?.sources?.catchUp || null;
  const failed = failedSources(state);
  const hasFavourites = Boolean(state.feed?.favourites?.length) || state.items.some((item) => item.personFavourite);
  let body;
  if (!hasFavourites) {
    body = nothing('No favourites yet', 'Catch up shows what is new from the sources and people you mark as favourites.');
  } else if (round.remaining) {
    const options = { density: state.view?.density?.feed || 'balanced' };
    options.longer = options.density === 'more';
    const layout = catchUpLayout(state, round);
    body = `${status(round, layout, options, !point)}
      ${foldAll(state, layout)}
      ${layout.map((one) => group(state, one, options)).join('')}
      ${failedLine(failed)}
      <div class="cu-foot"><span>Your favourites in their usual order${layout.some(({ why }) => why.size) && options.density !== 'more' ? '' : ', newest first'}.</span>${state.isReadOnly ? '' : `<button type="button" class="cu-pill" data-action="catch-up-done">${iconSvg('done', 15)}All ${round.remaining} done</button>`}</div>
      ${keyHints(state)}`;
  } else if (round.total || point?.tally) {
    // A round just chosen through, or nothing new since the last finish.
    body = ending(state, round.total ? null : point.tally, point?.at, failed) + failedLine(failed);
  } else {
    body = nothing('Nothing new', 'Nothing new from your favourites in the last 3 days.') + failedLine(failed);
  }
  return `<div class="cu-list">${renderManageFavourites(state)}${body}</div>`;
}

/** The right pane at the end of a round: what was kept, in place of an item. */
export function renderCatchUpKept(state) {
  // Also with every section folded there are no rows, and the round is not over.
  if (!isCatchUp(state) || state.visibleItems.length || catchUpRound(state).remaining) return '';
  const tally = state.server?.sources?.catchUp?.tally;
  const find = (ids) => (ids || []).map((id) => state.items.find((item) => item.id === id)).filter(Boolean);
  const upNext = find(tally?.upNextIds);
  const saved = find(tally?.savedIds);
  if (!upNext.length && !saved.length) return '';
  const line = (item) => `<li><button type="button" class="cu-queued" data-action="open-report" data-id="${esc(item.id)}">${sourceMark(state, item, item.sourceLabel) || mark(identityName(item) || item.sourceLabel, false, feedSourceNameOf(item))}<span><b dir="auto">${esc(feedTitle(item))}</b><small>${esc([item.sourceLabel, rowDetail(item)].filter(Boolean).join(' · '))}</small></span></button></li>`;
  const list = (title, items) => (items.length ? `<h3 class="cu-sub">${title}</h3><ul class="cu-queue">${items.map(line).join('')}</ul>` : '');
  const canPlay = upNext.some((item) => state.podcast.queue.includes(item.id));
  return designSurface(state, `<article class="rd cu-after" aria-label="Kept for later">
    <div class="cu-kept"><h2>Kept for later</h2>${list('Up next', upNext)}${list(`Saved · ${saved.length}`, saved)}
    ${canPlay && !state.isReadOnly ? `<button type="button" class="cu-pill is-primary" data-action="play-queued">${iconSvg('play', 15)}Play Up next</button>` : ''}</div>
  </article>`, 'route-empty-reader detail-col cu-kept-pane');
}

/** Under the summary of the item open in Catch up: the points of its longer summary, and chapters to play from. */
export function renderCatchUpReading(state, item) {
  if (!isCatchUp(state)) return '';
  const parts = [];
  const type = itemType(item);
  const points = !summaryIsPrivate(item) && !item.extra?.warning && state.summaryExpanded !== item.id ? item.contextSummary?.points || [] : [];
  if (points.length) {
    const unread = type === 'video' && item.overviewWriter?.from !== 'transcript';
    parts.push(`<section class="cu-say" aria-label="What is in it"><h3>${aiMark()}What is in it</h3>
      <ul>${points.map((point) => `<li dir="auto">${esc(String(point))}</li>`).join('')}</ul>
      ${unread ? `<p class="cu-note">${iconSvg('eye', 15)}<span>No transcript of this video has been read. This is from the title and description, so it can miss what is only said or shown.</span></p>` : ''}</section>`);
  }
  const chapters = hasPlayable(item) && playableOf(item, state) && !state.isReadOnly ? chaptersOf(state, item) : [];
  if (chapters.length) {
    const fromNotes = chaptersFromNotes(item.body, item.durationSec).length > 0;
    parts.push(`<section class="cu-chapters-block" aria-label="Chapters"><h3 class="cu-sub">${fromNotes ? 'Chapters from the description' : 'Chapters'}</h3>
      <ul class="cu-chapters">${chapters.map((chapter) => `<li><span class="cu-at">${formatTime(chapter.startSec)}</span><span dir="auto">${esc(chapter.title)}</span>
        <button type="button" class="cu-link" data-action="pod-seek" data-id="${esc(item.id)}" data-sec="${chapter.startSec}">${iconSvg('play', 11)}Play from here</button></li>`).join('')}</ul></section>`);
  }
  return parts.join('');
}
