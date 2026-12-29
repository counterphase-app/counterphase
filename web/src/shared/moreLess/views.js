import { escapeHtml } from '../html.js';
import { iconSvg } from '../icons.js';
import { renderWhy, whyOf } from '../parts.js';
import { shortcutLabelOf } from '../shortcuts.js';
import { canFeel, canMatter } from './state.js';

export const WISHES = [{ wish: 'less', icon: 'less', name: 'Less', key: '−' }, { wish: 'more', icon: 'more', name: 'More', key: '+' }];

/** Why the open item is here, and beside it the two answers to that. */
export function renderFeel(state, item, { reason = whyOf(state, item), isOffered = canFeel(item), withMattered = false } = {}) {
  const why = item.hiddenBy ? `Hidden by your rule “${item.hiddenBy.label}”.` : reason;
  const whyLink = why && !item.private && !item.hiddenBy && item.whyPersonId && state.isServerMode
    ? `<button type="button" class="link why-people-link" data-action="open-people-why" data-id="${escapeHtml(item.whyPersonId)}">Why this?</button>`
    : '';
  const buttons = renderWishes(state, item, isOffered, { withMattered });
  return why || buttons ? `<div class="feel"><div class="reader-why">${renderWhy(why, item)}${whyLink}</div>${buttons}</div>` : '';
}

/** Only the two answers (and optionally “This mattered” in Flow). */
export function renderWishes(state, item, isOffered = canFeel(item), { withMattered = false } = {}) {
  const id = escapeHtml(item.id);
  const mattered = withMattered && canMatter(state, item)
    ? `<button type="button" data-action="mattered" data-id="${id}" aria-pressed="${Boolean(item.mattered)}" aria-label="${item.mattered ? 'Remove This mattered' : 'This mattered'}" title="${item.mattered ? 'Remove “This mattered”' : 'This mattered'}">${iconSvg('sparkle', 16)}${item.mattered ? 'Mattered' : 'This mattered'}</button>`
    : '';
  return state.isReadOnly || !isOffered ? ''
    : item.hiddenBy ? `<span class="wishes"><button type="button" data-action="show-hidden" data-id="${id}">${iconSvg('eye', 16)}Show this one</button></span>`
      : `<span class="wishes" role="group" aria-label="More or less like this">${WISHES.map(({ wish, icon, name }) => `<button type="button" data-action="${wish}" data-id="${id}" aria-pressed="${state.felt[item.id] === wish}" aria-label="${name} like this" title="${name} like this (${escapeHtml(shortcutLabelOf(state.shortcuts, wish))})">${iconSvg(icon, 16)}${name}</button>`).join('')}${mattered}</span>`;
}

const moved = ({ wish, count }) => (count ? `${count} ${count === 1 ? 'other moves' : 'others move'} ${wish === 'more' ? 'up' : 'down'} too.` : '');

/** What Counterphase understood, the other likely reasons, and Undo. */
export function renderSaid({ said }, state) {
  const others = said.reasons.filter(({ id }) => id !== said.chosen);
  const undoKey = shortcutLabelOf(state?.shortcuts, 'undo');
  return `
    <div class="toast is-said" role="status" aria-live="polite">
      <div class="said-head">
        ${iconSvg(said.wish, 17)}<span><b>${escapeHtml(said.label)}</b> ${moved(said)}</span>
        <div class="toast-actions">
          <button type="button" class="toast-undo" data-action="undo">Undo <kbd>${escapeHtml(undoKey)}</kbd></button>
          <button type="button" class="toast-close" data-action="dismiss-toast" aria-label="Dismiss notification">×</button>
        </div>
      </div>
      ${others.length ? `<div class="said-others" role="group" aria-label="Another reason"><span>Or is it</span>${others.map(({ id, label }) => `<button type="button" data-action="feel-reason" data-id="${escapeHtml(said.id)}" data-wish="${said.wish}" data-reason="${escapeHtml(id)}">${escapeHtml(label)}</button>`).join('')}</div>` : ''}
    </div>`;
}
