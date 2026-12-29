/**
 * Client state slice for outside task apps (Todoist and Apple Reminders; future providers share the same shape).
 */
import { isSafeExternalHref } from '../../shared/html.js';

const REFRESH_TTL_MS = 10 * 60_000;
const REPLY_PREFIX_RE = /^(?:re|fw|fwd|aw|wg|tr|rv)\s*:\s*/i;
const zoneHere = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return 'UTC';
  }
};

function cleanSubject(raw) {
  let text = String(raw || '').replace(/\s+/gu, ' ').trim();
  while (REPLY_PREFIX_RE.test(text)) text = text.replace(REPLY_PREFIX_RE, '').trim();
  text = text.replace(/^["'“”‘’\s]+|["'“”‘’\s]+$/gu, '').trim();
  return text.slice(0, 200);
}

/** Builds an editable preview draft from a Mail, Feed item, Event, or Reminder. Zero model calls. */
export function buildDraftFromItem(item) {
  if (!item) return { title: '', dueDay: '', projectId: '', note: '', items: [] };
  const title = cleanSubject(item.title || '');
  const parts = [];
  if (item.sourceLabel) parts.push(`From: ${item.sourceLabel}`);
  if (item.sourceUrl && isSafeExternalHref(item.sourceUrl)) parts.push(item.sourceUrl);
  else if (item.kind === 'mail') parts.push(`Counterphase mail: ${item.id}`);
  return {
    title,
    dueDay: '',
    projectId: '',
    note: parts.join('\n'),
    items: item.id ? [item.id] : [],
  };
}

export function buildDraftFromEntry(entry) {
  if (!entry) return { title: '', dueDay: '', projectId: '', note: '', items: [] };
  const title = cleanSubject(entry.title || '');
  const parts = [];
  if (entry.place) parts.push(entry.place);
  if (entry.source?.url && isSafeExternalHref(entry.source.url)) parts.push(entry.source.url);
  if (entry.source?.note) parts.push(String(entry.source.note).slice(0, 300));
  const items = Array.isArray(entry.source?.items) ? entry.source.items : [];
  return {
    title,
    dueDay: '',
    projectId: '',
    note: parts.join('\n'),
    items,
  };
}

export function taskAppsSlice(core) {
  const { state, own, isServer } = core;
  Object.assign(state, {
    taskApps: {
      tasks: [],
      proposals: [],
      /** Where a new reminder goes, as the server decided it. */
      newIn: null,
      todoist: {
        connected: false,
        firstName: '',
        private: false,
        lastRefreshAt: null,
        projects: [],
        error: '',
        openUrl: 'https://app.todoist.com/app/today',
      },
      appleReminders: {
        platform: '',
        supported: false,
        available: false,
        connected: false,
        state: 'unsupported',
        private: false,
        lastRefreshAt: null,
        lists: [],
        error: '',
        note: 'Apple Reminders is only available on macOS.',
      },
      busy: false,
      appleBusy: false,
      testStatus: '',
      testError: '',
      connectError: '',
      addDialog: null,
    },
  });

  let lastClientRefreshAt = 0;

  const set = (patch) => {
    state.taskApps = { ...state.taskApps, ...patch };
    core.notify();
  };

  function applyTaskApps(data) {
    if (!data) return;
    const tasks = Array.isArray(data.tasks) ? data.tasks : [];
    state.taskApps = {
      ...state.taskApps,
      tasks,
      proposals: Array.isArray(data.proposals) ? data.proposals : [],
      newIn: data.newIn || null,
      todoist: {
        ...state.taskApps.todoist,
        ...(data.todoist || {}),
      },
      appleReminders: {
        ...state.taskApps.appleReminders,
        ...(data.appleReminders || {}),
      },
    };
  }

  Object.assign(core, { applyTaskApps });

  const anyConnected = () => Boolean(
    state.taskApps.todoist?.connected
    || (state.taskApps.appleReminders?.available && state.taskApps.appleReminders?.connected),
  );

  return {
    clearTaskAppMessages() {
      if (!state.taskApps.testStatus && !state.taskApps.testError && !state.taskApps.connectError) return;
      set({ testStatus: '', testError: '', connectError: '' });
    },

    async testTodoist(token) {
      if (!isServer || core.guardReadOnly?.()) return null;
      set({ busy: true, testStatus: '', testError: '', connectError: '' });
      try {
        const res = await own.activeAdapter.callFeature('/api/task-apps/todoist/test', { ...(token ? { token } : {}) });
        const label = res.firstName ? `Token works for ${res.firstName}.` : 'Token works.';
        set({ busy: false, testStatus: label, testError: '' });
        return res;
      } catch (err) {
        set({ busy: false, testStatus: '', testError: err?.message || 'Could not check that Todoist token.' });
        return null;
      }
    },

    async connectTodoist(token, { isPrivate = false } = {}) {
      if (!isServer || core.guardReadOnly?.()) return false;
      set({ busy: true, connectError: '', testError: '', testStatus: '' });
      try {
        const res = await own.activeAdapter.callFeature('/api/task-apps/todoist/connect', {
          token,
          private: Boolean(isPrivate),
          zone: zoneHere(),
        });
        lastClientRefreshAt = Date.now();
        set({
          busy: false,
          connectError: '',
          testStatus: res.firstName ? `Connected as ${res.firstName}.` : 'Connected to Todoist.',
        });
        await core.actions.syncServer();
        if (!state.start?.isOpen) {
          core.setToast(res.firstName ? `Connected Todoist as ${res.firstName}.` : 'Connected Todoist.', false);
        }
        return true;
      } catch (err) {
        set({ busy: false, connectError: err?.message || 'Could not connect to Todoist.' });
        return false;
      }
    },

    async disconnectTodoist({ fromBackups = false } = {}) {
      if (!isServer || core.guardReadOnly?.()) return false;
      set({ busy: true, connectError: '', testStatus: '', testError: '' });
      try {
        await own.activeAdapter.callFeature('/api/task-apps/todoist/disconnect', { fromBackups });
        lastClientRefreshAt = 0;
        set({
          busy: false,
          tasks: state.taskApps.tasks.filter((one) => one.provider !== 'todoist'),
          addDialog: null,
          todoist: {
            ...state.taskApps.todoist,
            connected: false,
            firstName: '',
            private: false,
            lastRefreshAt: null,
            projects: [],
            error: '',
          },
        });
        await core.actions.syncServer();
        if (!state.start?.isOpen) {
          core.setToast('Disconnected Todoist and removed its cached tasks.', false);
        }
        return true;
      } catch (err) {
        set({ busy: false, connectError: err?.message || 'Could not disconnect Todoist.' });
        return false;
      }
    },

    async setTodoistPrivate(isPrivate) {
      if (!isServer || core.guardReadOnly?.()) return false;
      try {
        await own.activeAdapter.callFeature('/api/task-apps/settings', { provider: 'todoist', private: Boolean(isPrivate) });
        await core.actions.syncServer();
        core.setToast(isPrivate ? 'Todoist kept out of AI and agents.' : 'Todoist shared with your agent.', false);
        return true;
      } catch (err) {
        core.setToast(err?.message || 'Could not update Todoist privacy.', false);
        return false;
      }
    },

    async connectAppleReminders({ isPrivate } = {}) {
      if (!isServer || core.guardReadOnly?.() || state.taskApps.appleBusy) return false;
      set({
        appleBusy: true,
        appleReminders: {
          ...state.taskApps.appleReminders,
          state: 'waiting',
          error: '',
          note: 'Waiting for macOS Reminders permission… Allow Counterphase Reminders in the system prompt.',
        },
      });
      try {
        const res = await own.activeAdapter.callFeature('/api/task-apps/apple-reminders/connect', {
          ...(typeof isPrivate === 'boolean' ? { private: isPrivate } : {}),
          zone: zoneHere(),
        });
        lastClientRefreshAt = Date.now();
        set({ appleBusy: false });
        await core.actions.syncServer();
        if (res?.connected && !state.start?.isOpen) {
          core.setToast('Connected Apple Reminders.', false);
        }
        return Boolean(res?.connected);
      } catch (err) {
        set({
          appleBusy: false,
          appleReminders: {
            ...state.taskApps.appleReminders,
            state: state.taskApps.appleReminders.connected ? 'connected' : 'not-asked',
            error: err?.message || 'Could not connect to Apple Reminders.',
          },
        });
        await core.actions.syncServer();
        return false;
      }
    },

    async disconnectAppleReminders({ fromBackups = false } = {}) {
      if (!isServer || core.guardReadOnly?.() || state.taskApps.appleBusy) return false;
      set({ appleBusy: true });
      try {
        await own.activeAdapter.callFeature('/api/task-apps/apple-reminders/disconnect', { fromBackups });
        lastClientRefreshAt = 0;
        set({
          appleBusy: false,
          tasks: state.taskApps.tasks.filter((one) => one.provider !== 'apple-reminders'),
          addDialog: null,
          appleReminders: {
            ...state.taskApps.appleReminders,
            connected: false,
            state: 'not-asked',
            private: false,
            lastRefreshAt: null,
            lists: [],
            error: '',
          },
        });
        await core.actions.syncServer();
        if (!state.start?.isOpen) {
          core.setToast('Disconnected Apple Reminders and removed its cached tasks.', false);
        }
        return true;
      } catch (err) {
        set({
          appleBusy: false,
          appleReminders: {
            ...state.taskApps.appleReminders,
            error: err?.message || 'Could not disconnect Apple Reminders.',
          },
        });
        return false;
      }
    },

    async setAppleRemindersPrivate(isPrivate) {
      if (!isServer || core.guardReadOnly?.()) return false;
      try {
        await own.activeAdapter.callFeature('/api/task-apps/settings', { provider: 'apple-reminders', private: Boolean(isPrivate) });
        await core.actions.syncServer();
        core.setToast(isPrivate ? 'Apple Reminders kept out of AI and agents.' : 'Apple Reminders shared with your agent.', false);
        return true;
      } catch (err) {
        core.setToast(err?.message || 'Could not update Apple Reminders privacy.', false);
        return false;
      }
    },

    async refreshTaskApps({ force = false, provider = '' } = {}) {
      if (!isServer || !anyConnected()) return false;
      const now = Date.now();
      const last = Math.max(
        lastClientRefreshAt,
        state.taskApps.todoist?.lastRefreshAt || 0,
        state.taskApps.appleReminders?.lastRefreshAt || 0,
      );
      if (!force && last && now - last < REFRESH_TTL_MS) return false;
      lastClientRefreshAt = now;
      try {
        await own.activeAdapter.callFeature('/api/task-apps/refresh', {
          force: Boolean(force),
          ...(provider ? { provider } : {}),
          zone: zoneHere(),
        });
        await core.actions.syncServer();
        return true;
      } catch {
        return false;
      }
    },

    /** Removes the row at once; restores it with a plain message if the provider refuses. Never retries. */
    async completeTaskAppTask(id) {
      if (!isServer) return false;
      return core.actions.reminderDone(id);
    },

    openTaskAddPreview(draft = {}) {
      if (!isServer || core.guardReadOnly?.()) return;
      const todoistOn = Boolean(state.taskApps.todoist?.connected);
      const appleOn = Boolean(state.taskApps.appleReminders?.available && state.taskApps.appleReminders?.connected);
      if (!todoistOn && !appleOn) {
        core.actions.openSetting('integrations.taskApps');
        return;
      }
      // What the person chose for new reminders comes first.
      const chosen = state.taskApps.newIn;
      const wanted = draft.provider || chosen?.provider;
      const provider = wanted === 'apple-reminders' && appleOn
        ? 'apple-reminders'
        : wanted === 'todoist' && todoistOn
          ? 'todoist'
          : todoistOn
            ? 'todoist'
            : 'apple-reminders';
      set({
        addDialog: {
          provider,
          title: draft.title || '',
          dueDay: draft.dueDay || '',
          projectId: draft.projectId || (chosen?.provider === provider ? chosen.listId || '' : ''),
          note: draft.note || '',
          items: Array.isArray(draft.items) ? draft.items : [],
          proposalId: draft.proposalId || '',
          busy: false,
          error: '',
          uncertain: false,
        },
      });
    },

    setTaskAddProvider(provider) {
      const dialog = state.taskApps.addDialog;
      if (!dialog || !['todoist', 'apple-reminders'].includes(provider)) return;
      set({ addDialog: { ...dialog, provider, projectId: '', error: '' } });
    },

    openTaskAddPreviewForItem(item, provider) {
      this.openTaskAddPreview({ ...buildDraftFromItem(item), ...(provider ? { provider } : {}) });
    },

    openTaskAddPreviewForEntry(entry, provider) {
      this.openTaskAddPreview({ ...buildDraftFromEntry(entry), ...(provider ? { provider } : {}) });
    },

    closeTaskAddPreview() {
      if (!state.taskApps.addDialog) return;
      set({ addDialog: null });
    },

    /** Sends the create request ONCE on the person's explicit confirm; never retries. */
    async confirmTaskAdd({ provider, title, dueDay = '', projectId = '', note = '' }) {
      if (!isServer || core.guardReadOnly?.()) return false;
      const dialog = state.taskApps.addDialog;
      if (!dialog || dialog.busy) return false;
      const targetProvider = provider || dialog.provider || 'todoist';
      const targetLabel = targetProvider === 'apple-reminders' ? 'Apple Reminders' : 'Todoist';
      const cleanTitle = String(title || '').trim();
      if (!cleanTitle) {
        set({ addDialog: { ...dialog, error: 'Give the task a title before adding it.' } });
        return false;
      }
      set({ addDialog: { ...dialog, provider: targetProvider, title: cleanTitle, dueDay, projectId, note, busy: true, error: '', uncertain: false } });
      try {
        await own.activeAdapter.callFeature('/api/task-apps/create', {
          provider: targetProvider,
          title: cleanTitle,
          ...(dueDay ? { dueDay } : {}),
          ...(projectId ? { projectId } : {}),
          ...(note ? { note } : {}),
          ...(dialog.items?.length ? { items: dialog.items } : {}),
          ...(dialog.proposalId ? { proposalId: dialog.proposalId } : {}),
          zone: zoneHere(),
        });
        set({ addDialog: null });
        await core.actions.syncServer();
        core.setToast(`Added “${cleanTitle}” to ${targetLabel}.`, false);
        return true;
      } catch (err) {
        const uncertain = err?.code === 'uncertain' || /may have been added/i.test(err?.message || '');
        set({
          addDialog: {
            ...state.taskApps.addDialog,
            busy: false,
            uncertain,
            error: err?.message || `Could not add that task to ${targetLabel}.`,
          },
        });
        return false;
      }
    },

    takeTaskProposal(id) {
      const proposal = (state.taskApps.proposals || []).find((p) => p.id === id);
      if (!proposal) return;
      const todoistOn = Boolean(state.taskApps.todoist?.connected);
      const appleOn = Boolean(state.taskApps.appleReminders?.available && state.taskApps.appleReminders?.connected);
      const chosen = state.taskApps.newIn?.provider;
      const provider = chosen === 'apple-reminders' && appleOn ? chosen : todoistOn ? 'todoist' : appleOn ? 'apple-reminders' : 'todoist';
      const list = provider === 'apple-reminders'
        ? (state.taskApps.appleReminders?.lists || [])
        : (state.taskApps.todoist?.projects || []);
      const matchProject = proposal.project
        ? list.find((p) => p.name.toLowerCase() === proposal.project.toLowerCase())
        : null;
      this.openTaskAddPreview({
        provider,
        title: proposal.title,
        dueDay: proposal.dueDay || '',
        projectId: matchProject?.id || '',
        note: proposal.note || '',
        proposalId: proposal.id,
      });
    },

    async dropTaskProposal(id) {
      if (!isServer || core.guardReadOnly?.()) return;
      try {
        await own.activeAdapter.callFeature('/api/task-apps/propose/answer', { id, isWanted: false });
        await core.actions.syncServer();
      } catch (err) {
        core.setToast(err?.message || 'Could not dismiss that task proposal.', false);
      }
    },
  };
}
