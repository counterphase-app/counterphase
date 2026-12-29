import { truncate } from '../../shared/text.js';

/** @typedef {{ text: string, rule?: string, item?: string, proposal?: string, words?: string[], draft: any, error: string, isBusy: boolean, isLooking: boolean, seq: number }} RuleWork */
const nothing = (seq = 0) => ({ text: '', draft: null, error: '', isBusy: false, isLooking: false, seq });

/** A rule on its way from a sentence to something the person has seen and kept. The server reads the sentence. */
export function rulesSlice(core) {
  const { state, own } = core;
  Object.assign(state, { ruleWork: /** @type {RuleWork} */ (nothing()) });
  const call = (name, body) => own.activeAdapter.callFeature(`/api/rules/${name}`, body);
  const set = (patch) => {
    state.ruleWork = { ...state.ruleWork, ...patch };
    core.notify();
  };
  const start = (patch) => set({ ...nothing(state.ruleWork.seq + 1), rule: undefined, item: undefined, proposal: undefined, words: undefined, ...patch });

  async function change(label, name, body) {
    const answer = await core.changeRules(label, () => call(name, body));
    if (!answer) return null;
    core.setToast(label, true);
    core.notify();
    await core.actions.syncServer();
    return answer;
  }

  return {
    muteContent(body) {
      if (core.guardReadOnly()) return;
      return change('Muted', 'mute', body);
    },
    /** What the sentence means and what it would have moved. Nothing changes yet. */
    async draftRule({ text = state.ruleWork.text, words = state.ruleWork.words } = {}) {
      const { rule, item, proposal, seq, isBusy } = state.ruleWork;
      if (isBusy) return;
      set({ text, words, isBusy: true, error: '' });
      const isCurrent = (draft) => state.ruleWork.seq === seq && (!draft || state.ruleWork.draft?.id === draft.id);
      try {
        const { draft } = await call('draft', { text, ...(rule ? { rule } : {}), ...(item ? { item } : {}), ...(proposal ? { proposal } : {}), ...(words?.length ? { words } : {}) });
        if (!isCurrent()) return;
        set({ draft, isBusy: false, isLooking: draft.preview.waiting > 0 });
        if (!draft.preview.waiting) return;
        const { draft: looked } = await call('look', { draft: draft.id });
        if (isCurrent(draft)) set({ draft: looked, isLooking: false });
      } catch (err) {
        if (!isCurrent()) return;
        if (err.code === 'rejected') set({ isBusy: false, isLooking: false, error: err.message });
        else {
          set({ isBusy: false, isLooking: false });
          core.showServerProblem(err);
        }
      }
    },

    async saveRule() {
      const { draft } = state.ruleWork;
      if (!draft) return;
      if (await change(`${draft.rule ? 'Changed' : 'New rule'}: ${truncate(draft.label, 60)}`, 'save', { draft: draft.id })) start();
    },

    dropRule: () => start(),

    editRule(id) {
      const rule = state.rules?.list.find((one) => one.id === id);
      if (rule) start({ rule: id, text: rule.text || '', words: rule.words });
    },

    changeRule(id, action) {
      const rule = state.rules?.list.find((one) => one.id === id);
      const done = (rule?.mute ? { pause: 'Unmuted', resume: 'Muted again', delete: 'Deleted' } : { pause: 'Paused', resume: 'On again', delete: 'Deleted' })[action];
      if (rule && state.ruleWork.rule === id) start();
      return rule && change(`${done}: ${truncate(rule.label, 60)}`, 'change', { id, action });
    },

    /** From an open item, so that “this channel” has a meaning. */
    startRule(itemId) {
      const item = state.items.find(({ id }) => id === itemId);
      this.openSetting('you.rules');
      if (item) start({ item: itemId, text: item.kind === 'mail' ? `Don’t show me email from ${item.author.replace(/<[^>]*>\s*$/, '').trim()} unless it’s ` : `Show me less of ${item.sourceLabel} unless it’s ` });
    },

    /** Only looks at what an agent suggested. The person still has to keep it. */
    openProposal(id) {
      const proposal = state.rules?.proposals.find((one) => one.id === id);
      if (!proposal) return undefined;
      this.openSetting('you.rules');
      start({ proposal: id, text: proposal.text });
      return this.draftRule();
    },

    async declineProposal(id) {
      try {
        const { rules } = await call('decline', { id });
        state.rules = rules;
        if (state.ruleWork.proposal === id) start();
        core.notify();
      } catch (err) {
        core.showServerProblem(err);
      }
    },
  };
}
