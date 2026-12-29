import { arraysEqual } from './text.js';
import { DEFAULT_SECTION_IDS, normalizeSavedSectionIds } from '../state/customization.js';
import { normalizeInterestsList } from '../state/interests.js';
import { DEFAULT_LOOKS, isLooks, isTheme, SAME_AS_DEVICE } from './themes.js';
import { normalizeSavedShortcuts } from './shortcuts.js';

export const SEEN_CHANGE_STORAGE_KEY = 'counterphase.web.server.change.v1';

export const THEME_STORAGE_KEY = 'counterphase.web.theme.v1';
export const LOOKS_STORAGE_KEY = 'counterphase.web.looks.v1';
export const SHORTCUTS_STORAGE_KEY = 'counterphase.web.shortcuts.v1';

export const DEMO_INTERESTS_STORAGE_KEY = 'counterphase.web.demo.interests.v1';

export const DEMO_SECTIONS_STORAGE_KEY = 'counterphase.web.demo.sections.v1';

export const STAGED_PROPOSAL_SESSION_KEY = 'counterphase.web.proposal.handled.v1';

export function resolveThemeStorage() {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

export function resolveSessionStorage() {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      return window.sessionStorage;
    }
  } catch {
    return null;
  }
  return null;
}

export function isProposalHandled(storage, proposalId) {
  if (!storage || !proposalId) return false;
  try {
    const raw = storage.getItem(STAGED_PROPOSAL_SESSION_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.includes(proposalId);
  } catch {
    return false;
  }
}

export function markProposalHandled(storage, proposalId) {
  if (!storage || !proposalId) return;
  try {
    const raw = storage.getItem(STAGED_PROPOSAL_SESSION_KEY);
    const existing = raw ? JSON.parse(raw) : [];
    const list = Array.isArray(existing)
      ? existing.filter((entry) => typeof entry === 'string')
      : [];
    if (!list.includes(proposalId)) {
      const next = [...list.slice(-19), proposalId];
      storage.setItem(STAGED_PROPOSAL_SESSION_KEY, JSON.stringify(next));
    }
  } catch {
    // Ignore sessionStorage errors.
  }
}

export function readSavedTheme(storage) {
  if (!storage) return SAME_AS_DEVICE;
  try {
    const val = storage.getItem(THEME_STORAGE_KEY);
    if (isTheme(val)) return val;
  } catch {
    // ignore
  }
  return SAME_AS_DEVICE;
}

export function readSavedLooks(storage) {
  try {
    const looks = JSON.parse(storage?.getItem(LOOKS_STORAGE_KEY) || 'null');
    if (isLooks(looks)) return looks;
  } catch {
    // ignore
  }
  return { ...DEFAULT_LOOKS };
}

export function readSeenChange(storage) {
  try {
    return Number(storage?.getItem(SEEN_CHANGE_STORAGE_KEY)) || 0;
  } catch {
    return 0;
  }
}

export function writeSeenChange(storage, seq) {
  try {
    storage?.setItem(SEEN_CHANGE_STORAGE_KEY, String(seq));
  } catch {
    // It is announced once more after a reload.
  }
}

export function readSavedSections(storage, defaults = DEFAULT_SECTION_IDS) {
  if (!storage) return [...defaults];
  try {
    const raw = storage.getItem(DEMO_SECTIONS_STORAGE_KEY);
    if (!raw) return [...defaults];
    return normalizeSavedSectionIds(JSON.parse(raw), defaults);
  } catch {
    return [...defaults];
  }
}

export function writeSavedSections(storage, sectionIds, defaults = DEFAULT_SECTION_IDS) {
  if (!storage) return;
  try {
    const clean = normalizeSavedSectionIds(sectionIds, defaults);
    if (arraysEqual(clean, defaults)) {
      if (typeof storage.removeItem === 'function') {
        storage.removeItem(DEMO_SECTIONS_STORAGE_KEY);
      } else {
        storage.setItem(DEMO_SECTIONS_STORAGE_KEY, JSON.stringify(clean));
      }
    } else {
      storage.setItem(DEMO_SECTIONS_STORAGE_KEY, JSON.stringify(clean));
    }
  } catch {
    // ignore storage errors
  }
}

export function readSavedInterests(storage) {
  if (!storage) return [];
  try {
    const raw = storage.getItem(DEMO_INTERESTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return normalizeInterestsList(parsed);
  } catch {
    return [];
  }
}

export function writeSavedInterests(storage, interests) {
  if (!storage) return;
  try {
    const clean = normalizeInterestsList(interests);
    if (clean.length === 0) {
      if (typeof storage.removeItem === 'function') {
        storage.removeItem(DEMO_INTERESTS_STORAGE_KEY);
      } else {
        storage.setItem(DEMO_INTERESTS_STORAGE_KEY, '[]');
      }
    } else {
      storage.setItem(DEMO_INTERESTS_STORAGE_KEY, JSON.stringify(clean));
    }
  } catch {
    // ignore storage errors
  }
}

export function readSavedShortcuts(storage) {
  if (!storage) return {};
  try {
    const raw = storage.getItem(SHORTCUTS_STORAGE_KEY);
    if (!raw) return {};
    return normalizeSavedShortcuts(JSON.parse(raw));
  } catch {
    return {};
  }
}

export function writeSavedShortcuts(storage, shortcuts) {
  if (!storage) return;
  try {
    const clean = normalizeSavedShortcuts(shortcuts);
    if (Object.keys(clean).length === 0) {
      if (typeof storage.removeItem === 'function') storage.removeItem(SHORTCUTS_STORAGE_KEY);
      else storage.setItem(SHORTCUTS_STORAGE_KEY, '{}');
    } else {
      storage.setItem(SHORTCUTS_STORAGE_KEY, JSON.stringify(clean));
    }
  } catch {
    // ignore storage errors
  }
}
