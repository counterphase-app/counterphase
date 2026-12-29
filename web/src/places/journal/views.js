/** Brief Journal field and Library → Journal page. Private by default. No streaks, counting or reminders. */
import { withMic } from '../../shared/dictation/mic.js';
import { escapeHtml, renderParagraphs } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { formatDuration } from './media.js';

export const JOURNAL_WINDOWS = Object.freeze([
  { value: 'morning', label: 'Morning' },
  { value: 'afternoon', label: 'Afternoon' },
  { value: 'evening', label: 'Evening' },
  { value: 'all', label: 'All day' },
]);

/** Optional Journal card for the Setup welcome step (off by default, reuses Settings window options). */
export function renderStartJournalCard(server) {
  const enabled = Boolean(server?.journal?.enabled);
  const window = server?.journal?.window || 'all';
  return `
    <div class="start-part" data-key="part-journal">
      <button type="button" data-action="start-journal" role="switch" aria-checked="${enabled}">${iconSvg('pencil', 17)}<b>Journal</b><span>A daily journal in your Brief, kept private on this computer by default.</span><span class="switch" aria-hidden="true"><i></i></span></button>
      ${enabled ? `<div class="start-topics" role="group" aria-label="When Journal appears">${JOURNAL_WINDOWS.map(({ value, label }) => `<button type="button" data-action="start-journal-window" data-key="jwin-${value}" data-id="${value}" aria-pressed="${window === value}">${escapeHtml(label)}</button>`).join('')}</div>` : ''}
    </div>`;
}

/** Optional Journal step for first use: where entries are saved, media/links, and agent-read consent (off by default). */
export function renderStartJournalStep(state) {
  const server = state.server || {};
  const journal = server.journal || { enabled: false, window: 'all', shareWithAgent: false, suggestedFolder: '', folderIsObsidian: false, folderVaultName: '' };
  const notesFolder = server.knowledge?.folder || '';
  const suggested = notesFolder ? `${notesFolder.replace(/[\\/]+$/, '')}/Journal` : '';
  const whereDetail = notesFolder
    ? `On this computer. You can also save them as Markdown files in your notes folder: ${suggested}.`
    : 'On this computer. You can also save them as Markdown files in a folder you choose.';
  const shareWithAgent = Boolean(journal.shareWithAgent);

  return `
    <section aria-label="How Journal works">
      <ul class="start-does start-does-dim">
        <li>${iconSvg('folder', 17)}<span><b>Where entries are saved</b><span>${escapeHtml(whereDetail)}</span></span></li>
        <li>${iconSvg('paperclip', 17)}<span><b>Pictures, audio and links</b><span>Write or dictate, and add pictures, voice notes or links to any entry.</span></span></li>
        <li>${iconSvg('lock', 17)}<span><b>Private unless you choose</b><span>Turn this on to let Counterphase share your journal with your agent.</span></span></li>
      </ul>
    </section>
    <section class="start-consent" aria-label="Journal agent access">
      <label class="start-consent-row">
        <input type="checkbox" id="start-journal-share" data-action="start-journal-share" ${shareWithAgent ? 'checked' : ''} />
        <span>Let your agent read your journal</span>
      </label>
      ${shareWithAgent ? '<p class="start-dim start-consent-note">Your agent can read journal text, links and transcripts. If it uses a cloud model, those are sent to the cloud. Counterphase leaves pictures and audio out of agent requests.</p>' : ''}
    </section>`;
}

/** Whether the Journal field should appear in the Brief at this hour. */
export function isInJournalWindow(window, hour) {
  if (window === 'morning') return hour >= 5 && hour < 12;
  if (window === 'afternoon') return hour >= 12 && hour < 18;
  if (window === 'evening') return hour >= 18 || hour < 5;
  return true;
}

function localDay(now = new Date()) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function formatDayHeading(day) {
  const parsed = Date.parse(`${day}T12:00:00Z`);
  if (!Number.isFinite(parsed)) return day;
  return new Date(parsed).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./i, '');
  } catch {
    return '';
  }
}

function canTranscribeLocally(state) {
  return state.server?.speech?.state === 'ready';
}

function renderPictureGrid(pictures, { mediaCache = {}, isDraft = false, entryId = '', canDelete = true } = {}) {
  if (!pictures?.length) return '';
  return `
    <div class="journal-pics">
      ${pictures.map((pic) => {
        const src = pic.thumbDataUrl || mediaCache[pic.id]?.thumbUrl || mediaCache[pic.id]?.fullUrl || '';
        const removeAttr = isDraft
          ? `data-action="journal-remove-draft-picture" data-id="${escapeHtml(pic.id)}"`
          : `data-action="journal-delete-attachment" data-entry-id="${escapeHtml(entryId)}" data-kind="picture" data-id="${escapeHtml(pic.id)}"`;
        return `
          <div class="journal-pic" data-key="jpic-${escapeHtml(pic.id)}">
            <button type="button" class="journal-pic-open" data-action="journal-open-picture" data-id="${escapeHtml(pic.id)}" data-name="${escapeHtml(pic.name)}" aria-label="View ${escapeHtml(pic.name)} larger">
              ${src ? `<img src="${escapeHtml(src)}" alt="${escapeHtml(pic.name)}" />` : `<span class="journal-pic-wait">${iconSvg('photo', 18)}</span>`}
            </button>
            ${canDelete ? `<button type="button" class="journal-att-del" ${removeAttr} aria-label="Remove ${escapeHtml(pic.name)}">${iconSvg('close', 12)}</button>` : ''}
          </div>`;
      }).join('')}
    </div>`;
}

function renderAudioList(audio, { state, mediaCache = {}, isDraft = false, entryId = '', canDelete = true } = {}) {
  if (!audio?.length) return '';
  const showTranscribe = canTranscribeLocally(state);
  const busyId = state.journal?.transcribingId || '';
  return `
    <div class="journal-audios">
      ${audio.map((clip) => {
        const src = clip.blobUrl || mediaCache[clip.id]?.audioUrl || '';
        const removeAttr = isDraft
          ? `data-action="journal-remove-draft-audio" data-id="${escapeHtml(clip.id)}"`
          : `data-action="journal-delete-attachment" data-entry-id="${escapeHtml(entryId)}" data-kind="audio" data-id="${escapeHtml(clip.id)}"`;
        const isTranscribing = busyId === clip.id;
        return `
          <div class="journal-audio" data-key="jaud-${escapeHtml(clip.id)}">
            <div class="journal-audio-row">
              <span class="journal-audio-meta">${iconSvg('mic', 14)}<b>${escapeHtml(clip.name || 'Voice note')}</b>${clip.durationSec ? `<span>${escapeHtml(formatDuration(clip.durationSec))}</span>` : ''}</span>
              <span class="journal-audio-acts">
                ${showTranscribe && !clip.transcript
                  ? `<button type="button" class="link" data-action="journal-transcribe-audio" data-id="${escapeHtml(clip.id)}" data-entry-id="${escapeHtml(entryId)}" title="Transcribed on this computer." ${busyId ? 'disabled' : ''}>${isTranscribing ? 'Transcribing…' : 'Transcribe'}</button>`
                  : ''}
                ${canDelete ? `<button type="button" class="link" ${removeAttr} aria-label="Remove ${escapeHtml(clip.name || 'voice note')}">Remove</button>` : ''}
              </span>
            </div>
            ${src ? `<audio class="journal-audio-player" controls preload="metadata" src="${escapeHtml(src)}"></audio>` : '<p class="journal-audio-wait">Loading voice note…</p>'}
            ${clip.transcript ? `<p class="journal-transcript">${escapeHtml(clip.transcript)}</p>` : ''}
          </div>`;
      }).join('')}
    </div>`;
}

function renderLinkList(links, { isDraft = false, entryId = '', canDelete = true } = {}) {
  if (!links?.length) return '';
  return `
    <div class="journal-links">
      ${links.map((link) => {
        const host = hostOf(link.url);
        const removeAttr = isDraft
          ? `data-action="journal-remove-draft-link" data-id="${escapeHtml(link.url)}"`
          : `data-action="journal-delete-attachment" data-entry-id="${escapeHtml(entryId)}" data-kind="link" data-id="${escapeHtml(link.id)}"`;
        return `
          <div class="journal-link-card" data-key="jlink-${escapeHtml(link.id || link.url)}">
            <a href="${escapeHtml(link.url)}" target="_blank" rel="noopener noreferrer">
              ${iconSvg('link', 14)}
              <span class="journal-link-text"><b>${escapeHtml(link.title || host || link.url)}</b>${host ? `<small>${escapeHtml(host)}</small>` : ''}</span>
            </a>
            ${canDelete ? `<button type="button" class="journal-att-del is-inline" ${removeAttr} aria-label="Remove link ${escapeHtml(link.title || link.url)}">${iconSvg('close', 12)}</button>` : ''}
          </div>`;
      }).join('')}
    </div>`;
}

function renderLightbox(ui) {
  if (!ui?.lightbox) return '';
  const { name, dataUrl, loading } = ui.lightbox;
  return `
    <div class="journal-lightbox" id="journal-lightbox" role="dialog" aria-modal="true" aria-label="${escapeHtml(name || 'Picture')}" data-action="journal-close-lightbox">
      <div class="journal-lightbox-card">
        <div class="journal-lightbox-head">
          <span>${escapeHtml(name || 'Picture')}</span>
          <button type="button" class="icon-btn" data-action="journal-close-lightbox" aria-label="Close picture">${iconSvg('close', 16)}</button>
        </div>
        ${dataUrl ? `<img src="${escapeHtml(dataUrl)}" alt="${escapeHtml(name || 'Picture')}" />` : `<p class="setting-note">${loading ? 'Loading picture…' : 'Picture unavailable.'}</p>`}
      </div>
    </div>`;
}

function renderEntrySummaryParts(entry) {
  const counts = [];
  if (entry.pictures?.length) counts.push(`${entry.pictures.length} ${entry.pictures.length === 1 ? 'picture' : 'pictures'}`);
  if (entry.audio?.length) counts.push(`${entry.audio.length} ${entry.audio.length === 1 ? 'voice note' : 'voice notes'}`);
  if (entry.links?.length) counts.push(`${entry.links.length} ${entry.links.length === 1 ? 'link' : 'links'}`);
  return counts.length ? ` · ${counts.join(', ')}` : '';
}

/**
 * Quiet Journal field for the Brief.
 * @param {any} state
 * @param {(head: { link?: string }) => string} renderHead   `link` names the way to the Journal page, when there is something on it
 * @param {Date} [now]
 */
export function renderBriefJournal(state, renderHead, now = new Date()) {
  const journal = state.server?.journal;
  if (!journal?.enabled) return '';
  if (!isInJournalWindow(journal.window || 'all', now.getHours())) return '';
  const today = localDay(now);
  const todayEntries = (journal.entries || []).filter((e) => e.day === today);
  const ui = state.journal || { isFolded: false, error: '', isBusy: false, draftPictures: [], draftAudio: [], draftLinks: [], mediaCache: {} };

  // Past days, or what was written today: both are on the Journal page in the Library.
  const link = (journal.entries || []).some((e) => e.day < today) ? 'Earlier entries' : todayEntries.length ? 'Today’s entry' : '';
  // `data-closed`: what an agent is told of the page never includes this part.
  const open = `<section class="bd-journal" aria-labelledby="part-journal" data-closed>
        ${renderHead({ link })}`;

  if (ui.isFolded) {
    const latest = todayEntries[0];
    return `
      ${open}
        <div class="journal-saved">
          <span>${latest ? `Saved at ${escapeHtml(latest.time)}${escapeHtml(renderEntrySummaryParts(latest))}.` : 'Saved to today’s journal.'}</span>
          <button type="button" class="btn" id="journal-reopen" data-action="journal-open">Write more</button>
        </div>
      </section>`;
  }

  const prompt = journal.showPrompt && journal.todayPrompt ? journal.todayPrompt : '';
  const hasDraftAttachments = Boolean(ui.draftPictures?.length || ui.draftAudio?.length || ui.draftLinks?.length);
  const privacyLine = journal.shareWithAgent
    ? 'Readable by your agent — text, links and transcripts only (never pictures or audio)'
    : 'Private on this computer';

  return `
    ${open}
      <div class="journal-card">
        ${prompt ? `<p class="journal-prompt">${escapeHtml(prompt)}</p>` : ''}
        <form id="brief-journal-form" class="journal-form">
          ${withMic(`<textarea rows="5" id="brief-journal-input" name="text" maxlength="10000" autocomplete="off" placeholder="Write today’s journal entry" aria-label="${escapeHtml(prompt || 'Journal entry for today')}"></textarea>`)}
          <button type="submit" class="btn" ${ui.isBusy || ui.isUploading ? 'disabled' : ''}>Save</button>
        </form>
        <div class="journal-attach-bar">
          <input type="file" id="journal-picture-input" class="sr-only" data-action="journal-picture-input" accept="image/*" capture multiple />
          <input type="file" id="journal-audio-input" class="sr-only" data-action="journal-audio-input" accept="audio/*" />
          <button type="button" class="btn is-quiet" data-action="journal-add-picture" ${ui.isUploading ? 'disabled' : ''}>${iconSvg('photo', 14)}<span>Picture</span></button>
          ${ui.isRecording
            ? `<span class="journal-rec-bar" role="status"><i class="journal-rec-dot" aria-hidden="true"></i><span>Recording ${escapeHtml(formatDuration(ui.recordSec))}</span><button type="button" class="btn is-quiet" data-action="journal-stop-audio">Stop</button><button type="button" class="link" data-action="journal-cancel-audio">Cancel</button></span>`
            : `<button type="button" class="btn is-quiet" data-action="journal-record-audio" ${ui.isUploading ? 'disabled' : ''}>${iconSvg('mic', 14)}<span>Voice note</span></button>
               <button type="button" class="btn is-quiet" data-action="journal-add-audio" ${ui.isUploading ? 'disabled' : ''}>${iconSvg('upload', 14)}<span>Audio file</span></button>`}
          <button type="button" class="btn is-quiet" data-action="journal-toggle-link" aria-expanded="${Boolean(ui.showLinkInput)}">${iconSvg('link', 14)}<span>Link</span></button>
          ${ui.isUploading ? '<span class="journal-status">Adding…</span>' : ''}
        </div>
        ${ui.showLinkInput ? `
          <form id="journal-link-form" class="journal-link-form">
            <input type="url" id="journal-link-input" name="url" maxlength="2000" autocomplete="off" spellcheck="false" placeholder="Paste a web address" aria-label="Link address" />
            <button type="submit" class="btn" ${ui.isLookingLink ? 'disabled' : ''}>${ui.isLookingLink ? 'Checking…' : 'Add link'}</button>
          </form>` : ''}
        ${hasDraftAttachments ? `
          <div class="journal-draft-media">
            ${renderPictureGrid(ui.draftPictures, { mediaCache: ui.mediaCache, isDraft: true })}
            ${renderAudioList(ui.draftAudio, { state, mediaCache: ui.mediaCache, isDraft: true })}
            ${renderLinkList(ui.draftLinks, { isDraft: true })}
          </div>` : ''}
        ${ui.error ? `<p class="setting-note is-problem" role="alert">${escapeHtml(ui.error)}</p>` : ''}
        <div class="journal-foot">
          <span class="journal-privacy">${iconSvg('lock', 13)}<span>${escapeHtml(privacyLine)}</span></span>
        </div>
      </div>
      ${renderLightbox(ui)}
    </section>`;
}

/** Library → Journal tab: all entries grouped by day, searchable, editable, deletable with Undo, exportable as Markdown. */
export function renderJournalPage(state) {
  const journal = state.server?.journal || { enabled: false, shareWithAgent: false, entries: [] };
  const ui = state.journal || { editingId: '', error: '', mediaCache: {}, lightbox: null };
  const q = (state.query || '').trim().toLowerCase();
  const entries = (journal.entries || []).filter((entry) => {
    if (!q) return true;
    return entry.text.toLowerCase().includes(q)
      || entry.prompt.toLowerCase().includes(q)
      || entry.day.includes(q)
      || (entry.links || []).some((l) => l.title.toLowerCase().includes(q) || l.url.toLowerCase().includes(q))
      || (entry.audio || []).some((a) => (a.transcript || '').toLowerCase().includes(q));
  });

  const byDay = new Map();
  for (const entry of entries) {
    if (!byDay.has(entry.day)) byDay.set(entry.day, []);
    byDay.get(entry.day).push(entry);
  }
  const days = [...byDay.keys()].sort((a, b) => b.localeCompare(a));
  const privacyLine = journal.shareWithAgent
    ? 'Readable by your agent — text, links and transcripts only (never pictures or audio)'
    : 'Private on this computer';

  return `
    <div class="journal-page">
      <div class="journal-toolbar">
        <span class="journal-privacy">${iconSvg('lock', 14)}<span>${escapeHtml(privacyLine)}</span></span>
        ${(journal.entries || []).length ? `<button type="button" class="btn" id="journal-export-btn" data-action="journal-export">Export Markdown</button>` : ''}
      </div>
      ${ui.error ? `<p class="setting-note is-problem" role="alert">${escapeHtml(ui.error)}</p>` : ''}
      ${!days.length
        ? `<div class="empty-state"><h3>${q ? 'No matching journal entries' : 'Your journal is empty'}</h3><p>${q ? 'Try a different word.' : 'Entries you write in your Brief appear here, grouped by day.'}</p></div>`
        : days.map((day) => {
          const dayEntries = byDay.get(day).sort((a, b) => a.at - b.at);
          return `
            <article class="journal-day" data-day="${escapeHtml(day)}">
              <h2 class="journal-day-head">${escapeHtml(formatDayHeading(day))}</h2>
              <div class="journal-day-entries">
                ${dayEntries.map((entry) => {
                  const isEditing = ui.editingId === entry.id;
                  const totalParts = (entry.text ? 1 : 0) + (entry.pictures?.length || 0) + (entry.audio?.length || 0) + (entry.links?.length || 0);
                  const canDeleteOne = totalParts > 1;
                  if (isEditing) {
                    return `
                      <form id="journal-edit-form" class="journal-entry is-editing" data-id="${escapeHtml(entry.id)}">
                        <div class="journal-entry-meta"><span>${escapeHtml(entry.time)}</span></div>
                        ${withMic(`<textarea id="journal-edit-input" name="text" rows="4" aria-label="Edit journal entry">${escapeHtml(entry.text)}</textarea>`)}
                        <div class="journal-entry-acts">
                          <button type="button" class="btn" data-action="journal-edit-cancel">Cancel</button>
                          <button type="submit" class="btn is-first tone-saved">Save</button>
                        </div>
                      </form>`;
                  }
                  return `
                    <div class="journal-entry" data-id="${escapeHtml(entry.id)}">
                      <div class="journal-entry-meta">
                        <span>${escapeHtml(entry.time)}</span>
                        ${entry.prompt ? `<em class="journal-entry-prompt">${escapeHtml(entry.prompt)}</em>` : ''}
                        <span class="journal-entry-tools">
                          <button type="button" class="link" data-action="journal-edit-start" data-id="${escapeHtml(entry.id)}">Edit</button>
                          <button type="button" class="link" data-action="journal-delete" data-id="${escapeHtml(entry.id)}">Delete</button>
                        </span>
                      </div>
                      ${entry.text ? `<div class="journal-entry-body prose">${renderParagraphs(entry.text)}</div>` : ''}
                      ${renderPictureGrid(entry.pictures, { mediaCache: ui.mediaCache, entryId: entry.id, canDelete: canDeleteOne })}
                      ${renderAudioList(entry.audio, { state, mediaCache: ui.mediaCache, entryId: entry.id, canDelete: canDeleteOne })}
                      ${renderLinkList(entry.links, { entryId: entry.id, canDelete: canDeleteOne })}
                    </div>`;
                }).join('')}
              </div>
            </article>`;
        }).join('')}
      ${renderLightbox(ui)}
    </div>`;
}

/** Custom Settings control for "Where entries are kept": local store, optional per-day Markdown copies, Open folder and Export. */
export function renderJournalFilesSettings(state) {
  const journal = state.server?.journal || { copyToFiles: false, copyFolder: '', suggestedFolder: '', folderAvailable: false, folderIsObsidian: false, folderVaultName: '', canRevealFolder: false, entries: [] };
  const notesFolder = state.server?.knowledge?.folder || '';
  const suggested = notesFolder ? `${notesFolder.replace(/[\\/]+$/, '')}/Journal` : (journal.suggestedFolder || '~/Documents/Counterphase Journal');
  const shownPath = journal.copyFolder || suggested;
  const err = state.journal?.filesError || '';
  const hasEntries = (journal.entries || []).length > 0;
  return `
    <div class="journal-files-setting">
      <p class="setting-note">Your entries always stay in Counterphase on this computer.</p>
      <div class="journal-files-toggle-row">
        <div class="journal-files-toggle-copy">
          <b>Keep a copy as files</b>
          <span>One Markdown file per day (YYYY-MM-DD.md), with an attachments folder alongside it.</span>
        </div>
        <button type="button" role="switch" class="switch" id="journal-files-switch" data-action="journal-files-toggle" aria-checked="${Boolean(journal.copyToFiles)}" aria-label="Keep a copy as files"><i></i></button>
      </div>
      <form id="journal-files-form" class="work-add">
        <input type="text" id="journal-files-path" name="folder" maxlength="1000" autocomplete="off" spellcheck="false" value="${escapeHtml(shownPath)}" placeholder="~/Documents/Counterphase Journal" aria-label="Journal files folder path" />
        <button type="submit" class="btn">${journal.copyToFiles ? 'Save folder' : 'Use this folder'}</button>
      </form>
      ${err ? `<p class="setting-note is-problem" role="alert">${escapeHtml(err)}</p>` : ''}
      ${journal.copyToFiles
        ? journal.folderAvailable
          ? `<p class="setting-note">${journal.folderIsObsidian ? `Obsidian vault found (${escapeHtml(journal.folderVaultName)}). Saving again updates your daily file without touching text you added yourself.` : 'This folder is ready on your computer. Saving again updates your daily file without touching text you added yourself.'}</p>`
          : '<p class="setting-note is-problem">That folder isn’t available right now. Your entries stay safe in Counterphase until it’s back.</p>'
        : `<p class="setting-note">Off by default. Nothing is created or written to ${escapeHtml(suggested)} until you switch this on.</p>`}
      <div class="setting-buttons journal-files-acts">
        ${journal.copyToFiles && journal.folderAvailable && journal.canRevealFolder ? '<button type="button" class="btn" id="journal-open-folder-btn" data-action="journal-open-folder">Open folder</button>' : ''}
        <button type="button" class="btn" id="journal-settings-export-btn" data-action="journal-export" ${hasEntries ? '' : 'disabled'}>Export Markdown</button>
      </div>
    </div>`;
}

export const journalControls = { journalFiles: renderJournalFilesSettings };
