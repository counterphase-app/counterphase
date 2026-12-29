/**
 * The presses under a post. Like, boost and Send go only on a press of the person themselves: a press that a program makes
 * on the page (`isTrusted` false), such as an agent's, does nothing.
 */
import { accountFor, countOf } from './views.js';

const press = (kind) => ({ store, id, event }) => {
  if (event?.isTrusted) void store.pressSocial(id, kind);
};

export const socialActions = {
  'social-like': press('like'),
  'social-boost': press('boost'),
  'social-reply'({ store, id, el, root }) {
    const where = el.closest('.social-acts')?.dataset.where;
    store.toggleSocialReply(id, where);
    // Ready to write after what is there already, such as the name of whom a Mastodon reply answers.
    if (typeof requestAnimationFrame !== 'function') return;
    requestAnimationFrame(() => {
      const box = root?.querySelector('#social-reply-text');
      box?.focus({ preventScroll: true });
      box?.setSelectionRange(box.value.length, box.value.length);
    });
  },
  'social-reply-cancel': ({ store }) => store.closeSocialReply(),
  'social-reply-send'({ store, id, event }) {
    if (event?.isTrusted) void store.sendSocialReply(id);
  },
};

export const socialTyping = {
  'social-reply-text'({ store, el }) {
    store.typeSocialReply(el.value);
    const state = store.getState();
    const account = accountFor(state, state.items.find((one) => one.id === el.dataset.id));
    const composer = el.closest('.social-composer');
    if (!account || !composer) return;
    const { words, isOver, canSend } = countOf(el.value, account);
    const count = composer.querySelector('.social-count');
    count.textContent = words;
    count.classList.toggle('is-over', isOver);
    composer.querySelector('[data-action="social-reply-send"]').disabled = !canSend;
  },
};
