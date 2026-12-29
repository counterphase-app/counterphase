/**
 * What rules on this computer recognised in a mail when it arrived (server/sign-in-codes.mjs, modules/mail/instant.mjs),
 * as the list and Just in show it: the code with Copy, the link to open, a ticket, a parcel.
 */
import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';

export const CODE_FRESH_MS = 15 * 60_000;
/** A link that confirms an address is usually good for a day. */
const CONFIRM_FRESH_MS = 24 * 3_600_000;
/** How long a copied code still says "Copied". */
export const COPIED_SHOW_MS = 4000;

export const isLinkFresh = (item, now) => Boolean(item.mail?.signInLink)
  && now - (item.publishedAt || 0) < (item.mail.signInLink.kind === 'verify' ? CONFIRM_FRESH_MS : CODE_FRESH_MS);

export const linkWords = (link) => (link.kind === 'verify' ? 'Confirm address' : 'Open sign-in link');

export const openLink = (link, id, className, words = linkWords(link)) => `<a class="${className}" data-key="link-${escapeHtml(id)}" href="${escapeHtml(link.url)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(new URL(link.url).hostname)}">${escapeHtml(words)}</a>`;

/** The code a row offers to copy: a sign-in code while it works, or the code of a parcel locker. */
export function codeToCopy(item, now = Date.now()) {
  if (item?.mail?.signInCode) return now - (item.publishedAt || 0) < CODE_FRESH_MS ? String(item.mail.signInCode) : '';
  return String(item?.mail?.pickupCode || item?.activeParcel?.pickupCode || '');
}

export function copyCode(store, id) {
  const code = codeToCopy(store.getState().items.find((one) => one.id === id));
  if (!code) return false;
  void globalThis.navigator?.clipboard?.writeText(code).catch(() => {});
  store.markCodeCopied(id);
  // It says "Copied" for a moment.
  setTimeout(() => store.markCodeCopied(id, store.getState().mail.copiedCodes[id] || Date.now()), COPIED_SHOW_MS + 50);
  return true;
}

/** `isSecret`: an agent that looks at the page is not told what is in it (agent/owner.js). */
const chip = (kind, inner, isSecret = false) => `<span class="ichip is-${kind}"${isSecret ? ' data-secret' : ''}>${inner}</span>`;

/** The one thing this mail was recognised as, or ''. @param {any} state @param {any} item */
export function instantChip(state, item, now = Date.now()) {
  const mail = item.mail || {};
  if ((mail.box || 'inbox') !== 'inbox') return '';
  const id = escapeHtml(item.id);
  const at = state.mail?.copiedCodes?.[item.id];
  const isCopied = Boolean(at) && now - at < COPIED_SHOW_MS;
  const copy = (words) => `<button type="button" class="ichip-act" data-action="mail-copy-code" data-id="${id}" aria-label="${isCopied ? 'Copied' : words}">${iconSvg(isCopied ? 'check' : 'copy', 14)}<span aria-live="polite">${isCopied ? 'Copied' : 'Copy'}</span></button>`;
  if (mail.signInCode) {
    const code = codeToCopy(item, now);
    return code ? chip('code', `Code <b>${escapeHtml(code)}</b>${copy('Copy code')}`) : chip('old', 'Code expired');
  }
  if (mail.signInLink) return isLinkFresh(item, now) ? chip('link', openLink(mail.signInLink, item.id, 'ichip-act')) : chip('old', 'Link expired');
  const pickup = codeToCopy(item, now);
  if (pickup) return chip('parcel', `Collection code <b>${escapeHtml(pickup)}</b>${copy('Copy collection code')}`, true);
  if (mail.ticket) return chip('ticket', escapeHtml(mail.ticket));
  if (mail.invitation) return chip('ticket', 'Invitation');
  const parcel = item.activeParcel;
  if (parcel) return chip('parcel', escapeHtml(parcel.status || 'Delivery'));
  return '';
}
