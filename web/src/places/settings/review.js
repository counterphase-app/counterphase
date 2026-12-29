import { isProposalHandled, markProposalHandled, writeSavedInterests, writeSavedSections } from '../../shared/storage.js';
import { truncate } from '../../shared/text.js';
import { MAX_CONFIG_BYTES, diffCustomization, formatExampleConfigJson, parseCustomizationConfig } from '../../state/customization.js';
import { normalizeInterestsList } from '../../state/interests.js';

export function reviewSlice(core) {
  const { state, own, interestStorage, customizationStorage, proposalSessionStorage, isServer, baseSectionIds } = core;
  Object.assign(state, {
    customizationOpen: false,
    customizationAdvancedOpen: false,
    customizationDraftText: '',
    customizationReview:
      /** @type {{ config: ReturnType<typeof parseCustomizationConfig>, diff: ReturnType<typeof diffCustomization>, fileName: string | null, proposalId?: string | null, fromProposal?: boolean } | null} */ (
        null
      ),
    customizationError: /** @type {string | null} */ (null),
  });

  function syncCustomizationReviewDiff() {
    if (!state.customizationReview) return;
    state.customizationReview = {
      ...state.customizationReview,
      diff: diffCustomization(
        core.getCurrentCustomizationSnapshot(),
        state.customizationReview.config,
        {
          allowedSectionIds: core.getAllowedSectionIds(),
          sessionOnly: core.isLiveMode(),
        },
      ),
    };
  }

  function guardCustomizationAllowed() {
    if (core.canCustomizeLayout()) return false;
    if (core.isLiveDisconnected()) {
      return true;
    }
    return core.guardReadOnly('Imported snapshot is read-only · Return to demo to customise layout');
  }

  Object.assign(core, { syncCustomizationReviewDiff, guardCustomizationAllowed });

  return {
    toggleCustomizationAdvanced(force) {
      if (!core.canCustomizeLayout()) {
        state.customizationAdvancedOpen = false;
        core.notify();
        return false;
      }
      const next = typeof force === 'boolean' ? force : !state.customizationAdvancedOpen;
      state.customizationAdvancedOpen = next;
      core.notify();
      return next;
    },

    toggleCustomization(force) {
      own.reviewRevision += 1;
      if (!core.canCustomizeLayout()) {
        state.customizationOpen = false;
        state.customizationAdvancedOpen = false;
        state.customizationReview = null;
        state.customizationError = null;
        if (core.isSnapshotMode() && force !== false) {
          core.setToast(
            'Imported snapshot is read-only · Return to demo to customise layout',
            false,
          );
        }
        core.notify();
        return false;
      }
      const nextOpen = typeof force === 'boolean' ? force : !state.customizationOpen;
      state.customizationOpen = nextOpen;
      if (!nextOpen) {
        if (!core.isLiveMode() && state.customizationReview?.proposalId) {
          markProposalHandled(proposalSessionStorage, state.customizationReview.proposalId);
        }
        if (state.customizationReview?.fromProposal) {
          state.customizationDraftText = '';
        }
        state.customizationAdvancedOpen = false;
        state.customizationReview = null;
        state.customizationError = null;
      }
      core.notify();
      return nextOpen;
    },

    setCustomizationDraft(rawText, { silent = false } = {}) {
      own.reviewRevision += 1;
      if (!core.canCustomizeLayout()) return;
      state.customizationDraftText = String(rawText ?? '');
      const hadFeedback = Boolean(state.customizationReview || state.customizationError);
      state.customizationReview = null;
      state.customizationError = null;
      if (!silent || hadFeedback) {
        core.notify();
      }
    },

    clearCustomizationReview() {
      own.reviewRevision += 1;
      if (state.customizationReview?.fromProposal) {
        if (!core.isReadOnly() && state.customizationReview.proposalId) {
          markProposalHandled(proposalSessionStorage, state.customizationReview.proposalId);
        }
        state.customizationOpen = false;
        state.customizationAdvancedOpen = false;
        state.customizationDraftText = '';
        state.customizationReview = null;
        state.customizationError = null;
        core.setToast('Layout proposal cancelled · Current demo layout kept', false);
        core.notify();
        return;
      }
      if (state.customizationReview || state.customizationError) {
        state.customizationReview = null;
        state.customizationError = null;
        core.notify();
      }
    },

    /**
     * Open an in-memory local-agent layout proposal in the existing review modal.
     * Never auto-applies, never writes to localStorage, and is disabled in snapshot mode.
     *
     * @param {{ id?: string, fileName?: string | null, rawJson: string } | null} proposal
     */
    openStagedProposal(proposal) {
      if (core.isReadOnly()) {
        return { ok: false, reason: 'read_only' };
      }
      if (!proposal || typeof proposal !== 'object' || typeof proposal.rawJson !== 'string') {
        return { ok: false, reason: 'empty' };
      }
      const proposalId =
        typeof proposal.id === 'string' && proposal.id.trim().length > 0
          ? proposal.id.trim().slice(0, 80)
          : null;
      if (proposalId && isProposalHandled(proposalSessionStorage, proposalId)) {
        return { ok: false, reason: 'already_handled' };
      }

      let parsed;
      try {
        parsed = parseCustomizationConfig(proposal.rawJson);
      } catch (err) {
        return {
          ok: false,
          reason: 'invalid_config',
          code: err && typeof err.code === 'string' ? err.code : 'invalid_config',
          error:
            err && typeof err.message === 'string'
              ? err.message
              : 'Invalid customisation configuration JSON.',
        };
      }

      const diff = diffCustomization(
        {
          sections: own.demoSections,
          theme: own.demoTheme,
          interests: own.demoInterests,
          activeSection: core.sectionForLayout(),
        },
        parsed,
      );

      own.reviewRevision += 1;
      state.customizationOpen = true;
      state.customizationAdvancedOpen = false;
      state.customizationDraftText = proposal.rawJson;
      state.customizationError = null;
      state.customizationReview = {
        config: parsed,
        diff,
        fileName:
          typeof proposal.fileName === 'string' && proposal.fileName.trim()
            ? proposal.fileName.trim().slice(0, 60)
            : 'local proposal',
        proposalId,
        fromProposal: true,
      };
      core.notify();
      return { ok: true, config: parsed, diff };
    },

    loadCustomizationExample() {
      if (guardCustomizationAllowed()) {
        return {
          ok: false,
          error: core.isLiveDisconnected()
            ? 'Live reader session is disconnected.'
            : 'Snapshot mode is read-only.',
        };
      }
      const exampleText = formatExampleConfigJson({ live: core.isLiveMode() });
      return this.reviewCustomization(exampleText, {
        fileName: core.isLiveMode() ? 'live-example.json' : 'example.json',
      });
    },

    reviewCustomization(rawText, reviewOptions = {}) {
      own.reviewRevision += 1;
      if (guardCustomizationAllowed()) {
        return {
          ok: false,
          error: core.isLiveDisconnected()
            ? 'Live reader session is disconnected.'
            : 'Snapshot mode is read-only.',
        };
      }
      const allowedSectionIds = core.getAllowedSectionIds();
      state.customizationDraftText = typeof rawText === 'string' ? rawText : '';
      let parsed;
      try {
        parsed = parseCustomizationConfig(rawText, {
          ...reviewOptions,
          allowedSectionIds,
        });
      } catch (err) {
        const message =
          err && typeof err.message === 'string'
            ? err.message
            : 'Invalid customisation configuration JSON.';
        state.customizationReview = null;
        state.customizationError = message;
        state.customizationAdvancedOpen = true;
        core.notify();
        return {
          ok: false,
          code: err && typeof err.code === 'string' ? err.code : 'invalid_config',
          error: message,
        };
      }

      const diff = diffCustomization(core.getCurrentCustomizationSnapshot(), parsed, {
        allowedSectionIds,
        sessionOnly: core.isLiveMode(),
      });

      state.customizationError = null;
      state.customizationReview = {
        config: parsed,
        diff,
        fileName: reviewOptions.fileName || null,
      };
      core.notify();
      return { ok: true, config: parsed, diff };
    },

    async reviewCustomizationFile(file) {
      if (guardCustomizationAllowed()) {
        return {
          ok: false,
          error: core.isLiveDisconnected()
            ? 'Live reader session is disconnected.'
            : 'Snapshot mode is read-only.',
        };
      }
      const revision = ++own.reviewRevision;
      state.customizationReview = null;
      state.customizationError = null;
      core.notify();
      const stale = { ok: false, code: 'superseded' };
      if (!file || typeof file.text !== 'function') {
        const message = 'No readable JSON file was selected.';
        state.customizationReview = null;
        state.customizationError = message;
        state.customizationAdvancedOpen = true;
        core.notify();
        return { ok: false, code: 'empty_config', error: message };
      }
      if (typeof file.size === 'number' && file.size > MAX_CONFIG_BYTES) {
        const message = `Configuration is too large (${(file.size / 1024).toFixed(1)} KB). Maximum size is ${(MAX_CONFIG_BYTES / 1024).toFixed(1)} KB.`;
        state.customizationReview = null;
        state.customizationError = message;
        state.customizationAdvancedOpen = true;
        core.notify();
        return { ok: false, code: 'config_too_large', error: message };
      }
      let text;
      try {
        text = await file.text();
        if (revision !== own.reviewRevision || !core.canCustomizeLayout()) return stale;
      } catch {
        if (revision !== own.reviewRevision || !core.canCustomizeLayout()) return stale;
        const message = 'Could not read the selected configuration file locally.';
        state.customizationReview = null;
        state.customizationError = message;
        state.customizationAdvancedOpen = true;
        core.notify();
        return { ok: false, code: 'read_error', error: message };
      }
      return this.reviewCustomization(text, {
        fileName: file.name || 'config.json',
        byteLength: typeof file.size === 'number' ? file.size : undefined,
      });
    },

    applyCustomization() {
      if (guardCustomizationAllowed()) {
        return {
          ok: false,
          error: core.isLiveDisconnected()
            ? 'Live reader session is disconnected.'
            : 'Snapshot mode is read-only.',
        };
      }
      if (!state.customizationReview) {
        const message = 'Review a valid JSON configuration before applying.';
        state.customizationError = message;
        core.notify();
        return { ok: false, error: message };
      }

      const { config, proposalId = null } = state.customizationReview;
      const allowedSectionIds = core.getAllowedSectionIds();
      const diff = diffCustomization(core.getCurrentCustomizationSnapshot(), config, {
        allowedSectionIds,
        sessionOnly: core.isLiveMode(),
      });

      if (!diff.hasChanges) {
        if (!core.isLiveMode() && proposalId) {
          markProposalHandled(proposalSessionStorage, proposalId);
        }
        state.customizationOpen = false;
        state.customizationAdvancedOpen = false;
        own.reviewRevision += 1;
        state.customizationDraftText = '';
        state.customizationReview = null;
        state.customizationError = null;
        core.setToast(
          core.isLiveMode()
            ? 'Configuration already matches your current live layout'
            : `Configuration already matches your current ${isServer ? '' : 'demo '}layout`,
          false,
        );
        core.notify();
        return { ok: true, changed: false, applied: diff.next };
      }

      const label = config.title ? `Applied "${config.title}"` : 'Applied agent layout';
      core.pushCustomizationUndo(label);

      if (core.isLiveMode()) {
        // Strictly in-memory session preferences — never touch browser storage.
        own.liveSections = [...diff.next.sections];
        own.snapshotTheme = diff.next.theme;
        own.snapshotInterests = normalizeInterestsList(diff.next.interests);

        state.visibleSectionIds = [...own.liveSections];
        state.theme = own.snapshotTheme;
        state.interests = [...own.snapshotInterests];
      } else {
        if (proposalId) {
          markProposalHandled(proposalSessionStorage, proposalId);
        }

        own.demoSections = [...diff.next.sections];
        own.demoTheme = diff.next.theme;
        own.demoInterests = normalizeInterestsList(diff.next.interests);

        writeSavedSections(customizationStorage, own.demoSections, baseSectionIds);
        core.persistDemoTheme(own.demoTheme);
        writeSavedInterests(interestStorage, own.demoInterests);

        state.visibleSectionIds = [...own.demoSections];
        state.theme = own.demoTheme;
        state.interests = [...own.demoInterests];
      }

      core.ensureValidSection();
      core.ensureSelection();

      state.customizationOpen = false;
      state.customizationAdvancedOpen = false;
      own.reviewRevision += 1;
      state.customizationDraftText = '';
      state.customizationReview = null;
      state.customizationError = null;

      const scope = core.isLiveMode() ? 'Session only' : 'Saved locally';
      core.setToast(`${truncate(label, 38)} · ${scope}`, false, 'undo-customization');
      core.notify();
      return { ok: true, changed: true, applied: diff.next };
    },
  };
}
