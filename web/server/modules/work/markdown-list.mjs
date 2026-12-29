/**
 * Reads tasks from a Markdown list, and never writes. This file imports nothing, because other programs use it as it is.
 *
 *   - [ ] Water the plants `today:2026-12-14#1` `due:2026-12-18`
 *   - [x] Call the library `week:2026-12-14`
 *
 * `today` is the day that a task was chosen for, with its place in that day. `week` is the Monday of the week. `due` is the deadline.
 * Everything in the file is only ever text. What stands in a closed section keeps its words to itself. In doubt a section is closed:
 * what could be a heading and is not understood closes everything up to the next clear heading.
 *
 * Every pattern here takes time in proportion to the text, whatever the text is.
 */
export const PRIVATE_TITLE = 'Private task';
export const USUALLY_CLOSED = Object.freeze(['Work', 'Health']);
export const MAX_TITLE = 200;
export const MAX_TASKS = 5000;
const MAX_NAME = 120;
const MAX_SECTIONS = 100;
/** What stands behind this in a line is not read. */
const MAX_LINE = 4000;
/** A longer one is not understood. */
const MAX_HEADING = 300;

const DAY = String.raw`\d{4}-\d\d-\d\d`;
const TASK = /^\s*[-*+] \[([ xX])\]\s+(\S.*)$/;
const TOKENS = new RegExp(String.raw`\x60?\b(?:today|week|due):${DAY}(?:#\d{1,3})?(?!\d)\x60?`, 'g');
const TOKEN = Object.fromEntries(['today', 'week', 'due'].map((name) => [name, new RegExp(String.raw`(?:^|[\s\x60])${name}:(${DAY})(?:#(\d{1,3}))?(?![\w#-])`)]));
/** Characters that nobody sees and that can carry text for a model. New lines and tabs are spaces by then. */
export const HIDDEN = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Default_Ignorable_Code_Point}\p{Noncharacter_Code_Point}]/gu;
const HIDDEN_NOT_TAB = /[^\t\P{Cc}]|[\p{Cf}\p{Cs}\p{Co}\p{Default_Ignorable_Code_Point}\p{Noncharacter_Code_Point}]/gu;
/** These end a line for some programs, and not for others. */
const ODD_BREAK = /[\v\f\x85\u2028\u2029]/;

/** One line that a person can see all of. @param {string} value @param {number} [max] */
export function plainLine(value, max = Infinity) {
  const text = value.replace(/[\s\u2800]+/g, ' ').replace(HIDDEN, '').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '').trimEnd()}…` : text;
}

/** @param {string} value */
export function isDay(value) {
  return /^\d{4}-\d\d-\d\d$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00Z`)) && new Date(`${value}T00:00Z`).toISOString().startsWith(value);
}

// ---- Names of sections --------------------------------------------------------------------------

const wordsIn = (text) => text.match(/\p{L}[\p{L}\p{M}]*|\p{N}+/gu) || [];
/** “2. Work”, “B) Work” and “IV. Work” are Work. */
const isNumbering = (word) => /^(?:\p{N}+|\p{L}|[ivxlcdm]{1,7})$/u.test(word);

/** Each way to read a name: marks inside a word can be part of it or stand between two, and a number can be in front. @returns {string[][]} */
function readings(name) {
  const text = name.normalize('NFKC').replace(HIDDEN, '').toLowerCase().replace(/<[^<>]*>/g, '');
  const both = [wordsIn(text.replace(/[*_`~\\[\]]/g, '')), wordsIn(text.replace(/[*_`~\\[\]]/g, ' '))];
  const bare = both.map((words) => words.slice(words.findIndex((word) => !isNumbering(word))));
  return [...both, ...bare].filter(({ length }) => length);
}
/** Of a name without letters or digits. */
const signsOf = (name) => name.normalize('NFKC').replace(HIDDEN, '').replace(/[\s*_`~]/g, '');

/** @param {readonly string[]} names */
const closedNames = (names) => names.map((name) => ({ name, wanted: readings(name)[0], signs: signsOf(name) }));

/**
 * Which of the closed names this one is. “Work” also closes “Work, urgent” and “2. **Work**”.
 * @param {string} name @param {ReturnType<typeof closedNames>} closed @param {boolean} [isWhole]   Not when more words follow @returns {string}   Empty for none
 */
function closedBy(name, closed, isWhole = false) {
  const mine = readings(name);
  // Without letters the signs count: “🏥”.
  const signs = mine.length ? '' : signsOf(name);
  return closed.find((one) => (one.wanted ? mine.some((words) => (!isWhole || words.length === one.wanted.length) && one.wanted.every((word, at) => words[at] === word)) : one.signs !== '' && one.signs === signs))?.name || '';
}

/** Around a heading: spaces and closing number signs. */
function nameOf(text) {
  let end = text.trimEnd().length;
  const last = end;
  while (end > 0 && text[end - 1] === '#') end -= 1;
  // “C#” keeps its sign.
  if (end > 0 && end < last && !/\s/.test(text[end - 1])) end = last;
  return text.slice(0, end).trim();
}

/** What a line could be, when it is no task. @returns {{ level: number, name: string, isClear: boolean } | null} */
function headingOf(line) {
  const found = /^( {0,3})(#{1,6})[ \t]+(.*)$/.exec(line);
  if (found) {
    const name = nameOf(found[3]);
    return { level: found[2].length, name, isClear: plainLine(name) !== '' && name.length <= MAX_HEADING && !name.includes('&#') };
  }
  const inside = /^[\s>]*(?:(?:[-*+]|\d{1,9}[.)])\s+)*/.exec(line)[0];
  const rest = line.slice(inside.length);
  const signs = /^[#＃]+/.exec(rest)?.[0].length || 0;
  // “- #tag” is a word in a list. “- # Work” can be a heading.
  if (signs && (inside.trim() === '' || /\s/.test(rest[signs] || ' '))) return { level: Math.min(signs, 6), name: nameOf(rest.slice(signs)), isClear: false };
  const tag = /<h([1-6])\b/i.exec(line);
  return tag ? { level: Number(tag[1]), name: line.replace(/<[^<>]*>/g, ' '), isClear: false } : null;
}

/** A line of its own that people use as a heading: bold, with a colon at the end, or nothing but the name. */
function isNamedLikeClosed(line, closed) {
  if (line.length > MAX_HEADING) return false;
  const text = line.replace(/^[\s>]*(?:[-*+]|\d{1,9}[.)])?\s*/, '').trimEnd();
  const isTitle = /[:：]$/.test(text) || /^(\*\*|__).*\1$/.test(text);
  return closedBy(text, closed, !isTitle) !== '';
}

// ---- Words of a task ----------------------------------------------------------------------------

function readToken(text, name) {
  const found = TOKEN[name].exec(text);
  return found && isDay(found[1]) ? { day: found[1], ...(found[2] ? { place: Number(found[2]) } : {}) } : null;
}
const withoutTokens = (text) => text.replace(TOKENS, ' ').replace(/\s+/g, ' ').trim();

/** Takes out everything between two marks, or only the marks of a link. Looks at each character once. */
function withoutBrackets(text) {
  let out = '';
  let at = 0;
  for (;;) {
    const start = text.indexOf('[', at);
    const end = start < 0 ? -1 : text.indexOf(']', start);
    if (end < 0) return out + text.slice(at);
    out += text.slice(at, start > at && text[start - 1] === '!' ? start - 1 : start);
    const close = text[end + 1] === '(' ? text.indexOf(')', end) : -1;
    out += close < 0 ? ' ' : text.slice(start + 1, end);
    at = (close < 0 ? end : close) + 1;
  }
}
function withoutComments(text) {
  let out = '';
  let at = 0;
  for (;;) {
    const start = text.indexOf('<!--', at);
    if (start < 0) return out + text.slice(at);
    out += `${text.slice(at, start)} `;
    const end = text.indexOf('-->', start);
    if (end < 0) return out;
    at = end + 3;
  }
}

/** The first words: what comes after a full stop, a colon or a bracket is often a detail that belongs to nobody else. */
function titleOf(text) {
  const plain = withoutBrackets(withoutTokens(text).replace(/`[a-z]+:[^`]*`/gi, ' ')).replace(/\*\*|__|~~|`/g, '').replace(/\s+/g, ' ').trim();
  return plainLine(plain.split(/[.:](?=\s|$)|[([{]/, 1)[0], MAX_TITLE) || 'Task without a name';
}

/**
 * @param {string} text
 * @param {{ closed?: readonly string[] }} [options]   Sections that keep their words
 * @returns {{ sections: { name: string, isClosed: boolean }[], unclear: number, isTooLong: boolean, tasks: {
 *   line: number, words: string, text: string, body: string, before: string, after: string, section: string, isPrivate: boolean, title: string, project: string,
 *   state: 'todo' | 'waiting' | 'done', today: { day: string, place?: number } | null, week: string | null, due: string | null }[] }}
 *   `words` is the section with the words of the task, `text` the words alone, `body` the words with the tokens, and `before` and `after` the words
 *   of the lines around it. They can be private, so they are not to be shown. `unclear` counts the tasks that are closed only because a heading was not understood
 */
export function readList(text, { closed: names = USUALLY_CLOSED } = {}) {
  const closed = closedNames(names);
  const tasks = [];
  /** @type {Map<string, boolean>} */
  const sections = new Map();
  /** @type {{ level: number, name: string, closedBy: string }[]} */
  let headings = [];
  let path = '';
  /** A heading that was not understood. @type {{ level: number, isNamed: boolean } | null} */
  let doubt = null;
  let unclear = 0;
  let fence = null;
  let isComment = false;
  /** The lines just above that could be a heading, if this one underlines them. */
  let above = [];
  let isAboveOdd = false;
  let wasList = false;
  let last = '';
  let waiting = null;

  const doubtIt = ({ level, name }) => { doubt = { level, isNamed: closedBy(name, closed) !== '' }; };
  function begin({ level, name }, names = [name]) {
    // Under “##Work” also “### Letters” stays closed, as it would under “## Work”.
    if (!doubt?.isNamed || !doubt.level || level <= doubt.level) doubt = null;
    const by = names.map((one) => closedBy(one, closed)).find(Boolean) || '';
    headings = [...headings.filter((one) => one.level < level), { level, name: plainLine(name.replace(/\*\*|__|`/g, ''), MAX_NAME), closedBy: by }];
    path = headings.map((one) => `${one.level} ${one.name}`).join('\n');
  }
  const forget = () => { above = []; isAboveOdd = false; };

  const lines = text.split(/\r\n|[\n\r]/);
  for (let line = 0; line < lines.length; line += 1) {
    const whole = lines[line].length > MAX_LINE ? lines[line].slice(0, MAX_LINE) : lines[line];
    const isOdd = ODD_BREAK.test(whole);
    const raw = whole.replace(HIDDEN_NOT_TAB, '');
    if (!raw.trim()) {
      forget();
      wasList = false;
      continue;
    }

    // In code and comments nothing is a heading. A closed name in it still closes, because the code can have ended for other programs.
    const mark = /^(\s*)(`{3,}|~{3,})(.*)$/.exec(raw);
    if (fence || isComment) {
      const found = headingOf(raw);
      if (found && closedBy(found.name, closed)) doubtIt(found);
      if (isComment) isComment = !raw.includes('-->');
      else if (mark && mark[2][0] === fence.sign && mark[2].length >= fence.length && !mark[3].trim() && mark[1].length <= fence.indent + 3) fence = null;
      continue;
    }
    if (mark && !(mark[2][0] === '`' && mark[3].includes('`'))) {
      fence = { sign: mark[2][0], length: mark[2].length, indent: mark[1].length };
      forget();
      continue;
    }
    const start = raw.lastIndexOf('<!--');
    if (start >= 0) isComment = raw.indexOf('-->', start) < 0;
    const shown = start >= 0 ? withoutComments(raw) : raw;
    if (!shown.trim()) continue;

    const found = TASK.exec(shown);
    const plain = withoutTokens(found ? found[2] : shown);
    if (!found && waiting && !waiting.isPrivate) {
      const doneMatch = /^\s{2,}(?:done when|done looks like):\s*(.+)$/i.exec(shown);
      if (doneMatch) {
        const cleaned = plainLine(doneMatch[1], 600);
        if (cleaned) waiting.doneLooksLike = waiting.doneLooksLike ? `${waiting.doneLooksLike}\n${cleaned}`.slice(0, 600) : cleaned;
        continue;
      }
    }
    if (waiting) waiting.after = plain;
    waiting = null;
    const before = last;
    last = plain;
    if (isOdd) doubtIt({ level: 0, name: '' });

    if (!found) {
      const under = /^ {0,3}(=+|-+)[ \t]*$/.exec(shown);
      const isLine = under || /^(?:[-=_*~—–]\s*)+$/.test(shown);
      if (isLine && above.length) {
        const name = above.slice(0, 10).map((one) => one.trim()).join(' ');
        const isClear = Boolean(under) && !isAboveOdd && name.length <= MAX_HEADING && above.length <= 10 && !name.includes('&#') && plainLine(name) !== '';
        if (isClear) begin({ level: under[1][0] === '=' ? 1 : 2, name }, [name, ...above]);
        else doubt = { level: under ? (under[1][0] === '=' ? 1 : 2) : 0, isNamed: above.some((one) => closedBy(one.replace(/^[\s>]*(?:[-*+]|\d{1,9}[.)])?\s*/, ''), closed) !== '') };
        forget();
        continue;
      }
      if (isLine) continue;
      const heading = headingOf(shown);
      if (heading) {
        forget();
        wasList = false;
        if (heading.isClear && whole.length < MAX_LINE) begin(heading);
        else doubtIt(heading);
        continue;
      }
      const isList = /^\s*(?:[-*+]|\d{1,9}[.)]|>)(?:\s|$)/.test(shown) || /^\s*>/.test(shown);
      if (!above.length) isAboveOdd = isList || wasList || /^(?: {4}| {0,3}\t)/.test(shown);
      if (isList) wasList = true;
      above.push(shown);
      if (isNamedLikeClosed(shown, closed)) doubt = { level: 0, isNamed: false };
      continue;
    }

    forget();
    wasList = true;
    if (tasks.length >= MAX_TASKS) return { sections: [], tasks: [], unclear: 0, isTooLong: true };
    const by = headings.find((one) => one.closedBy)?.closedBy || '';
    const isPrivate = Boolean(doubt || by);
    if (doubt && !by) unclear += 1;
    // Of a closed heading only the name that closes it is said.
    const section = by || (doubt ? '' : (headings.filter(({ level }) => level <= 2).at(-1) || headings[0])?.name || '');
    if (section && (sections.has(section) || sections.size < MAX_SECTIONS)) sections.set(section, Boolean(by));
    const body = found[2];
    waiting = {
      line, words: `${path}\n\n${plain}`, text: plain, body: body.replace(/\s+/g, ' ').trim(), before, after: '', section, isPrivate,
      title: isPrivate ? PRIVATE_TITLE : titleOf(body),
      project: isPrivate ? '' : plainLine(/`?\[([^\][]{1,80})\]`?(?!\()/.exec(body)?.[1] || '', 80),
      state: found[1] !== ' ' ? 'done' : /(?:^|[\s`])status:waiting\b/.test(body) ? 'waiting' : 'todo',
      today: readToken(body, 'today'), week: readToken(body, 'week')?.day || null, due: isPrivate ? null : readToken(body, 'due')?.day || null,
    };
    tasks.push(waiting);
  }
  return { sections: [...sections].map(([name, isClosed]) => ({ name, isClosed })), tasks, unclear, isTooLong: false };
}
