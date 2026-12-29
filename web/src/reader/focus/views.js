/**
 * Focus, as in the Mac app (Packages/ToplineKit/Sources/CounterphaseUI/Focus): one quiet bar with the timer, the sound
 * and the type, a thin progress line, the text alone in a column of about 66 characters, and the highlights at the side.
 */
import { renderTime } from '../../shared/itemTime.js';
import { titleWithoutAddress } from '../../shared/importance.js';
import { canAskAbout } from '../../places/ask/dock.js';
import { renderAsk, renderAskFoot, renderAskHead } from '../../places/ask/views.js';
import { isFeedItem } from '../../places/feed/edition.js';
import { isGrokX } from '../../shared/xPost.js';
import { creatorName } from '../../shared/showName.js';
import { renderXPost } from '../xPost.js';
import { eventTime, senderName } from '../../places/mail/views.js';
import { renderMailForFocus } from '../../places/mail/message.js';
import { isVideo, playableOf } from '../../player/playable.js';
import { renderEpisodeDetail, renderPostText, renderVideo, rowDetail } from '../../player/views.js';
import { escapeHtml, formatTime, renderParagraphs } from '../../shared/html.js';
import { iconSvg, voiceWaveSvg } from '../../shared/icons.js';
import { keyCap } from '../../shared/shortcuts.js';
import { renderWishes } from '../../shared/moreLess/views.js';
import { articleOf, isWholeArticle, linkOf, renderArticleNews, renderArticleText, renderLinkedArticle, renderPostWords } from '../article.js';
import { highlightsOf } from '../highlights/state.js';
import { countHighlights, renderHighlightsDrawer } from '../highlights/views.js';
import { minutesOf } from '../length.js';
import { renderReaderPicture } from '../pictures.js';
import { fontOf } from '../look.js';
import { canSummarise, renderFocusKeep, summaryOf } from './keep.js';
import { canReadAloud } from './readAloud.js';
import { NOISES } from './sound.js';
import { focusSeconds, focusSize, focusTurn } from './state.js';

/** Focus covers the whole page. Everything else stays where it was. */
export function renderFocus(state) {
  const item = state.selectedItem;
  if (!state.focus.isOpen || !item) return '';
  const isFilm = isVideo(playableOf(item, state));
  const isReading = item.kind === 'reading';
  const title = isFeedItem(item) ? titleWithoutAddress(item) : item.title;
  const showReadAloud = isReading && !isFilm && !state.isReadOnly && canReadAloud()
    && (state.focus.readAloud.mode !== 'idle' || isWholeArticle(state, item) || item.body?.trim());
  const showsTitle = !linkOf(item) && !(item.kind === 'social' && !item.extra?.warning);
  return `
    <section class="focus ${isFilm ? 'is-film' : isReading ? 'is-reading' : ''}" role="dialog" aria-modal="true" aria-label="Focus">
      <header class="focus-head">
        <button type="button" class="focus-round focus-leave" data-action="leave-focus" aria-label="Leave Focus" title="Leave Focus (Esc)">${iconSvg('close', 15)}</button>
        <span class="focus-name">${voiceWaveSvg(15)}<b>Focus</b></span>
        <span class="focus-title" title="${escapeHtml(title)}">${escapeHtml(title)}</span>
        <div class="focus-tools">
          ${renderTimer(state.focus)}
          ${isFilm ? '' : renderSoundPill(state.focus) + renderTypePill(state) + renderItemPills(state, item)}
          ${renderAskPill(state, item)}
          <button type="button" class="focus-round" data-action="open-menu" data-menu="focus-more" aria-haspopup="menu" aria-label="More" title="More">${iconSvg('dots', 16)}</button>
        </div>
      </header>
      ${isFilm ? '' : '<div class="focus-progress" role="progressbar" aria-label="Reading progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"></div>'}
      <div class="focus-body">
        <div class="focus-page">
          <div class="focus-scroll" tabindex="-1" data-key="${escapeHtml(item.id)}">
            <article class="font-${fontOf(state)} text-${focusSize(state)}">
              ${isFilm ? renderVideo(state, item) : ''}
              ${showsTitle ? `<h1 dir="auto">${escapeHtml(title)}</h1>` : ''}
              ${isGrokX(item) ? '' : `<p class="focus-from">${originOf(state, item)}</p>`}
              ${renderText(state, item, isFilm)}
              ${renderEnd(state, item, isFilm)}
            </article>
          </div>
          ${isFilm ? '' : `<div class="focus-foot">
            ${showReadAloud ? renderReadAloud(state.focus.readAloud) : ''}
            <span class="focus-left" data-focus-left data-key="focus-left" data-kept></span>
          </div>`}
        </div>
        ${isFilm ? '' : renderHighlightsDrawer(state, item, renderFocusKeep(state, item))}
        ${state.focus.isAsking ? renderFocusAsk(state) : ''}
      </div>
    </section>`;
}

/** Play or pause, how far a session is, the time, and its length. A menu holds the lengths, the break and Reset. */
function renderTimer(focus) {
  const isRunning = focus.runningSince !== null;
  const onBreak = focus.phase === 'break';
  const turn = focusTurn(focus);
  const length = !focus.minutes ? 'Count up' : onBreak ? `${focus.breakMinutes} min break` : `${focus.minutes} min`;
  const label = isRunning ? 'Pause the timer' : 'Start the timer';
  return `
    <div class="focus-pill focus-timer ${isRunning ? 'is-on' : ''} ${onBreak ? 'is-break' : ''}" role="group" aria-label="Timer">
      <button type="button" class="focus-timer-go" data-action="focus-timer-toggle" aria-label="${label}" title="${label} (T)">${iconSvg(isRunning ? 'pause' : 'play', 12)}</button>
      ${turn === null ? '' : `<svg class="focus-ring" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><circle cx="8" cy="8" r="6.5" pathLength="100"/><circle class="focus-turn" cx="8" cy="8" r="6.5" pathLength="100" stroke-dashoffset="${100 - turn * 100}"/></svg>`}
      <span id="focus-clock-time" class="focus-time" data-focus-clock>${formatTime(focusSeconds(focus))}</span>
      <button type="button" class="focus-length" data-action="open-menu" data-menu="focus-timer" aria-haspopup="menu" aria-label="Timer length, ${length}" title="Length, break, chime and reset"><span>${length}</span>${iconSvg('down', 12)}</button>
    </div>`;
}

function renderSoundPill({ ambient, noise }) {
  const name = ambient ? NOISES.find(([kind]) => kind === noise)?.[1] || 'Sound' : 'Sound';
  return `<button type="button" class="focus-pill focus-sound ${ambient ? 'is-on' : ''}" data-action="focus-sound-open" aria-haspopup="dialog" aria-label="Background sound, ${ambient ? escapeHtml(name) : 'off'}" title="Background sound (S)">${iconSvg(ambient ? 'speaker' : 'speakerOff', 15)}<span>${escapeHtml(name)}</span></button>`;
}

const renderTypePill = (state) =>
  `<button type="button" class="focus-pill focus-type font-${fontOf(state)}" data-action="open-text-look" aria-haspopup="dialog" aria-label="Text size and typeface" title="Text size and typeface (+ and −)">Aa</button>`;

/** What can be done with this text: load its pictures, summarise it, and see what was kept of it. */
function renderItemPills(state, item) {
  if (!state.isServerMode) return '';
  const id = escapeHtml(item.id);
  const marks = highlightsOf(state, item.id).length;
  const pictures = blockedPictures(state, item);
  const summary = !state.isReadOnly && canSummarise(state, item);
  return `
    ${pictures ? `<button type="button" class="focus-pill focus-wide" data-action="mail-pictures" data-id="${id}" title="Loading pictures can tell the sender that you read this">${iconSvg('photo', 15)}<span>Load pictures</span></button>` : ''}
    ${summary ? `<button type="button" class="focus-pill focus-wide" data-action="focus-summarise" data-id="${id}" title="In the side section">${iconSvg('summary', 15)}<span>${summaryOf(item) ? 'Summary' : 'Summarise'}</span></button>` : ''}
    <button type="button" class="focus-pill focus-marks ${state.hasHighlightsDrawer ? 'is-on' : ''}" data-action="toggle-highlights" aria-expanded="${state.hasHighlightsDrawer}"${state.hasHighlightsDrawer ? ' aria-controls="focus-highlights"' : ''} aria-label="Highlights and notes${marks ? `, ${countHighlights(marks)}` : ''}" title="Highlights and notes (D)">${iconSvg('marker', 15)}<span>Highlights</span>${marks ? `<b>${marks}</b>` : ''}</button>`;
}

/** On a narrow window it is in More, and in the bar of the selected words. */
function renderAskPill(state, item) {
  if (!canAskAbout(state, item)) return '';
  const isOpen = Boolean(state.focus.isAsking);
  return `<button type="button" class="focus-pill focus-ask-open ${isOpen ? 'is-on' : ''}" data-action="focus-ask" aria-expanded="${isOpen}" title="Ask (${escapeHtml(keyCap('A'))})">${iconSvg('ask', 15)}<span>Ask</span></button>`;
}

/** The conversation of the Ask panel, beside the text. A sheet at the foot on a narrow window. */
function renderFocusAsk(state) {
  return `
    <aside class="focus-ask" aria-label="Ask" data-key="focus-ask">
      <header class="focus-ask-top"><b>Ask</b><button type="button" class="icon-btn" data-action="focus-ask-close" aria-label="Close Ask" title="Close (Esc)">${iconSvg('close', 17)}</button></header>
      ${state.focus.isLeaving ? `<div class="focus-ask-leave" role="alertdialog" aria-labelledby="focus-ask-leave-words">
        <p id="focus-ask-leave-words">This leaves Focus.</p>
        <button type="button" class="btn is-first" data-action="focus-stay">Stay</button>
        <button type="button" class="btn" data-action="focus-go">Leave</button>
      </div>` : ''}
      ${renderAskHead(state)}
      <div class="panel-body is-ask focus-ask-body" tabindex="0" role="group" aria-label="Conversation">${renderAsk(state)}</div>
      ${renderAskFoot(state)}
    </aside>`;
}

export const blockedPictures = (state, item) => {
  const detail = item.kind === 'mail' && state.mail?.details?.[item.id];
  return Boolean(detail?.isLoaded && detail.pictures && !state.mail.pictures[item.id]);
};

/** Who wrote it, when, and how long it takes. HTML. */
function originOf(state, item) {
  if (item.kind !== 'reading' && item.kind !== 'mail') {
    const at = eventTime(item) ? escapeHtml(eventTime(item)) : renderTime(item.publishedAt, { form: 'full' }) || escapeHtml(item.timestampLabel || '');
    return [...[creatorName(item) === item.sourceLabel ? '' : creatorName(item), item.sourceLabel, rowDetail(item)].map((word) => escapeHtml(word || '')), at].filter(Boolean).join(' · ');
  }
  const from = item.kind === 'mail' ? senderName(item) : creatorName(item) || item.sourceLabel;
  const day = renderTime(item.publishedAt, { form: 'full' }) || escapeHtml(item.timestampLabel || '');
  const text = item.kind === 'mail' ? state.mail?.details?.[item.id]?.text || item.body : item.body;
  const words = String(text || '').split(/\s+/).filter(Boolean).length;
  const minutes = item.kind === 'reading' && item.readMinutes || (words ? minutesOf(words) : 0);
  return [...new Set([from, item.kind === 'reading' && item.sourceLabel].map((word) => escapeHtml(word || ''))), day, minutes && `${minutes} min`].filter(Boolean).join(' · ');
}

function renderReadAloud({ mode, rate, problem }) {
  const label = { idle: 'Read aloud', playing: 'Pause', paused: 'Resume' }[mode];
  return `
    <div class="focus-speech" role="group" aria-label="Read aloud">
      <button type="button" class="focus-pill" data-action="focus-read-aloud">${label}</button>
      ${mode === 'idle' ? '' : `
        <button type="button" class="focus-pill" data-action="focus-read-aloud-stop" aria-label="Stop reading aloud" title="Stop reading aloud">${iconSvg('stop', 15)}</button>
        <button type="button" class="focus-pill" data-action="focus-read-aloud-speed" aria-label="Reading speed, ${rate} times. Change speed" title="Change reading speed">${rate}×</button>
      `}
      <p class="focus-speech-status" role="status">${escapeHtml(problem)}</p>
    </div>`;
}

function renderText(state, item, isFilm) {
  if (isFilm) return '';
  if (item.kind === 'mail') return state.mail?.isOn ? renderMailForFocus(state, item) : `<div class="prose">${renderParagraphs(item.body)}</div>`;
  if (linkOf(item)) return renderPostWords(item) + renderLinkedArticle(state, item);
  if (item.kind === 'podcast') return renderEpisodeDetail(state, item, { acts: false });
  if (item.kind === 'social') return isGrokX(item) ? renderXPost(state, item) : renderPostText(item);
  if (item.kind === 'reading') return renderWholeArticle(state, item);
  return `<div class="prose">${renderParagraphs(item.body)}</div>`;
}

/** The article with its opening picture, as the reader has it. While it is fetched that is said first, over the excerpt. */
function renderWholeArticle(state, item) {
  const article = articleOf(state, item);
  const news = renderArticleNews(state, item);
  const text = renderReaderPicture(item, article) + renderArticleText(state, item);
  return article?.state === 'loading' ? news + text : text + news;
}

function renderEnd(state, item, isFilm) {
  const list = state.visibleItems;
  const at = list.findIndex(({ id }) => id === item.id);
  const next = at < 0 ? null : list[at + 1];
  return `
    <footer class="focus-end">
      ${isFilm ? '' : renderWishes(state, item)}
      ${next ? `<button type="button" class="text-btn focus-next" data-action="focus-next" title="Next (J)">Next: ${escapeHtml(next.title)}</button>` : ''}
      <button type="button" class="text-btn" data-action="focus-done" title="Done (E)">${item.status === 'done' ? 'Restore' : 'Done'}</button>
    </footer>`;
}
