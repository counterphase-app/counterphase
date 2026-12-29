import { cloneData } from './contract.js';

/**
 * Strictly in-memory, read-only DataAdapter for a user-selected local Counterphase snapshot.
 *
 * Guarantees:
 *   - NEVER reads or writes `localStorage`, `sessionStorage`, `IndexedDB`, or cookies.
 *   - NEVER makes network requests.
 *   - NEVER mutates or overwrites demo fixtures/storage.
 *   - `saveItems` is an intentional no-op because imported snapshots are read-only in memory.
 *
 * @param {ReturnType<import('./snapshotImport.js').parseCounterphaseSnapshot>} parsedSnapshot
 * @returns {import('./contract.js').DataAdapter}
 */
export function createSnapshotAdapter(parsedSnapshot) {
  const initialItems = cloneData(parsedSnapshot.items || []);

  /** @type {import('./contract.js').AdapterInfo} */
  const info = Object.freeze({
    id: `local-snapshot:${parsedSnapshot.format}`,
    mode: 'snapshot',
    isLive: false,
    readOnly: true,
    label: 'Local snapshot · in memory',
    detail: `Imported "${parsedSnapshot.fileName}" (${parsedSnapshot.formatLabel}). Read-only in browser memory — never saved to browser storage or sent over any network.`,
    fileName: parsedSnapshot.fileName,
    formatLabel: parsedSnapshot.formatLabel,
    importedAtLabel: parsedSnapshot.briefDateLabel,
    truncated: Boolean(parsedSnapshot.truncated),
  });

  function makeSnapshot() {
    return {
      info,
      greeting: parsedSnapshot.greeting,
      briefDateLabel: parsedSnapshot.briefDateLabel,
      atAGlance: parsedSnapshot.atAGlance,
      items: cloneData(initialItems),
    };
  }

  return {
    getInfo() {
      return info;
    },

    async load() {
      return makeSnapshot();
    },

    async saveItems() {
      // Intentional no-op: imported snapshots are never persisted to browser storage.
    },

    async reset() {
      return makeSnapshot();
    },
  };
}
