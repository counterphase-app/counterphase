/**
 * Click actions, change handlers, and form handlers for outside task apps.
 */
import { askRemoval } from '../settings/removeDialog.js';
import { isInside } from '../../frame/actions.js';
import { focusSetting } from '../../frame/focus.js';
import { entriesOf } from '../calendar/entries.js';

function disconnect(store, provider, label, work) {
  const items = (store.getState().taskApps?.tasks || []).filter((one) => one.provider === provider).length;
  void askRemoval({ label, type: provider, count: { items }, hasOwn: false }, async ({ fromBackups }) => {
    if (!await work(fromBackups)) throw new Error(`${label} could not be removed. Try again.`);
  });
}

export const taskAppsActions = {
  'open-task-apps-settings'({ store }) {
    store.openSetting('integrations.taskApps');
    focusSetting('integrations.taskApps');
  },
  'todoist-test'({ store, root }) {
    const input = root.querySelector('#todoist-token-input');
    const token = input?.value?.trim() || '';
    void store.testTodoist(token);
  },
  'todoist-refresh'({ store }) {
    void store.refreshTaskApps({ force: true, provider: 'todoist' });
  },
  'todoist-disconnect'({ store }) {
    disconnect(store, 'todoist', 'Todoist', (fromBackups) => store.disconnectTodoist({ fromBackups }));
  },
  'todoist-private'({ store }) {
    void store.setTodoistPrivate(!store.getState().taskApps?.todoist?.private);
  },
  'apple-reminders-connect'({ store }) {
    void store.connectAppleReminders();
  },
  'apple-reminders-refresh'({ store }) {
    void store.refreshTaskApps({ force: true, provider: 'apple-reminders' });
  },
  'apple-reminders-disconnect'({ store }) {
    disconnect(store, 'apple-reminders', 'Apple Reminders', (fromBackups) => store.disconnectAppleReminders({ fromBackups }));
  },
  'apple-reminders-private'({ store }) {
    void store.setAppleRemindersPrivate(!store.getState().taskApps?.appleReminders?.private);
  },
  'complete-task-app'({ store, id }) {
    void store.completeTaskAppTask(id);
  },
  'open-task-add'({ store, el, id }) {
    const state = store.getState();
    const kind = el?.dataset?.kind || '';
    if (kind === 'event' || kind === 'reminder') {
      const entry = entriesOf(state).find((one) => one.id === id);
      if (entry) return store.openTaskAddPreviewForEntry(entry);
    }
    const item = state.items.find((one) => one.id === id) || state.selectedItem;
    if (item) return store.openTaskAddPreviewForItem(item);
    return store.openTaskAddPreview({});
  },
  'close-task-add'({ store, el, event }) {
    if (el?.matches?.('.modal-backdrop') && isInside(el, event)) return;
    store.closeTaskAddPreview();
  },
  'task-proposal-take'({ store, id }) {
    store.takeTaskProposal(id);
  },
  'task-proposal-drop'({ store, id }) {
    void store.dropTaskProposal(id);
  },
};

export const taskAppsChanges = {
  'task-add-provider': ({ store, el }) => store.setTaskAddProvider(el.value),
};

export const taskAppsForms = {
  'todoist-connect-form': async ({ store, form }) => {
    const input = form.elements.token;
    const token = input?.value?.trim() || '';
    if (!token) return;
    const ok = await store.connectTodoist(token);
    if (ok && input) input.value = '';
  },
  'task-add-form': ({ store, form }) => {
    void store.confirmTaskAdd({
      provider: form.elements.provider?.value || '',
      title: form.elements.title?.value || '',
      dueDay: form.elements.dueDay?.value || '',
      projectId: form.elements.projectId?.value || '',
      note: form.elements.note?.value || '',
    });
  },
};
