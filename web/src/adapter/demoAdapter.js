import { cloneData } from './contract.js';
import { DEMO_BRIEF_META, DEMO_ITEMS } from '../data/demoFixtures.js';

const DEFAULT_STORAGE_KEY = 'counterphase.web.demo.items.v1';

/**
 * Explicit local-only synthetic demo adapter.
 *
 * Implements the replaceable `DataAdapter` contract. Persists user triage
 * changes (done, later, save, pin, notes, podcast position) into `storage`
 * (defaults to `window.localStorage` when available, or an in-memory map in
 * tests/private browsing) and NEVER initiates external network requests.
 *
 * @param {{
 *   storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null,
 *   storageKey?: string,
 *   seedItems?: import('./contract.js').CounterphaseItem[],
 * }} [options]
 * @returns {import('./contract.js').DataAdapter}
 */
export function createDemoAdapter(options = {}) {
  const storageKey = options.storageKey || DEFAULT_STORAGE_KEY;
  const seedItems = options.seedItems || DEMO_ITEMS;
  const storage = options.storage === undefined ? resolveBrowserStorage() : options.storage;
  let memoryItems = null;

  /** @type {import('./contract.js').AdapterInfo} */
  const info = Object.freeze({
    id: 'synthetic-demo-local',
    mode: 'demo',
    isLive: false,
    label: 'Demo data · offline',
    detail: 'Explicit synthetic fixtures behind a replaceable local adapter. No live mail, feeds, or AI connections.',
  });

  function readStoredItems() {
    if (storage) {
      try {
        const raw = storage.getItem(storageKey);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed) && parsed.length > 0) {
            return parsed;
          }
        }
      } catch {
        // Fall through cleanly to clean synthetic fixtures on corrupt storage.
      }
    }
    if (memoryItems) {
      return cloneData(memoryItems);
    }
    return cloneData(seedItems);
  }

  function writeStoredItems(items) {
    const copy = cloneData(items);
    memoryItems = copy;
    if (storage) {
      try {
        storage.setItem(storageKey, JSON.stringify(copy));
      } catch {
        // Ignore quota errors in restricted browser environments; memory copy remains valid.
      }
    }
  }

  return {
    getInfo() {
      return info;
    },

    async load() {
      const items = readStoredItems();
      memoryItems = cloneData(items);
      return {
        info,
        greeting: DEMO_BRIEF_META.greeting,
        briefDateLabel: DEMO_BRIEF_META.briefDateLabel,
        atAGlance: DEMO_BRIEF_META.atAGlance,
        items: cloneData(items),
      };
    },

    async saveItems(items) {
      writeStoredItems(items);
    },

    async reset() {
      memoryItems = cloneData(seedItems);
      if (storage) {
        try {
          storage.removeItem(storageKey);
        } catch {
          // Ignore storage errors.
        }
      }
      return {
        info,
        greeting: DEMO_BRIEF_META.greeting,
        briefDateLabel: DEMO_BRIEF_META.briefDateLabel,
        atAGlance: DEMO_BRIEF_META.atAGlance,
        items: cloneData(seedItems),
      };
    },
  };
}

function resolveBrowserStorage() {
  try {
    if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}
