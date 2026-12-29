import { quickReplies } from './replyBar.js';
/** Clicks, typing and keys while the person writes a mail. */
import { bindBodyEditor, insertComposeImage } from './bodyEditor.js';
import { isNarrow } from '../../shared/widths.js';
import { scrollInPane } from '../../shared/scroll.js';
import { missingPeople } from './compose.js';
import { recipientParts } from './people.js';
import { hasOwnText, signatureActions, signedText, withoutSignature } from './signature.js';

const focusOn = (root, selector) => {
  const field = root.querySelector(selector);
  field?.focus({ preventScroll: true });
  scrollInPane(field);
  return field;
};

function scrollComposerIntoView(sheet) {
  const reader = sheet?.closest?.('.route-mail-reader');
  if (!reader) return;
  const bounds = reader.getBoundingClientRect();
  const area = sheet.getBoundingClientRect();
  const top = Math.max(bounds.top + 12,
    Math.min(area.top, bounds.bottom - Math.min(area.height + 16, bounds.height - 16)));
  if (Math.abs(area.top - top) > 1) reader.scrollBy({ top: area.top - top });
}

function focusInComposer(root, selector) {
  const field = root.querySelector(selector);
  const sheet = field?.closest('.route-mail-reader .route-reply');
  if (!sheet) return focusOn(root, selector);
  field.focus({ preventScroll: true });
  scrollComposerIntoView(sheet);
  requestAnimationFrame(() => scrollComposerIntoView(sheet));
  return field;
}

/** Sending needs a real click, or the key that presses the button. A script in the page has neither. A program that steers the browser does. */
const byPerson = (work) => (context) => void (context.event?.isTrusted && work(context));

/** @param {{ store: any, id: string, root?: any, suggested?: number, all?: boolean }} options   `suggested` is the number of the reply to write in it */
export async function startAnswer({ store, id, root = document, suggested, all = false, short = false }) {
  const { drafts, details } = store.getState().mail;
  const one = drafts[details[id]?.answer];
  if (all || !one || (one.draft.isFresh && one.draft.reply?.all && !one.save)) await store.answerMail(id, { all });
  const answer = store.getState().mail.details[id]?.answer;
  store.revealDraft(answer);
  // A suggestion goes into the short reply; Write and Reply all open the full composer.
  store.shortReply(answer, short);
  if (!root.querySelector('#draft-text')) await Promise.resolve();
  if (all && root.querySelector('#draft-text')?.dataset.id !== answer) return;
  if (suggested !== undefined) store.suggestInDraft(id, suggested);
  const field = focusInComposer(root, '#draft-text');
  // Above the signature, or in the empty field.
  if (field && !hasOwnText(store.getState(), store.getState().mail.drafts[answer])) field.setSelectionRange(0, 0);
}
/** Where the person goes on in a mail that an agent wrote: the first empty field, or else after the last word. */
export function focusWritten({ store, id, root = document }) {
  const field = (name) => /** @type {any} */ (root.querySelector(`#draft-${name}[data-id="${CSS.escape(id)}"]`));
  const one = store.getState().mail.drafts[id];
  const text = field('text');
  if (!one || !text) return;
  // What they are typing somewhere else keeps the focus. A question that is on its way still stands in its box.
  const at = /** @type {any} */ (document.activeElement);
  const isAsked = at?.id === 'ask-input' && store.getState().ask?.isSending;
  if (!isAsked && at?.matches('input, textarea, mail-body-editor') && !at.closest('.compose') && at.value) return;
  const empty = ['to', 'subject'].find((name) => !one.fields[name]?.trim() && field(name));
  (empty ? field(empty) : text).focus({ preventScroll: true });
  if (empty) return;
  const end = withoutSignature(store.getState(), one, text.value).length;
  text.setSelectionRange(end, end);
}
export async function startMail({ store, root = document }) {
  const { mail } = store.getState();
  await store.writeMail(mail.account || undefined);
  focusOn(root, '#draft-to');
}

/** A new mail that shares a link: the title as the subject, an empty first line for the person, then the title and the link. */
export async function startShareMail({ store, title, url, root = document }) {
  store.setSection('mail');
  const before = store.getState().mail.writing;
  await store.writeMail(store.getState().mail.account || undefined);
  const state = store.getState();
  const id = state.mail.writing;
  // No new message, so nothing is written over the one that is open.
  if (!id || id === before) return;
  const text = signedText(state, state.mail.drafts[id], `\n\n${title}${title ? '\n' : ''}${url}`);
  store.changeDraft(id, { subject: title, text, marks: [] });
  queueMicrotask(() => focusInComposer(root, '#draft-text')?.setSelectionRange(0, 0));
}

export async function startForward({ store, id, root = document, withoutAttachments = false }) {
  if (await store.forwardMail(id, { withoutAttachments })) focusInComposer(root, '#draft-to');
}

export async function openReplyBar({ store, root = document, id, choice }, dictate = false) {
  const state = store.getState();
  const item = state.selectedItem?.id === id ? state.selectedItem : state.visibleItems.find((entry) => entry.id === id);
  if (!item?.mail || state.isReadOnly) return;
  if (!dictate) {
    const replies = quickReplies(state, item);
    if (!replies.some(({ index }) => index === choice)) return;
  }
  if (state.openedId !== id || state.selectedId !== id || (isNarrow() && !state.mobileDetailOpen)) {
    store.selectItem(id, { openMobile: isNarrow(), replyPreview: true });
  }
  await startAnswer({ store, root, id, suggested: dictate ? undefined : choice, short: !dictate });
  if (dictate) root.querySelector('.reply-dock #draft-text ~ [data-mic]')?.click();
}

function returnToReader(store, root, id, discard = false) {
  const one = store.getState().mail.drafts[id];
  if (!one) return;
  const { reply, forward } = one.draft;
  const action = forward ? 'mail-forward' : reply ? (reply.all ? 'mail-reply-all' : 'mail-answer') : 'mail-write';
  const focusBack = () => {
    if (!reply && !forward && isNarrow() && store.getState().mobileDetailOpen) store.closeMobileDetail();
    const control = (selector) => [...root.querySelectorAll(selector)].find(button => button.getClientRects().length);
    const focus = control(action === 'mail-write' ? '[data-action="mail-write"]' : `[data-mail-toolbar] [data-action="${action}"]`)
      || control('[data-mail-reply-menu]') || control('[data-mail-toolbar] [data-menu="item"]') || control('.reader-in');
    focus?.focus({ preventScroll: true });
    scrollInPane(focus);
  };
  if (discard) void store.binDraft(id).then(focusBack);
  else {
    store.dismissDraft(id);
    focusBack();
  }
}

const showRecipient = (field) => ({ store, root, id }) => {
  store.showRecipient(id, field);
  // The store redraws the composer in a microtask before the new field can take focus.
  queueMicrotask(() => focusOn(root, '#draft-' + field + '[data-id="' + CSS.escape(id) + '"]'));
};

export const composeActions = {
  ...signatureActions,
  'mail-forward': byPerson(startForward),
  'mail-forward-without-files': byPerson((context) => startForward({ ...context, withoutAttachments: true })),
  'mail-reply-all': byPerson((context) => startAnswer({ ...context, all: true })),
  'mail-quick-reply': byPerson((context) => openReplyBar({ ...context, choice: Number(context.el.dataset.n) })),
  'mail-reply-dictate': byPerson((context) => openReplyBar(context, true)),
  'mail-answer': (context) => void startAnswer(context),
  'mail-write': (context) => void startMail(context),
  'mail-close': ({ store, hooks }) => (hooks.back && isNarrow() ? hooks.back(() => store.closeMobileDetail()) : store.closeMail()),
  'draft-send': byPerson(({ store, id }) => store.sendDraft(id)),
  'draft-send-online': byPerson(({ store, id }) => store.sendDraft(id, { whenOnline: true })),
  'draft-send-archive': byPerson(({ store, id }) => store.sendDraft(id, { archive: true })),
  'draft-again': byPerson(({ store, id }) => store.sendDraft(id, { again: true })),
  'draft-unsend': ({ store, id }) => void store.unsendDraft(id),
  'draft-cancel': ({ store, id }) => void store.cancelQueuedDraft(id),
  'draft-look': ({ store, id }) => void store.settleDraft(id, 'look'),
  'draft-arrived': ({ store, id }) => void store.settleDraft(id, 'arrived'),
  'draft-close': ({ store, root, id }) => returnToReader(store, root, id),
  'draft-bin': ({ store, root, id, el }) => {
    if (hasOwnText(store.getState(), store.getState().mail.drafts[id])) el.closest('.compose')?.querySelector('.compose-discard')?.showModal();
    else returnToReader(store, root, id, true);
  },
  'draft-discard-confirm': byPerson(({ store, root, id, el }) => {
    el.closest('dialog')?.close();
    returnToReader(store, root, id, true);
  }),
  'draft-attach': ({ root }) => root.querySelector('#draft-file-input')?.click(),
  'draft-unattach': ({ store, id, el }) => void store.unattachFile(id, el.dataset.fileId),
  'draft-both': ({ store, id }) => void store.settleConflict(id, 'both'),
  'draft-theirs': ({ store, id }) => void store.settleConflict(id, 'theirs'),
  'draft-preview': byPerson(({ store, id }) => store.previewReply(id)),
  'draft-insert': byPerson(({ store, id, root }) => {
    store.insertReply(id);
    focusOn(root, '#draft-text');
  }),
  'draft-quote': ({ store, id }) => store.changeDraft(id, { hasQuote: !store.getState().mail.drafts[id].fields.hasQuote }),
  'draft-expand'({ store, id, root }) {
    store.expandReply(id, true);
    queueMicrotask(() => focusOn(root, '#draft-text'));
  },
  'draft-collapse'({ store, id, root }) {
    store.expandReply(id, false);
    queueMicrotask(() => focusInComposer(root, '#draft-text'));
  },
  'reply-box-fields': ({ store, id }) => store.toggleReplyFields(id),
  'assist-suggest': byPerson(({ store, id }) => void store.suggestReplies(id)),
  'assist-intent': byPerson(({ store, id, el }) => void store.writeReply(id, store.getState().mail.drafts[id]?.assist?.intents?.[Number(el.dataset.n)], { isWay: true })),
  'assist-style': byPerson(({ store, id, el }) => void store.restyleReply(id, el.dataset.style)),
  'assist-fresh': byPerson(({ store, id, el, root }) => {
    const box = el.closest('[data-draft-id]');
    void store.startReplyAgain(id);
    queueMicrotask(() => (box?.isConnected ? box : root).querySelector('#assist-say')?.focus({ preventScroll: true }));
  }),
  'assist-cancel': ({ store, id }) => store.cancelAssist(id),
  'draft-cc': showRecipient('cc'),
  'draft-bcc': showRecipient('bcc'),
  'draft-remove-person'({ store, root, id, el }) {
    store.removeRecipient(id, el.dataset.field, Number(el.dataset.n));
    focusOn(root, `#draft-${el.dataset.field}`);
  },
  'draft-everyone'({ store, id }) {
    const { draft, fields } = store.getState().mail.drafts[id];
    store.changeDraft(id, { cc: [fields.cc.trim().replace(/[,;]$/, ''), ...missingPeople(draft, fields)].filter(Boolean).join(', ') });
  },
  'draft-checked': ({ store, id }) => store.checkedPeople(id),
  'draft-person'({ store, root, el }) {
    const { field } = store.getState().mail.suggest || {};
    store.takePerson(Number(el.dataset.n));
    if (field) syncRecipient(store, focusOn(root, `#draft-${field}`));
  },
};

const type = (field) => ({ store, el }) => void store.typeInDraft(el.dataset.id, field, el.value);
// The input can keep a live value even when successive renders have the same default value.
function syncRecipient(store, input) {
  if (!input) return;
  const field = input.id.slice(6);
  const one = store.getState().mail.drafts[input.dataset.id];
  if (!one) return;
  const { pending } = recipientParts(one.fields[field], one.typingRecipient?.[field]);
  if (input.value !== pending) input.value = pending;
}

const typeRecipient = (field) => ({ store, el }) => {
  store.typeRecipient(el.dataset.id, field, el.value);
  syncRecipient(store, el);
};
const RECIPIENT_IDS = ['draft-to', 'draft-cc', 'draft-bcc'];
export const composeTyping = { 'draft-instruction': ({ store, el }) => store.replyInstruction(el.dataset.id, el.value), 'assist-say': ({ store, el }) => store.sayReply(el.dataset.id, el.value), 'draft-to': typeRecipient('to'), 'draft-cc': typeRecipient('cc'), 'draft-bcc': typeRecipient('bcc'), 'draft-subject': type('subject'), 'draft-text'({ store, el }) {
  const { text, marks } = el.read();
  void store.typeInDraft(el.dataset.id, 'text', text, marks);
} };
export const composeChanges = {
  'draft-account': ({ store, el }) => store.changeDraft(el.dataset.id, { account: el.value }),
  'draft-file-input'({ store, el }) {
    if (el.files?.length) void store.attachFiles(el.dataset.id, el.files);
    el.value = '';
  },
};

/** Drop or paste files anywhere in an open compose box. */
export function bindComposeFiles(root, store) {
  const composeOf = (target) => target?.closest?.('[data-draft-id]:is(.is-draft, .is-refused)');
  root.addEventListener('dragover', (event) => {
    const box = composeOf(event.target);
    if (!box || !event.dataTransfer?.types?.includes('Files')) return;
    event.preventDefault();
    box.classList.add('is-drop');
  });
  root.addEventListener('dragleave', (event) => {
    const box = composeOf(event.target);
    if (box && !box.contains(event.relatedTarget)) box.classList.remove('is-drop');
  });
  for (const type of ['drop', 'paste']) root.addEventListener(type, (event) => {
    const box = composeOf(event.target);
    if (!box) return;
    box.classList.remove('is-drop');
    const files = (event.clipboardData || event.dataTransfer)?.files;
    if (!files?.length) return;
    event.preventDefault();
    const editor = event.target.closest('mail-body-editor');
    let range = editor?.selection();
    if (editor && type === 'drop' && event.clientX && event.clientY) {
      const point = root.ownerDocument.caretRangeFromPoint?.(event.clientX, event.clientY);
      if (point && editor.contains(point.startContainer)) range = point;
    }
    void store.attachFiles(box.dataset.draftId, files, editor ? { insertImage: (image) => {
      insertComposeImage(box.querySelector('mail-body-editor'), image, range);
      range = box.querySelector('mail-body-editor')?.selection();
    } } : {});
  });
  const loading = new WeakSet();
  function loadImage(image) {
    if (loading.has(image) || image.hasAttribute('src')) return;
    const id = image.closest('[data-draft-id]')?.dataset.draftId;
    if (!id) return;
    loading.add(image);
    const cid = image.dataset.composeImage;
    void store.draftImage(id, cid).then(({ picture }) => {
      if (/^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+=*$/.test(picture)) image.src = picture;
    }, () => {});
  }
  new MutationObserver((changes) => {
    for (const change of changes) for (const node of change.addedNodes) {
      if (node.matches?.('img[data-compose-image]')) loadImage(node);
      node.querySelectorAll?.('img[data-compose-image]').forEach(loadImage);
    }
  }).observe(root, { childList: true, subtree: true });

  root.addEventListener('mousedown', (event) => {
    if (event.target.closest('[data-action="draft-person"]')) event.preventDefault();
  });
  root.addEventListener('focusout', (event) => {
    const input = event.target;
    if (!RECIPIENT_IDS.includes(input.id)) return;
    // Removing the sheet changes focus during the reader's DOM update.
    queueMicrotask(() => {
      if (!input.isConnected) return;
      store.commitRecipient(input.dataset.id, input.id.slice(6));
      syncRecipient(store, input);
    });
  });
  bindBodyEditor(root);
}

/** In the list of people under To and Cc. Answers whether the key did something there. */
export function keyInCompose(event, store) {
  const { target, key } = event;
  if (event.isComposing) return false;
  const box = target.closest('[data-draft-id]');
  if (!box) return false;
  const { suggest, drafts } = store.getState().mail;
  const did = (work) => {
    event.preventDefault();
    event.stopPropagation();
    work();
    return true;
  };
  if (target.closest('dialog[open]')) {
    event.stopPropagation();
    return true;
  }
  const inAddress = RECIPIENT_IDS.includes(target.id);
  if ((event.metaKey || event.ctrlKey) && event.shiftKey && !event.altKey && key.toLowerCase() === 'e') {
    const id = box.dataset.draftId;
    if (drafts[id]?.draft.reply) return did(() => {
      if (box.matches('.reply-box')) {
        box.querySelector('[data-action="reply-box-full"]')?.click();
        return;
      }
      const next = store.getState().mail.expanded !== id;
      store.expandReply(id, next);
      queueMicrotask(() => (next ? focusOn : focusInComposer)(box.ownerDocument, '#draft-text'));
    });
  }
  if (key === 'Escape') {
    if (inAddress && suggest) return did(() => store.closePeople());
    const id = box.dataset.draftId;
    if (store.getState().mail.expanded === id) return did(() => {
      store.expandReply(id, false);
      queueMicrotask(() => focusInComposer(box.ownerDocument, '#draft-text'));
    });
    if (box.matches('.is-draft, .is-refused')) return did(() => {
      if (!hasOwnText(store.getState(), drafts[id])) returnToReader(store, box.ownerDocument, id);
      else {
        const dialog = box.querySelector('.compose-discard');
        dialog.returnValue = '';
        dialog.showModal();
        dialog.addEventListener('close', () => {
          if (dialog.returnValue === 'keep') returnToReader(store, box.ownerDocument, id);
        }, { once: true });
      }
    });
  }
  if (target.id === 'assist-say' && key === 'Enter' && !event.shiftKey && !event.altKey) return did(() => !target.readOnly && void store.writeReply(target.dataset.id, target.value));
  // What the agent wrote is taken back in one step. Otherwise the browser takes back what was typed.
  if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && key.toLowerCase() === 'z'
    && (target.id === 'draft-text' || (target.id === 'assist-say' && !target.value)) && store.undoRewrite(box.dataset.draftId)) return did(() => {});
  if (!inAddress || event.metaKey || event.ctrlKey || event.altKey) return false;
  if (key === 'Enter') return did(() => {
    if (suggest) store.takePerson();
    else store.commitRecipient(target.dataset.id, target.id.slice(6));
    syncRecipient(store, target);
  });
  if (!suggest) return false;
  if (key === 'ArrowDown') return did(() => store.moveInPeople(1));
  if (key === 'ArrowUp') return did(() => store.moveInPeople(-1));
  return false;
}
