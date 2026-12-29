import { openMuteWord } from './muteActions.js';

const focusSentence = () => {
  const field = /** @type {HTMLInputElement | null} */ (document.getElementById('rule-text'));
  field?.focus();
  field?.setSelectionRange(field.value.length, field.value.length);
};

export const ruleActions = {
  'mute-word': ({ store, el }) => openMuteWord(store, el),
  'save-rule': ({ store }) => void store.saveRule(),
  'drop-rule'({ store }) {
    store.dropRule();
    focusSentence();
  },
  'edit-rule'({ store, id }) {
    store.editRule(id);
    focusSentence();
  },
  'change-rule': ({ store, el, id }) => void store.changeRule(id, el.dataset.act),
  'open-proposal': ({ store, id }) => void store.openProposal(id),
  'decline-proposal': ({ store, id }) => void store.declineProposal(id),
  'open-hidden': ({ store, id }) => store.goTo({ section: store.getState().items.find((item) => item.id === id)?.kind, status: 'hidden', itemId: id, isOpen: true }),
};

export const ruleForms = {
  'rule-form': ({ store, form }) => void store.draftRule({ text: form.elements.text.value }),
  'rule-words-form': ({ store, form }) => void store.draftRule({ words: form.elements.words.value.split(',').map((word) => word.trim()).filter(Boolean) }),
};
