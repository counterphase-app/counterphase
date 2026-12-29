import { chooseNotices } from '../calendar/settings.js';

/** Kept by each browser, so this one changes them itself before it says that the person agreed. */
const IN_BROWSER = {
  notifications: chooseNotices,
  aiHelpsFind(store, isOn) {
    store.setFindHelp(isOn);
    return true;
  },
  dictation(store, isOn) {
    store.setDictation(isOn);
    return true;
  },
  dictationTidy(store, value) {
    store.setDictationTidy(value === 'tidy');
    return true;
  },
};
async function accept(store, id) {
  const { setting, value } = store.getState().server.layout?.suggestions.find((one) => one.id === id) || {};
  if (IN_BROWSER[setting] && !(await IN_BROWSER[setting](store, value))) return;
  await store.answerSuggestion(id, true);
}

export const algorithmActions = {
  'toggle-interests-editor'({ store }) {
    store.toggleInterestsEditor();
    const input = document.getElementById('interest-input');
    if (store.getState().interestsEditorOpen && input && !input.disabled) input.focus();
  },
  'add-suggested-interest': ({ store, el }) => store.addInterest(el.dataset.interest || ''),
  'remove-interest': ({ store, el }) => store.removeInterest(el.dataset.interest || ''),
  'reset-interests': ({ store }) => store.resetInterests(),
  'undo-interests': ({ store }) => store.undoInterests(),
  'add-suggestion': ({ store, id }) => void accept(store, Number(id)),
  'dismiss-suggestion': ({ store, id }) => void store.answerSuggestion(Number(id), false),
  'remove-less': ({ store, el }) => store.removeLess(el.dataset.topic),
};

export const algorithmForms = {
  'interest-form'({ store, form }) {
    const result = store.addInterest(form.querySelector('[name="topic"]')?.value || '');
    const input = document.getElementById('interest-input');
    if (!input) return;
    if (result.ok) input.value = '';
    if (!input.disabled) input.focus();
  },
};
