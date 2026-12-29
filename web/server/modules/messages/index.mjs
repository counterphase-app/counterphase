/**
 * Messages: questions, alerts and results sent by approved agents.
 * Only an approved, unmuted agent with its own key can send or read replies.
 * Only the agent that sent a question can read its answer. Ask gets no access.
 */
import { CounterphaseError } from '../../errors.mjs';
import { readZone } from '../calendar/wanted.mjs';
import { buildAgentMessageItems } from '../brief/needs.mjs';
import { effectiveState, openMessages } from './book.mjs';
import { openNotifications } from './notifications.mjs';
import { invalid, MAX } from './read.mjs';

export { createAgentIdentity } from './identity.mjs';
export { createMessagesStore } from './store.mjs';

const TICK_MS = 20_000;
const NOTICE_LEVELS = new Set(['none', 'questions', 'alerts']);
const CLOCK_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

const defaultNotices = () => ({
  isOn: false,
  showDetail: false,
  quietStart: '',
  quietEnd: '',
  zone: '',
  perAgent: /** @type {Record<string, 'none' | 'questions' | 'alerts'>} */ ({}),
});

/** @param {{ tickMs?: number, now?: () => number }} [options]   For tests @returns {import('../../contract.mjs').ServerModule} */
export function createMessagesModule({ tickMs = TICK_MS, now: customNow } = {}) {
  return { id: 'messages', start: (ctx) => startMessages(ctx, { tickMs, now: customNow || ctx.now }) };
}
export default createMessagesModule();

/** @param {import('../../contract.mjs').ModuleContext} ctx @param {{ tickMs: number, now: () => number }} options */
async function startMessages(ctx, { tickMs, now }) {
  const { store, agents } = ctx;
  const saved = await ctx.settings.read();
  let settings = {
    noUrgent: Array.isArray(saved?.noUrgent) ? saved.noUrgent.filter((id) => typeof id === 'string') : [],
    notices: {
      ...defaultNotices(),
      ...(saved?.notices && typeof saved.notices === 'object' ? {
        isOn: saved.notices.isOn === true,
        showDetail: saved.notices.showDetail === true,
        quietStart: typeof saved.notices.quietStart === 'string' && CLOCK_RE.test(saved.notices.quietStart) ? saved.notices.quietStart : '',
        quietEnd: typeof saved.notices.quietEnd === 'string' && CLOCK_RE.test(saved.notices.quietEnd) ? saved.notices.quietEnd : '',
        zone: saved.notices.zone ? readZone(saved.notices.zone) : '',
        perAgent: saved.notices.perAgent && typeof saved.notices.perAgent === 'object'
          ? Object.fromEntries(Object.entries(saved.notices.perAgent).filter(([k, v]) => typeof k === 'string' && NOTICE_LEVELS.has(v)))
          : {},
      } : {}),
    },
  };

  async function writeSettings(next) {
    const after = { ...settings, ...next };
    await ctx.settings.write(after);
    settings = after;
    store.touch();
  }

  const book = openMessages({ store, now, onChange: () => store.touch() });
  const notifications = openNotifications({ store, now, onChange: () => store.touch() });

  // Agents that are gone: what they sent belongs to the person by default.
  if (agents) {
    const approved = new Set(agents.list().filter(({ state }) => state === 'approved').map(({ id }) => id));
    for (const id of book.agents()) if (!approved.has(id)) book.leave(id);
  }
  const stopListening = agents?.whenRemoved((id) => book.leave(id));
  book.stopWaiting();

  const onGoalNotice = ({ agentId = '', owner = '', ref = '', title = '', project = '', message = '' } = {}) => {
    if (!agents || !message) return;
    const all = agents.list();
    let targets = [];
    if (agentId) {
      const exact = all.find(({ id, state }) => id === agentId && state === 'approved');
      if (exact) targets = [exact];
    } else {
      const active = all.filter(({ state, isMuted }) => state === 'approved' && !isMuted);
      if (owner) {
        const wanted = owner.trim().toLowerCase();
        targets = active.filter((one) => one.name?.toLowerCase() === wanted || one.program?.toLowerCase() === wanted);
      }
      if (!targets.length) targets = active;
    }
    if (!targets.length) return;
    for (const target of targets) {
      book.receivePersonNotice(target, { ref, title, project, answer: message });
    }
    agents.tell();
  };
  store.events?.on?.('agent-goal-notice', onGoalNotice);

  // Expire messages and stop waiting on old answers in the live snapshot.
  let expiredKey = '';
  const timer = setInterval(() => {
    book.stopWaiting();
    const at = now();
    const key = book.list().filter((one) => effectiveState(one, at) === 'expired').map((one) => one.id).sort().join(',');
    if (key !== expiredKey) {
      expiredKey = key;
      store.touch();
    }
  }, tickMs);
  timer.unref();

  /** @param {{ agent: { id: string, name: string } | null, by: string }} about */
  function callerOf({ agent, by }) {
    if (by === 'ask' || by === 'person') throw new CounterphaseError('Only an agent that the person approved uses this.', 'invalid_request');
    if (!agent) throw new CounterphaseError('The person must approve you first, in Counterphase.', 'conflict');
    return agent;
  }

  const forAgent = (entry) => ({
    id: entry.ref,
    revision: entry.revision,
    kind: entry.kind,
    priority: entry.priority,
    title: entry.title,
    ...(entry.text ? { text: entry.text } : {}),
    ...(entry.project ? { project: entry.project } : {}),
    ...(entry.statusLine ? { statusLine: entry.statusLine } : {}),
    ...(entry.link ? { link: entry.link } : {}),
    ...(entry.answers?.length ? { answers: entry.answers } : {}),
    ...(entry.kind === 'question' ? { allowFreeText: Boolean(entry.allowFreeText) } : {}),
    expiresAt: entry.expiresAt,
    state: entry.state,
    ...(entry.reply ? { reply: { n: entry.reply.n, answer: entry.reply.answer, answeredAt: entry.reply.at } } : {}),
    createdAt: entry.createdAt,
    changedAt: entry.changedAt,
  });

  const mutedIds = () => new Set((agents?.list() || []).filter(({ isMuted }) => isMuted).map(({ id }) => id));

  const viewForPerson = (entry) => {
    const source = entry.agent || entry.formerAgent;
    const isNoUrgent = Boolean(source && settings.noUrgent.includes(source));
    return {
      id: entry.id,
      ref: entry.ref,
      revision: entry.revision,
      agent: entry.agent,
      ...(entry.formerAgent ? { formerAgent: entry.formerAgent } : {}),
      from: (source && agents?.nameOf(source)) || entry.agentName || 'An agent',
      kind: entry.kind,
      priority: isNoUrgent ? 'normal' : entry.priority,
      rawPriority: entry.priority,
      title: entry.title,
      ...(entry.text ? { text: entry.text } : {}),
      ...(entry.project ? { project: entry.project } : {}),
      ...(entry.statusLine ? { statusLine: entry.statusLine } : {}),
      ...(entry.link ? { link: entry.link } : {}),
      ...(entry.answers?.length ? { answers: entry.answers } : {}),
      ...(entry.kind === 'question' ? { allowFreeText: Boolean(entry.allowFreeText) } : {}),
      expiresAt: entry.expiresAt,
      state: entry.state,
      ...(entry.seenAt ? { seenAt: entry.seenAt } : {}),
      ...(entry.reply ? { reply: { n: entry.reply.n, answer: entry.reply.answer, at: entry.reply.at, ...(entry.reply.toldAt ? { toldAt: entry.reply.toldAt } : {}) } } : {}),
      ...(entry.notToldAt ? { notToldAt: entry.notToldAt } : {}),
      ...(entry.collectedAt ? { collectedAt: entry.collectedAt } : {}),
      createdAt: entry.createdAt,
      changedAt: entry.changedAt,
    };
  };

  async function updateSettings(body) {
    if (!body || typeof body !== 'object') throw invalid('Send settings to change.');
    const { agentUrgent, notices, ...rest } = body;
    if (Object.keys(rest).length) throw invalid('That setting does not exist here.');
    const next = {};
    if (agentUrgent !== undefined) {
      if (!agentUrgent || typeof agentUrgent !== 'object' || typeof agentUrgent.id !== 'string' || typeof agentUrgent.allowUrgent !== 'boolean') {
        throw invalid('Give agent id and allowUrgent (true or false).');
      }
      const set = new Set(settings.noUrgent);
      if (agentUrgent.allowUrgent) set.delete(agentUrgent.id);
      else set.add(agentUrgent.id);
      next.noUrgent = [...set];
    }
    if (notices !== undefined) {
      if (!notices || typeof notices !== 'object') throw invalid('Invalid notice settings.');
      const cur = { ...settings.notices, perAgent: { ...settings.notices.perAgent } };
      if (notices.isOn !== undefined) {
        if (typeof notices.isOn !== 'boolean') throw invalid('"isOn" must be true or false.');
        cur.isOn = notices.isOn;
      }
      if (notices.showDetail !== undefined) {
        if (typeof notices.showDetail !== 'boolean') throw invalid('"showDetail" must be true or false.');
        cur.showDetail = notices.showDetail;
      }
      if (notices.quietStart !== undefined) {
        if (notices.quietStart !== '' && (typeof notices.quietStart !== 'string' || !CLOCK_RE.test(notices.quietStart))) {
          throw invalid('"quietStart" must be HH:MM or empty.');
        }
        cur.quietStart = notices.quietStart;
      }
      if (notices.quietEnd !== undefined) {
        if (notices.quietEnd !== '' && (typeof notices.quietEnd !== 'string' || !CLOCK_RE.test(notices.quietEnd))) {
          throw invalid('"quietEnd" must be HH:MM or empty.');
        }
        cur.quietEnd = notices.quietEnd;
      }
      if (notices.zone !== undefined) {
        cur.zone = notices.zone === '' ? '' : readZone(notices.zone);
      }
      if (notices.agent !== undefined) {
        if (!notices.agent || typeof notices.agent !== 'object' || typeof notices.agent.id !== 'string' || !NOTICE_LEVELS.has(notices.agent.level)) {
          throw invalid('Give agent id and level: none, questions or alerts.');
        }
        cur.perAgent[notices.agent.id] = notices.agent.level;
      }
      next.notices = cur;
    }
    if (Object.keys(next).length) {
      await writeSettings(next);
      agents?.tell();
    }
    return { noUrgent: settings.noUrgent, notices: settings.notices };
  }

  const post = (name, work) => ({
    method: /** @type {const} */ ('POST'),
    path: `/api/messages/${name}`,
    door: /** @type {const} */ ('person'),
    handle: async ({ body }) => ({ body: { ok: true, ...(await work(body || {})) } }),
  });
  const forAgents = { door: /** @type {const} */ ('none'), asksPerson: true };

  return {
    routes: [
      {
        method: 'POST', path: '/api/messages/send', ...forAgents,
        handle: async ({ body, ...about }) => {
          const agent = callerOf(about);
          const { stored, confirmed, refused, notes, isNew, reopened } = book.send(agent, body);
          if (stored) {
            const entry = book.listForAgent(agent.id).find((one) => one.ref === stored.id);
            if (entry) {
              const reg = agents?.list().find(({ id }) => id === agent.id);
              store.events?.emit?.('agent-mcp-message', {
                agentId: agent.id,
                agentName: agent.name,
                program: reg?.program || '',
                at: entry.changedAt || now(),
                id: entry.id,
                ref: entry.ref,
                kind: entry.kind,
                priority: entry.priority,
                title: entry.title,
                ...(entry.text ? { text: entry.text } : {}),
                ...(entry.project ? { project: entry.project } : {}),
                state: entry.state,
              });
            }
          }
          if (reopened) notifications.reopen(`message:${reopened}`);
          const replies = book.repliesFor(agent.id);
          const didTell = book.told(agent.id, replies);
          if (stored || confirmed.length || didTell) agents?.tell();
          return {
            body: {
              ok: true,
              replies,
              ...(stored ? { stored } : {}),
              confirmed,
              ...(refused ? { refused: { id: refused.id, why: refused.why, ...(refused.entry ? { now: forAgent(refused.entry) } : {}) } } : {}),
              notes,
              ...(isNew ? { isNew: true } : {}),
            },
          };
        },
      },
      {
        method: 'GET', path: '/api/messages/replies', ...forAgents,
        handle: async (about) => {
          const agent = callerOf(about);
          const replies = book.repliesFor(agent.id);
          if (book.told(agent.id, replies)) agents?.tell();
          const messages = book.listForAgent(agent.id).slice(0, MAX.listed).map(forAgent);
          return { body: { replies, messages } };
        },
      },
      {
        method: 'GET', path: '/api/messages/start', ...forAgents,
        handle: async (about) => {
          const agent = callerOf(about);
          const replies = book.repliesFor(agent.id);
          if (!replies.length) return { body: { lines: [] } };
          book.told(agent.id, replies);
          const head = replies.length === 1
            ? 'Counterphase: 1 answer waiting for you (call get_replies and confirm):'
            : `Counterphase: ${replies.length} answers waiting for you (call get_replies and confirm):`;
          const lines = [head, ...replies.slice(0, 5).map(({ n, id, title, answer }) => `- #${n} (${id}) ${title}: ${answer}`)];
          if (replies.length > 5) lines.push(`- … and ${replies.length - 5} more waiting answers.`);
          return { body: { lines } };
        },
      },
      post('answer', (body) => {
        const { id, answer, revision, ...extra } = body;
        if (Object.keys(extra).length) throw invalid('That request is not valid.');
        const result = book.answer(id, answer, revision);
        notifications.handle({ id: `message:${id}`, kind: 'question', state: 'answered' });
        if (result.message) {
          const msg = result.message;
          store.events?.emit?.('agent-mcp-message', {
            agentId: msg.agent || msg.formerAgent || '',
            agentName: msg.agentName || '',
            at: msg.changedAt || now(),
            id: msg.id,
            ref: msg.ref,
            kind: msg.kind,
            priority: msg.priority,
            title: msg.title,
            ...(msg.text ? { text: msg.text } : {}),
            ...(msg.project ? { project: msg.project } : {}),
            state: msg.state,
          });
        }
        agents?.tell();
        return { undo: result.undo };
      }),
      post('seen', ({ id }) => {
        const { message } = book.markSeen(id);
        notifications.handle({ id: `message:${id}`, kind: message.kind, state: 'dismissed' });
        agents?.tell();
        return {};
      }),
      {
        method: 'GET', path: '/api/messages/notifications', door: 'person',
        handle: async () => ({ body: { seq: notifications.seq(), handled: notifications.handled() } }),
      },
      post('notifications/handle', (body) => {
        const list = Array.isArray(body?.updates) ? body.updates : [body];
        const { changed, seq } = notifications.handle(list);
        if (changed) agents?.tell();
        return { seq, handled: notifications.handled() };
      }),
      post('remove', ({ id }) => {
        const existing = book.find(id);
        const result = book.remove(id);
        store.scrubDeleted();
        if (existing) {
          notifications.handle({ id: `message:${id}`, kind: existing.kind, state: 'dismissed' });
          store.events?.emit?.('agent-mcp-message', {
            agentId: existing.agent || existing.formerAgent || '',
            agentName: existing.agentName || '',
            at: now(),
            id: existing.id,
            ref: existing.ref,
            kind: existing.kind,
            priority: existing.priority,
            title: existing.title,
            ...(existing.project ? { project: existing.project } : {}),
            state: 'removed',
          });
        }
        agents?.tell();
        return result;
      }),
      post('undo', ({ id }) => {
        book.undo(id);
        return {};
      }),
      post('drop', ({ agent }) => ({ undo: book.removeFormer(String(agent ?? '')) })),
      post('settings', updateSettings),
    ],
    status(door) {
      if (door?.name !== 'person') return {};
      book.stopWaiting();
      const muted = mutedIds();
      const visible = book.list()
        .filter((m) => m.state !== 'expired' && !muted.has(m.agent || m.formerAgent))
        .map(viewForPerson)
        .sort((a, b) => b.createdAt - a.createdAt);
      const counts = Object.fromEntries(book.agents()
        .filter((id) => !muted.has(id)).map((id) => [id, book.countOf(id)]).filter(([, count]) => count));
      const { progressItems, needsYouCount } = buildAgentMessageItems(visible, now());
      return {
        list: visible, counts, noUrgent: settings.noUrgent, notices: settings.notices,
        notifications: { seq: notifications.seq(), handled: notifications.handled() },
        progressItems, needsYouCount,
      };
    },
    needs({ door, at }) {
      if (door.name !== 'person') return [];
      const muted = mutedIds();
      const visible = book.list().filter((m) => !muted.has(m.agent || m.formerAgent)).map(viewForPerson);
      return buildAgentMessageItems(visible, at).needsYouItems;
    },
    async stop() {
      clearInterval(timer);
      stopListening?.();
      store.events?.off?.('agent-goal-notice', onGoalNotice);
    },
  };
}
