import { POUR_MS, stageOf } from './bonsai/care.js';
import { hasTrackingContent } from '../places/mail/trackingRoute.js';
import { translationState } from './translation.js';
import { WIDGETS, widgetsFor } from './widgets.js';

const known = (ids) => (Array.isArray(ids) ? ids.filter((id) => WIDGETS.some((widget) => widget.id === id)) : []);

/** Glance uses the shared layout until this browser chooses to start fresh. */
export function panelSlice(core) {
  const { state, prefs } = core;
  const saved = { order: ['month', 'tasks'], ...prefs.get('panel', {}) };
  let localGlance = prefs.get('localGlance', null);
  // The legacy panel.isOpen value is deliberately left out of this preference.
  const visibility = prefs.get('panelVisibility', {});
  const savedView = prefs.get('panelView', 'glance');
  /** Sections of another version of Counterphase stay in the list. */
  let others = [];
  let saving = 0;
  const ROOMS = ['phone', 'middle', 'wide'];
  let room = null;
  /** Whether the panel was open when the window was last of that width. */
  const wasOpen = {};
  const remember = (isOpen) => {
    visibility[room && room !== 'phone' ? 'desktop' : 'phone'] = isOpen;
    prefs.set('panelVisibility', visibility);
  };
  Object.assign(state, {
    panel: {
      isOpen: visibility.phone === true,
      /** What the person wants on a wide page. */
      opensByItself: visibility.desktop === true,
      tab: ['glance', 'summary', 'ask', 'tracking'].includes(savedView) ? savedView : 'glance',
      widgetOptions: prefs.get('glanceWidgetOptions', {}),
      editing: false,
      closedByPerson: 0,
      /** The person put the panel and its strip of buttons away on a wide page. The page then uses the width. */
      railHidden: prefs.get('railHidden', false) === true,
      /** When the person opens the playing episode's transcript in Context while the reader is busy. */
      transcriptId: /** @type {string | null} */ (null),
      /** Inline add editor open inside a Glance widget ('clocks' | 'countdowns' | null). */
      inlineWidget: /** @type {'clocks' | 'countdowns' | null} */ (null),
      clockQuery: '',
      clockIndex: 0,
      /** The quick notes that are opened in their card, and the one that was copied a moment ago. */
      openNotes: /** @type {string[]} */ ([]),
      copiedNote: '',
      order: known((localGlance ?? saved).order),
      folded: known((localGlance ?? saved).folded),
    },
    /** Stands under the bonsai for a moment. */
    bonsaiNote: '',
    placeSearch: { isBusy: false, results: /** @type {any[] | null} */ (null), problem: '' },
    weatherLocation: { isBusy: false, problem: '', wasSetHere: false },
  });

  /** What the server has. Until something was changed there, the panel stays as it is here. */
  core.applyPanel = (brief) => {
    if (!brief?.choices || saving || localGlance) return;
    const panel = brief.choices.panel ?? { order: known(saved.order), folded: known(saved.folded) };
    others = panel.order.filter((id) => !known([id]).length);
    state.panel = { ...state.panel, order: known(panel.order), folded: known(panel.folded) };
  };

  /** An open panel stays open and a closed one closed until the choice itself changes. */
  core.showPanelView = ({ opensPanel }) => {
    if (opensPanel === state.panel.opensByItself) return;
    visibility.desktop = opensPanel;
    prefs.set('panelVisibility', visibility);
    delete wasOpen.wide;
    state.panel = { ...state.panel, opensByItself: opensPanel, ...(!room || room === 'phone' ? {} : { isOpen: opensPanel }) };
  };

  async function change(patch) {
    state.panel = { ...state.panel, ...patch };
    const { order, folded } = state.panel;
    if (localGlance && (patch.order || patch.folded)) {
      localGlance = { order, folded };
      prefs.set('localGlance', localGlance);
      core.notify();
      return;
    }
    core.notify();
    if (!patch.order && !patch.folded) return;
    if (!state.server.brief) return prefs.set('panel', { ...prefs.get('panel', {}), order, folded });
    saving += 1;
    await core.actions.chooseForBrief({ panel: { order: [...order, ...others], folded } });
    saving -= 1;
    core.applyPanel(state.server.brief);
    core.notify();
  }

  let copiedTimer = null;

  const setSearch = (patch) => {
    state.placeSearch = { ...state.placeSearch, ...patch };
    core.notify();
  };
  const setLocation = (patch) => {
    state.weatherLocation = { ...state.weatherLocation, ...patch };
    core.notify();
  };

  return {
    ...translationState(core),
    /** Puts the closed panel's strip away too, or brings it back. Remembered in this browser. */
    hideSidePanel(isHidden = true) {
      prefs.set('railHidden', Boolean(isHidden));
      if (isHidden && state.panel.isOpen) remember(false);
      void change({ railHidden: Boolean(isHidden), ...(isHidden ? { isOpen: false } : {}) });
    },
    togglePanel(force) {
      const isOpen = typeof force === 'boolean' ? force : !state.panel.isOpen;
      remember(isOpen);
      // Counts the times the person closed it, so that what plays does not open it again behind their back.
      const closed = isOpen || !state.panel.isOpen ? {} : { closedByPerson: (state.panel.closedByPerson || 0) + 1 };
      void change({ isOpen, ...closed, ...(!room || room === 'phone' ? {} : { opensByItself: isOpen }) });
    },
    /** The same choice, made in Settings. There the page stays in sight on a phone. */
    setPanelChoice(opensByItself) {
      core.showPanelView({ opensPanel: opensByItself });
      core.notify();
    },
    /** A window that gets narrower closes the panel. One that gets wider has it again as it was. @param {string} next   One of ROOMS */
    fitPanel(next) {
      if (next === room) return;
      if (room === null) {
        room = next;
        return void change({ isOpen: next === 'phone' ? visibility.phone === true : state.panel.opensByItself });
      }
      const isWider = ROOMS.indexOf(next) > ROOMS.indexOf(room);
      wasOpen[room] = state.panel.isOpen;
      room = next;
      void change({ isOpen: isWider && (wasOpen[next] ?? (next === 'wide' && state.panel.opensByItself)) });
    },
    openPanel(tab, { rememberChoice = false, requestSummary } = {}) {
      if (tab === 'tracking' && !state.server?.tracking && !hasTrackingContent(state)) return;
      // Focus covers the side panel, so Ask opens inside Focus.
      if (tab === 'ask' && state.focus?.isOpen) return core.showFocusAsk();
      if (tab === 'summary' && requestSummary) {
        state.summaryRequest = { id: requestSummary };
        // Asked for, so also open above the item, whatever the person chose for every item.
        state.summaryShown = requestSummary;
      }
      const clearTranscript = tab !== 'summary' ? { transcriptId: null } : {};
      if (rememberChoice) {
        prefs.set('panelView', tab);
        // A phone sheet can be opened temporarily by the launcher. Picking a tab
        // in that sheet is an explicit choice to keep it open in this browser.
        if (room === 'phone' || !state.panel.isOpen) remember(true);
      }
      if (rememberChoice && !state.panel.isOpen) {
        if (room && room !== 'phone') return void change({ tab, isOpen: true, opensByItself: true, ...clearTranscript });
      }
      void change({ tab, isOpen: true, ...clearTranscript });
    },
    openTranscriptPanel(id) {
      if (!id) return;
      if (room && room !== 'phone' && !state.panel.isOpen) {
        return void change({ tab: 'summary', isOpen: true, opensByItself: true, transcriptId: id });
      }
      void change({ tab: 'summary', isOpen: true, transcriptId: id });
    },
    editGlance() {
      void change({ editing: !state.panel.editing });
    },
    setWidgetOption(id, key, value) {
      const widgetOptions = { ...state.panel.widgetOptions, [id]: { ...state.panel.widgetOptions[id], [key]: value } };
      prefs.set('glanceWidgetOptions', widgetOptions);
      void change({ widgetOptions });
    },
    resetGlance() {
      localGlance = { order: [], folded: state.panel.folded };
      return change({ order: [] });
    },
    toggleQuickNote(id) {
      const { openNotes } = state.panel;
      void change({ openNotes: openNotes.includes(id) ? openNotes.filter((other) => other !== id) : [...openNotes, id] });
    },
    /** Its button says so for a moment. */
    markQuickNoteCopied(id) {
      clearTimeout(copiedTimer);
      void change({ copiedNote: id });
      copiedTimer = setTimeout(() => void change({ copiedNote: '' }), 1500);
    },
    foldWidget: (id) => change({ folded: state.panel.folded.includes(id) ? state.panel.folded.filter((other) => other !== id) : [...state.panel.folded, id] }),
    removeWidget: (id) => change({
      order: state.panel.order.filter((other) => other !== id),
      ...(state.panel.inlineWidget === id ? { inlineWidget: null, clockQuery: '', clockIndex: 0 } : {}),
    }),
    // One the person adds shows, with a word about what will appear, until they choose "When useful" (Test 7, B9).
    addWidget: async (id) => {
      if (state.panel.order.includes(id) || !widgetsFor(state).some((widget) => widget.id === id)) return false;
      if (!state.panel.widgetOptions[id]?.visibility) core.actions.setWidgetOption(id, 'visibility', 'Always');
      return change({ order: [...state.panel.order, id] });
    },
    /** Puts a widget before another one, or at the end. */
    placeWidget(id, beforeId) {
      const order = state.panel.order.filter((other) => other !== id);
      const at = order.indexOf(beforeId);
      order.splice(at < 0 ? order.length : at, 0, id);
      return change({ order });
    },
    moveWidget(id, delta) {
      const { order } = state.panel;
      const next = order.indexOf(id) + delta;
      if (next < 0 || next >= order.length) return undefined;
      const moved = order.filter((other) => other !== id);
      moved.splice(next, 0, id);
      return change({ order: moved });
    },

    /** A city or a day. Who adds one wants to see it, so its section comes too. @param {'clocks' | 'countdowns'} widget */
    async addToWidget(widget, entry) {
      const current = Array.isArray(state.server.brief.choices[widget]) ? state.server.brief.choices[widget] : [];
      await core.actions.chooseForBrief({ [widget]: [...current, entry] });
      await core.actions.addWidget(widget);
    },
    openWidgetInline(id) {
      if (!['clocks', 'countdowns'].includes(id) || state.isReadOnly) return;
      const folded = state.panel.folded.includes(id) ? state.panel.folded.filter((other) => other !== id) : state.panel.folded;
      void change({ inlineWidget: id, clockQuery: '', clockIndex: 0, ...(folded !== state.panel.folded ? { folded } : {}) });
    },
    closeWidgetInline() {
      if (!state.panel.inlineWidget) return;
      void change({ inlineWidget: null, clockQuery: '', clockIndex: 0 });
    },
    typeClockQuery(query) {
      void change({ clockQuery: String(query || ''), clockIndex: 0 });
    },
    moveClockChoice(delta, total) {
      if (!total) return;
      const next = (state.panel.clockIndex + delta + total) % total;
      void change({ clockIndex: next });
    },
    /** @param {{ isStill?: boolean }} [options]   Without motion, a word says that it worked */
    async waterTree({ isStill = false } = {}) {
      const before = stageOf(state.server.brief.bonsai.tended);
      // The word comes after the drink.
      const [answer] = await Promise.all([core.callBrief('water'), new Promise((resolve) => setTimeout(resolve, isStill ? 0 : POUR_MS))]);
      if (!answer) return;
      state.bonsaiNote = stageOf(state.server.brief.bonsai.tended) > before ? 'A new branch' : isStill ? 'Watered' : '';
      if (!state.bonsaiNote) return;
      core.notify();
      setTimeout(() => {
        state.bonsaiNote = '';
        core.notify();
      }, 5000);
    },
    async findPlaces(name) {
      const text = typeof name === 'string' ? name.trim() : '';
      if (text.length < 2) {
        setSearch({ isBusy: false, results: null, problem: 'Type at least two letters of a place name.' });
        return;
      }
      setSearch({ isBusy: true, results: null, problem: '' });
      const answer = await core.callBrief('places', { name: text });
      if (Array.isArray(answer?.places)) setSearch({ isBusy: false, results: answer.places, problem: '' });
      else setSearch({ isBusy: false, results: null, problem: 'Could not look up places right now.' });
    },
    /** @param {any | null} place */
    async choosePlace(place) {
      setSearch({ isBusy: false, results: null, problem: '' });
      setLocation({ problem: '', ...(place ? {} : { wasSetHere: false }) });
      await core.actions.chooseForBrief({ place });
      if (place) await core.actions.addWidget('weather');
    },
    /** Asks the browser for a rough location on click, rounds to one decimal (~10 km) before sending, and saves it. */
    async useMyLocation() {
      if (state.weatherLocation.isBusy) return false;
      const geo = globalThis.navigator?.geolocation;
      if (!geo?.getCurrentPosition) {
        setLocation({ isBusy: false, problem: 'Location isn’t available in this browser. Choose a place instead.' });
        return false;
      }
      setLocation({ isBusy: true, problem: '' });
      try {
        const position = await new Promise((resolve, reject) => {
          geo.getCurrentPosition(resolve, reject, { enableHighAccuracy: false, timeout: 10_000, maximumAge: 300_000 });
        });
        const latitude = Math.round(position.coords.latitude * 10) / 10;
        const longitude = Math.round(position.coords.longitude * 10) / 10;
        if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
          setLocation({ isBusy: false, problem: 'Couldn’t read your location. Choose a place instead.' });
          return false;
        }
        const answer = await core.callBrief('location', { latitude, longitude });
        if (!answer?.place) {
          setLocation({ isBusy: false, problem: 'Couldn’t save your location. Try again or choose a place.' });
          return false;
        }
        setSearch({ results: null });
        setLocation({ isBusy: false, problem: '', wasSetHere: true });
        await core.actions.addWidget('weather');
        return true;
      } catch (err) {
        const code = err?.code;
        const problem = code === 1
          ? 'Location wasn’t shared. Choose a place instead.'
          : code === 3
            ? 'Couldn’t get your location in time. Try again or choose a place.'
            : 'Location isn’t available right now. Choose a place instead.';
        setLocation({ isBusy: false, problem });
        return false;
      }
    },
  };
}
