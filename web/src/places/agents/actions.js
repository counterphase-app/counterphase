import { openMenu } from '../../shared/menu.js';

/** While an answer is on its way a switch waits. It is not `disabled`, which would take the keyboard away from it. */
const waits = (el) => el.getAttribute('aria-disabled') === 'true';
const focus = (id) => document.getElementById(id)?.focus();

export const agentActions = {
  'approve-agent': ({ store, id }) => void store.approveAgent(id),
  /** What it sent stays unless the person says otherwise. */
  'remove-agent'({ store, id, el }) {
    const { work, messages, agents } = store.getState().server;
    const workCount = work?.counts?.[id] || 0;
    const msgCount = messages?.counts?.[id] || 0;
    if (!workCount && !msgCount) return void store.removeAgent(id);
    const { name } = agents.list.find((one) => one.id === id);
    const summary = [
      workCount ? `${workCount} ${workCount === 1 ? 'task or project' : 'tasks and projects'}` : '',
      msgCount ? `${msgCount} ${msgCount === 1 ? 'message' : 'messages'}` : '',
    ].filter(Boolean).join(' and ');
    openMenu(el, [
      { label: 'Remove it and keep these', note: 'They are yours then', icon: 'check', act: () => void store.removeAgent(id) },
      { label: 'Remove it and these too', note: 'With Undo under Recently changed', icon: 'trash', act: () => void store.removeAgent(id, { withWork: workCount > 0, withMessages: msgCount > 0 }) },
    ], `Remove ${name}`, [`${name} sent ${summary}.`]);
  },
  'mute-agent': ({ store, id, el }) => void (waits(el) || store.muteAgent(id, el.getAttribute('aria-checked') !== 'true')),
  'page-agent': ({ store, id, el }) => void (waits(el) || store.letAgentUsePage(id, el.getAttribute('aria-checked') !== 'true')),
  'name-agent'({ store, id }) {
    store.startAgentName(id);
    focus('agent-name');
    /** @type {HTMLInputElement | null} */ (document.getElementById('agent-name'))?.select();
  },
  'keep-agent-name'({ store, id }) {
    store.startAgentName();
    focus(`agent-rename-${id}`);
  },
};

export const agentForms = {
  async 'agent-name-form'({ store, form }) {
    const { id } = form.dataset;
    focus((await store.renameAgent(id, form.elements.name.value)) ? `agent-rename-${id}` : 'agent-name');
  },
};
