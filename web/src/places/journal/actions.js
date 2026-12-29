/** Actions, forms, file inputs, drag-and-drop, paste and media prefetch for the private Journal. */
import { hidePart } from '../brief/parts.js';
import { choicesOf } from '../brief/settings.js';

export const journalActions = {
  'start-journal'({ store }) {
    const enabled = !store.getState().server?.journal?.enabled;
    void store.setJournalSettings({ enabled });
    if (enabled && choicesOf(store.getState())?.parts?.hidden?.includes('journal')) {
      void store.chooseForBrief({ parts: hidePart(store.getState(), 'journal', false) });
    }
  },
  'start-journal-window': ({ store, id }) => void store.setJournalSettings({ window: id }),
  async 'start-journal-enable'({ store }) {
    const res = await store.setJournalSettings({ enabled: true });
    if (res?.ok && choicesOf(store.getState())?.parts?.hidden?.includes('journal')) {
      void store.chooseForBrief({ parts: hidePart(store.getState(), 'journal', false) });
    }
    void store.nextStep?.();
  },
  async 'journal-invite-start'({ store }) {
    const res = await store.setJournalSettings({ enabled: true });
    if (!res?.ok) return;
    if (choicesOf(store.getState())?.parts?.hidden?.includes('journal')) {
      void store.chooseForBrief({ parts: hidePart(store.getState(), 'journal', false) });
    }
    store.toggleJournalFold(false);
    if (typeof document !== 'undefined') setTimeout(() => document.getElementById('brief-journal-input')?.focus(), 0);
  },
  'open-journal': ({ store }) => store.openJournal(),
  'journal-open': ({ store }) => {
    store.toggleJournalFold(false);
    if (typeof document !== 'undefined') setTimeout(() => document.getElementById('brief-journal-input')?.focus(), 0);
  },
  'journal-edit-start': ({ store, id }) => store.startEditJournal(id),
  'journal-edit-cancel': ({ store }) => store.startEditJournal(''),
  'journal-delete': ({ store, id }) => void store.deleteJournalEntry(id),
  'journal-export': ({ store }) => void store.exportJournal(),
  'journal-files-toggle'({ store }) {
    const journal = store.getState().server?.journal;
    const next = !journal?.copyToFiles;
    const pathField = document.getElementById('journal-files-path');
    const copyFolder = next ? (pathField?.value?.trim() || journal?.copyFolder || journal?.suggestedFolder || '') : undefined;
    void store.setJournalSettings({ copyToFiles: next, ...(copyFolder ? { copyFolder } : {}) }, { forFiles: true });
  },
  'journal-open-folder': ({ store }) => void store.openJournalFolder(),
  'journal-add-picture': ({ root }) => root.querySelector('#journal-picture-input')?.click(),
  'journal-add-audio': ({ root }) => root.querySelector('#journal-audio-input')?.click(),
  'journal-record-audio': ({ store }) => void store.startJournalRecording(),
  'journal-stop-audio': ({ store }) => store.stopJournalRecording(),
  'journal-cancel-audio': ({ store }) => store.cancelJournalRecording(),
  'journal-toggle-link'({ store }) {
    store.toggleJournalLinkInput();
    setTimeout(() => document.getElementById('journal-link-input')?.focus(), 0);
  },
  'journal-remove-draft-picture': ({ store, id }) => void store.removeDraftJournalPicture(id),
  'journal-remove-draft-audio': ({ store, id }) => void store.removeDraftJournalAudio(id),
  'journal-remove-draft-link': ({ store, id }) => store.removeDraftJournalLink(id),
  'journal-open-picture': ({ store, id, el }) => void store.openJournalLightbox(id, el.dataset.name || ''),
  'journal-close-lightbox'({ store, el, event }) {
    if (el.id === 'journal-lightbox' && event.target !== el) return;
    store.closeJournalLightbox();
  },
  'journal-delete-attachment': ({ store, id, el }) => void store.deleteJournalAttachment(el.dataset.entryId, el.dataset.kind, id),
  'journal-transcribe-audio': ({ store, id, el }) => void store.transcribeJournalAudio(id, el.dataset.entryId || ''),
};

export const journalChanges = {
  'start-journal-share': ({ store, el }) => void store.setJournalSettings({ shareWithAgent: Boolean(el.checked) }),
  'journal-picture-input'({ store, el }) {
    if (el.files?.length) void store.uploadJournalFiles(el.files, { kindHint: 'picture' });
    el.value = '';
  },
  'journal-audio-input'({ store, el }) {
    if (el.files?.length) void store.uploadJournalFiles(el.files, { kindHint: 'audio' });
    el.value = '';
  },
};

export const journalForms = {
  async 'brief-journal-form'({ store, form }) {
    const field = form.elements.text;
    const text = field?.value?.trim() || '';
    const ui = store.getState().journal;
    const hasMedia = Boolean(ui?.draftPictures?.length || ui?.draftAudio?.length || ui?.draftLinks?.length);
    if (!text && !hasMedia) return field?.focus();
    const ok = await store.addJournalEntry(text);
    if (ok && field) field.value = '';
  },
  async 'journal-edit-form'({ store, form }) {
    const id = form.dataset.id;
    const text = form.elements.text?.value || '';
    await store.editJournalEntry(id, text);
  },
  async 'journal-files-form'({ store, form }) {
    const folder = form.elements.folder?.value?.trim() || '';
    await store.setJournalSettings({ copyToFiles: Boolean(folder), copyFolder: folder }, { forFiles: true });
  },
  async 'journal-link-form'({ store, form }) {
    const field = form.elements.url;
    const url = field?.value?.trim() || '';
    if (!url) return field?.focus();
    const ok = await store.addDraftJournalLink(url);
    if (ok && field) field.value = '';
  },
};

/** Drop or paste pictures/audio anywhere in the Brief journal card, and prefetch thumbnails/audio on render. */
export function bindJournalFiles(root, store) {
  const cardOf = (target) => target?.closest?.('.journal-card');
  root.addEventListener('dragover', (event) => {
    const box = cardOf(event.target);
    if (!box || !event.dataTransfer?.types?.includes('Files')) return;
    event.preventDefault();
    box.classList.add('is-drop');
  });
  root.addEventListener('dragleave', (event) => {
    const box = cardOf(event.target);
    if (box && !box.contains(event.relatedTarget)) box.classList.remove('is-drop');
  });
  root.addEventListener('drop', (event) => {
    const box = cardOf(event.target);
    if (!box) return;
    box.classList.remove('is-drop');
    const files = event.dataTransfer?.files;
    if (!files?.length) return;
    event.preventDefault();
    void store.uploadJournalFiles(files);
  });
  root.addEventListener('paste', (event) => {
    const box = cardOf(event.target);
    const files = event.clipboardData?.files;
    if (!box || !files?.length) return;
    event.preventDefault();
    void store.uploadJournalFiles(files);
  });
  root.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && store.getState().journal?.lightbox) {
      event.preventDefault();
      store.closeJournalLightbox();
    }
  });
  store.subscribe(() => store.prefetchJournalMedia());
  store.prefetchJournalMedia();
}
