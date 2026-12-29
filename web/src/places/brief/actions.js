import { itemClicks } from '../../shared/itemClicks.js';
import { openMenu } from '../../shared/menu.js';
import { isNarrow } from '../../shared/widths.js';
import { contextSource } from '../ask/context.js';
import { isForAgent } from '../mail/voice.js';
import { hasAi } from '../ask/words.js';
import { startAnswer } from '../mail/composeActions.js';
import { hasOwnText, withoutSignature } from '../mail/signature.js';
import { worthReadingMail } from '../mail/list.js';
import { missedOf, overviewMissed } from './missed.js';
import { hidePart, movePart, partsOf } from './parts.js';
import { choicesOf } from './settings.js';
import { boardActions } from './boardActions.js';

export const TASK_EXAMPLE = 'Add a task for my agent: draft a checklist for moving house';
export const REMINDER_EXAMPLE = 'Remind me to buy eggs tomorrow';
export const FIRST_TASK_PROMPT = TASK_EXAMPLE;

function focusAskBox(root) {
  const focusNow = () => {
    const box = root?.querySelector?.('#ask-input') || (typeof document !== 'undefined' ? document.getElementById('ask-input') : null);
    if (!box) return false;
    box.focus?.({ preventScroll: true });
    const end = typeof box.value === 'string' ? box.value.length : 0;
    box.setSelectionRange?.(end, end);
    return true;
  };
  if (!focusNow() && typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => focusNow());
  }
}

function tryExampleInAsk(store, root, example, { fallbackToCopy = false } = {}) {
  const state = store.getState?.() || {};
  const noAiConfigured = Boolean(state.server && (!state.server.ask || (state.server.ai && !hasAi(state))));
  if (fallbackToCopy && noAiConfigured) {
    void store.copyWorkPrompt?.('No AI is set up in Counterphase yet. Copied a prompt for your agent instead.');
    return;
  }
  store.openPanel?.('ask');
  const box = root?.querySelector?.('#ask-input') || (typeof document !== 'undefined' ? document.getElementById('ask-input') : null);
  // Something is already being written in Ask: keep it, open the same conversation, and only focus it.
  // The box on screen says what is there now; the kept draft only when the box isn't drawn.
  if (box && typeof box.value === 'string' ? box.value.length > 0 : Boolean(state.ask?.draft)) {
    store.openAsk?.(undefined, { isNew: false });
    focusAskBox(root);
    return;
  }
  store.openAsk?.(undefined, { isNew: true, draft: example, exampleLabel: true });
  focusAskBox(root);
}

/** Lines that are not about an item open the part of Settings that they are about. */
const HOOKS = { mail: 'openMail', sources: 'openSources' };

function runMissedAction(context) {
  const { store, el, id, root } = context;
  const state = store.getState();
  const entry = overviewMissed(state).find((one) => one.id === id) ?? missedOf(state).find((one) => one.id === id);
  const act = entry?.actions?.[Number(el.dataset.actIndex)];
  if (!act) return;

  switch (act.kind) {
    case 'open-item':
      if (act.itemId) itemClicks['select-item']({ ...context, id: act.itemId });
      break;
    case 'reply-mail':
      if (act.itemId) {
        if (state.isServerMode && typeof store.answerMail === 'function') {
          store.openInPlace?.(act.itemId, { isNarrow: isNarrow() });
          void startAnswer({ store, id: act.itemId, root });
        } else {
          itemClicks['select-item']({ ...context, id: act.itemId });
        }
      }
      break;
    case 'open-clash':
      store.setSection('event');
      if (act.day && typeof store.setCalendarView === 'function') store.setCalendarView('day', act.day);
      if (act.itemId && typeof store.openEntry === 'function') void store.openEntry(act.itemId);
      break;
    case 'open-calendar-day':
      store.setSection('event');
      if (act.day && typeof store.setCalendarView === 'function') store.setCalendarView('day', act.day);
      break;
    case 'done-reminder':
      if (act.reminderId) void store.tickReminder?.(act.reminderId);
      break;
    case 'open-reminders':
      store.setSection('event');
      if (act.reminderId && typeof store.openEntry === 'function') void store.openEntry(act.reminderId);
      break;
    case 'answer-agent':
      if (act.messageId && act.answer !== undefined) {
        void store.answerMessage?.(act.messageId, act.answer, act.revision);
      }
      break;
    case 'open-agent-question': {
      const card = root?.querySelector?.(`[data-message-id="${CSS.escape(act.messageId || '')}"]`);
      const input = card?.querySelector?.('input[name="answer"], button');
      card?.scrollIntoView?.({ block: 'center' });
      input?.focus?.();
      break;
    }
    case 'done-task':
      if (act.taskId) void store.tickTask?.(act.taskId, true);
      break;
    case 'open-task': {
      const row = root?.querySelector?.(`[data-key="work-${CSS.escape(act.taskId || '')}"]`);
      row?.scrollIntoView?.({ block: 'center' });
      row?.querySelector?.('button')?.focus?.();
      break;
    }
    case 'open-project':
      if (act.isFolder) {
        store.setSection('progress');
        if (act.projectId && !store.getState().progress?.openIds?.includes(act.projectId)) {
          store.toggleProgressProject?.(act.projectId);
        }
      } else {
        const row = root?.querySelector?.(`[data-key="work-${CSS.escape(act.projectId || '')}"]`);
        row?.scrollIntoView?.({ block: 'center' });
        row?.querySelector?.('button')?.focus?.();
      }
      break;
    default:
      break;
  }
}

export const briefActions = {
  'brief-edition-slot': ({ store, el }) => store.chooseWrittenEdition(el.dataset.slot === 'day' ? 'day' : Number(el.dataset.slot)),
  'brief-toggle-priorities': ({ store }) => store.toggleBriefPriorities(),
  'brief-short-read': ({ store }) => store.toggleBriefShortRead(),
  // Catch up is a view of the Feed, so the Feed opens first.
  'hide-without-ai': ({ store }) => store.hideWithoutAi(),
  'brief-catch-up': ({ store }) => { store.setSection('feed'); store.openCatchUp(); },
  async 'brief-edition-reply'({ store, id, root, event }) {
    const state = store.getState();
    const item = contextSource(state, id);
    if (!event?.isTrusted || item?.mail?.box !== 'inbox' || item.mail.isAnswered || !isForAgent(state, item)) return;
    const suggestion = item.mail.replies?.[0]?.text;
    if (!suggestion) return;
    store.openInPlace(id, { isNarrow: isNarrow() });
    await startAnswer({ store, root, id });
    const current = store.getState();
    const source = contextSource(current, id);
    const draft = current.mail.drafts[current.mail.details[id]?.answer];
    if (current.openedId === id && source && isForAgent(current, source) && source.mail.replies?.[0]?.text === suggestion && draft && !hasOwnText(current, draft)) {
      store.suggestInDraft(id, 0);
    }
  },
  'brief-edition-retry': ({ store }) => void store.retryWrittenEdition(),
  'toggle-pins': ({ store }) => store.togglePins(),
  'toggle-rest': ({ store }) => store.toggleRest(),
  'next-page': ({ store, hooks, root }) =>
    void store.showNextPage(hooks.seenItems?.()).then((isShown) => {
      const list = isShown && root.querySelector('.feed-col');
      if (list) list.scrollTop = 0;
    }),
  /** A reply written on a "Waiting for you" card, without leaving the Brief (Test 7, B7). */
  async 'brief-reply'({ store, id, root }) {
    const state = store.getState();
    if (state.isReadOnly) return;
    store.showBriefReply(id);
    if (!state.mail.details[id]?.answer || !state.mail.drafts[state.mail.details[id].answer]) await store.answerMail(id);
    if (store.getState().briefReplyId !== id) return;
    if (!store.getState().mail.details[id]?.answer) return store.showBriefReply(null);
    store.showBriefReply(id);
    globalThis.requestAnimationFrame?.(() => root.querySelector(`#brief-reply-${CSS.escape(id)}`)?.focus());
  },
  async 'brief-reply-send'({ store, id, root }) {
    const state = store.getState();
    const draftId = state.mail.details[id]?.answer;
    const text = root.querySelector(`#brief-reply-${CSS.escape(id)}`)?.value.trim();
    if (!draftId || !text || !withoutSignature(state, state.mail.drafts[draftId], text).trim()) return root.querySelector(`#brief-reply-${CSS.escape(id)}`)?.focus();
    store.changeDraft(draftId, { text });
    await store.sendDraft(draftId);
    const after = store.getState().mail.drafts[draftId];
    if (!after || (!after.problem && !after.isAsked)) store.showBriefReply(null);
  },
  'brief-reply-close': ({ store }) => store.showBriefReply(null),
  ...boardActions,
  'back-to-brief': ({ store, hooks }) => (hooks.back ? hooks.back(() => store.setSection('today')) : store.setSection('today')),
  'next-greeting': ({ store }) => void store.nextGreeting(),
  'missed-open': (context) => runMissedAction(context),
  'missed-do': (context) => runMissedAction(context),
  'missed-answer': (context) => runMissedAction(context),
  'missed-not-important': ({ store, id }) => void store.dismissMissed?.(id),
  'part-menu'({ store, el, id, root }) {
    const state = store.getState();
    const choose = (parts) => void store.chooseForBrief({ parts });
    const name = partsOf(state).find((one) => one.id === id)?.name || '';
    // Past those that have nothing to show now, so that each step can be seen.
    const shown = [...root.querySelectorAll('[data-action="part-menu"]')].map((one) => one.dataset.id);
    const at = shown.indexOf(id);
    const isEdition = Boolean(el.closest?.('.brief-edition'));
    const grouping = state.server?.brief?.choices?.feedGrouping || 'groups';
    openMenu(el, [
      ...(id === 'picks' ? [
        { label: 'Read, Watch, Listen', isOn: grouping === 'groups', act: () => void store.chooseForBrief({ feedGrouping: 'groups' }) },
        { label: 'One list', isOn: grouping === 'list', act: () => void store.chooseForBrief({ feedGrouping: 'list' }) },
        null,
      ] : []),
      ...(!isEdition && at > 0 ? [{ label: 'Move up', icon: 'up', act: () => choose(movePart(state, id, shown[at - 1])) }] : []),
      ...(!isEdition && at < shown.length - 1 ? [{ label: 'Move down', icon: 'down', act: () => choose(movePart(state, shown[at + 1], id)) }] : []),
      { label: 'Hide', note: 'Show it again in Settings, under Brief & Feed', icon: 'eye', act: () => choose(hidePart(state, id, true)) },
    ], name);
  },
  'open-need': ({ el, hooks }) => hooks[HOOKS[el.dataset.open]]?.(),
  'do-need': ({ store, el, id }) => void store.doNeed(id, Number(el.dataset.at)),
  'brief-setup-tasks': ({ store, root }) => tryExampleInAsk(store, root, TASK_EXAMPLE, { fallbackToCopy: true }),
  'brief-setup-projects': ({ store }) => void store.openProjectChooser(),
  'brief-setup-journal': ({ store }) => store.toggleGettingStartedJournal?.(),
  'brief-journal-share': ({ store }) => store.toggleGettingStartedJournalShare?.(),
  async 'brief-journal-start'({ store }) {
    const state = store.getState?.() || {};
    const shareWithAgent = Boolean(state.gettingStarted?.journalShare);
    const res = await store.setJournalSettings?.({ enabled: true, shareWithAgent });
    if (res === null || res?.ok === false) return;
    const nextState = store.getState?.() || state;
    if (choicesOf(nextState)?.parts?.hidden?.includes('journal')) {
      void store.chooseForBrief?.({ parts: hidePart(nextState, 'journal', false) });
    }
    store.toggleGettingStartedJournal?.(false);
    store.toggleJournalFold?.(false);
  },
  'brief-connect-agent': ({ store }) => void store.copyWorkPrompt(),
  'brief-add-reminder': ({ store, root }) => tryExampleInAsk(store, root, REMINDER_EXAMPLE),
  'brief-shape-try': ({ store }) => store.toggleGettingStartedShape?.(),
  'brief-hide-getting-started': ({ store }) => void store.hideGettingStarted?.(),
  'brief-dismiss-getting-started-step': ({ store, el }) => void store.dismissGettingStartedStep?.(el?.dataset?.step),
  'brief-show-getting-started': ({ store }) => void store.showGettingStarted?.(),
  'brief-done-reminder': ({ store, id }) => void store.tickReminder?.(id),
  'open-mail-reading'({ store, root }) {
    const state = store.getState();
    const [first] = worthReadingMail(state);
    store.showFilter?.(false);
    store.setSection('mail');
    if (store.getState().statusFilter !== 'active') store.setStatusFilter('active');
    if (store.getState().view.folded.includes('mail:reading')) store.toggleFold('mail:reading');
    if (first) store.selectItem(first.id);
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => root?.querySelector?.('#mail-reading')?.scrollIntoView({ block: 'start' }));
    }
  },
  'brief-ticket-pass': (context) => void downloadTicketPass(context),
  'brief-ticket-qr': (context) => void showTicketQr(context),
};

/** The pass arrives as base64 and leaves as a real `.pkpass` download, never a JSON page. */
function downloadPassBytes(name, base64, type) {
  const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  Object.assign(document.createElement('a'), { href: url, download: name || 'ticket.pkpass' }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** A small inline note under one ticket card, so a failed action still says why. */
function showTicketNote(el, text) {
  const card = el?.closest?.('.brief-ticket');
  if (!card) return;
  let note = card.querySelector('.brief-ticket-note');
  if (!note) {
    note = document.createElement('div');
    note.className = 'brief-ticket-note';
    card.append(note);
  }
  note.textContent = text;
}

/** Fetch the sender-supplied pass from the person-only route and hand it to the browser as a download. */
async function downloadTicketPass({ el, hooks }) {
  const sourceMailId = el.dataset.sourceMailId || '';
  const attachmentId = el.dataset.attachmentId || '';
  try {
    const answer = await hooks.ticketWallet?.pass(sourceMailId, attachmentId);
    if (!answer?.ok || !answer.data) throw new Error('Couldn’t download the Wallet pass. Look for the ticket in the original email.');
    downloadPassBytes(answer.name, answer.data, answer.contentType || 'application/vnd.apple.pkpass');
  } catch (err) {
    showTicketNote(el, err?.message || 'Could not download the ticket.');
  }
}

/** A reader needs four light modules around the code, and each module needs a few pixels to scan. */
const QR_QUIET_MODULES = 4;
const QR_MODULE_PX = 4;

/**
 * Rows of '0'/'1' (dark is '1') into a crisp, high-contrast black-on-white SVG with a four-module
 * quiet border. Pure and deterministic, so tests can assert the exact rendered geometry.
 *
 * @param {string[]} rows
 * @returns {string}
 */
export function qrMatrixSvg(rows) {
  if (!Array.isArray(rows) || !rows.length) return '';
  const size = rows.length;
  const total = size + QR_QUIET_MODULES * 2;
  const dark = [];
  for (let y = 0; y < size; y += 1) {
    const row = String(rows[y] ?? '');
    for (let x = 0; x < size; x += 1) {
      if (row[x] === '1') dark.push(`<rect x="${x + QR_QUIET_MODULES}" y="${y + QR_QUIET_MODULES}" width="1" height="1"/>`);
    }
  }
  const px = total * QR_MODULE_PX;
  return `<svg viewBox="0 0 ${total} ${total}" width="${px}" height="${px}" shape-rendering="crispEdges" role="img" aria-label="QR code" style="max-width:100%;height:auto"><rect width="${total}" height="${total}" fill="#ffffff"/><g fill="#000000">${dark.join('')}</g></svg>`;
}

/** The matrix is pure data: turn it into SVG DOM through a parser, never `innerHTML`. */
function svgFromMatrix(rows) {
  return new DOMParser().parseFromString(qrMatrixSvg(rows), 'text/html').body.firstElementChild;
}

/** Fetch the validated pass, build its QR matrix on the server, and draw a real scannable code in the card. */
async function showTicketQr({ el, hooks }) {
  const sourceMailId = el.dataset.sourceMailId || '';
  const ticketIndex = el.dataset.ticketIndex || '0';
  try {
    const answer = await hooks.ticketWallet?.qr(sourceMailId, ticketIndex);
    const matrix = answer?.ok === false ? null : (Array.isArray(answer?.matrix) ? answer.matrix : null);
    if (!matrix || !matrix.length) {
      showTicketNote(el, 'This ticket has no scannable QR code.');
      return;
    }
    const card = el?.closest?.('.brief-ticket');
    if (!card) return;
    let view = card.querySelector('.brief-ticket-qr');
    if (!view) {
      view = document.createElement('div');
      view.className = 'brief-ticket-qr';
      card.append(view);
    }
    view.replaceChildren(svgFromMatrix(matrix));
  } catch (err) {
    showTicketNote(el, err?.message || 'Could not show the QR code.');
  }
}
