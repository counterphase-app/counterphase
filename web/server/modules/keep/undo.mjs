/** Puts back what a row of “Recently changed” says, always as the person. */
import { CounterphaseError } from '../../errors.mjs';

const NOTE_FIELDS = ['id', 'title', 'body', 'status', 'saved', 'pinned', 'briefDay', 'read', 'savedBucket', 'userNote', 'basedOn'];
const gone = () => new CounterphaseError('This is no longer here.', 'not_found');

/**
 * @param {{
 *   journal: ReturnType<typeof import('./journal.mjs').openJournal>, write: (work: () => void) => void, now: () => number,
 *   hasItem: (id: string) => boolean, getNote: (id: string) => any, basis: ReturnType<typeof import('../../based-on.mjs').openBasis>,
 *   choose: (changes: any[], options: { undoes: number }) => Promise<void>,
 *   applyChanges: (input: any, options?: { undoes: number }) => Promise<any>,
 * }} parts
 */
export function createUndo({ journal, write, now, hasItem, getNote, basis, choose, applyChanges }) {
  const setUndone = (n) => write(() => void journal.setUndone(n, now()));

  function undoItems({ n, before }) {
    const patches = new Map();
    for (const [key, value] of Object.entries(before)) {
      const [id, field] = key.split(':');
      if (value !== null && hasItem(id)) patches.set(id, { ...patches.get(id), id, [field]: value });
    }
    if (!patches.size) throw gone();
    return applyChanges({ changes: [...patches.values()] }, { undoes: n });
  }

  async function undoNote({ n, before, deletedNote, basedOn, made = [] }) {
    const [[key, words]] = Object.entries(before);
    const id = key.slice('note:'.length);
    if (!words) {
      // What was written since is worth something, so deleting it is a change that can be undone too.
      await applyChanges({ deletedNotes: [id] });
      return setUndone(n);
    }
    if (!deletedNote && !getNote(id)) throw gone();
    const note = { ...(deletedNote || getNote(id)), ...words, id, ...(deletedNote ? { basedOn } : {}) };
    await applyChanges({ notes: [Object.fromEntries(NOTE_FIELDS.filter((name) => note[name] !== undefined).map((name) => [name, note[name]]))] }, { undoes: n });
    if (made.length) write(() => made.forEach((one) => basis.add(one.type, one.id, id)));
  }

  return {
    /** @param {number} n @param {(undo: { path: string, body: object }) => Promise<any>} request   Asks the feature that made the change */
    async undoChange(n, request) {
      const row = journal.toUndo(n);
      if (row.undo) {
        await request(row.undo);
        setUndone(n);
      } else if (row.kind === 'choices') {
        await choose(Object.entries(row.before).map(([key, value]) => {
          const [, kind, ...id] = key.split(':');
          return [kind, id.join(':'), value];
        }), { undoes: n });
      } else await (row.kind === 'items' ? undoItems(row) : undoNote(row));
    },
  };
}
