import { escapeHtml } from '../shared/html.js';
import { iconSvg } from '../shared/icons.js';
import { FOCUS_KEYS } from '../reader/focus/keys.js';
import { canFocus } from '../reader/focus/state.js';
import { keysIn } from './keys.js';

const GROUPS = [
  { id: 'move', title: 'Move and open' },
  { id: 'item', title: 'This item' },
  { id: 'play', title: 'While it plays' },
  { id: 'all', title: 'Everywhere' },
];

const keyCaps = (shown) => shown.map((key) => `<kbd>${escapeHtml(key)}</kbd>`).join(' ');
const line = (shown, label) => `<div><dt>${keyCaps(shown)}</dt><dd>${escapeHtml(label)}</dd></div>`;

/** What works here, from the same table that the keyboard uses. */
export function renderShortcuts(state) {
  const rows = keysIn(state);
  return `
    <div class="overlay" data-action="close-shortcuts">
      <div class="overlay-card is-wide" role="dialog" aria-modal="true" aria-labelledby="shortcuts-title">
        <header class="overlay-head">
          <h2 id="shortcuts-title">Keyboard shortcuts</h2><p>In ${escapeHtml(state.place.label)}${state.isReadOnly ? ', read only' : ''}</p>
          ${state.isReadOnly ? '' : '<button type="button" class="btn" data-action="open-shortcuts-settings">Change shortcuts</button>'}
          <button type="button" class="icon-btn" data-action="close-shortcuts" aria-label="Close" title="Close (Esc)">${iconSvg('close', 17)}</button>
        </header>
        <div class="overlay-body keys">
          ${GROUPS.map(({ id, title }) => ({ title, rows: rows.filter((row) => row.group === id) }))
            .filter((group) => group.rows.length)
            .map((group) => `<section><h3>${group.title}</h3><dl>${group.rows.map(({ shown, label }) => line(shown, label)).join('')}</dl></section>`)
            .join('')}
          ${canFocus({ ...state, selectedItem: { kind: 'reading' } }) ? `<section><h3>In Focus</h3><dl>${FOCUS_KEYS.filter(({ when }) => !when || when({ ...state, selectedItem: null })).map(({ shown, label }) => line(shown, label)).join('')}</dl></section>` : ''}
          <section><h3>Places</h3><dl>${state.places.map(({ key, label }) => line([key], label)).join('')}${line(['Esc'], 'One step back')}</dl></section>
        </div>
      </div>
    </div>
  `;
}
