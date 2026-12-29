/** Actions, forms and switches for the Projects place. */
import { DONE_LOOKS_LIKE_ADD_MENU_LABEL, DONE_LOOKS_LIKE_REMOVE_MENU_LABEL } from '../../shared/doneLooksLike.js';
import { focusAsk } from '../ask/actions.js';
import { hasAi } from '../ask/words.js';
import { openMenu } from '../../shared/menu.js';
import { PROGRESS_COPY } from './copy.js';
import { isNotStartedProject } from './state.js';

function askOrCopyPrompt(store, id, mode) {
  const state = store.getState();
  const prompt = store.getProgressPromptFor(id, mode);
  if (!prompt) return;
  if (state.server?.ask && hasAi(state)) {
    store.openAsk(undefined, { isNew: true, prompt });
    focusAsk();
    return;
  }
  void store.copyProgressPrompt(prompt, PROGRESS_COPY.copiedPromptToast);
}

/** Keep the first segment and the last two joined by an ellipsis so long paths fit on one dim line. */
export function truncatePathMiddle(folderPath) {
  if (typeof folderPath !== 'string' || !folderPath) return '';
  const sep = folderPath.includes('\\') && !folderPath.includes('/') ? '\\' : '/';
  const leading = folderPath.startsWith(sep) ? sep : '';
  const parts = folderPath.split(sep).filter(Boolean);
  if (parts.length <= 3) return folderPath;
  return `${leading}${parts[0]}${sep}…${sep}${parts.slice(-2).join(sep)}`;
}

/** Builds the ··· menu entries for a project card. */
export function progressCardMenuItems(state, project, store) {
  const data = state.server?.progress || {};
  const { id } = project;
  const notStarted = isNotStartedProject(project);
  const isStale = !notStarted && Boolean(project.statusOutOfDate || project.stale);
  const doneWhenItem = !notStarted && !state.isReadOnly
    ? (project.doneLooksLike
      ? { label: DONE_LOOKS_LIKE_REMOVE_MENU_LABEL, icon: 'trash', act: () => void store.saveProgressDoneLooksLike(id, '') }
      : { label: DONE_LOOKS_LIKE_ADD_MENU_LABEL, icon: 'note', act: () => store.openProgressGoalEditor(id, 'edit') })
    : false;
  return [
    doneWhenItem,
    isStale && { label: PROGRESS_COPY.staleRefreshMenu, icon: 'reset', act: () => askOrCopyPrompt(store, id, 'refresh') },
    data.canRevealFolder !== false && project.folder && { label: PROGRESS_COPY.showFolderMenu, icon: 'folder', act: () => void store.openProgressFolder(id) },
    project.folder && { label: PROGRESS_COPY.copyFolderPathMenu, note: truncatePathMiddle(project.folder), title: project.folder, isOneLineNote: true, icon: 'link', act: () => void store.copyProgressFolderPath(id) },
    project.rules?.hasRule
      ? { label: PROGRESS_COPY.rulesRemoveMenu, icon: 'note', act: () => void store.removeProgressRules(id) }
      : (!notStarted ? { label: PROGRESS_COPY.rulesAddMenu, icon: 'note', act: () => void store.addProgressRules(id) } : false),
    null,
    { label: PROGRESS_COPY.removeFolderMenu, icon: 'trash', act: () => void store.removeProgressFolder(id) },
  ].filter((entry) => entry !== false);
}

export const progressActions = {
  'progress-view': ({ store, el }) => store.setProgressView(el.dataset.view),
  'progress-toggle': ({ store, id }) => store.toggleProgressProject(id),
  'progress-help': ({ store }) => store.toggleProgressHelp(),
  'progress-folders': ({ store }) => store.toggleProgressFolders(),
  'progress-more': ({ store, id }) => store.toggleProgressList(id),
  'progress-remove': ({ store, id }) => void store.removeProgressFolder(id),
  'progress-copy-prompt': ({ store }) => void store.copyProgressPrompt(),
  'progress-rules-add': ({ store, el, id }) => {
    const raw = el?.dataset?.ids ? el.dataset.ids.split(',').filter(Boolean) : [id].filter(Boolean);
    void store.addProgressRules(raw);
  },
  'progress-rules-remove': ({ store, id }) => void store.removeProgressRules(id),
  'progress-ask-start': ({ store, id }) => askOrCopyPrompt(store, id, 'start'),
  'progress-card-menu': ({ store, el, id }) => {
    const state = store.getState();
    const data = state.server?.progress || {};
    const project = (data.projects || []).find((one) => one.id === id);
    if (!project) return;
    openMenu(el, progressCardMenuItems(state, project, store), `More for ${project.title}`, [], { align: 'right' });
  },
  'open-project-chooser': ({ store }) => void store.openProjectChooser(),
  'close-project-chooser': ({ store, el, event }) => {
    if (el.matches('.overlay') && event.target !== el) return;
    store.closeProjectChooser();
  },
  'progress-open': ({ store, id }) => {
    store.setSection('progress');
    const project = (store.getState().server?.progress?.projects || []).find((one) => one.id === id);
    if (id && project && !isNotStartedProject(project) && !store.getState().progress.openIds.includes(id)) {
      store.toggleProgressProject(id);
    }
  },
  'progress-dll-edit': ({ store, id }) => store.openProgressGoalEditor(id, 'edit'),
  'progress-dll-flag': ({ store, id }) => store.openProgressGoalEditor(id, 'flag'),
  'progress-dll-cancel': ({ store }) => store.closeProgressGoalEditor(),
};

export const progressForms = {
  async 'progress-add-form'({ store, form }) {
    const input = form.querySelector('input[name="folder"]');
    const folder = input?.value || '';
    const res = await store.addProgressFolder(folder);
    if (res?.ok && input) input.value = '';
  },
  async 'project-chooser-form'({ store, form }) {
    const picked = [...form.querySelectorAll('input[name="pick"]:checked')]
      .map((box) => form.querySelector(`input[name="path-${box.value}"]`)?.value?.trim() || '')
      .filter(Boolean);
    await store.addSelectedProjectFolders(picked);
  },
  async 'progress-dll-edit-form'({ store, form }) {
    const id = form.dataset.id || '';
    const text = form.elements.doneLooksLike?.value || '';
    await store.saveProgressDoneLooksLike(id, text);
  },
  async 'progress-dll-flag-form'({ store, form }) {
    const id = form.dataset.id || '';
    const note = form.elements.note?.value?.trim() || '';
    await store.flagProgressNotTheGoal(id, note);
  },
};

export const progressChanges = {
  'progress-share': ({ store, el }) => void store.setProgressShare(el.checked),
};
