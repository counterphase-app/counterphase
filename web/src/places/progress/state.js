/** Client state slice for Projects (agent progress). */
import { DONE_LOOKS_LIKE_LABEL, NOT_THE_GOAL_TITLE } from '../../shared/doneLooksLike.js';
import { PROGRESS_COPY, refreshStatusPrompt, startStatusPrompt } from './copy.js';
import { ago } from './model.js';

export const isNotStartedProject = (project) => Boolean(project && !project.updated && project.issue?.kind === 'missing');

export function progressSlice(core) {
  const { state, own } = core;

  state.progress = {
    view: 'rows', // 'rows' | 'board'
    openIds: /** @type {string[]} */ ([]),
    showHelp: false,
    showFolders: false,
    busy: false,
    error: /** @type {string | null} */ (null),
    expandedLists: /** @type {Record<string, boolean>} */ ({}),
    recentAddedIds: /** @type {string[]} */ ([]),
    goalEditor: /** @type {{ id: string, mode: 'edit' | 'flag', busy?: boolean, error?: string } | null} */ (null),
    chooser: {
      isOpen: false,
      isLoading: false,
      isAdding: false,
      folders: /** @type {{ name: string, path: string, hasStatus: boolean, isAdded?: boolean }[]} */ ([]),
      error: '',
    },
  };

  function applyProgressData(data) {
    if (!data || typeof data !== 'object') return;
    state.server = { ...state.server, progress: data };
  }

  core.applyProgress = applyProgressData;

  async function callProgress(path, body) {
    if (typeof own.activeAdapter.callFeature !== 'function') return null;
    state.progress = { ...state.progress, busy: true, error: null };
    core.notify();
    try {
      const result = await own.activeAdapter.callFeature(path, body);
      if (result && Array.isArray(result.projects)) {
        const { ok: _ok, id: _id, ...snap } = result;
        applyProgressData({ ...(state.server?.progress || {}), ...snap });
      } else if (result && typeof result.shareWithAgent === 'boolean') {
        applyProgressData({ ...(state.server?.progress || {}), shareWithAgent: result.shareWithAgent });
      }
      state.progress = { ...state.progress, busy: false, error: null };
      core.notify();
      return result;
    } catch (err) {
      const message = err?.message || 'Could not update Projects.';
      state.progress = { ...state.progress, busy: false, error: message };
      core.notify();
      return null;
    }
  }

  return {
    setProgressView(view) {
      if (!['rows', 'board'].includes(view)) return;
      state.progress = { ...state.progress, view };
      core.notify();
    },

    toggleProgressProject(id) {
      if (!id) return;
      const open = new Set(state.progress.openIds);
      if (open.has(id)) open.delete(id);
      else open.add(id);
      state.progress = { ...state.progress, openIds: [...open] };
      core.notify();
    },

    toggleProgressHelp(next) {
      const showHelp = typeof next === 'boolean' ? next : !state.progress.showHelp;
      state.progress = { ...state.progress, showHelp };
      core.notify();
    },

    toggleProgressFolders(next) {
      const showFolders = typeof next === 'boolean' ? next : !state.progress.showFolders;
      state.progress = { ...state.progress, showFolders };
      core.notify();
    },

    toggleProgressList(listId) {
      if (!listId) return;
      const expandedLists = { ...state.progress.expandedLists, [listId]: !state.progress.expandedLists[listId] };
      state.progress = { ...state.progress, expandedLists };
      core.notify();
    },

    async addProgressFolder(folder) {
      const trimmed = String(folder || '').trim();
      if (!trimmed) {
        state.progress = { ...state.progress, error: 'Enter a full folder path.' };
        core.notify();
        return null;
      }
      const res = await callProgress('/api/progress/add', { folder: trimmed });
      if (res?.ok) {
        const addedProject = res.projects?.find((p) => p.id === res.id);
        const nextOpen = res.id && addedProject && !isNotStartedProject(addedProject) && !state.progress.openIds.includes(res.id)
          ? [...state.progress.openIds, res.id]
          : state.progress.openIds;
        const nextRecent = res.id && !state.progress.recentAddedIds.includes(res.id)
          ? [...state.progress.recentAddedIds, res.id]
          : state.progress.recentAddedIds;
        state.progress = { ...state.progress, openIds: nextOpen, recentAddedIds: nextRecent };
        core.setToast('Added project folder.', false);
        core.notify();
      }
      return res;
    },

    async removeProgressFolder(id) {
      const res = await callProgress('/api/progress/remove', { id });
      if (res?.ok) {
        state.progress = {
          ...state.progress,
          openIds: state.progress.openIds.filter((x) => x !== id),
          recentAddedIds: state.progress.recentAddedIds.filter((x) => x !== id),
        };
        core.setToast('Removed project folder.', false);
        core.notify();
      }
      return res;
    },

    async setProgressShare(enabled) {
      const res = await callProgress('/api/progress/share', { enabled: Boolean(enabled) });
      if (res?.ok) {
        core.setToast(enabled ? 'Your agent can now read Projects.' : 'Projects are private from your agent.', false);
        core.notify();
      }
      return res;
    },

    async refreshProgress() {
      if (typeof own.activeAdapter.callFeature !== 'function') return null;
      try {
        const result = await own.activeAdapter.callFeature('/api/progress/list');
        if (result?.ok) {
          const { ok: _ok, ...snap } = result;
          applyProgressData(snap);
          core.notify();
        }
        return result;
      } catch {
        return null;
      }
    },

    async openProjectChooser() {
      if (typeof own.activeAdapter.callFeature !== 'function') return null;
      state.progress = {
        ...state.progress,
        chooser: { isOpen: true, isLoading: true, isAdding: false, folders: [], error: '' },
      };
      core.notify();
      try {
        const result = await own.activeAdapter.callFeature('/api/progress/discover');
        if (!state.progress.chooser.isOpen) return result;
        state.progress = {
          ...state.progress,
          chooser: {
            isOpen: true,
            isLoading: false,
            isAdding: false,
            folders: Array.isArray(result?.folders) ? result.folders : [],
            error: '',
          },
        };
        core.notify();
        return result;
      } catch (err) {
        if (!state.progress.chooser.isOpen) return null;
        state.progress = {
          ...state.progress,
          chooser: {
            ...state.progress.chooser,
            isLoading: false,
            error: err?.message || 'Could not check for project folders on this computer.',
          },
        };
        core.notify();
        return null;
      }
    },

    closeProjectChooser() {
      if (!state.progress.chooser.isOpen) return;
      state.progress = {
        ...state.progress,
        chooser: { isOpen: false, isLoading: false, isAdding: false, folders: [], error: '' },
      };
      core.notify();
    },

    async addSelectedProjectFolders(paths) {
      const picked = (Array.isArray(paths) ? paths : []).map((one) => String(one || '').trim()).filter(Boolean);
      if (!picked.length) {
        state.progress = {
          ...state.progress,
          chooser: { ...state.progress.chooser, error: 'Tick at least one folder to add.' },
        };
        core.notify();
        return false;
      }
      if (typeof own.activeAdapter.callFeature !== 'function') return false;
      state.progress = {
        ...state.progress,
        chooser: { ...state.progress.chooser, isAdding: true, error: '' },
      };
      core.notify();
      const added = [];
      const addedIds = [];
      const errors = [];
      let lastSnap = null;
      for (const folder of picked) {
        try {
          const res = await own.activeAdapter.callFeature('/api/progress/add', { folder });
          if (res?.ok) {
            added.push(folder);
            if (res.id) addedIds.push(res.id);
            lastSnap = res;
          }
        } catch (err) {
          errors.push(err?.message || 'That folder could not be added.');
        }
      }
      if (!added.length) {
        state.progress = {
          ...state.progress,
          chooser: { ...state.progress.chooser, isAdding: false, error: errors[0] || 'No folders could be added.' },
        };
        core.notify();
        return false;
      }
      if (lastSnap && Array.isArray(lastSnap.projects)) {
        const { ok: _ok, id: _id, ...snap } = lastSnap;
        applyProgressData({ ...(state.server?.progress || {}), ...snap });
      }
      const nextRecent = [...new Set([...state.progress.recentAddedIds, ...addedIds])];
      state.progress = {
        ...state.progress,
        recentAddedIds: nextRecent,
        chooser: { isOpen: false, isLoading: false, isAdding: false, folders: [], error: '' },
      };
      const label = added.length === 1 ? 'Added 1 project folder.' : `Added ${added.length} project folders.`;
      core.setToast(errors.length ? `${label} ${errors[0]}` : label, false);
      core.notify();
      await core.actions.syncServer?.();
      return true;
    },

    openProgressGoalEditor(id, mode) {
      if (!id || !['edit', 'flag'].includes(mode)) return;
      const openIds = state.progress.openIds.includes(id)
        ? state.progress.openIds
        : [...state.progress.openIds, id];
      state.progress = { ...state.progress, openIds, goalEditor: { id, mode, busy: false, error: '' } };
      core.notify();
    },

    closeProgressGoalEditor() {
      if (!state.progress.goalEditor) return;
      state.progress = { ...state.progress, goalEditor: null };
      core.notify();
    },

    async saveProgressDoneLooksLike(id, text) {
      if (core.guardReadOnly?.()) return false;
      if (typeof own.activeAdapter.callFeature !== 'function') return false;
      state.progress = { ...state.progress, goalEditor: { id, mode: 'edit', busy: true, error: '' } };
      core.notify();
      try {
        const res = await own.activeAdapter.callFeature('/api/progress/done-looks-like', { id, doneLooksLike: text });
        if (res && Array.isArray(res.projects)) {
          const { ok: _ok, ...snap } = res;
          applyProgressData({ ...(state.server?.progress || {}), ...snap });
        }
        state.progress = { ...state.progress, goalEditor: null };
        core.setToast(`Saved “${DONE_LOOKS_LIKE_LABEL}”`, false);
        core.notify();
        return true;
      } catch (err) {
        state.progress = { ...state.progress, goalEditor: { id, mode: 'edit', busy: false, error: err?.message || `Couldn’t save “${DONE_LOOKS_LIKE_LABEL}”.` } };
        core.notify();
        return false;
      }
    },

    async flagProgressNotTheGoal(id, note = '') {
      if (core.guardReadOnly?.()) return false;
      if (typeof own.activeAdapter.callFeature !== 'function') return false;
      state.progress = { ...state.progress, goalEditor: { id, mode: 'flag', busy: true, error: '' } };
      core.notify();
      try {
        const res = await own.activeAdapter.callFeature('/api/progress/not-the-goal', { id, ...(note ? { note } : {}) });
        if (res && Array.isArray(res.projects)) {
          const { ok: _ok, ...snap } = res;
          applyProgressData({ ...(state.server?.progress || {}), ...snap });
        }
        state.progress = { ...state.progress, goalEditor: null };
        core.setToast(NOT_THE_GOAL_TITLE.replace(/^Tell your agent/, 'Told your agent'), false);
        core.notify();
        return true;
      } catch (err) {
        state.progress = { ...state.progress, goalEditor: { id, mode: 'flag', busy: false, error: err?.message || 'Couldn’t tell your agent.' } };
        core.notify();
        return false;
      }
    },

    async copyProgressPrompt(overrideText = '', toastMessage = 'Copied instructions for your agent.') {
      const text = overrideText || state.server?.progress?.prompt || '';
      if (!text) return;
      try {
        await navigator.clipboard.writeText(text);
        core.setToast(toastMessage, false);
      } catch {
        core.setToast('Select and copy the instructions from the box.', false);
      }
      core.notify();
    },

    async addProgressRules(idOrIds, { file = 'auto' } = {}) {
      if (core.guardReadOnly?.()) return null;
      const ids = Array.isArray(idOrIds) ? idOrIds.filter(Boolean) : [idOrIds].filter(Boolean);
      if (!ids.length) return null;
      const body = ids.length === 1 ? { id: ids[0], action: 'add', file } : { ids, action: 'add', file };
      const res = await callProgress('/api/progress/rules', body);
      if (res?.ok) {
        const toast = res.updatedFiles?.length
          ? PROGRESS_COPY.rulesAddedToast(res.updatedFiles)
          : PROGRESS_COPY.rulesAlreadyToast;
        core.setToast(toast, false);
        core.notify();
      }
      return res;
    },

    async removeProgressRules(id, { file = 'auto' } = {}) {
      if (core.guardReadOnly?.()) return null;
      if (!id) return null;
      const res = await callProgress('/api/progress/rules', { id, action: 'remove', file });
      if (res?.ok) {
        const toast = res.removedFiles?.length
          ? PROGRESS_COPY.rulesRemovedToast(res.removedFiles)
          : 'No STATUS.md rule found to remove.';
        core.setToast(toast, false);
        core.notify();
      }
      return res;
    },

    async openProgressFolder(id) {
      if (!id || typeof own.activeAdapter.callFeature !== 'function') return null;
      try {
        return await own.activeAdapter.callFeature('/api/progress/open-folder', { id });
      } catch (err) {
        core.setToast(err?.message || 'Couldn’t open that folder.', true);
        core.notify();
        return null;
      }
    },

    async copyProgressFolderPath(id) {
      const project = (state.server?.progress?.projects || []).find((one) => one.id === id);
      if (!project?.folder) return;
      try {
        await navigator.clipboard.writeText(project.folder);
        core.setToast(PROGRESS_COPY.copiedFolderPathToast, false);
      } catch {
        core.setToast(project.folder, false);
      }
      core.notify();
    },

    getProgressPromptFor(id, mode = 'start') {
      const project = (state.server?.progress?.projects || []).find((one) => one.id === id);
      if (!project) return '';
      if (mode === 'refresh') {
        const agoText = project.updated ? ago(project.updated, Date.now()) : '';
        return refreshStatusPrompt(project, agoText);
      }
      return startStatusPrompt(project);
    },
  };
}
