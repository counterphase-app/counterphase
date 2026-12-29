/** What the Brief itself knows that needs the person: an event that starts soon, and a source that only they can fix. */
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const SOON_MS = 60 * MINUTE_MS;
/** Someone who is late still finds the place and the link on top. */
const JUST_BEGUN_MS = 10 * MINUTE_MS;
/** A site that is away for some days comes back by itself. After this the address is probably wrong. */
const LOST_MS = 7 * DAY_MS;

/** Non-agent lines keep this order after the agent block and due reminders. */
const NEED_ORDER = Object.freeze(['reminder', 'mail', 'event', 'source']);

const isDueReminder = (line, now) => line?.kind === 'reminder' && Number.isFinite(line.dueAt) && line.dueAt <= now;

const isMutedMessage = (message) => message?.muted === true || message?.agentMuted === true || message?.isMuted === true;

const isProjectLine = (message) => Boolean(message?.project) && Boolean(message?.statusLine);

/** Effective state with expiry applied, for lists that may hold raw message records. */
const messageState = (message, now) => {
  if ((message.state === 'new' || message.state === 'seen') && Number.isFinite(message.expiresAt) && message.expiresAt <= now) return 'expired';
  return message.state;
};

const isVisibleMessage = (message, now) => {
  if (!message || message.removedAt) return false;
  const state = messageState(message, now);
  return state !== 'expired' && state !== 'collected';
};

const answerActions = (message) => (message.answers || []).slice(0, 4).map((label) => ({
  label,
  path: '/api/messages/answer',
  body: { id: message.id, answer: label, revision: message.revision },
}));

const dismissActions = (message) => [{ label: 'Dismiss', path: '/api/messages/seen', body: { id: message.id } }];

const actionsFor = (message) => (message.kind === 'question' ? answerActions(message) : dismissActions(message));

/** One line under "Needs you". */
const needLine = (message) => ({
  id: `message:${message.id}`,
  kind: message.kind,
  title: message.title,
  detail: message.text || '',
  until: message.expiresAt,
  messageId: message.id,
  revision: message.revision,
  agent: message.agent || message.formerAgent || '',
  from: message.from,
  at: message.createdAt,
  ...(message.project ? { project: message.project } : {}),
  ...(message.statusLine ? { statusLine: message.statusLine } : {}),
  ...(message.link ? { link: message.link } : {}),
  ...(message.kind === 'question' ? { allowFreeText: Boolean(message.allowFreeText) } : {}),
  priority: message.priority,
  actions: actionsFor(message),
});

/** One item under Agent progress. */
const progressLine = (message, now) => ({
  ...needLine(message),
  state: messageState(message, now),
  ...(message.kind !== 'question' && message.state === 'seen' ? { actions: [] } : {}),
  ...(message.kind === 'question' ? { answers: message.answers || [] } : {}),
});

/**
 * Split agent messages into the small Needs-you agent block and Agent progress items.
 * Muted agents are silent in both. Urgent questions and urgent alerts go to Needs you;
 * ordinary questions go after due reminders; normal alerts and all results go to progress.
 * A project+line question is an answerable progress item unless it is urgent.
 *
 * @param {any[]} messages   Person-view message records.
 * @param {number} now
 * @returns {{ needsYouItems: any[], progressItems: any[], needsYouCount: number }}
 */
export function buildAgentMessageItems(messages, now) {
  const needsYouItems = [];
  const progressItems = [];
  for (const message of Array.isArray(messages) ? messages : []) {
    if (isMutedMessage(message) || !isVisibleMessage(message, now)) continue;
    if (message.kind === 'question') {
      if (message.state !== 'new' && message.state !== 'seen') continue;
      if (message.priority === 'urgent') needsYouItems.push(needLine(message));
      else if (isProjectLine(message)) progressItems.push(progressLine(message, now));
      else needsYouItems.push(needLine(message));
    } else if (message.kind === 'alert') {
      if (message.priority === 'urgent' && message.state === 'new') needsYouItems.push(needLine(message));
      else if (message.priority !== 'urgent') progressItems.push(progressLine(message, now));
    } else if (message.kind === 'result') {
      progressItems.push(progressLine(message, now));
    }
  }
  needsYouItems.sort((a, b) => {
    const aUrgent = a.priority === 'urgent' ? 0 : 1;
    const bUrgent = b.priority === 'urgent' ? 0 : 1;
    if (aUrgent !== bUrgent) return aUrgent - bUrgent;
    if (a.kind !== b.kind) return a.kind === 'question' ? -1 : 1;
    return (a.at || 0) - (b.at || 0);
  });
  progressItems.sort((a, b) => (a.at || 0) - (b.at || 0));
  return { needsYouItems, progressItems, needsYouCount: needsYouItems.length };
}

/**
 * The one order for every Needs-you line: urgent agent block, due reminders, ordinary
 * questions, then mail, events and sources. Due reminders are never pushed out.
 *
 * @param {any[]} person       Reminder, mail, event and source lines.
 * @param {any[]} agentNeeds   Question and alert lines from buildAgentMessageItems.
 * @param {number} now
 */
export function partitionNeedsYou(person, agentNeeds, now) {
  const agent = Array.isArray(agentNeeds) ? agentNeeds : [];
  const rest = Array.isArray(person) ? person : [];
  const urgent = agent
    .filter((line) => line.priority === 'urgent')
    .sort((a, b) => (a.kind === b.kind ? (a.at || 0) - (b.at || 0) : (a.kind === 'question' ? -1 : 1)));
  const normalQuestions = agent
    .filter((line) => line.priority !== 'urgent' && line.kind === 'question')
    .sort((a, b) => (a.at || 0) - (b.at || 0));
  const due = rest
    .filter((line) => isDueReminder(line, now))
    .sort((a, b) => (a.dueAt || 0) - (b.dueAt || 0));
  const other = rest
    .filter((line) => !isDueReminder(line, now))
    .sort((a, b) => NEED_ORDER.indexOf(a.kind) - NEED_ORDER.indexOf(b.kind) || (a.dueAt || 0) - (b.dueAt || 0) || (a.at || 0) - (b.at || 0));
  return { urgent, due, normalQuestions, other };
}

/** @param {Parameters<NonNullable<import('../../contract.mjs').RunningModule['needs']>>[0]} about */
export const findNeeds = ({ items, checks, at }) => [...soonEvents(items, at), ...lostSources(checks, at)];

const soonEvents = (items, at) => items
  .filter(({ kind, status, extra }) => kind === 'event' && status === 'active' && !extra?.allDay && extra?.startsAt - at <= SOON_MS && at - extra.startsAt < JUST_BEGUN_MS)
  .sort((a, b) => a.extra.startsAt - b.extra.startsAt)
  .map(({ id, title, extra }) => ({ id: `event:${id}`, kind: /** @type {const} */ ('event'), title, detail: extra.place || '', item: id, until: Math.min(extra.endsAt ?? Infinity, extra.startsAt + JUST_BEGUN_MS) }));

const lostSources = (checks, at) => checks
  .filter(({ type, state, succeededAt }) => type === 'feed' && state === 'failed' && succeededAt && at - succeededAt > LOST_MS)
  .map(({ id, title, succeededAt }) => ({
    id: `source:${id}`, kind: /** @type {const} */ ('source'), title: `${title} has stopped working`,
    detail: `Nothing has come in for ${Math.floor((at - succeededAt) / DAY_MS)} days. Check its address, or remove it.`, open: /** @type {const} */ ('sources'),
  }));
