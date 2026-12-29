/** The rows of the Brief in Settings that are more than one list or switch. */
import { escapeHtml } from '../../shared/html.js';
import { OCCASIONS, ticksOf } from '../../shared/occasions.js';
import { renderField } from '../../shared/parts.js';
import { choicesOf, hidePart, isListedPart, partsOf } from './parts.js';

export { choicesOf };

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const two = (number) => String(number).padStart(2, '0');

const renderName = (state) => renderField({ id: 'brief-name', label: 'Your first name', value: choicesOf(state).name, attributes: 'data-action="brief-name" maxlength="40"', hasMic: false });

function renderDays(state) {
  const { birthday } = choicesOf(state);
  const days = ticksOf(choicesOf(state), navigator.language);
  const [month, day] = birthday.split('-');
  const select = (part, label, list, chosen) => `<select id="birthday-${part}" data-action="birthday" aria-label="${label}"><option value="">${label}</option>${list.map(([value, name]) => `<option value="${value}" ${value === chosen ? 'selected' : ''}>${name}</option>`).join('')}</select>`;
  return `
    <div class="check-row">${OCCASIONS.map(([id, label]) => `<label><input type="checkbox" id="day-${id}" data-action="celebrate" data-id="${id}" ${days.includes(id) ? 'checked' : ''} /> ${escapeHtml(label)}</label>`).join('')}</div>
    <div class="check-row"><span>Your birthday</span>${select('day', 'Day', Array.from({ length: 31 }, (_, n) => [two(n + 1), n + 1]), day)}${select('month', 'Month', MONTHS.map((name, n) => [two(n + 1), name]), month)}</div>`;
}

function renderPartChoices(state) {
  const shown = state.visibleSectionIds.includes('today');
  const canToggle = state.isServerMode && state.canCustomizeLayout;
  const isLast = shown && state.visibleSectionIds.length === 1;
  return `${canToggle ? `<div class="brief-shown">
      <div class="setting-text"><b id="label-module-today">Show the Brief</b><span class="setting-note">Takes the Brief out of the menu, or puts it back.</span></div>
      <button type="button" class="switch" id="module-today" role="switch" aria-labelledby="label-module-today"
        aria-checked="${shown}" data-action="toggle-section" data-id="today" ${isLast ? 'disabled' : ''}><i></i></button>
    </div>` : ''}
    <div class="switch-list">${partsOf(state).filter(({ id }) => isListedPart(state, id)).map(({ id, name, isHidden }) =>
      `<label><input type="checkbox" class="switch" role="switch" id="brief-part-${id}" data-action="show-part" data-id="${id}" ${isHidden ? '' : 'checked'} /> ${escapeHtml(name)}</label>`).join('')}</div>`;
}

export const briefControls = { briefParts: renderPartChoices, briefName: renderName, briefDays: renderDays };

export const briefChanges = {
  'show-part': ({ store, el }) => void store.chooseForBrief({ parts: hidePart(store.getState(), el.dataset.id, !el.checked) }),
  'brief-name': ({ store, el }) => store.chooseForBrief({ name: el.value }),
  celebrate({ store, el }) {
    const choices = choicesOf(store.getState());
    const change = (list) => [...list.filter((id) => id !== el.dataset.id), ...(el.checked ? [el.dataset.id] : [])];
    void store.chooseForBrief({ days: change(ticksOf(choices, navigator.language)), ownDays: change(choices.ownDays || []) });
  },
  /** It counts when both are chosen. Taking one away takes the birthday away. */
  birthday({ store }) {
    const [day, month] = ['day', 'month'].map((part) => /** @type {HTMLSelectElement} */ (document.getElementById(`birthday-${part}`)).value);
    const birthday = day && month ? `${month}-${day}` : '';
    if (birthday !== choicesOf(store.getState()).birthday) void store.chooseForBrief({ birthday });
  },
};
