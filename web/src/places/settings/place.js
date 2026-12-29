import { advancedKey, isAdvancedSetting, isArchivedSetting, sectionIdOf, sectionOf, sectionsShownIn, settingOf } from './table.js';

/** Where the person is in Settings. */
export function settingsPlaceSlice(core) {
  const { state, prefs } = core;
  Object.assign(state, {
    navigationLayout: prefs.get('navigationLayout', 'top'),
    sidebarCollapsed: prefs.get('sidebarCollapsed', false),
    showReplyCount: prefs.get('showReplyCount', true),
    settings: { section: 'general', isIndex: true, query: '', /** The setting that an address or a search pointed at. */ target: null, seq: 0, /** Where the person was before. */ from: 'today' },
  });

  const set = (patch) => {
    state.settings = { ...state.settings, ...patch };
    core.notify();
  };

  core.keepPlaceBefore = () => {
    if (state.section !== 'settings') state.settings = { ...state.settings, from: state.section };
  };

  let limitFeedback;
  let roleFeedback;
  return {
    /** A switch of Labs. It shows at once and goes back when the server says no. */
    async setLab(id, on) {
      const show = (value) => {
        const others = (state.server.sources?.labs || []).filter((one) => one !== id);
        state.server = { ...state.server, sources: { ...state.server.sources, labs: value ? [...others, id] : others } };
        core.notify();
      };
      show(on);
      try {
        await core.own.activeAdapter.callFeature('/api/sources/labs', { id, on });
      } catch {
        show(!on);
        return;
      }
      await core.syncServer?.();
    },
    async loadIntelligenceChoices() {
      if (!state.server.ai || state.settings.rolesPending) return;
      set({ rolesPending: true, rolesUse: null, rolesFeedback: null });
      try {
        const intelligenceChoices = await core.own.activeAdapter.callFeature('/api/ai/choices');
        set({ intelligenceChoices, rolesPending: false });
      } catch (error) {
        set({ rolesPending: false, rolesFeedback: error.message });
      }
    },
    async saveIntelligenceChoice(use, choice) {
      if (state.settings.rolesPending) return;
      clearTimeout(roleFeedback);
      set({ rolesPending: true, rolesUse: use, rolesFeedback: null });
      try {
        const intelligenceChoices = await core.own.activeAdapter.callFeature('/api/ai/choices', { use, choice });
        set({ intelligenceChoices, rolesPending: false, rolesFeedback: 'Saved' });
        roleFeedback = setTimeout(() => set({ rolesFeedback: null }), 2000);
        await this.syncServer();
      } catch (error) {
        set({ rolesPending: false, rolesFeedback: error.message });
      }
    },
    async setMonthlySpendingLimit(monthly) {
      if (state.settings.limitPending || !Number.isFinite(monthly)) return;
      clearTimeout(limitFeedback);
      set({ limitPending: true, requestedLimit: monthly, limitFeedback: null });
      try {
        const answer = await core.own.activeAdapter.callFeature('/api/ai/budget', { monthly });
        set({ confirmedLimit: answer.budget.monthly, limitPending: false, limitFeedback: 'Saved' });
        await this.syncServer();
        limitFeedback = setTimeout(() => set({ limitFeedback: null }), 2000);
      } catch (error) {
        set({ limitPending: false, limitFeedback: error.message || 'The limit could not be saved.' });
      }
    },
    setNavigationLayout(layout) {
      if (!['top', 'sidebar'].includes(layout)) return;
      prefs.set('navigationLayout', layout);
      state.navigationLayout = layout;
      core.notify();
    },
    toggleSidebar() {
      state.sidebarCollapsed = !state.sidebarCollapsed;
      prefs.set('sidebarCollapsed', state.sidebarCollapsed);
      core.notify();
    },
    setShowReplyCount(show) {
      if (core.isReadOnly?.()) return;
      prefs.set('showReplyCount', show);
      state.showReplyCount = show;
      core.notify();
    },
    showSettingsIndex: () => set({ section: 'general', isIndex: true, query: '', target: null }),
    leaveSettings() {
      core.clearShortcutRecording?.();
      this.setSection(state.settings.from);
      if (state.section === 'settings') this.setSection(state.visibleSectionIds[0]);
    },
    /** @param {string} id   A section, a setting such as `mail.density`, or an answer such as `data.kept-mail` */
    openSetting(id, { isQuiet = false, isIndex = false } = {}) {
      core.clearShortcutRecording?.();
      if (core.isServer && typeof id === 'string' && (id === 'saved' || id.startsWith('saved.'))) {
        return core.actions.openLibrary('notes');
      }
      const snapshot = core.getState();
      const isArchived = isArchivedSetting(id, snapshot);
      const setting = isArchived ? null : settingOf(id);
      const section = isArchived ? 'general' : setting ? sectionOf(id) : sectionIdOf(id);
      core.keepPlaceBefore();
      if (state.section !== 'settings') core.openSection('settings');
      const isKnown = sectionsShownIn(snapshot).some((entry) => entry.id === section);
      if (section === 'ai') void this.loadIntelligenceChoices();
      if (section === 'privacy') void this.loadPrivateRules();
      if (section === 'you') {
        void this.loadTaste();
        void this.loadPeople();
        void this.loadLocalLabels();
        void this.loadGoals();
        void this.loadOverrides();
      }
      if (section === 'data') void this.loadKept();
      const target = setting && !isQuiet ? (setting.within && !setting.hasRow ? setting.within : id) : null;
      // What is pointed at under “Advanced” opens it, and it stays as it is left.
      if (target && isAdvancedSetting(target)) core.actions.rememberDisclosure(advancedKey(section), true);
      set({ isIndex, section: isKnown ? section : 'general', query: '', target, seq: state.settings.seq + 1 });
    },
    setSettingsQuery(query) {
      core.clearShortcutRecording?.();
      // The space that is used, for its value in the results.
      if (query && !state.settings.query && state.keep.limits && !state.keep.space) void this.loadKept();
      set({ query, target: null });
    },
  };
}
