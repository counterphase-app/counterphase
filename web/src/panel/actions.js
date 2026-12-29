import { usesDesign } from '../design/production.js';
import { designGlanceWidgets } from '../design/glance.js';
import { openAskHere } from '../places/ask/actions.js';
import { openItem, openReaderItem } from '../places/ask/screen.js';
import { askAttention } from '../places/ask/views.js';
import { openMenu } from '../shared/menu.js';
import { startPouring } from './bonsai/picture.js';
import { cityOfZone, matchTimeZones } from './dayWidgets.js';
import { quickNoteActions } from './quickNotes.js';
import { panelSettingsActions } from './settings.js';
import { addEventOf } from '../places/calendar/actions.js';
import { readLanguagesOf, smartActionsOf } from '../places/mail/smartActions.js';

export const panelActions = {
  ...panelSettingsActions,
  ...quickNoteActions,
  'toggle-translation': ({ store }) => store.toggleTranslation(),
  /** A suggested action under the summary. Each opens something the person confirms; none acts by itself. */
  'smart-action'({ store, el, id }) {
    const state = store.getState();
    const item = state.selectedItem?.id === id ? state.selectedItem : state.items.find((one) => one.id === id);
    const chip = item && smartActionsOf(state, item).find(({ key }) => key === el.dataset.key);
    if (!chip) return;
    if (chip.key === 'translate') return void store.translateInPlace(item.id, readLanguagesOf(state)[0]);
    addEventOf(store, item, chip.plan);
  },
  'smart-dismiss'({ store, el, id }) {
    const all = store.getState().server?.mail?.settings?.dismissedActions || {};
    const { [id]: mine = [], ...others } = all;
    void store.setMailSetting({ dismissedActions: { ...others, [id]: [...new Set([...mine, el.dataset.key])] } });
  },
  'choose-tree': ({ store, id }) => void store.chooseForBrief({ tree: id }).then(() => store.addWidget('bonsai')),
  'water-tree'({ store }) {
    if (startPouring(store.getState())) void store.waterTree({ isStill: window.matchMedia('(prefers-reduced-motion: reduce)').matches });
  },
  'toggle-panel'({ store, el, isNarrow }) {
    const state = store.getState();
    if (!isNarrow() || !usesDesign(state) || state.panel.isOpen || !el.closest('[data-part="tabs"]')) {
      return store.togglePanel();
    }
    const entries = [];
    if (designGlanceWidgets(state)) entries.push({ label: 'Glance', icon: 'panel', act: () => store.openPanel('glance') });
    if (openItem(state)) entries.push({ label: 'Context', icon: 'summary', act: () => store.openPanel('summary') });
    if (state.server.ask) entries.push({ label: 'Ask', icon: 'ask', note: askAttention(state), act: () => openAskHere(store) });
    if (entries.length) openMenu(el, entries, 'Side panel');
  },
  'hide-side-panel': ({ store, root }) => {
    store.hideSidePanel(true);
    requestAnimationFrame(() => root.querySelector('[data-action="show-side-panel"]')?.focus({ preventScroll: true }));
  },
  'show-side-panel': ({ store, root }) => {
    store.hideSidePanel(false);
    requestAnimationFrame(() => root.querySelector('[data-action="hide-side-panel"]')?.focus({ preventScroll: true }));
  },
  'open-panel': ({ store, el }) => {
    if (el.dataset.tab === 'summary') openReaderItem(store);
    store.openPanel(el.dataset.tab, { rememberChoice: true });
  },
  'reset-glance'({ store, root }) {
    if (!window.confirm('Clear Glance widgets in this browser? Your widget data and shared layout will be kept.')) return;
    store.resetGlance();
    root.querySelector('.add-widget')?.focus();
  },
  'edit-glance': ({ store }) => store.editGlance(),
  'fold-widget': ({ store, id }) => store.foldWidget(id),
  'hide-widget': ({ store, id }) => store.removeWidget(id),
  'widget-inline-open'({ store, id }) {
    store.openWidgetInline(id);
    requestAnimationFrame(() => {
      if (id === 'clocks') document.getElementById('glance-clock-input')?.focus();
      else if (id === 'countdowns') document.querySelector('[data-widget="countdowns"] input[name="name"]')?.focus();
    });
  },
  'widget-inline-close': ({ store }) => store.closeWidgetInline(),
  'widget-clock-pick'({ store, el }) {
    const zone = el.dataset.zone;
    if (!zone) return;
    void store.addToWidget('clocks', { name: cityOfZone(zone), zone });
    store.closeWidgetInline();
  },
  'open-note'({ store, id }) {
    store.setSection('note');
    store.selectItem(id, { openMobile: true });
  },
};

export const panelForms = {
  'translate-context': ({ store, form }) => void store.translateItem(form.elements.language.value),
  'quick-note-form'({ store, form }) {
    const field = form.querySelector('textarea');
    const body = field.value;
    if (!body.trim()) return;
    field.value = '';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    store.createNote({ title: '', body, isQuick: true });
  },
  'glance-clock-form'({ store }) {
    const state = store.getState();
    const existing = (state.server?.brief?.choices?.clocks || []).map(({ zone }) => zone);
    const matches = matchTimeZones(state.panel?.clockQuery, existing);
    if (!matches.length) return;
    const chosen = matches[Math.min(state.panel?.clockIndex || 0, matches.length - 1)];
    void store.addToWidget('clocks', { name: chosen.city, zone: chosen.zone });
    store.closeWidgetInline();
  },
  'glance-countdown-form'({ store, form }) {
    const name = String(form.elements.name?.value || '').trim();
    const day = String(form.elements.day?.value || '').trim();
    if (!name || !day) return;
    void store.addToWidget('countdowns', { name, day });
    store.closeWidgetInline();
  },
};

/** A widget can be dragged by its heading. With the keyboard the same is in its menu. */
export function dragWidgets(root, store) {
  let dragged = null;
  const target = (event) => event.target.closest?.('.widget');
  const clear = () => root.querySelectorAll('.widget.is-target').forEach((el) => el.classList.remove('is-target'));
  root.addEventListener('dragstart', (event) => {
    dragged = event.target.closest?.('.widget')?.dataset.widget || null;
    if (dragged) {
      if (!store.getState().panel.editing) {
        dragged = null;
        event.preventDefault();
        return;
      }
      event.dataTransfer.effectAllowed = 'move';
    }
  });
  root.addEventListener('dragover', (event) => {
    if (!dragged || !event.target.closest?.('.panel-body')) return;
    event.preventDefault();
    clear();
    target(event)?.classList.add('is-target');
  });
  root.addEventListener('drop', (event) => {
    if (!dragged || !event.target.closest?.('.panel-body')) return;
    event.preventDefault();
    const over = target(event)?.dataset.widget;
    if (over !== dragged) store.placeWidget(dragged, over);
  });
  root.addEventListener('dragend', () => {
    dragged = null;
    clear();
  });
}
