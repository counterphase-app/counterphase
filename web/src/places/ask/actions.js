import { canAskAbout, isAnswering } from './dock.js';
import { transcriptOfferActions } from './transcriptOffer.js';
import { focusSoon } from '../../shared/focusSoon.js';
import { playableOf } from '../../player/playable.js';
import { canAttach, canPrepareNotes, contextSource } from './context.js';
import { isForAgent } from '../mail/voice.js';
import { hasOwnText } from '../mail/signature.js';
import { forgetDrafts, forgetKeptDraft } from '../../shared/drafts.js';
import { openMenu, openPopover } from '../../shared/menu.js';
import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { isNarrow } from '../../shared/widths.js';
import { openItem, readerItem, seenNow } from './screen.js';
import { conversationFile, fileOf } from './answer.js';
import { downloadText } from '../../shared/download.js';
import { exportMenu } from '../../shared/exportMenu.js';

const field = () => /** @type {HTMLTextAreaElement | null} */ (document.getElementById('ask-input'));
/** On a phone the keyboard would cover the sheet, so there the person taps the box. */
export const focusAsk = () => typeof window !== 'undefined' && !isNarrow() && requestAnimationFrame(() => field()?.focus({ preventScroll: true }));

/** Clears the box only once the question is really there. */
async function send(store, text, root) {
  const draftKey = field()?.dataset.draft;
  const isSent = await store.sendQuestion(text);
  // Sent: the text kept for the box of a new conversation must not come back in the next one.
  if (isSent && root && draftKey) forgetKeptDraft(root, draftKey);
  const box = field();
  if (isSent && box && box.value.trim() === text.trim()) {
    box.value = '';
    box.dispatchEvent(new Event('input', { bubbles: true }));
  }
}

const ASK_BAR = '.detail-col :is(#reader-ask-form textarea, .mail-write .ask-ideas .qs, .reply-dock-field [data-action="open-ask"])';
const ASK_PILL = '.detail-col .ask-pill-open, .detail-col .mail-write [data-action="ask-bar-open"]';

/** The A key on an item whose Ask bar is minimised opens the bar. @returns {boolean} */
export function openAskBarHere(store) {
  const { ask } = store.getState();
  const pill = typeof document === 'undefined' ? null : document.querySelector('.detail-col .ask-pill-open');
  if (!pill?.getClientRects().length || ask.conversation?.isWorking || ask.hasNews) return false;
  store.setAskBarOpen(true);
  focusSoon(document, ASK_BAR);
  return true;
}

function minimiseAskBar(store, root) {
  const state = store.getState();
  const item = readerItem(state);
  if (item && isAnswering(state, item)) return false;
  store.setAskBarOpen(false);
  focusSoon(root, ASK_PILL);
  return true;
}

/** Escape in the empty Ask bar minimises it. With words in it, Escape does what it does in every field. @returns {boolean} */
export function escapeInAskBar(event, store, root) {
  if (event.key !== 'Escape' || event.isComposing || !event.target.matches?.('#reader-ask-form textarea') || event.target.value.trim()) return false;
  if (!minimiseAskBar(store, root)) return false;
  event.preventDefault();
  event.stopPropagation();
  return true;
}

/** The round button of a phone, and the A key: what is open now, or what still runs, or else something new. */
export function openAskHere(store) {
  const state = store.getState();
  const item = openItem(state);
  if (state.ask.conversation?.isWorking || state.ask.hasNews) store.openAsk();
  else store.openAsk(item?.private ? undefined : item?.id);
  focusAsk();
}

async function openSource({ store, id }) {
  const state = store.getState();
  if (!state.items.some((item) => item.id === id) && !(await store.bringBack({ id, isHere: true }))) return;
  if (isNarrow()) store.togglePanel(false);
  store.openInPlace(id, { isNarrow: isNarrow() });
}

const capital = (text) => text[0].toUpperCase() + text.slice(1);

function openEye({ store, el }) {
  openPopover(el, 'What Ask can read', 'ask-pop', () => {
    const state = store.getState();
    const { item, list, filter, passage, place } = seenNow(state);
    const rows = [
      ['panel', place && `You are in ${place}`], [item?.kind, item?.title], ['marker', passage && `Selected: “${passage.text.replace(/\s+/g, ' ').slice(0, 90)}”`],
      ['many', list && `${list.label}: ${list.ids.length} ${list.ids.length === 1 ? 'item' : 'items'} in the list`], ['filter', filter && `Filtered by “${filter}”`],
    ].filter(([, words]) => words);
    return `<h2>What Ask can read</h2>${state.ask.seesScreen
      ? `<ul>${rows.map(([icon, words]) => `<li>${iconSvg(icon, 15)}<span>${escapeHtml(capital(words))}</span></li>`).join('')}</ul><p>So you can say “this”, “these” or “this sentence”. It changes as you move. Private items are never included.</p>`
      : '<p>Only the sources that you add yourself.</p>'}
      <button type="button" class="btn">${state.ask.seesScreen ? 'Don’t let Ask see the screen' : 'Let Ask see the screen'}</button>`;
  }, () => store.setAskScreen(!store.getState().ask.seesScreen));
}

async function openGuard({ store, el }) {
  const text = await store.briefForAgent();
  let isCopied = false;
  openPopover(el, 'Guarded', 'ask-pop', () => `<h2>Guarded</h2>
    <p>Mail and articles can contain text that was written to mislead an agent. In Ask, yours can only read what Counterphase shows it, and change things that you can undo.</p>
    <p>It can’t send anything, delete without your click, open websites, or use your files and other accounts. What you ask, and what it reads for that, does go to your AI.</p>
    ${text ? `<p>Your own agent outside Counterphase has no such limits. You can take your questions there, with the titles of what they were about.</p><button type="button" class="btn">${isCopied ? 'Copied. Paste it into your agent' : 'Continue with my full agent'}</button>` : ''}`, () => {
    isCopied = Boolean(navigator.clipboard);
    const fail = () => store.say('Your browser didn’t allow copying.');
    if (isCopied) navigator.clipboard.writeText(text).catch(fail);
    else fail();
  });
}

/** The models of every connected provider, with the one of Settings marked. */
async function openModels({ store, hooks }) {
  const found = await store.loadAskModels() || store.getState().ask.models;
  const anchor = document.querySelector('.ask-model');
  if (!anchor || !found?.groups) return;
  openMenu(anchor, [
    ...found.groups.flatMap(({ label, models }) => [{ heading: label }, ...models.map((model) => ({
      label: model.name,
      note: model.off || (model.isDefault ? 'Default in Settings' : ''),
      isOn: model.id === found.current?.id,
      isOff: Boolean(model.off),
      act: () => void store.chooseAskModel(model),
    }))]),
    null,
    { label: 'Add a provider in Settings', icon: 'plus', act: () => hooks.openAi?.() },
  ], 'Model');
}

function askQueue(state, id) {
  const card = state.ask.conversation?.turns.flatMap(({ cards }) => cards)
    .find((entry) => entry.id === id && entry.kind === 'queue' && entry.state === 'waiting');
  const ids = card && (state.ask.queueEdits[id] || card.items.map((item) => item.id));
  return ids?.filter((id) => state.items.some((item) => item.id === id && !item.private && !item.localLabel?.localOnly && playableOf(item, state))) || [];
}

function fileOfTurn(state, id) {
  const turn = state.ask.conversation?.turns.find((one) => one.id === id);
  return turn ? fileOf(turn, state) : null;
}

export const askActions = {
  'context-close'({store}) {
    store.setAskContext(null);
    if (!store.getState().server.ask) store.togglePanel(false);
  },
  async 'context-open'({store, event, el, id}) {
    const state = store.getState();
    const item = contextSource(state,id);
    const kind = el.dataset.kind;
    if (!event?.isTrusted || !item || !['reply','suggest','reminder','event','ask','argue','notes'].includes(kind)) return;
    if (['ask','argue','notes'].includes(kind)) {
      if (!state.server.ask || (item.mail && !isForAgent(state,item))) return;
      if (kind === 'notes' && !canPrepareNotes(state,item)) return;
      const draft = kind === 'notes'
        ? 'Read the attached source. Summarise its main argument, evidence and caveats with attribution. Prepare the item and summary for my notes folder using save_to_notes_folder for my review. If only a headline is available, tell me instead.'
        : kind === 'argue'
          ? 'Lay out the argument in what is attached: the claim, the reasons given for it, and what is contested and by whom. Cite the sources and say what they leave open.'
          : 'Tell me more about what is attached: what happened, who is involved, the numbers, and what comes next. Give the facts with citations, and say what the sources leave out.';
      store.openAsk(id, { isNew: true, draft, exampleLabel: true });
      // The rest of what the paragraph cites, each checked again now.
      const others = kind === 'notes' ? [] : (el.dataset.cited || '').split(' ').filter((one) => one && one !== id);
      for (const one of others) if (canAttach(state, contextSource(state, one))) store.addToAsk(one);
      return focusAsk();
    }
    if (item.mail?.box !== 'inbox' || state.ask.context?.busy || state.mail.opening) return;
    const context = {id, kind: kind === 'suggest' ? 'reply' : kind};
    store.setAskContext(context);
    store.openPanel('ask');
    if (context.kind !== 'reply') return;
    const suggestion = item.mail.replies?.[0]?.text;
    if (!state.mail.details[id]?.answer) await store.answerMail(id);
    const now = store.getState();
    const source = contextSource(now,id);
    const one = now.mail.drafts[now.mail.details[id]?.answer];
    if (now.ask.context !== context || !source || !one) return;
    if (kind === 'suggest' && isForAgent(now,source) && suggestion && suggestion === source.mail.replies?.[0]?.text && !hasOwnText(now, one)) store.suggestInDraft(id,0);
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => document.querySelector('.context-editor #draft-text')?.focus());
  },
  'open-ask'({ store, id, event, el, root }) {
    store.openAsk(id);
    focusAsk();
    if (event?.isTrusted && el?.hasAttribute('data-dictate-ask')) {
      requestAnimationFrame(() => root.querySelector('#ask-form [data-mic]')?.click());
    }
  },
  'ask-bar-open'({ store, root, event, el }) {
    const wantsMic = event?.isTrusted && el?.hasAttribute('data-dictate-ask');
    store.setAskBarOpen(true);
    focusSoon(root, ASK_BAR);
    if (wantsMic) requestAnimationFrame(() => root.querySelector('#reader-ask-form [data-mic], .reply-dock-field [data-dictate-ask]')?.click());
  },
  'ask-bar-close': ({ store, root }) => void minimiseAskBar(store, root),
  'ask-return'({ store }) {
    store.togglePanel(false);
    store.setAskWide(false);
  },
  ...transcriptOfferActions,
  'ask-new'({ store }) {
    store.openAsk(undefined, { isNew: true });
    focusAsk();
  },
  'ask-grow': ({ store }) => store.setAskWide(!store.getState().ask.isWide),
  'ask-stop'({ store }) {
    void store.stopAnswer();
    focusAsk();
  },
  'ask-again': ({ store, el }) => void store.sendQuestion(el.dataset.text),
  'ask-example': ({ store, el }) => void store.sendQuestion(el.dataset.text),
  /** A suggested question on the reader: Ask opens on this item and asks it. */
  async 'ask-suggestion'({ store, id, el }) {
    const state = store.getState();
    const item = state.items.find((one) => one.id === id) || (state.selectedItem?.id === id ? state.selectedItem : null);
    const text = el.dataset.text;
    if (!item || !text || !canAskAbout(state, item) || state.ask.isSending) return;
    store.openAsk(item.id);
    focusAsk();
    await store.sendQuestion(text);
  },
  'ask-more': ({ store, id }) => store.showAllSuggestions(id),
  'ask-delete'({ store }) {
    store.deleteConversationSoon();
    focusAsk();
  },
  'ask-restore': ({ store, id }) => store.restoreConversation(id),
  'ask-undo': ({ store, id }) => void store.undoReceipt(id),
  'ask-queue-edit'({ store, id, el }) {
    const { card, move } = el.dataset;
    const items = askQueue(store.getState(), card);
    const at = items.indexOf(id);
    if (at < 0) return;
    const target = at + (move === 'up' ? -1 : 1);
    if (move === 'remove') items.splice(at, 1);
    else if (target >= 0 && target < items.length) [items[at], items[target]] = [items[target], items[at]];
    store.editAskQueue(card, items);
  },
  async 'ask-play-queue'({ store, id, event }) {
    const state = store.getState();
    const ids = askQueue(state, id);
    if (!event?.isTrusted || state.isReadOnly || !ids.length) return;
    const result = await store.acceptAskQueue(id, ids);
    if (!result?.ids?.length || store.getState().ask.id !== state.ask.id) return;
    const current = askQueue(state, id).filter((itemId) => store.getState().items.some((item) => item.id === itemId && !item.private && !item.localLabel?.localOnly));
    for (const itemId of [...result.ids].reverse().filter((one) => current.includes(one))) store.queuePodcast(itemId, { isNext: true });
    if (result.ids.some((one) => current.includes(one))) store.playNext();
  },
  'ask-yes': ({ store, id, event }) => { if (event?.isTrusted) void store.answerCard(id, true); },
  async 'ask-save-text'({ store, id, event }) {
    const file = event?.isTrusted && fileOfTurn(store.getState(), id);
    if (file) await store.saveAskText(id, file);
  },
  async 'ask-copy-text'({ store, id }) {
    const file = fileOfTurn(store.getState(), id);
    if (!file) return;
    try {
      await navigator.clipboard.writeText(file.body);
      store.say('Copied.');
    } catch {
      store.say('Your browser didn’t allow copying.');
    }
  },
  'ask-no': ({ store, id }) => void store.answerCard(id, false),
  'ask-notes-folder'({ store, id, el, event }) {
    if (!event?.isTrusted) return;
    const card = store.getState().ask.conversation?.turns.flatMap(({ cards }) => cards).find((one) => one.id === id);
    if (!card) return;
    // What the person changed in the summary goes with it.
    const summary = el.closest('.ask-card')?.querySelector('textarea[name="summary"]')?.value;
    store.chooseNotesFolder({
      id: card.ids?.[0] || card.items?.[0]?.id, title: card.items?.[0]?.title,
      run: async () => (await store.answerCard(id, true, summary === undefined ? {} : { fields: { summary } })) && 'Saved to notes folder.',
    });
  },
  'ask-notes-folder-text'({ store, id, event }) {
    const file = event?.isTrusted && fileOfTurn(store.getState(), id);
    if (!file) return;
    store.chooseNotesFolder({ id: file.id, title: file.title, run: async () => (await store.saveAskText(id, file)) && 'Saved to notes folder.' });
  },
  'ask-rule': ({ store, id }) => void store.openProposal(id),
  'ask-no-rule'({ store, id, el }) {
    void store.answerCard(id, false);
    void store.declineProposal(el.dataset.proposal);
  },
  async 'ask-choose'({ store, id, el, event }) {
    if (!event?.isTrusted) return;
    const answer = await store.acceptAskChoice(el.dataset.card, id);
    if (!answer) return;
    store.addToAsk(id);
    await store.sendQuestion('Use the attached item for my previous request.');
  },
  'ask-add'({ store, id }) {
    store.addToAsk(id);
    focusAsk();
  },
  'ask-drop': ({ store, id }) => void store.dropSource(id),
  'ask-drop-open': ({ store, id }) => void store.dismissAskOpen(id),
  'ask-drop-passage': ({ store }) => store.dropPassage(),
  'ask-drop-results': ({ store }) => store.dropResults(),
  'ask-only': ({ store }) => store.setAskOnly(!store.getState().ask.isOnly),
  'ask-eye': openEye,
  'ask-guard': (context) => void openGuard(context),
  'ask-model': (context) => void openModels(context),
  'open-ask-source'(context) {
    // With a key held, the browser opens its own tab.
    if (context.event.metaKey || context.event.ctrlKey) return;
    context.event.preventDefault();
    void openSource(context);
  },
};

export const askForms = {
  async 'ask-review'({ store, root, form, event }) {
    if (!event?.isTrusted) return;
    const id = form.dataset.id;
    const saved = await store.answerCard(id, true, { fields: Object.fromEntries(new FormData(form)) });
    if (saved) forgetDrafts(root, `ask-card-${id}-`);
  },
  async 'context-plan'({store, root, event, form}) {
    const state = store.getState();
    const context = state.ask.context;
    if (!event?.isTrusted || !context || context.busy || context.done || state.calendar.card) return;
    const {id,kind} = context;
    if (!['event','reminder'].includes(kind) || contextSource(state,id)?.mail?.box !== 'inbox') return;
    const {title,day,time,calendar} = Object.fromEntries(new FormData(form));
    if (typeof title !== 'string' || !title.trim() || !day || !time) return;
    if (kind === 'event' ? !state.calendar.calendars.some(c => c.canWrite && c.id === calendar) : !state.reminders) return;
    const pending = {...context,busy:true};
    store.setAskContext(pending);
    const result = kind === 'event'
      ? await store.addEvent({title,allDay:false,start:`${day}T${time}`,alert:state.calendar.settings.alert ?? null},{calendar})
      : await store.addReminder({title,day,time,items:[id]});
    if (result) forgetDrafts(root,`context-${kind}-${id}-`);
    if (store.getState().ask.context === pending) store.setAskContext({...context,done:Boolean(result)});
  },
  async 'reader-ask-form'({ store, form, root }) {
    const state = store.getState();
    const item = state.selectedItem;
    const box = form.querySelector('textarea');
    const text = box.value.trim();
    if (!text || !item || item.id !== form.dataset.id || !canAskAbout(state, item) || state.ask.isSending) return;
    store.openAsk(item.id);
    focusAsk();
    if (await store.sendQuestion(text)) {
      const next = root.querySelector('#reader-ask-form textarea');
      if (next?.dataset.draft === box.dataset.draft && next.value.trim() !== text) return;
      if (next?.dataset.draft === box.dataset.draft) next.value = '';
      forgetKeptDraft(root, box.dataset.draft);
    }
  },
  'ask-form': ({ store, form, root }) => void send(store, form.querySelector('textarea').value, root),
};

/** Enter asks, and Shift with Enter starts a new line. @returns {boolean} */
export function enterInAsk(event) {
  if (!event.target.matches?.('#ask-input, #reader-ask-form textarea') || event.key !== 'Enter' || event.shiftKey || event.isComposing) return false;
  event.preventDefault();
  event.target.form.requestSubmit();
  return true;
}

/** Export… under an answer. */
export const answerExportMenu = ({ store, id }) => exportMenu(() => fileOfTurn(store.getState(), id));

const MAX_SHOWN = 12;
/** The menu under the title. */
export function conversationsMenu({ store, state }) {
  const { list, id } = state.ask;
  return {
    label: 'Conversations',
    entries: [
      ...list.slice(0, MAX_SHOWN).map((one) => ({ label: one.title, note: one.isWorking ? 'Your agent is working' : '', isOn: one.id === id, act: () => store.showConversation(one.id) })),
      ...(list.length ? [null] : []),
      { label: 'New conversation', icon: 'plus', act: () => askActions['ask-new']({ store }) },
      ...(id && state.ask.conversation?.turns?.length ? [{ label: 'Export conversation…', note: 'All of it, as Markdown', icon: 'download', act: () => {
        const file = conversationFile(store.getState());
        if (file) downloadText(file);
        else store.say('There is nothing to export yet.');
      } }] : []),
      ...(id ? [{ label: 'Delete this conversation', icon: 'trash', act: () => store.deleteConversationSoon() }] : []),
    ],
  };
}
