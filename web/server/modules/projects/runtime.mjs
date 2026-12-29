/**
 * Runtime adapter · person-only composition of the flat legacy progress/work
 * read models and the version-2 Projects read model.
 *
 * `runtime({ viewer, progress, work, snapshot, sources, nowMs })` is the single
 * callable entry point the live server uses to assemble the person's Projects
 * surface from modules that have already authorised their own output:
 *
 * - `progress` — the person-only status shape from the progress module
 *   (`{ on, shareWithAgent, needsCount, projects }`), already filtered for the
 *   person by that module.
 * - `work` — the person-only status shape from the work module
 *   (`{ isOn, hasTasks, hasAgentTask, tasks, projects }`), already filtered for
 *   the person by that module.
 * - `snapshot` + `sources` — the optional version-2 snapshot and current
 *   authorised source batches (hostId/revision/generation, local scope),
 *   passed verbatim to 3g `sourceView`.
 *
 * The two read models stay in separate buckets: flat legacy data is projected
 * into safe display rows and is never joined to version-2 records. When there
 * is no version-2 snapshot the authoritative goal counts, records and source
 * coverage are reported as explicitly unavailable rather than fabricated.
 *
 * Only a local person (`kind === 'person'`, `personScope === 'local'`, `threadAccess === 'current'`) may read the protected inputs. Any
 * other viewer — an agent, Brief, an unknown viewer, a remote person or a
 * revoked person — is denied before `progress`, `work`, `snapshot` or `sources`
 * is read at all, and receives an empty safe result.
 *
 * This module is synchronous, performs no I/O and never mutates its inputs.
 */

import { showsTaskGoal } from '../../../src/places/work/model.js';
import { sourceView } from './source-view.mjs';

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isObjectLike(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasDangerousOwnKey(object) {
  if (!isObjectLike(object)) return false;
  for (const key of Object.getOwnPropertyNames(object)) {
    if (DANGEROUS_KEYS.has(key)) return true;
  }
  return false;
}

/**
 * Mirrors the local-person gate in 3g `sourceView`. The check reads only the
 * viewer's plain identity fields and never touches the protected inputs, so a
 * revoked or non-local viewer cannot force a read of progress/work/sources.
 */
function localPerson(viewer) {
  if (!isObjectLike(viewer) || hasDangerousOwnKey(viewer)) return false;
  const kind = viewer.kind !== undefined ? viewer.kind : viewer.type;
  if (kind !== 'person') return false;
  if (viewer.personScope !== 'local') return false;
  return viewer.threadAccess === 'current';
}

function stringField(value) {
  return typeof value === 'string' ? value : '';
}

function nullableTime(value) {
  return Number.isFinite(value) ? value : null;
}

function booleanField(value) {
  return value === true;
}

function safeNeeds(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const one of list) {
    if (!isObjectLike(one) || hasDangerousOwnKey(one)) continue;
    if (typeof one.title !== 'string' || one.title.length === 0) continue;
    out.push({
      title: one.title,
      blocks: stringField(one.blocks),
      due: stringField(one.due),
    });
  }
  return out;
}

function safeSteps(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const one of list) {
    if (!isObjectLike(one) || hasDangerousOwnKey(one)) continue;
    if (typeof one.title !== 'string' || one.title.length === 0) continue;
    out.push({
      state: stringField(one.state),
      title: one.title,
      by: stringField(one.by),
      due: stringField(one.due),
    });
  }
  return out;
}

/**
 * Flat STATUS.md projects from the progress module are re-projected into safe
 * display rows. Paths, rule metadata, edit-history text, parser problems and
 * any goal-count or access information are never copied or invented.
 */
function safeProgressProjects(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const project of list) {
    if (!isObjectLike(project) || hasDangerousOwnKey(project)) continue;
    if (typeof project.id !== 'string' || project.id.length === 0) continue;
    out.push({
      id: project.id,
      title: stringField(project.title),
      goal: stringField(project.goal),
      doneLooksLike: stringField(project.doneLooksLike),
      latestUpdate: stringField(project.latestUpdate),
      owner: stringField(project.owner),
      due: stringField(project.due),
      updated: nullableTime(project.updated),
      finished: booleanField(project.finished),
      stale: booleanField(project.stale),
      statusOutOfDate: booleanField(project.statusOutOfDate),
      hasGood: booleanField(project.hasGood),
      needs: safeNeeds(project.needs),
      steps: safeSteps(project.steps),
    });
  }
  return out;
}

function whenOf(entry) {
  const when = isObjectLike(entry.when) ? entry.when : null;
  const out = {};
  if (when && typeof when.span === 'string') out.span = when.span;
  if (when && typeof when.day === 'string') out.day = when.day;
  return Object.keys(out).length ? out : null;
}

function safeWorkTasks(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const entry of list) {
    if (!isObjectLike(entry) || hasDangerousOwnKey(entry)) continue;
    if (typeof entry.id !== 'string' || entry.id.length === 0) continue;
    out.push({
      id: entry.id,
      title: stringField(entry.title),
      state: stringField(entry.state),
      ...(showsTaskGoal(entry) ? {} : { assignee: 'person' }),
      when: whenOf(entry),
      group: stringField(entry.group),
      due: stringField(entry.due),
      project: stringField(entry.project),
      doneLooksLike: stringField(entry.doneLooksLike),
      from: stringField(entry.from),
    });
  }
  return out;
}

function safeWorkProjects(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const entry of list) {
    if (!isObjectLike(entry) || hasDangerousOwnKey(entry)) continue;
    if (typeof entry.id !== 'string' || entry.id.length === 0) continue;
    out.push({
      id: entry.id,
      title: stringField(entry.title),
      state: stringField(entry.state),
      doneLooksLike: stringField(entry.doneLooksLike),
      latestUpdate: stringField(entry.latestUpdate),
      due: stringField(entry.due),
      project: stringField(entry.project),
      from: stringField(entry.from),
    });
  }
  return out;
}

function emptyLegacy() {
  return {
    progress: { on: false, shareWithAgent: false, needsCount: 0, projects: [] },
    work: { isOn: false, hasTasks: false, hasAgentTask: false, tasks: [], projects: [] },
  };
}

function projectProgress(progress) {
  if (!isObjectLike(progress) || hasDangerousOwnKey(progress)) {
    return emptyLegacy().progress;
  }
  return {
    on: booleanField(progress.on),
    shareWithAgent: booleanField(progress.shareWithAgent),
    needsCount: Number.isSafeInteger(progress.needsCount) && progress.needsCount >= 0 ? progress.needsCount : 0,
    projects: safeProgressProjects(progress.projects),
  };
}

function projectWork(work) {
  if (!isObjectLike(work) || hasDangerousOwnKey(work)) {
    return emptyLegacy().work;
  }
  return {
    isOn: booleanField(work.isOn),
    hasTasks: booleanField(work.hasTasks),
    hasAgentTask: booleanField(work.hasAgentTask),
    tasks: safeWorkTasks(work.tasks),
    projects: safeWorkProjects(work.projects),
  };
}

function deniedResult() {
  return {
    person: false,
    legacy: emptyLegacy(),
    projects: null,
    unavailable: { projects: true, goalCounts: true, coverage: true },
  };
}

/** Only for progress and work status already filtered by the person door. */
export function legacyPersonPage(progress, work) {
  return {
    ...deniedResult(),
    person: true,
    legacy: { progress: projectProgress(progress), work: projectWork(work) },
  };
}

/**
 * @param {{
 *   viewer: object,
 *   progress?: object,
 *   work?: object,
 *   snapshot?: object,
 *   sources?: object,
 *   nowMs?: number,
 * }} input
 * @returns {{
 *   person: boolean,
 *   legacy: {
 *     progress: { on: boolean, shareWithAgent: boolean, needsCount: number, projects: object[] },
 *     work: { isOn: boolean, hasTasks: boolean, hasAgentTask: boolean, tasks: object[], projects: object[] },
 *   },
 *   projects: object | null,
 *   unavailable: { projects: boolean, goalCounts: boolean, coverage: boolean },
 * }}
 */
export function runtime(input) {
  const viewer = input?.viewer;
  // Deny any non-local or revoked viewer before touching protected inputs.
  if (!localPerson(viewer)) return deniedResult();
  const { progress, work, snapshot, sources, nowMs } = input;

  const legacy = {
    progress: projectProgress(progress),
    work: projectWork(work),
  };

  // The version-2 read model is assembled only from an explicit snapshot, via
  // 3g sourceView, which performs its own hostId/revision and local-scope
  // checks against the current sources. Flat legacy data is never fed into it.
  const hasSnapshot = isObjectLike(snapshot) && !hasDangerousOwnKey(snapshot);
  const projects = hasSnapshot ? sourceView(snapshot, viewer, sources, nowMs) : null;

  const coverageAvailable = projects !== null
    && isObjectLike(projects.coverage)
    && projects.coverage.connected === true;

  return {
    person: true,
    legacy,
    projects,
    unavailable: {
      projects: projects === null,
      goalCounts: projects === null,
      coverage: !coverageAvailable,
    },
  };
}
