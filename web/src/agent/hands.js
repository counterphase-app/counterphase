import { agentAction } from '../shared/agentAction.js';
/**
 * Does on the page what an agent was asked to do, through what the page has for the person: a press is a click on the same
 * button, and typing is typing in the same field. What it may touch is in table.js. A card and Send need a real click, which
 * nothing here can make. Undo takes back one request as a whole.
 */
import { scrollInPane } from '../shared/scroll.js';
import { isNarrow } from '../shared/widths.js';
import { addressIn, peopleIn } from '../places/mail/people.js';
import { hasOwnText, signedText } from '../places/mail/signature.js';
import { focusWritten, startAnswer } from '../places/mail/composeActions.js';
import { withoutEdit } from './edits.js';
import { isField, isInView } from './describe.js';
import { isOpen, ownerOf, ownerOfId } from './owner.js';
import { mayTouch } from './table.js';

const SECTIONS = { brief: 'today', mail: 'mail', feed: 'feed', calendar: 'event', saved: 'saved', settings: 'settings' };
const MAX_STEPS = 12;
/** Of one request together, so that a large change can't be cut into small ones. */
const MAX_CHANGES = 10;
const MAX_GROUPS = 20;
const APPEARS_MS = 2500;
const DRAWN_MS = 500;
const MAIL_FIELDS = ['to', 'cc', 'subject', 'text', 'account'];

const no = (words) => Object.assign(new Error(words), { isSaid: true });
const MISSING = 'There is no such thing on the page now. Call look_at_screen to see what is there.';
const frame = () => new Promise((resolve) => setTimeout(resolve, 16));

/** @param {{ page: ReturnType<typeof import('./page.js').createAgentPage>, touch: (el: Element) => void, onAsk: (card: any) => void }} parts */
export function createHands({ page, touch, onAsk }) {
  const { root, store, refs } = page;
  /** What each request changed, newest last. @type {Map<string, { edits: any[], steps: any[], changes: number, from: any, hasMoved: boolean, isOver?: boolean }>} */
  const groups = new Map();
  /** Progressive reply text streams, by request key. @type {Map<string, { draftId: string, before: string, lastWritten: string, started: boolean, stopped: boolean, hasOpened: boolean, opening: Promise<any> | null }>} */
  const streams = new Map();
  const now = () => store.getState();

  document.addEventListener('input', (event) => {
    if (!event.isTrusted || /** @type {HTMLElement | null} */ (event.target)?.id !== 'draft-text') return;
    const draftId = /** @type {HTMLElement} */ (event.target).dataset?.id || '';
    for (const s of streams.values()) {
      if (s.started && (!draftId || s.draftId === draftId)) s.stopped = true;
    }
  }, { capture: true });

  function groupOf(key) {
    const { section, statusFilter: status, selectedId: itemId, mobileDetailOpen } = now();
    if (!groups.has(key)) groups.set(key, { edits: [], steps: [], changes: 0, hasMoved: false, from: { section, status, itemId, isOpen: mobileDetailOpen } });
    while (groups.size > MAX_GROUPS) groups.delete(groups.keys().next().value);
    return groups.get(key);
  }

  // ---- Fields --------------------------------------------------------------------------------------

  const draftField = (el) => /^draft-(to|cc|subject|text|account)$/.exec(el.id)?.[1];
  function typeIn(el, value) {
    const kind = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement : el.tagName === 'SELECT' ? HTMLSelectElement : HTMLInputElement;
    /** @type {any} */ (Object.getOwnPropertyDescriptor(kind.prototype, 'value')).set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }
  function setField(el, value, group) {
    if (el.readOnly || el.disabled) throw no('That can’t be changed now.');
    const before = el.value;
    if (before === value) return;
    group.changes += 1;
    const name = draftField(el);
    if (name) {
      const { id } = el.dataset;
      store.changeDraft(id, { [name]: value });
      group.edits.push({ draft: id, name, before, after: value });
    } else {
      typeIn(el, value);
      group.edits.push({ ref: refs.list().find((one) => one.el === el)?.ref, before, after: value });
    }
  }
  /** The words in it stay together with those around them. */
  function insert(el, text, group, { replacesSelected }) {
    const { value } = el;
    const from = el.selectionStart ?? value.length;
    const to = replacesSelected ? el.selectionEnd ?? from : from;
    if (replacesSelected && to === from) throw no('Nothing is selected there.');
    const [head, tail] = [value.slice(0, from), value.slice(to)];
    const gap = !replacesSelected && head && !/\s$/.test(head) && !/^[\s,.;:!?)]/.test(text) ? ' ' : '';
    const after = !replacesSelected && tail && !/^[\s,.;:!?)]/.test(tail) && !/\s$/.test(text) ? ' ' : '';
    setField(el, head + gap + text + after + tail, group);
    const end = (head + gap + text).length;
    el.setSelectionRange?.(end, end);
  }

  // ---- Finding -------------------------------------------------------------------------------------

  /** What a step before it opened can take a moment. @param {string} ref @param {boolean} isLater */
  async function find(ref, isLater) {
    const end = Date.now() + (isLater ? APPEARS_MS : 0);
    for (;;) {
      const el = ref ? refs.find(ref) : page.cursor();
      const owner = el && ownerOf(el, now());
      // The same answer for what is not there and for what it may not know of.
      if (el && el.getClientRects().length && !el.closest('[inert]') && (isOpen(owner) || (!isField(el) && owner.is === 'unknown' && !el.closest('dialog, [data-part="start"], .settings')))) return el;
      if (Date.now() > end) throw no(ref ? MISSING : 'The cursor is in no field. Name the field.');
      await frame();
    }
  }
  function show(el) {
    if (!isInView(el)) agentAction(root, () => el.scrollIntoView({ block: 'center', inline: 'nearest' }));
    touch(el);
  }
  function need(el, ...allowed) {
    const may = mayTouch(el);
    if (may === 'mail') throw no('Use write_mail for the people of a mail.');
    if (may === 'item') throw no('Use the tool that changes items for this.');
    if (!allowed.includes(may)) throw no('Only the person can do that.');
    return may;
  }

  /** With Ask open in Focus, going elsewhere is the person's choice: the panel asks them first. */
  function waitsInFocus(go) {
    const { focus } = now();
    if (!focus?.isOpen || !focus.isAsking) return false;
    store.askToLeaveFocus(go);
    return true;
  }
  const IN_FOCUS = 'The person is in Focus, and is asked whether to leave it. Nothing has happened yet. Don’t try it in another way.';

  // ---- Steps ---------------------------------------------------------------------------------------

  const DO = {
    async press({ ref }, group, how) {
      const el = await find(ref, how.isLater);
      if (isField(el)) throw no('That is a field. Use type, replace, choose or tick.');
      const may = need(el, 'see', 'do', 'asks');
      if (el.disabled) throw no('That can’t be pressed now.');
      show(el);
      if (may === 'asks') {
        const label = (el.getAttribute('aria-label') || el.textContent).replace(/\s+/g, ' ').trim().slice(0, 100);
        onAsk({ kind: 'press', by: how.by, label, press: () => refs.find(ref)?.click() });
        return 'This waits for the person, who sees a button for it. Nothing has happened yet. Don’t try it in another way.';
      }
      if (may === 'do') group.changes += 1;
      else group.hasMoved = true;
      await noting(group, () => agentAction(root, () => el.click()));
      return 'Done.';
    },
    async type({ ref, text }, group, how) {
      const el = await find(ref, how.isLater);
      need(el, 'see', 'do');
      show(el);
      insert(el, text, group, { replacesSelected: false });
      return 'Written.';
    },
    async replace({ ref, text, selected }, group, how) {
      const el = await find(ref, how.isLater);
      need(el, 'see', 'do');
      show(el);
      if (selected) insert(el, text, group, { replacesSelected: true });
      // The agent is not told the signature, so what it writes has none.
      else setField(el, draftField(el) === 'text' && now().mail.drafts[el.dataset.id] ? signedText(now(), now().mail.drafts[el.dataset.id], text) : text, group);
      return 'Written.';
    },
    async choose({ ref, text }, group, how) {
      const el = await find(ref, how.isLater);
      need(el, 'see', 'do');
      if (el.tagName !== 'SELECT') throw no('That is not a choice.');
      const option = [...el.options].find((one) => one.textContent.trim().toLowerCase() === text.trim().toLowerCase());
      if (!option) throw no(`Choose one of: ${[...el.options].map((one) => one.textContent.trim()).join(', ')}`);
      show(el);
      setField(el, option.value, group);
      return 'Chosen.';
    },
    async tick({ ref, on = true }, group, how) {
      const el = await find(ref, how.isLater);
      need(el, 'see', 'do');
      if (el.type !== 'checkbox') throw no('That can’t be ticked.');
      show(el);
      if (el.checked !== on) {
        group.changes += 1;
        group.edits.push({ ref, isTick: true, before: !on, after: on });
        agentAction(root, () => el.click());
      }
      return 'Done.';
    },
    async scroll({ ref, to }, _group, how) {
      if (ref) {
        const el = await find(ref, how.isLater);
        agentAction(root, () => el.scrollIntoView({ block: 'center' }));
        touch(el);
        return 'Done.';
      }
      agentAction(root, () => scrollPage(root, to));
      return 'Done.';
    },
    async select({ ref, text }, _group, how) {
      if (ref) {
        const el = await find(ref, how.isLater);
        need(el, 'see', 'do');
        const at = el.value.indexOf(text);
        if (at < 0) throw no('Those words are not in that field.');
        el.focus({ preventScroll: true });
        el.setSelectionRange(at, at + text.length);
        show(el);
        return 'Selected.';
      }
      const range = rangeOf(root.querySelector('.reader-in .prose, .focus-scroll .prose'), text);
      if (!range || !isOpen(ownerOf(range.startContainer.parentElement, now()))) throw no('Those words are not in the open item.');
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      agentAction(root, () => range.startContainer.parentElement.scrollIntoView({ block: 'center' }));
      return 'Selected.';
    },
    /** The server looked whether the agent may see it. */
    async open({ item }, group) {
      const go = () => agentAction(root, () => store.openInPlace(item, { isNarrow: isNarrow() }));
      if (item !== now().selectedId && waitsInFocus(go)) return IN_FOCUS;
      group.hasMoved = true;
      go();
      return 'Opened.';
    },
    async go({ place }, group) {
      const go = () => (place === 'algorithm' ? store.openSetting('you.rules') : agentAction(root, () => store.setSection(SECTIONS[place])));
      if (waitsInFocus(go)) return IN_FOCUS;
      group.hasMoved = true;
      go();
      return 'Done.';
    },
    mail: writeMail,
    async attach({ draft, noFolder }, group, how) {
      if (noFolder) {
        onAsk({ kind: 'setting', by: how.by, label: 'No folders are open for your agent to attach files from.', button: 'Open Settings', open: () => store.openSetting('mail.attachFolders') });
        throw no('No folders are open for your agent to attach files from. Choose one in Settings, Privacy & agents, “Folders agents may attach files from”.');
      }
      if (!draft?.id) throw no('That file could not be attached.');
      const one = now().mail.drafts[draft.id];
      if (!one) throw no('This draft is no longer here.');
      if (ownerOfId(now(), draft.id)?.is !== 'draft') throw no('This draft is private, so your agent cannot attach files to it.');
      const beforeIds = new Set((one.draft.files || []).map((file) => file.id));
      store.adoptDraft(draft);
      const added = (draft.files || []).find((file) => !beforeIds.has(file.id)) || (draft.files || []).at(-1);
      if (added) {
        group.edits.push({ draft: draft.id, attachedFileId: added.id });
        group.changes += 1;
      }
      await frame();
      const el = document.querySelector('.compose-files .compose-file:last-child') || document.querySelector('.compose-files');
      if (el) show(el);
      return added ? `Attached ${added.name}.` : 'Attached.';
    },
  };

  function openMailInfo(replyId) {
    const state = now();
    const id = replyId || (state.selectedItem?.kind === 'mail' ? state.selectedItem.id : '');
    if (!id) return null;
    const detail = state.mail?.details?.[id];
    return { id, files: (detail?.files || []).map(({ n, name }) => ({ n, name })) };
  }

  /**
   * The reply to a mail, or a new one. The people were found by the server, in mail that the agent may see.
   * @param {{ reply?: string, text?: string, at?: 'whole' | 'cursor' | 'selected', subject?: string, to?: string[], cc?: string[], isOnlyThese?: boolean, everyone?: boolean, offer?: { field: 'to' | 'cc', people: string[] }[] }} step
   */
  async function writeMail({ reply, account, text, at = 'whole', subject, to = [], cc = [], isOnlyThese, everyone, offer = [] }, group, how) {
    const asked = () => (reply ? now().mail.details[reply]?.answer : now().mail.writing);
    if (reply && !store.reviewReplyHere?.(reply) && now().selectedItem?.id !== reply) {
      agentAction(root, () => store.openInPlace(reply, { isNarrow: isNarrow() }));
      group.hasMoved = true;
    }
    const wasOpen = Boolean(now().mail.drafts[asked()] && document.getElementById('draft-text')?.dataset.id === asked());
    if (reply && !now().mail.drafts[asked()]) await startAnswer({ store, id: reply, root });
    else if (!reply && (!asked() || now().mail.drafts[asked()]?.draft?.reply)) {
      // A new mail is written in Mail.
      if (now().section !== 'mail') store.setSection('mail');
      await store.writeMail(account);
    }
    const id = asked();
    const one = now().mail.drafts[id];
    if (!one) throw no('The mail could not be opened.');
    // The person writes it from an account that the agent may not see.
    if (ownerOfId(now(), id)?.is !== 'draft') throw no('That mail is private. Only the person can write in it.');
    if (one.isAsked || !['draft', 'refused'].includes(one.draft.state)) throw no('That mail is on its way, so it can’t be changed.');
    if (text !== undefined && at === 'whole') text = signedText(now(), one, text);
    const fields = {};
    const people = { to, cc: [...cc, ...(everyone ? othersOn(one) : [])] };
    for (const name of /** @type {const} */ (['to', 'cc'])) {
      const here = isOnlyThese && people[name].length ? '' : one.fields[name].trim().replace(/[,;]+$/, '');
      const added = people[name].filter((person) => !`${one.fields.to},${one.fields.cc}`.toLowerCase().includes(addressIn(person)) || (isOnlyThese && !here));
      if (added.length) Object.assign(fields, { [name]: [here, ...added].filter(Boolean).join(', ') });
    }
    if (subject !== undefined && !one.draft.reply) fields.subject = subject;
    const box = /** @type {HTMLTextAreaElement | null} */ (document.getElementById('draft-text'));
    const stream = how.key ? streams.get(how.key) : null;
    const streamActive = Boolean(stream?.started && stream.draftId === id);
    const personTyped = streamActive && (stream.stopped || one.fields.text !== stream.lastWritten);
    if (personTyped) stream.stopped = true;
    if (text !== undefined && at === 'whole' && !streamActive && hasOwnText(now(), one) && one.fields.text !== text) {
      const original = one.fields.text;
      onAsk({
        kind: 'replace-draft', draftId: id, replyId: reply || '', label: 'Replace the text in your draft?', preview: text,
        press() {
          const draft = now().mail.drafts[id];
          if (!draft || draft.fields.text !== original || ownerOfId(now(), id)?.is !== 'draft'
              || draft.isAsked || !['draft', 'refused'].includes(draft.draft.state)) return;
          store.writeAsAgent(id, { text }, []);
          store.agentWrote(() => takeBack({ draft: id, name: 'text', before: original, after: text }));
        },
      });
      return 'The existing draft is waiting for the person to choose Keep mine or Replace.';
    }
    if (text !== undefined && at === 'whole' && !personTyped) fields.text = text;
    const before = { ...one.fields };
    if (Object.keys(fields).length) {
      store.writeAsAgent(id, fields, [...people.to, ...people.cc]);
      for (const [name, after] of Object.entries(fields)) {
        if (name === 'text' && streamActive && !personTyped) {
          const existing = group.edits.find((edit) => edit.isStream && edit.draft === id && edit.name === 'text');
          if (existing) existing.after = after;
          else group.edits.push({ draft: id, name, before: stream.before, after });
          stream.lastWritten = after;
        } else if (before[name] !== after) {
          group.edits.push({ draft: id, name, before: before[name], after });
        }
      }
      if (!streamActive || Object.keys(fields).some((name) => name !== 'text')) group.changes += 1;
    }
    if (text !== undefined && at !== 'whole') {
      if (!box) throw no('The text of the mail is not on the page.');
      insert(box, text, group, { replacesSelected: at === 'selected' });
    }
    for (const { field, people: found } of offer) onAsk({ kind: 'person', by: how.by, draftId: id, replyId: reply || '', label: `Who do you mean for ${field === 'cc' ? 'Cc' : 'To'}?`, people: found, take: (person) => store.writeAsAgent(id, { [field]: [now().mail.drafts[id].fields[field].trim().replace(/[,;]+$/, ''), person].filter(Boolean).join(', ') }, []) });
    await frame();
    // The page can draw a mail that was just opened a little later.
    for (const end = Date.now() + DRAWN_MS; !wasOpen && Date.now() < end && document.getElementById('draft-text')?.dataset.id !== id;) await frame();
    for (const name of [...Object.keys(fields), ...(text !== undefined && !personTyped ? ['text'] : [])]) {
      const el = document.getElementById(`draft-${name}`);
      if (el) touch(el);
    }
    // Once, and only in a mail that this request opened: one that was open already is where the person is.
    if ((!wasOpen || stream?.hasOpened) && !personTyped && !group.hasFocused && !isNarrow()) {
      group.hasFocused = true;
      focusWritten({ store, id, root });
    }
    scrollInPane(document.querySelector('.compose-foot') || document.getElementById('draft-text'));
    group.lastDraft = { draftId: id, openMail: openMailInfo(reply) };
    return personTyped ? 'The person started typing, so their words were kept.' : 'Written.';
  }

  /** What a press did that has an Undo of its own. */
  async function noting(group, work) {
    const was = new Set(now().undoStack);
    const drafts = now().mail?.drafts || {};
    work();
    await frame();
    group.steps.push(...now().undoStack.filter((entry) => !was.has(entry) && (entry.run || entry.step)));
    for (const [id, one] of Object.entries(now().mail?.drafts || {})) {
      for (const name of MAIL_FIELDS) if (drafts[id] && drafts[id].fields[name] !== one.fields[name]) group.edits.push({ draft: id, name, before: drafts[id].fields[name], after: one.fields[name] });
    }
  }

  return {
    /**
     * @param {any[]} steps @param {{ key: string, by: string }} how   `key` is the request that they belong to
     * @returns {Promise<{ done: string[], isStopped?: boolean, didChange?: boolean }>} What became of each one. After one that can't be done, the rest is left
     */
    async run(steps, { key, by }) {
      const group = groupOf(key);
      group.lastDraft = null;
      const done = [];
      for (const [n, step] of steps.slice(0, MAX_STEPS).entries()) {
        try {
          if (group.isOver) throw no('The person stopped this. Don’t go on.');
          if (group.changes >= MAX_CHANGES) throw no(`That was enough for one request: ${MAX_CHANGES} changes. Ask the person whether to go on.`);
          if (document.querySelector('dialog[open]') || now().start?.isOpen) throw no('A window is open that only the person can use.');
          if (!Object.hasOwn(DO, step.do)) throw no('That is not something that can be done here.');
          done.push(await DO[step.do](step, group, { isLater: n > 0, by, key }));
          await frame();
          performance.mark('agent:step');
        } catch (err) {
          done.push(err.isSaid ? err.message : 'That did not work.');
          return { done, isStopped: true, didChange: group.changes > 0, ...(group.lastDraft || {}) };
        }
      }
      return { done, didChange: group.changes > 0, ...(group.lastDraft || {}) };
    },
    async openDraft(reply, { key }) {
      try {
        const state = now();
        const group = groupOf(key);
        const openMailId = reply || (state.selectedItem?.kind === 'mail' ? state.selectedItem.id : '');
        let id = reply ? state.mail.details[reply]?.answer : (state.mail.writing || (openMailId ? state.mail.details[openMailId]?.answer : ''));
        if (!id && openMailId) {
          await startAnswer({ store, id: openMailId, root });
          id = now().mail.details[openMailId]?.answer;
          group.hasMoved = true;
        }
        if (!id || !now().mail.drafts[id]) return { problem: 'Open a mail or start writing one before attaching a file.' };
        if (ownerOfId(now(), id)?.is !== 'draft') return { problem: 'This draft is private, so your agent cannot attach files to it.' };
        return { draftId: id, openMail: openMailInfo(openMailId) };
      } catch (err) {
        return { problem: err?.isSaid ? err.message : 'The mail could not be opened.' };
      }
    },
    async stream({ key, text, reply, at = 'whole', isNew = false }) {
      if (!key || !text || at !== 'whole') return;
      const group = groupOf(key);
      if (group.isOver || document.querySelector('dialog[open]') || now().start?.isOpen) return;
      let s = streams.get(key);
      if (!s) {
        s = { draftId: '', before: '', lastWritten: '', started: false, stopped: false, hasOpened: false, opening: null };
        streams.set(key, s);
      }
      if (s.stopped) return;
      const asked = () => (reply && !isNew ? now().mail.details[reply]?.answer : now().mail.writing);
      if (!asked() && reply && !isNew && now().selectedItem?.id === reply) {
        store.reviewReplyHere?.(reply);
        s.hasOpened = true;
        s.opening ||= startAnswer({ store, id: reply, root }).finally(() => { s.opening = null; });
        await s.opening.catch(() => {});
      }
      if (s.stopped || group.isOver) return;
      const id = asked();
      const one = id ? now().mail.drafts[id] : null;
      if (!one || ownerOfId(now(), id)?.is !== 'draft' || one.isAsked || !['draft', 'refused'].includes(one.draft.state)) return;
      if (s.started && one.fields.text !== s.lastWritten) {
        s.stopped = true;
        return;
      }
      if (!s.started && hasOwnText(now(), one)) return;
      text = signedText(now(), one, text);
      if (!s.started) {
        s.started = true;
        s.draftId = id;
        s.before = one.fields.text;
        group.changes += 1;
        group.edits.push({ draft: id, name: 'text', before: s.before, after: text, isStream: true });
        performance.mark('agent:first-word');
      } else {
        const existing = group.edits.find((edit) => edit.isStream && edit.draft === id && edit.name === 'text');
        if (existing) existing.after = text;
      }
      s.lastWritten = text;
      store.writeAsAgent(id, { text }, []);
    },
    canUndo: (key) => Boolean(groups.get(key)?.edits.length || groups.get(key)?.steps.length || groups.get(key)?.hasMoved),
    stop(key) {
      groupOf(key).isOver = true;
      const s = streams.get(key);
      if (s) s.stopped = true;
    },
    /** @returns {boolean} Whether there was something to take back here */
    undo(key) {
      const group = groups.get(key);
      if (!group) return false;
      groups.delete(key);
      streams.delete(key);
      for (const edit of [...group.edits].reverse()) takeBack(edit);
      const { undoStack } = now();
      for (const entry of [...group.steps].reverse()) if (undoStack.includes(entry)) store.undoOne(entry);
      // Only looking somewhere else is taken back by going back. After a change the person sees what was changed.
      if (!group.edits.length && !group.steps.length && group.hasMoved) agentAction(root, () => store.goTo(group.from));
      return true;
    },
  };

  function takeBack({ draft, name, ref, isTick, before, after, attachedFileId }) {
    if (draft && attachedFileId) {
      void store.unattachFile(draft, attachedFileId);
      return;
    }
    if (draft) {
      const one = now().mail.drafts[draft];
      if (one) store.writeAsAgent(draft, { [name]: withoutEdit(before, after, one.fields[name] ?? '') }, null);
      return;
    }
    const el = refs.find(ref);
    if (!el) return;
    if (isTick) return void (el.checked === after && el.click());
    typeIn(el, el.tagName === 'SELECT' ? (el.value === after ? before : el.value) : withoutEdit(before, after, el.value));
  }
}

const othersOn = ({ draft }) => peopleIn(draft.reply?.everyone || '');

/** The text that the person reads, or else the list. @param {HTMLElement} root @param {'top' | 'bottom' | 'up' | 'down'} to */
export function scrollPage(root, to) {
  const box = [...root.querySelectorAll('.focus-scroll, .detail-col, .feed-col')].find((one) => isInView(one) && one.scrollHeight > one.clientHeight + 4) || document.scrollingElement;
  const far = { top: -1e7, bottom: 1e7, up: -box.clientHeight * 0.8, down: box.clientHeight * 0.8 }[to] ?? 0;
  box.scrollBy({ top: far, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

/** Words can go over several elements. */
function rangeOf(el, words) {
  if (!el) return null;
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const nodes = [];
  let all = '';
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    nodes.push({ node, from: all.length });
    all += node.data;
  }
  const at = all.indexOf(words);
  if (at < 0) return null;
  const place = (n) => nodes.findLast(({ from }) => from <= n);
  const range = document.createRange();
  const [start, end] = [place(at), place(at + words.length - 1)];
  range.setStart(start.node, at - start.from);
  range.setEnd(end.node, at + words.length - end.from);
  return range;
}
