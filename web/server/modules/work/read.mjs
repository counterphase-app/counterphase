/** What an agent or the page may say about a task or a project. Anything else is refused, with a sentence that helps. */
import { CounterphaseError } from '../../errors.mjs';
import { cleanLine, safeHttpUrl } from '../../text.mjs';
import { DONE_LOOKS_LIKE_LABEL, DONE_LOOKS_LIKE_MAX_CHARS, DONE_LOOKS_LIKE_MAX_LINES, GOAL_NOTE_MAX_CHARS } from '../../../src/shared/doneLooksLike.js';
import { isDay, mondayOf } from './days.mjs';
import { HIDDEN, plainLine } from './markdown-list.mjs';

export const TASK_STATES = Object.freeze(['proposed', 'todo', 'doing', 'waiting', 'done']);
export const PROJECT_STATES = Object.freeze(['proposed', 'running', 'waiting', 'paused', 'finished']);
export const SPANS = Object.freeze(['today', 'week', 'later']);
export const MAX = Object.freeze({ id: 80, title: 200, line: 240, doneLooksLike: DONE_LOOKS_LIKE_MAX_CHARS, doneLooksLikeLines: DONE_LOOKS_LIKE_MAX_LINES, goalNote: GOAL_NOTE_MAX_CHARS, name: 80, link: 1000, tasksAtOnce: 30, confirmAtOnce: 200, proposed: 10, projectsAtOnce: 15, tasks: 300, projects: 60 });
/** So many of each kind are in one answer of `list_work`. */
export const MAX_LISTED = 120;

const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
export const invalid = (message) => new CounterphaseError(message, 'invalid_request');
/** Letters that show nothing. */
const BLANK_LETTER = /[\u115F\u1160\u3164\uFFA0]/;

const line = (label, max, { isNeeded = false } = {}) => (value) => {
  if (typeof value !== 'string') throw invalid(`${label} must be text.`);
  const text = value.length > 20 * max ? value : plainLine(value);
  if (isNeeded && !text) throw invalid(`${label} must not be empty.`);
  if (text.length > max) throw invalid(`${label} can have at most ${max} characters. Keep it to one short line.`);
  return text;
};
const oneOf = (label, list) => (value) => {
  if (!list.includes(value)) throw invalid(`${label} must be one of: ${list.join(', ')}.`);
  return value;
};
const day = (label) => (value) => {
  if (value === '') return '';
  if (typeof value !== 'string' || !isDay(value)) throw invalid(`${label} must be a day such as 2026-12-31, or empty for none.`);
  return value;
};
function link(value) {
  if (value === '') return '';
  const url = typeof value === 'string' && value.length <= MAX.link && safeHttpUrl(value);
  if (!url) throw invalid('"link" must be a web address that starts with https://, or empty for none.');
  return url;
}
function place(value) {
  if (!Number.isInteger(value) || value < 1 || value > 999) throw invalid('"place" must be a whole number from 1, the first of the day.');
  return value;
}

/** 1 to 3 short lines describing what done looks like. Plain text, hidden characters stripped. */
export function readDoneLooksLike(value, { forPerson = false } = {}) {
  const limitMsg = forPerson
    ? `“${DONE_LOOKS_LIKE_LABEL}” can be up to ${MAX.doneLooksLike} characters.`
    : `"doneLooksLike" can have at most ${MAX.doneLooksLike} characters. Keep it to 1 to ${MAX.doneLooksLikeLines} short lines.`;
  if (typeof value !== 'string') throw invalid('"doneLooksLike" must be text (1 to 3 short lines).');
  if (value.length > 20 * MAX.doneLooksLike) throw invalid(limitMsg);
  const lines = value
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((one) => one.replace(/[\t\u2800]+/g, ' ').replace(HIDDEN, '').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  if (!lines.length) {
    if (forPerson) return '';
    throw invalid('"doneLooksLike" must not be empty. Write 1 to 3 short lines saying what done looks like.');
  }
  if (lines.length > MAX.doneLooksLikeLines) throw invalid(forPerson ? `Keep “${DONE_LOOKS_LIKE_LABEL}” to 1 to ${MAX.doneLooksLikeLines} short lines.` : `"doneLooksLike" can have at most ${MAX.doneLooksLikeLines} lines. Keep it to 1 to ${MAX.doneLooksLikeLines} short lines.`);
  const joined = lines.join('\n');
  if (joined.length > MAX.doneLooksLike) throw invalid(limitMsg);
  return joined;
}

/** Optional short note when the person marks "Not the goal". */
export function readGoalNote(value) {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string') throw invalid('"note" must be text.');
  const text = value.length > 20 * MAX.goalNote ? value : plainLine(value);
  if (text.length > MAX.goalNote) throw invalid(`"note" can have at most ${MAX.goalNote} characters.`);
  return text;
}

const SHARED = { title: line('"title"', MAX.title, { isNeeded: true }), doneLooksLike: readDoneLooksLike, latestUpdate: line('"latestUpdate"', MAX.line), due: day('"due"'), link, thread: line('"thread"', MAX.name) };
const FIELDS = {
  task: { ...SHARED, state: oneOf('"state" of a task', TASK_STATES), when: oneOf('"when"', SPANS), day: day('"day"'), place, project: line('"project"', MAX.name) },
  project: { ...SHARED, state: oneOf('"state" of a project', PROJECT_STATES), now: line('"now"', MAX.line), next: line('"next"', MAX.line), needs: line('"needs"', MAX.line) },
};

/** The id that the agent chose. @param {unknown} value */
export function readRef(value) {
  if (typeof value !== 'string' || value.length > MAX.id || BLANK_LETTER.test(value) || !/^[\p{L}\p{N}][\p{L}\p{N} ._:/#@+-]*$/u.test(value)) {
    throw invalid(`"id" must be a name that you choose and repeat, such as "water-plants": at most ${MAX.id} letters, digits, spaces and . _ : / # @ + -`);
  }
  return value;
}

/** Which version of an entry the agent saw. @param {unknown} value */
export function readRevision(value) {
  if (value !== undefined && (!Number.isSafeInteger(value) || value < 1)) throw invalid('"revision" must be the number from list_work.');
  return value;
}

/**
 * Only the fields that were given. `when` comes out with the day that it is about.
 * @param {'task' | 'project'} kind @param {unknown} body @param {{ today: string, forPerson?: boolean }} about @returns {Record<string, any>}
 */
export function readFields(kind, body, { today, forPerson = false }) {
  if (!isRecord(body)) throw invalid(`Each ${kind} must be an object with an "id".`);
  const readers = FIELDS[kind];
  const { id: _id, revision: _revision, ...given } = body;
  const unknown = Object.keys(given).find((name) => !Object.hasOwn(readers, name));
  if (unknown !== undefined) throw invalid(`A ${kind} has no field "${cleanLine(unknown, 40)}". Use: id, revision, ${Object.keys(readers).join(', ')}.`);
  const { when, day: meant, ...fields } = Object.fromEntries(Object.entries(given).map(([name, value]) => [name, name === 'doneLooksLike' ? readDoneLooksLike(value, { forPerson }) : readers[name](value)]));
  if (meant && !when) throw invalid('"day" says which day "when" is about, so give "when" too.');
  if (!when) return fields;
  return { ...fields, when: when === 'later' ? { span: when } : { span: when, day: when === 'week' ? mondayOf(meant || today) : meant || today }, ...(meant ? { isMeant: true } : {}) };
}

/** @param {unknown} value @param {string} label @param {number} max @returns {any[]} */
export function readSome(value, label, max) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > max) throw invalid(`"${label}" must be a list of at most ${max}. Send only what changed.`);
  return value;
}
