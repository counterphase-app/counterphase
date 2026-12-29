import { assertAdapter, cloneData } from '../adapter/contract.js';
import { createSnapshotAdapter } from '../adapter/snapshotAdapter.js';
import { MAX_SNAPSHOT_BYTES, parseCounterphaseSnapshot } from '../adapter/snapshotImport.js';
import { writeSavedInterests, writeSavedSections } from '../shared/storage.js';
import { truncate } from '../shared/text.js';
import { DEFAULT_SECTION_IDS, DEFAULT_THEME_ID } from '../state/customization.js';

export function snapshotsSlice(core) {
  const { state, own, baseAdapter, interestStorage, customizationStorage, isServer, baseSectionIds } = core;
  Object.assign(state, {
    demoResetSeq: 0,
    snapshotError: /** @type {string | null} */ (null),
  });

  return {
    async importSnapshotText(rawText, importOptions = {}) {
      if (core.isLiveMode()) {
        return { ok: false, error: 'Live reader sessions stay isolated from manual snapshot file imports.' };
      }
      if (isServer) return { ok: false, error: 'Snapshot import is only available in the demo.' };
      let parsed;
      try {
        parsed = parseCounterphaseSnapshot(rawText, importOptions);
      } catch (err) {
        const message =
          err && typeof err.message === 'string'
            ? err.message
            : 'Could not import the selected file as a Counterphase snapshot.';
        state.snapshotError = message;
        core.setToast(message, false);
        core.notify();
        return { ok: false, error: message };
      }

      const snapshotAdapter = assertAdapter(createSnapshotAdapter(parsed));
      own.activeAdapter = snapshotAdapter;
      const snapshot = await own.activeAdapter.load();
      state.info = snapshot.info;
      state.greeting = snapshot.greeting;
      state.briefDateLabel = snapshot.briefDateLabel;
      state.atAGlance = snapshot.atAGlance;
      state.items = cloneData(snapshot.items);
      state.visibleSectionIds = [...DEFAULT_SECTION_IDS];
      state.section = 'today';
      state.statusFilter = 'active';
      state.query = '';
      state.transcriptQuery = '';
      state.mobileDetailOpen = false;
      state.composerOpen = false;
      own.snapshotTheme = state.theme;
      own.snapshotInterests = [];
      own.snapshotInterestUndo = [];
      state.interests = [];
      state.interestsEditorOpen = false;
      state.interestNotice = null;
      state.customizationOpen = false;
      state.customizationAdvancedOpen = false;
      own.reviewRevision += 1;
      state.customizationDraftText = '';
      state.customizationReview = null;
      state.customizationError = null;
      state.snapshotError = null;
      state.podcast.playingId = null;
      state.undoStack = [];
      state.ready = true;
      core.ensureSelection();
      const countLabel = `${parsed.items.length} ${parsed.items.length === 1 ? 'item' : 'items'}`;
      core.setToast(
        `Imported "${truncate(parsed.fileName, 28)}" (${countLabel}) · Read-only in memory`,
        false,
      );
      core.notify();
      return { ok: true, count: parsed.items.length, format: parsed.format };
    },

    async importSnapshotFile(file) {
      if (core.isLiveMode()) {
        return { ok: false, error: 'Live reader sessions stay isolated from manual snapshot file imports.' };
      }
      if (isServer) return { ok: false, error: 'Snapshot import is only available in the demo.' };
      if (!file || typeof file.text !== 'function') {
        const message = 'No readable file was selected.';
        state.snapshotError = message;
        core.setToast(message, false);
        core.notify();
        return { ok: false, error: message };
      }
      if (typeof file.size === 'number' && file.size > MAX_SNAPSHOT_BYTES) {
        const message = `File is too large (${(file.size / (1024 * 1024)).toFixed(1)} MB). Local snapshot imports are limited to 5.0 MB.`;
        state.snapshotError = message;
        core.setToast(message, false);
        core.notify();
        return { ok: false, error: message };
      }
      let text;
      try {
        text = await file.text();
      } catch {
        const message = 'Could not read the selected file locally.';
        state.snapshotError = message;
        core.setToast(message, false);
        core.notify();
        return { ok: false, error: message };
      }
      return this.importSnapshotText(text, {
        fileName: file.name || 'snapshot.json',
        byteLength: typeof file.size === 'number' ? file.size : undefined,
      });
    },

    async returnToDemo() {
      if (state.info.mode !== 'snapshot') return false;
      own.activeAdapter = baseAdapter;
      const snapshot = await baseAdapter.load();
      state.info = snapshot.info;
      state.greeting = snapshot.greeting;
      state.briefDateLabel = snapshot.briefDateLabel;
      state.atAGlance = snapshot.atAGlance;
      state.items = cloneData(snapshot.items);
      state.visibleSectionIds = [...own.demoSections];
      const nextSection = own.demoSections.includes('today') ? 'today' : own.demoSections[0];
      state.section = nextSection;
      state.statusFilter = nextSection === 'saved' ? 'all' : 'active';
      state.query = '';
      state.transcriptQuery = '';
      state.mobileDetailOpen = false;
      state.composerOpen = false;
      own.snapshotTheme = own.demoTheme;
      state.theme = own.demoTheme;
      own.snapshotInterests = [];
      own.snapshotInterestUndo = [];
      own.demoInterestUndo = [];
      own.demoCustomizationUndo = [];
      state.interests = [...own.demoInterests];
      state.interestsEditorOpen = false;
      state.interestNotice = null;
      state.customizationOpen = false;
      state.customizationAdvancedOpen = false;
      own.reviewRevision += 1;
      state.customizationDraftText = '';
      state.customizationReview = null;
      state.customizationError = null;
      state.snapshotError = null;
      state.podcast.playingId = null;
      state.undoStack = [];
      core.ensureSelection();
      core.setToast('Returned to synthetic demo data · Imported snapshot cleared from memory', false);
      core.notify();
      return true;
    },

    clearSnapshotError() {
      if (state.snapshotError) {
        state.snapshotError = null;
        core.notify();
      }
    },

    async resetDemo() {
      if (core.guardReadOnly('Viewing a local snapshot · Use "Return to demo" instead of Reset')) return;
      if (isServer) return;
      const snapshot = await baseAdapter.reset();
      state.items = cloneData(snapshot.items);
      state.undoStack = [];
      own.demoSections = [...baseSectionIds];
      own.demoTheme = DEFAULT_THEME_ID;
      own.demoInterests = [];
      own.demoInterestUndo = [];
      core.keepFelt([]);
      own.demoCustomizationUndo = [];
      state.visibleSectionIds = [...DEFAULT_SECTION_IDS];
      state.theme = DEFAULT_THEME_ID;
      state.interests = [];
      state.interestsEditorOpen = false;
      state.interestNotice = null;
      state.customizationOpen = false;
      state.customizationAdvancedOpen = false;
      own.reviewRevision += 1;
      state.customizationDraftText = '';
      state.customizationReview = null;
      state.customizationError = null;
      writeSavedSections(customizationStorage, own.demoSections, baseSectionIds);
      core.persistDemoTheme(own.demoTheme);
      writeSavedInterests(interestStorage, []);
      state.podcast.playingId = null;
      state.query = '';
      state.transcriptQuery = '';
      state.composerOpen = false;
      state.demoResetSeq += 1;
      core.ensureValidSection();
      state.statusFilter = state.section === 'saved' ? 'all' : 'active';
      core.ensureSelection();
      core.setToast('Reset to clean synthetic demo fixtures', false);
      core.notify();
    },
  };
}
