/** Actions and forms for the Tracking panel and Brief delivery rows. */
import { openReaderLink } from '../../reader/linkReader.js';
import { openMenu } from '../../shared/menu.js';
import { isNarrow } from '../../shared/widths.js';
import { trackSiteLabel } from './views.js';
import { TRACKING_WORDS } from './words.js';

export const trackingActions = {
  'tracking-open-panel'({ store, id }) {
    store.openPanel('tracking');
    if (id) store.trackingSelect(id);
  },
  'tracking-refresh': ({ store }) => void store.trackingRefresh(true),
  'tracking-toggle-delivered': ({ store }) => store.trackingToggleDelivered(),
  'tracking-toggle-receipts': ({ store }) => store.trackingToggleReceipts(),
  'tracking-more-receipts': ({ store }) => store.trackingMoreReceipts(),
  'tracking-toggle-returns': ({ store }) => store.trackingToggleReturns(),
  'tracking-copy-code': ({ store, el, id }) => store.trackingCopyPickupCode(el?.dataset?.code || '', id || ''),
  'tracking-clear-delivered': ({ store }) => void store.trackingClearDelivered(),
  'tracking-open-mail': ({ store, id }) => void store.trackingOpenMail(id, { isNarrow: isNarrow() }),
  'tracking-received': ({ store, id }) => void store.trackingMarkReceived(id),
  'tracking-not-arrived': ({ store, id }) => void store.trackingNotArrived(id),
  'tracking-hide': ({ store, id }) => void store.trackingHide(id),
  'tracking-undo': ({ store, id }) => void store.trackingUndo(id),
  'tracking-dismiss-undo': ({ store }) => store.trackingDismissUndo(),
  'tracking-cancel-rename': ({ store }) => store.trackingCancelRename(),
  'tracking-more'({ store, el, id }) {
    const cards = store.getState().server?.tracking?.cards || [];
    const card = cards.find((c) => c.id === id);
    if (!card) return;
    const trackURL = card.tracker?.trackURL;
    const trackSite = trackURL ? trackSiteLabel(trackURL) : '';
    const needsChoice = /needs a delivery choice/i.test(card.tracker?.status || '');
    openMenu(el, [
      ...(needsChoice ? [{ label: TRACKING_WORDS.menuOpenMail, icon: 'mail', act: () => void store.trackingOpenMail(id, { isNarrow: isNarrow() }) }] : []),
      ...(card.probablyDelivered || (!card.delivered && !needsChoice) ? [{ label: TRACKING_WORDS.menuMarkDelivered, icon: 'check', act: () => void store.trackingMarkReceived(id) }] : []),
      ...(card.probablyDelivered ? [{ label: TRACKING_WORDS.notArrived, icon: 'refresh', act: () => void store.trackingNotArrived(id) }] : []),
      { label: TRACKING_WORDS.menuHide, icon: 'close', act: () => void store.trackingHide(id) },
      ...(trackURL ? [{ label: TRACKING_WORDS.trackOnSite(trackSite), icon: 'external', act: () => { openReaderLink(trackURL, { newTab: true }); } }] : []),
      ...(!needsChoice ? [{ label: TRACKING_WORDS.menuOpenMail, icon: 'mail', act: () => void store.trackingOpenMail(id, { isNarrow: isNarrow() }) }] : []),
      { label: TRACKING_WORDS.menuRename, icon: 'pencil', act: () => store.trackingStartRename(id) },
      { label: TRACKING_WORDS.menuNotADelivery, icon: 'close', act: () => void store.trackingNotADelivery(id, card.tracker?.sender || '') },
    ], card.title);
  },
};

export const trackingForms = {
  'tracking-rename-form'({ store, form }) {
    const id = form.dataset.id;
    const input = form.querySelector('input[name="name"]');
    if (!id || !input) return;
    void store.trackingRename(id, input.value);
  },
};
