/** Settings control and toolbar button for Save to notes folder / Open in Obsidian. */
import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { shortcutLabelOf } from '../../shared/shortcuts.js';
import { WAIT_MS } from './state.js';

export const SAVEABLE_KINDS = new Set(['reading', 'mail', 'video', 'podcast', 'social', 'note']);

export const canSaveToNotesFolder = (state, item) => Boolean(state.isServerMode && !state.isReadOnly && SAVEABLE_KINDS.has(item?.kind));

/**
 * Notes folder / Obsidian save lives in the "…" menu (never as a permanent command in the reader bar).
 * Kept as a no-op export for callers that still import it.
 */
export function renderNotesFolderButton() {
  return '';
}

/** Entries for the item "…" menu: Save to Obsidian / Save to notes, and dimmed ticked Saved state. */
export function knowledgeMenuEntries(store, state, item) {
  if (!canSaveToNotesFolder(state, item)) return [];
  const kb = state.server?.knowledge;
  const id = item.id;
  const key = shortcutLabelOf(state.shortcuts, 'saveToNotes');
  if (!kb?.folder) {
    return [{ label: 'Save to notes', note: 'Choose a local folder in Settings', icon: 'folder', key, act: () => void store.saveToNotesFolder(id) }];
  }
  const saved = kb.saved?.[id];
  if (!saved) {
    return [{ label: kb.isObsidian ? 'Save to Obsidian' : 'Save to notes', icon: 'folder', key, act: () => void store.saveToNotesFolder(id) }];
  }
  return [
    { label: kb.isObsidian ? 'Saved to Obsidian' : 'Saved to notes', icon: 'folder', isOn: true, isDim: true, key, act: () => void store.saveToNotesFolder(id) },
    ...(saved.obsidianUri ? [{ label: 'Open in Obsidian', icon: 'external', act: () => { window.location.href = saved.obsidianUri; } }] : []),
  ];
}

/** Custom Settings control for choosing a local notes folder (e.g. an Obsidian vault). */
export function renderNotesFolderSettings(state) {
  const kb = state.server?.knowledge || { folder: '', isAvailable: false, isObsidian: false, vaultName: '', pendingCount: 0 };
  const err = state.knowledge?.error || '';
  const { waiting, back } = state.knowledge || {};
  const isWaiting = waiting && Date.now() - waiting.at <= WAIT_MS;
  return `
    <div class="work-source">
      <form id="notes-folder-form" class="work-add">
        <input type="text" id="notes-folder-path" name="folder" maxlength="1000" autocomplete="off" spellcheck="false" value="${escapeHtml(kb.folder)}" placeholder="${escapeHtml(kb.hint || '~/Documents/Notes')}" aria-label="Local notes folder path" />
        <button type="button" class="btn" data-action="notes-browse">Choose…</button>
        <button type="submit" class="btn">Save folder</button>
      </form>
      ${isWaiting ? `<p class="setting-note" role="status">Choose a folder and “${escapeHtml(waiting.title)}” is saved to it. <button type="button" class="link" data-action="notes-cancel">Cancel</button></p>` : ''}
      ${back?.id ? `<p class="setting-note"><button type="button" class="link" data-action="notes-back" data-id="${escapeHtml(back.id)}">Back to ${escapeHtml(back.title)}</button></p>` : ''}
      ${err ? `<p class="setting-note is-problem" role="alert">${escapeHtml(err)}</p>` : ''}
      ${kb.folder
        ? kb.isAvailable
          ? `<p class="setting-note">${kb.isObsidian ? `Obsidian vault detected (${escapeHtml(kb.vaultName)}). Saved items show “Open in Obsidian”.` : 'Folder is ready on this computer. Saving again updates the same file without overwriting your edits.'}</p>`
          : `<p class="setting-note is-problem">This folder isn’t on this computer. ${kb.pendingCount ? `${kb.pendingCount} item${kb.pendingCount === 1 ? ' is' : 's are'} waiting to be saved.` : 'Saves will wait until it returns.'} <button type="button" class="link" data-action="retry-notes-folder">Check now</button></p>`
        : kb.isElsewhere ? '<p class="setting-note is-problem">This folder isn’t on this computer. Choose one here.</p>'
        : '<p class="setting-note">Choose a folder on this computer, such as an Obsidian vault. Counterphase writes one Markdown file per item on this computer only.</p>'}
    </div>`;
}

export const knowledgeControls = { notesFolder: renderNotesFolderSettings };
