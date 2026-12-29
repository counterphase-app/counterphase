import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { openMenu } from '../../shared/menu.js';
import { findReasons } from '../../shared/moreLess/reasons.js';
import { canFeel } from '../../shared/moreLess/state.js';
import { shortcutLabelOf } from '../../shared/shortcuts.js';
import { itemsById } from '../../shared/itemIndex.js';

const WISHES = ['more', 'less'];
const wishWord = (wish) => wish === 'more' ? 'More' : 'Less';
const wishLabel = (wish) => `${wishWord(wish)} like this`;
const canAct = (state, item) => !state.isReadOnly && item && Boolean(state.items && itemsById(state.items).has(item.id));
const key = (state, command) => escapeHtml(shortcutLabelOf(state.shortcuts, command));
const doneName = (item) => item.status === 'done' ? 'Restore' : 'Done';

export function renderWishButtons(state, item, cls = 'b', showNames = true) {
  if (!canAct(state, item) || item.hiddenBy || !canFeel(item)) return '';
  const id = escapeHtml(item.id);
  const felt = state.felt?.[item.id];
  return WISHES.map((wish) => `<button type="button" class="${cls} qa-wish${felt === wish ? ' on' : ''}" data-action="${wish}" data-id="${id}" data-toolbar-priority="20" data-toolbar-group="feedback" data-toolbar-label="${wishLabel(wish)}" data-toolbar-icon="${wish}" aria-keyshortcuts="Alt+ArrowDown" aria-pressed="${felt === wish}" aria-label="${wishLabel(wish)}" title="${wishLabel(wish)} (${key(state, wish)})">${iconSvg(wish, 17)}${showNames ? wishWord(wish) : ''}</button>`).join('');
}

function doneButton(state, item, cls, showName) {
  const label = doneName(item);
  return `<button type="button" class="${cls} qa-done" data-action="done" data-id="${escapeHtml(item.id)}" aria-label="${label}" title="${label} (${key(state, 'done')})">${iconSvg('check', 17)}${showName ? `<span>${label}</span>` : ''}</button>`;
}

/** The opened item keeps Done in its toolbar; More and Less like this live in its ··· menu unless asked for here. */
export function renderReaderQuickActions(state, item, cls = 'b', { wishes = true } = {}) {
  if (!canAct(state, item)) return '';
  return doneButton(state, item, cls, true) + (wishes ? renderWishButtons(state, item, cls) : '');
}

export function renderRowQuickActions(state, item) {
  if (!canAct(state, item)) return '';
  const id = escapeHtml(item.id);
  const felt = state.felt?.[item.id];
  return `<span class="qa-row" role="group" aria-label="Item actions">${doneButton(state, item, 'ib', false)}${renderWishButtons(state, item, 'ib', false)}</span>
    <button type="button" class="ib qa-menu${felt ? ' on' : ''}" data-action="open-menu" data-menu="item" data-id="${id}" aria-haspopup="menu" aria-label="More actions">${iconSvg(felt || 'dots', 16)}${felt ? iconSvg('dots', 12) : ''}</button>`;
}

export function reasonEntries(store, item, wish) {
  return findReasons(item, wish).map((reason) => ({
    label: reason.id === 'known' ? reason.label : reason.id === 'source' || reason.id === 'sender'
      ? `${wishWord(wish)} from ${reason.label}` : `${wishWord(wish)} of ${reason.label}`,
    act: () => void store.feel(item.id, wish, reason.id),
  }));
}

export function wishMenuEntries({ store, state, item, direct = true }) {
  const { id } = item;
  return WISHES.flatMap((wish) => [
    ...(direct ? [{
      label: wishLabel(wish), icon: wish, isOn: state.felt?.[id] === wish, isToggle: true,
      key: shortcutLabelOf(state.shortcuts, wish), act: () => void store.feel(id, wish),
    }] : []),
    {
      label: wish === 'more' ? 'Choose what to see more of' : 'Choose what to see less of',
      icon: 'sliders',
      submenu: () => reasonEntries(store, item, wish),
      submenuLabel: wishLabel(wish),
    },
  ]);
}

function showReasons(store, el, item, wish) {
  openMenu(el, reasonEntries(store, item, wish), wishLabel(wish));
}

export function bindWishReasons(root, store) {
  const open = (event) => {
    const button = event.target.closest('.qa-wish');
    if (!button) return;
    const { id, action } = button.dataset;
    const item = store.getState().items.find((one) => one.id === id);
    if (!item) return;
    event.preventDefault();
    event.stopPropagation();
    showReasons(store, button, item, action);
  };
  root.addEventListener('contextmenu', open);
  root.addEventListener('keydown', (event) => {
    if (event.altKey && event.key === 'ArrowDown') open(event);
  });
}
