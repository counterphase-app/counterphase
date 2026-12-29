import { renderReaderChapter } from '../design/feed.js';
import { escapeHtml, formatTime } from '../shared/html.js';

const CHAPTER_LINE = /^[\s•\-–*([]{0,4}((?:\d{1,2}:)?\d{1,2}:\d{2})[\s)\]:–—\-|]{1,5}(\S.*)$/;

const INLINE_TIME = /(^|[\s(\[])((?:\d{1,2}:)?\d{1,2}:\d{2})(?=[\s)\]:–—\-|]{1,5}\S)/g;
const seconds = (time) => time.split(':').map(Number).reduce((total, part) => total * 60 + part, 0);

/**
 * Notes stored as one long line ("Intro text 00:00 Welcome 05:10 The bridge 10:00 Letters") get a line per chapter, so they
 * read as jump points (Marc, Test 7). Only a run of three or more rising times in one line is split.
 */
export function notesWithChapterLines(body) {
  return String(body || '').split('\n').map((line) => {
    const times = [...line.slice(0, 4000).matchAll(INLINE_TIME)];
    if (times.length < 3 || times.some((match, index) => index && seconds(match[2]) <= seconds(times[index - 1][2]))) return line;
    return line.replace(INLINE_TIME, (whole, before, time, offset) => (offset === 0 ? whole : `\n${time}`)).replace(/[ \t]+\n/g, '\n');
  }).join('\n');
}

/** Many publishers write chapters as lines of the show notes, such as "12:30 Why bees dance". */
export function chaptersFromNotes(body, durationSec = 0) {
  const chapters = [];
  for (const line of notesWithChapterLines(body).split('\n')) {
    const match = CHAPTER_LINE.exec(line.slice(0, 400));
    if (!match) continue;
    const parts = match[1].split(':').map(Number);
    if (parts.at(-1) >= 60 || (parts.length === 3 && parts[1] >= 60)) continue;
    const startSec = parts.reduce((total, part) => total * 60 + part, 0);
    if (chapters.length && startSec <= chapters.at(-1).startSec) return [];
    if (durationSec && startSec >= durationSec) return [];
    // The last chapter of a one-line note may run on into the closing words: keep its first sentence.
    const title = match[2].trim();
    chapters.push({ startSec, title: (title.length > 40 ? title.replace(/^(.{12,}?[.!?])\s.*$/su, '$1') : title).slice(0, 160) });
    if (chapters.length === 200) break;
  }
  return chapters.length >= 3 ? chapters : [];
}

export function notesWithoutChapters(body, duration) {
  if (!chaptersFromNotes(body, duration).length) return body;
  return notesWithChapterLines(body).split('\n')
    .filter(line => !CHAPTER_LINE.test(line.slice(0, 400)) && !/^\s*(?:chapters|timestamps|time stamps)\s*:?\s*$/i.test(line)).join('\n');
}

export function chaptersOf(state, item) {
  if (!item) return [];
  const fetched = state.podcast?.chapters?.[item.id];
  if (fetched?.length) return fetched;
  if (item.media?.chapters?.length) return item.media.chapters;
  const fromNotes = chaptersFromNotes(item.body, item.durationSec);
  if (fromNotes.length) return fromNotes;
  const fromEmbed = state.podcast?.embedChapters?.[item.id];
  return fromEmbed?.length ? fromEmbed : [];
}

export const currentChapterIndex = (chapters, positionSec) =>
  (Array.isArray(chapters) && chapters.length ? chapters.findLastIndex((chapter) => chapter.startSec <= (positionSec || 0)) : -1);

export function currentChapterOf(chapters, positionSec) {
  const index = currentChapterIndex(chapters, positionSec);
  return index >= 0 ? chapters[index] : null;
}

export function renderChapters(chapters, item, { designed = false } = {}) {
  if (!chapters.length) return '';
  const active = currentChapterIndex(chapters, item.positionSec || 0);
  const rows = chapters.map((chapter, index) => {
    const current = index === active;
    const time = formatTime(chapter.startSec);
    const attributes = ` data-action="pod-seek" data-id="${escapeHtml(item.id)}" data-sec="${chapter.startSec}"`;
    const button = designed ? renderReaderChapter({ current, time, title: chapter.title, live: true, attributes })
      : `<button type="button" class="cue-row${current ? ' is-current' : ''}"${current ? ' aria-current="true"' : ''}${attributes}>
          <span class="cue-time">${time}</span><span class="cue-text">${escapeHtml(chapter.title)}</span></button>`;
    return `<li>${button}</li>`;
  });
  return `
    <section class="pod-chapters" aria-label="Chapters">
      <h3${designed ? ' class="h3"' : ''}>Chapters</h3>
      <ul class="${designed ? 'chs ' : ''}pod-chapter-list" role="list">${rows.join('')}</ul>
    </section>`;
}

const paintedChapter = new WeakMap();

export function paintCurrentChapter(root, id, positionSec, chapters = null) {
  const scopes = [root];
  const popover = root?.ownerDocument?.querySelector?.('.pop[data-player-popover]');
  if (popover) scopes.push(popover);
  const panelOpen = root?.dataset?.panel === 'open';
  const activeChapter = Array.isArray(chapters) && chapters.length ? currentChapterOf(chapters, positionSec) : null;
  const activeIndex = Array.isArray(chapters) && chapters.length ? currentChapterIndex(chapters, positionSec) : -1;

  for (const scope of scopes) {
    for (const list of scope.querySelectorAll('.pod-chapter-list')) {
      if (!panelOpen && list.closest('[data-part="panel"]')) continue;
      const rows = [...list.querySelectorAll('.cue-row')];
      if (rows[0]?.dataset.id !== id) continue;
      const active = rows.findLast((row) => Number(row.dataset.sec) <= positionSec);
      const before = list.querySelector('.cue-row.is-current, .cue-row[aria-current]');
      if (before === active) continue;
      before?.classList.remove('is-current');
      before?.removeAttribute('aria-current');
      active?.classList.add('is-current');
      active?.setAttribute('aria-current', 'true');
    }
    if (Array.isArray(chapters)) {
      for (const label of scope.querySelectorAll('[data-pod-chapter]')) {
        if (!panelOpen && label.closest('[data-part="panel"]')) continue;
        const live = label.closest('[data-pod-live]');
        if (live && live.dataset.podLive !== id) continue;
        const prev = paintedChapter.get(label);
        if (prev?.id === id && prev?.index === activeIndex) continue;
        paintedChapter.set(label, { id, index: activeIndex });
        const title = activeChapter?.title || '';
        if (label.textContent !== title) label.textContent = title;
      }
    }
  }
}

/** Where the chapters begin, on the line of the episode. */
export const renderTicks = (chapters, duration) =>
  (duration && chapters.length > 1
    ? `<svg class="pod-ticks" viewBox="0 0 1000 6" preserveAspectRatio="none" aria-hidden="true">${chapters.filter(({ startSec }) => startSec > 0 && startSec < duration).map(({ startSec }) => `<rect x="${Math.round((startSec / duration) * 1000)}" y="0" width="2" height="6"/>`).join('')}</svg>`
    : '');
