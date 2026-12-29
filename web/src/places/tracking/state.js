/** Client state slice for parcel tracking (side panel, Brief due-today rows, keyboard navigation). */
import { browserTimeZone } from '../brief/page.js';
import { buildTrackingModel } from '../mail/trackingRoute.js';

const RECEIPTS_PAGE = 25;

/** Navigable entries in panel order (folded groups stay out of the keyboard walk until opened). */
export function navigableCardsOf(state) {
  const model = buildTrackingModel(state);
  const t = state.tracking || {};
  return [
    ...model.today,
    ...model.onTheWay,
    ...model.bookings,
    ...(t.receiptsOpen ? model.receipts.slice(0, t.receiptsShown || RECEIPTS_PAGE) : []),
    ...(t.returnsOpen ? model.returns : []),
    ...(t.deliveredOpen ? model.delivered : []),
  ];
}

export function trackingSlice(core) {
  const { state, own, isServer } = core;
  let openingMail = 0;

  Object.assign(state, {
    tracking: {
      deliveredOpen: false,
      receiptsOpen: false,
      receiptsShown: RECEIPTS_PAGE,
      returnsOpen: false,
      copiedPickup: '',
      focused: false,
      selection: /** @type {string | null} */ (null),
      revealKey: /** @type {string | null} */ (null),
      renamingKey: /** @type {string | null} */ (null),
      undo: /** @type {{ id: string, label: string } | null} */ (null),
      notArrivedIds: /** @type {Set<string>} */ (new Set()),
      busy: false,
    },
  });

  const set = (patch) => {
    state.tracking = { ...state.tracking, ...patch };
  };

  function syncSelection() {
    const list = navigableCardsOf(state);
    if (state.tracking.selection && !list.some((c) => c.id === state.tracking.selection)) {
      set({ selection: list[0]?.id || null });
    }
  }

  async function callTracking(endpoint, body = {}) {
    if (!isServer || typeof own.activeAdapter.callFeature !== 'function') return null;
    set({ busy: true });
    core.notify();
    try {
      const answer = await own.activeAdapter.callFeature(`/api/tracking/${endpoint}`, body);
      if (answer?.tracking) {
        state.server = { ...state.server, tracking: answer.tracking };
      }
      if (answer?.undo !== undefined) {
        set({ undo: answer.undo });
      } else if (endpoint === 'undo') {
        set({ undo: null });
      }
      const snapshot = await own.activeAdapter.sync({ force: true });
      if (snapshot) core.applyServerSnapshot(snapshot);
      syncSelection();
      set({ busy: false });
      core.notify();
      return answer;
    } catch (err) {
      set({ busy: false });
      core.showServerProblem(err);
      return null;
    }
  }

  return {
    trackingToggleDelivered(force) {
      const next = typeof force === 'boolean' ? force : !state.tracking.deliveredOpen;
      set({ deliveredOpen: next });
      syncSelection();
      core.notify();
    },

    trackingToggleReceipts(force) {
      const next = typeof force === 'boolean' ? force : !state.tracking.receiptsOpen;
      set({ receiptsOpen: next, ...(next ? { receiptsShown: RECEIPTS_PAGE } : {}) });
      syncSelection();
      core.notify();
    },

    trackingMoreReceipts() {
      set({ receiptsOpen: true, receiptsShown: (state.tracking.receiptsShown || RECEIPTS_PAGE) + RECEIPTS_PAGE });
      core.notify();
    },

    trackingToggleReturns(force) {
      const next = typeof force === 'boolean' ? force : !state.tracking.returnsOpen;
      set({ returnsOpen: next });
      syncSelection();
      core.notify();
    },

    trackingCopyPickupCode(code, key) {
      const text = String(code || '').trim();
      if (!text) return;
      try {
        void navigator.clipboard?.writeText?.(text)?.catch?.(() => {});
      } catch {
        // Ignore clipboard unavailability in headless/unit environments.
      }
      set({ copiedPickup: key || text });
      core.notify();
      setTimeout(() => {
        if (state.tracking?.copiedPickup === (key || text)) {
          set({ copiedPickup: '' });
          core.notify();
        }
      }, 2500);
    },

    trackingFocusIn() {
      const list = navigableCardsOf(state);
      const selection = state.tracking.selection && list.some((c) => c.id === state.tracking.selection)
        ? state.tracking.selection
        : (list[0]?.id || null);
      set({ focused: true, selection });
      if (state.panel && (!state.panel.isOpen || state.panel.tab !== 'tracking')) {
        core.actions.openPanel?.('tracking');
      } else {
        core.notify();
      }
    },

    trackingLeave() {
      if (!state.tracking.focused) return;
      set({ focused: false });
      core.notify();
    },

    trackingSelect(key) {
      set({ selection: key || null });
      core.notify();
    },

    trackingClearReveal() {
      if (!state.tracking?.revealKey) return;
      set({ revealKey: null });
    },

    /** Reveal a mail routed behind "Orders and receipts" inside the Tracking panel (unfolding its group) and open it. */
    trackingRevealMail(mailId, { isNarrow = false } = {}) {
      if (!mailId) return false;
      const model = buildTrackingModel(state);
      const groups = [
        ['today', model.today],
        ['onTheWay', model.onTheWay],
        ['bookings', model.bookings],
        ['receipts', model.receipts],
        ['returns', model.returns],
        ['delivered', model.delivered],
      ];
      let found = null;
      let groupName = '';
      let foundIndex = -1;
      for (const [name, list] of groups) {
        const idx = list.findIndex((e) => e.mailId === mailId || e.id === mailId || e.mailIds?.includes(mailId));
        if (idx >= 0) {
          found = list[idx];
          groupName = name;
          foundIndex = idx;
          break;
        }
      }
      if (!found) return false;
      const patch = { focused: true, selection: found.id, revealKey: found.id };
      if (groupName === 'receipts') {
        patch.receiptsOpen = true;
        const needed = Math.ceil((foundIndex + 1) / RECEIPTS_PAGE) * RECEIPTS_PAGE;
        patch.receiptsShown = Math.max(state.tracking.receiptsShown || RECEIPTS_PAGE, needed);
      } else if (groupName === 'returns') {
        patch.returnsOpen = true;
      } else if (groupName === 'delivered') {
        patch.deliveredOpen = true;
      }
      set(patch);
      core.actions.openPanel?.('tracking');
      const prevListId = state.section === 'mail' && state.selectedId && state.selectedId !== mailId
        && state.mail?.directItem?.id !== state.selectedId
        ? state.selectedId
        : state.mail?.returnListId || null;
      const inbox = state.items.find((item) => item.id === mailId && item.kind === 'mail');
      if (inbox && state.mail) state.mail = { ...state.mail, directItem: inbox, returnListId: prevListId };
      core.actions.selectItem?.(mailId, { openMobile: isNarrow, reveal: false });
      return true;
    },

    trackingStep(delta) {
      const list = navigableCardsOf(state);
      if (!list.length) {
        set({ selection: null });
        core.notify();
        return;
      }
      const idx = list.findIndex((c) => c.id === state.tracking.selection);
      const next = idx < 0
        ? (delta > 0 ? 0 : list.length - 1)
        : Math.max(0, Math.min(list.length - 1, idx + delta));
      set({ focused: true, selection: list[next].id });
      core.notify();
    },

    trackingStartRename(key) {
      set({ renamingKey: key || null });
      core.notify();
    },

    trackingCancelRename() {
      if (!state.tracking.renamingKey) return;
      set({ renamingKey: null });
      core.notify();
    },

    async trackingRename(key, name) {
      set({ renamingKey: null });
      return callTracking('rename', { key, name });
    },

    trackingMarkReceived: (key) => callTracking('received', { key }),
    trackingNotArrived(key) {
      const hasCard = Boolean(state.server?.tracking?.cards?.some((c) => c.id === key));
      if (hasCard && isServer && typeof own.activeAdapter.callFeature === 'function') {
        return callTracking('not-arrived', { key });
      }
      const next = new Set(state.tracking.notArrivedIds || []);
      next.add(key);
      set({ notArrivedIds: next });
      syncSelection();
      core.notify();
      return Promise.resolve({ ok: true });
    },
    trackingHide: (key) => callTracking('hide', { key }),
    trackingClearDelivered: () => callTracking('clear-delivered', {}),
    trackingNotADelivery: (key, sender = '') => callTracking('not-a-delivery', { key, sender }),
    trackingUndo: (id = '') => callTracking('undo', { id: id || state.tracking.undo?.id || '' }),
    trackingDismissUndo() {
      set({ undo: null });
      core.notify();
    },
    trackingRefresh: (force = false) => callTracking('refresh', { force, timeZone: browserTimeZone() }),

    /** Open the exact message even when it is outside the loaded mailbox rows. */
    async trackingOpenMail(key, { isNarrow = false } = {}) {
      const request = ++openingMail;
      const tracker = state.server?.tracking?.cards?.find((card) => card.id === key)?.tracker;
      const unavailable = () => {
        core.actions.showMailMessage('Could not open the email. Try again or look for it in your mail app.');
        return false;
      };
      set({ focused: false });

      const closeSheet = () => {
        if (isNarrow && state.panel?.isOpen) core.actions.togglePanel(false);
      };

      // Mail-backed Tracking entries (bookings, receipts, orders without a parcel card) use the item id directly.
      const msgId = tracker?.msgId || key;
      const sourceId = tracker?.sourceId || '';
      if (!msgId) return unavailable();

      const inbox = state.items.find((item) => item.id === msgId && item.kind === 'mail'
        && (!item.mail?.box || item.mail.box === 'inbox')
        && (!sourceId || !item.mail?.account || item.mail.account === sourceId));
      if (inbox) {
        core.actions.openInPlace(msgId, { isNarrow, keepAccount: true });
        closeSheet();
        return true;
      }

      if (!tracker?.msgId) return unavailable();

      const adapter = own.activeAdapter;
      if (!isServer || typeof adapter.callFeature !== 'function') return unavailable();
      const { section, statusFilter, selectedId, mobileDetailOpen, panel } = state;
      const stillHere = () => request === openingMail && adapter === own.activeAdapter
        && section === state.section && statusFilter === state.statusFilter
        && selectedId === state.selectedId && mobileDetailOpen === state.mobileDetailOpen
        && panel?.isOpen === state.panel?.isOpen && panel?.tab === state.panel?.tab;
      const query = new URLSearchParams({ id: msgId, item: '1' });
      if (sourceId) query.set('source', sourceId);

      let result;
      try {
        result = await adapter.callFeature(`/api/mail/message?${query}`);
      } catch {
        return stillHere() ? unavailable() : false;
      }
      if (!stillHere()) return false;
      if (result?.item?.id !== msgId || !result.item.mail
          || (sourceId && result.item.mail.account !== sourceId)) return unavailable();
      const { item, ...detail } = result;
      if (!core.openTrackedMessage(item, detail, isNarrow, { keepAccount: true })) return unavailable();
      closeSheet();
      return true;
    },
  };
}
