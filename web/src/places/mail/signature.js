/** The signature in a mail that is being written: which one it is, the text without it, and the one line that suggests one. */
import { isSignOff, signAgain, signText, splitSignature } from '../../shared/mail-signature.js';
import { accountsOf } from './list.js';
import { escapeHtml } from '../../shared/html.js';

export const accountWith = (state, source) => accountsOf(state).find((account) => account.source === source);
/** The account's own, or the name for every account. */
export const savedSignature = (state, source) => accountWith(state, source)?.signature || state.server?.mail?.settings?.signAs || '';
/** What is added to a mail from this account: nothing while the switch is off. */
export const signatureFor = (state, source) => (state.server?.mail?.settings?.signsMail === false ? '' : savedSignature(state, source));

export const signedParts = (state, one, text = one.fields.text) => splitSignature(text || '', savedSignature(state, one.fields.account));

/** What the person or their agent wrote. This is all that a model gets of a draft. */
export function withoutSignature(state, one, text = one?.fields?.text || '') {
  if (!one) return text;
  const { body, tail } = signedParts(state, one, text);
  return tail ? body.trimEnd() : text;
}
/** A signature on its own is no text yet. */
export const hasOwnText = (state, one) => Boolean(withoutSignature(state, one).trim());

/** A new text for this draft, signed as the draft is: a signature that was there stays, and one that was taken out stays out. */
export function signedText(state, one, text) {
  const was = signedParts(state, one);
  if (was.tail) return signAgain(text, was);
  // A draft from before is left as it was, unless it ends where a name belongs.
  if (one.fields.unsigned || (one.isOlder && !isSignOff(text.trimEnd().split('\n').at(-1)))) return text;
  return signText(text, signatureFor(state, one.fields.account));
}

/** The text after the From account changed. Null when it stays as it is. */
export function resigned(state, one, account) {
  const next = signatureFor(state, account);
  const { body, tail } = signedParts(state, one);
  if (tail) return next ? (body.trim() ? body + next : signText('', next)) : body.trimEnd();
  return one.fields.unsigned || !next ? null : signText(one.fields.text, next);
}

/** Once for each account, while a mail from it is written. Nothing is added before the person says so. */
export function renderSignatureIdea(state, id) {
  const one = state.mail.drafts[id];
  if (!one || state.isReadOnly || one.isAsked || !['draft', 'refused'].includes(one.draft.state)) return '';
  const account = accountWith(state, one.fields.account);
  if (!account?.signatureIdea || account.signatureAsked || savedSignature(state, account.source) || state.server.mail.settings?.signsMail === false) return '';
  const press = (action, label) => `<button type="button" class="text-btn" data-action="${action}" data-id="${escapeHtml(id)}">${label}</button>`;
  return `<p class="signature-idea" data-key="signature-idea-${escapeHtml(id)}"><span>Sign as “${escapeHtml(account.signatureIdea)}”?</span> ${press('signature-use', 'Use')} · ${press('signature-change', 'Change')} · ${press('signature-later', 'Not now')}</p>`;
}

export const signatureActions = {
  'signature-use'({ store, id }) {
    const state = store.getState();
    const source = state.mail.drafts[id]?.fields.account;
    const idea = accountWith(state, source)?.signatureIdea;
    if (idea) void store.setSignature(accountsOf(state).length > 1 ? source : '', { text: idea }, { draft: id });
  },
  'signature-change'({ store, id }) {
    void store.saveDrafts();
    const source = store.getState().mail.drafts[id]?.fields.account;
    if (source) store.openSetting('mail.signAs');
  },
  'signature-later'({ store, id }) {
    const source = store.getState().mail.drafts[id]?.fields.account;
    if (source) void store.setSignature(source, { asked: true });
  },
  /** In Settings. */
  'mail-signature-use'({ store, el }) {
    const state = store.getState();
    const idea = accountWith(state, el.dataset.account)?.signatureIdea;
    if (idea) void store.setSignature(accountsOf(state).length > 1 ? el.dataset.account : '', { text: idea });
  },
  'mail-signature-switch': ({ store, el }) => void store.setSignature('', { on: el.getAttribute('aria-checked') !== 'true' }),
};
