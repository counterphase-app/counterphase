import { askClearHistory, askClearSaved, askDeleteAll, askForgetChange, askRestore } from './dialogs.js';
import { countOf } from './words.js';

const changeOf = (el) => Number(el.dataset.n);

/** Gives the file to the browser, which puts it where the person keeps downloads. */
function download({ name, file }) {
  const bytes = Uint8Array.from(atob(file), (letter) => letter.charCodeAt(0));
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

async function exportAll(store) {
  const answer = await store.exportEverything();
  download(answer);
  return `Saved as “${answer.name}”, with ${countOf(answer.items, 'item')} and ${countOf(answer.notes, 'note')}.`;
}
const work = (store, confirm) => ({ confirm, exportAll: () => exportAll(store) });

export const keepActions = {
  'load-kept': ({ store }) => void store.loadKept(),
  'undo-change': ({ store, el }) => void store.undoChange(changeOf(el)),
  'forget-change'({ store, el }) {
    const change = store.getState().keep.changes.find(({ n }) => n === changeOf(el));
    askForgetChange(change?.title, work(store, () => store.forgetChange(changeOf(el))));
  },
  'show-all-changes': ({ store }) => store.showAllChanges(),
  'clear-cache': ({ store, id }) => void store.clearCache(id),
  'clear-reading-caches': ({ store }) => void store.clearReadingCaches(),
  'clear-saved'({ store }) {
    const { count } = store.getState().keep.space.kinds.find(({ id }) => id === 'saved');
    askClearSaved(count, work(store, () => store.clearSaved()));
  },
  'clear-history': ({ store }) => askClearHistory(work(store, () => store.clearHistory())),
  async 'look-at-backup'({ store, id }) {
    const look = await store.lookAtBackup(id);
    if (look) askRestore(look, work(store, () => store.restoreBackup(id)));
  },
  'export-everything': ({ store }) => void exportAll(store).then((text) => store.say(text), (err) => store.say(err.message)),
  'delete-all-data': ({ store }) => askDeleteAll(work(store, (typed) => store.deleteAllData(typed))),
};
