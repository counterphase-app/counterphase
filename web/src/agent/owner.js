/**
 * Whose words stand in a part of the page. Words that belong to something private, or of which nobody knows whose they
 * are, are never described. The server checks every item and account again, through the agents' door.
 */

/** Never part of a description, whatever is in it: windows, the set-up, what the person decides about agents and accounts, the agent's own places,
 * the private journal, and messages between the person and agents (one agent never reads another's). */
export const CLOSED = 'dialog, [data-part="start"], [data-part="notice"], [data-part="dialog"], .project-chooser, .suggestions, .settings, .settings-main, .labels-section, .is-local-only, .panel-body.is-ask, .ask-foot, .ask-head, .agent-bar, .dictation, .pop, [data-closed], .journal-card, .journal-page, .journal-form, .journal-lightbox, [class*="msg-"], [id^="msg-"], .agent-sessions, .agent-session-row, .session-need, .agent-sessions-settings, .alg-people, .alg-people-list, .alg-people-suggestions, .why-people-link, .alg-goals, .alg-overrides, .alg-goal-preview, .dll-form';
/** Places whose words are Counterphase's own: names of places, headings and buttons. What others wrote in them has an owner of its own. */
const OWN_WORDS = '[data-part="menu"], [data-part="tabs"], .list-head, .pills, .page-end, .panel-tabs, #cal-line-form, .quick-note, .note-composer';
/** In the open item everything is of that item. */
const OPEN_ITEM = '.detail-col, [data-part="focus"]';

/** Where a sign-in code, a sign-in link or a pickup code is shown by itself: private, though the mail around it is not. */
export const CODES = '.mail-codes, .ichip.is-code, .ichip.is-link, .pickup-qr, [data-secret]';
/** The text of an open mail. It is private as a whole when the mail holds one of these. */
const MAIL_TEXT = '.detail-col .detail-body, [data-part="focus"] .mail-text';

/** A key that Counterphase made itself, such as `month` or `brief:picks`. */
const OWN_KEY_RE = /^[a-z][a-z.:-]{0,40}$/;

/**
 * @typedef {{ is: 'own' } | { is: 'item', id: string } | { is: 'draft', id: string, account: string, reply?: string } | { is: 'private' } | { is: 'unknown' }} Owner
 */
const PRIVATE = Object.freeze({ is: 'private' });
const UNKNOWN = Object.freeze({ is: 'unknown' });
const OWN = Object.freeze({ is: 'own' });

/** @param {any} state @param {string} id @returns {Owner | null}   Null for an id of nothing that is here */
export function ownerOfId(state, id) {
  const draft = state.mail?.drafts?.[id];
  if (draft) {
    const account = draft.fields.account || draft.draft.account;
    const isNoAiAccount = Boolean(account && (state.server?.mail?.list || []).some(({ source, ai }) => source === account && ai !== 'agent'));
    const reply = draft.draft.reply?.id;
    const answered = reply && ownerOfId(state, reply);
    const isPrivate = Boolean(draft.draft.private) || isNoAiAccount || answered?.is === 'private';
    return isPrivate ? PRIVATE : { is: 'draft', id, account, ...(reply ? { reply } : {}) };
  }
  const item = [...state.items, state.selectedItem, ...(state.visibleItems || [])].find((one) => one && (one.id === id || (one.extra?.event && one.extra.event === id)));
  return item ? (item.private ? PRIVATE : { is: 'item', id: item.id }) : null;
}

/** @param {Element} el @param {any} state @returns {Owner} */
export function ownerOf(el, state) {
  if (el.closest(CODES)) return PRIVATE;
  const mail = el.closest(MAIL_TEXT) && state.selectedItem?.mail;
  if (mail && (mail.signInCode || mail.signInLink || mail.pickupCode)) return PRIVATE;
  if (el.closest(CLOSED)) return UNKNOWN;
  const compose = el.closest('.compose');
  if (compose) return ownerOfId(state, /** @type {HTMLElement | null} */ (compose.querySelector('[data-id]'))?.dataset.id || '') || UNKNOWN;
  // An event that is being changed, or a new one.
  if (el.closest('.cal-form')) return state.calendar.card?.id ? ownerOfId(state, state.calendar.card.id) || UNKNOWN : OWN;
  for (let at = /** @type {HTMLElement | null} */ (el.closest('[data-id]')); at; at = /** @type {HTMLElement | null} */ (at.parentElement?.closest('[data-id]'))) {
    const { id = '' } = at.dataset;
    const owner = ownerOfId(state, id);
    if (owner) return owner;
    if (!OWN_KEY_RE.test(id)) return UNKNOWN;
  }
  if (el.closest(OWN_WORDS)) return OWN;
  if (el.closest('.detail-col.is-writing')) return ownerOfId(state, state.mail?.writing || state.mail?.expanded || '') || UNKNOWN;
  const item = el.closest(OPEN_ITEM) && state.selectedItem;
  return item ? ownerOfId(state, item.id) || UNKNOWN : UNKNOWN;
}

const escaped = (one) => one.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/**
 * A code, sign-in link or pickup code that a mail on the page holds, taken out of words wherever they stand: a row of a
 * list shows the mail's own first line, and that line can be the code. Also when it is read out digit by digit.
 * @param {string} words @param {any} state
 */
export function withoutHeld(words, state) {
  let out = words;
  for (const item of [...state.items, state.selectedItem, ...(state.visibleItems || [])]) {
    const { signInCode, signInLink, pickupCode } = item?.mail || {};
    for (const code of [signInCode, pickupCode, item?.activeParcel?.pickupCode]) {
      const signs = [...String(code || '').replace(/[\s-]/g, '')];
      if (signs.length) out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}])${signs.map(escaped).join('[\\s-]?')}(?![\\p{L}\\p{N}])`, 'giu'), 'private');
    }
    if (signInLink?.url) out = out.split(signInLink.url).join('private');
  }
  return out;
}

export const isOpen = (owner) => ['own', 'item', 'draft'].includes(owner.is);
