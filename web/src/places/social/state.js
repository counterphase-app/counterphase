/**
 * Liking, boosting and replying, on the page. Only the server can send, and only these presses ask it to.
 */
import { replyLength } from '../../shared/postActions.js';
import { accountFor, doneOf, limitOf, mentionOf, VERBS } from './views.js';

export function socialSlice(core) {
  const { state, own, isServer } = core;
  state.social = {
    /** What a press says before the server has answered. */
    pressed: {},
    busy: {},
    notes: {},
    /** The one open reply: `{ id, where }`. */
    open: null,
    /** What is typed, by item. It stays when the box is closed or the send fails. */
    drafts: {},
  };

  const set = (patch) => {
    state.social = { ...state.social, ...patch };
    core.notify();
  };
  const without = (record, key) => {
    const { [key]: _gone, ...rest } = record;
    return rest;
  };
  const note = (id, words) => set({ notes: words ? { ...state.social.notes, [id]: words } : without(state.social.notes, id) });
  const call = (path, payload) => own.activeAdapter.callFeature(path, payload);

  function setDone(id, done) {
    const accounts = state.server.socialActions;
    state.server = { ...state.server, socialActions: { ...accounts, done: { ...accounts.done, [id]: done } } };
  }

  return {
    /** @param {string} id @param {'like' | 'boost'} kind */
    async pressSocial(id, kind) {
      const item = core.getState().items.find((one) => one.id === id);
      const account = item && accountFor(core.getState(), item);
      const key = `${id}:${kind}`;
      if (!isServer || !account || state.social.busy[key]) return;
      const field = kind === 'like' ? 'liked' : 'boosted';
      const on = !doneOf(core.getState(), id)[field];
      set({ pressed: { ...state.social.pressed, [key]: on }, busy: { ...state.social.busy, [key]: true }, notes: without(state.social.notes, id) });
      let problem = '';
      try {
        const answer = await call('/api/social-actions/act', { id, kind, on });
        setDone(id, { liked: answer.liked, boosted: answer.boosted });
      } catch (err) {
        const verb = VERBS[account.network][kind];
        problem = `Couldn’t ${on ? verb.on : verb.off} this. ${err.message}`;
      }
      set({ pressed: without(state.social.pressed, key), busy: without(state.social.busy, key), notes: problem ? { ...state.social.notes, [id]: problem } : state.social.notes });
    },

    /** Opens the reply box under this post, or closes it. */
    toggleSocialReply(id, where) {
      if (state.social.open?.id === id && state.social.open.where === where) return set({ open: null });
      const item = core.getState().items.find((one) => one.id === id);
      const account = item && accountFor(core.getState(), item);
      if (!account) return;
      const draft = state.social.drafts[id] || { text: mentionOf(item, account), key: crypto.randomUUID(), isSending: false, problem: '' };
      set({ open: { id, where }, drafts: { ...state.social.drafts, [id]: draft }, notes: without(state.social.notes, id) });
    },

    closeSocialReply: () => set({ open: null }),

    /** Each keystroke. The page changes the count itself, so nothing else is drawn again. */
    typeSocialReply(text) {
      const draft = state.social.open && state.social.drafts[state.social.open.id];
      if (draft) Object.assign(draft, { text });
    },

    async sendSocialReply(id) {
      const draft = state.social.drafts[id];
      const item = core.getState().items.find((one) => one.id === id);
      const account = item && accountFor(core.getState(), item);
      if (!isServer || !draft || !account || draft.isSending) return;
      const text = draft.text.trim();
      if (!text || replyLength(text, account.network, account.urlCharacters) > limitOf(account)) return;
      const change = (patch) => set({ drafts: { ...state.social.drafts, [id]: { ...state.social.drafts[id], ...patch } } });
      change({ isSending: true, problem: '' });
      try {
        await call('/api/social-actions/reply', { id, text, draft: draft.key });
      } catch (err) {
        change({ isSending: false, problem: err.message });
        return;
      }
      set({ drafts: without(state.social.drafts, id), open: state.social.open?.id === id ? null : state.social.open });
      note(id, 'Reply sent.');
    },
  };
}
