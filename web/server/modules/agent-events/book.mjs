/**
 * In-memory + SQLite-backed store for agent lifecycle events, grouped projects/worktrees,
 * MCP-only agent updates/questions, and per-source contact diagnostics.
 *
 * Invariants:
 * - Deduplicates by (source, sessionId, turnId, event).
 * - Monotonic: a late, older event never overwrites newer session, worktree, project or source state.
 * - Groups worktrees of one repository into one project (by git common dir), keeping folder and branch.
 * - Agent-written updates and questions are recorded ONLY from MCP tools (update_work / send_message),
 *   never from hook event payloads.
 * - Bounded retention (no long histories).
 */
import { EVENT_SOURCES } from './read.mjs';

const DAY_MS = 86_400_000;
const SEEN_TTL_MS = 7 * DAY_MS;
const MAX_SEEN = 2000;
const MAX_SESSIONS = 200;
const MAX_PROJECTS = 100;
const MAX_WORKTREES_PER_PROJECT = 40;
const MAX_MCP_UPDATES = 100;
const MAX_MCP_QUESTIONS = 100;

const SOURCES_ROW = 'sources';
const SEEN_ROW = 'seen';
const MCP_UPDATES_ROW = 'mcp:updates';
const MCP_QUESTIONS_ROW = 'mcp:questions';
const PROJECT_PREFIX = 'project:';
const SESSION_PREFIX = 'session:';

const EVENT_RANK = Object.freeze({
  session_start: 1,
  turn_start: 2,
  notification: 3,
  permission_request: 3,
  subagent_stop: 4,
  turn_end: 5,
  stop: 5,
  session_end: 6,
});

const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const normName = (value) => (typeof value === 'string' ? value.trim().toLowerCase() : '');

export function dedupeKeyOf({ source, sessionId, turnId = '', event }) {
  return `${source}\0${sessionId}\0${turnId}\0${event}`;
}

export function sessionKeyOf(source, sessionId) {
  return `${source}:${sessionId}`;
}

export function mapProgramToSource(program) {
  if (typeof program !== 'string' || !program.trim()) return null;
  if (/\bt3\b/i.test(program)) return 't3';
  if (/\bclaude\b/i.test(program)) return 'claude';
  if (/\bcodex\b/i.test(program)) return 'codex';
  return null;
}

function isNewerOrEqual(incomingAt, incomingEvent, existingAt, existingEvent) {
  if (!Number.isFinite(existingAt) || existingAt <= 0) return true;
  if (incomingAt > existingAt) return true;
  if (incomingAt < existingAt) return false;
  return (EVENT_RANK[incomingEvent] ?? 0) >= (EVENT_RANK[existingEvent] ?? 0);
}

function emptySources() {
  return Object.fromEntries(EVENT_SOURCES.map((name) => [name, { lastContactAt: 0, lastEventAt: 0, lastEvent: '', eventCount: 0 }]));
}

function normalizeSources(raw) {
  const base = emptySources();
  if (!isRecord(raw)) return base;
  for (const name of EVENT_SOURCES) {
    const entry = raw[name];
    if (!isRecord(entry)) continue;
    base[name] = {
      lastContactAt: Number.isFinite(entry.lastContactAt) ? Math.max(0, Math.floor(entry.lastContactAt)) : 0,
      lastEventAt: Number.isFinite(entry.lastEventAt) ? Math.max(0, Math.floor(entry.lastEventAt)) : 0,
      lastEvent: typeof entry.lastEvent === 'string' ? entry.lastEvent : '',
      eventCount: Number.isInteger(entry.eventCount) && entry.eventCount >= 0 ? entry.eventCount : 0,
    };
  }
  return base;
}

function pruneMapByTime(record, maxEntries, getTime, minTime = 0) {
  const kept = Object.entries(record).filter(([, value]) => isRecord(value) && getTime(value) >= minTime);
  if (kept.length <= maxEntries) return Object.fromEntries(kept);
  kept.sort((a, b) => getTime(b[1]) - getTime(a[1]));
  return Object.fromEntries(kept.slice(0, maxEntries));
}

/**
 * @param {{ store: any, now: () => number, onChange?: () => void }} options
 */
export function openAgentEventsBook({ store, now, onChange = () => {} }) {
  const raw = store.readRecords('agent_events') || {};

  /** @type {Record<string, { lastContactAt: number, lastEventAt: number, lastEvent: string, eventCount: number }>} */
  let sources = normalizeSources(raw[SOURCES_ROW]);
  /** @type {Record<string, { at: number, receivedAt: number }>} */
  let seen = isRecord(raw[SEEN_ROW]) ? { ...raw[SEEN_ROW] } : {};
  /** @type {Record<string, any>} */
  let mcpUpdates = isRecord(raw[MCP_UPDATES_ROW]) ? { ...raw[MCP_UPDATES_ROW] } : {};
  /** @type {Record<string, any>} */
  let mcpQuestions = isRecord(raw[MCP_QUESTIONS_ROW]) ? { ...raw[MCP_QUESTIONS_ROW] } : {};
  /** @type {Record<string, any>} */
  let projects = {};
  /** @type {Record<string, any>} */
  let sessions = {};

  for (const [id, value] of Object.entries(raw)) {
    if (!isRecord(value)) continue;
    if (id.startsWith(PROJECT_PREFIX)) projects[id.slice(PROJECT_PREFIX.length)] = value;
    else if (id.startsWith(SESSION_PREFIX)) sessions[id.slice(SESSION_PREFIX.length)] = value;
  }

  function persist() {
    const at = now();
    seen = pruneMapByTime(seen, MAX_SEEN, (entry) => entry.receivedAt || entry.at || 0, at - SEEN_TTL_MS);
    sessions = pruneMapByTime(sessions, MAX_SESSIONS, (entry) => entry.lastEventAt || 0);
    projects = pruneMapByTime(projects, MAX_PROJECTS, (entry) => entry.lastEventAt || 0);
    mcpUpdates = pruneMapByTime(mcpUpdates, MAX_MCP_UPDATES, (entry) => entry.at || 0);
    mcpQuestions = pruneMapByTime(mcpQuestions, MAX_MCP_QUESTIONS, (entry) => entry.at || 0);

    /** @type {Record<string, any>} */
    const rows = {
      [SOURCES_ROW]: sources,
      [SEEN_ROW]: seen,
      [MCP_UPDATES_ROW]: mcpUpdates,
      [MCP_QUESTIONS_ROW]: mcpQuestions,
    };
    for (const [id, proj] of Object.entries(projects)) rows[`${PROJECT_PREFIX}${id}`] = proj;
    for (const [id, sess] of Object.entries(sessions)) rows[`${SESSION_PREFIX}${id}`] = sess;
    store.saveRecords({ agent_events: rows });
    onChange();
  }

  function attachMcpToProject(project) {
    const key = normName(project.name);
    if (!key) return project;
    let latestUpdate = project.latestUpdate || null;
    for (const update of Object.values(mcpUpdates)) {
      if (normName(update.projectName) !== key) continue;
      if (!latestUpdate || (update.at || 0) >= (latestUpdate.at || 0)) {
        latestUpdate = update;
      }
    }
    const openQuestions = Object.values(mcpQuestions)
      .filter((q) => normName(q.projectName) === key && (q.state === 'new' || q.state === 'seen'))
      .sort((a, b) => (b.at || 0) - (a.at || 0));
    return {
      ...project,
      ...(latestUpdate ? { latestUpdate } : {}),
      ...(openQuestions.length ? { openQuestions } : {}),
    };
  }

  function bumpSourceContact(source, receivedAt, eventAt = 0, eventType = '', countDelta = 0) {
    if (!EVENT_SOURCES.includes(source)) return;
    const prev = sources[source] || { lastContactAt: 0, lastEventAt: 0, lastEvent: '', eventCount: 0 };
    const next = {
      lastContactAt: Math.max(prev.lastContactAt, receivedAt),
      lastEventAt: prev.lastEventAt,
      lastEvent: prev.lastEvent,
      eventCount: prev.eventCount + countDelta,
    };
    if (eventAt > 0 && eventType && isNewerOrEqual(eventAt, eventType, prev.lastEventAt, prev.lastEvent)) {
      next.lastEventAt = eventAt;
      next.lastEvent = eventType;
    }
    sources = { ...sources, [source]: next };
  }

  /**
   * Records one validated hook event with its resolved workspace.
   * Never stores any update or question text from hook payloads.
   */
  function recordEvent(event, workspace) {
    const receivedAt = Math.floor(now());
    const key = dedupeKeyOf(event);
    const sKey = sessionKeyOf(event.source, event.sessionId);

    if (Object.hasOwn(seen, key)) {
      bumpSourceContact(event.source, receivedAt, 0, '', 0);
      persist();
      return {
        accepted: false,
        duplicate: true,
        projectId: sessions[sKey]?.projectId || workspace.projectId,
        sessionKey: sKey,
      };
    }

    seen = { ...seen, [key]: { at: event.at, receivedAt } };

    const prevSession = sessions[sKey] || null;
    const isSessionStale = Boolean(
      prevSession && !isNewerOrEqual(event.at, event.event, prevSession.lastEventAt, prevSession.lastEvent),
    );

    if (isSessionStale) {
      // Late older event for an already-newer session: record earliest startedAt only, never overwrite newer fields.
      const nextSession = {
        ...prevSession,
        startedAt: Math.min(prevSession.startedAt || event.at, event.at),
        lastReceivedAt: Math.max(prevSession.lastReceivedAt || 0, receivedAt),
      };
      sessions = { ...sessions, [sKey]: nextSession };
      // Ensure worktree is registered if missing without regressing project's newer state.
      upsertProject(event, workspace, /* allowProjectAdvance */ false);
      bumpSourceContact(event.source, receivedAt, event.at, event.event, 1);
      persist();
      return {
        accepted: false,
        stale: true,
        projectId: prevSession.projectId,
        sessionKey: sKey,
      };
    }

    const nextSession = {
      id: sKey,
      source: event.source,
      sessionId: event.sessionId,
      projectId: workspace.projectId,
      projectRoot: workspace.projectRoot,
      folder: workspace.folder,
      branch: workspace.branch || prevSession?.branch || '',
      lastTurnId: event.turnId,
      lastEvent: event.event,
      lastEventAt: event.at,
      lastReceivedAt: Math.max(prevSession?.lastReceivedAt || 0, receivedAt),
      startedAt: prevSession ? Math.min(prevSession.startedAt || event.at, event.at) : event.at,
      ...(event.notificationType ? { notificationType: event.notificationType } : {}),
    };
    sessions = { ...sessions, [sKey]: nextSession };

    const projectAdvanced = upsertProject(event, workspace, /* allowProjectAdvance */ true);
    bumpSourceContact(event.source, receivedAt, event.at, event.event, 1);
    persist();

    return {
      accepted: true,
      ...(projectAdvanced ? {} : { projectStale: true }),
      projectId: workspace.projectId,
      sessionKey: sKey,
    };
  }

  function upsertProject(event, workspace, allowProjectAdvance) {
    const prevProj = projects[workspace.projectId] || null;
    const prevWorktrees = isRecord(prevProj?.worktrees) ? prevProj.worktrees : {};
    const prevWt = prevWorktrees[workspace.folder] || null;

    let nextWt;
    if (!prevWt) {
      nextWt = {
        folder: workspace.folder,
        branch: workspace.branch,
        lastEvent: event.event,
        lastEventAt: event.at,
        lastSource: event.source,
        lastSessionId: event.sessionId,
      };
    } else if (isNewerOrEqual(event.at, event.event, prevWt.lastEventAt, prevWt.lastEvent)) {
      nextWt = {
        folder: workspace.folder,
        branch: workspace.branch || prevWt.branch || '',
        lastEvent: event.event,
        lastEventAt: event.at,
        lastSource: event.source,
        lastSessionId: event.sessionId,
      };
    } else {
      nextWt = prevWt;
    }

    const nextWorktrees = pruneMapByTime(
      { ...prevWorktrees, [workspace.folder]: nextWt },
      MAX_WORKTREES_PER_PROJECT,
      (wt) => wt.lastEventAt || 0,
    );

    const canAdvance = allowProjectAdvance
      && (!prevProj || isNewerOrEqual(event.at, event.event, prevProj.lastEventAt, prevProj.lastEvent));

    const nextProj = prevProj
      ? {
          ...prevProj,
          worktrees: nextWorktrees,
          ...(canAdvance
            ? {
                lastEvent: event.event,
                lastEventAt: event.at,
                lastSource: event.source,
                lastSessionId: event.sessionId,
              }
            : {}),
        }
      : {
          id: workspace.projectId,
          root: workspace.projectRoot,
          name: workspace.projectName,
          ...(workspace.gitCommonDir ? { gitCommonDir: workspace.gitCommonDir } : {}),
          worktrees: nextWorktrees,
          lastEvent: event.event,
          lastEventAt: event.at,
          lastSource: event.source,
          lastSessionId: event.sessionId,
        };

    projects = { ...projects, [workspace.projectId]: nextProj };
    return canAdvance;
  }

  /**
   * Records agent-written progress updates originating from the MCP `update_work` tool ONLY.
   * Never overwrites newer updates.
   */
  function recordMcpUpdate(payload) {
    if (!isRecord(payload) || !Array.isArray(payload.entries) || !payload.entries.length) return;
    const receivedAt = Math.floor(now());
    const source = mapProgramToSource(payload.program || payload.agentName || '');
    let changed = false;

    for (const entry of payload.entries) {
      if (!isRecord(entry) || typeof entry.ref !== 'string' || !entry.ref) continue;
      const updateText = entry.latestUpdate || entry.now || '';
      const doneLooksLike = entry.doneLooksLike || '';
      const needs = entry.needs || '';
      if (!updateText && !doneLooksLike && !needs) continue;

      const projectName = entry.kind === 'project' ? (entry.title || '') : (entry.project || '');
      const key = `${payload.agentId || 'agent'}:${entry.kind || 'entry'}:${entry.ref}`;
      const at = Number.isFinite(entry.at) ? Math.floor(entry.at) : receivedAt;
      const prev = mcpUpdates[key];
      if (prev && at < (prev.at || 0)) continue;

      mcpUpdates = {
        ...mcpUpdates,
        [key]: {
          via: 'mcp',
          tool: 'update_work',
          agentId: String(payload.agentId || ''),
          agentName: String(payload.agentName || ''),
          kind: String(entry.kind || ''),
          ref: entry.ref,
          title: String(entry.title || ''),
          ...(projectName ? { projectName } : {}),
          ...(entry.state ? { state: entry.state } : {}),
          ...(updateText ? { latestUpdate: updateText } : {}),
          ...(doneLooksLike ? { doneLooksLike } : {}),
          ...(entry.next ? { next: entry.next } : {}),
          ...(needs ? { needs } : {}),
          at,
        },
      };
      changed = true;
    }

    if (source) {
      bumpSourceContact(source, receivedAt, 0, '', 0);
      changed = true;
    }

    if (changed) persist();
  }

  /**
   * Records agent-written questions or results originating from the MCP `send_message` tool ONLY.
   * Never overwrites newer records.
   */
  function recordMcpMessage(payload) {
    if (!isRecord(payload) || typeof payload.ref !== 'string' || !payload.ref) return;
    const receivedAt = Math.floor(now());
    const source = mapProgramToSource(payload.program || payload.agentName || '');
    const at = Number.isFinite(payload.at) ? Math.floor(payload.at) : receivedAt;
    const key = `${payload.agentId || 'agent'}:${payload.ref}`;
    let changed = false;

    if (payload.kind === 'question') {
      const prev = mcpQuestions[key];
      if (!prev || at >= (prev.at || 0)) {
        mcpQuestions = {
          ...mcpQuestions,
          [key]: {
            via: 'mcp',
            tool: 'send_message',
            id: String(payload.id || ''),
            ref: payload.ref,
            agentId: String(payload.agentId || ''),
            agentName: String(payload.agentName || ''),
            title: String(payload.title || ''),
            ...(payload.text ? { text: String(payload.text) } : {}),
            ...(payload.project ? { projectName: String(payload.project) } : {}),
            state: String(payload.state || 'new'),
            at,
          },
        };
        changed = true;
      }
    } else if (payload.kind === 'result' || payload.kind === 'alert') {
      const updateKey = `${payload.agentId || 'agent'}:message:${payload.ref}`;
      const prev = mcpUpdates[updateKey];
      if (!prev || at >= (prev.at || 0)) {
        mcpUpdates = {
          ...mcpUpdates,
          [updateKey]: {
            via: 'mcp',
            tool: 'send_message',
            agentId: String(payload.agentId || ''),
            agentName: String(payload.agentName || ''),
            kind: payload.kind,
            ref: payload.ref,
            title: String(payload.title || ''),
            ...(payload.project ? { projectName: String(payload.project) } : {}),
            latestUpdate: String(payload.text || payload.title || ''),
            at,
          },
        };
        changed = true;
      }
    }

    if (source) {
      bumpSourceContact(source, receivedAt, 0, '', 0);
      changed = true;
    }

    if (changed) persist();
  }

  /** Person-only structured data snapshot (never returned to agents). */
  function snapshot() {
    const projectList = Object.values(projects)
      .sort((a, b) => (b.lastEventAt || 0) - (a.lastEventAt || 0))
      .map((proj) => {
        const withMcp = attachMcpToProject(proj);
        return {
          ...withMcp,
          worktrees: Object.values(proj.worktrees || {}).sort((a, b) => (b.lastEventAt || 0) - (a.lastEventAt || 0)),
        };
      });
    const sessionList = Object.values(sessions).sort((a, b) => (b.lastEventAt || 0) - (a.lastEventAt || 0));
    const updatesList = Object.values(mcpUpdates).sort((a, b) => (b.at || 0) - (a.at || 0));
    const questionsList = Object.values(mcpQuestions).sort((a, b) => (b.at || 0) - (a.at || 0));
    return {
      diagnostics: {
        sources: Object.fromEntries(EVENT_SOURCES.map((name) => [name, { ...sources[name] }])),
      },
      projects: projectList,
      sessions: sessionList,
      mcp: {
        updates: updatesList,
        questions: questionsList,
      },
    };
  }

  return {
    recordEvent,
    recordMcpUpdate,
    recordMcpMessage,
    snapshot,
  };
}
