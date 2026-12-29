import { isInside } from '../../frame/actions.js';
import { focusSetting } from '../../frame/focus.js';
import { sectionsInOrderOf } from '../../shared/moduleOrder.js';
import { sameValue } from '../../shared/text.js';
import { isNarrow } from '../../shared/widths.js';
import { modulesOf } from './customControls.js';
import { settingOf } from './table.js';

/** Changes one module: on the server when it knows them, else in the layout of this page. */
function changeModules(store, change) {
  const state = store.getState();
  const before = modulesOf(state);
  const after = change(before.map((module) => ({ ...module })));
  const { visibleSectionIds: visible, chosen } = state;
  if (!chosen) {
    const order = after.filter(({ on }) => on).map(({ section }) => section);
    const others = visible.filter((id) => !before.some(({ section }) => section === id));
    return store.setLayoutSections([...others.filter((id) => id === 'today'), ...order, ...others.filter((id) => id !== 'today')], 'Changed the menu');
  }
  const isSwitched = ({ id, on }) => before.find((module) => module.id === id).on !== on;
  // Only what was switched here changes. What an agent left out of the page stays on behind it.
  const shown = after.map(({ section, wasOn, ...module }) => ({ ...module, on: isSwitched(module) ? module.on : wasOn }));
  // What the page does not show yet keeps its place at the end.
  const modules = [...shown, ...chosen.modules.filter(({ id }) => !shown.some((module) => module.id === id))];
  if (!sameValue(modules, chosen.modules)) void store.setModules(modules);
  const back = after.filter((module) => isSwitched(module) && module.on && module.section && !visible.includes(module.section)).map(({ section }) => section);
  if (back.length) store.setLayoutSections(sectionsInOrderOf([...visible, ...back], modules), 'Showed a place again');
  return undefined;
}

/** The Brief and Saved are part of the layout alone. */
function toggleSection({ store, id }) {
  const { visibleSectionIds: visible } = store.getState();
  const next = visible.includes(id) ? visible.filter((section) => section !== id) : id === 'today' ? [id, ...visible] : [...visible, id];
  store.setLayoutSections(next, 'Changed the menu');
}

export const settingsActions = {
  'open-ai-daily': ({ hooks }) => hooks.openAi?.('daily'),
  'open-ai': ({ hooks }) => hooks.openAi?.(),
  'open-sources': ({ hooks }) => hooks.openSources?.(),
  'open-browser': ({ hooks }) => hooks.openBrowser?.(),
  'open-mail': ({ hooks }) => hooks.openMail?.(),
  'open-people': ({ hooks, id }) => hooks.openPeople?.(id),
  'connect-account': ({ hooks }) => hooks.openMail?.('account'),
  'connect-mail': ({ hooks }) => hooks.openMail?.('mail'),
  'connect-calendar': ({ hooks }) => hooks.openMail?.('calendar'),
  'open-phone': ({ hooks }) => hooks.openPhone?.(),
  'open-x': ({ hooks }) => hooks.openX?.(),

  'settings-theme': ({ store, id }) => store.setTheme(id, { recordUndo: true }),
  'settings-index': ({ store }) => store.showSettingsIndex(),
  'open-section': ({ store, id }) => store.openSetting(id, { isQuiet: true }),
  'open-setting'(context) {
    const { store, id } = context;
    if (isNarrow() && store.getState().panel?.isOpen) store.togglePanel(false);
    if (id === 'ai.pause') {
      store.openSetting('ai.use');
      focusSetting(store.getState().settings.target || 'ai.use');
      context.hooks?.openAi?.('pause');
      return;
    }
    store.openSetting(id);
    focusSetting(store.getState().settings.target || id);
    // A choice that is inside a window.
    settingOf(id)?.opens?.(context);
  },
  /** The row in Glance about what is learnt. Both are remembered in the profile. Nothing is sent anywhere. */
  async 'close-learning-row'({ store }) {
    await store.setAi('learning/row', { closed: true });
    document.getElementById('panel-body')?.focus({ preventScroll: true });
  },
  'answer-learning-row'(context) {
    void context.store.setAi('learning/row', { asked: true });
    settingsActions['open-setting'](context);
  },
  'run-setting': (context) => settingOf(context.id).control.run(context),
  'switch-setting': (context) => settingOf(context.id).control.set(context, !settingOf(context.id).control.value(context.store.getState())),
  'clear-settings-search'({ store }) {
    store.setSettingsQuery('');
    document.getElementById('settings-search')?.focus();
  },
  'toggle-module': ({ store, id }) => changeModules(store, (modules) => modules.map((module) => (module.id === id ? { ...module, on: !module.on } : module))),
  'toggle-section': toggleSection,
  'move-module': ({ store, id, el }) =>
    changeModules(store, (modules) => {
      const at = modules.findIndex((module) => module.id === id);
      const to = at + Number(el.dataset.delta);
      [modules[at], modules[to]] = [modules[to], modules[at]];
      return modules;
    }),
  'toggle-widget': ({ store, id }) => (store.getState().panel.order.includes(id) ? store.removeWidget(id) : store.addWidget(id)),
  'remove-private-rule': ({ store, id }) => void store.removePrivateRule(id),
  'always-private': ({ store, id }) => void store.setPrivate(id, true, 'sender'),
  'unmark-private': ({ store, id }) => void store.setPrivate(id, false),

  'close-customization': ({ store, el, event }) => isInside(el, event) || store.toggleCustomization(false),
  'toggle-customization-advanced'({ store, event }) {
    event.preventDefault();
    store.toggleCustomizationAdvanced();
  },
  'trigger-import': ({ files }) => files.snapshot.click(),
  'trigger-config-file': ({ store, files }) => store.getState().canCustomizeLayout && files.layout.click(),
  'load-config-example': ({ store }) => store.loadCustomizationExample(),
  'clear-customization-review': ({ store }) => store.clearCustomizationReview(),
  'apply-customization': ({ store }) => store.applyCustomization(),
  'undo-customization': ({ store }) => store.undoCustomization(),
  'reset-customization': ({ store }) => store.resetCustomization(),
  'record-shortcut': ({ store, id }) => store.startShortcutRecording(id),
  'cancel-shortcut-recording': ({ store }) => store.cancelShortcutRecording(),
  'swap-shortcut': ({ store }) => store.swapShortcuts(),
  'reset-shortcut': ({ store, id }) => store.resetShortcut(id),
  'reset-all-shortcuts': ({ store }) => store.resetAllShortcuts(),
  'undo-shortcuts': ({ store }) => store.undoShortcutsReset(),
  'reset-demo'({ store }) {
    if (store.getState().isReadOnly) return;
    if (window.confirm('Reset the demo and discard all local notes and changes?')) void store.resetDemo();
  },
};

export const settingsForms = {
  'usage-limit': ({ store, form }) => void store.setMonthlySpendingLimit(limitOf(form.elements.monthly)),
  'customization-form': ({ store, form }) => store.reviewCustomization(form.querySelector('[name="configJson"]')?.value || ''),
};

/** An empty limit is no limit. */
const limitOf = (input) => (input.value === '' ? 0 : input.valueAsNumber);

export const settingsChanges = {
  'usage-monthly-change': ({ store, el }) => el.reportValidity() && void store.setMonthlySpendingLimit(limitOf(el)),
  'intelligence-choice': async ({ store, el }) => {
    await store.saveIntelligenceChoice(el.dataset.id, JSON.parse(el.value));
    const saved = [...el.options].find((option) => option.defaultSelected);
    if (saved) el.value = saved.value;
  },

  'change-setting': (context) => settingOf(context.el.dataset.id).control.set(context, context.el.value),
  'module-tab': ({ store, el }) => changeModules(store, (modules) => modules.map((module) => (module.id === el.dataset.id ? { ...module, ownTab: el.checked } : module))),
};
