/** Which field the words are for. The page is drawn again while someone speaks, so a field is known by its name. */
const FIELDS = 'input[type="text"], input[type="search"], input:not([type]), textarea, mail-body-editor';

export const fieldOfMic = (mic) => (mic.dataset.mic ? mic.ownerDocument.getElementById(mic.dataset.mic) : mic.parentElement?.querySelector(FIELDS)) || null;

export const micOfField = (field) => field?.parentElement.querySelector('[data-mic]')
  || field?.closest('[data-draft-id]')?.querySelector('[data-mic="draft-text"]');

/** The field with the cursor, when it has a microphone. */
export function fieldWithCursor() {
  const field = document.activeElement;
  return field?.matches(FIELDS) && micOfField(field) ? field : null;
}

export const canWrite = (field) => Boolean(field?.isConnected && !field.readOnly && !field.disabled);

const RAW_FIELDS = new Set(['find-input', 'search-input']);
const NOTE_FIELDS = new Set(['quick-note', 'note-composer-title', 'note-composer-body', 'note-edit-title', 'note-edit-body', 'per-item-note-input']);

/** Never tidy search commands, passwords, code, or when the person chose "Exactly as I said it". */
export function shouldTidyField(field, state) {
  if (state?.dictation?.tidy === false) return false;
  if (!field) return false;
  if (field.type === 'password' || /password/i.test(field.autocomplete || '')) return false;
  if (field.dataset?.dictationMode === 'raw' || field.matches?.('.is-code, [data-code]') || field.closest?.('code, pre, [data-code]')) return false;
  if (field.type === 'search' || RAW_FIELDS.has(field.id)) return false;
  return true;
}

/** Whether dictated text in this field may be sent to the person's fast AI for a second pass. */
export function canAiPolishField(field, state) {
  if (!shouldTidyField(field, state)) return false;
  if (state?.server?.ai?.mode === 'off') return false;
  if (field.dataset?.noAi === 'true' || field.closest?.('[data-no-ai="true"]')) return false;
  // Notes stay off AI by default.
  if (NOTE_FIELDS.has(field.id) || field.closest?.('.passage-note')) return false;
  // Mail drafts: only when the account is open to the agent and the replied-to mail is not private.
  if (field.id === 'draft-text' || field.closest?.('.compose')) {
    const draftId = field.dataset?.id;
    const entry = draftId ? state?.mail?.drafts?.[draftId] : null;
    const accountSource = entry?.fields?.account || entry?.draft?.account;
    const accounts = state?.server?.mail?.list || [];
    const account = accounts.find(({ source }) => source === accountSource);
    if (account && account.ai !== 'agent') return false;
    const replyId = entry?.draft?.reply?.id;
    if (replyId) {
      const allMail = Object.values(state?.mail?.lists || {}).flatMap(({ items }) => items || []);
      const replied = allMail.find(({ id }) => id === replyId) || state?.items?.find?.(({ id }) => id === replyId);
      if (replied?.private) return false;
    }
  }
  return true;
}

function selectorOf(field) {
  if (field.dataset.draft) return `[data-draft="${CSS.escape(field.dataset.draft)}"]`;
  if (field.id) return `#${CSS.escape(field.id)}`;
  return null;
}

/** @param {HTMLInputElement | HTMLTextAreaElement} field */
export function followField(field) {
  const selector = selectorOf(field);
  // The same element can become the field of another item.
  return () => {
    if (field.isConnected && selectorOf(field) === selector) return field;
    return selector ? /** @type {typeof field | null} */ (document.querySelector(selector)) : null;
  };
}
