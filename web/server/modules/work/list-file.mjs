/** The Markdown list that the person chose: read again whenever it changes, and never written. Its tasks are not saved here. */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { CounterphaseError } from '../../errors.mjs';
import { MAX_TASKS, readList } from './markdown-list.mjs';

const MAX_BYTES = 2 * 1024 * 1024;
const POLL_MS = 1000;
const invalid = (message) => new CounterphaseError(message, 'invalid_request');
const PROBLEMS = { ENOENT: 'The list is not where it was.', EACCES: 'Counterphase may not open the list.', EPERM: 'Counterphase may not open the list.' };

/** @param {string} value   As the person typed it */
export async function findList(value) {
  const typed = String(value ?? '').trim().replace(/^(["'])(.*)\1$/, '$2');
  const full = typed === '~' || typed.startsWith('~/') ? path.join(os.homedir(), typed.slice(1)) : typed;
  if (!path.isAbsolute(full)) throw invalid('Give the whole path of the file, such as ~/Documents/tasks.md.');
  if (!/\.(?:md|markdown|txt)$/i.test(full)) throw invalid('Choose a Markdown file. Its name ends in .md.');
  try {
    const real = await fs.realpath(full);
    if (!(await fs.stat(real)).isFile()) throw invalid('That is not a file.');
    await readText(real);
    return real;
  } catch (err) {
    if (err instanceof CounterphaseError) throw err;
    throw invalid(err.code === 'ENOENT' ? 'That file could not be found.' : 'That file could not be opened.');
  }
}

async function readText(file) {
  // What is no file any more must not make it wait.
  const handle = await fs.open(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0));
  try {
    const about = await handle.stat();
    if (!about.isFile()) throw invalid('That is not a file.');
    const { size } = about;
    if (size > MAX_BYTES) throw invalid('That file is too large to be a list of tasks.');
    const bytes = await handle.readFile();
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      throw invalid('That file is not plain text.');
    }
  } finally {
    await handle.close();
  }
}

/**
 * Where a line of before is now. With the same words more than once only what certainly belongs to this one counts: the same list with
 * other ticks, words with a date that no other has, or the same lines around it.
 * @param {any} spot @param {any[]} tasks @returns {any | null | undefined}   Null when it is not there, undefined when it is not certain which one it is
 */
export function findSpot(spot, tasks) {
  if (!spot) return undefined;
  const same = tasks.filter((one) => one.spot.words === spot.words);
  if (!same.length) {
    // Perhaps under another heading.
    const moved = tasks.filter((one) => one.spot.text === spot.text);
    if (!moved.length) return null;
    return spot.texts === 1 && moved[0].spot.texts === 1 && moved[0].spot.body === spot.body ? moved[0] : undefined;
  }
  const there = same.find((one) => one.spot.nth === spot.nth);
  if (there?.spot.shape === spot.shape) return there;
  const isOne = spot.copies === 1 && same[0].spot.copies === 1;
  if (isOne) return ['body', 'before', 'after'].some((name) => same[0].spot[name] === spot[name]) ? same[0] : undefined;
  const body = same.filter((one) => one.spot.body === spot.body);
  if (spot.bodies === 1 && body.length === 1 && body[0].spot.bodies === 1) return body[0];
  const around = body.filter((one) => one.spot.before === spot.before && one.spot.after === spot.after);
  return !spot.isBeside && spot.arounds === 1 && around.length === 1 && around[0].spot.arounds === 1 ? around[0] : undefined;
}

/**
 * @param {{ salt: string, now: () => number, onChange: () => void, pollMs?: number }} options
 *   `salt` makes the ids. They come from private words, which nobody must be able to guess back
 */
export function openListFile({ salt, now, onChange, pollMs = POLL_MS }) {
  let file = '';
  let closed = [];
  let seen = '';
  const NOTHING = { sections: [], tasks: [], unclear: 0 };
  /** @type {{ sections: any[], tasks: any[], unclear: number }} */
  let list = NOTHING;
  let readAt = 0;
  let problem = '';
  let timer = null;
  let queue = Promise.resolve();
  const mark = (text) => crypto.createHmac('sha256', salt).update(text).digest('hex').slice(0, 20);

  /**
   * Each task that was chosen for a day or a week, with its `spot`: how to find it again after the file changed, see `findSpot`.
   * One that stands there once keeps its id when the list around it changes. With the same words twice, the id is of this one place.
   */
  function parse(text) {
    const { sections, tasks, unclear, isTooLong } = readList(text, { closed });
    if (isTooLong) throw invalid(`That list has more than ${MAX_TASKS} tasks, so it is not read.`);
    const shape = mark(text.replace(/^[ \t]*[-*+] \[[ xX]\]/gm, '- [ ]'));
    const around = ({ words, body, before, after }) => JSON.stringify([words, body, before, after]);
    const count = (of) => {
      const all = new Map();
      for (const task of tasks) all.set(of(task), (all.get(of(task)) || 0) + 1);
      return (task) => all.get(of(task));
    };
    const same = { words: count(({ words }) => words), text: count((one) => one.text), body: count(({ words, body }) => JSON.stringify([words, body])), around: count(around) };
    const seenWords = new Map();
    return {
      sections, unclear,
      tasks: tasks.flatMap(({ words, text: plain, body, before, after, ...task }) => {
        const nth = (seenWords.get(words) || 0) + 1;
        seenWords.set(words, nth);
        if (!task.today && !task.week) return [];
        const one = { words, text: plain, body, before, after };
        const copies = same.words(one);
        const spot = {
          words: mark(words), text: mark(plain), body: mark(body), before: mark(before), after: mark(after), shape, nth,
          copies, texts: same.text(one), bodies: same.body(one), arounds: same.around(one), isBeside: before === plain || after === plain,
        };
        return [{ ...task, id: `file-${copies === 1 ? spot.words : mark(JSON.stringify([around(one), nth, shape]))}`, seen: mark(`${task.state}\n${body}`), spot }];
      }),
    };
  }

  /** One thing at a time with the file. */
  function inTurn(work) {
    const run = queue.then(work);
    queue = run.catch(() => {});
    return run;
  }
  const signatureOf = async () => fs.stat(file).then(({ ino, size, mtimeMs }) => `${ino} ${size} ${mtimeMs}`, (err) => `error ${err.code}`);
  async function read() {
    seen = await signatureOf();
    try {
      [list, readAt, problem] = [parse(await readText(file)), now(), ''];
    } catch (err) {
      // The last tasks stay, and the page says that they can be old.
      problem = PROBLEMS[err.code] || (err instanceof CounterphaseError ? err.message : 'The list could not be read.');
    }
    onChange();
  }

  return {
    get path() { return file; },
    get problem() { return problem; },
    get readAt() { return readAt; },
    sections: () => list.sections,
    unclear: () => list.unclear,
    tasks: () => list.tasks,
    /** @param {string} next   Nothing to stop @param {string[]} closedSections */
    use: (next, closedSections) => inTurn(async () => {
      clearInterval(timer);
      [file, closed, seen, list, readAt, problem] = [next, closedSections, '', NOTHING, 0, ''];
      if (!file) return onChange();
      await read();
      timer = setInterval(() => void inTurn(async () => {
        if (file && (await signatureOf()) !== seen) await read();
      }), pollMs);
      timer.unref();
      return undefined;
    }),
    async stop() {
      clearInterval(timer);
      await queue;
    },
  };
}
