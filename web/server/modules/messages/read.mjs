/** What an agent or the page may say about a message. Anything else is refused, with a sentence that helps. */
import { CounterphaseError } from '../../errors.mjs';
import { cleanLine, safeHttpUrl } from '../../text.mjs';
import { plainLine } from '../work/markdown-list.mjs';

export const KINDS = Object.freeze(['question', 'alert', 'result']);
export const PRIORITIES = Object.freeze(['normal', 'urgent']);
export const STATES = Object.freeze(['new', 'seen', 'answered', 'collected', 'expired']);

const DAY_MS = 86_400_000;
export const DEFAULT_EXPIRY_MS = Object.freeze({ question: 7 * DAY_MS, alert: 7 * DAY_MS, result: 30 * DAY_MS });
export const MAX_EXPIRY_MS = 30 * DAY_MS;

export const MAX = Object.freeze({
  id: 80,
  title: 200,
  text: 2000,
  project: 80,
  statusLine: 200,
  link: 1000,
  answers: 4,
  answerLabel: 80,
  replyText: 2000,
  confirmAtOnce: 200,
  messagesPerAgent: 200,
  newPerAgentPerHour: 60,
  listed: 120,
});

const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
export const invalid = (message) => new CounterphaseError(message, 'invalid_request');

/** Letters that show nothing, and bidi overrides that can disguise hostile text. */
const BLANK_LETTER = /[\u115F\u1160\u3164\uFFA0]/;
// eslint-disable-next-line no-control-regex
const UNSAFE_TEXT = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g;

/** Multi-line plain text: keeps at most two line breaks in a row, removes control characters and bidi overrides. */
export function plainText(value, max) {
  const cleaned = value.replace(/\r\n?/g, '\n').replace(UNSAFE_TEXT, '').replace(/\n{3,}/g, '\n\n').trim();
  return max && cleaned.length > max ? cleaned.slice(0, max) : cleaned;
}

const line = (label, max, { isNeeded = false } = {}) => (value) => {
  if (typeof value !== 'string') throw invalid(`${label} must be text.`);
  const text = value.length > 20 * max ? value : plainLine(value);
  if (isNeeded && !text) throw invalid(`${label} must not be empty.`);
  if (text.length > max) throw invalid(`${label} can have at most ${max} characters. Keep it to one short line.`);
  return text;
};

const bodyText = (label, max) => (value) => {
  if (typeof value !== 'string') throw invalid(`${label} must be text.`);
  if (value.length > 20 * max) throw invalid(`${label} can have at most ${max} characters.`);
  const text = plainText(value);
  if (text.length > max) throw invalid(`${label} can have at most ${max} characters.`);
  return text;
};

const oneOf = (label, list) => (value) => {
  if (!list.includes(value)) throw invalid(`${label} must be one of: ${list.join(', ')}.`);
  return value;
};

function readLink(value) {
  if (value === '') return '';
  const url = typeof value === 'string' && value.length <= MAX.link && safeHttpUrl(value);
  if (!url) throw invalid('"link" must be a web address that starts with https:// or http://, or empty for none.');
  return url;
}

function readAnswers(value) {
  if (!Array.isArray(value)) throw invalid('"answers" must be a list of at most 4 short choices.');
  if (value.length > MAX.answers) throw invalid(`"answers" can have at most ${MAX.answers} choices.`);
  const cleaned = value.map((one) => {
    if (typeof one !== 'string') throw invalid('Each choice in "answers" must be text.');
    const text = one.length > 20 * MAX.answerLabel ? one : plainLine(one);
    if (!text) throw invalid('Each choice in "answers" must not be empty.');
    if (text.length > MAX.answerLabel) throw invalid(`Each choice in "answers" can have at most ${MAX.answerLabel} characters.`);
    return text;
  });
  if (new Set(cleaned.map((s) => s.toLowerCase())).size !== cleaned.length) {
    throw invalid('Each choice in "answers" must be different.');
  }
  return cleaned;
}

/** ISO-8601 string or epoch milliseconds in the future, up to 30 days ahead. */
function readExpiresAt(value, at) {
  let ms;
  if (typeof value === 'number' && Number.isFinite(value)) ms = Math.floor(value);
  else if (typeof value === 'string' && value.trim()) ms = Date.parse(value.trim());
  else throw invalid('"expiresAt" must be a future ISO date-time string or epoch milliseconds.');
  if (!Number.isFinite(ms)) throw invalid('"expiresAt" must be a valid date-time.');
  if (ms <= at) throw invalid('"expiresAt" must be in the future.');
  if (ms > at + MAX_EXPIRY_MS) throw invalid('"expiresAt" can be at most 30 days from now.');
  return ms;
}

/** The id that the agent chose. @param {unknown} value */
export function readRef(value) {
  if (typeof value !== 'string' || value.length > MAX.id || BLANK_LETTER.test(value) || !/^[\p{L}\p{N}][\p{L}\p{N} ._:/#@+-]*$/u.test(value)) {
    throw invalid(`"id" must be a name that you choose and repeat, such as "deploy-check": at most ${MAX.id} letters, digits, spaces and . _ : / # @ + -`);
  }
  return value;
}

/** Which version of a message the agent saw. @param {unknown} value */
export function readRevision(value) {
  if (value !== undefined && (!Number.isSafeInteger(value) || value < 1)) {
    throw invalid('"revision" must be the number from send_message or get_replies.');
  }
  return value;
}

/** Numbers of replies that the agent confirms. @param {unknown} value */
export function readConfirm(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX.confirmAtOnce || !value.every((n) => Number.isSafeInteger(n) && n >= 1)) {
    throw invalid(`"confirm" must be a list of at most ${MAX.confirmAtOnce} positive numbers from get_replies.`);
  }
  return [...new Set(value)];
}

const RESERVED_FIELDS = ['privateItemId', 'noAIItemId', 'noAiItemId', 'visibility'];

const VALID_SEND_FIELDS = new Set([
  'id', 'revision', 'kind', 'priority', 'title', 'text', 'project', 'statusLine',
  'link', 'expiresAt', 'answers', 'allowFreeText', 'confirm',
]);

/**
 * Validate a `send_message` payload.
 * @param {unknown} body @param {{ now: number }} options
 */
export function readSendBody(body, { now }) {
  if (!isRecord(body)) throw invalid('Send an object with a message or "confirm" numbers.');
  if (RESERVED_FIELDS.some((field) => Object.hasOwn(body, field))) {
    throw invalid('Private and No-AI items cannot be part of an agent message.');
  }
  const unknown = Object.keys(body).find((name) => !VALID_SEND_FIELDS.has(name));
  if (unknown !== undefined) {
    throw invalid(`A message has no field "${cleanLine(unknown, 40)}". Use: ${[...VALID_SEND_FIELDS].join(', ')}.`);
  }
  const confirm = readConfirm(body.confirm);
  const messageKeys = Object.keys(body).filter((k) => k !== 'confirm');
  if (!messageKeys.length) {
    if (!confirm.length) throw invalid('Send a message with an "id", or "confirm" numbers.');
    return { confirm, message: null };
  }
  const ref = readRef(body.id);
  const revision = readRevision(body.revision);
  const fields = {};
  if (body.kind !== undefined) fields.kind = oneOf('"kind"', KINDS)(body.kind);
  if (body.priority !== undefined) fields.priority = oneOf('"priority"', PRIORITIES)(body.priority);
  if (body.title !== undefined) fields.title = line('"title"', MAX.title, { isNeeded: true })(body.title);
  if (body.text !== undefined) fields.text = bodyText('"text"', MAX.text)(body.text);
  if (body.project !== undefined) fields.project = line('"project"', MAX.project)(body.project);
  if (body.statusLine !== undefined) fields.statusLine = line('"statusLine"', MAX.statusLine)(body.statusLine);
  if (body.link !== undefined) fields.link = readLink(body.link);
  if (body.expiresAt !== undefined) fields.expiresAt = readExpiresAt(body.expiresAt, now);
  if (body.answers !== undefined) fields.answers = readAnswers(body.answers);
  if (body.allowFreeText !== undefined) {
    if (typeof body.allowFreeText !== 'boolean') throw invalid('"allowFreeText" must be true or false.');
    fields.allowFreeText = body.allowFreeText;
  }
  if (fields.kind && fields.kind !== 'question' && (fields.answers?.length || fields.allowFreeText === true)) {
    throw invalid('Only a question can have "answers" or "allowFreeText".');
  }
  return { confirm, message: { ref, revision, fields } };
}

/** Validate a person's answer text. @param {unknown} value */
export function readReplyText(value) {
  if (typeof value !== 'string') throw invalid('Your answer must be text.');
  if (value.length > 20 * MAX.replyText) throw invalid(`Your answer can have at most ${MAX.replyText} characters.`);
  const text = plainText(value);
  if (!text) throw invalid('Write an answer first.');
  if (text.length > MAX.replyText) throw invalid(`Your answer can have at most ${MAX.replyText} characters.`);
  return text;
}
