import { truncate } from '../../shared/text.js';
import { addDays, addMonths, civil, daysBetween, firstOfMonth, firstWeekday, momentOf, startOfWeek } from './days.js';
import { agendaOf } from './agenda.js';
import { entriesOf } from './entries.js';

export const VIEWS = Object.freeze([
  { id: 'upcoming', label: 'Upcoming' }, { id: 'day', label: 'Day' }, { id: 'week', label: 'Week' }, { id: 'month', label: 'Month' }, { id: 'year', label: 'Year' }, { id: 'agenda', label: 'Agenda' },
]);

const zoneHere = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const EMPTY = { events: [], calendars: [], waiting: [] };

/** What the calendar shows, and every change that the person makes to events and reminders. The server does the work. */
export function calendarSlice(core) {
  const { state, own, prefs, isServer } = core;
  const view = prefs.get('calendar.view', 'agenda');
  Object.assign(state, {
    reminders: null,
    calendar: {
      ...EMPTY, view: VIEWS.some(({ id }) => id === view) ? view : 'agenda', day: civil(Date.now()).day, selectedId: null, isPhone: false,
      settings: { alert: 10, weekStart: 'locale', newIn: null, hidden: [] }, version: null, loaded: null, isLoading: false,
      /** The card that is open: `{ kind: 'entry' | 'add' | 'form', id?, … }` */
      card: null,
      yearFocusDay: null,
      /** Only for this browser, because each browser asks for itself. */
      hasNotices: prefs.get('calendar.notices', false) === true,
      /** Calendars and reminder lists hidden from the Agenda with its key row, on this device. */
      keyOff: Array.isArray(prefs.get('calendar.keyOff', [])) ? prefs.get('calendar.keyOff', []) : [],
    },
  });
  let loading = null;

  const set = (patch) => {
    state.calendar = { ...state.calendar, ...patch };
    core.notify();
  };
  const call = (path, body) => own.activeAdapter.callFeature(`/api/${path}`, { zone: zoneHere(), ...body });
  const find = (id = state.calendar.selectedId) => entriesOf(state).find((entry) => entry.id === id);

  /** The days that the view needs. Short ranges also bring the notes. */
  function wanted() {
    const { view: shown, day } = state.calendar;
    const { day: today } = civil(Date.now());
    if (state.section !== 'event' && state.panel?.isOpen && state.panel.order.includes('month')) {
      const first = firstOfMonth(today);
      return { from: addDays(first, -7), to: addDays(first, 42) };
    }
    if (state.section === 'today') return { from: today, to: addDays(today, 1) };
    if (shown === 'year') return { from: addDays(`${today.slice(0, 7)}-01`, -1), to: addMonths(`${today.slice(0, 7)}-01`, 12) };
    const monday = startOfWeek(`${day.slice(0, 7)}-01`, 1);
    if (shown === 'agenda' || shown === 'upcoming') return { from: addDays(day, -1), to: addDays(day, 100) };
    return { from: addDays(monday < addDays(day, -7) ? monday : addDays(day, -7), -1), to: addDays(monday, 45) };
  }
  /** The side panel also shows this month, also when the calendar is a few days further. */
  function withThisMonth({ from, to }) {
    const first = addDays(firstOfMonth(civil(Date.now()).day), -1);
    return { from: from > first && daysBetween(first, from) < 62 ? first : from, to };
  }
  const covers = (loaded, need) => loaded && loaded.version === state.calendar.version && loaded.zone === zoneHere() && loaded.from <= need.from && loaded.to >= need.to;

  async function load() {
    if (!isServer) return;
    if (loading) {
      await loading;
      return load();
    }
    const need = state.section === 'event' ? withThisMonth(wanted()) : wanted();
    if (covers(state.calendar.loaded, need)) return null;
    const { version } = state.calendar;
    loading = (async () => {
      try {
        const { events, calendars, waiting } = await call('calendar/range', { from: momentOf(need.from), to: momentOf(need.to) });
        loading = null;
        set({ events, calendars, waiting, loaded: { ...need, version, zone: zoneHere() }, isLoading: false });
      } catch (err) {
        loading = null;
        state.calendar.loaded = null;
        core.showServerProblem(err);
      }
    })();
    return loading;
  }

  /** One change. It can be taken back with Undo, also from the notice. @returns {Promise<any>} Null when it did not work */
  async function change(label, path, body, undoPath) {
    if (core.guardReadOnly?.()) return null;
    let answer;
    try {
      answer = await call(path, body);
    } catch (err) {
      if (err.code === 'rejected') set({ card: state.calendar.card && { ...state.calendar.card, error: err.message, isBusy: false } });
      if (err.code !== 'rejected' || !state.calendar.card) core.showServerProblem(err);
      return null;
    }
    const undoId = undoPath === 'reminders/undo' ? answer.undo : answer.id;
    // A new reminder can be kept in a connected app. Then the answer says where, and Undo goes there.
    const path2 = answer.external ? 'task-apps/undo' : undoPath;
    const said = answer.external
      ? `Added to ${[answer.where.label, answer.where.list].filter(Boolean).join(' · ')}: ${truncate(body.title, 40)}${answer.warning ? `. ${answer.warning}` : ''}`
      : label;
    if (undoId) {
      core.pushUndo(said);
      Object.assign(state.undoStack.at(-1), { step: { undo: () => undo(said, path2, undoId) } });
    }
    core.setToast(answer.state === 'waiting' ? `${said}. It is sent as soon as the calendar server answers.` : said, Boolean(undoId));
    set({ card: null });
    await follow();
    return answer;
  }

  async function undo(label, path, id) {
    try {
      await call(path, { id });
      core.setToast(`Undid: ${truncate(label, 42)}`, false);
    } catch (err) {
      if (err.code === 'rejected') core.setToast(err.message, false);
      else core.showServerProblem(err);
    }
    core.notify();
    await follow();
  }

  async function follow() {
    await core.actions.syncServer();
    await load();
  }

  /** From the snapshot of the server. */
  core.applyCalendar = ({ calendar, reminders }) => {
    if (JSON.stringify(reminders) !== JSON.stringify(state.reminders)) state.reminders = reminders;
    if (calendar?.version !== undefined) state.calendar = { ...state.calendar, version: calendar.version, settings: calendar.settings, calendars: calendar.calendars };
  };

  function agendaEntries() {
    const { current, upcoming, overdue, undated } = agendaOf(state);
    return [...current, ...overdue, ...upcoming.flatMap(([, entries]) => entries), ...undated];
  }

  const step = (count) => {
    const { view: shown, day } = state.calendar;
    if (shown === 'month') return addMonths(day, count);
    if (shown === 'year') return day;
    return addDays(day, count * (shown === 'week' ? 7 : 1));
  };

  return {
    loadCalendar: load,
    toggleAgendaKey(key) {
      if (!key) return;
      const off = state.calendar.keyOff.includes(key) ? state.calendar.keyOff.filter((one) => one !== key) : [...state.calendar.keyOff, key];
      prefs.set('calendar.keyOff', off);
      set({ keyOff: off });
    },

    setCalendarView(id, day = state.calendar.day) {
      prefs.set('calendar.view', id);
      set({ view: id, day, card: null, yearFocusDay: null });
      void load();
    },
    pointAtYearDay: (day) => set({ yearFocusDay: day }),
    nextCalendarView() {
      const at = VIEWS.findIndex(({ id }) => id === state.calendar.view);
      this.setCalendarView(VIEWS[(at + 1) % VIEWS.length].id);
    },
    /** @param {string | number} to   A day, or so many steps of this view */
    goToDay(to) {
      set({ day: typeof to === 'number' ? step(to) : to, card: null, yearFocusDay: null });
      void load();
    },
    moveDays(count) {
      set({ day: addDays(state.calendar.day, count), card: null, yearFocusDay: null });
      void load();
    },
    goToToday() {
      this.goToDay(civil(Date.now()).day);
    },
    setCalendarWidth: (isPhone) => isPhone !== state.calendar.isPhone && set({ isPhone }),

    /** The next or the previous event or reminder that is in view. */
    moveEntry(count) {
      const { day, view: shown, selectedId } = state.calendar;
      const first = shown === 'week' ? startOfWeek(day, firstWeekday(state.calendar.settings.weekStart)) : shown === 'month' ? `${day.slice(0, 7)}-01` : day;
      const last = shown === 'day' ? day : shown === 'week' ? addDays(first, 6) : shown === 'month' ? addDays(addMonths(first, 1), -1) : addDays(first, 100);
      const all = shown === 'agenda'
        ? agendaEntries()
        : entriesOf(state).filter((entry) => entry.day && entry.lastDay >= first && entry.day <= last);
      if (!all.length) return;
      const at = all.findIndex(({ id }) => id === selectedId);
      const next = all[at === -1 ? 0 : Math.max(0, Math.min(all.length - 1, at + count))];
      set({ selectedId: next.id, card: null });
    },
    /** The lists of many days come without the notes, so the note is fetched here. */
    async openEntry(id) {
      const entry = find(id);
      if (!entry) return;
      set({ selectedId: entry.id, card: { kind: 'entry', id: entry.id } });
      if (entry.kind !== 'event' || entry.source.note !== undefined) return;
      const { start, end } = entry.source;
      const { events } = await call('calendar/range', { from: start - 1, to: Math.min(end, start + 86_400_000) + 1 }).catch(() => ({ events: [] }));
      const detail = events.find((one) => one.id === entry.id);
      if (detail && state.calendar.card?.id === entry.id) this.changeCard({ detail: { note: detail.note || '', isNoteCut: Boolean(detail.isNoteCut) } });
    },
    /** From the Brief, search or the side panel. @param {string} id @param {string} [day]   When it can be far from the day that is shown */
    async showEvent(id, day) {
      if (day) set({ day });
      await load();
      const entry = find(id);
      if (!entry?.day) return;
      set({ day: entry.day, selectedId: id, card: { kind: 'entry', id } });
      void load();
    },
    setNotices(isOn, problem = '') {
      if (problem) core.setToast(problem, false);
      prefs.set('calendar.notices', isOn);
      set({ hasNotices: isOn });
    },
    openCard: (card) => set({ card: { seq: Date.now(), ...card } }),
    changeCard: (patch) => state.calendar.card && set({ card: { ...state.calendar.card, ...patch } }),
    closeCard: () => set({ card: null }),

    // ---- Changes ----
    addEvent: (wanted, more = {}) => change(`Added ${truncate(wanted.title, 40)}`, 'calendar/change', { action: 'add', wanted, ...more }, 'calendar/undo'),
    addReminder(fields) {
      const keptHere = fields.repeat || fields.list || (state.taskApps?.newIn?.provider ?? 'counterphase') === 'counterphase';
      // Asked for while the press is still going on, as a browser wants it.
      if (fields.time && keptHere) core.actions.offerReminderNotices();
      return change(`Reminder: ${truncate(fields.title, 40)}`, 'reminders/add', fields, 'reminders/undo');
    },
    changeEntry(id, fields, scope) {
      const entry = find(id);
      if (!entry) return null;
      const label = `Changed ${truncate(fields.title || entry.title, 40)}`;
      if (entry.kind === 'reminder') return change(label, 'reminders/change', { id, ...fields }, 'reminders/undo');
      const { calendar, href, key } = entry.source;
      return change(label, 'calendar/change', { action: 'change', calendar, href, key, scope, wanted: fields }, 'calendar/undo');
    },
    removeEntry(id, scope) {
      const entry = find(id);
      if (!entry) return null;
      const label = `Removed ${truncate(entry.title, 40)}`;
      if (entry.kind === 'reminder') return change(label, 'reminders/remove', { id }, 'reminders/undo');
      const { calendar, href, key } = entry.source;
      return change(label, 'calendar/change', { action: 'remove', calendar, href, key, scope }, 'calendar/undo');
    },
    tickReminder(id) {
      const entry = find(id);
      if (entry?.kind !== 'reminder') return null;
      if (!entry.isDone) return core.actions.reminderDone(id);
      return change(`Open again: ${truncate(entry.title, 40)}`, 'reminders/done', { id, done: false }, 'reminders/undo');
    },
    snoozeReminder: (id, to) => change('Put off', 'reminders/snooze', { id, to }, 'reminders/undo'),

    /** The AI reads a line that this page could not read, and fills in the card. */
    async askAboutLine(text) {
      this.changeCard({ isAsking: true, error: '' });
      try {
        this.changeCard({ meaning: await call('calendar/understand', { text }), isAsking: false, isAsked: true });
      } catch (err) {
        this.changeCard({ isAsking: false, error: err.message });
      }
    },
    async answerReminder(id, isWanted) {
      try {
        await call('reminders/answer', { id, isWanted });
      } catch (err) {
        core.showServerProblem(err);
      }
      await follow();
    },
    async dismissWaiting(id) {
      await call('calendar/dismiss', { id }).catch(core.showServerProblem);
      await follow();
    },
    /** @param {'calendar' | 'reminders'} module */
    async chooseForCalendar(body, module = 'calendar') {
      try {
        await own.activeAdapter.callFeature(`/api/${module}/settings`, body);
      } catch (err) {
        core.showServerProblem(err);
      }
      await follow();
    },
  };
}
