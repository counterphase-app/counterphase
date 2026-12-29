/**
 * Projects page (slice 4 page) — Run 5 client store slice and action wiring.
 *
 * Owns the reactive client state for the Projects page: the version-2 read
 * model, the legacy progress/work rows and the honest `unavailable` flags,
 * loaded from `GET /api/projects/page` through the active data adapter.
 *
 * `state.projectsPage` is `{ readModel, legacy, unavailable, ui }` where `ui`
 * carries the `state.mjs` fields (expanded project, per-stream Keep active,
 * Previous disclosure) plus the Run 4 archive fields (`archiveQuery`,
 * `pendingRestoreId`), which `state.mjs` does not own yet. Every `ui` update
 * is immutable and preserves the archive fields so a Run 4 landing needs no
 * change here.
 *
 * Only the person's Keep-active stream IDs are persisted, through the
 * established `core.prefs` path. No private text is ever written to storage,
 * and a response that arrives after a newer request, a lost-access error or a
 * navigation away is dropped so stale data is never shown.
 */
import { ARCHIVE_COPY } from './archive-view.mjs';
import { archivedProjects } from './archive.mjs';
import { hasAi } from '../ask/words.js';
import {
  beginRestore, cancelRestore, setArchiveQuery,
  createProjectsPageState,
  hidePreviousForProject,
  setExpandedProject,
  showPreviousForProject,
  toggleKeepActive,
} from './state.mjs';

export const PROJECTS_PAGE_PATH = '/api/projects/page';
const KEEP_ACTIVE_PREF = 'projectsPageKeepActive';

/** Neutral placeholders for Comms. See PLACEHOLDERS-FOR-COMMS.md. */
export const PROJECTS_PAGE_COPY = Object.freeze({
  askStartPrompt: (name) => `Start the project “${name}”: write a short status, the goal and the next milestone.`,
  copiedPromptToast: 'Copied instructions for your agent.',
});

/**
 * @param {object} core The shared core from `createStore`.
 * @param {{ adaptRuntime?: (runtimeResult: any, nowIso: string) => { readModel: any, legacy: any, unavailable: any } }} [deps]
 *   `adaptRuntime` comes from `page.mjs` (Run 5). It is injectable here so this
 *   slice can be tested against a synthetic runtime, and it is resolved lazily
 *   from `./page.mjs` in production so `src/state/store.js` never hard-depends
 *   on it before it has landed.
 */
export function projectsPageSlice(core, deps = {}) {
  const { state, own, isServer, prefs } = core;
  const adaptRuntime = deps.adaptRuntime;

  state.projectsPage = {
    restoredIds: [],
    readModel: /** @type {object | null} */ (null),
    legacy: /** @type {any} */ (null),
    unavailable: /** @type {object} */ ({}),
    ui: {
      ...createProjectsPageState({
        keepActiveByStreamId: prefs?.get ? prefs.get(KEEP_ACTIVE_PREF, {}) : {},
      }),
      archiveQuery: '',
      pendingRestoreId: null,
    },
    loading: false,
    error: /** @type {string | null} */ (null),
  };

  // Monotonic request token: an answer that returns after a newer request (or
  // after the page was cleared) is discarded instead of overwriting fresher
  // state with stale data.
  let seq = 0;
  let attempted = false;

  const page = () => state.projectsPage;
  const ui = () => page().ui;

  function set(patch) {
    state.projectsPage = { ...state.projectsPage, ...patch };
    core.notify();
  }

  function setUi(nextUi) {
    state.projectsPage = { ...state.projectsPage, ui: nextUi };
    core.notify();
  }

  /**
   * The `state.mjs` helpers know only the Run 3 fields, so a round-trip through
   * them drops the Run 4 archive fields. This re-attaches them after every Run 3
   * transition until `state.mjs` learns them.
   */
  function keepArchive(nextRun3) {
    const current = ui();
    return {
      ...nextRun3,
      archiveQuery: typeof current.archiveQuery === 'string' ? current.archiveQuery : '',
      pendingRestoreId: current.pendingRestoreId ?? null,
    };
  }

  /**
   * Resolves the runtime adapter once: an injected `adaptRuntime` wins (tests),
   * otherwise `page.mjs` (Run 5, owned by a sibling) is imported lazily.
   */
  async function resolveAdaptRuntime() {
    if (typeof adaptRuntime === 'function') return adaptRuntime;
    try {
      const mod = await import('./page.mjs');
      if (typeof mod?.adaptRuntime === 'function') return mod.adaptRuntime;
    } catch {
      // `page.mjs` has not landed yet; the page then shows the honest
      // unavailable state instead of invented data.
    }
    return null;
  }

  async function refreshProjectsPage() {
    if (!isServer) return null;
    if (typeof own.activeAdapter?.callFeature !== 'function') return null;
    attempted = true;
    const token = ++seq;
    set({ loading: true, error: null });
    try {
      const runtime = await resolveAdaptRuntime();
      const result = await own.activeAdapter.callFeature(PROJECTS_PAGE_PATH);
      if (token !== seq) return null; // A newer request or navigation superseded this.
      const nowIso = new Date().toISOString();
      const adapted = runtime
        ? runtime(result, nowIso)
        : { readModel: null, legacy: null, unavailable: {} };
      set({
        restoredIds: page().restoredIds.filter((id) => archivedProjects(adapted?.readModel).some((p) => p.id === id)),
        ui: archivedProjects(adapted?.readModel).some((p) => p.id === ui().pendingRestoreId)
          ? ui() : cancelRestore(ui()),
        readModel: adapted?.readModel ?? null,
        legacy: adapted?.legacy ?? null,
        unavailable: adapted?.unavailable ?? {},
        loading: false,
        error: null,
      });
      return result;
    } catch (err) {
      if (token !== seq) return null;
      set({
        ui: cancelRestore(setArchiveQuery(ui(), '')),
        restoredIds: [],
        readModel: null,
        legacy: null,
        unavailable: {},
        loading: false,
        error: typeof err?.message === 'string' ? err.message : 'Could not load Projects.',
      });
      return null;
    }
  }

  /** Clears server data after navigation away or lost access; the person's `ui` stays. */
  function clearProjectsPage() {
    seq += 1;
    attempted = false;
    const current = page();
    const hasData = current.readModel !== null
      || current.legacy !== null
      || Object.keys(current.unavailable).length > 0;
    if (!hasData && !current.loading && current.error === null) return;
    set({ ui: cancelRestore(setArchiveQuery(ui(), '')), restoredIds: [], readModel: null, legacy: null, unavailable: {}, loading: false, error: null });
  }

  /** Loads on Projects entry, or again on refresh, and never double-loads. */
  function loadProjectsPageIfShown({ force = false } = {}) {
    if (!isServer || state.section !== 'progress') return null;
    const current = page();
    if (current.loading) return null;
    if (!force && attempted) return null;
    return refreshProjectsPage();
  }

  return {
    refreshProjectsPage,
    clearProjectsPage,
    loadProjectsPageIfShown,

    toggleProjectsExpanded(projectId) {
      const current = ui();
      const nextRun3 = current.expandedProjectId === projectId
        ? setExpandedProject(current, null)
        : setExpandedProject(current, projectId);
      setUi(keepArchive(nextRun3));
    },

    toggleProjectsKeepActive(streamId) {
      const nextUi = keepArchive(toggleKeepActive(ui(), streamId));
      if (prefs?.set) {
        try {
          // Persist only the person's control IDs (stream ids), never text.
          prefs.set(KEEP_ACTIVE_PREF, { ...nextUi.keepActiveByStreamId });
        } catch {
          // The choice still works for this session.
        }
      }
      setUi(nextUi);
    },

    showProjectsPrevious(projectId) {
      setUi(keepArchive(showPreviousForProject(ui(), projectId)));
    },

    hideProjectsPrevious(projectId) {
      setUi(keepArchive(hidePreviousForProject(ui(), projectId)));
    },

    setProjectsArchiveQuery(query) {
      setUi(setArchiveQuery(ui(), query));
    },

    beginProjectsRestore(projectId) {
      if (core.isReadOnly?.() || page().restoredIds.includes(projectId)) return;
      if (!archivedProjects(page().readModel).some((p) => p.id === projectId)) return;
      setUi(beginRestore(ui(), projectId));
    },

    cancelProjectsRestore() {
      setUi(cancelRestore(ui()));
    },

    // Move the row on this page only. The server inventory stays authoritative.
    confirmProjectsRestore(projectId) {
      if (core.isReadOnly?.() || !projectId || projectId !== ui().pendingRestoreId) return;
      if (!archivedProjects(page().readModel).some((p) => p.id === projectId)) return;
      if (core.pushUndo) {
        core.pushUndo(ARCHIVE_COPY.restore);
        state.undoStack.at(-1).step = {
          undo: () => {
            if (!page().restoredIds.includes(projectId)) return;
            set({ restoredIds: page().restoredIds.filter((id) => id !== projectId) });
          },
        };
        core.setToast(ARCHIVE_COPY.restore, true);
      }
      set({ restoredIds: [...page().restoredIds, projectId], ui: cancelRestore(ui()) });
    },

    projectsAskStart(projectId) {
      const project = Array.isArray(page().readModel?.projects)
        ? page().readModel.projects.find((one) => one?.id === projectId)
        : null;
      if (!project) return;
      const name = typeof project.name === 'string' && project.name.trim()
        ? project.name.trim()
        : String(projectId || '');
      const prompt = PROJECTS_PAGE_COPY.askStartPrompt(name);
      if (typeof core.actions?.openAsk === 'function' && hasAi(state)) {
        core.actions.openAsk(undefined, { isNew: true, prompt });
      } else if (typeof core.actions?.copyProgressPrompt === 'function') {
        void core.actions.copyProgressPrompt(prompt, PROJECTS_PAGE_COPY.copiedPromptToast);
      }
    },
  };
}

/**
 * The renderer `data-action` names emitted by the Runs 2–4 renderers
 * (`summary-view.mjs`, `streams-view.mjs` and the Run 5 `page-view.js`), each
 * resolving to a store method above. Archive restore distinguishes the
 * begin-restore click from the confirmed restore by `data-confirm`.
 */
export const projectsPageActions = {
  'projects-expand': ({ store, id }) => store.toggleProjectsExpanded(id),
  'projects-ask-start': ({ store, id }) => store.projectsAskStart(id),
  'projects-keep-active-toggle': ({ store, id }) => store.toggleProjectsKeepActive(id),
  'projects-previous-show': ({ store, id }) => store.showProjectsPrevious(id),
  'projects-previous-hide': ({ store, id }) => store.hideProjectsPrevious(id),
  'projects-archive-restore': ({ store, el, id }) => {
    if (el?.dataset?.confirm === '1') store.confirmProjectsRestore(id);
    else store.beginProjectsRestore(id);
  },
  'projects-archive-cancel': ({ store }) => store.cancelProjectsRestore(),
};

/** Fields that act at once by their `data-action`. */
export const projectsPageChanges = {
  'projects-archive-search': ({ store, el }) => store.setProjectsArchiveQuery(el.value),
};
