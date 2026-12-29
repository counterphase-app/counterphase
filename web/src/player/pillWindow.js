/** Top-bar audio pill popover: full mini-player controls, chapters list, and transcript shortcut. */
import { escapeHtml, formatTime } from '../shared/html.js';
import { iconSvg } from '../shared/icons.js';
import { closeMenu, openPopover } from '../shared/menu.js';
import { feedPublisher } from '../places/feed/row-copy.js';
import { renderThumb } from '../reader/pictures.js';
import { chaptersOf, currentChapterIndex, currentChapterOf } from './chapters.js';
import { playerItem } from './playable.js';
import { messageOf } from './views.js';
import { canGetCaptions, canTranscribe, CAPTIONS_LABEL, TRANSCRIBE_LABEL } from './transcribe.js';
import { hasDeclaredTranscript } from './transcript.js';

function draw(state, section) {
  const item = playerItem(state);
  if (!item) return '';
  const id = escapeHtml(item.id);
  const isPlaying = state.podcast.playingId === item.id;
  const duration = item.durationSec || 0;
  const position = Math.floor(item.positionSec || 0);
  const show = feedPublisher(item, 'podcast') || item.sourceLabel || '';
  const chapters = chaptersOf(state, item);
  const activeIdx = currentChapterIndex(chapters, position);
  const activeChapter = currentChapterOf(chapters, position);
  const hasTranscript = hasDeclaredTranscript(state, item);
  const waiting = (state.podcast.queue || []).map((queuedId) => state.items.find((entry) => entry.id === queuedId)).filter(Boolean);
  const showChapters = section === 'chapters' && chapters.length > 0;
  const showQueue = section === 'queue';
  const art = renderThumb(item, ' lgo') || `<span class="lgo now-art" aria-hidden="true">${iconSvg('podcast', 18)}</span>`;
  const chapterRows = showChapters
    ? `<ul class="pod-chapter-list pill-chapter-list" role="list">${chapters.map((chapter, index) => {
      const current = index === activeIdx;
      return `<li><button type="button" class="cue-row${current ? ' is-current' : ''}"${current ? ' aria-current="true"' : ''} data-do="seek" data-id="${id}" data-sec="${chapter.startSec}">
        <span class="cue-time">${formatTime(chapter.startSec)}</span>
        <span class="cue-text" dir="auto">${escapeHtml(chapter.title)}</span>
      </button></li>`;
    }).join('')}</ul>`
    : '';
  const queueRows = showQueue
    ? `<div class="pill-queue-list">${waiting.length
      ? `<ol role="list">${waiting.map((entry, index) => `<li>
          <button type="button" class="queue-play" data-do="queue-play" data-id="${escapeHtml(entry.id)}" title="Play now">${iconSvg(entry.kind, 15)}<span><b dir="auto">${escapeHtml(entry.title)}</b><em>${escapeHtml(entry.sourceLabel || '')}</em></span></button>
          <button type="button" class="ib sm" data-do="queue-next" data-id="${escapeHtml(entry.id)}" aria-label="Play next: ${escapeHtml(entry.title)}" title="Play next"${index ? '' : ' disabled'}>${iconSvg('up', 14)}</button>
          <button type="button" class="ib sm" data-do="queue-remove" data-id="${escapeHtml(entry.id)}" aria-label="Remove from queue: ${escapeHtml(entry.title)}" title="Remove from queue">${iconSvg('close', 14)}</button>
        </li>`).join('')}</ol>${waiting.length > 1 ? '<button type="button" class="btn compact" data-do="queue-empty">Empty the queue</button>' : ''}`
      : '<p class="pill-queue-empty">Nothing queued yet.</p>'}</div>`
    : '';
  return `<div class="player-pill-card" data-pod-live="${id}" data-duration="${duration}">
    <div class="player-pill-head">
      ${art}
      <div class="player-pill-copy">
        <button type="button" class="open now-title" data-do="back" data-id="${id}" title="Back to this item">
          <b dir="auto">${escapeHtml(item.title)}</b>
          ${show ? `<span class="now-show" dir="auto">${escapeHtml(show)}</span>` : ''}
          ${messageOf(state, item) ? `<span class="now-show" role="status">${escapeHtml(messageOf(state, item))}</span>` : ''}
          ${chapters.length ? `<span class="now-chapter" data-pod-chapter dir="auto">${escapeHtml(activeChapter?.title || '')}</span>` : ''}
        </button>
        <div class="sm mute"><span data-pod-position>${formatTime(position)}</span>${duration ? `, <span data-pod-left>-${formatTime(Math.max(0, duration - position))}</span>` : ''}</div>
      </div>
      <button type="button" class="pp" data-do="play" data-id="${id}" aria-label="${isPlaying ? 'Pause' : 'Play'}" title="${isPlaying ? 'Pause' : 'Play'}">${iconSvg(isPlaying ? 'pause' : 'play', 18)}</button>
    </div>
    ${duration ? `<input class="pod-scrubber" type="range" min="0" max="${duration}" step="1" value="${position}" data-action="pod-scrub" data-id="${id}" aria-label="Playback position" aria-valuetext="${formatTime(position)} of ${formatTime(duration)}">` : ''}
    <div class="now-tools player-pill-tools">
      ${chapters.length ? `<button type="button" class="ib sm" data-do="prev-chapter" data-id="${id}" aria-label="Previous chapter" title="Previous chapter">${iconSvg('prevChapter', 15)}</button>` : ''}
      <button type="button" class="ib sm" data-do="skip" data-id="${id}" data-delta="-15" aria-label="Back 15 seconds" title="Back 15 seconds">−15</button>
      <button type="button" class="ib sm" data-do="skip" data-id="${id}" data-delta="30" aria-label="Forward 30 seconds" title="Forward 30 seconds">+30</button>
      ${chapters.length ? `<button type="button" class="ib sm" data-do="next-chapter" data-id="${id}" aria-label="Next chapter" title="Next chapter">${iconSvg('nextChapter', 15)}</button>` : ''}
      ${chapters.length ? `<button type="button" class="btn compact now-chip" data-do="chapters" aria-expanded="${showChapters}" aria-label="Chapters">Chapters</button>` : ''}
      ${hasTranscript ? `<button type="button" class="btn compact now-chip" data-do="transcript" data-id="${id}" aria-label="Transcript">Transcript</button>` : ''}
      ${!hasTranscript && canTranscribe(state, item) ? `<button type="button" class="btn compact now-chip" data-do="transcribe" data-id="${id}">${TRANSCRIBE_LABEL}</button>` : ''}
      ${!hasTranscript && canGetCaptions(state, item) ? `<button type="button" class="btn compact now-chip" data-do="captions" data-id="${id}">${CAPTIONS_LABEL}</button>` : ''}
      <button type="button" class="btn compact now-chip" data-do="queue" aria-expanded="${showQueue}" aria-label="Queue${waiting.length ? `, ${waiting.length} waiting` : ''}">Queue${waiting.length ? ` (${waiting.length})` : ''}</button>
      <button type="button" class="btn compact now-chip" data-do="history" aria-label="History">History</button>
      <button type="button" class="ib sm push" data-do="glance" aria-label="Open in Glance" title="Open in Glance">${iconSvg('panel', 16)}</button>
      <button type="button" class="ib sm" data-do="close" aria-label="Stop and close" title="Stop and close">${iconSvg('close', 16)}</button>
    </div>
    ${chapterRows}${queueRows}
  </div>`;
}

function syncPopoverArtwork(pop, item) {
  if (!pop || !item) return;
  const target = pop.querySelector('.player-pill-head .lgo[data-picture]');
  if (!target || target.querySelector('img')) return;
  const existing = document.querySelector(`#app [data-picture="${CSS.escape(item.id)}"] img`);
  if (existing?.src) {
    const img = document.createElement('img');
    img.src = existing.src;
    img.alt = '';
    target.replaceChildren(img);
  }
}

export function openPlayerPill(anchor, store, { openTranscript, transcribe, getCaptions } = {}) {
  let section = '';
  openPopover(anchor, 'Now playing', 'player-pill-pop', () => {
    const html = draw(store.getState(), section);
    queueMicrotask(() => syncPopoverArtwork(document.querySelector('.pop.player-pill-pop'), playerItem(store.getState())));
    return html;
  }, (button) => {
    const { do: act, id, delta, sec } = button.dataset;
    const state = store.getState();
    const targetId = id || state.podcast.currentId;
    if (act === 'play') store.togglePodcastPlay(targetId);
    else if (act === 'skip') store.skipPodcast(targetId, Number(delta || 0));
    else if (act === 'prev-chapter') store.stepChapter(targetId, -1);
    else if (act === 'next-chapter') store.stepChapter(targetId, 1);
    else if (act === 'chapters') section = section === 'chapters' ? '' : 'chapters';
    else if (act === 'queue') section = section === 'queue' ? '' : 'queue';
    else if (act === 'queue-play') store.togglePodcastPlay(targetId);
    else if (act === 'queue-next') store.queuePodcast(targetId, { isNext: true });
    else if (act === 'queue-remove') store.unqueuePodcast(targetId);
    else if (act === 'queue-empty') store.unqueuePodcast();
    else if (act === 'seek') {
      store.seekPodcast(targetId, Number(sec || 0));
      if (state.isServerMode && state.podcast.playingId !== targetId) store.togglePodcastPlay(targetId);
    } else if (act === 'transcript') {
      closeMenu(false);
      openTranscript?.(targetId);
    } else if (act === 'transcribe') {
      closeMenu(false);
      transcribe?.(targetId);
    } else if (act === 'captions') {
      closeMenu(false);
      getCaptions?.(targetId);
    } else if (act === 'history') {
      closeMenu(false);
      store.openLibrary('history');
    } else if (act === 'glance') {
      closeMenu(false);
      store.openPanel('glance', { rememberChoice: true });
    } else if (act === 'back') {
      closeMenu(false);
      store.openInPlace(targetId);
    } else if (act === 'close') {
      closeMenu();
      store.closePodcast();
    }
    if (!store.getState().podcast.currentId) closeMenu(false);
  });
  // Support scrubbing inside the popover (attached to document.body outside #app).
  const pop = document.querySelector('.pop.player-pill-pop');
  if (pop) {
    pop.dataset.playerPopover = 'true';
    pop.addEventListener('change', (event) => {
      const input = event.target.closest?.('.pod-scrubber');
      if (!input) return;
      delete input.dataset.dragging;
      store.seekPodcast(input.dataset.id, Number(input.value));
    });
  }
}
