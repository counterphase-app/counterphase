import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { openMenu } from '../../shared/menu.js';
import { shortcutLabelOf } from '../../shared/shortcuts.js';
import { importanceGroups } from './inboxReview.js';
import { shownInboxRows } from './grouping.js';
import { inboxLookOf } from './highlights.js';
import { mailLaterEntries } from './laterDate.js';

export const canSelectMail = (state) => state.section === 'mail' && state.mail.isOn
  && inboxLookOf(state) === 'inbox' && !state.isReadOnly && state.statusFilter === 'active' && !state.query.trim();

export const isActiveInboxMail = (item) => item.kind === 'mail' && item.status === 'active'
  && item.mail?.box === 'inbox' && !item.hiddenBy;

/** Use the same folds, caps and order as the rendered list. */
function selectableRows(state) {
  if (!canSelectMail(state)) return [];
  const rows = shownInboxRows(state, state.visibleItems);
  return rows.filter(isActiveInboxMail).map(({ id }) => id);
}

export function mailSelectionSlice(core) {
  let selection = null;
  core.resetMailSelectionRange = () => {
    if (selection) selection = { ...selection, anchor: null, rangeBase: null };
  };
  core.reconcileMailSelection = (state) => {
    if (!selection) return null;
    if (!canSelectMail(state) || state.mail.account !== selection.account) return (selection = null);
    const visible = new Set(selectableRows(state));
    const ids = new Set([...selection.ids].filter((id) => visible.has(id)));
    const anchor = visible.has(selection.anchor) ? selection.anchor : null;
    if (ids.size !== selection.ids.size || anchor !== selection.anchor) selection = { ...selection, ids, anchor, rangeBase: null };
    return selection;
  };

  return {
    toggleMailSelection() {
      const state = core.getState();
      if (selection) selection = null;
      else if (selectableRows(state).length) selection = { account: state.mail.account, ids: new Set(), anchor: null, rangeBase: null };
      core.notify();
    },
    clearMailSelection({ quiet = false } = {}) {
      if (!selection) return;
      selection = null;
      if (!quiet) core.notify();
    },
    selectInboxMail(id, extend = false, from) {
      const state = core.getState();
      const rows = selectableRows(state);
      const at = rows.indexOf(id);
      if (at < 0) return false;
      const anchor = extend ? rows.indexOf(selection?.anchor ?? from ?? state.selectedId) : -1;
      const ids = new Set((anchor >= 0 && selection?.rangeBase) || selection?.ids);
      const rangeBase = anchor >= 0 ? new Set(ids) : null;
      if (anchor >= 0) {
        for (const one of rows.slice(Math.min(anchor, at), Math.max(anchor, at) + 1)) ids.add(one);
      } else if (!ids.delete(id)) ids.add(id);
      selection = { account: state.mail.account, ids, anchor: anchor >= 0 ? rows[anchor] : id, rangeBase };
      core.notify();
      return true;
    },
  };
}

export function extendMailSelection(event, store, state) {
  const target = event.target;
  if (!event.shiftKey || !['ArrowUp', 'ArrowDown'].includes(event.key) || !target?.matches?.('[data-mail-selectable], [data-action="mail-select-row"]')) return false;
  const rows = selectableRows(state);
  const index = rows.indexOf(target.dataset.id);
  const next = index + (event.key === 'ArrowUp' ? -1 : 1);
  if (index < 0) return false;
  event.preventDefault();
  if (next < 0 || next >= rows.length) return true;
  store.selectInboxMail(rows[next], true, rows[index]);
  const row = target.ownerDocument.getElementById(`item-${rows[next]}`);
  row?.querySelector(`[data-action="${target.dataset.action}"]`)?.focus();
  return true;
}

function hasBin(state, items) {
  return items.length > 0 && items.every(({ mail }) => state.mail.folders
    .some(({ account, folders }) => account === mail.account && folders.some(({ role }) => role === 'bin')));
}

export function renderMailSelection(state) {
  if (!canSelectMail(state) || !state.mailSelection) return '';
  const { mailSelection } = state;
  const key = shortcutLabelOf(state.shortcuts, 'done');
  const label = key ? `Archive selected mail (${key})` : 'Archive selected mail';
  const items = state.visibleItems.filter(({ id }) => mailSelection?.ids.has(id));
  const count = items.length;
  return `<div class="mail-selection" role="group" aria-label="Inbox selection">
    <button type="button" class="text-btn" data-action="mail-select-mode" aria-pressed="${Boolean(mailSelection)}">Exit selection</button>
    <span class="mail-selection-count" role="status">${mailSelection ? `${count} selected` : ''}</span>
    ${count ? `
      <button type="button" class="text-btn" data-action="mail-act-selected" data-id="archive" title="${escapeHtml(label)}">Archive</button>
      <button type="button" class="text-btn" data-action="mail-act-selected" data-id="later" aria-haspopup="menu">Later</button>
      ${items.some(({ read }) => !read) ? '<button type="button" class="text-btn" data-action="mail-act-selected" data-id="read">Mark as read</button>' : ''}
      ${items.some(({ read }) => read) ? '<button type="button" class="text-btn" data-action="mail-act-selected" data-id="unread">Mark as unread</button>' : ''}
      ${hasBin(state, items) ? '<button type="button" class="text-btn" data-action="mail-act-selected" data-id="bin">Move to Bin</button>' : ''}
      <button type="button" class="icon-btn" data-action="mail-clear-selection" aria-label="Clear selection" title="Clear selection">${iconSvg('close', 14)}</button>` : ''}
  </div>`;
}

export function actOnMailSelection(store, anchor, kind) {
  const state = store.getState();
  const { mailSelection } = state;
  if (!mailSelection?.ids.size || !['archive', 'read', 'unread', 'later', 'bin'].includes(kind)) return;
  const items = state.visibleItems.filter(({ id }) => mailSelection.ids.has(id));
  if (kind === 'bin' && !hasBin(state, items)) return;
  const count = items.length;
  const perform = store.prepareInboxSelection(kind);
  if (!perform) return;
  if (kind === 'later') return openMenu(anchor, mailLaterEntries(state, anchor, perform), 'When they come back');
  const confirmArchive = kind === 'archive' && state.server.mail?.settings?.asksSection !== false
    && importanceGroups(state).some((group) => group.id === 'matters' && group.items.some(({ id }) => mailSelection.ids.has(id)));
  if (!confirmArchive && kind !== 'bin') return perform();
  const label = kind === 'bin' ? 'Move to Bin' : 'Archive';
  openMenu(anchor, [
    { label, icon: kind === 'bin' ? 'trash' : 'archive', act: perform },
    { label: 'Keep in Inbox', act: () => {} },
  ], label, [kind === 'bin'
    ? `Move ${count} selected ${count === 1 ? 'conversation' : 'conversations'} to the Bin?`
    : `Archive ${count} selected ${count === 1 ? 'conversation' : 'conversations'}? Some may still need a reply.`]);
}
