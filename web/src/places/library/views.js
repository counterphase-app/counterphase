/**
 * Library: one unified local place for Saved, Notes & highlights, In progress, and History.
 * Same .urow row design throughout, rendered inside the designed shell.
 */
import { renderTime, when } from '../../shared/itemTime.js';
import { ageOf } from '../../shared/series.js';
import { renderDesignList } from '../../design/layout.js';
import { feedPublisher, feedSummary, supportedFeedSummary } from '../feed/row-copy.js';
import { renderSenderMark } from '../mail/rows.js';
import { senderName } from '../mail/views.js';
import { renderNoteMark } from '../saved/itemNotes.js';
import { progressLabel, shareDone } from '../saved/inProgress.js';
import { FROM_REMOVED } from '../saved/own.js';
import { renderHighlightsList } from '../../reader/highlights/views.js';
import { renderNoteComposer } from '../saved/views.js';
import { renderJournalPage } from '../journal/views.js';
import { escapeHtml, formatTime, isSafeExternalHref } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { identityName, tileClass } from '../../shared/identity.js';
import { feedTitle } from '../../shared/importance.js';
import { itemType } from '../../shared/itemType.js';
import { renderField } from '../../shared/parts.js';
import { markedOverview } from '../../shared/aiMark.js';
import {
  LIBRARY_TABS,
  SAVED_KINDS,
  libraryCounts,
  libraryHistoryGroups,
  libraryInProgressItems,
  libraryNoteGroups,
  ownNotes,
  savedItems,
  savedKindCounts,
} from './selectors.js';

const KIND_META = {
  article: ['reading', 'Article', 'article'],
  newsletter: ['mail', 'Newsletter', 'newsletter'],
  podcast: ['podcast', 'Podcast', 'podcast'],
  video: ['video', 'Video', 'video'],
  post: ['social', 'Post', 'post'],
  mail: ['mail', 'Mail', 'mail'],
  note: ['note', 'Note', 'note'],
};

function rowMeta(item) {
  const isMail = item.kind === 'mail';
  const type = isMail || item.kind === 'note' ? item.kind : itemType(item);
  const [icon, label, color] = KIND_META[type] || KIND_META.article;
  const source = item.isFromRemoved ? item.sourceLabel : isMail ? senderName(item) : feedPublisher(item, type) || item.sourceLabel || '';
  const age = ageOf(item);
  const title = isMail ? item.title : feedTitle(item);
  const summary = isMail ? '' : supportedFeedSummary(item);
  const quote = isMail ? (item.gist || '') : (!summary ? feedSummary(item, title) : '');
  const tile = tileClass(identityName(item));
  const mark = isMail
    ? renderSenderMark(item, true)
    : `<span class="lgo ${tile}${type === 'post' ? ' round' : ''}" aria-hidden="true">${escapeHtml(item.avatarInitials || '') || iconSvg(icon, 16)}</span>`;
  return { isMail, type, icon, label, color, source, age, title, summary, quote, mark };
}

/** Always in view at the end of the row, in a place of its own. */
const removeButton = (action, id, label) => `<button type="button" class="ib lib-remove" data-action="${action}" data-id="${escapeHtml(id)}" aria-label="${label}" title="${label}">${iconSvg('close', 17)}</button>`;

/** Unified Library row (.it.urow) shared across Saved, In progress, and History. */
function renderLibraryRow(state, item, { footer = '', rightAction = '', statusNote = '', savedAt = 0, keyPrefix = 'lib' } = {}) {
  const id = escapeHtml(item.id);
  const selected = state.selectedId === item.id;
  const { type, icon, label, color, source, age, title, summary, quote, mark } = rowMeta(item);
  const noteMark = renderNoteMark(item);
  const [tag, press] = item.isGone ? ['div', ''] : ['button', ` type="button" data-action="select-item" data-id="${id}" aria-current="${selected}"`];
  const line1 = `<span class="src1 u1"><b class="nm">${escapeHtml(source)}</b><span class="ty1 c-${color}">${iconSvg(icon, 15)}<b>${label}</b></span>${statusNote ? `<span class="lib-row-status">${escapeHtml(statusNote)}</span>` : ''}${noteMark}${age ? `<span class="push age">${when(age)}</span>` : ''}</span>`;
  const line3 = summary
    ? markedOverview(summary, 'p', 'u3')
    : quote ? `<p class="u3 item-quote" dir="auto">${escapeHtml(quote)}</p>` : '';
  return `<article class="it k-${type} tyr urow lib-row${rightAction ? ' has-remove' : ''}${selected ? ' on is-selected' : ''}" id="item-${id}" data-id="${id}" data-key="${keyPrefix}-${id}" data-feed-type="${type}">
    <div class="rr u">
      <div class="rx">
        <${tag} class="open"${press}>
          ${mark}
          <span class="ub">${line1}<h3 class="u2" dir="auto">${escapeHtml(title)}</h3>${savedAt ? `<span class="lib-saved-at">saved ${renderTime(savedAt)}</span>` : ''}${line3}</span>
        </${tag}>
        ${footer ? `<div class="u4 lib-u4">${footer}</div>` : ''}
      </div>
      ${rightAction}
    </div>
  </article>`;
}

function renderSavedTab(state) {
  const activeKind = state.libraryKind || 'all';
  const query = state.query || '';
  const kindCounts = savedKindCounts(state, { query });
  const items = savedItems(state, { kind: activeKind, query });
  const filters = `<div class="lib-kind-bar" role="group" aria-label="Filter saved by kind">
    ${SAVED_KINDS.map(({ id, label }) => {
      const count = kindCounts[id] || 0;
      const on = activeKind === id;
      return `<button type="button" class="lib-kind-chip${on ? ' on' : ''}" data-action="library-kind" data-kind="${id}" aria-pressed="${on}">${label}${count ? ` <span class="tab-count">${count}</span>` : ''}</button>`;
    }).join('')}
  </div>`;
  if (!items.length) {
    const emptyMsg = query
      ? 'No saved items match your filter.'
      : activeKind !== 'all'
        ? `No saved ${SAVED_KINDS.find((k) => k.id === activeKind)?.label.toLowerCase() || 'items'} yet.`
        : 'Save articles, mail, podcasts, videos or posts to keep them here.';
    return `${filters}<div class="empty-state lib-empty"><div class="empty-ic">${iconSvg('saved', 22)}</div><h3>${query || activeKind !== 'all' ? 'Nothing matches' : 'Nothing saved yet'}</h3><p>${emptyMsg}</p></div>`;
  }
  const rows = items.map((item) => {
    const id = escapeHtml(item.id);
    if (item.isFromRemoved) {
      const unsave = state.isReadOnly ? '' : removeButton('library-remove-saved', item.id, 'Remove from Saved');
      const original = isSafeExternalHref(item.sourceUrl) ? `<div class="lsn"><a class="b compact" href="${escapeHtml(item.sourceUrl)}" target="_blank" rel="noopener noreferrer">Open original</a></div>` : '';
      return renderLibraryRow(state, item, { rightAction: unsave, footer: original, statusNote: item.sourceLabel === FROM_REMOVED ? '' : FROM_REMOVED, keyPrefix: 'lib-own' });
    }
    const rightAction = state.isReadOnly ? '' : `<button type="button" class="ib qa-menu" data-action="open-menu" data-menu="item" data-id="${id}" aria-haspopup="menu" aria-label="More actions" title="More actions">${iconSvg('dots', 17)}</button>${removeButton('library-remove-saved', item.id, 'Remove from Saved')}`;
    return renderLibraryRow(state, item, { rightAction, savedAt: item.savedAt, keyPrefix: 'lib-saved' });
  }).join('');
  return `${filters}<div class="lib-list" data-library-list="saved" data-group="saved" role="list" aria-label="Saved items">${rows}</div>`;
}

/** The person's own notes first, then what they wrote and marked in items. */
function renderNotesTab(state) {
  const notes = ownNotes(state, { query: state.query });
  const write = state.isReadOnly ? '' : state.composerOpen ? renderNoteComposer(state)
    : `<div class="lib-new-note"><button type="button" class="b compact" data-action="toggle-composer">${iconSvg('plus', 15)}<span>New note</span></button></div>`;
  if (!notes.length) return write + renderHighlightsList(state);
  const own = `<section class="lib-own-notes" aria-label="Your notes"><h2>Your notes</h2><div class="lib-list" data-library-list="own-notes">${notes.map((item) => renderLibraryRow(state, item, { keyPrefix: 'lib-note' })).join('')}</div></section>`;
  return write + own + (libraryNoteGroups(state).length ? renderHighlightsList(state) : '');
}

function renderInProgressTab(state) {
  const items = libraryInProgressItems(state, { query: state.query });
  if (!items.length) {
    return `<div class="empty-state lib-empty"><div class="empty-ic">${iconSvg('play', 22)}</div><h3>Nothing in progress</h3><p>Podcasts and videos you start appear here.</p></div>`;
  }
  const rows = items.map((item) => {
    const id = escapeHtml(item.id);
    const playing = state.podcast?.playingId === item.id;
    const share = shareDone(item);
    const pct = share !== null ? Math.max(2, Math.min(99, Math.round(share * 100))) : 0;
    const left = progressLabel(item) || formatTime(Math.floor(item.positionSec));
    const resumeLabel = playing ? 'Pause' : `Resume · ${left}`;
    const action = playing ? 'pod-play' : 'resume-item';
    const footer = `<div class="lsn lib-progress-line">
      <button type="button" class="plb" data-action="${action}" data-id="${id}" aria-label="${escapeHtml(resumeLabel)} ${escapeHtml(item.title)}">${iconSvg(playing ? 'pause' : 'play', 14)}${escapeHtml(resumeLabel)}</button>
      ${share !== null ? `<span class="prg lib-prg"><i style="width: ${pct}%;"></i></span>` : ''}
      ${!state.isReadOnly ? `<button type="button" class="b t compact lib-inline-act" data-action="media-mark-played" data-id="${id}">Mark as played</button>` : ''}
    </div>`;
    const rightAction = state.isReadOnly ? '' : removeButton('library-remove-progress', item.id, 'Remove from In progress');
    return renderLibraryRow(state, item, { footer, rightAction, keyPrefix: 'lib-prog' });
  }).join('');
  return `<div class="lib-list" data-library-list="in-progress" role="list" aria-label="In progress">${rows}</div>`;
}

function renderHistoryTab(state) {
  const groups = libraryHistoryGroups(state, { query: state.query });
  if (!groups.length) {
    return `<div class="empty-state lib-empty"><div class="empty-ic">${iconSvg('later', 22)}</div><h3>No history yet</h3><p>Articles, podcasts, videos and mail you open or play appear here on this device only.</p></div>`;
  }
  const clearBtn = !state.isReadOnly
    ? `<div class="lib-history-bar"><span class="sm mute">Kept on this device only.</span><button type="button" class="b t compact" data-action="library-clear-history">Clear history</button></div>` : '';
  const sections = groups.map((group) => {
    const rows = group.items.map((item) => {
      const id = escapeHtml(item.id);
      const isPlayable = item.kind === 'podcast' || item.kind === 'video';
      const left = progressLabel(item);
      const statusNote = isPlayable
        ? (item.finished ? (item.kind === 'video' ? 'Watched' : 'Played') : left || (item.positionSec >= 1 ? 'Started' : 'Opened'))
        : (left || 'Opened');
      const primary = item.isGone
        ? (isSafeExternalHref(item.sourceUrl) ? `<a class="b compact" href="${escapeHtml(item.sourceUrl)}" target="_blank" rel="noopener noreferrer">Open original</a>` : '')
        : isPlayable
        ? (item.finished
          ? `<button type="button" class="plb" data-action="media-play-again" data-id="${id}">${iconSvg('play', 14)}Play again</button>`
          : `<button type="button" class="plb" data-action="resume-item" data-id="${id}">${iconSvg('play', 14)}${item.positionSec >= 1 ? 'Resume' : 'Play'}</button>`)
        : `<button type="button" class="b compact" data-action="select-item" data-id="${id}">Open</button>`;
      const share = shareDone(item);
      const pct = share !== null ? Math.max(2, Math.min(99, Math.round(share * 100))) : 0;
      const bar = !item.finished && share !== null && share > 0 ? `<span class="prg lib-prg"><i style="width: ${pct}%;"></i></span>` : '';
      const remove = !state.isReadOnly
        ? `<button type="button" class="b t compact lib-inline-act" data-action="library-remove-history" data-id="${id}">Remove from history</button>` : '';
      return renderLibraryRow(state, item, {
        statusNote,
        footer: `<div class="lsn lib-progress-line">${primary}${bar}${remove}</div>`,
        keyPrefix: 'lib-hist',
      });
    }).join('');
    return `<section class="lib-day-group" data-key="lib-day-${escapeHtml(group.key)}" aria-label="${escapeHtml(group.label)}">
      <h2 class="g2">${escapeHtml(group.label)} <span class="mute">${group.items.length}</span></h2>
      <div class="lib-list" role="list">${rows}</div>
    </section>`;
  }).join('');
  return `${clearBtn}<div class="lib-history" data-library-list="history">${sections}</div>`;
}

export function renderLibrary(state) {
  const tab = state.libraryTab || 'saved';
  const counts = libraryCounts(state);
  const countMap = { saved: counts.saved, notes: counts.notes, 'in-progress': counts.inProgress, history: counts.history };
  const placeholders = {
    saved: 'Filter Saved',
    notes: 'Filter Notes & highlights',
    'in-progress': 'Filter In progress',
    history: 'Filter History',
    journal: 'Search journal',
  };
  // There when the journal is on, and afterwards as long as something is written in it.
  const hasJournal = state.server?.journal?.enabled || state.server?.journal?.entries?.length;
  const tabs = hasJournal ? [...LIBRARY_TABS, { id: 'journal', label: 'Journal' }] : LIBRARY_TABS;
  const controls = `<div class="retained-ui"><header class="list-head priority-list-head feed-head library-head tone-saved">
    <div class="list-title">
      <h1>Library</h1>
    </div>
    <div class="lib-tabs-wrap">
      <div class="switch-tabs lib-tabs" role="tablist" aria-label="Library sections">
        ${tabs.map(({ id, label }) => {
          const on = tab === id;
          const n = countMap[id] || 0;
          // In a narrow window "Notes & highlights" reads "Notes"; its name stays whole.
          const short = id === 'notes' ? 'Notes' : label;
          const more = label.slice(short.length);
          return `<button type="button" role="tab" data-action="library-tab" data-tab="${id}"${id === 'journal' ? ' data-closed' : ''} aria-selected="${on}" aria-pressed="${on}"${more ? ` aria-label="${escapeHtml(label)}${n ? ` ${n}` : ''}" title="${escapeHtml(label)}"` : ''}>${escapeHtml(short)}${more ? `<span class="lib-more">${escapeHtml(more)}</span>` : ''}${n ? ` <span class="tab-count">${n}</span>` : ''}</button>`;
        }).join('')}
      </div>
    </div>
    <div class="priority-filter">
      ${renderField({ id: 'search-input', label: placeholders[tab] || 'Filter Library', value: state.query, icon: 'search', clear: 'clear-search' })}
    </div>
  </header></div>`;

  let body;
  if (tab === 'notes') body = renderNotesTab(state);
  else if (tab === 'in-progress') body = renderInProgressTab(state);
  else if (tab === 'history') body = renderHistoryTab(state);
  else if (tab === 'journal') body = renderJournalPage(state);
  else body = renderSavedTab(state);

  return renderDesignList({ label: 'Library', feed: true, controls, rows: body });
}
