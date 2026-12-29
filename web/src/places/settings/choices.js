import { ALREADY_READ, alwaysChoices, canBePrivate, isMarked, whyPrivate } from '../../shared/privacy.js';

/** What the person chose on the server: their modules, and what stays private. Null until the server has it. */
export const leftAloneText = (count) => `${count} private ${count === 1 ? 'item was' : 'items were'} left alone.`;

export function choicesSlice(core) {
  const { state, own, isServer, prefs } = core;
  Object.assign(state, {
    /** @type {null | { modules: { id: string, on: boolean, ownTab?: boolean, ready?: false }[], leftAlone?: { count: number, at: number } }} */
    chosen: null,
    /** @type {{ id: string, type: 'sender' | 'domain' | 'folder', value: string, label?: string }[]} */
    privateRules: [],
  });

  /** The list that the person wants and the server does not have yet, and the last one that it had. */
  let wanted = null;
  let confirmed;
  let sending = Promise.resolve();

  /** Says once that a command of an agent did nothing to private items. */
  core.applyChosen = (chosen) => {
    confirmed = chosen?.modules;
    // What the person just chose is still on its way, so it goes before what the server had.
    state.chosen = chosen ? { ...chosen, ...(wanted ? { modules: wanted } : {}) } : null;
    const { leftAlone } = state.chosen || {};
    if (!leftAlone || leftAlone.at <= prefs.get('leftAloneSeen', 0)) return;
    prefs.set('leftAloneSeen', leftAlone.at);
    core.setToast(leftAloneText(leftAlone.count));
    state.toast.icon = 'lock';
  };

  async function send(path, body, undo = () => {}, { isSilent = false } = {}) {
    try {
      const answer = await own.activeAdapter.callFeature(path, body);
      if (answer?.message && !isSilent) core.setToast(answer.message);
      return answer;
    } catch (err) {
      undo();
      core.showServerProblem(err);
      return null;
    }
  }

  const findItem = (id) => state.items.find((item) => item.id === id) || core.findMail?.(id);

  function showMark(id, value) {
    const mark = (item) => (item.id === id ? { ...item, private: value } : item);
    state.items = state.items.map(mark);
    core.changeMailLists?.((item) => [mark(item)]);
  }

  /** Mail that is not in the inbox is no item, so Mail keeps its mark. */
  async function changePrivate(id, body, undo) {
    if (!isServer) {
      core.persist();
      return {};
    }
    const isItem = state.items.some((item) => item.id === id);
    const answer = await send(isItem ? '/api/choices/private' : '/api/mail/private', { id, ...body }, undo, { isSilent: true });
    if (answer) {
      showMark(id, (isItem ? answer.item?.private : answer.private) || undefined);
      core.notify();
      await core.actions.followPrivate(isItem ? answer : { changed: [id] });
    }
    return answer;
  }

  return {
    /** The whole list in its order. It shows at once, and goes back when the server cannot keep it. */
    async setModules(modules) {
      if (!isServer || !state.chosen) return;
      wanted = modules;
      state.chosen = { ...state.chosen, modules };
      core.notify();
      // One after the other, and only the last of several quick clicks.
      sending = sending.then(() => (wanted === modules ? send('/api/choices/modules', { modules }) : null));
      const answer = await sending;
      if (wanted !== modules) return;
      wanted = null;
      state.chosen = { ...state.chosen, modules: answer?.modules || confirmed };
      core.ensureValidSection();
      core.notify();
      // What was off comes back, and what is off goes away.
      await this.syncServer();
    },

    /** When the AI works and what is learnt. @param {string} path   Below `/api/ai/` */
    async setAi(path, body = {}) {
      const answer = await send(`/api/ai/${path}`, body);
      if (answer?.status) state.server = { ...state.server, ai: answer.status };
      core.notify();
    },

    /**
     * Only the person can take the mark away, so this is a control of the page and never of an agent.
     * @param {string} id @param {boolean} isPrivate @param {'sender' | 'domain' | 'folder'} [alwaysFor]
     */
    async setPrivate(id, isPrivate, alwaysFor) {
      const target = findItem(id);
      if (!target || core.guardReadOnly()) return;
      const always = alwaysChoices(state, target).find(({ type }) => type === (alwaysFor || 'sender'));
      const before = target.private;
      showMark(id, isPrivate ? { by: alwaysFor ? 'rule' : 'item' } : undefined);
      const label = isPrivate ? 'Private from now on.' : 'Not private any more.';
      const asked = changePrivate(id, { private: isPrivate, ...(alwaysFor && { alwaysFor }) }, () => showMark(id, before));
      const entry = {
        label: label.replace(/\.$/, ''), items: [], selectedId: state.selectedId, giveBack: () => showMark(id, before),
        run: async () => Boolean((await asked) && (await changePrivate(id,
          { private: !isPrivate, ...(alwaysFor && { alwaysFor }) },
          () => showMark(id, isPrivate ? { by: alwaysFor ? 'rule' : 'item' } : undefined),
        ))),
      };
      state.undoStack = [...state.undoStack.slice(-39), entry];
      core.setToast(alwaysFor && always ? always.said : label, true);
      Object.assign(state.toast, { icon: 'lock', ...(isPrivate && !alwaysFor && always && { offer: { action: 'always-private', id, label: `Always for ${always.name}` } }) });
      const { toast } = state;
      core.notify();
      const answer = await asked;
      if (!answer) state.undoStack = state.undoStack.filter(({ run }) => run !== entry.run);
      else if (answer.message && state.toast?.id === toast.id) state.toast = { ...state.toast, note: ALREADY_READ };
      core.notify();
    },

    /** The key. What a rule or an account made private is changed where that was chosen. */
    togglePrivate(id = state.selectedId) {
      const target = findItem(id);
      if (!canBePrivate(core.withParts(state), target) || core.guardReadOnly()) return;
      if (!target.private || isMarked(target)) return void this.setPrivate(id, !target.private);
      core.setToast(`${whyPrivate(state, target)}. Change that in Settings.`);
      state.toast.icon = 'lock';
      core.notify();
    },

    async removePrivateRule(rule) {
      const answer = await send('/api/choices/private', { rule, private: false });
      if (answer) await this.followPrivate(answer);
    },

    /** A rule or a conversation can change more than one item. */
    async followPrivate({ changed = [] } = {}) {
      if (changed.length) await this.syncServer();
      await this.loadPrivateRules();
    },

    async loadPrivateRules() {
      if (!isServer || !state.chosen) return;
      const answer = await send('/api/choices/private');
      if (!answer) return;
      state.privateRules = answer.rules || [];
      core.notify();
    },
  };
}
