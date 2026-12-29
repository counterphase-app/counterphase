import { openReaderLink } from '../../reader/linkReader.js';
import { DONE_LOOKS_LIKE_ADD_MENU_LABEL, DONE_LOOKS_LIKE_REMOVE_MENU_LABEL } from '../../shared/doneLooksLike.js';
import { openMenu } from '../../shared/menu.js';
import { ago } from '../progress/model.js';
import { agentsFor, groupsOf, projectsOf, showsTaskGoal, tasksOf } from './model.js';

/** Where it comes from, and when that last spoke. */
function originOf({ isLine, keptBy, from, agent, thread, heardAt, createdAt }) {
  const now = Date.now();
  if (isLine) return `From your own list, read ${ago(heardAt, now)}. ${keptBy ? `${keptBy} makes your changes in it.` : 'Nobody makes your changes in it yet.'}`;
  if (!from) return `You added this ${ago(createdAt, now)}.`;
  return agent ? `From ${from}${thread ? `, in “${thread}”` : ''}. Last heard ${ago(heardAt, now)}.` : `From ${from}, which you removed. It is yours now.`;
}
const openLink = (link) => () => openReaderLink(link);

/** Builds the ··· menu entries for a Brief task. */
export function taskMenuItems(state, task, store) {
  const { id } = task;
  const isDone = task.state === 'done';
  const open = groupsOf(state).today.filter((one) => one.state !== 'done');
  const at = open.findIndex((one) => one.id === id);
  const doneWhenItem = showsTaskGoal(task) && !task.isLine && !state.isReadOnly
    ? (task.doneLooksLike
      ? { label: DONE_LOOKS_LIKE_REMOVE_MENU_LABEL, icon: 'trash', act: () => void store.saveWorkDoneLooksLike(id, '') }
      : { label: DONE_LOOKS_LIKE_ADD_MENU_LABEL, icon: 'note', act: () => store.openWorkGoalEditor(id, 'edit') })
    : null;
  return [
    ...(at > 0 ? [{ label: 'Move up', icon: 'up', act: () => void store.moveTask(id, 'up') }] : []),
    ...(at >= 0 && at < open.length - 1 ? [{ label: 'Move down', icon: 'down', act: () => void store.moveTask(id, 'down') }] : []),
    ...(isDone ? [] : [
      ...(task.group === 'today' ? [{ label: 'Not today', note: 'It goes to this week', icon: 'later', act: () => void store.planTask(id, 'week') }] : [{ label: 'Today', icon: 'sun', act: () => void store.planTask(id, 'today') }]),
      ...(task.group === 'later' ? [{ label: 'This week', icon: 'calendar', act: () => void store.planTask(id, 'week') }] : [{ label: 'Later', icon: 'clock', act: () => void store.planTask(id, 'later') }]),
    ]),
    ...(doneWhenItem ? [doneWhenItem] : []),
    ...(task.link ? [{ label: 'Open the original', icon: 'external', act: openLink(task.link) }] : []),
    ...(task.isLine ? [] : [null, { label: 'Remove', icon: 'trash', act: () => void store.removeWork(id) }]),
  ];
}

/** Builds the ··· menu entries for an agent project in the Brief. */
export function projectMenuItems(state, project, store) {
  const { id } = project;
  const doneWhenItem = !state.isReadOnly
    ? (project.doneLooksLike
      ? { label: DONE_LOOKS_LIKE_REMOVE_MENU_LABEL, icon: 'trash', act: () => void store.saveWorkDoneLooksLike(id, '') }
      : { label: DONE_LOOKS_LIKE_ADD_MENU_LABEL, icon: 'note', act: () => store.openWorkGoalEditor(id, 'edit') })
    : null;
  return [
    ...(doneWhenItem ? [doneWhenItem] : []),
    ...(project.link ? [{ label: 'Open the original', icon: 'external', act: openLink(project.link) }] : []),
    ...(project.state === 'finished' ? [] : [{ label: 'Finished', icon: 'check', act: () => void store.finishProject(id) }]),
    { label: 'Remove', icon: 'trash', act: () => void store.removeWork(id) },
  ];
}

export const workActions = {
  'tick-task': ({ store, id, el }) => void store.tickTask(id, el.getAttribute('aria-checked') !== 'true'),
  'task-today': ({ store, id }) => void store.planTask(id, 'today'),
  'task-later': ({ store, id }) => void store.planTask(id, 'week'),
  'keep-proposal': ({ store, id }) => void store.keepProposal(id, (store.getState().server.work.projects || []).some((one) => one.id === id)),
  'drop-proposal': ({ store, id }) => void store.dropProposal(id),
  'forget-lost': ({ store, id }) => void store.forgetLost(id),
  'fold-work': ({ store, id }) => store.foldWork(id),
  'work-copy-prompt': ({ store }) => void store.copyWorkPrompt(),
  'work-dll-edit': ({ store, id }) => store.openWorkGoalEditor(id, 'edit'),
  'work-dll-flag': ({ store, id }) => store.openWorkGoalEditor(id, 'flag'),
  'work-dll-cancel': ({ store }) => store.closeWorkGoalEditor(),
  'task-menu'({ store, el, id }) {
    const state = store.getState();
    const task = tasksOf(state).find((one) => one.id === id);
    if (!task) return;
    openMenu(el, taskMenuItems(state, task, store), `For ${task.title}`, [originOf(task)]);
  },
  'project-menu'({ store, el, id }) {
    const state = store.getState();
    const project = projectsOf(state, Date.now()).find((one) => one.id === id);
    if (!project) return;
    openMenu(el, projectMenuItems(state, project, store), `For ${project.title}`, [originOf(project)]);
  },
  /** One yes: these are shown, and the agent that keeps them may come in. */
  'stop-list': ({ store }) => void store.useWorkFile(''),
  'work-yes'({ store, el }) {
    const agents = agentsFor(store.getState());
    const say = async (id) => {
      if (await store.switchWork(true, id)) /** @type {HTMLElement | null} */ (document.querySelector('[data-action="first-read"]'))?.focus();
    };
    if (agents.length < 2) return void say(agents[0]?.id);
    openMenu(el, agents.map(({ id, name }) => ({ label: name, icon: 'check', act: () => void say(id) })), 'Which agent keeps them up to date?', ['Which agent keeps them up to date?']);
  },
};

export const workForms = {
  'work-file': ({ store, form }) => void store.useWorkFile(form.elements.path.value.trim()),
  'work-dll-edit-form': ({ store, form }) => void store.saveWorkDoneLooksLike(form.dataset.id || '', form.elements.doneLooksLike?.value || ''),
  'work-dll-flag-form': ({ store, form }) => void store.flagWorkNotTheGoal(form.dataset.id || '', form.elements.note?.value?.trim() || ''),
  async 'add-task'({ store, form }) {
    const field = form.elements.title;
    const title = field.value.trim();
    if (!title) return field.focus();
    if (await store.addTask(title)) {
      const after = /** @type {HTMLInputElement | null} */ (document.getElementById('add-task-title'));
      if (after) after.value = '';
    }
    document.getElementById('add-task-title')?.focus();
  },
};
export const workChanges = {
  'work-list-agent': ({ store, el }) => void store.chooseForList({ listAgent: el.value }),
  'close-section': ({ store, el }) => void store.chooseForList({ [el.checked ? 'close' : 'open']: el.dataset.name }),
  'work-scope': ({ store, el }) => void store.setWorkScope(el.value),
  'share-work': ({ store, el }) => void store.shareWork(el.checked),
};
