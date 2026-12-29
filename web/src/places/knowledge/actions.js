/** Actions and forms for saving items to a local notes folder. */
import { isNarrow } from '../../shared/widths.js';
import { openMenu } from '../../shared/menu.js';
import { chooseFolder } from './chooseDialog.js';

export const knowledgeActions = {
  'save-to-notes': ({ store, id }) => void store.saveToNotesFolder(id),
  'notes-folder-menu'({ store, el, id }) {
    const kb = store.getState().server?.knowledge;
    const saved = kb?.saved?.[id];
    const saveLabel = kb?.isObsidian
      ? (saved ? 'Update in Obsidian' : 'Save to Obsidian')
      : (saved ? 'Update in folder' : 'Save to folder');
    openMenu(el, [
      { label: saveLabel, icon: 'folder', act: () => void store.saveToNotesFolder(id) },
      ...(saved?.obsidianUri ? [{ label: 'Open in Obsidian', icon: 'external', act: () => { window.location.href = saved.obsidianUri; } }] : []),
    ], kb?.isObsidian ? 'Obsidian' : 'Save to folder');
  },
  'retry-notes-folder': ({ store }) => void store.retryNotesFolder(),
  async 'notes-browse'({ store, event }) {
    if (event?.isTrusted === false) return;
    const picked = await chooseFolder((path) => store.listFolders(path));
    if (picked) await store.setNotesFolder(picked);
  },
  'notes-cancel': ({ store }) => store.cancelNotesSave(),
  'notes-back'({ store, id }) {
    store.dismissToast();
    store.cancelNotesSave();
    store.leaveSettings();
    if (store.getState().items.some((item) => item.id === id)) store.openInPlace(id, { isNarrow: isNarrow() });
  },
};

export const knowledgeForms = {
  async 'notes-folder-form'({ store, form }) {
    const input = form.elements.folder;
    await store.setNotesFolder(input?.value || '');
  },
};
