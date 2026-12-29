import { when } from '../shared/itemTime.js';
import { ageOf, renderAge } from '../shared/series.js';
import { feedPublisher } from '../places/feed/row-copy.js';
import { creatorName } from '../shared/showName.js';
import { episodeNotes } from './show-notes.js';
import { renderFeedVideoStage, renderRouteEpisode, renderReaderProse } from '../design/feed.js';
/** Podcasts, videos and posts in `counterphase serve`. The demo keeps its simulated player in render.js. */
import { isCards, isFlow } from '../places/feed/flow/state.js';
import { isVideoItem, itemType, siteName, videoService } from '../shared/itemType.js';
import { feedTitle } from '../shared/importance.js';
import { renderThumb } from '../reader/pictures.js';
import { chaptersOf, currentChapterOf, notesWithoutChapters, paintCurrentChapter, renderChapters, renderTicks } from './chapters.js';
import { isPortraitVideo, isVideo, playableOf, playerItem, youtubeWatchUrl } from './playable.js';
import { renderTools } from './tools.js';
import { sleepLabel } from './sleep.js';
import { EMBED_PROBLEM } from './audioPlayer.js';
import { speedOf } from './state.js';
import { renderMediaActs } from './mediaActs.js';
import { hasDeclaredTranscript, paintCurrentCue, renderTranscript } from './transcript.js';
import { isStarted, readingLength } from '../reader/length.js';
import { renderPoster, videoFrameStyle } from '../reader/pictures.js';
import { iconSvg } from '../shared/icons.js';
import { shortcutLabelOf } from '../shared/shortcuts.js';
import { escapeHtml, formatTime } from '../shared/html.js';
import { designSurface, usesDesign } from '../design/production.js';

const URL_RE = /https?:\/\/[^\s<>"'“”„«»]+/gi;

/** Plain text in which web addresses can be opened. Everything is escaped. */
export function renderLinkedText(body, { paragraphs = true, words = escapeHtml } = {}) {
  return (paragraphs ? String(body || '').split(/\n{2,}/) : [String(body || '')])
    .map((paragraph) => {
      let html = '';
      let end = 0;
      for (const match of paragraph.matchAll(URL_RE)) {
        // Punctuation after an address belongs to the sentence. A closing bracket may belong to either.
        let address = match[0].replace(/[.,;:!?…*_]+$/, '');
        while (address.endsWith(')') && address.split(')').length > address.split('(').length) address = address.slice(0, -1);
        address = address.replace(/[.,;:!?]+$/, '');
        html += words(paragraph.slice(end, match.index));
        html += isWebAddress(address)
          // A bare address is never the text itself: it reads as the name of its site.
          ? `<a href="${escapeHtml(address)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(address)}">${escapeHtml(siteName(address) || address)}</a>`
          : escapeHtml(address);
        end = match.index + address.length;
      }
      const content = (html + words(paragraph.slice(end))).replaceAll('\n', '<br>');
      return paragraphs ? `<p>${content}</p>` : content;
    })
    .join('');
}

function isWebAddress(value) {
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password;
  } catch {
    return false;
  }
}

function renderOriginalLink(item, label, icon = 'external') {
  if (!isWebAddress(item.sourceUrl)) return '';
  // A video site refuses to be shown in the app; any other page opens in the reading pane (Test 7, B5).
  return `<a class="source-link-pill" ${videoService(item.sourceUrl) ? 'data-open-browser' : 'data-link-original'} href="${escapeHtml(item.sourceUrl)}" target="_blank" rel="noopener noreferrer">${iconSvg(icon, 13)}<span>${escapeHtml(label)}</span></a>`;
}

/** "42 min", "1 h 5 min" or what is left of an episode that was started. */
function episodeLength(item) {
  if (isVideoItem(item) && item.watched) return 'Watched';
  if (!item.durationSec) return '';
  if (item.positionSec >= item.durationSec) return isVideoItem(item) ? 'Watched' : 'Played';
  const left = item.durationSec - (item.positionSec || 0);
  const minutes = Math.max(1, Math.round(left / 60));
  const text = minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ''}`;
  return item.positionSec >= 1 ? `${text} left` : text;
}

/** Shared by the episode, Flow and the mini-player. */
function renderTimeline(state, item, compact = false, designed = false) {
  const id = escapeHtml(item.id);
  const duration = item.durationSec || 0;
  const position = Math.floor(item.positionSec || 0);
  return `
    <div class="pod-line ${designed ? 'scr' : ''} ${compact ? 'now-timeline' : ''}">
      ${designed && duration ? `<span class="wvs" aria-hidden="true" style="--p: ${Math.min(100, 100 * position / duration)}%;"></span>` : ''}
      ${duration || !compact && !designed ? `<input class="pod-scrubber" type="range" min="0" max="${duration || 1}" step="1" value="${position}" ${duration ? '' : 'disabled'}
        data-action="pod-scrub" data-id="${id}" aria-label="Playback position" aria-valuetext="${formatTime(position)} of ${formatTime(duration)}" />
        ${renderTicks(chaptersOf(state, item), duration)}` : ''}
      <div class="pod-times${designed ? ' dkn' : ''}"><span data-pod-position>${formatTime(position)}</span><span data-pod-left>${duration ? `-${formatTime(duration - position)}` : ''}</span></div>
    </div>`;
}

/** The button, the line and the times. Also in Flow. */
export function renderLine(state, item) {
  return renderPlay(state, item) + renderTimeline(state, item);
}

function renderPlay(state, item, designed = false) {
  const id = escapeHtml(item.id);
  const isPlaying = state.podcast.playingId === item.id;
  const label = isPlaying ? 'Pause' : item.positionSec >= 1 ? 'Continue' : 'Play';
  return `
    <button type="button" class="${designed ? 'dkp' : 'play-round'}" data-action="pod-play" data-id="${id}" aria-label="${label}" title="${label} (${escapeHtml(shortcutLabelOf(state.shortcuts, 'playPause'))})">${iconSvg(isPlaying ? 'pause' : 'play', 22)}</button>
`;
}

const ELSEWHERE = 'Playing in another tab';
const isElsewhere = ({ podcast }, item) => messageOf({ podcast }, item) === ELSEWHERE;

export function messageOf({ podcast: { playingId, currentId, problem, loading, elsewhere } }, item) {
  if (currentId !== item.id) return '';
  return problem || (playingId === item.id ? loading ? 'Loading audio…' : '' : elsewhere === item.id ? ELSEWHERE : '');
}

function podcastOpenHref(item) {
  if (isWebAddress(item?.sourceUrl)) return item.sourceUrl;
  if (isWebAddress(item?.media?.url)) return item.media.url;
  return '';
}

function renderPodcastProblem(item, problem, { compact = false } = {}) {
  if (!problem) return '';
  const href = podcastOpenHref(item);
  const open = href
    ? `<a class="b pod-open-browser" data-open-browser href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${iconSvg('external', 15)}<span>Open in browser</span></a>`
    : '';
  return `<div class="pod-problem${compact ? ' is-compact' : ''}"><p class="pod-message is-problem" role="status">${escapeHtml(problem)}</p>${open}</div>`;
}

/** Glance holds what plays while it is open: in the designed places always, unless the person turned it off. */
export function showsPlayingWidget(state) {
  const panel = state.panel;
  return Boolean(panel?.isOpen && panel.tab === 'glance' && (panel.order.includes('playing') || usesDesign(state))
    && !panel.folded.includes('playing') && panel.widgetOptions?.playing?.visibility !== 'Off');
}

export function renderEpisodePlayer(state, item, { designed = false } = {}) {
  const id = escapeHtml(item.id);
  // In the designed places the episode keeps its own controls beside Glance's card: the panel may open by itself, and the
  // person's focus stays on what they pressed.
  if (!designed && state.podcast.currentId === item.id && showsPlayingWidget(state)) return `<h1 class="detail-title" dir="auto">${escapeHtml(feedTitle(item))}</h1>`;
  const activeProblem = state.podcast.currentId === item.id ? state.podcast.problem : '';
  const problemHtml = activeProblem ? renderPodcastProblem(item, activeProblem) : '';
  if (designed) return renderRouteEpisode({
    attrs: `data-pod-live="${id}" data-duration="${item.durationSec || 0}"`,
    artwork: renderThumb(item, ' episode-cover dcv') || '<span class="dcv episode-cover-empty" aria-hidden="true">' + iconSvg('podcast', 40) + '</span>',
    facts: iconSvg('podcast', 16) + ['Podcast', episodeLength(item), ageOf(item, 'full')]
      .map(fact => fact ? '<span>' + when(fact) + '</span>' : '<span hidden></span>').join(''),
    heading: escapeHtml(feedTitle(item)),
    source: escapeHtml(feedPublisher(item, 'podcast')),
    timeline: renderTimeline(state, item, false, true),
    controls: renderTools(state, item, renderPlay(state, item, true), { designed: true }),
    message: escapeHtml(messageOf(state, item)),
    statusHtml: problemHtml,
  });
  return `<section class="podcast-player episode-panel" aria-label="Podcast player" data-pod-live="${id}" data-duration="${item.durationSec || 0}">
    <div class="episode-heading">
      ${renderThumb(item, ' episode-cover') || `<span class="episode-cover episode-cover-empty" aria-hidden="true">${iconSvg('podcast', 40)}</span>`}
      <div>
        <p class="episode-facts">${['Podcast', episodeLength(item), ageOf(item, 'full')].filter(Boolean).map((fact) => when(fact)).join(' · ')}</p>
        <h1 class="detail-title" dir="auto">${escapeHtml(feedTitle(item))}</h1>
        <p dir="auto">${escapeHtml([...new Set([creatorName(item), item.sourceLabel, item.author].filter(Boolean))][0] || '')}</p>
      </div>
    </div>
    ${renderTimeline(state, item)}
    ${renderTools(state, item, renderPlay(state, item))}
    ${problemHtml || `<p class="pod-message" role="status">${escapeHtml(messageOf(state, item))}</p>`}
  </section>`;
}

function readableMediaBody(item, body = item.body) {
  const paragraphs = (body || '').trim().split(/\n{2,}/);
  const title = feedTitle(item).trim().toLowerCase();
  return paragraphs.filter((paragraph, index) => {
    if (!index && paragraph.trim().toLowerCase() === title) return false;
    const lines = paragraph.trim().split('\n');
    return !lines.every(line => /^https?:\/\/\S+$/i.test(line.trim()));
  }).join('\n\n');
}

function renderMediaProse(text, designed) {
  const content = renderLinkedText(text);
  return designed ? renderReaderProse({ content, attributes: ' dir="auto"' })
    : `<div class="prose" dir="auto">${content}</div>`;
}

export function renderEpisodeDetail(state, item, { hasPlayer = true, original = true, designed = false, acts = true } = {}) {
  if (!item.media?.url) {
    return `<section class="detail-body">${original ? renderOriginalLink(item, 'Open the episode') : ''}${renderMediaProse(designed ? episodeNotes(readableMediaBody(item)).text : item.body, designed)}</section>`;
  }
  const chapters = chaptersOf(state, item);
  const body = designed && chapters.length ? notesWithoutChapters(item.body, item.durationSec) : item.body;
  const notes = designed ? episodeNotes(readableMediaBody(item, body)).text : body;
  const link = original ? renderOriginalLink(item, 'Open the episode page') : '';
  return `
    ${hasPlayer ? renderEpisodePlayer(state, item, { designed }) : ''}
    ${acts ? renderMediaActs(state, item, 'reader') : ''}
    ${renderChapters(chapters, item, { designed })}
    ${renderTranscript(state, item, { designed })}
    ${link || notes?.trim() ? `<section class="detail-body" aria-label="Show notes">
      ${link}
      ${notes?.trim() ? renderMediaProse(notes, designed) : ''}
    </section>` : ''}
  `;
}

function windowButton(item) {
  return `<button type="button" class="b video-button video-window" data-action="pod-window" data-id="${escapeHtml(item.id)}">${iconSvg('external', 15)}<span>Play in a window</span></button>`;
}

function videoStatus(state, item, playable) {
  const { currentId, loading, problem, elsewhere } = state.podcast;
  if (currentId !== item.id && playable) return '';
  const message = !playable ? 'This video can’t be played in Counterphase.' : problem || (loading ? 'Loading video…' : elsewhere === item.id ? ELSEWHERE : '');
  if (!message) return '';
  if (problem === EMBED_PROBLEM && playable?.by === 'youtube') {
    return `<div class="video-status is-window"><p class="pod-message" role="status">${escapeHtml(message)}</p>${windowButton(item)}</div>`;
  }
  const original = playable?.by === 'youtube'
    ? renderOriginalLink({ sourceUrl: youtubeWatchUrl(playable.src) }, 'Open on YouTube')
    : renderOriginalLink(item, 'Open original');
  return `<div class="video-status"><p class="pod-message" role="status">${escapeHtml(message)}</p>${problem || !playable ? original : ''}</div>`;
}

function videoButton(action, icon, label, extra = '') {
  return `<button type="button" class="icon-btn video-button" ${action} aria-label="${label}" title="${label}"${extra}>${iconSvg(icon, 17)}</button>`;
}

/** The stage is drawn beside the reader. It aligns its one live picture with this slot. */
export function renderVideo(state, item, { designed = false } = {}) {
  const playable = playableOf(item, state);
  if (!isVideo(playable)) return state.isServerMode && !state.isReadOnly && itemType(item) === 'video' ? videoStatus(state, item, null) : '';
  if (state.isReadOnly) return '';
  const id = escapeHtml(item.id);
  const { currentId, playingId, problem } = state.podcast;
  const active = currentId === item.id;
  const poster = renderPoster(item);
  // While the video plays in the mini player, its place here brings it back instead of starting it again.
  const play = active && state.podcast.videoInMini
    ? `<button type="button" class="video-in-mini" data-video-control="return"><span>${iconSvg('grow', 22)}</span><span>Playing in the mini player · Bring it back</span></button>`
    : `<button type="button" class="video-start${designed ? ' bigp' : ''}" data-action="pod-play" data-id="${id}" aria-label="Play ${escapeHtml(item.title)}"><span>${iconSvg('play', 30)}</span></button>`;
  const duration = item.durationSec || item.watched ? episodeLength(item) : '';
  const className = `video-slot${isPortraitVideo(item) ? ' is-portrait' : ''}${playable.by === 'youtube' ? ' is-embedded' : ''}`;
  const attributes = ` data-id="${id}" data-key="video-${id}"${videoFrameStyle(item)}`;
  const isPlaying = playingId === item.id;
  const inMini = active && state.podcast.videoInMini;
  // YouTube's player shows its own progress bar, so the reader adds none (Test 7, B4: one progress bar only).
  const controls = active && !problem ? `<div class="video-reader-tools" data-pod-live="${id}" data-duration="${item.durationSec || 0}">
    ${videoButton(`data-action="pod-play" data-id="${id}"`, isPlaying ? 'pause' : 'play', isPlaying ? 'Pause' : 'Play')}
    ${playable.by === 'youtube' ? '<span class="video-tools-gap"></span>' : renderTimeline(state, item, true)}
    ${inMini
    ? `<button type="button" class="b video-button video-mini" data-video-control="return">${iconSvg('grow', 15)}<span>Back here</span></button>`
    : state.podcast.videoExpandedFrom
      ? `<button type="button" class="b video-button video-mini" data-video-control="mini-back" title="Return to the mini player and previous view">${iconSvg('back', 15)}<span>Back to mini player</span></button>`
      : `<button type="button" class="b video-button video-mini" data-video-control="mini" title="Keep it playing in a small player while you read on">${iconSvg('popout', 15)}<span>Mini player</span></button>`}
    ${playable.by === 'video' ? videoButton('data-video-control="pip"', 'popout', 'Picture in picture', ' hidden')
      + videoButton('data-video-control="expand"', 'grow', 'Expand video') : ''}
    ${playable.by === 'youtube' ? windowButton(item) : ''}
    ${videoButton('data-video-control="close"', 'close', 'Stop and close')}
  </div>` : playable.by === 'youtube' && !(active && problem) ? `<div class="video-window-row">${windowButton(item)}</div>` : '';
  return `
    ${designed ? renderFeedVideoStage({ poster, play, duration, className, attributes })
      : `<div class="${className}"${attributes}>${poster}${play}${duration ? `<span class="video-length">${escapeHtml(duration)}</span>` : ''}</div>`}
    ${controls}${videoStatus(state, item, playable)}`;
}

export function renderVideoDetail(state, item, { summary = '', original = true, designed = false } = {}) {
  const host = original && item.sourceUrl && isWebAddress(item.sourceUrl) ? new URL(item.sourceUrl).hostname.replace(/^www\./, '') : '';
  const playable = isVideo(playableOf(item, state));
  return `
    ${renderMediaActs(state, item, 'reader')}
    ${playable ? renderChapters(chaptersOf(state, item), item, { designed }) : ''}
    ${summary}
    ${playable ? renderTranscript(state, item, { designed }) : ''}
    <section class="detail-body">
      ${original ? renderOriginalLink(item, host === 'youtube.com' ? 'Watch on YouTube' : `Watch on ${host}`, 'external') : ''}
      ${renderMediaProse(designed ? readableMediaBody(item) : item.body, designed)}
    </section>
  `;
}

/** The words of a post, behind its warning when it has one. */
export function renderPostText(item) {
  const body = `<div class="prose" dir="auto">${renderLinkedText(item.extra?.postText || item.body)}</div>`;
  return item.extra?.warning ? `<details class="post-warning"><summary>Show this post</summary>${body}</details>` : body;
}

export function renderPostDetail(item) {
  const { repostedBy = '', discoveryProvider, discoveryQuery } = item.extra || {};
  return `
    <section class="detail-body">
      ${repostedBy ? `<p class="post-context">Reposted by ${escapeHtml(repostedBy)}</p>` : ''}
      ${discoveryProvider === 'bluesky' ? `<p class="post-context">Found by searching Bluesky for “${escapeHtml(discoveryQuery)}”.</p>` : ''}
      ${renderPostText(item)}
      ${!item.extra?.warning && isWebAddress(item.extra?.link?.url) && item.extra.link.title ?
        `<a class="post-shared-link" href="${escapeHtml(item.extra.link.url)}" target="_blank" rel="noopener noreferrer" dir="auto">${escapeHtml(item.extra.link.title)}</a>` : ''}
    </section>
  `;
}

/** One short fact for the row in the list. */
export function rowDetail(item) {
  if (item.kind === 'podcast' || isVideoItem(item)) return episodeLength(item);
  if (item.kind === 'reading') return readingLength(item);
  if (item.kind === 'social' && item.extra?.discoveryProvider === 'bluesky') return 'Found on Bluesky';
  return item.kind === 'social' && item.extra?.repostedBy ? `Reposted by ${item.extra.repostedBy}` : '';
}

/** How far the person is, as a thin line in the row. Nothing when they have not begun. */
export function rowProgress(item) {
  const [value, max] = item.kind === 'reading' ? (isStarted(item.readPlace) ? [item.readPlace.progress, 1] : []) : [item.positionSec, item.durationSec];
  return value > 0 && max ? `<progress class="item-progress" data-id="${escapeHtml(item.id)}" max="${max}" value="${Math.min(value, max)}" aria-hidden="true"></progress>` : '';
}

/** Keeps what plays in reach everywhere else. It steps back while the item itself is in view. */
export function renderNowPlaying(state, { inGlance = false } = {}) {
  const { currentId, playingId, queue, problem, sleep } = state.podcast;
  const item = currentId && !state.isReadOnly ? playerItem(state, currentId) : null;
  if (!item) return '';
  const id = escapeHtml(item.id);
  const speed = speedOf(state, item);
  const isPlaying = playingId === item.id;
  const skip = (delta, label) =>
    `<button type="button" class="icon-btn now-skip" data-action="pod-skip" data-id="${id}" data-delta="${delta}" aria-label="${label}" title="${label}">${delta < 0 ? '−' : '+'}${Math.abs(delta)}</button>`;
  const waiting = queue.filter((queued) => state.items.some((entry) => entry.id === queued)).length;
  const playable = playableOf(item, state);
  if (isVideo(playable)) return renderVideoPlaying(state, item, playable, inGlance);
  if (usesDesign(state)) return renderDesignedPlaying(state, item, inGlance);
  if (!inGlance && showsPlayingWidget(state)) return '';
  const demoReader = !state.isServerMode && !inGlance && state.selectedItem?.id === item.id
    && (state.mobileDetailOpen || (state.section !== 'today' && !isCards(state) && !isFlow(state)));
  return `
    <section class="now-playing is-audio${demoReader ? ' is-open-item is-demo' : ''}" aria-label="Now playing" data-pod-live="${id}" data-duration="${item.durationSec || 0}">
      <button type="button" id="now-play" class="now-play" data-action="pod-play" data-id="${id}" aria-label="${isPlaying ? 'Pause' : 'Play'}" title="${isPlaying ? 'Pause' : 'Play'} (${escapeHtml(shortcutLabelOf(state.shortcuts, 'playPauseAny'))})">${iconSvg(isPlaying ? 'pause' : 'play', 18)}</button>
      <button type="button" class="now-title" data-action="back-to-playing" data-id="${id}" title="Back to this item">${renderThumb(item) || `<span class="now-art">${iconSvg('podcast', 18)}</span>`}<strong>${escapeHtml(item.title)}</strong><span>${messageOf(state, item) ? escapeHtml(messageOf(state, item)) : [escapeHtml(item.sourceLabel || ''), renderAge(item, 'short')].filter(Boolean).join(' · ')}</span></button>
      ${renderTimeline(state, item, true)}
      <div class="now-tools" role="group" aria-label="Playback controls">
        <button type="button" class="icon-btn" data-action="add-item-note" data-timed data-id="${id}" aria-label="Note at current time" title="Note at current time">${iconSvg('note',17)}<span>Note</span></button>
        ${skip(-15, 'Back 15 seconds')}
        ${skip(30, 'Forward 30 seconds')}
        <button type="button" class="icon-btn now-speed" data-action="open-menu" data-menu="speed" data-id="${id}" aria-haspopup="menu" aria-label="Playback speed ${speed}. Change" title="Speed">${speed}×</button>
        <button type="button" class="icon-btn now-sleep ${sleep ? 'is-on' : ''}" data-action="open-menu" data-menu="sleep" data-id="${id}" aria-haspopup="menu" aria-label="Sleep timer${sleep ? `: ${sleepLabel(sleep)}` : ''}" title="Sleep timer${sleep ? `: ${sleepLabel(sleep)}` : ''}">${iconSvg('moon', 17)}</button>
        ${waiting ? `<button type="button" class="icon-btn now-queue" data-action="open-queue" aria-haspopup="dialog" aria-label="Queue, ${waiting} waiting" title="Queue">${iconSvg('many', 17)}<b>${waiting}</b></button>` : ''}
      </div>
      <button type="button" class="icon-btn" data-action="pod-close" aria-label="Stop and close" title="Stop and close">${iconSvg('close', 17)}</button>
      ${problem ? renderPodcastProblem(item, problem, { compact: true }) : ''}
    </section>
  `;
}

export function hasVideoPlayer(state) {
  return !state.isReadOnly && isVideo(playableOf(playerItem(state), state));
}

/** Video uses the same Glance widget and page player part as audio. */
function renderVideoPlaying(state, item, playable, inPanel, strip = false) {
  const id = escapeHtml(item.id);
  const { playingId, problem, videoMinimised } = state.podcast;
  const isPlaying = playingId === item.id;
  const isLink = state.podcast.linkedVideo?.id === item.id;
  const label = isPlaying ? 'Pause' : 'Play';
  const play = `<button type="button" class="now-play pp" data-action="pod-play" data-id="${id}" aria-label="${label}" title="${label}">${iconSvg(isPlaying ? 'pause' : 'play', 18)}</button>`;
  const small = videoMinimised || problem ? '' : `<div class="video-small-row"><div class="video-small${playable.by === 'youtube' ? ' is-embedded' : ''}" aria-hidden="true">${isLink ? iconSvg('video', 34) : ''}</div></div>`;
  const minimise = playable.by === 'video' ? videoMinimised
    ? videoButton('data-action="pod-show-video"', 'video', 'Show video', ' data-show-video')
    : videoButton('data-video-control="minimise"', 'down', 'Minimise video') : '';
  const inReaderNow = !state.podcast.videoInMini && state.selectedId === item.id;
  const canOpenReader = !problem && (!isLink || Boolean(item.linkedFrom));
  const expandInReader = canOpenReader
    ? (inReaderNow
      ? videoButton('data-video-control="mini-back"', 'popout', 'Back to mini player')
      : videoButton('data-video-control="expand-reader"', 'grow', 'Expand in reader'))
    : '';
  const tools = inPanel
    ? (playable.by === 'video' && !videoMinimised && !problem ? videoButton('data-video-control="pip"', 'popout', 'Picture in picture', ' hidden') : '')
      + expandInReader
    : (playable.by === 'video' && !videoMinimised && !problem
      ? videoButton('data-video-control="pip"', 'popout', 'Picture in picture', ' hidden')
        + videoButton('data-video-control="expand"', 'grow', 'Expand video')
      : expandInReader);
  const chapters = chaptersOf(state, item);
  const activeChapter = currentChapterOf(chapters, item.positionSec || 0);
  const hasTranscript = hasDeclaredTranscript(state, item);
  const chapterSubtitle = chapters.length
    ? `<span class="now-chapter" data-pod-chapter dir="auto">${escapeHtml(activeChapter?.title || '')}</span>` : '';
  const returnLabel = isLink ? 'Return to item' : 'Return to video';
  const title = isLink && !item.linkedFrom
    ? `<span class="now-title"><strong dir="auto">${escapeHtml(item.title)}</strong>${chapterSubtitle}</span>`
    : `<button type="button" class="now-title" data-video-control="return" title="${returnLabel}" aria-label="${returnLabel} · ${escapeHtml(item.title)}"><strong dir="auto">${escapeHtml(item.title)}</strong>${chapterSubtitle}</button>`;
  // On the card in the panel. In Context the same video is a strip, and what was asked for stands under it.
  const acts = inPanel && !strip ? renderMediaActs(state, item, 'card') : '';
  const extraControls = `<div class="now-tools video-mini-tools" role="group" aria-label="Playback and history controls">
    ${chapters.length ? `<button type="button" class="ib sm" data-action="pod-chapter-prev" data-id="${id}" aria-label="Previous chapter" title="Previous chapter">${iconSvg('prevChapter', 15)}</button>
    <button type="button" class="ib sm" data-action="pod-skip" data-id="${id}" data-delta="-15" aria-label="Back 15 seconds" title="Back 15 seconds">−15</button>
    <button type="button" class="ib sm" data-action="pod-skip" data-id="${id}" data-delta="30" aria-label="Forward 30 seconds" title="Forward 30 seconds">+30</button>
    <button type="button" class="ib sm" data-action="pod-chapter-next" data-id="${id}" aria-label="Next chapter" title="Next chapter">${iconSvg('nextChapter', 15)}</button>
    <button type="button" class="b compact now-chip" data-action="open-menu" data-menu="chapters" data-id="${id}" aria-haspopup="menu">Chapters</button>` : ''}
    ${hasTranscript && !acts ? `<button type="button" class="b compact now-chip" data-action="pod-open-transcript" data-id="${id}">Transcript</button>` : ''}
    <button type="button" class="b compact now-chip" data-action="open-library" data-tab="history">History</button>
  </div>`;
  const placement = inPanel ? strip ? ' now-strip' : ' now-card' : usesDesign(state) ? ' uses-side' : '';
  return `<section class="now-playing now-video${placement}" aria-label="${inPanel ? 'Video player' : 'Now playing'}" data-pod-live="${id}" data-duration="${item.durationSec || 0}">
    ${small}
    <div class="video-card-controls">
      ${play}${title}${minimise}${tools}
      ${playable.by === 'youtube' && !problem ? videoButton(`data-action="pod-window" data-id="${id}"`, 'external', 'Play in a window') : ''}
      ${videoButton('data-video-control="close"', 'close', 'Stop and close')}
    </div>
    ${acts}${extraControls}
    ${playable.by === 'video' && !problem ? renderTimeline(state, item, true) : ''}
    ${videoStatus(state, item, playable)}
  </section>`;
}

/**
 * The player as the design draws it: the Now playing card in Glance, and otherwise the bar over the foot of the page
 * (prototype "Glance, playing" and "Listening from the Brief"). While Glance shows the card the bar steps back on a wide
 * window; on a phone the panel is a sheet, so the bar stays, as in the prototype's `.gp .pb` rule.
 */
function renderDesignedPlaying(state, item, inGlance) {
  const id = escapeHtml(item.id);
  const { playingId, queue, sleep } = state.podcast;
  const isPlaying = playingId === item.id;
  const duration = item.durationSec || 0;
  const position = Math.floor(item.positionSec || 0);
  const speed = speedOf(state, item);
  const waiting = queue.filter((queued) => state.items.some((entry) => entry.id === queued)).length;
  const label = isPlaying ? 'Pause' : 'Play';
  const art = renderThumb(item, ' lgo') || `<span class="lgo now-art" aria-hidden="true">${iconSvg('podcast', 18)}</span>`;
  const play = `<button type="button" class="pp" data-action="pod-play" data-id="${id}" aria-label="${label}" title="${label} (${escapeHtml(shortcutLabelOf(state.shortcuts, 'playPauseAny'))})">${iconSvg(isPlaying ? 'pause' : 'play', 20)}</button>`;
  const skip = (delta, text, className) =>
    `<button type="button" class="ib sm ${className}" data-action="pod-skip" data-id="${id}" data-delta="${delta}" aria-label="${text}" title="${text}">${delta < 0 ? '−' : '+'}${Math.abs(delta)}</button>`;
  const scrubber = duration ? `<input class="pod-scrubber${inGlance ? '' : ' desk'}" type="range" min="0" max="${duration}" step="1" value="${position}" data-action="pod-scrub" data-id="${id}" aria-label="Playback position" aria-valuetext="${formatTime(position)} of ${formatTime(duration)}">` : '';
  const left = `<span data-pod-left>${duration ? `-${formatTime(duration - position)}` : ''}</span>`;
  // Speed, the sleep timer, the queue and Stop stay with the player, as small buttons beside the design's own.
  const more = (className) => `
    <button type="button" class="ib sm now-speed ${className}" data-action="open-menu" data-menu="speed" data-id="${id}" aria-haspopup="menu" aria-label="Playback speed ${speed}. Change" title="Speed">${speed}×</button>
    <button type="button" class="ib sm now-sleep ${className}${sleep ? ' is-on' : ''}" data-action="open-menu" data-menu="sleep" data-id="${id}" aria-haspopup="menu" aria-label="Sleep timer${sleep ? `: ${sleepLabel(sleep)}` : ''}" title="Sleep timer${sleep ? `: ${sleepLabel(sleep)}` : ''}">${iconSvg('moon', 16)}</button>
    ${waiting ? `<button type="button" class="ib sm now-queue ${className}" data-action="open-queue" aria-haspopup="dialog" aria-label="Queue, ${waiting} waiting" title="Queue">${iconSvg('many', 16)}<b>${waiting}</b></button>` : ''}`;
  const note = (className) => state.isReadOnly ? '' : `<button type="button" class="b push ${className}" data-action="add-item-note" data-timed data-id="${id}" aria-label="Note at current time" title="Note at current time">${iconSvg('note', 16)}Note</button>`;
  const activeProblem = state.podcast.currentId === item.id ? state.podcast.problem : '';
  const problem = messageOf(state, item);
  const problemBlock = activeProblem ? renderPodcastProblem(item, activeProblem, { compact: true }) : '';
  const status = !activeProblem && problem ? `<span class="${inGlance && problem === ELSEWHERE ? 'sm mute' : 'sr-only is-problem'}" role="status">${escapeHtml(problem)}</span>` : '';
  const chapters = chaptersOf(state, item);
  const activeChapter = currentChapterOf(chapters, position);
  const hasTranscript = hasDeclaredTranscript(state, item);
  const chapterLine = chapters.length ? `<span class="now-chapter" data-pod-chapter dir="auto">${escapeHtml(activeChapter?.title || '')}</span>` : '';
  const prevChapter = (className) => chapters.length
    ? `<button type="button" class="ib sm ${className}" data-action="pod-chapter-prev" data-id="${id}" aria-label="Previous chapter" title="Previous chapter">${iconSvg('prevChapter', 15)}</button>` : '';
  const nextChapter = (className) => chapters.length
    ? `<button type="button" class="ib sm ${className}" data-action="pod-chapter-next" data-id="${id}" aria-label="Next chapter" title="Next chapter">${iconSvg('nextChapter', 15)}</button>` : '';
  const chaptersBtn = (className) => chapters.length
    ? `<button type="button" class="b compact now-chip ${className}" data-action="open-menu" data-menu="chapters" data-id="${id}" aria-haspopup="menu">Chapters</button>` : '';
  const transcriptBtn = (className) => hasTranscript
    ? `<button type="button" class="b compact now-chip ${className}" data-action="pod-open-transcript" data-id="${id}">Transcript</button>` : '';
  const historyBtn = (className) => `<button type="button" class="b compact now-chip ${className}" data-action="open-library" data-tab="history">History</button>`;
  const title = `<button type="button" class="open now-title" data-action="back-to-playing" data-id="${id}" title="Back to this item"><b dir="auto">${escapeHtml(item.title)}</b>`;
  const stop = `<button type="button" class="ib now-close" data-action="pod-close" aria-label="Stop and close" title="Stop and close">${iconSvg('close', 16)}</button>`;
  const shownAt = renderAge(item, 'short');
  if (inGlance) {
    // The card uses its room (Marc, Test 7, D2): a larger cover, the title on two lines with the show and current chapter under it.
    const show = feedPublisher(item, 'podcast') || item.sourceLabel || '';
    const nextId = queue.find((queued) => queued !== item.id && state.items.some((entry) => entry.id === queued));
    const next = nextId && state.items.find((entry) => entry.id === nextId);
    const upNext = next ? `<section class="now-more" aria-label="Up next"><h3 class="now-more-h">Up next</h3><button type="button" class="now-jump" data-action="pod-play" data-id="${escapeHtml(next.id)}" aria-label="Play ${escapeHtml(next.title)}">${renderThumb(next, ' lgo now-next-art') || ''}<span class="now-jump-x" dir="auto">${escapeHtml(next.title)}</span></button></section>` : '';
    const acts = renderMediaActs(state, item, 'card');
    const extraRow = `<div class="row now-extra-tools">${chaptersBtn('')}${acts ? '' : transcriptBtn('')}${historyBtn('')}</div>`;
    return `<div class="now-card is-roomy" data-pod-live="${id}" data-duration="${duration}">
<div class="row">${art}<div style="flex: 1; min-width: 0;">${title}${show || shownAt ? `<span class="now-show" dir="auto">${[escapeHtml(show), shownAt].filter(Boolean).join(' · ')}</span>` : ''}${chapterLine}</button><div class="sm mute"><span data-pod-position>${formatTime(position)}</span>, ${left}</div></div>${play}</div>
${scrubber}${status}${problemBlock}
<div class="row now-tools">${prevChapter('')}${skip(-15, 'Back 15 seconds', '')}${skip(30, 'Forward 30 seconds', '')}${nextChapter('')}${more('')}${note('t')}${stop}</div>${acts}${extraRow}${upNext}</div>`;
  }
  // What a narrow bar has no room for is in here (frame/menus.js reads which buttons are not shown).
  const barMore = `<button type="button" class="ib sm now-bar-more" data-action="open-menu" data-menu="player-more" data-id="${id}" aria-haspopup="menu" aria-label="More player controls" title="More player controls">${iconSvg('dots', 17)}</button>`;
  const content = `<div class="pl"><section class="pb" aria-label="Now playing" data-pod-live="${id}" data-duration="${duration}">
${art}${title}<span class="sm mute" dir="auto">${problem ? escapeHtml(problem) : [escapeHtml(feedPublisher(item, 'podcast') || item.sourceLabel || ''), shownAt].filter(Boolean).join(' · ')}</span>${chapterLine}</button>
${prevChapter('desk')}${skip(-15, 'Back 15 seconds', 'desk')}${play}${skip(30, 'Forward 30 seconds', 'desk')}${nextChapter('desk')}
<span class="tm" data-pod-position>${formatTime(position)}</span>${scrubber}<span class="tm desk">${left}</span>
${chaptersBtn('desk')}${transcriptBtn('desk')}${historyBtn('desk')}${more('desk')}${note('')}${status}
${barMore}${stop}
</section>${problemBlock}</div>`;
  // The bar carries the episode too: the stage hides it while the episode's own controls are in view.
  return designSurface(state, content, `route-design-player now-playing is-audio is-designed${showsPlayingWidget(state) ? ' gp' : ''}`, '',
    ` data-pod-live="${id}" data-duration="${duration}"`);
}

/** The shared mounts in Glance, Context and Ask, and on the rail. */
function designedMedia(state) {
  return !state.isReadOnly && state.podcast && usesDesign(state) ? playerItem(state) : null;
}

const progressOf = (item) => item.durationSec ? Math.max(0, Math.min(100, 100 * (item.positionSec || 0) / item.durationSec)) : 0;

function playButton(state, item, className, size) {
  const label = state.podcast.playingId === item.id ? 'Pause' : 'Play';
  return `<button type="button" class="${className}" data-action="pod-play" data-id="${escapeHtml(item.id)}" aria-label="${label}" title="${label} (${escapeHtml(shortcutLabelOf(state.shortcuts, 'playPauseAny'))})">${iconSvg(label === 'Pause' ? 'pause' : 'play', size)}</button>`;
}

/**
 * Compact player in the top bar beside Find or ask: visible in every place whether the side panel is open or closed.
 * Shows cover, single-line title using the room available, elapsed and remaining time (click opens the full mini-player
 * popover with chapters, transcript and queue), skip back 15 / forward 30, and ringed play/pause. Reduces cleanly to
 * cover + pause at narrow widths. Video keeps its own mini player and places a reopen button here when the panel is closed.
 */
export function renderTopBarPlayer(state) {
  if (state.isReadOnly || !state.isServerMode || !state.podcast) return '';
  const item = playerItem(state);
  if (!item) return '';
  const id = escapeHtml(item.id);
  const title = escapeHtml(item.title);
  const video = isVideo(playableOf(item, state));
  const art = renderThumb(item, ' lgo') || `<span class="lgo now-art" aria-hidden="true">${iconSvg(video ? 'video' : 'podcast', 16)}</span>`;
  if (video) {
    if (state.panel?.isOpen) return '';
    return `<div class="rail-play"><button type="button" class="ib rail-art" data-action="reopen-video" aria-label="Show video player" title="${title}">${art}</button></div>`;
  }
  const duration = item.durationSec || 0;
  const position = Math.floor(item.positionSec || 0);
  const remaining = duration ? `<span class="top-player-sep" aria-hidden="true">/</span><span class="top-player-left" data-pod-left>-${formatTime(Math.max(0, duration - position))}</span>` : '';
  const away = isElsewhere(state, item);
  const named = away ? `${title} · ${ELSEWHERE}` : title;
  return `<div class="rail-play top-player" data-pod-live="${id}" data-duration="${duration}" style="--p: ${progressOf(item)}%;">
<button type="button" class="top-player-open rail-art" data-action="open-player-pill" data-id="${id}" aria-haspopup="dialog" aria-expanded="false" aria-label="${named}" title="${named}">${art}<span class="top-player-title" dir="auto"${away ? ' role="status"' : ''}>${away ? ELSEWHERE : title}</span><span class="top-player-times"><span class="top-player-time" data-pod-position>${formatTime(position)}</span>${remaining}</span></button>
<button type="button" class="ib top-player-skip" data-action="pod-skip" data-id="${id}" data-delta="-15" aria-label="Back 15 seconds" title="Back 15 seconds">−15</button>
${playButton(state, item, 'ib rail-pp', 16)}
<button type="button" class="ib top-player-skip" data-action="pod-skip" data-id="${id}" data-delta="30" aria-label="Forward 30 seconds" title="Forward 30 seconds">+30</button></div>`;
}

/**
 * Collapsed rail player (only when the narrow icon rail is shown).
 */
export function renderRailPlayer(state) {
  const item = designedMedia(state);
  if (!item) return '';
  const id = escapeHtml(item.id);
  const title = escapeHtml(item.title);
  const video = isVideo(playableOf(item, state));
  const art = renderThumb(item, ' lgo') || `<span class="lgo now-art" aria-hidden="true">${iconSvg(video ? 'video' : 'podcast', 18)}</span>`;
  if (video) return `<div class="rail-play"><button type="button" class="ib rail-art" data-action="reopen-video" aria-label="Show video player" title="${title}">${art}</button></div>`;
  const named = isElsewhere(state, item) ? `${title} · ${ELSEWHERE}` : title;
  return `<div class="rail-play" data-pod-live="${id}" data-duration="${item.durationSec || 0}" style="--p: ${progressOf(item)}%;">
<button type="button" class="ib rail-art" data-action="open-player-pill" data-id="${id}" aria-haspopup="dialog" aria-expanded="false" aria-label="${named}" title="${named}">${art}</button>
${playButton(state, item, 'ib rail-pp', 18)}<span data-pod-position hidden>${formatTime(Math.floor(item.positionSec || 0))}</span></div>`;
}

/** Side-panel strip is for video only; audio lives in the top bar so Tracking, Ask and Context stay clean. */
export function renderPlayingStrip(state) {
  const item = designedMedia(state);
  if (!item) return '';
  const playable = playableOf(item, state);
  if (isVideo(playable)) return state.panel.tab === 'glance' ? '' : renderVideoPlaying(state, item, playable, true, true);
  return '';
}

const lastPainted = new WeakMap();
const TICK_THROTTLE_MS = 250;

/** Show progress without redrawing the page. Throttled, zero layout reads per tick, skips closed panel. */
export function paintProgress(root, id, positionSec, { chapters = null, seeked = false } = {}) {
  const now = Date.now();
  const sec = Math.floor(positionSec || 0);
  const prev = lastPainted.get(root);
  if (!seeked && prev?.id === id && prev.sec === sec && now - prev.at < TICK_THROTTLE_MS) return;
  lastPainted.set(root, { id, sec, at: now });

  paintCurrentChapter(root, id, positionSec, chapters);
  paintCurrentCue(root, id, positionSec);
  const panelOpen = root?.dataset?.panel === 'open';
  for (const bar of root.querySelectorAll('.item-progress')) if (bar.dataset.id === id) bar.value = positionSec;
  const scopes = [root];
  const popover = root?.ownerDocument?.querySelector?.('.pop[data-player-popover]');
  if (popover) scopes.push(popover);
  for (const scope of scopes) {
    for (const view of scope.querySelectorAll('[data-pod-live]')) {
      if (view.dataset.podLive !== id) continue;
      if (!panelOpen && scope === root && view.closest('[data-part="panel"]')) continue;
      const duration = Number(view.dataset.duration);
      const scrubber = view.querySelector('.pod-scrubber');
      // Leave the handle alone while the person drags it.
      if (scrubber?.dataset.dragging) continue;
      const at = view.querySelector('[data-pod-position]');
      if (at) at.textContent = formatTime(positionSec);
      const left = view.querySelector('[data-pod-left]');
      if (left) left.textContent = duration ? `-${formatTime(Math.max(0, duration - positionSec))}` : '';
      paintScrubLine(view, positionSec, duration);
      if (scrubber) {
        scrubber.value = String(sec);
        scrubber.setAttribute('aria-valuetext', `${formatTime(positionSec)} of ${formatTime(duration)}`);
      }
    }
  }
}

function paintScrubLine(view, position, duration) {
  if (!duration) return;
  const share = `${Math.max(0, Math.min(100, 100 * position / duration))}%`;
  view.querySelector('.wvs')?.style.setProperty('--p', share);
  if (view.matches('.rail-play')) view.style.setProperty('--p', share);
}

/** The person is dragging the handle. The audio moves when they let go. */
export function previewScrub(input) {
  input.dataset.dragging = 'true';
  const view = input.closest('[data-pod-live]');
  paintScrubLine(view, Number(input.value), Number(view.dataset.duration));
  view.querySelector('[data-pod-position]').textContent = formatTime(Number(input.value));
  view.querySelector('[data-pod-left]').textContent = `-${formatTime(Number(view.dataset.duration) - Number(input.value))}`;
}
