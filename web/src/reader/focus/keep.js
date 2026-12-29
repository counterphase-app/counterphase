/**
 * What Focus keeps of an item, beside the text: its summary (one the person has, or asks for with Summarise, never for a
 * private or No-AI item), and one Markdown file of it, saved to the person's notes folder or downloaded. The file is the
 * server's, word for word, so the preview, the saved file and the download are the same; the first save shows it first.
 */
import { aiMark } from '../../shared/aiMark.js';
import { downloadText } from '../../shared/download.js';
import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { isForAgent } from '../../places/mail/voice.js';
import { longerParagraphs, onlyOpeningOf, writtenSummary } from '../aiSummary.js';
import { canAutoSummary, canShowSummary, summaryIsPrivate } from '../openedSummary.js';
import { summaryProblem, summaryRetry } from '../summaryStatus.js';

/** Why there is no summary to offer, or '' when the AI may make one. */
export function summaryRefusal(state, item) {
  if (summaryIsPrivate(item)) return 'This item is private, so no summary is made of it.';
  if (item.kind === 'mail' && !isForAgent(state, item)) return 'This account isn’t shared with your AI, so it makes no summary of it.';
  return '';
}

/** The summary the person already has. */
export const summaryOf = (item) => item.contextSummary?.text || item.overview || (item.summaryBy ? item.gist : '') || '';

/** Whether the bar offers the summary: there is one, or an AI may make it. */
export const canSummarise = (state, item) => canShowSummary(item) && !summaryRefusal(state, item) && Boolean(summaryOf(item) || state.server?.ai);

/** The two lengths and the detailed note of the summary card, on the same server path, set quietly. */
function renderLengths(state, item) {
  const id = escapeHtml(item.id);
  const canAsk = Boolean(state.server?.ai) && !state.isReadOnly;
  const wait = state.summaryWait?.id === item.id ? state.summaryWait : null;
  const isPending = ['waiting', 'working'].includes(wait?.state);
  const asked = state.summaryExpanded === item.id;
  const long = item.contextSummary?.text ? item.contextSummary : null;
  const short = writtenSummary(state, item) || item.overview || (item.summaryBy ? item.gist : '') || '';
  const isLong = Boolean(long) && (asked || !short);
  const text = isLong ? long.text : short;
  const button = (label, action) => `<button type="button" class="text-btn" data-action="${action}" data-id="${id}">${label}</button>`;
  const status = summaryProblem(item, wait) || (wait?.state === 'none' && wait.detail ? 'There is nothing more to add.'
    : wait?.state === 'paused' ? 'Summaries are paused for now.' : '');
  const line = (words) => `<p class="focus-keep-off" role="status">${escapeHtml(words)}</p>`;
  if (!text) {
    if (isPending) return line('Summarising…');
    if (!state.server?.ai) return '<p class="focus-keep-off">Turn on an AI in Settings to summarise.</p>';
    return `${status ? line(status) : ''}<button type="button" class="text-btn" data-action="focus-summarise" data-id="${id}">${iconSvg('summary', 15)} Summarise</button>`;
  }
  const points = isLong ? (long.points || []).slice(0, 5) : [];
  let length = '';
  if (isLong) length = short ? button('Shorter', 'summary-shorter') : '';
  else if (canAsk && !onlyOpeningOf(state, item)) {
    if (asked && wait?.state === 'failed') length = summaryRetry(item, 'text-btn');
    else if (!(asked && (isPending || wait?.state === 'none'))) length = button('Longer', 'summary-longer');
  }
  const note = asked && !isLong ? (isPending ? 'Writing…' : status) : '';
  const acts = length + (canAsk && canAutoSummary(item) ? button('Detailed', 'note-open') : '');
  return `${longerParagraphs(text, 'focus-keep-summary', aiMark())}
    ${points.length ? `<ul class="focus-keep-points">${points.map((point) => `<li dir="auto">${escapeHtml(point)}</li>`).join('')}</ul>` : ''}
    ${note ? line(note) : ''}${acts ? `<div class="focus-keep-acts">${acts}</div>` : ''}`;
}

function renderSummary(state, item) {
  if (!canShowSummary(item)) return '';
  const refusal = summaryRefusal(state, item);
  const body = refusal ? `<p class="focus-keep-off">${iconSvg('lock', 13)}<span>${escapeHtml(refusal)}</span></p>` : renderLengths(state, item);
  return `<section class="focus-keep-part" aria-labelledby="focus-keep-summary"><h3 id="focus-keep-summary">Summary</h3>${body}</section>`;
}

/** In the drawer: the summary goes on after the notes, and the file stays at its foot. */
export function renderFocusKeep(state, item) {
  if (!state.isServerMode || state.isReadOnly) return null;
  const knowledge = state.server?.knowledge;
  const saved = knowledge?.saved?.[item.id];
  const where = knowledge?.isObsidian ? 'Obsidian' : 'notes';
  return { summary: renderSummary(state, item), file: `
    <div class="focus-keep-file">
      <button type="button" class="btn is-first" data-action="focus-save-notes" data-id="${escapeHtml(item.id)}"${state.knowledge?.busyId === item.id ? ' disabled' : ''}>${iconSvg('folder', 14)}<span>${saved ? `Update in ${where}` : `Save to ${where}`}</span></button>
      <button type="button" class="btn" data-action="focus-export-markdown" data-id="${escapeHtml(item.id)}" aria-label="Export Markdown" aria-describedby="focus-export-scope" title="Export Markdown: downloads the same file">${iconSvg('download', 14)}<span>Export</span></button>
      <span id="focus-export-scope" class="sr-only">Downloads the same file as a local file.</span>
      ${saved ? `<p class="focus-keep-off">Saved as ${escapeHtml(saved.fileName)}</p>` : knowledge?.folder ? '' : '<p class="focus-keep-off"><span>Choose a notes folder in <button type="button" class="link" data-action="open-setting" data-id="data.notesFolder">Settings</button> to save there.</span></p>'}
    </div>` };
}

/** The file as it will be written, before the first save. Resolves true when the person chooses Save. */
export function showSavePreview(root, preview) {
  const dialog = document.createElement('dialog');
  dialog.className = 'focus-save-preview';
  dialog.setAttribute('aria-labelledby', 'focus-save-preview-title');
  dialog.innerHTML = `
    <form method="dialog">
      <h2 id="focus-save-preview-title">Save to your notes folder</h2>
      <p>This is the file Counterphase will write to ${escapeHtml(preview.folder)}, as <b>${escapeHtml(preview.fileName)}</b>.${preview.isNew ? '' : ' It updates the file saved before, and keeps what you changed in it.'}</p>
      <pre class="focus-save-content" tabindex="0" aria-label="The file">${escapeHtml(preview.content)}</pre>
      <div class="focus-save-acts">
        <button type="submit" class="btn" value="cancel">Cancel</button>
        <button type="submit" class="btn is-first" value="save">Save</button>
      </div>
    </form>`;
  (root.querySelector('.focus') || root).append(dialog);
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => {
      resolve(dialog.returnValue === 'save');
      dialog.remove();
    }, { once: true });
    dialog.showModal();
    dialog.querySelector('[value="save"]').focus();
  });
}

export const focusKeepActions = {
  async 'focus-save-notes'({ store, id, root }) {
    const state = store.getState();
    if (!state.server?.knowledge?.folder) return store.saveToNotesFolder(id);
    const preview = await store.previewNotesFile(id);
    if (!preview) return;
    // Shown before the first save of an item; afterwards it updates the file it wrote.
    if (!preview.wasSaved && !(await showSavePreview(root, preview))) return;
    await store.saveToNotesFolder(id);
  },
  async 'focus-export-markdown'({ store, id }) {
    const preview = await store.previewNotesFile(id);
    if (preview) downloadText(preview);
  },
};
