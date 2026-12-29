/**
 * Mail that the person writes. What they type is in `fields` at once and on the server a moment later, each time with the
 * version this window had. Nothing here sends by itself: `sendDraft` is only called by a real click on Send.
 */
import { isForAgent } from './voice.js';
import { assistTarget, RESTYLES } from './replyAssist.js';
import { keepMailMarks, moveMailMarks, sameMarks } from '../../shared/mail-format.js';
import { isOfflineState } from '../../state/connectivity.js';
import { addressIn, peopleIn, recipientParts } from './people.js';
import { lastName, suggestPeople } from './writingPeople.js';
import { accountWith, hasOwnText, resigned, savedSignature, signatureFor, signedParts, signedText, withoutSignature } from './signature.js';
import { signText } from '../../shared/mail-signature.js';

const TYPING_MS = 400;
/** Also while the person never stops typing. */
const LONGEST_MS = 1500;
const AGAIN_MS = 4000;
const LOOK_MS = 600;
const LOST_MS = 1000;
/** As many instructions as the server takes, see reply-assist.mjs. */
const MAX_EARLIER = 6;
/** The server said so itself. After any other error nobody knows what it did. */
const ANSWERS = ['rejected', 'access_denied'];
const FIELDS = ['account', 'to', 'cc', 'bcc', 'subject', 'text', 'hasQuote', 'byAgent', 'unsigned', 'marks'];
const GOING = ['waiting', 'sending'];
const OPEN = ['draft', 'refused'];
export const MAX_ATTACH_BYTES = 25 * 1024 * 1024;
const bytesToBase64 = (bytes) => {
  let out = '';
  for (let at = 0; at < bytes.length; at += 0x8000) out += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(out);
};

export const isGoing = (one) => GOING.includes(one?.draft.state);

const equalField = (name, one, other) => name === 'marks' ? sameMarks(one.marks, other.marks) : name === 'unsigned' ? (one.unsigned || '') === (other.unsigned || '') : one[name] === other[name];

const pick = (draft) => Object.fromEntries(FIELDS.map((name) => [name, draft[name]]));

export function mailWritingSlice(core) {
  const { state, own } = core;
  Object.assign(state.mail, {
    /** What is being written, by the id of the draft. `save` is '', 'typing', 'saving' or 'failed'. */
    drafts: {},
    /** Mail answered from here, by item id, with when the answer went: Waiting agrees before the next mailbox check. */
    replied: {},
    /** The new mail that covers the open item. */
    writing: '',
    writingOrigin: '',
    /** A reply draft expanded to fill the centre pane. */
    expanded: '',
    /** The mail whose answer is being opened. */
    opening: '',
    forwarding: '',
    forwardProblem: null,
    /** @type {null | { id: string, field: string, index: number, people: { name: string, address: string }[] }} */
    suggest: null,
  });
  /** @type {Map<string, { timer: any, since: number, running: Promise<void> | null }>} */
  const queues = new Map();
  const draftReads = new Map();
  let watching = null;

  const call = (path, body) => own.activeAdapter.callFeature(`/api/mail/${path}`, body);
  const set = (patch) => (state.mail = { ...state.mail, ...patch });
  const find = (id) => state.mail.drafts[id];
  const replySource = (one) => {
    if (!one?.draft.reply || one.draft.state !== 'draft' || one.conflict || one.isAsked || state.isReadOnly) return null;
    const item = state.items.find(item => item.id === one.draft.reply.id);
    return item && isForAgent(state, item) ? item.id : null;
  };
  function put(id, patch) {
    if (patch) set({ drafts: { ...state.mail.drafts, [id]: { ...find(id), ...patch } } });
    else set({ drafts: Object.fromEntries(Object.entries(state.mail.drafts).filter(([other]) => other !== id)) });
  }
  /** A mail that only has its signature is not kept for that: it is still empty, until it is sent. */
  const isOnlySigned = (one) => !one.isAsked && !one.draft.text?.trim() && Boolean(one.fields.text?.trim()) && !hasOwnText(state, one);
  const isDirty = (one) => {
    const skipped = isOnlySigned(one) ? ['text', 'marks'] : [];
    return FIELDS.some((name) => !skipped.includes(name) && !equalField(name, one.fields, one.draft));
  };
  /** The fields of a draft as the composer opens it: an empty mail has the signature, unless the person took it out. */
  function opened(draft) {
    const fields = pick(draft);
    if (!OPEN.includes(draft.state) || draft.text?.trim() || draft.unsigned) return fields;
    return { ...fields, text: signText(draft.text || '', signatureFor(state, draft.account)) };
  }

  /** One suggestion request for each draft. A second click stops the first, and so does Cancel. */
  const assisting = new Map();
  const assistOf = (id) => find(id)?.assist || {};
  async function assist(id, busy, path, body, done) {
    assisting.get(id)?.abort();
    const stop = new AbortController();
    assisting.set(id, stop);
    put(id, { assist: { ...assistOf(id), busy, note: '', error: '' } });
    core.notify();
    let answer = null;
    let reason = 'Couldn’t suggest a reply.';
    try {
      answer = await own.activeAdapter.callFeature(`/api/mail/${path}`, { ...body, slot: id }, { signal: stop.signal });
    } catch (err) {
      // Below: the draft stays as it was. The server's own words say why, such as a pause or a limit.
      reason = err.code && err.message ? String(err.message).trim().replace(/([^.!?])$/, '$1.') : reason;
    }
    if (assisting.get(id) !== stop) return;
    assisting.delete(id);
    const one = find(id);
    if (!one) return;
    // Something changed while it was written: the mail became private, or the From account is no longer shared.
    const now = assistTarget(state, one);
    const same = now && !now.why && (body.id ? now.id === body.id : now.account === body.account);
    if (!answer || !same) {
      put(id, { assist: { ...assistOf(id), busy: '', error: answer ? '' : `${reason} Your draft is unchanged.` } });
      return core.notify();
    }
    done(answer, one);
  }
  const about = (target) => (target.id ? { id: target.id } : { account: target.account, subject: target.subject });
  const LEFT_OUT = 'A link was left out';
  /**
   * One rewrite of the draft, one Undo. `instructions` are those of this composer, with the one just followed: they are only
   * here in the page, and Undo takes the last one back with its text.
   */
  function wrote(id, { text: answer, removed }, { from, instructions }) {
    const { fields } = find(id);
    const own = withoutSignature(state, find(id)).trim();
    const before = assistOf(id).instructions || [];
    if (fields.text !== from) {
      put(id, { assist: { ...assistOf(id), busy: '', error: 'You changed the draft in the meantime, so it was left as it is. Ask again.' } });
      return core.notify();
    }
    const note = removed ? LEFT_OUT : answer === own ? 'Nothing was changed.' : '';
    put(id, { assist: { ...assistOf(id), busy: '', intents: [], say: '', isFresh: false, instructions, note } });
    if (answer === own) return core.notify();
    const text = signedText(state, find(id), answer);
    core.actions.writeInDraft(id, { text, marks: keepMailMarks(from, text, fields.marks) }, {
      // Not after the composer was closed: what was said there is gone for good.
      onUndo: () => assistOf(id).instructions === instructions && put(id, { assist: { ...assistOf(id), instructions: before, note: '' } }),
    });
  }
  /** The composer was closed or its mail sent: what was said there ends with it, and so does a request on its way. */
  function endAssist(id, { isSent = false } = {}) {
    const one = find(id);
    if (!one?.assist || one.isMoving) return;
    assisting.get(id)?.abort();
    assisting.delete(id);
    put(id, { assist: !isSent && one.assist.say ? { say: one.assist.say } : undefined });
  }
  /** @param {{ keep?: string }} [options]   The mail whose reply stays open */
  const endAssists = ({ keep } = {}) => {
    for (const [id, one] of Object.entries(state.mail.drafts)) if (!keep || one.draft.reply?.id !== keep) endAssist(id);
  };
  const isBusyDraft = (one) => isGoing(one) || one?.draft.state === 'queued';

  /** What the server has takes the place of the fields, unless the person typed in the meantime. */
  function adopt(draft, { isNew = false } = {}) {
    const before = find(draft.id);
    const fields = opened(draft);
    const isSame = before && FIELDS.every((name) => equalField(name, before.fields, fields));
    put(draft.id, {
      draft, receivedAt: Date.now(), ...(before && !isNew ? {} : { save: '', epoch: (before?.epoch || 0) + 1 }),
      ...(isSame || (before && !isNew && before.save) ? {} : { fields, epoch: (before?.epoch || 0) + 1 }),
      ...(before && !isNew ? {} : { isOlder: Boolean(draft.text?.trim()) }),
    });
    if (isGoing(find(draft.id))) watch();
  }

  // ---- Saving -------------------------------------------------------------------------------------

  function saveSoon(id) {
    const queue = queues.get(id) || { timer: null, since: 0, running: null };
    queues.set(id, queue);
    clearTimeout(queue.timer);
    queue.since ||= Date.now();
    queue.timer = setTimeout(() => void save(id), Math.max(0, Math.min(TYPING_MS, queue.since + LONGEST_MS - Date.now())));
  }

  /** One save at a time. Answers when everything that was typed until now is on the server, or could not get there. */
  async function save(id) {
    const queue = queues.get(id) || { timer: null, since: 0, running: null };
    queues.set(id, queue);
    clearTimeout(queue.timer);
    if (queue.running) {
      await queue.running;
      return find(id)?.save ? save(id) : undefined;
    }
    const one = find(id);
    if (!one || one.conflict || one.isLost || one.isAttaching || isBusyDraft(one)) return;
    if (!isDirty(one)) {
      if (one.save) put(id, { save: '', message: '' });
      return core.notify();
    }
    queue.since = 0;
    put(id, { save: 'saving' });
    core.notify();
    const sent = { ...one.fields };
    queue.running = call('draft/save', { id, version: one.draft.version, ...sent }).then(({ draft, isConflict }) => {
      if (!find(id)) return;
      if (isConflict) {
        put(id, { save: 'failed', conflict: draft });
        // It was sent in the meantime. What was typed since becomes a draft of its own, and Undo must be in sight.
        if (!OPEN.includes(draft.state)) void core.actions.settleConflict(id, 'both');
        return;
      }
      const isLast = FIELDS.every((name) => equalField(name, find(id).fields, sent));
      put(id, { draft, save: isLast ? '' : 'typing', message: '', problem: '' });
      if (!isLast) saveSoon(id);
    }, (err) => {
      if (!find(id)) return;
      put(id, { save: 'failed', message: err.message });
      // A draft that was deleted elsewhere can't be saved. Its text stays in the page until the person leaves it.
      if (!ANSWERS.includes(err.code)) queue.timer = setTimeout(() => void save(id), AGAIN_MS);
    }).finally(() => {
      queue.running = null;
      core.notify();
    });
    return queue.running;
  }

  const shown = () => [...new Set([state.mail.writing, state.mail.details[state.ask?.context?.id]?.answer, state.mail.details[state.selectedId]?.answer, state.selectedId].filter((id) => id && find(id)))];

  /** Another window, or the server, may have gone on with it. */
  function readAgain(id) {
    const one = find(id);
    if (!one || one.save || one.conflict || one.isDeleting) return;
    if (draftReads.has(id)) return draftReads.get(id);
    const reading = call(`draft?id=${encodeURIComponent(id)}`).then(({ draft }) => {
      const now = find(id);
      if (!draft || !now || now.save || now.conflict || now.isDeleting || draft.version === now.draft.version) return;
      if (draft.state !== now.draft.state && (isGoing(now) || draft.state === 'sent')) arrive(draft);
      else adopt(draft);
      offerUndo(draft);
      core.notify();
    }, () => {}).finally(() => draftReads.delete(id));
    draftReads.set(id, reading);
    return reading;
  }

  /** Follows a mail on its way until it is clear what became of it. */
  function watch() {
    clearTimeout(watching);
    watching = setTimeout(async () => {
      const going = Object.keys(state.mail.drafts).filter((id) => isGoing(find(id)));
      for (const id of going) {
        const { draft } = await call(`draft?id=${encodeURIComponent(id)}`).catch(() => ({ draft: null }));
        if (draft && find(id)) arrive(draft);
      }
      core.notify();
      if (Object.values(state.mail.drafts).some(isGoing)) watch();
    }, LOOK_MS);
  }

  function arrive(draft) {
    const was = find(draft.id).draft.state;
    adopt(draft);
    if (draft.state === was || GOING.includes(draft.state)) return;
    state.undoStack = state.undoStack.filter(({ draftId }) => draftId !== draft.id);
    const words = { sent: 'Sent', refused: 'Not sent. It is in Drafts.', unsure: 'Counterphase can’t confirm this was sent.' }[draft.state];
    if (words) core.setToast(words);
    if (draft.state === 'sent') state.toast.icon = 'check';
    if (draft.state === 'sent') {
      state.undoStack = state.undoStack.filter(({ rewrite }) => rewrite?.id !== draft.id);
      if (draft.reply?.id) set({ replied: Object.fromEntries([...Object.entries(state.mail.replied || {}), [draft.reply.id, draft.sentAt || Date.now()]].slice(-50)) });
      leave(draft.id);
    }
    void core.actions.syncServer();
  }

  function offerUndo({ id, state: how }) {
    if (how !== 'waiting' || state.undoStack.some(({ draftId }) => draftId === id)) return;
    state.undoStack = [...state.undoStack.slice(-39), { label: 'Sending', draftId: id, items: [], selectedId: state.selectedId, run: () => core.actions.unsendDraft(id), giveBack: () => {} }];
    // No count here: the message itself counts down, and a second, still number would contradict it.
    core.setToast('Sending', true);
  }

  /**
   * The answer to the click got lost, so the mail may be on its way. Nothing can be typed or sent until the server says how it
   * is. When it is still a draft, the click can be under way to the server: the next save has a new version, and then that click
   * no longer counts.
   */
  async function findOut(id, message) {
    put(id, { isLost: true });
    core.notify();
    const { draft, err } = await call(`draft?id=${encodeURIComponent(id)}`).catch((reason) => ({ draft: null, err: reason }));
    if (!find(id)) return;
    if (!draft && !ANSWERS.includes(err.code)) return void setTimeout(() => void findOut(id, message), LOST_MS);
    let now = draft;
    if (draft && OPEN.includes(draft.state)) now = await call('draft/save', { id, version: draft.version, ...pick(draft), isRenewed: true }).then((answer) => answer.draft, () => null);
    if (draft && !now) return void setTimeout(() => void findOut(id, message), LOST_MS);
    put(id, { isLost: false, isAsked: false, ...(!now || OPEN.includes(now.state) ? { problem: message } : {}) });
    if (now) {
      adopt(now);
      offerUndo(now);
      if (!GOING.includes(now.state)) void core.actions.syncServer();
    }
    core.notify();
  }

  function leave(id) {
    if (state.mail.writing === id) {
      set({ writing: '', writingOrigin: '' });
      if (!find(id)?.draft.forward?.origin) state.mobileDetailOpen = false;
    }
    if (state.mail.expanded === id) set({ expanded: '' });
    forgetAnswer(id);
    put(id, null);
  }
  function forgetAnswer(id) {
    const { details } = state.mail;
    set({ details: Object.fromEntries(Object.entries(details).map(([mail, detail]) => [mail, detail.answer === id ? { ...detail, answer: undefined } : detail])) });
  }

  // ---- What the rest of the page needs ------------------------------------------------------------

  Object.assign(core, {
    /** Something else is opened, so the new mail goes to the background. It is in Drafts. */
    closeWriting({ keep } = {}) {
      endAssists({ keep });
      const id = state.mail.writing;
      const expanded = state.mail.expanded;
      if (!id && !expanded) return;
      set({ writing: '', writingOrigin: '', expanded: '', suggest: null });
      if (id) void save(id);
      if (expanded && expanded !== id) void save(expanded);
    },
    endAssists,
    rereadDrafts: () => shown().forEach((id) => void readAgain(id)),
  });

  const suggesting = suggestPeople(core, { set, find, put, saveSoon, call });

  return {
    rereadDrafts: () => core.rereadDrafts(),
    /** At once, because the page may go. */
    saveDrafts: () => Object.entries(state.mail.drafts).forEach(([id, one]) => one.save && void save(id)),

    /** @param {string} id   The mail to answer */
    async answerMail(id, { all = false } = {}) {
      if (core.guardReadOnly() || state.mail.opening) return;
      set({ opening: id });
      core.notify();
      try {
        const existing = state.mail.details[id]?.answer;
        if (all && find(existing)?.save) {
          await save(existing);
          if (find(existing)?.save) return;
        }
        const { draft } = await (all ? call('draft/reply-all', { id }) : call('draft', { answers: id }));
        if (all && !draft.reply?.all) core.setToast('Opened your saved reply with the same recipients. Check To and Cc before sending.');
        adopt(draft, { isNew: !find(draft.id) });
        set({ details: { ...state.mail.details, [id]: { ...state.mail.details[id], answer: draft.id } } });
      } catch (err) {
        core.setToast(err.message);
      } finally {
        set({ opening: '' });
        core.notify();
        void suggesting.load();
      }
    },

    async forwardMail(id, { withoutAttachments = false } = {}) {
      if (core.guardReadOnly() || state.mail.forwarding || state.mail.writing) return false;
      const { selectedId, openedId } = state;
      set({ forwarding: id, forwardProblem: null });
      core.notify();
      let isShown = false;
      try {
        const { draft } = await call('draft/forward', { id, withoutAttachments });
        adopt(draft, { isNew: true });
        isShown = state.section === 'mail' && state.selectedId === selectedId && state.openedId === openedId && !state.mail.writing;
        if (isShown) {
          set({ writing: draft.id, writingOrigin: id, suggest: null });
          state.mobileDetailOpen = true;
          void suggesting.load();
        } else {
          core.setToast('Forward saved in Drafts.');
        }
        void core.actions.syncServer();
      } catch (err) {
        if (err.code === 'forward_attachments') set({ forwardProblem: { id, message: err.message } });
        else core.setToast(err.message);
      }
      set({ forwarding: '' });
      core.notify();
      return isShown;
    },

    /** @param {string} [account] */
    async writeMail(account) {
      if (core.guardReadOnly()) return;
      try {
        const { draft } = await call('draft', account ? { account } : {});
        adopt(draft, { isNew: true });
        set({ writing: draft.id, writingOrigin: '', expanded: '' });
        state.mobileDetailOpen = true;
      } catch (err) {
        core.setToast(err.message);
      }
      core.notify();
      void suggesting.load();
    },

    /** The new mail that the address names, as after a reload. */
    openWriting(id, origin = '') {
      set({ writing: id, writingOrigin: origin || '', expanded: '' });
      state.mobileDetailOpen = true;
      core.notify();
      void core.actions.openDraft(id);
    },

    /** From the list of drafts, or with the mail that it answers. */
    async openDraft(id) {
      if (find(id)) return void readAgain(id);
      try {
        adopt((await call(`draft?id=${encodeURIComponent(id)}`)).draft, { isNew: true });
      } catch {
        forgetAnswer(id);
        if (state.mail.writing === id) {
          set({ writing: '', writingOrigin: '' });
          state.mobileDetailOpen = false;
        }
      }
      core.notify();
      void suggesting.load();
    },

    dismissDraft(id) {
      if (state.mail.writing === id) core.closeWriting();
      else {
        if (state.mail.expanded === id) set({ expanded: '' });
        endAssist(id);
        put(id, { isClosed: true });
        void save(id);
      }
      set({ suggest: null });
      core.notify();
    },

    /** Expand a reply into the full-pane composer, or collapse it back to inline size. */
    expandReply(id, on = true) {
      const one = find(id);
      if (!one || !one.draft.reply) {
        if (!on && state.mail.expanded) {
          set({ expanded: '' });
          core.notify();
        }
        return;
      }
      const next = on ? id : '';
      if (state.mail.expanded === next) return;
      set({ expanded: next });
      if (next) put(id, { isShort: false, isClosed: false });
      core.notify();
    },

    revealDraft(id) {
      if (find(id)?.isClosed) {
        put(id, { isClosed: false });
        core.notify();
      }
    },

    typeRecipient(id, field, input) {
      const one = find(id);
      if (!one || one.isAsked || isBusyDraft(one)) return;
      const { chips } = recipientParts(one.fields[field], one.typingRecipient?.[field]);
      const typed = input.replace(/\s*[\r\n]+\s*/g, ', ');
      // Only the last token stays in the input. Complete addresses before it become chips.
      const pending = lastName(typed);
      const value = [...chips, typed].filter(Boolean).join(', ');
      put(id, { typingRecipient: { ...one.typingRecipient, [field]: pending } });
      void core.actions.typeInDraft(id, field, value);
      if (typed !== pending) core.notify();
    },

    commitRecipient(id, field) {
      const one = find(id);
      const typing = one?.typingRecipient?.[field];
      const suggest = state.mail.suggest?.id === id && state.mail.suggest.field === field;
      if (!typing && !suggest) return;
      if (typing) put(id, { typingRecipient: { ...one.typingRecipient, [field]: '' } });
      if (suggest) set({ suggest: null });
      core.notify();
    },

    removeRecipient(id, field, index) {
      const one = find(id);
      if (!one) return;
      const { chips, pending } = recipientParts(one.fields[field], one.typingRecipient?.[field]);
      chips.splice(index, 1);
      // The field stays available while replacing its last recipient.
      if (field === 'cc' || field === 'bcc') put(id, { [field === 'cc' ? 'hasCc' : 'hasBcc']: true });
      core.actions.changeDraft(id, { [field]: [...chips, pending].filter(Boolean).join(', ') });
    },

    /** A suggested reply in Mail is written in the short reply; the full composer is one press away. */
    shortReply(id, isShort) {
      const one = find(id);
      if (!one || Boolean(one.isShort) === isShort) return;
      put(id, { isShort });
      core.notify();
    },
    /** The short reply's line “To … · from …” opens into the fields, and closes again. */
    toggleReplyFields(id) {
      const one = find(id);
      if (!one) return;
      put(id, { hasFields: !one.hasFields });
      core.notify();
    },
    /** Plain text typed for a reply outside the composer (the Brief): kept in the draft as it is typed, its formatting moved along. */
    typeInReply(id, text) {
      const one = find(id);
      if (!one) return;
      void core.actions.typeInDraft(id, 'text', text, moveMailMarks(one.fields.text, text, one.fields.marks));
    },
    async typeInDraft(id, field, value, marks) {
      // A pasted list has one person on each line.
      if (['to', 'cc', 'bcc'].includes(field)) value = value.replace(/\s*[\r\n]+\s*/g, ', ');
      const one = find(id);
      if (!one || one.isAsked || isBusyDraft(one)) return;
      const wasSigned = field === 'text' && Boolean(signedParts(state, one).tail);
      one.fields = { ...one.fields, [field]: value, ...(field === 'text' ? { marks } : {}) };
      if (field === 'text') {
        const isSigned = Boolean(signedParts(state, one).tail);
        // Taken out by hand: this mail goes without it, also after a rewrite.
        if (isSigned) one.fields.unsigned = '';
        else if (wasSigned) one.fields.unsigned = '1';
      }
      const wasQuiet = one.save !== 'typing';
      if (one.save !== 'saving') put(id, { save: 'typing' });
      saveSoon(id);
      if (wasQuiet) core.notify();
      if (['to', 'cc', 'bcc'].includes(field)) await suggesting.look(id, field, value);
    },

    ...suggesting.actions,

    /**
     * “Sign mail as”, for one account or (without `source`) for all that have none of their own. Mail that is open gets it at
     * once: an empty one, one that had the old signature, and `draft`, where the person asked for it.
     * @param {string} source @param {{ text?: string, on?: boolean, asked?: true }} patch @param {{ draft?: string }} [options]
     */
    async setSignature(source, patch, { draft } = {}) {
      if (core.guardReadOnly() || (source && !accountWith(state, source))) return;
      const text = patch.text?.trim();
      const settings = { ...(text === undefined ? {} : { signAs: text }), ...(patch.on === undefined ? {} : { signsMail: patch.on }) };
      try {
        await (source ? call('signature', { account: source, ...patch }) : call('settings', settings));
      } catch (err) {
        core.setToast(err.message);
        return core.notify();
      }
      const open = Object.entries(state.mail.drafts).filter(([, one]) => OPEN.includes(one.draft.state) && !one.isAsked)
        .map(([id, one]) => ({ id, ...signedParts(state, one), isEmpty: !hasOwnText(state, one) }));
      const { mail } = state.server;
      state.server = { ...state.server, mail: source
        ? { ...mail, list: mail.list.map((account) => (account.source === source ? { ...account, signatureAsked: true, ...(text === undefined ? {} : { signature: text }) } : account)) }
        : { ...mail, settings: { ...mail.settings, ...settings } } };
      own.activeAdapter.discardPendingSnapshots?.();
      for (const { id, body, tail, isEmpty } of open) {
        const { fields } = find(id);
        const saved = savedSignature(state, fields.account).trim();
        const added = signatureFor(state, fields.account);
        if (isEmpty) {
          if (!fields.unsigned && (tail || added)) put(id, { fields: { ...fields, text: signText('', added) } });
        } else if (tail && saved && tail.trim() !== saved) core.actions.changeDraft(id, { text: body + saved });
        else if (id === draft) {
          put(id, { isOlder: false });
          core.actions.changeDraft(id, { text: signText(fields.text, added), unsigned: '' });
        }
      }
      core.notify();
      await core.actions.syncServer();
    },

    /** @param {string} id @param {object} fields   What a button changes in the draft */
    changeDraft(id, fields) {
      const one = find(id);
      if (!one || one.isAsked || isBusyDraft(one)) return;
      if (fields.account !== undefined && fields.account !== one.fields.account && fields.text === undefined) {
        const text = resigned(state, one, fields.account);
        if (text !== null) fields = { ...fields, text };
      }
      if (fields.text !== undefined && !Object.hasOwn(fields, 'marks')) {
        fields = { ...fields, marks: moveMailMarks(one.fields.text, fields.text, one.fields.marks) };
      }
      put(id, { fields: { ...one.fields, ...fields }, save: 'typing', hasCc: one.hasCc || Boolean(fields.cc) });
      saveSoon(id);
      core.notify();
    },
    /** What the agent wrote when the person asked for it. Undo brings back what was there. @param {string} id @param {{ text: string, subject?: string }} fields */
    writeInDraft(id, fields, { onUndo } = {}) {
      const one = find(id);
      if (!one || one.isAsked || isGoing(one)) return core.setToast('Your agent wrote this, but the mail could not be opened. Ask again.');
      if (fields.text !== undefined) fields = { ...fields, text: signedText(state, one, fields.text) };
      const before = Object.fromEntries([...Object.keys(fields), ...(fields.text !== undefined ? ['marks'] : [])].map((name) => [name, one.fields[name]]));
      state.undoStack = [...state.undoStack.slice(-39), { label: 'What your agent wrote', items: [], selectedId: state.selectedId, run: () => {
        core.actions.changeDraft(id, before);
        onUndo?.();
        core.notify();
      }, giveBack: () => {} }];
      core.actions.changeDraft(id, fields);
      const { text, marks } = find(id).fields;
      if (fields.text !== undefined) state.undoStack.at(-1).rewrite = { id, text, marks };
      core.setToast('Your agent wrote in your mail', true);
      core.notify();
    },
    /**
     * Undo in the composer: while the draft is still as the agent wrote it, the text before comes back. What was typed since
     * is taken back first, by the browser. @param {string} id @returns {boolean} Whether there was something to take back here
     */
    undoRewrite(id) {
      const one = find(id);
      if (!one || one.isAsked || isBusyDraft(one)) return false;
      const entry = state.undoStack.findLast(({ rewrite }) => rewrite?.id === id);
      if (!entry || entry.rewrite.text !== one.fields.text || !sameMarks(entry.rewrite.marks, one.fields.marks)) return false;
      core.actions.undoOne(entry);
      return true;
    },
    /** After the agent wrote in a mail for a question in Ask: Undo takes back that whole request. @param {() => void} undo */
    agentWrote(undo) {
      state.undoStack = [...state.undoStack.slice(-39), { label: 'What your agent wrote', items: [], selectedId: state.selectedId, run: undo, giveBack: () => {} }];
      core.setToast('Your agent wrote in your mail', true);
      core.notify();
    },
    /**
     * Whom an agent added is marked until the person says that it is right. Its Undo is that of the whole request, see agent/hands.js.
     * @param {string} id @param {Record<string, string>} fields @param {string[] | null} people   Null when something is taken back
     */
    writeAsAgent(id, fields, people) {
      const one = find(id);
      if (!one || one.isAsked || isBusyDraft(one)) return;
      const next = { ...one.fields, ...fields };
      const there = peopleIn(`${next.to}, ${next.cc}`).map(addressIn);
      const had = peopleIn(`${one.fields.to}, ${one.fields.cc}`).map(addressIn);
      const added = (people || []).map(addressIn).filter((address) => !had.includes(address));
      const marked = [...new Set([...(one.fields.byAgent || '').split(',').filter(Boolean), ...added])].filter((address) => there.includes(address));
      core.actions.changeDraft(id, { ...fields, byAgent: marked.join(',') });
    },
    checkedPeople: (id) => core.actions.changeDraft(id, { byAgent: '' }),
    /** Reply suggestions. Ephemeral like the instruction below, never saved. @param {string} id   The draft */
    suggestReplies(id) {
      const target = assistTarget(state, find(id));
      if (!target?.id) return;
      return assist(id, 'intents', 'reply-intents', { id: target.id }, ({ intents, removed }) => {
        put(id, { assist: { ...assistOf(id), busy: '', intents, note: removed ? LEFT_OUT : '' } });
        core.notify();
      });
    },
    /**
     * Writes the draft, or changes the one that is there, unless the person chose Start again.
     * @param {string} id @param {string} instruction   What the person typed, or one of the suggested ways to answer
     * @param {{ isWay?: boolean }} [options]   `isWay`: a suggested way to answer. It is a whole answer, so it does not build on
     *   the reply that the Brief filled in by itself, while nobody changed that or asked for anything
     */
    writeReply(id, instruction, { isWay = false } = {}) {
      const one = find(id);
      const target = assistTarget(state, one);
      const words = String(instruction || '').trim().slice(0, 500);
      if (!target || target.why || !words) return;
      const from = one.fields.text;
      const own = withoutSignature(state, one);
      const isFilledIn = !assistOf(id).instructions?.length && Boolean(state.items.find((item) => item.id === target.id)?.mail?.replies?.some((reply) => reply?.text === own));
      const changes = Boolean(own.trim()) && !assistOf(id).isFresh && !(isWay && isFilledIn);
      const earlier = changes ? assistOf(id).instructions || [] : [];
      return assist(id, 'write', 'reply-draft', { ...about(target), instruction: words, ...(changes ? { draft: own } : {}), ...(earlier.length ? { earlier } : {}) },
        (answer) => {
          if (!changes) put(id, { isOlder: false });
          wrote(id, answer, { from, instructions: [...earlier, words].slice(-MAX_EARLIER) });
        });
    },
    /** Start again: with words in the field they write a new text at once, else the next ones do. Again takes it back. @param {string} id */
    startReplyAgain(id) {
      if (!find(id)) return;
      const { say = '', isFresh } = assistOf(id);
      put(id, { assist: { ...assistOf(id), isFresh: !isFresh, note: '', error: '' } });
      if (!isFresh && say.trim()) return core.actions.writeReply(id, say);
      core.notify();
    },
    /** The reply moves from the short box to the full composer: it is the same one, so what was said there goes along. */
    carryReply(id, isMoving) {
      if (find(id)) put(id, { isMoving });
    },
    /** The person's own reply written again. @param {string} id @param {'shorter' | 'warmer' | 'formal' | 'again'} style */
    restyleReply(id, style) {
      const one = find(id);
      const target = assistTarget(state, one);
      if (!target || target.why || !hasOwnText(state, one)) return;
      return assist(id, 'write', 'reply-draft', { ...about(target), style, draft: withoutSignature(state, one) }, (answer) => wrote(id, answer, {
        from: one.fields.text,
        // “Try again” asks for nothing that a later change has to know.
        instructions: [...(assistOf(id).instructions || []), ...(style === 'again' ? [] : [RESTYLES.find(([name]) => name === style)?.[1]])].slice(-MAX_EARLIER),
      }));
    },
    cancelAssist(id) {
      assisting.get(id)?.abort();
      assisting.delete(id);
      if (!find(id)) return;
      put(id, { assist: { ...assistOf(id), busy: '' } });
      core.notify();
    },
    sayReply(id, say) {
      if (find(id)) put(id, { assist: { ...assistOf(id), say } });
    },
    // Ephemeral, excluded from FIELDS and the save/send payload.
    replyInstruction(id, instruction) {
      const one = find(id);
      if (!replySource(one) || one.isPreparing) return;
      put(id, { instruction, preview: '', previewError: '' });
      if (one.preview || one.previewError) core.notify();
    },
    async previewReply(id, { shorter = false } = {}) {
      const one = find(id);
      const source = replySource(one);
      if (!source || one.isPreparing) return;
      const original = one.fields.text;
      const instruction = shorter ? `Shorten this reply without adding facts: ${withoutSignature(state, one).trim()}` : one.instruction?.trim();
      if (shorter && instruction.length > 500) {
        put(id, { previewError: 'This reply is too long to shorten here.' });
        return core.notify();
      }
      if (!instruction) {
        put(id, { previewError: 'Enter a short instruction first.' });
        return core.notify();
      }
      put(id, { isPreparing: true, shorterFrom: shorter ? original : undefined, preview: '', previewError: '' });
      core.notify();
      let preview;
      try {
        ({ text: preview } = await call('reply-preview', { id: source, instruction }));
      } catch { /* Keep the instruction and the existing draft. */ }
      if (!find(id)?.isPreparing) return;
      if (replySource(find(id)) !== source) preview = '';
      put(id, { isPreparing: false, preview, previewError: preview ? '' : 'Couldn’t prepare a reply. Your draft is unchanged.' });
      core.notify();
    },
    useShorterReply(id) {
      const one = find(id);
      if (!replySource(one) || !one.preview || one.fields.text !== one.shorterFrom) return;
      put(id, { preview: '', shorterFrom: undefined });
      core.actions.writeInDraft(id, { text: one.preview, marks: [] });
    },
    insertReply(id) {
      const one = find(id);
      if (!replySource(one) || !one.preview) return;
      const text = withoutSignature(state, one);
      put(id, { preview: '', instruction: '' });
      core.actions.writeInDraft(id, { text: text.trim() ? text + '\n\n' + one.preview : one.preview });
    },
    /** A suggested reply takes the place of another one, and comes after what the person wrote. @param {string} mail @param {number} n */
    suggestInDraft(mail, n) {
      const id = state.mail.details[mail]?.answer;
      const one = find(id);
      const texts = (state.items.find((item) => item.id === mail)?.mail?.replies || []).map(({ text }) => text);
      if (!one || !texts[n]) return;
      const here = withoutSignature(state, one).trimEnd();
      const own = texts.find((text) => here === text || here.endsWith(`\n\n${text}`));
      const before = own === undefined ? here : here.slice(0, -own.length).trimEnd();
      core.actions.changeDraft(id, { text: signedText(state, one, [before, texts[n]].filter(Boolean).join('\n\n')) });
    },
    showRecipient(id, field) {
      put(id, { [field === 'bcc' ? 'hasBcc' : 'hasCc']: true });
      core.notify();
    },

    /** Only for a click of the person on Send. @param {string} id @param {{ again?: boolean, archive?: boolean, whenOnline?: boolean }} [options] */
    async sendDraft(id, { again = false, archive = false, whenOnline = false } = {}) {
      if (core.guardReadOnly() || !find(id) || isGoing(find(id)) || find(id).draft.state === 'queued' || find(id).isAsked || find(id).isAttaching || find(id).isDeleting) return;
      if (whenOnline ? state.server?.problem : isOfflineState(state)) return;
      const { fields, draft: { files } } = find(id);
      if (fields.text?.trim() && !hasOwnText(state, find(id)) && !fields.subject?.trim() && !files?.length) {
        put(id, { problem: 'Write something first.' });
        return core.notify();
      }
      put(id, { isAsked: true, problem: '' });
      core.notify();
      await save(id);
      const one = find(id);
      if (!one) return;
      if (one.save) {
        put(id, { isAsked: false, ...(one.conflict ? {} : { problem: `Not sent, because it could not be saved. ${one.message || ''}`.trim() }) });
        return core.notify();
      }
      try {
        const { draft, isConflict } = await call('send', { id, version: one.draft.version, ...(again ? { again } : {}), ...(whenOnline ? { whenOnline: true } : {}) });
        put(id, { isAsked: false });
        if (isConflict) {
          if (draft.state === 'draft' || draft.state === 'refused') put(id, { conflict: draft, save: 'failed' });
          else adopt(draft);
        } else {
          if (draft.state !== 'draft') endAssist(id, { isSent: true });
          if (draft.state === 'sent') arrive(draft);
          else adopt(draft);
          if (draft.state === 'queued') {
            core.setToast('Will send when you’re back online.');
            void core.actions.syncServer();
          } else {
            offerUndo(draft);
          }
          const replyItemId = draft.reply?.id || one.draft.reply?.id;
          if (archive && replyItemId && state.items.find((item) => item.id === replyItemId)?.status !== 'done') {
            core.actions.toggleDone?.(replyItemId);
          }
        }
      } catch (err) {
        if (ANSWERS.includes(err.code)) put(id, { isAsked: false, problem: err.message });
        else return findOut(id, err.message);
      }
      core.notify();
    },

    async cancelQueuedDraft(id) {
      state.undoStack = state.undoStack.filter(({ draftId }) => draftId !== id);
      try {
        const { draft } = await call('send/cancel', { id });
        if (find(id)) adopt(draft);
        core.setToast('Cancelled. It’s back in Drafts.');
      } catch (err) {
        core.setToast(err.message);
      }
      core.notify();
      void core.actions.syncServer();
    },

    async unsendDraft(id) {
      state.undoStack = state.undoStack.filter(({ draftId }) => draftId !== id);
      try {
        const { draft } = await call('send/undo', { id });
        if (find(id)) adopt(draft);
        core.setToast('Not sent. It is a draft again.');
      } catch (err) {
        core.setToast(err.message);
      }
      core.notify();
      void core.actions.syncServer();
    },

    /** Whether it went out. @param {string} id @param {'look' | 'arrived'} how */
    async settleDraft(id, how) {
      put(id, { isLooking: true });
      core.notify();
      try {
        const { draft } = await call(`send/${how}`, { id });
        if (!find(id)) return;
        put(id, { isLooking: false });
        if (draft.state === 'sent') arrive(draft);
        else {
          adopt(draft);
          core.setToast(draft.hasLooked ? 'Not in your Sent folder.' : 'Can’t reach your mailbox right now.');
        }
      } catch (err) {
        put(id, { isLooking: false });
        core.setToast(err.message);
      }
      core.notify();
    },

    async binDraft(id) {
      const one = find(id);
      if (!one || one.isDeleting) return;
      put(id, { isDeleting: true });
      clearTimeout(queues.get(id)?.timer);
      const isEmpty = one.draft.isFresh && !isDirty(one);
      try {
        // A refresh already in flight must see the draft before we remove it.
        await draftReads.get(id);
        await save(id);
        await call('draft/bin', { id });
      } catch (err) {
        if (find(id)) put(id, { isDeleting: false });
        core.setToast(err.message);
        return core.notify();
      }
      const wasWriting = state.mail.writing === id;
      const answers = one?.draft.reply?.id;
      leave(id);
      core.changeMailLists((item) => (item.id === id ? [] : [item]));
      if (!isEmpty) {
        const run = async () => {
          const { draft } = await call('draft/unbin', { id });
          adopt(draft, { isNew: true });
          if (answers && state.mail.details[answers]) set({ details: { ...state.mail.details, [answers]: { ...state.mail.details[answers], answer: id } } });
          else if (wasWriting) {
            set({ writing: id });
            state.mobileDetailOpen = true;
          }
          core.notify();
        };
        state.undoStack = [...state.undoStack.slice(-39), { label: 'Deleted the draft', items: [], selectedId: state.selectedId, run, giveBack: () => {} }];
        core.setToast('Deleted the draft', true);
      }
      core.ensureSelection();
      core.notify();
      void core.actions.syncServer();
    },

    draftImage: (id, cid) => call('draft/image', { id, cid }),

    async attachFiles(id, fileList, { insertImage } = /** @type {{ insertImage?: (file: any) => void }} */ ({})) {
      const one = find(id);
      if (!one || !OPEN.includes(one.draft.state) || one.isAttaching || one.isAsked) return;
      const files = [...(fileList || [])].filter((file) => file && typeof file.arrayBuffer === 'function');
      if (!files.length) return;
      put(id, { problem: '', isAttaching: true });
      core.notify();
      try {
        await queues.get(id)?.running;
        let used = (find(id)?.draft.files || []).reduce((sum, f) => sum + (f.bytes || 0), 0);
        for (const file of files) {
          if (used + file.size > MAX_ATTACH_BYTES) throw new Error('Attachments can be 25 MB in total at most.');
          const buf = new Uint8Array(await file.arrayBuffer());
          const inline = Boolean(insertImage && /^image\/(?:png|jpeg|gif|webp)$/i.test(file.type));
          const current = find(id);
          if (!current) return;
          const known = new Set((current.draft.files || []).map(({ id }) => id));
          const { draft } = await call('draft/attach', { id, version: current.draft.version, name: file.name || 'file', type: file.type || '', data: bytesToBase64(buf), ...(inline ? { inline } : {}) });
          used = (draft.files || []).reduce((sum, f) => sum + (f.bytes || 0), 0);
          if (!find(id)) return;
          adopt(draft);
          core.notify();
          if (inline) {
            const image = draft.files.find(({ id, cid }) => cid && !known.has(id));
            if (image) insertImage(image);
          }
        }
      } catch (err) {
        if (!find(id)) return;
        put(id, { problem: err.message });
        core.setToast(err.message);
      } finally {
        if (find(id)) {
          put(id, { isAttaching: false });
          if (find(id).save) saveSoon(id);
          core.notify();
        }
      }
      void core.actions.syncServer();
    },

    adoptDraft(draft) {
      if (!draft?.id) return;
      adopt(draft);
      core.notify();
    },

    async unattachFile(id, fileId) {
      const one = find(id);
      if (!one || !OPEN.includes(one.draft.state) || one.isAttaching || one.isAsked) return;
      put(id, { isAttaching: true });
      core.notify();
      const removed = (one.draft.files || []).find((f) => f.id === fileId);
      try {
        await queues.get(id)?.running;
        const { draft } = await call('draft/unattach', { id, fileId, version: find(id)?.draft.version });
        adopt(draft);
        put(id, { problem: '' });
        if (removed) {
          const run = () => core.actions.reattachFile(id, fileId);
          state.undoStack = [...state.undoStack.slice(-39), { label: `Removed ${removed.name}`, items: [], selectedId: state.selectedId, run, giveBack: () => {} }];
          core.setToast(`Removed ${removed.name}`, true);
        }
      } catch (err) {
        core.setToast(err.message);
      } finally {
        if (find(id)) {
          put(id, { isAttaching: false });
          if (find(id).save) saveSoon(id);
        }
      }
      core.notify();
      void core.actions.syncServer();
    },

    async reattachFile(id, fileId) {
      const one = find(id);
      if (!one || !OPEN.includes(one.draft.state) || one.isAttaching || one.isAsked) return;
      put(id, { isAttaching: true });
      core.notify();
      try {
        await queues.get(id)?.running;
        const { draft } = await call('draft/reattach', { id, fileId, version: find(id)?.draft.version });
        adopt(draft);
        put(id, { problem: '' });
      } catch (err) {
        core.setToast(err.message);
      } finally {
        if (find(id)) {
          put(id, { isAttaching: false });
          if (find(id).save) saveSoon(id);
        }
      }
      core.notify();
      void core.actions.syncServer();
    },

    /** Two windows wrote in the same draft. Nothing of either is lost without a choice. @param {string} id @param {'theirs' | 'both'} which */
    async settleConflict(id, which) {
      const one = find(id);
      if (!one?.conflict) return;
      if (which === 'both') {
        try {
          const { draft } = await call('draft/save', { id, ...one.fields, asOther: true });
          core.setToast(`Both are kept. The other text is in Drafts${draft.subject ? `: “${draft.subject}”` : ''}.`);
        } catch (err) {
          core.setToast(err.message);
          return core.notify();
        }
      }
      put(id, { conflict: null, message: '' });
      adopt(one.conflict, { isNew: true });
      core.notify();
      void core.actions.syncServer();
    },
  };
}
