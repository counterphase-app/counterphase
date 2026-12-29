/**
 * Sharing an item: the sheet, and a new post to Bluesky or Mastodon. Only the server can post, and only a press of the
 * person asks it to. Nothing here opens by itself or with words that a program wrote.
 */
import { replyLength } from '../../shared/postActions.js';
import { limitOf } from '../social/views.js';
import { accountOf, canShare, NAMES } from './views.js';

export function shareSlice(core) {
  const { state, own, isServer } = core;
  state.share = {
    /** The one open sheet: `{ id, url, title, network, posted }`. `network` is '' while the choice is shown. */
    open: null,
    /** What is typed, by network and item. It stays when the sheet is closed or the post fails. */
    drafts: {},
  };

  const set = (patch) => {
    state.share = { ...state.share, ...patch };
    core.notify();
  };
  const itemOf = (id) => {
    const { items, selectedItem } = core.getState();
    return items.find((one) => one.id === id) || (selectedItem?.id === id ? selectedItem : null);
  };
  const change = (key, patch) => set({ drafts: { ...state.share.drafts, [key]: { ...state.share.drafts[key], ...patch } } });

  return {
    openShare(id) {
      const share = canShare(core.getState(), itemOf(id));
      if (share) set({ open: { id, ...share, network: '', posted: null } });
    },

    closeShare() {
      if (state.share.open) set({ open: null });
    },

    /** The composer of a new post to this network. The link is at the end, and the person writes before it. */
    writeSharePost(network) {
      const { open } = state.share;
      if (!open || !accountOf(core.getState(), network)) return;
      const key = `${network}:${open.id}`;
      const draft = state.share.drafts[key] || { text: `\n\n${open.url}`, key: crypto.randomUUID(), isSending: false, problem: '' };
      set({ open: { ...open, network, posted: null }, drafts: { ...state.share.drafts, [key]: draft } });
    },

    backToShare() {
      if (state.share.open) set({ open: { ...state.share.open, network: '', posted: null } });
    },

    /** Each keystroke. The page changes the count itself, so nothing else is drawn again. */
    typeSharePost(text) {
      const { open, drafts } = state.share;
      const draft = open?.network && drafts[`${open.network}:${open.id}`];
      if (draft) Object.assign(draft, { text });
    },

    async sendSharePost() {
      const { open, drafts } = state.share;
      if (!open?.network) return;
      const { id, network } = open;
      const key = `${network}:${id}`;
      const draft = drafts[key];
      const account = accountOf(core.getState(), network);
      if (!isServer || !draft || !account || draft.isSending) return;
      const text = draft.text.trim();
      if (!text || replyLength(text, network, account.urlCharacters) > limitOf(account)) return;
      const isShown = () => state.share.open?.id === id && state.share.open.network === network;
      change(key, { isSending: true, problem: '' });
      let answer;
      try {
        answer = await own.activeAdapter.callFeature('/api/social-actions/post', { id, network, text, draft: draft.key });
      } catch (err) {
        change(key, { isSending: false, problem: err.message });
        // Closed in the meantime: said once, and the words are there when it is opened again.
        if (!isShown()) core.actions.showNotice(`Not posted to ${NAMES[network]}. ${err.message}`);
        return;
      }
      const { [key]: _sent, ...rest } = state.share.drafts;
      const isStillShown = isShown();
      set({ drafts: rest, ...(isStillShown ? { open: { ...state.share.open, posted: { url: answer.url } } } : {}) });
      if (!isStillShown) core.actions.showNotice(`Posted to ${NAMES[network]}.`);
    },
  };
}
