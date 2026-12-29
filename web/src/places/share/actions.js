/**
 * The presses of the Share sheet. What posts, writes a mail or leaves the page goes only on a press of the person
 * themselves: a press that a program makes on the page (`isTrusted` false) does nothing.
 */
import { startShareMail } from '../mail/composeActions.js';
import { countOf } from '../social/views.js';
import { accountOf, canShare } from './views.js';

const byPerson = (work) => (context) => void (context.event?.isTrusted && work(context));
const focus = (root, selector) => root?.querySelector(selector)?.focus({ preventScroll: true });
const itemIn = (state, id) => state.items.find((one) => one.id === id) || (state.selectedItem?.id === id ? state.selectedItem : null);

/** The item as it is now: it can have become private since the sheet was opened. */
function shareNow(store) {
  const state = store.getState();
  const open = state.share.open;
  const share = open && canShare(state, itemIn(state, open.id));
  if (!share) store.closeShare();
  return share;
}

export const shareActions = {
  'share-close'({ store, el, event }) {
    // A press inside the sheet reaches the backdrop too. Only one on the backdrop itself closes it.
    if (el?.matches?.('.modal-backdrop') && event.target !== el) return;
    store.closeShare();
  },
  'share-back'({ store, root }) {
    store.backToShare();
    queueMicrotask(() => focus(root, '.share-choice'));
  },
  'share-connect'({ store }) {
    store.closeShare();
    store.openSetting('feed.socialAccounts');
  },
  'share-mail': byPerson(({ store, root }) => {
    const share = shareNow(store);
    if (!share) return;
    store.closeShare();
    void startShareMail({ store, root, ...share });
  }),
  'share-compose': byPerson(({ store, el, root }) => {
    if (!shareNow(store)) return;
    store.writeSharePost(el.dataset.network);
    queueMicrotask(() => {
      const box = root?.querySelector('#share-post-text');
      box?.focus({ preventScroll: true });
      // Before the link, where the person's words go.
      box?.setSelectionRange(0, 0);
    });
  }),
  'share-send': byPerson(async ({ store, root }) => {
    await store.sendSharePost();
    queueMicrotask(() => focus(root, '.share-dialog [data-share-focus]'));
  }),
  'share-copy': byPerson(async ({ store }) => {
    const share = shareNow(store);
    if (!share) return;
    store.closeShare();
    try {
      await navigator.clipboard.writeText(share.url);
      store.showNotice('Link copied');
    } catch {
      store.showNotice('Couldn’t copy the link. Open the original to copy it from your browser.');
    }
  }),
  /** The share of the browser or the computer. It has to be asked for within the press. */
  'share-system': byPerson(({ store }) => {
    const share = shareNow(store);
    if (!share) return;
    const asked = navigator.share({ title: share.title, url: share.url });
    store.closeShare();
    // Closing that window without choosing is no problem to report.
    void asked.catch((err) => err?.name !== 'AbortError' && store.showNotice('Couldn’t open the share window.'));
  }),
};

export const shareTyping = {
  'share-post-text'({ store, el }) {
    store.typeSharePost(el.value);
    const state = store.getState();
    const account = accountOf(state, state.share.open?.network);
    const composer = el.closest('.share-composer');
    if (!account || !composer) return;
    const { words, isOver, canSend } = countOf(el.value, account);
    const count = composer.querySelector('.social-count');
    count.textContent = words;
    count.classList.toggle('is-over', isOver);
    composer.querySelector('[data-action="share-send"]').disabled = !canSend;
  },
};
