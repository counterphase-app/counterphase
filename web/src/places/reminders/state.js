/**
 * What is done to one reminder, wherever it lives. The change shows at once, is written to that place, and is taken
 * back with a plain message when the place refuses it.
 */
import { truncate } from '../../shared/text.js';
import { civil, minuteOf, momentOf, shortDay } from '../calendar/days.js';
import { appOf, isOutside, overdueIds, recordOf, toToday } from './record.js';

const zoneHere = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** When it is, until the server says it in its own words. */
function words(day, time) {
  if (!day) return '';
  const { day: today } = civil(Date.now());
  return [shortDay(day, today), time].filter(Boolean).join(' · ');
}

/** The reminder as it will be after the change. `day` null takes the date away. */
function changed(record, fields) {
  const next = { ...record };
  for (const name of ['title', 'note']) if (fields[name] !== undefined) next[name] = fields[name];
  if (fields.day === undefined) return next;
  const { day, time = null } = fields;
  const { day: today } = civil(Date.now());
  const at = day ? momentOf(day, time ? minuteOf(time) : 0) : undefined;
  const isOverdue = Boolean(day && (time ? at < Date.now() : day < today));
  if (isOutside(record.id)) return { ...next, dueDay: day, dueTime: day ? time : null, isToday: day === today, isOverdue, due: words(day, day ? time : null) };
  return { ...next, day: day || undefined, hasTime: Boolean(day && time), dueAt: at, isOverdue, due: day ? `${isOverdue ? 'Was due' : 'Due'} ${words(day, time)}` : '' };
}

export function remindersSlice(core) {
  const { state, own, prefs } = core;
  Object.assign(state, { reminderRows: { problems: {}, dialog: null } });
  /** Changes that are on their way, by reminder. */
  const pending = new Map();
  /** What the server said last, without the changes on their way. */
  const server = { reminders: null, tasks: null };

  const set = (patch) => {
    state.reminderRows = { ...state.reminderRows, ...patch };
    core.notify();
  };
  const call = (path, body) => own.activeAdapter.callFeature(`/api/${path}`, { zone: zoneHere(), ...body });
  const withPending = (list) => (pending.size && list ? list.flatMap((one) => {
    const next = pending.has(one.id) ? pending.get(one.id)(one) : one;
    return next ? [next] : [];
  }) : list);
  const paint = () => {
    if (server.reminders) state.reminders = { ...server.reminders, open: withPending(server.reminders.open) };
    if (server.tasks) state.taskApps = { ...state.taskApps, tasks: withPending(server.tasks) };
    core.notify();
  };

  const { applyCalendar, applyTaskApps } = core;
  core.applyCalendar = (snapshot) => {
    server.reminders = snapshot.reminders;
    applyCalendar(pending.size && snapshot.reminders ? { ...snapshot, reminders: { ...snapshot.reminders, open: withPending(snapshot.reminders.open) } } : snapshot);
  };
  core.applyTaskApps = (data) => {
    applyTaskApps(data);
    if (!data) return;
    server.tasks = state.taskApps.tasks;
    if (pending.size) state.taskApps = { ...state.taskApps, tasks: withPending(server.tasks) };
  };

  const follow = () => core.actions.syncServer();

  function offerUndo(label, steps) {
    core.pushUndo(label);
    Object.assign(state.undoStack.at(-1), {
      step: {
        async undo() {
          try {
            for (const { path, id } of steps) await call(path, { id });
            core.setToast(`Undid: ${truncate(label, 42)}`, false);
          } catch (err) {
            core.setToast(err?.message || 'That could not be undone.', false);
          }
          core.notify();
          await follow();
        },
      },
    });
    core.setToast(label, true);
    core.notify();
  }

  /** One write. @returns {Promise<any>} The answer, or null when it was not saved */
  async function write(id, next, path, body) {
    if (core.guardReadOnly?.()) return null;
    const { [id]: _old, ...problems } = state.reminderRows.problems;
    set({ problems });
    server.reminders ||= state.reminders;
    server.tasks ||= state.taskApps?.tasks;
    pending.set(id, next);
    paint();
    try {
      const answer = await call(path, body);
      // Saved: it is what is true now, also when the next look at the server is late.
      if (server.reminders) server.reminders = { ...server.reminders, open: withPending(server.reminders.open) };
      if (server.tasks) server.tasks = withPending(server.tasks);
      pending.delete(id);
      await follow();
      return answer || {};
    } catch (err) {
      pending.delete(id);
      paint();
      const why = err?.message || `${appOf(id)} did not take that change.`;
      set({ problems: { ...state.reminderRows.problems, [id]: `Not saved. ${why}` } });
      core.setToast(why, false);
      core.notify();
      return null;
    }
  }

  const undoPath = (id) => (isOutside(id) ? 'task-apps/undo' : 'reminders/undo');

  /** Writes a change of name, note or date. */
  function rewrite(id, fields) {
    const next = (record) => changed(record, fields);
    if (!isOutside(id)) return write(id, next, 'reminders/change', { id, ...fields });
    const { day, time, ...rest } = fields;
    return write(id, next, 'task-apps/change', { id, ...rest, ...(day === undefined ? {} : { dueDay: day, dueTime: time ?? null }) });
  }

  /** Ask the browser only when a time is first set on a reminder that only Counterphase keeps, and only once. */
  function offerReminderNotices() {
    const Notice = globalThis.Notification;
    if (typeof Notice?.requestPermission !== 'function' || prefs.get('calendar.notices', null) !== null || prefs.get('reminders.askedNotices', false)) return;
    prefs.set('reminders.askedNotices', true);
    void Promise.resolve(Notice.requestPermission()).then((said) => said === 'granted' && core.actions.setNotices(true)).catch(() => {});
  }

  return {
    offerReminderNotices,

    /** Ticks it done. For a few seconds it can be taken back. */
    async reminderDone(id) {
      const record = recordOf(state, id);
      if (!record) return false;
      const outside = isOutside(id);
      const answer = await write(id, () => null, outside ? 'task-apps/complete' : 'reminders/done', outside ? { id } : { id, done: true });
      if (!answer) return false;
      const label = outside ? `Completed “${record.title}”.` : `Done: ${truncate(record.title, 40)}`;
      if (answer.undo) offerUndo(label, [{ path: undoPath(id), id: answer.undo }]);
      else {
        core.setToast(answer.recurring ? `${label} Next occurrence will show on refresh.` : label, false);
        core.notify();
      }
      return true;
    },

    /** @param {string} id @param {{ day: string | null, time: string | null }} to */
    async reminderMove(id, { day, time }) {
      const record = recordOf(state, id);
      if (!record) return false;
      if (day && time && !isOutside(id)) offerReminderNotices();
      const answer = await rewrite(id, { day, time });
      if (!answer) return false;
      const label = `${day ? `Moved to ${words(day, time)}` : 'No date now'}: ${truncate(record.title, 40)}`;
      const said = answer.shown === false ? `${label}. It shows here again nearer the day.` : label;
      if (answer.undo) offerUndo(said, [{ path: undoPath(id), id: answer.undo }]);
      return true;
    },

    /** Only what is different is sent. */
    async reminderEdit(id, fields) {
      const record = recordOf(state, id);
      if (!record) return false;
      const sent = {};
      if (fields.title && fields.title !== record.title) sent.title = fields.title;
      if (fields.note !== undefined && fields.note !== record.note) sent.note = fields.note;
      if (fields.day !== undefined && (fields.day !== record.day || fields.time !== record.time)) Object.assign(sent, { day: fields.day, time: fields.time });
      if (!Object.keys(sent).length) return true;
      if (sent.day && sent.time && !isOutside(id)) offerReminderNotices();
      const answer = await rewrite(id, sent);
      if (!answer) return false;
      if (answer.undo) offerUndo(`Changed ${truncate(sent.title || record.title, 40)}`, [{ path: undoPath(id), id: answer.undo }]);
      return true;
    },

    async reminderDelete(id) {
      const record = recordOf(state, id);
      if (!record) return false;
      const answer = await write(id, () => null, isOutside(id) ? 'task-apps/remove' : 'reminders/remove', { id });
      if (!answer) return false;
      const label = `Deleted ${truncate(record.title, 40)}`;
      if (answer.undo) offerUndo(label, [{ path: undoPath(id), id: answer.undo }]);
      else {
        core.setToast(`${label} from ${record.app}.`, false);
        core.notify();
      }
      return true;
    },

    async moveOverdueToToday() {
      const steps = [];
      let moved = 0;
      let failed = 0;
      for (const id of overdueIds(state)) {
        const record = recordOf(state, id);
        if (!record) continue;
        const answer = await rewrite(id, toToday(record));
        if (!answer) {
          failed += 1;
          continue;
        }
        moved += 1;
        if (answer.undo) steps.push({ path: undoPath(id), id: answer.undo });
      }
      if (!moved) return false;
      const label = `Moved ${moved} to today${failed ? `. ${failed} could not be moved` : ''}`;
      if (steps.length) offerUndo(label, steps);
      return !failed;
    },

    openReminderDialog: (kind, id) => set({ dialog: recordOf(state, id) ? { kind, id } : null }),
    closeReminderDialog: () => state.reminderRows.dialog && set({ dialog: null }),

    /** Where new reminders go, also those that Ask or an agent adds. */
    async chooseNewReminders(provider, listId = '') {
      if (core.guardReadOnly?.()) return false;
      try {
        await call('task-apps/new-in', { provider, listId });
        await follow();
        return true;
      } catch (err) {
        core.setToast(err?.message || 'Could not change where new reminders go.', false);
        core.notify();
        return false;
      }
    },
  };
}
