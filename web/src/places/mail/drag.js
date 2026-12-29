/** Mailbox and Read later destinations reuse the existing actions and their Undo. */
import { laterTimes } from './laterTimes.js';

function findMail(state, id) {
  return state.items.find((one) => one.id === id)
    ?? Object.values(state.mail?.lists ?? {}).flatMap((list) => list.items || []).find((one) => one.id === id);
}

export function canDragMail(state, item) {
  return !state.isReadOnly && item?.kind === 'mail' && ['inbox', 'archive', 'folder'].includes(item.mail?.box) && !item.hiddenBy;
}

export function mailDropTarget(state, id, target) {
  if (!state || state.isReadOnly) return null;
  const item = findMail(state, id);
  if (!canDragMail(state, item)) return null;
  if (target === 'saved') {
    const current = state.items.find((one) => one.id === id);
    if (state.server?.mail?.readLater?.some((one) => one.id === id) || (current?.saved && current.savedBucket === 'read-later')) return null;
    return current ? { method: 'toggleReadLater', args: [id] } : { method: 'saveFolderMail', args: [id, true] };
  }
  if (target === 'active' && item.mail.box === 'inbox') return item.status === 'later' ? { method: 'putMailLater', args: [id, null] } : null;
  if (target === 'done' && item.mail.box === 'archive') return null;
  if (target === 'later' && (item.status === 'later' || !state.items.some((one) => one.id === id))) return null;
  if (target === 'active') return { method: 'putMail', args: [id, 'inbox'] };
  if (target === 'done') return { method: 'putMail', args: [id, 'archive'] };
  if (target === 'later' && item.mail.box === 'inbox') return { method: 'putMailLater', args: [id, laterTimes()[1].at] };
  return null;
}

export const canDragMailboxItem = (state, id) => canDragMail(state, findMail(state, id));
