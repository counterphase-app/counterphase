/**
 * The detailed note about an item, in a window of its own with room to read it: what it is about at the top, then the note.
 * The person can change the text before they keep it. The note itself stays with the item.
 */
import { withMic } from '../shared/dictation/mic.js';
import { openReaderItem } from '../places/ask/screen.js';
import { aiMark } from '../shared/aiMark.js';
import { escapeHtml, isSafeExternalHref } from '../shared/html.js';
import { iconSvg } from '../shared/icons.js';
import { exportMenu } from '../shared/exportMenu.js';
import { aboutItem, dayOf, documentMarkdown, documentText, inertMarkdown } from '../shared/noteDocument.js';
import { renderRich, withoutMarks } from '../shared/richText.js';
import { summaryIsPrivate } from './openedSummary.js';
import { chooseForMedia } from '../player/mediaActs.js';

const NOUNS = { mail: 'mail', podcast: 'episode', video: 'video' };
const nounOf = (item) => NOUNS[item?.kind] || 'article';
const REPEAT_MS = 1500;
const itemIn = (state, id) => state.items?.find((one) => one.id === id) || (state.selectedItem?.id === id ? state.selectedItem : null);
/** Item names in More actions and on the button. */
export const NOTE_LABEL = 'Detailed note…';

/** What stands in the box now, or undefined when the note is not being changed. */
export const typedNote = () => (typeof document === 'undefined' ? undefined : /** @type {HTMLTextAreaElement | null} */ (document.getElementById('note-text'))?.value);

/** The file of the note that is open: the same words for every way to keep it. */
export function noteFile(state, typed = typedNote()) {
  const view = state.noteView;
  const item = view && itemIn(state, view.id);
  if (!item || !view.note || summaryIsPrivate(item)) return null;
  const body = String(typed ?? view.text ?? view.note.body).trim();
  const about = { title: item.title, ...aboutItem(item), at: view.note.at };
  return body ? { id: item.id, title: item.title, at: view.note.at, body, content: documentMarkdown({ ...about, body: inertMarkdown(body) }), text: documentText({ ...about, body: withoutMarks(body) }) } : null;
}

/** Export… in the note. What stands in the box counts, saved or not. */
export const noteExportMenu = ({ store }) => exportMenu(() => noteFile(store.getState()));

export function noteSlice(core) {
  const { state, own } = core;
  state.noteView = /** @type {null | { id: string, state: string, note?: any, text?: string, reason?: string, message?: string, isEditing?: boolean, isSaving?: boolean, fromTranscript?: boolean, kept?: string, problem?: string }} */ (null);
  /** What the person changed, until the page is loaded again. */
  const changed = new Map();
  const changedAt = new Map();
  const remember = (id, text) => {
    changed.set(id, text);
    changedAt.set(id, state.noteView?.note?.at);
  };
  let timer;
  let round = 0;
  const set = (about) => {
    state.noteView = { ...state.noteView, ...about };
    core.notify();
  };

  async function ask(id, retry = false) {
    const mine = ++round;
    clearTimeout(timer);
    const { fromTranscript } = state.noteView;
    const answer = await own.activeAdapter.callFeature('/api/ai/note', { id, ...(retry ? { retry } : {}), ...(fromTranscript ? { fromTranscript } : {}) }).catch(() => ({ state: 'failed' }));
    if (mine !== round || state.noteView?.id !== id) return;
    const { state: how, note, reason, message } = answer;
    // What the person changed belongs to the note it was made in, not to a new one from the transcript.
    if (note && fromTranscript && changedAt.has(id) && changedAt.get(id) !== note.at) changed.delete(id);
    if (how !== state.noteView.state || note) set({ state: how, note, reason, message, ...(changed.has(id) ? { text: changed.get(id) } : {}) });
    if (how === 'working' || how === 'busy') timer = setTimeout(() => void ask(id), REPEAT_MS);
  }

  return {
    /** `fromTranscript`: only what is said counts, not the description. */
    openNote(id, { fromTranscript = false } = {}) {
      const view = core.getState();
      if (!view.isServerMode || view.isReadOnly || !itemIn(view, id)) return;
      state.noteView = { id, state: 'working', ...(fromTranscript ? { fromTranscript } : {}) };
      core.notify();
      void ask(id);
    },
    retryNote() {
      if (!state.noteView) return;
      set({ state: 'working', reason: undefined, message: undefined });
      void ask(state.noteView.id, true);
    },
    /** @param {string} [typed]   What stood in the box */
    closeNote(typed) {
      if (!state.noteView) return;
      if (typed !== undefined) remember(state.noteView.id, typed);
      round += 1;
      clearTimeout(timer);
      state.noteView = null;
      core.notify();
    },
    editNote(isEditing, typed) {
      const view = state.noteView;
      if (!view?.note) return;
      if (typed !== undefined) remember(view.id, typed);
      set({ isEditing, text: changed.get(view.id), kept: '', problem: '' });
    },
    saveNoteFile: (file) => own.activeAdapter.callFeature('/api/knowledge/save-text', { title: file.title, content: file.content, id: file.id }),
    async saveNote(typed) {
      const file = noteFile(core.getState(), typed);
      if (!file || state.noteView.isSaving || core.isReadOnly?.()) return;
      if (typed !== undefined) remember(file.id, typed);
      const isSame = () => state.noteView?.id === file.id;
      set({ isSaving: true, problem: '', kept: '', text: changed.get(file.id), isEditing: false });
      try {
        const { fileName } = await own.activeAdapter.callFeature('/api/knowledge/save-text', { title: file.title, content: file.content, id: file.id });
        if (isSame()) set({ kept: fileName });
      } catch (err) {
        if (isSame()) set({ problem: err.message || 'The note could not be saved. Try again.' });
      } finally {
        if (isSame()) set({ isSaving: false });
      }
    },
  };
}

function problemOf({ state: how, reason, message }, item) {
  if (how === 'failed') return message || (reason === 'rejected' ? `The AI’s note did not match this ${nounOf(item)} closely enough, so it is not shown.` : 'A detailed note could not be written.');
  return {
    none: `This ${nounOf(item)} has too little text for a detailed note.`,
    private: 'This item is private, so no note is made of it.',
    off: 'Detailed notes need an AI. Choose one in Settings.',
    paused: message || 'Your AI is paused for now. Try again later.',
    unavailable: 'This item is no longer here.',
    no_transcript: 'No transcript is available for this one.',
  }[how] || '';
}

const BASIS = {
  feed: 'Made from the text that the feed sent, not from the whole article.',
  notes: 'Made from the description, not from what is said.',
  transcript: 'Made from the transcript.',
};

export function renderNoteView(state) {
  const view = state.noteView;
  if (!view) return '';
  const item = itemIn(state, view.id);
  const isPrivate = Boolean(item) && summaryIsPrivate(item);
  const note = item && !isPrivate && view.state === 'done' ? view.note : null;
  const { source = '', author = '', link = '', published } = aboutItem(item);
  const about = [...new Set([source, author].filter(Boolean)), published ? dayOf(published) : ''].filter(Boolean).map(escapeHtml);
  if (isSafeExternalHref(link)) about.push(`<a href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer">Original</a>`);
  const button = (action, label, { more = '', isFirst = false } = {}) => `<button type="button" class="btn${isFirst ? ' is-first' : ''}" data-action="${action}" ${more}>${label}</button>`;
  const problem = isPrivate ? problemOf({ state: 'private' }, item) : problemOf(view, item);
  const left = note?.leftOut ? `${note.leftOut === 1 ? '1 sentence' : `${note.leftOut} sentences`} that did not match the ${nounOf(item)} ${note.leftOut === 1 ? 'was' : 'were'} left out.` : '';
  const text = view.text ?? note?.body ?? '';
  const body = note ? view.isEditing
    ? `<label class="sr-only" for="note-text">Text of the note</label>${withMic(`<textarea id="note-text" data-key="note-text" rows="20" maxlength="60000" dir="auto">${escapeHtml(text)}</textarea>`)}`
    : `<article class="note-text" dir="auto">${renderRich([{ text }], { level: 3 })}</article>
       <p class="note-about">${aiMark({ label: 'AI' })}<span>${[`Written by ${escapeHtml(note.by || 'your AI')} from this ${nounOf(item)}.`, BASIS[note.basis], left].filter(Boolean).join(' ')}</span></p>`
    : problem ? `<p class="note-state" role="status">${escapeHtml(problem)}</p>`
      : '<p class="note-state" role="status">Writing a detailed note… You can close this and come back.</p>';
  const kb = state.server?.knowledge;
  const save = !kb ? '' : !kb.folder ? button('note-choose-folder', 'Choose notes folder…', { isFirst: true })
    : button('note-save', kb.isObsidian ? 'Save to Obsidian' : 'Save to notes', { isFirst: true, more: view.isSaving ? 'disabled' : '' });
  const foot = note ? save + button('open-menu', 'Export…', { more: 'data-menu="note-export" aria-haspopup="menu"' }) + button('note-copy', 'Copy') + (view.isEditing ? button('note-edit-done', 'Done editing') : button('note-edit', 'Edit'))
    : !isPrivate && ['failed', 'paused'].includes(view.state) ? button('note-retry', 'Try again', { isFirst: true })
      : !isPrivate && view.state === 'off' ? button('note-open-ai', 'Choose an AI…', { isFirst: true }) : '';
  const line = view.problem ? `<p class="note-kept is-problem" role="alert">${escapeHtml(view.problem)}</p>` : view.kept ? `<p class="note-kept" role="status">Saved as ${escapeHtml(view.kept)}</p>` : '';
  return `
    <div class="overlay" data-action="note-close" data-closed>
      <div class="overlay-card note-view" role="dialog" aria-modal="true" aria-labelledby="note-view-title" data-closed>
        <header class="overlay-head">
          <div class="note-head"><h2 id="note-view-title" tabindex="-1" dir="auto">${escapeHtml(item?.title || 'Detailed note')}</h2>${about.length ? `<p>${about.join(' · ')}</p>` : ''}</div>
          <button type="button" class="icon-btn" data-action="note-close" aria-label="Close" title="Close (Esc)">${iconSvg('close', 17)}</button>
        </header>
        <div class="overlay-body note-body">${body}</div>
        ${foot || line ? `<footer class="note-foot">${foot}${line}</footer>` : ''}
      </div>
    </div>`;
}

export const noteActions = {
  'note-open': ({ store, id }) => store.openNote(id || openReaderItem(store)?.id),
  'note-close'({ store, el, event }) {
    if (el.matches('.overlay') && event?.target !== el) return;
    store.closeNote(typedNote());
  },
  'note-retry': ({ store }) => store.retryNote(),
  'note-edit': ({ store }) => {
    store.editNote(true);
    requestAnimationFrame(() => document.getElementById('note-text')?.focus());
  },
  'note-edit-done': ({ store }) => store.editNote(false, typedNote()),
  'note-save': ({ store, event }) => (event?.isTrusted ? void store.saveNote(typedNote()) : undefined),
  async 'note-copy'({ store }) {
    const file = noteFile(store.getState());
    if (!file) return;
    try {
      await navigator.clipboard.writeText(file.body);
      store.say('Copied.');
    } catch {
      store.say('Your browser didn’t allow copying.');
    }
  },
  'note-choose-folder'({ store, el, id }) {
    // The same button under an episode or a video: there it is the transcript or the summary that waits.
    if (el?.dataset.what) return chooseForMedia(store, id, el.dataset.what);
    const file = noteFile(store.getState());
    store.closeNote(typedNote());
    store.chooseNotesFolder(file ? { id: file.id, title: file.title, run: async () => {
      const { fileName } = await store.saveNoteFile(file);
      return `Saved as ${fileName}`;
    } } : {});
  },
  'note-open-ai'({ store, hooks }) {
    store.closeNote();
    hooks.openAi?.();
  },
};
