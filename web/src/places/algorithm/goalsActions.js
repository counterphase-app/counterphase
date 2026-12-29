/** Actions, forms and typing handlers for L6 local goals & JSONC overrides. */
export const goalsActions = {
  'load-goals': ({ store }) => void store.loadGoals(),
  'propose-goal'({ store, event }) {
    const form = /** @type {HTMLFormElement | null} */ (document.getElementById('goal-form'));
    if (form && event?.target?.type === 'submit') return; // handled by form submit
    const input = form?.elements?.goal?.value ?? store.getState().goals.input ?? '';
    void store.previewGoal({ text: input });
  },
  'preview-goal-proposal': ({ store, id }) => void store.previewGoal({ proposalId: id }),
  'confirm-goal': ({ store }) => void store.confirmGoal(),
  'decline-goal': ({ store, id }) => void store.declineGoalProposal(id),
  'discard-goal-preview': ({ store }) => store.discardGoalPreview(),
  'toggle-goal': ({ store, el, id }) => void store.toggleGoal(id, el.dataset.enabled === 'true'),
  'remove-goal': ({ store, id }) => void store.removeGoal(id),
  'load-overrides': ({ store }) => void store.loadOverrides(),
  'select-override-file': ({ store, id }) => store.selectOverrideFile(id),
  'reload-overrides': ({ store }) => void store.reloadOverrides(),
  'undo-override': ({ store }) => void store.undoOverride(),
  'confirm-override': ({ store, id }) => void store.confirmOverrideProposal(id),
  'decline-override': ({ store, id }) => void store.declineOverrideProposal(id),
};

export const goalsForms = {
  async 'goal-form'({ store, form }) {
    const text = form.elements.goal?.value || '';
    await store.previewGoal({ text });
  },
  async 'override-form'({ store, form }) {
    const file = form.dataset.file || store.getState().overrides.activeFile;
    const text = form.elements.text?.value || '';
    await store.saveOverride(file, text);
  },
};

export const goalsTyping = {
  'goal-input': ({ store, el }) => store.setGoalInput(el.value),
  'override-jsonc-input': ({ store, el }) => store.setOverrideDraft(el.value),
};
