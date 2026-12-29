/**
 * Browser notices for agent messages.
 * - Off by default until the person switches them on.
 * - Per agent: nothing ('none'), questions ('questions'), or also alerts ('alerts').
 * - Privacy default: says only "Your agent has a question" (or "Your agent sent an alert") unless the person chooses more.
 * - Quiet hours in the person's IANA time zone (handles midnight wrap and summer time / DST).
 * - Rate limit: at most 5 notices per agent per rolling hour; the rest are grouped into one summary notice.
 */
import { createNotificationSync } from './notifications.js';

const HOUR_MS = 3_600_000;
export const MAX_PER_AGENT_PER_HOUR = 5;

const parseClock = (hhmm) => {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(hhmm || '').trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

/** Local wall-clock minute of the day (0..1439) in an IANA time zone, accurate across DST transitions. */
export function localMinuteOf(at, zone) {
  const tz = zone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date(at));
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? 0) % 24;
  const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
  return hour * 60 + minute;
}

/** Whether `now` falls within quiet hours (`quietStart`..`quietEnd`) in `zone`. Supports crossing midnight and DST. */
export function isQuietNow({ quietStart, quietEnd, zone, now }) {
  const start = parseClock(quietStart);
  const end = parseClock(quietEnd);
  if (start === null || end === null || start === end) return false;
  const cur = localMinuteOf(now, zone);
  if (start < end) return cur >= start && cur < end;
  // Crosses midnight, e.g. 22:00 to 07:00.
  return cur >= start || cur < end;
}

/**
 * Decide which browser notices to show right now (for agent messages and local agent sessions).
 * - One notice when a session starts needing the person, never repeated for the same question.
 * - One reminder notice if the same question is still unanswered after the configured delay.
 * @param {{
 *   messages?: any[],
 *   sessions?: any[],
 *   notices: { isOn?: boolean, showDetail?: boolean, quietStart?: string, quietEnd?: string, zone?: string, perAgent?: Record<string, string> },
 *   handled: Record<string, any>,
 *   sentHistory: Map<string, number[]>,
 *   shownIds?: Set<string>,
 *   now: number,
 * }} about
 * @returns {{ id: string, kind: string, agent: string, title: string, body: string, isGroup?: boolean, count?: number }[]}
 */
export function selectNotices({ messages = [], sessions = [], notices, handled = {}, sentHistory, shownIds = new Set(), now }) {
  if (!notices?.isOn) return [];
  if (isQuietNow({ quietStart: notices.quietStart, quietEnd: notices.quietEnd, zone: notices.zone, now })) return [];

  const eligibleMessages = messages.filter((m) => {
    if (m.state !== 'new' || (m.expiresAt && m.expiresAt <= now)) return false;
    const notifId = `message:${m.id}`;
    if (handled[notifId] || shownIds.has(notifId)) return false;
    const agentKey = m.agent || m.formerAgent;
    const level = (agentKey && notices.perAgent?.[agentKey]) || 'questions';
    if (level === 'none') return false;
    if (level === 'questions') return m.kind === 'question';
    if (level === 'alerts') return m.kind === 'question' || m.kind === 'alert';
    return false;
  }).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));

  const sessionEvents = [];
  for (const s of sessions) {
    if (!s?.needsYou || !s.questionKey || !s.id) continue;
    const agentKey = `session:${s.source || 'local'}`;
    const level = notices.perAgent?.[agentKey] || 'questions';
    if (level === 'none') continue;
    const initialId = `session:${s.id}:${s.questionKey}`;
    if (!handled[initialId] && !shownIds.has(initialId)) {
      sessionEvents.push({
        notifId: initialId,
        kind: 'question',
        agentKey,
        from: s.agent || 'Your agent',
        title: notices.showDetail ? `${s.agent || 'Agent'} · ${s.place || s.project || 'Session'}` : 'Your agent has a question',
        body: notices.showDetail ? (s.question || '') : '',
        createdAt: s.needsSince || s.lastActiveAt || now,
      });
    }
    const isReminderDue = Boolean(s.reminderDue) || (Number.isFinite(s.reminderDueAt) && s.reminderDueAt > 0 && now >= s.reminderDueAt);
    if (isReminderDue) {
      const remId = `session-reminder:${s.id}:${s.questionKey}`;
      if (!handled[remId] && !shownIds.has(remId)) {
        sessionEvents.push({
          notifId: remId,
          kind: 'reminder',
          agentKey,
          from: s.agent || 'Your agent',
          title: notices.showDetail ? `Still waiting · ${s.agent || 'Agent'} · ${s.place || s.project || 'Session'}` : 'Reminder: your agent is still waiting',
          body: notices.showDetail ? (s.question || '') : '',
          createdAt: s.reminderDueAt || now,
        });
      }
    }
  }
  sessionEvents.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));

  if (!eligibleMessages.length && !sessionEvents.length) return [];

  const byAgent = new Map();
  for (const m of eligibleMessages) {
    const key = m.agent || m.formerAgent || 'unknown';
    if (!byAgent.has(key)) byAgent.set(key, []);
    byAgent.get(key).push({
      notifId: `message:${m.id}`,
      kind: m.kind,
      from: m.from || 'Your agent',
      title: notices.showDetail
        ? m.title
        : m.kind === 'question' ? 'Your agent has a question' : 'Your agent sent an alert',
      body: notices.showDetail ? (m.from || '') : '',
      summaryTitle: m.title,
    });
  }
  for (const ev of sessionEvents) {
    if (!byAgent.has(ev.agentKey)) byAgent.set(ev.agentKey, []);
    byAgent.get(ev.agentKey).push({
      notifId: ev.notifId,
      kind: ev.kind,
      from: ev.from,
      title: ev.title,
      body: ev.body,
      summaryTitle: ev.title,
    });
  }

  const out = [];
  const cutoff = now - HOUR_MS;
  const hourBucket = Math.floor(now / HOUR_MS);

  for (const [agentKey, list] of byAgent) {
    const recent = (sentHistory.get(agentKey) || []).filter((t) => t > cutoff);
    sentHistory.set(agentKey, recent);
    const remaining = Math.max(0, MAX_PER_AGENT_PER_HOUR - recent.length);
    const individual = list.slice(0, remaining);
    const overflow = list.slice(remaining);

    for (const entry of individual) {
      recent.push(now);
      shownIds.add(entry.notifId);
      out.push({
        id: entry.notifId,
        kind: entry.kind,
        agent: agentKey,
        title: entry.title,
        body: entry.body,
      });
    }

    if (overflow.length) {
      const groupId = `message-group:${agentKey}:${hourBucket}`;
      if (!shownIds.has(groupId)) {
        shownIds.add(groupId);
        const agentName = overflow[0].from || 'Your agent';
        out.push({
          id: groupId,
          kind: overflow[0].kind,
          agent: agentKey,
          isGroup: true,
          count: overflow.length,
          title: notices.showDetail
            ? `${overflow.length} more from ${agentName}`
            : 'Your agent has more messages',
          body: notices.showDetail
            ? overflow.slice(0, 3).map((m) => m.summaryTitle).join(' · ')
            : `${overflow.length} more waiting in Counterphase`,
        });
      }
    }
  }
  return out;
}

/** Follow server state in the browser and display notices when enabled. */
export function followMessageNotices(store, call) {
  const sync = createNotificationSync({
    call,
    onOpen: () => store.setSection('today'),
  });
  const sentHistory = new Map();
  const shownIds = new Set();
  const read = store.peek || store.getState;
  /** One page of this browser shows the notices, and the next one takes over when it closes. Two would replace each other's. */
  const locks = globalThis.window && globalThis.navigator?.locks;
  let isShowing = !locks;
  let isAsking = false;
  function takeTurn() {
    if (isAsking) return;
    isAsking = true;
    void locks.request('counterphase-notices', () => {
      isShowing = true;
      evaluate();
      return new Promise(() => {});
    });
  }

  function evaluate({ server } = read()) {
    const msg = server?.messages;
    if (!msg) return;
    if (msg.notifications?.handled) {
      sync.applyHandled(msg.notifications.handled, msg.notifications.seq);
    }
    if (sync.pendingCount() > 0 || !sync.isReady()) {
      void sync.reconcile().then((ok) => {
        if (ok) evaluate();
      });
      return;
    }
    if (globalThis.Notification?.permission !== 'granted') return;
    if (!msg.notices?.isOn) return;
    if (!isShowing) return void takeTurn();
    const toShow = selectNotices({
      messages: msg.list || [],
      sessions: server?.sessions?.sessions || [],
      notices: msg.notices,
      handled: msg.notifications?.handled || {},
      sentHistory,
      shownIds,
      now: Date.now(),
    });
    for (const notice of toShow) sync.show(notice);
  }

  store.subscribe(evaluate);
  if (typeof globalThis.window?.addEventListener === 'function') {
    globalThis.window.addEventListener('online', () => {
      if (read().server?.messages) void sync.reconcile().then(() => evaluate());
    });
  }
  const timer = setInterval(evaluate, 20_000);
  if (typeof timer.unref === 'function') timer.unref();
  return sync;
}
