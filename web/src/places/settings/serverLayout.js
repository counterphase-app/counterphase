import { densityOf } from '../../frame/view.js';
import { normalizeSavedShortcuts } from '../../shared/shortcuts.js';
import { writeSavedInterests, writeSavedSections, writeSavedShortcuts, writeSeenChange } from '../../shared/storage.js';
import { sameValue, truncate } from '../../shared/text.js';
import { isTheme } from '../../shared/themes.js';
import { DEFAULT_SERVER_LAYOUT, DEFAULT_THEME_ID, SECTION_LABELS, normalizeSavedSectionIds } from '../../state/customization.js';
import { normalizeInterestsList } from '../../state/interests.js';
import { DEFAULT_VIEW, isViewField } from '../../state/viewSettings.js';

export const LAYOUT_FIELDS = Object.keys(DEFAULT_SERVER_LAYOUT);

/** A browser that was closed for longer does not announce old changes. They stay listed in Settings. */
export const ANNOUNCE_MAX_AGE_MS = 24 * 3_600_000;

export function serverLayoutSlice(core) {
  const { state, own, interestStorage, customizationStorage, baseSectionIds } = core;

  const shownLayout = () => ({
    sections: own.demoSections, theme: own.demoTheme, looks: state.looks, interests: own.demoInterests, textSize: state.readerScale, less: state.less, shortcuts: state.shortcuts, ...shownView(),
  });

  /** In the words of state/viewSettings.js. */
  const shownView = () => ({
    letters: state.look.font, lineLength: state.look.width, wholeArticles: state.getsArticles,
    summaryOpen: state.summaryOpen, askBarOpen: state.askBarOpen,
    briefAmount: densityOf(state, 'brief'), mailAmount: densityOf(state, 'mail'), feedAmount: densityOf(state, 'feed'),
    opensPanel: state.panel.opensByItself, focusMinutes: state.focus.minutes, playSpeed: state.podcast.speed,
    feedLook: state.flow.phoneLook, feedLookDesktop: state.flow.desktopLook, showsTrending: state.feed.showsTrending,
    mailNewsletters: state.mail?.newsletterView ?? '',
    feedPresentation: state.feed.presentation ?? '',
    mailGrouping: state.mail?.inboxGrouping ?? 'priority',
    mailPresentation: state.mail?.presentation ?? '',
  });

  function showView(view) {
    core.showReaderView(view);
    core.showDensity({ brief: view.briefAmount, mail: view.mailAmount, feed: view.feedAmount });
    core.showFocusView(view);
    core.showPlayerView(view);
    core.showFlowView(view);
    core.showFeedView(view);
    core.showMailView?.(view);
  }

  /**
   * What this browser had before the server kept it goes there once, without a place in “Latest changes”. The server takes
   * only what nobody chose there yet, so another browser that was first wins. Until it answered, this browser keeps its own.
   */
  function carryView() {
    const mine = { ...own.toCarry };
    own.layoutSaving = own.activeAdapter.callFeature('/api/layout/carry', mine).then(
      ({ layout }) => {
        own.layoutSaving = null;
        applyServerLayout(own.heldLayout?.seq > layout.seq ? own.heldLayout : layout);
      },
      (err) => {
        own.layoutSaving = null;
        if (err?.code === 'rejected') keepHere(mine);
        // Tried again with the next sync, in the same way. As a change it would win from what another browser brought.
        else own.layoutFailed = true;
        applyServerLayout(own.heldLayout);
      },
    ).finally(() => {
      own.heldLayout = null;
      core.notify();
    });
  }

  /** The server does not want these, so they stay in this browser, as before the server kept them. Nothing is sent again. */
  function keepHere(values) {
    for (const field of Object.keys(values)) delete own.toCarry[field];
    Object.assign(own.keptHere, values);
  }

  /** Carry only shared fields the server supports. Panel visibility belongs to this browser. */
  const knownTo = (layout) => LAYOUT_FIELDS.filter((field) => field !== 'opensPanel' && layout?.[field] !== undefined);

  function showLayout(layout) {
    own.demoSections = normalizeSavedSectionIds(layout.sections, baseSectionIds);
    own.demoTheme = isTheme(layout.theme) ? layout.theme : DEFAULT_THEME_ID;
    own.demoInterests = normalizeInterestsList(layout.interests);
    state.visibleSectionIds = [...own.demoSections];
    state.theme = own.demoTheme;
    state.looks = layout.looks;
    state.interests = [...own.demoInterests];
    state.readerScale = layout.textSize === 'large' ? 'large' : 'normal';
    state.less = [...layout.less];
    if (layout.shortcuts !== undefined) {
      own.demoShortcuts = normalizeSavedShortcuts(layout.shortcuts);
      state.shortcuts = { ...own.demoShortcuts };
      writeSavedShortcuts(customizationStorage, own.demoShortcuts);
    }
    showView({ ...shownView(), ...Object.fromEntries(knownTo(layout).map((field) => [field, layout[field]])) });
    writeSavedSections(customizationStorage, own.demoSections, baseSectionIds);
    core.persistDemoTheme(own.demoTheme);
    writeSavedInterests(interestStorage, own.demoInterests);
  }

  /**
   * Follow the server's layout. What the person changed here and is not sent yet wins. Where they are,
   * what they type and what plays stays as it is, even when their current section is now hidden.
   */
  function applyServerLayout(layout, { announce = true } = {}) {
    const known = state.server.layout;
    // An older answer can arrive after a newer one.
    if (!layout || (known && layout.seq < known.seq)) return;
    if (own.layoutSaving) {
      own.heldLayout = layout;
      return;
    }
    const fields = knownTo(layout);
    const next = {};
    const shown = shownLayout();
    const isFirst = !own.layoutBase;
    for (const field of fields) {
      const [here, there, before] = [shown[field], layout[field], own.layoutBase?.[field]];
      const isChosen = Boolean(layout.chosenView?.includes(field));
      let isOwn = before !== undefined && !sameValue(here, before);
      if (isViewField(field) && before === undefined) {
        // The first time that this server says it.
        delete own.keptHere[field];
        isOwn = !isChosen && here !== DEFAULT_VIEW[field];
        if (isOwn) own.toCarry[field] = here;
      }
      // Another browser was first, or it was chosen again elsewhere.
      if (isChosen && sameValue(own.toCarry[field], here)) isOwn = false;
      if (before !== undefined && !sameValue(there, before) && sameValue(own.keptHere[field], here)) isOwn = false;
      if (!isOwn) {
        delete own.toCarry[field];
        delete own.keptHere[field];
      }
      next[field] = isOwn ? here : there;
    }
    own.layoutBase = Object.fromEntries(fields.map((field) => [field, layout[field]]));
    state.server = { ...state.server, layout };
    // Old shared visibility never opens the panel at startup. Apply later changes as they arrive.
    if (typeof known?.opensPanel === 'boolean' && typeof layout.opensPanel === 'boolean' && layout.opensPanel !== known.opensPanel) {
      core.showPanelView(layout);
    }
    // A layout from before the server kept it moves there with the first visit.
    if (!isFirst || layout.saved) showLayout(next);
    else showView({ ...shownView(), ...Object.fromEntries(Object.entries(next).filter(([field]) => isViewField(field))) });
    if (isFirst) core.ensureValidSection();
    core.syncCustomizationReviewDiff();
    // The server's data was started again.
    if (layout.seq < own.seenChange) own.seenChange = 0;
    if (announce && layout.seq > own.seenChange) announceAgentChanges(layout);
    if (layout.seq !== own.seenChange) {
      own.seenChange = layout.seq;
      writeSeenChange(customizationStorage, own.seenChange);
    }
  }

  function announceAgentChanges({ last, versions, suggestions }) {
    // What Ask changed is confirmed by the agent bar or the reply in Ask, with its own Undo: one confirmation, never two (Design, 16 Dec).
    const unseen = versions.filter(({ id, by, at }) => by !== 'page' && by !== 'ask' && id > own.seenChange && Date.now() - at < ANNOUNCE_MAX_AGE_MS);
    const labels = unseen.map(({ label }) => label).reverse();
    const isUndo = last && last.by !== 'page' && last.by !== 'ask' && last.id > own.seenChange && !versions.some(({ id }) => id === last.id);
    if (isUndo && state.ready) labels.push(last.label);
    const suggested = suggestions.filter(({ id }) => id > own.seenChange);
    if (suggested.some(({ address }) => address)) labels.push('Suggested a source, shown above your list');
    if (suggested.some(({ pauseUntil }) => pauseUntil)) labels.push('Suggested to pause learning, shown above your list');
    if (suggested.some(({ setting }) => setting)) labels.push('Suggested another setting, shown in the Brief');
    if (!labels.length) return;
    const isHidden = !state.visibleSectionIds.includes(core.sectionForLayout());
    core.setToast(
      `${(isUndo ? last.by : unseen[0]?.by) === 'ask' ? 'Ask' : 'Your agent'}: ${truncate(labels.join('. '), 160)}${unseen.length > 1 && !isUndo ? '. Undo takes back the last one' : ''}${isHidden ? `. ${SECTION_LABELS[state.section]} stays until you leave it` : ''}`,
      false,
      unseen.length && versions[0] && versions[0].by !== 'page' && !isUndo ? 'undo-customization' : null,
    );
  }

  /** Send what the person changed here. Called after every change, so no action has to remember it. */
  function saveLayout() {
    if (!own.layoutBase || own.layoutSaving || own.layoutFailed) return;
    const shown = shownLayout();
    // Chosen again here in the meantime: that is a change like any other.
    for (const waiting of [own.toCarry, own.keptHere]) for (const field of Object.keys(waiting)) if (!sameValue(shown[field], waiting[field])) delete waiting[field];
    const changed = knownTo(own.layoutBase).filter((field) => !(field in own.toCarry) && !(field in own.keptHere) && !sameValue(shown[field], own.layoutBase[field]));
    if (!changed.length) {
      if (Object.keys(own.toCarry).length) carryView();
      return;
    }
    const before = own.layoutBase;
    own.layoutBase = { ...own.layoutBase, ...Object.fromEntries(changed.map((field) => [field, shown[field]])) };
    const patch = Object.fromEntries(changed.map((field) => [field, shown[field]]));
    own.layoutSaving = own.activeAdapter
      .callFeature('/api/layout/change', patch)
      .then(
        ({ layout }) => {
          own.layoutSaving = null;
          applyServerLayout(layout);
        },
        (err) => {
          own.layoutSaving = null;
          // Sending refused settings again cannot succeed. Anything else is tried again with the next sync.
          const views = changed.filter(isViewField);
          const isRefused = err?.code === 'rejected';
          if (isRefused) {
            own.layoutBase = before;
            keepHere(Object.fromEntries(views.map((field) => [field, patch[field]])));
            // The rest goes once more without them.
            if (!views.length) showLayout(before);
          } else {
            for (const field of changed) if (sameValue(own.layoutBase[field], patch[field])) own.layoutBase = { ...own.layoutBase, [field]: before[field] };
            own.layoutFailed = true;
          }
          applyServerLayout(own.heldLayout);
          if (!isRefused || !views.length) core.showServerProblem(err);
        },
      )
      .finally(() => {
        own.heldLayout = null;
        core.notify();
      });
  }

  async function undoServerLayout() {
    await own.layoutSaving;
    const version = state.server.layout?.versions[0];
    if (!version) return false;
    try {
      const { layout, undid } = await own.activeAdapter.callFeature('/api/layout/undo', { id: version.id });
      applyServerLayout(layout, { announce: false });
      core.ensureSelection();
      core.setToast(undid === false ? 'Nothing to put back. You chose this again yourself.' : `Undid: ${truncate(version.label, 120)}`, false, ['agent', 'ask'].includes(layout.versions[0]?.by) ? 'undo-customization' : null);
      core.notify();
      if (version.fields.includes('interests')) void core.renewFrontPage('topics');
      return { sources: version.fields.includes('sources'), sections: version.fields.includes('sections') };
    } catch (err) {
      core.showServerProblem(err);
      return false;
    }
  }

  Object.assign(core, { shownLayout, showLayout, applyServerLayout, announceAgentChanges, saveLayout, undoServerLayout });

  return {};
}
