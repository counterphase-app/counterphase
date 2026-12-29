/** Small parts that every place uses. */
import { densityOf, DENSITIES } from '../frame/view.js';
import { rowInitials } from '../places/mail/views.js';
import { isFeedItem } from '../places/feed/edition.js';
import { isFavouriteAuthor, isFavouriteSource, sourceNameOf } from '../places/feed/tiers.js';
import { escapeHtml, isSafeExternalHref } from './html.js';
import { renderMic } from './dictation/mic.js';
import { iconSvg, voiceWaveSvg } from './icons.js';
import { identityName, tileClass } from './identity.js';
import { markedWhy } from './aiMark.js';
import { isYouTubeVideo } from './youtubePresentation.js';

/** People are round, publishers are square. */
export function renderAvatar(state, item, size = '') {
  if (isYouTubeVideo(item)) return `<span class="avatar is-square is-youtube-mark ${size}" role="img" aria-label="YouTube" title="YouTube"></span>`;
  const isPerson = ['mail', 'social', 'note'].includes(item.kind);
  const icon = item.kind === 'event' ? iconSvg('calendar', size === 'large' ? 17 : 14) : escapeHtml(rowInitials(state, item));
  // The server brings the small picture of the site. Until then, and without one, there are the letters.
  const hasIcon = Boolean(state.server?.reading) && item.kind === 'reading' && !item.private && isSafeExternalHref(item.sourceUrl);
  const picture = hasIcon ? ` data-picture="${escapeHtml(item.id)}" data-size="icon" data-key="icon-${escapeHtml(item.id)}" data-kept` : '';
  return `<span class="avatar ${size} ${isPerson ? '' : 'is-square'} tone-${item.kind === 'event' ? 'today' : escapeHtml(item.avatarTone)}${item.kind === 'event' ? '' : ` ${tileClass(identityName(item))}`}"${picture} aria-hidden="true">${icon}</span>`;
}

export function renderDensity(state, placeId) {
  const current = densityOf(state, placeId);
  const active = DENSITIES.find(({ id }) => id === current) || DENSITIES[1];
  return `
    <div class="density-seg" role="group" aria-label="How much is shown: ${active.label}">
      ${DENSITIES.map(({ id, label, note }) => `<button type="button" data-action="set-density" data-id="${placeId}" data-density="${id}" aria-pressed="${current === id}" title="${note}">${label}</button>`).join('')}
    </div>`;
}

/** Display evidence already available to the person on both Feed and Brief. */
export function whyOf(state, item) {
  if (item.private || item.localLabel?.localOnly) return '';
  const match = state.interestMatchesById?.get(item.id);
  if (!isFeedItem(item)) return match?.explanation || item.why || '';
  if (item.lowered) return '';

  const favourites = state.feed?.favourites;
  if (isFavouriteSource(item, favourites)) return `You starred ${sourceNameOf(item)}.`;
  if (isFavouriteAuthor(item, favourites)) return `You starred ${item.author.trim()}.`;
  const interest = match?.matchedInterests?.[0]?.interest;
  if (interest) return `Matches your interest in ${interest}.`;

  // Local ranking supplies habit and author reasons. Goal and free-form model
  // prose can draw on context beyond the item and its reading evidence.
  if (item.whyGoal || !(item.whyLearnt || item.whyPersonId)) return '';
  const reason = typeof item.why === 'string' ? item.why.trim() : '';
  return /^(?:You often (?:pin|add|save|finish|read|open|keep) items |You said that an item |About .+, like \d+ items? you |You (?:read|replied to|pinned|added) \d+ posts? |You follow (?!this |the ))/i.test(reason)
    && reason !== item.title && reason !== item.gist ? reason : '';
}

/** Older Brief callers fall back to this when there is no evidence to show. */
export function plainWhy() {
  return '';
}

/** A reason Counterphase made from its own rules, not words of a model (server/modules/ai/order.mjs, source-evidence.mjs). */
export function isAppReason(item, text) {
  if (!item) return false;
  if (text === item.why) return Boolean(item.whyLearnt || item.whyPersonId || item.whyGoal);
  return item.priorityEvidence?.kind === 'source' && text === item.priorityEvidence.why
    || /^(?:Hidden by your rule |Shown lower, because |You starred |Matches your interest in |You asked for more of |New from a source you follow\. Not sorted yet\.)/.test(text);
}

/**
 * A model's reason carries the AI mark, not the bare waveform: nobody could tell who wrote it. Counterphase's own words
 * carry no mark.
 */
export const renderWhy = (text, item) => (text && isAppReason(item, text)
  ? `<span class="why" dir="auto" title="${escapeHtml(text)}"><span>${escapeHtml(text)}</span></span>` : markedWhy(text));

export const renderLock = (item) => (item.private ? `<span class="lock" title="Private">${iconSvg('lock', 14)}<span class="sr-only">Private</span></span>` : '');

/**
 * A text field, with a microphone for who would rather speak.
 * @param {{ id: string, label: string, value?: string, hint?: string, rows?: number, icon?: string, name?: string, draft?: string, clear?: string, attributes?: string, hasMic?: boolean }} field
 */
export function renderField({ id, label, value = '', hint = '', rows = 0, icon = '', name = '', draft = '', clear = '', attributes = '', hasMic = !/readonly/.test(attributes) }) {
  const shared = `id="${id}" aria-label="${escapeHtml(label)}" placeholder="${escapeHtml(hint || label)}"${name ? ` name="${name}"` : ''}${draft ? ` data-draft="${escapeHtml(draft)}"` : ''} autocomplete="off" ${attributes}`;
  return `
    <span class="field ${rows ? 'is-long' : ''}">
      ${icon ? iconSvg(icon, 16) : ''}
      ${rows ? `<textarea ${shared} rows="${rows}">${escapeHtml(value)}</textarea>` : `<input ${shared} type="text" value="${escapeHtml(value)}" />`}
      ${clear && value ? `<button type="button" class="field-clear" data-action="${clear}" aria-label="Clear">${iconSvg('close', 13)}</button>` : ''}
      ${hasMic ? renderMic() : ''}
    </span>`;
}
