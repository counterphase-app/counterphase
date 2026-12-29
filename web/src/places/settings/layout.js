import { LOOKS_STORAGE_KEY, THEME_STORAGE_KEY, writeSavedInterests, writeSavedSections } from '../../shared/storage.js';
import { arraysEqual, sameValue, truncate } from '../../shared/text.js';
import { DEFAULT_LOOKS, isTheme, kindOfTheme, looksOf, SAME_AS_DEVICE, shownTheme, THEMES } from '../../shared/themes.js';
import { DEFAULT_THEME_ID, LIVE_DEFAULT_SECTION_IDS, normalizeSavedSectionIds } from '../../state/customization.js';
import { normalizeInterestsList } from '../../state/interests.js';

export const MAX_CUSTOMIZATION_UNDO = 20;

export function layoutSlice(core) {
  const { state, own, themeStorage, interestStorage, customizationStorage, baseSectionIds } = core;
  Object.assign(state, {
    theme: own.demoTheme,
    looks: own.demoLooks,
    isDeviceDark: false,
  });

  function getCurrentCustomizationSnapshot() {
    if (core.isLiveMode()) {
      return {
        sections: own.liveSections,
        theme: state.theme,
        interests: state.interests,
        activeSection: core.sectionForLayout(),
      };
    }
    return {
      sections: own.demoSections,
      theme: own.demoTheme,
      interests: own.demoInterests,
      activeSection: core.sectionForLayout(),
    };
  }

  function isDefaultDemoCustomization() {
    return (
      arraysEqual(own.demoSections, baseSectionIds) &&
      own.demoTheme === DEFAULT_THEME_ID &&
      own.demoInterests.length === 0
    );
  }

  function isDefaultLiveCustomization() {
    return (
      arraysEqual(own.liveSections, LIVE_DEFAULT_SECTION_IDS) &&
      state.theme === DEFAULT_THEME_ID &&
      state.interests.length === 0
    );
  }

  function persistDemoTheme(themeId) {
    if (!themeStorage) return;
    try {
      themeStorage.setItem(THEME_STORAGE_KEY, themeId);
      themeStorage.setItem(LOOKS_STORAGE_KEY, JSON.stringify(state.looks));
    } catch {
      // Ignore storage error.
    }
  }

  function pushCustomizationUndo(label) {
    if (core.isLiveMode()) {
      const entry = {
        label,
        sections: [...own.liveSections],
        theme: state.theme,
        looks: state.looks,
        interests: [...state.interests],
      };
      own.liveCustomizationUndo = [
        ...own.liveCustomizationUndo.slice(-(MAX_CUSTOMIZATION_UNDO - 1)),
        entry,
      ];
      return;
    }
    const entry = {
      label,
      sections: [...own.demoSections],
      theme: own.demoTheme,
      looks: state.looks,
      interests: [...own.demoInterests],
    };
    own.demoCustomizationUndo = [
      ...own.demoCustomizationUndo.slice(-(MAX_CUSTOMIZATION_UNDO - 1)),
      entry,
    ];
  }

  function describeLayoutChanges() {
    const isLive = core.isLiveMode();
    const isReader = isLive || core.isSnapshotMode();
    const isLiveActive = isLive && !core.isLiveDisconnected();
    return {
      isCustomized: isLive ? isLiveActive && !isDefaultLiveCustomization() : !isReader && !isDefaultDemoCustomization(),
      canUndoCustomization: isLive
        ? isLiveActive && own.liveCustomizationUndo.length > 0
        : own.layoutBase
          ? state.server.layout.versions.length > 0
          : !core.isReadOnly() && own.demoCustomizationUndo.length > 0,
    };
  }

  Object.assign(core, { describeLayoutChanges, getCurrentCustomizationSnapshot, isDefaultDemoCustomization, isDefaultLiveCustomization, persistDemoTheme, pushCustomizationUndo });

  return {
    setLayoutSections(nextSectionIds, undoLabel) {
      if (!core.canCustomizeLayout()) {
        return { ok: false, reason: core.isLiveDisconnected() ? 'disconnected' : 'read_only' };
      }
      if (!Array.isArray(nextSectionIds) || nextSectionIds.length === 0) {
        return { ok: false, reason: 'invalid_sections' };
      }
      const liveMode = core.isLiveMode();
      const allowedList = core.getAllowedSectionIds();
      const allowedSet = new Set(allowedList);
      const seen = new Set();
      const clean = [];
      for (const entry of nextSectionIds) {
        if (typeof entry !== 'string' || !allowedSet.has(entry) || seen.has(entry)) {
          return { ok: false, reason: 'invalid_sections' };
        }
        seen.add(entry);
        clean.push(entry);
      }
      const currentSections = liveMode ? own.liveSections : own.demoSections;
      if (arraysEqual(currentSections, clean)) {
        return { ok: true, changed: false, sections: [...currentSections] };
      }

      pushCustomizationUndo(undoLabel || (liveMode ? 'Updated live sections' : 'Updated sections'));
      if (liveMode) {
        own.liveSections = [...clean];
        state.visibleSectionIds = [...clean];
      } else {
        own.demoSections = [...clean];
        writeSavedSections(customizationStorage, own.demoSections, baseSectionIds);
        state.visibleSectionIds = [...clean];
      }
      core.ensureValidSection();
      core.ensureSelection();
      core.syncCustomizationReviewDiff();
      core.notify();
      return { ok: true, changed: true, sections: [...clean] };
    },

    undoCustomization() {
      if (core.isLiveMode()) {
        if (core.isLiveDisconnected() || own.liveCustomizationUndo.length === 0) return false;
        const last = own.liveCustomizationUndo[own.liveCustomizationUndo.length - 1];
        own.liveCustomizationUndo = own.liveCustomizationUndo.slice(0, -1);

        own.liveSections = normalizeSavedSectionIds(last.sections, LIVE_DEFAULT_SECTION_IDS);
        state.looks = last.looks;
        own.snapshotTheme = isTheme(last.theme) ? last.theme : DEFAULT_THEME_ID;
        own.snapshotInterests = normalizeInterestsList(last.interests);

        state.visibleSectionIds = [...own.liveSections];
        state.theme = own.snapshotTheme;
        state.interests = [...own.snapshotInterests];
        state.customizationReview = null;
        state.customizationError = null;
        core.ensureValidSection();
        core.ensureSelection();

        core.setToast(
          `Reverted live layout (undid ${truncate(last.label, 32)})`,
          false,
          own.liveCustomizationUndo.length > 0 ? 'undo-customization' : null,
        );
        core.notify();
        return true;
      }

      if (core.isReadOnly()) return false;
      if (own.layoutBase) {
        return core.undoServerLayout().then((done) => {
          if (done?.sections) void this.syncServer();
          if (done?.sources) void this.syncServer({ requestRefresh: true });
          return Boolean(done);
        });
      }
      if (own.demoCustomizationUndo.length === 0) return false;
      const last = own.demoCustomizationUndo[own.demoCustomizationUndo.length - 1];
      own.demoCustomizationUndo = own.demoCustomizationUndo.slice(0, -1);

      own.demoSections = normalizeSavedSectionIds(last.sections, baseSectionIds);
      state.looks = last.looks;
      own.demoTheme = isTheme(last.theme) ? last.theme : DEFAULT_THEME_ID;
      own.demoInterests = normalizeInterestsList(last.interests);

      writeSavedSections(customizationStorage, own.demoSections, baseSectionIds);
      persistDemoTheme(own.demoTheme);
      writeSavedInterests(interestStorage, own.demoInterests);

      state.visibleSectionIds = [...own.demoSections];
      state.theme = own.demoTheme;
      state.interests = [...own.demoInterests];
      state.customizationReview = null;
      state.customizationError = null;
      core.ensureValidSection();
      core.ensureSelection();

      core.setToast(
        `Reverted layout (undid ${truncate(last.label, 32)})`,
        false,
        own.demoCustomizationUndo.length > 0 ? 'undo-customization' : null,
      );
      core.notify();
      return true;
    },

    resetCustomization() {
      if (core.guardCustomizationAllowed()) {
        return false;
      }
      if (core.isLiveMode()) {
        if (isDefaultLiveCustomization()) return false;

        pushCustomizationUndo('Reset live layout to defaults');

        own.liveSections = [...LIVE_DEFAULT_SECTION_IDS];
        state.looks = { ...DEFAULT_LOOKS };
        own.snapshotTheme = DEFAULT_THEME_ID;
        own.snapshotInterests = [];

        state.visibleSectionIds = [...own.liveSections];
        state.theme = DEFAULT_THEME_ID;
        state.interests = [];
        state.customizationDraftText = '';
        state.customizationReview = null;
        state.customizationError = null;
        core.ensureValidSection();
        core.ensureSelection();

        core.setToast('Reset live layout, theme, and interests for this session', false, 'undo-customization');
        core.notify();
        return true;
      }

      if (isDefaultDemoCustomization()) return false;

      pushCustomizationUndo('Reset layout to defaults');

      own.demoSections = [...baseSectionIds];
      state.looks = { ...DEFAULT_LOOKS };
      own.demoTheme = DEFAULT_THEME_ID;
      own.demoInterests = [];

      writeSavedSections(customizationStorage, own.demoSections, baseSectionIds);
      persistDemoTheme(own.demoTheme);
      writeSavedInterests(interestStorage, own.demoInterests);

      state.visibleSectionIds = [...own.demoSections];
      state.theme = own.demoTheme;
      state.interests = [];
      state.customizationDraftText = '';
      state.customizationReview = null;
      state.customizationError = null;
      core.ensureValidSection();
      core.ensureSelection();

      core.setToast('Reset layout, theme, and interests to defaults', false, 'undo-customization');
      core.notify();
      return true;
    },

    setDeviceDark(isDark) {
      if (state.isDeviceDark === isDark) return;
      state.isDeviceDark = isDark;
      core.notify();
    },

    /** From light to dark, or back, whatever it is now. */
    switchLook() {
      return this.setAppearance(kindOfTheme(shownTheme(state)) === 'dark' ? 'light' : 'dark');
    },

    /** @param {'computer' | 'light' | 'dark'} appearance */
    setAppearance(appearance) {
      return this.setTheme(appearance === SAME_AS_DEVICE ? appearance : looksOf(state)[appearance], { recordUndo: true });
    },

    /** How light or dark looks. The page changes at once when that is what it shows. */
    setThemeLook(themeId) {
      const kind = kindOfTheme(themeId);
      const looks = { ...looksOf(state), [kind]: themeId };
      return this.setTheme(kindOfTheme(state.theme) === kind ? themeId : state.theme, { recordUndo: true, looks });
    },

    setTheme(themeId, { recordUndo = false, looks = looksOf(state) } = {}) {
      if (core.isLiveDisconnected()) return false;
      if (!isTheme(themeId)) return false;
      if (state.theme === themeId && sameValue(looks, state.looks)) return true;
      if (recordUndo && core.canCustomizeLayout()) {
        const themeLabel = THEMES.find((t) => t.id === themeId)?.label || 'that of this device';
        pushCustomizationUndo(`Switched theme to ${themeLabel}`);
      }
      state.looks = looks;
      state.theme = themeId;
      if (core.isReaderSession()) {
        // Snapshot & live reader preferences stay strictly in memory — never touch browser storage.
        own.snapshotTheme = themeId;
      } else {
        own.demoTheme = themeId;
        persistDemoTheme(themeId);
      }
      core.syncCustomizationReviewDiff();
      core.notify();
      return true;
    },
  };
}
