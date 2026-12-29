import { choicesOf } from './parts.js';

/**
 * "You might have missed" for the Brief page.
 *
 * Reads the server's local pass (`state.server.brief.missed`) and filters immediately against
 * live local state (dismissals, done/archived items, rules/Less, ticked reminders/tasks,
 * answered agent questions) so changes take effect on screen without waiting for a poll.
 */

const MAX_SHOWN = 2;

/** @param {any} state */
export function missedOf(state, include = () => true) {
  const dismissed = state.missedDismissed || {};
  const raw = Array.isArray(state.server?.brief?.missed)
    ? state.server.brief.missed
    : (!state.isServerMode ? demoMissed(state) : []);

  if (!raw.length) return [];

  const itemsById = new Map((state.items || []).map((one) => [one.id, one]));
  const openReminders = Array.isArray(state.reminders?.open)
    ? new Set(state.reminders.open.map((one) => one.id))
    : null;
  const messagesById = Array.isArray(state.server?.messages?.list)
    ? new Map(state.server.messages.list.map((one) => [one.id, one]))
    : null;
  const tasksById = Array.isArray(state.server?.work?.tasks)
    ? new Map(state.server.work.tasks.map((one) => [one.id, one]))
    : null;

  return raw
    .filter((entry) => {
      if (!entry || !include(entry) || typeof entry.id !== 'string' || dismissed[entry.id]) return false;
      if (Array.isArray(entry.itemIds) && entry.itemIds.length) {
        const gone = entry.itemIds.some((id) => {
          const item = itemsById.get(id);
          return !item || item.private || item.hiddenBy || item.lowered || item.status !== 'active';
        });
        if (gone) return false;
      }
      if (entry.kind === 'reminder' && openReminders) {
        const rid = entry.id.replace(/^reminder:/, '');
        if (!openReminders.has(rid)) return false;
      }
      if (entry.kind === 'agent-question' && messagesById) {
        const mid = entry.id.replace(/^message:/, '');
        const msg = messagesById.get(mid);
        if (msg && !['new', 'seen'].includes(msg.state)) return false;
      }
      if (entry.kind === 'task' && tasksById) {
        const tid = entry.id.replace(/^task:/, '');
        const task = tasksById.get(tid);
        if (task && task.state === 'done') return false;
      }
      return true;
    })
    .slice(0, MAX_SHOWN);
}

/** Synthetic demo-mode card so demo previews show the new Brief section without a server. */
function demoMissed(state) {
  const trip = (state.items || []).find(
    (one) => one.id === 'mail-class-trip' && one.status === 'active' && !one.private && !one.hiddenBy && !one.lowered,
  );
  if (!trip) return [];
  return [{
    id: 'demo:mail-class-trip',
    kind: 'mail',
    subkind: 'action-mail',
    title: 'Grace Okafor needs a reply on Friday’s class trip by 18:00.',
    detail: 'Permission slips and return-walk volunteers are due today.',
    sources: ['mail'],
    itemIds: [trip.id],
    actions: [
      { id: 'open', label: 'Open', style: 'primary', kind: 'open-item', itemId: trip.id },
    ],
  }];
}

/** Map a missed action kind to its `data-action` permission level in `src/agent/table.js`. */
export function actionNameFor(action) {
  switch (action?.kind) {
    case 'answer-agent':
      return 'missed-answer';
    case 'reply-mail':
    case 'done-reminder':
    case 'done-task':
      return 'missed-do';
    default:
      return 'missed-open';
  }
}

/** Use the same nominations for the overview and for suppressing duplicates. */
export function overviewMissed(state) {
  const hidden = choicesOf(state)?.parts?.hidden || [];
  if (hidden.includes('needs')) return [];
  return missedOf(state, ({ kind }) => ['mail', 'event', 'clash', 'reminder'].includes(kind));
}

/**
 * IDs currently shown in the Brief's "You might have missed" card, so sections below it
 * (Needs you, Today, Mail, Reminders, Tasks, Projects) hide them while they are in the card
 * and bring them back as soon as they leave it (dismissed, Not important, etc.).
 */
export function missedShownIds(state) {
  const empty = {
    itemIds: new Set(),
    needIds: new Set(),
    reminderIds: new Set(),
    messageIds: new Set(),
    taskIds: new Set(),
    projectIds: new Set(),
  };
  if (!state || state.section !== 'today' || state.statusFilter !== 'active' || state.query?.trim()) {
    return empty;
  }
  const shown = overviewMissed(state);
  if (!shown.length) return empty;
  for (const entry of shown) {
    empty.needIds.add(entry.id);
    if (Array.isArray(entry.itemIds)) {
      for (const itemId of entry.itemIds) {
        if (!itemId) continue;
        empty.itemIds.add(itemId);
        empty.needIds.add(`mail:${itemId}`);
        empty.needIds.add(`event:${itemId}`);
      }
    }
    if (entry.kind === 'reminder') empty.reminderIds.add(entry.id.replace(/^reminder:/, ''));
    if (entry.kind === 'agent-question') empty.messageIds.add(entry.id.replace(/^message:/, ''));
    if (entry.kind === 'task') empty.taskIds.add(entry.id.replace(/^task:/, ''));
    if (entry.kind === 'project') empty.projectIds.add(entry.id.replace(/^project:/, ''));
  }
  return empty;
}

/** True if a "Needs you" line is already represented in the "You might have missed" card. */
export function isNeedInMissed(line, shown) {
  if (!line || !shown) return false;
  if (shown.needIds.has(line.id)) return true;
  if (line.item && shown.itemIds.has(line.item)) return true;
  if (line.messageId && shown.messageIds.has(line.messageId)) return true;
  return false;
}
