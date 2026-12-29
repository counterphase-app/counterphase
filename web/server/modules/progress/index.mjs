/**
 * Agent progress module: reads one STATUS.md per chosen project folder, live.
 * - Off until chosen in Modules.
 * - Projects are private until the person opens them to the agent.
 * - Only writes a marked STATUS.md rule block to CLAUDE.md / AGENTS.md when the person explicitly clicks to add or remove it.
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { EVENTS } from '../../contract.mjs';
import { CounterphaseError } from '../../errors.mjs';
import {
  agentMessageOnEdit,
  agentMessageOnNotTheGoal,
  DONE_LOOKS_LIKE_LABEL,
  DONE_LOOKS_LIKE_MAX_CHARS,
  DONE_LOOKS_LIKE_MAX_LINES,
  GOAL_NOTE_MAX_CHARS,
} from '../../../src/shared/doneLooksLike.js';
import { canRevealLocalFolder, revealLocalFolder } from '../journal/files.mjs';
import { AGENT_PROMPT } from './format.mjs';
import { findProjectFolders } from './find-folders.mjs';
import { resolveFolder } from './reader.mjs';
import { addStatusRule, removeStatusRule } from './rules-file.mjs';
import { folderKey } from '../sessions/project-index.mjs';
import { createProgressWatcher } from './watcher.mjs';

const MAX_FOLDERS = 50;
const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const invalid = (message) => new CounterphaseError(message, 'invalid_request');
// eslint-disable-next-line no-control-regex
const UNSAFE_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069\p{Cf}\p{Cs}\p{Co}\p{Default_Ignorable_Code_Point}\p{Noncharacter_Code_Point}]/gu;

function readDoneLooksLikeInput(value) {
  if (typeof value !== 'string') throw invalid(`“${DONE_LOOKS_LIKE_LABEL}” must be text.`);
  const lines = value
    .replace(/\r\n?/g, '\n')
    .replace(UNSAFE_CHARS, '')
    .split('\n')
    .map((one) => one.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  if (!lines.length) return '';
  if (lines.length > DONE_LOOKS_LIKE_MAX_LINES) throw invalid(`Keep “${DONE_LOOKS_LIKE_LABEL}” to 1 to ${DONE_LOOKS_LIKE_MAX_LINES} short lines.`);
  const joined = lines.join('\n');
  if (joined.length > DONE_LOOKS_LIKE_MAX_CHARS) throw invalid(`“${DONE_LOOKS_LIKE_LABEL}” can be up to ${DONE_LOOKS_LIKE_MAX_CHARS} characters.`);
  return joined;
}

function readGoalNote(value) {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string') throw invalid('Note must be text.');
  const text = value.replace(/\r\n?/g, '\n').replace(UNSAFE_CHARS, '').replace(/\s+/g, ' ').trim();
  if (text.length > GOAL_NOTE_MAX_CHARS) throw invalid(`Note can have at most ${GOAL_NOTE_MAX_CHARS} characters.`);
  return text;
}

/** @param {{ pollMs?: number, activityPollMs?: number, activityStaleMs?: number, waitTimeoutMs?: number, projectsHome?: string, revealFolder?: (folder: string) => Promise<void>, canRevealFolder?: () => boolean }} [options] @returns {import('../../contract.mjs').ServerModule} */
export function createProgressModule({ pollMs, activityPollMs, activityStaleMs, waitTimeoutMs, projectsHome, revealFolder, canRevealFolder } = {}) {
  return { id: 'progress', start: (ctx) => startProgress(ctx, { pollMs, activityPollMs, activityStaleMs, waitTimeoutMs, projectsHome, revealFolder, canRevealFolder }) };
}

export default createProgressModule();

/** @param {(cwd: string) => Promise<string | undefined>} followedFolder @returns {import('../../contract.mjs').Route} */
function checkFolderRoute(followedFolder) {
  return {
    method: 'GET',
    path: '/api/progress/check-folder',
    door: 'none',
    asksPerson: true,
    async handle({ query, by, agent }) {
      if (by === 'agent' && !agent) {
        throw new CounterphaseError('The person must approve you first, in Counterphase.', 'conflict');
      }
      const projectFolder = await followedFolder(query.get('cwd') || '');
      return { body: { ok: true, followed: Boolean(projectFolder), ...(projectFolder ? { projectFolder } : {}) } };
    },
  };
}

/** @type {import('../../contract.mjs').ServerModule} */
export const archivedProgress = {
  id: 'progress',
  async start() {
    return { routes: [checkFolderRoute(async () => undefined)] };
  },
};

function normalizeGoalState(raw, folderIds) {
  if (!isRecord(raw)) return {};
  const allowed = new Set(folderIds);
  const out = {};
  for (const [id, entry] of Object.entries(raw)) {
    if (!allowed.has(id) || !isRecord(entry)) continue;
    const item = {};
    if (entry.cleared === true) {
      item.cleared = true;
    } else if (typeof entry.doneLooksLike === 'string' && entry.doneLooksLike.trim()) {
      item.doneLooksLike = entry.doneLooksLike.slice(0, DONE_LOOKS_LIKE_MAX_CHARS);
      if (Number.isFinite(entry.doneLooksLikeAt)) item.doneLooksLikeAt = entry.doneLooksLikeAt;
      if (typeof entry.previous === 'string') item.previous = entry.previous.slice(0, DONE_LOOKS_LIKE_MAX_CHARS);
    }
    if (isRecord(entry.goalFlag) && Number.isFinite(entry.goalFlag.at)) {
      item.goalFlag = {
        at: entry.goalFlag.at,
        ...(typeof entry.goalFlag.note === 'string' && entry.goalFlag.note ? { note: entry.goalFlag.note.slice(0, GOAL_NOTE_MAX_CHARS) } : {}),
      };
    }
    if (typeof entry.baseText === 'string') item.baseText = entry.baseText.slice(0, DONE_LOOKS_LIKE_MAX_CHARS);
    if (Object.keys(item).length) out[id] = item;
  }
  return out;
}

function formatAgo(time, nowMs) {
  if (!time) return 'a while ago';
  const minutes = Math.max(0, Math.round((nowMs - time) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'} ago`;
  if (minutes < 1440) {
    const hours = Math.round(minutes / 60);
    return `${hours} ${hours === 1 ? 'hour' : 'hours'} ago`;
  }
  const days = Math.round(minutes / 1440);
  return days === 1 ? 'yesterday' : `${days} days ago`;
}

/** Verbatim Comms copy (words-projects-status-2026-12-15.md item g). */
export function staleAgentMessage(folder, updatedMs, nowMs) {
  return `STATUS.md in ${folder} was last updated ${formatAgo(updatedMs, nowMs)} and may be out of date. Check the project and update STATUS.md, including “${DONE_LOOKS_LIKE_LABEL}” if the goal changed.`;
}

function normalizeStaleNotified(raw, folderIds) {
  if (!isRecord(raw)) return {};
  const allowed = new Set(folderIds);
  const out = {};
  for (const [id, at] of Object.entries(raw)) {
    if (allowed.has(id) && Number.isFinite(at) && at > 0) out[id] = at;
  }
  return out;
}

function normalizeSettings(raw) {
  const folders = Array.isArray(raw?.folders)
    ? raw.folders
      .filter((one) => one && typeof one.id === 'string' && typeof one.folder === 'string' && path.isAbsolute(one.folder))
      .slice(0, MAX_FOLDERS)
      .map(({ id, folder }) => ({ id, folder }))
    : [];
  const ids = folders.map(({ id }) => id);
  const goalState = normalizeGoalState(raw?.goalState, ids);
  const staleNotified = normalizeStaleNotified(raw?.staleNotified, ids);
  return { folders, shareWithAgent: raw?.shareWithAgent === true, goalState, staleNotified };
}

/** Merges any person edit/flag for a folder project without ever writing to STATUS.md. */
function withGoalState(project, state) {
  if (!state) return project;
  const fileText = project.doneLooksLike || '';
  // If STATUS.md moved on after the person's edit or flag, show the file's new text.
  if (typeof state.baseText === 'string' && fileText && fileText !== state.baseText) {
    return project;
  }
  const next = { ...project };
  if (state.cleared) {
    next.doneLooksLike = '';
    delete next.doneLooksLikeChange;
  } else if (state.doneLooksLike) {
    next.doneLooksLike = state.doneLooksLike;
    next.doneLooksLikeChange = {
      by: 'person',
      ...(state.previous ? { previous: state.previous } : {}),
      at: state.doneLooksLikeAt || project.updated || Date.now(),
    };
  }
  if (state.goalFlag) next.goalFlag = state.goalFlag;
  return next;
}

/** Strips internal flags, rules metadata and local filesystem paths for agent/external views. */
function publicProject(project, includeFolder, goalState) {
  const merged = withGoalState(project, goalState?.[project.id]);
  const { hasGood: _hasGood, folder, rules, lastActivityAt, ...rest } = merged;
  return includeFolder ? { ...rest, folder, folderKey: folderKey(folder), ...(rules ? { rules } : {}), ...(lastActivityAt ? { lastActivityAt } : {}) } : rest;
}

/** @param {import('../../contract.mjs').ModuleContext} ctx */
async function startProgress(ctx, { pollMs, activityPollMs, activityStaleMs, waitTimeoutMs, projectsHome, revealFolder, canRevealFolder }) {
  const { store, now, settings, agents } = ctx;
  const doReveal = revealFolder || revealLocalFolder;
  const canReveal = typeof canRevealFolder === 'function' ? canRevealFolder() : canRevealLocalFolder();
  let saved = normalizeSettings(await settings.read());

  const isOn = () => store.choices.isOn('progress');

  async function save() {
    await settings.write(saved);
  }

  /** Sends at most one agent message per stale period (keyed by STATUS.md's updated timestamp). */
  function checkStaleNotices() {
    if (!isOn()) return;
    const projects = watcher.list(saved.folders);
    const hasConnectedAgent = Boolean(agents?.list().some(({ state, isMuted }) => state === 'approved' && !isMuted));
    let dirty = false;
    const nextNotified = { ...(saved.staleNotified || {}) };
    const at = now();

    for (const project of projects) {
      if (!project.hasGood || !project.updated) continue;
      if (!project.statusOutOfDate) {
        if (nextNotified[project.id] !== undefined) {
          delete nextNotified[project.id];
          dirty = true;
        }
        continue;
      }
      if (nextNotified[project.id] === project.updated) continue;
      if (!hasConnectedAgent) continue;
      nextNotified[project.id] = project.updated;
      dirty = true;
      store.events?.emit?.('agent-goal-notice', {
        owner: project.owner || '',
        ref: `stale:${project.id}`,
        title: project.title,
        project: project.title,
        message: staleAgentMessage(project.folder, project.updated, at),
      });
    }

    if (dirty) {
      saved = { ...saved, staleNotified: nextNotified };
      void save().catch(() => {});
    }
  }

  const watcher = createProgressWatcher({
    now,
    pollMs,
    activityPollMs,
    activityStaleMs,
    waitTimeoutMs,
    onChange: () => {
      checkStaleNotices();
      store.touch();
    },
  });

  await watcher.sync(saved.folders, isOn());
  checkStaleNotices();

  const onChoicesChanged = () => {
    void watcher.sync(saved.folders, isOn()).then(() => checkStaleNotices());
  };
  const progressBridge = {
    listProjects: () => (isOn() ? watcher.list(saved.folders) : []),
  };
  const onBriefMissedReady = () => {
    store.events?.emit?.('progress-changed', progressBridge);
  };
  store.events.on(EVENTS.choicesChanged, onChoicesChanged);
  store.events?.on?.('brief-missed-ready', onBriefMissedReady);
  store.events?.emit?.('progress-changed', progressBridge);

  function snapshotFor(door) {
    const on = isOn();
    const isPerson = door.name === 'person';
    if (!isPerson) {
      if (!on || !saved.shareWithAgent) return null;
      const projects = watcher.list(saved.folders).map((p) => publicProject(p, false, saved.goalState));
      return { on: true, shared: true, projects, checkedAt: watcher.checkedAt };
    }
    const projects = on ? watcher.list(saved.folders).map((p) => publicProject(p, true, saved.goalState)) : [];
    const needsCount = projects.reduce((sum, p) => sum + (p.needs?.length || 0), 0);
    return {
      on,
      folders: saved.folders,
      shareWithAgent: saved.shareWithAgent,
      projects,
      checkedAt: watcher.checkedAt,
      needsCount,
      seq: watcher.seq,
      prompt: AGENT_PROMPT,
      canRevealFolder: canReveal,
    };
  }

  return {
    routes: [
      {
        method: 'GET',
        path: '/api/progress/list',
        door: 'caller',
        async handle({ door }) {
          const snap = snapshotFor(door);
          if (!snap) return { body: { ok: true, on: isOn(), shared: false, projects: [], checkedAt: 0 } };
          return { body: { ok: true, ...snap } };
        },
      },
      {
        method: 'GET',
        path: '/api/progress/wait',
        door: 'none',
        async handle({ query }) {
          const after = Number(query.get('after') ?? 0);
          const seq = await watcher.wait(after);
          return { body: { ok: true, seq } };
        },
      },
      {
        method: 'POST',
        path: '/api/progress/add',
        door: 'person',
        async handle({ body }) {
          if (!isRecord(body)) throw invalid('Expected a JSON object.');
          if (saved.folders.length >= MAX_FOLDERS) throw invalid(`You can follow up to ${MAX_FOLDERS} project folders.`);
          const resolved = await resolveFolder(body.folder);
          if (!resolved.ok) throw invalid(resolved.message);
          if (saved.folders.some((one) => one.folder === resolved.realFolder)) {
            throw invalid('That folder is already in Projects.');
          }
          const id = `proj-${crypto.randomBytes(6).toString('hex')}`;
          saved = { ...saved, folders: [...saved.folders, { id, folder: resolved.realFolder }] };
          await save();
          await watcher.sync(saved.folders, isOn());
          store.touch();
          return { body: { ok: true, id, ...snapshotFor(ctx.doors.person) } };
        },
      },
      {
        method: 'POST',
        path: '/api/progress/remove',
        door: 'person',
        async handle({ body }) {
          if (!isRecord(body) || typeof body.id !== 'string' || !body.id) throw invalid('Name the project folder to remove.');
          const next = saved.folders.filter((one) => one.id !== body.id);
          if (next.length === saved.folders.length) throw new CounterphaseError('That project folder is no longer listed.', 'not_found');
          const { [body.id]: _dropped, ...nextGoalState } = saved.goalState || {};
          const { [body.id]: _droppedStale, ...nextStaleNotified } = saved.staleNotified || {};
          saved = { ...saved, folders: next, goalState: nextGoalState, staleNotified: nextStaleNotified };
          await save();
          await watcher.sync(saved.folders, isOn());
          store.touch();
          return { body: { ok: true, ...snapshotFor(ctx.doors.person) } };
        },
      },
      {
        method: 'POST',
        path: '/api/progress/done-looks-like',
        door: 'person',
        async handle({ body }) {
          if (!isRecord(body) || typeof body.id !== 'string' || !body.id) throw invalid('Name the project to update.');
          const project = watcher.list(saved.folders).find((one) => one.id === body.id);
          if (!project) throw new CounterphaseError('That project folder is no longer listed.', 'not_found');
          const text = readDoneLooksLikeInput(body.doneLooksLike);
          const at = now();
          if (!text) {
            const nextGoalState = { ...(saved.goalState || {}) };
            if (project.doneLooksLike) {
              nextGoalState[body.id] = { cleared: true, baseText: project.doneLooksLike };
            } else {
              delete nextGoalState[body.id];
            }
            saved = { ...saved, goalState: nextGoalState };
            await save();
            store.touch();
            return { body: { ok: true, ...snapshotFor(ctx.doors.person) } };
          }
          const current = withGoalState(project, saved.goalState?.[body.id]);
          const prev = current.doneLooksLike || '';
          saved = {
            ...saved,
            goalState: {
              ...(saved.goalState || {}),
              [body.id]: {
                doneLooksLike: text,
                doneLooksLikeAt: at,
                ...(prev && prev !== text ? { previous: prev } : {}),
                baseText: project.doneLooksLike || '',
              },
            },
          };
          await save();
          store.events?.emit?.('agent-goal-notice', {
            owner: project.owner || '',
            ref: `project:${body.id}`,
            title: project.title,
            project: project.title,
            message: agentMessageOnEdit(text),
          });
          store.touch();
          return { body: { ok: true, ...snapshotFor(ctx.doors.person) } };
        },
      },
      {
        method: 'POST',
        path: '/api/progress/not-the-goal',
        door: 'person',
        async handle({ body }) {
          if (!isRecord(body) || typeof body.id !== 'string' || !body.id) throw invalid('Name the project.');
          const project = watcher.list(saved.folders).find((one) => one.id === body.id);
          if (!project) throw new CounterphaseError('That project folder is no longer listed.', 'not_found');
          const note = readGoalNote(body.note);
          const at = now();
          const existing = saved.goalState?.[body.id] || {};
          saved = {
            ...saved,
            goalState: {
              ...(saved.goalState || {}),
              [body.id]: {
                ...existing,
                goalFlag: { at, ...(note ? { note } : {}) },
                baseText: project.doneLooksLike || '',
              },
            },
          };
          await save();
          store.events?.emit?.('agent-goal-notice', {
            owner: project.owner || '',
            ref: `project:${body.id}`,
            title: project.title,
            project: project.title,
            message: agentMessageOnNotTheGoal(note),
          });
          store.touch();
          return { body: { ok: true, ...snapshotFor(ctx.doors.person) } };
        },
      },
      {
        method: 'POST',
        path: '/api/progress/share',
        door: 'person',
        async handle({ body }) {
          if (!isRecord(body) || typeof body.enabled !== 'boolean') throw invalid('Say whether your agent may read Projects.');
          saved = { ...saved, shareWithAgent: body.enabled };
          await save();
          store.touch();
          return { body: { ok: true, shareWithAgent: saved.shareWithAgent } };
        },
      },
      {
        method: 'GET',
        path: '/api/progress/discover',
        door: 'person',
        async handle() {
          const home = projectsHome || process.env.COUNTERPHASE_PROJECTS_HOME || undefined;
          const found = await findProjectFolders(home);
          const existing = new Set(saved.folders.map((one) => one.folder));
          return { body: { ok: true, folders: found.map((one) => ({ ...one, isAdded: existing.has(one.path) })) } };
        },
      },
      checkFolderRoute(async (cwd) => {
        if (!isOn() || !path.isAbsolute(cwd)) return;
        const realCwd = await fs.realpath(cwd).catch(() => null);
        if (!realCwd) return;
        return saved.folders.find(({ folder }) =>
          realCwd === folder || realCwd.startsWith(folder.endsWith(path.sep) ? folder : folder + path.sep),
        )?.folder;
      }),
      {
        method: 'POST',
        path: '/api/progress/rules',
        door: 'person',
        async handle({ body }) {
          if (!isRecord(body)) throw invalid('Expected a JSON object.');
          const action = body.action === 'remove' ? 'remove' : body.action === 'add' ? 'add' : '';
          if (!action) throw invalid('Choose whether to add or remove the STATUS.md rule.');
          const file = body.file === undefined ? 'auto' : String(body.file);
          const rawIds = Array.isArray(body.ids) ? body.ids : typeof body.id === 'string' && body.id ? [body.id] : [];
          const ids = [...new Set(rawIds.filter((x) => typeof x === 'string' && x))];
          if (!ids.length) throw invalid('Name the project folder to update.');
          const targets = ids.map((id) => saved.folders.find((one) => one.id === id)).filter(Boolean);
          if (!targets.length) throw new CounterphaseError('That project folder is no longer listed.', 'not_found');

          const updatedFiles = new Set();
          const removedFiles = new Set();
          let changed = false;
          let alreadyPresent = false;
          for (const target of targets) {
            const resolved = await resolveFolder(target.folder);
            if (!resolved.ok) throw invalid(resolved.message);
            const result = action === 'add'
              ? await addStatusRule(resolved.realFolder, { file })
              : await removeStatusRule(resolved.realFolder, { file });
            if (!result.ok) throw invalid(result.message);
            if (result.changed) changed = true;
            if (result.alreadyPresent) alreadyPresent = true;
            for (const f of result.updatedFiles || []) updatedFiles.add(f);
            for (const f of result.removedFiles || []) removedFiles.add(f);
          }
          await watcher.refreshAll();
          store.touch();
          return {
            body: {
              ok: true,
              changed,
              alreadyPresent: !changed && alreadyPresent,
              updatedFiles: [...updatedFiles],
              removedFiles: [...removedFiles],
              ...snapshotFor(ctx.doors.person),
            },
          };
        },
      },
      {
        method: 'POST',
        path: '/api/progress/open-folder',
        door: 'person',
        async handle({ body }) {
          if (!canReveal) throw new CounterphaseError('Opening folders isn’t supported on this server.', 'conflict');
          if (!isRecord(body) || typeof body.id !== 'string' || !body.id) throw invalid('Name the project folder to show.');
          const entry = saved.folders.find((one) => one.id === body.id);
          if (!entry) throw new CounterphaseError('That project folder is no longer listed.', 'not_found');
          const resolved = await resolveFolder(entry.folder);
          if (!resolved.ok) throw invalid(resolved.message);
          await doReveal(resolved.realFolder);
          return { body: { ok: true, folder: resolved.realFolder } };
        },
      },
      {
        method: 'POST',
        path: '/api/progress/refresh',
        door: 'person',
        async handle() {
          await watcher.refreshAll();
          checkStaleNotices();
          store.touch();
          return { body: { ok: true, ...snapshotFor(ctx.doors.person) } };
        },
      },
    ],
    status(door) {
      return snapshotFor(door) || {};
    },
    async stop() {
      store.events.off(EVENTS.choicesChanged, onChoicesChanged);
      store.events?.off?.('brief-missed-ready', onBriefMissedReady);
      store.events?.emit?.('progress-changed', null);
      await watcher.stop();
    },
  };
}
