/**
 * Reads one project's STATUS.md. Matches web/projects/FORMAT.md on feature/projects-board.
 * Lines that cannot be read are returned as problems, never dropped in silence.
 * All text is untrusted: callers must show it as plain text.
 */
export const STATES = Object.freeze(['todo', 'now', 'waiting', 'done', 'tested', 'confirmed']);
const FINISHED = new Set(['done', 'tested', 'confirmed']);
export const DONE_LOOKS_LIKE_LABEL = 'Done when';
export const LIMIT = Object.freeze({ line: 600, steps: 200, needs: 50, doneLooksLikeLines: 3, doneLooksLikeChars: 600 });

export const isFinished = (state) => FINISHED.has(state);

function fields(text) {
  const [title, ...rest] = text.split(/\s+\|\s+/);
  const values = {};
  for (const part of rest) {
    const match = /^([a-z]+):\s*(.+)$/i.exec(part);
    if (!match) return null;
    values[match[1].toLowerCase()] = match[2].trim();
  }
  return { title: title.trim(), values };
}

/** Strict YYYY-MM-DD calendar date check. */
export function isDate(text) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const [year, month, day] = text.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/**
 * @param {string} source
 * @returns {{
 *   title: string, goal: string, doneLooksLike: string, latestUpdate: string, owner: string, due: string, threads: string[],
 *   needs: { line: number, title: string, blocks: string, due: string, how: string, on: string }[],
 *   steps: { line: number, state: string, title: string, by: string, for: string, due: string, proof: string, on: string }[],
 *   problems: { line: number, reason: string, text: string }[],
 *   unclosedComment: boolean,
 * }}
 */
export function parseStatus(source) {
  const project = { title: '', goal: '', doneLooksLike: '', latestUpdate: '', owner: '', due: '', threads: [], needs: [], steps: [], problems: [], unclosedComment: false };
  const doneLines = [];
  let section = 'top';
  let inComment = false;
  source.split(/\r?\n/).forEach((raw, index) => {
    const line = index + 1;
    const text = raw.trim();
    if (inComment) {
      if (text.includes('-->')) inComment = false;
      return;
    }
    if (text.startsWith('<!--')) {
      inComment = !text.includes('-->');
      return;
    }
    if (!text) return;
    const problem = (reason) => project.problems.push({ line, reason, text: text.slice(0, 120) });
    if (text.length > LIMIT.line) return problem('This line is too long.');
    if (/^# /.test(text)) {
      project.title = text.slice(2).trim();
      return;
    }
    if (/^## /.test(text)) {
      const name = text.slice(3).trim().toLowerCase();
      section = { 'done when': 'doneLooksLike', 'done looks like': 'doneLooksLike', 'needs you': 'needs', steps: 'steps' }[name] || 'unknown';
      if (section === 'unknown') problem(`Only “${DONE_LOOKS_LIKE_LABEL}”, “Needs you” and “Steps” are used.`);
      return;
    }
    if (section === 'unknown') return;
    if (section === 'doneLooksLike') {
      const cleaned = text.replace(/^[-*]\s+/, '').trim();
      if (!cleaned) return;
      if (doneLines.length >= LIMIT.doneLooksLikeLines) return problem(`Keep “${DONE_LOOKS_LIKE_LABEL}” to 1 to 3 short lines.`);
      doneLines.push(cleaned);
      return;
    }
    if (section === 'top') {
      const doneMatch = /^(?:done when|done looks like):\s*(.+)$/i.exec(text);
      if (doneMatch) {
        if (doneLines.length >= LIMIT.doneLooksLikeLines) return problem(`Keep “${DONE_LOOKS_LIKE_LABEL}” to 1 to 3 short lines.`);
        doneLines.push(doneMatch[1].trim());
        return;
      }
      const updateMatch = /^(?:latest update|update):\s*(.+)$/i.exec(text);
      if (updateMatch) {
        project.latestUpdate = updateMatch[1].trim();
        return;
      }
      const match = /^(owner|due|threads?):\s*(.+)$/i.exec(text);
      if (!match) {
        project.goal = project.goal ? `${project.goal} ${text}` : text;
        return;
      }
      const key = match[1].toLowerCase();
      if (key === 'owner') project.owner = match[2];
      else if (key === 'due') {
        if (isDate(match[2])) project.due = match[2];
        else problem('Write the date as 2026-12-31.');
      } else project.threads = match[2].split(/[,\s]+/).filter(Boolean).slice(0, 10);
      return;
    }
    if (!text.startsWith('- ')) return problem('Start each line with “- ”.');
    const entry = fields(text.slice(2));
    if (!entry || !entry.title) return problem('Write extras as “| name: value”.');
    const { values } = entry;
    if ([values.due, values.on].some((date) => date && !isDate(date))) return problem('Write the date as 2026-12-31.');
    if (section === 'needs') {
      if (project.needs.length >= LIMIT.needs) return problem('Too many requests.');
      project.needs.push({ line, title: entry.title, blocks: values.blocks || '', due: values.due || '', how: values.how || '', on: values.on || '' });
      return;
    }
    const match = /^([a-z]+):\s+(.+)$/i.exec(entry.title);
    const state = match?.[1].toLowerCase();
    if (!match || !STATES.includes(state)) return problem(`Start a step with one of: ${STATES.join(', ')}.`);
    if (project.steps.length >= LIMIT.steps) return problem('Too many steps.');
    if (state === 'waiting' && !values.for) problem('Say what this is waiting for: “| for: …”.');
    if ((state === 'tested' || state === 'confirmed') && !values.proof) problem('Say how it was checked: “| proof: …”.');
    project.steps.push({ line, state, title: match[2], by: values.by || '', for: values.for || '', due: values.due || '', proof: values.proof || '', on: values.on || '' });
  });
  if (doneLines.length) {
    const joined = doneLines.join('\n');
    if (joined.length > LIMIT.doneLooksLikeChars) {
      project.problems.push({ line: 0, reason: `“${DONE_LOOKS_LIKE_LABEL}” is too long (at most ${LIMIT.doneLooksLikeChars} characters).`, text: '' });
      project.doneLooksLike = joined.slice(0, LIMIT.doneLooksLikeChars).trimEnd();
    } else {
      project.doneLooksLike = joined;
    }
  }
  if (inComment) {
    project.unclosedComment = true;
    project.problems.push({ line: 0, reason: 'An HTML comment was not closed.', text: '' });
  }
  if (!project.title) project.problems.push({ line: 1, reason: 'The project has no name: start with “# Name”.', text: '' });
  return project;
}

/** Short instruction text that a person can copy and give to any agent. */
export const AGENT_PROMPT = `Keep one file called STATUS.md in this project folder and update it in the same turn as your work. Never write passwords, health or money details in it.

Format:
# Project name

One short sentence for the goal.

Owner: Your name or agent
Due: YYYY-MM-DD (optional)
Latest update: One short line on current progress (optional)

## ${DONE_LOOKS_LIKE_LABEL}
1 to 3 short lines describing what done looks like. Write this when starting and keep it up to date if the goal shifts.

## Needs you
- Question or decision | blocks: What waits | due: YYYY-MM-DD | how: How to answer

## Steps
- confirmed: Finished and checked by the person | proof: How they confirmed it
- tested: Finished and tested | proof: Command and result
- done: Finished, not yet checked by anyone else
- now: Being worked on right now | by: Who is doing it
- waiting: Held up | for: What it waits for
- todo: Upcoming step

Rules: Always include "${DONE_LOOKS_LIKE_LABEL}" (1 to 3 lines) and update it when the goal changes. 5 to 15 steps in working order, one line each. Delete a "Needs you" line once answered. Add "| on: YYYY-MM-DD" only when a step finished on an earlier date. Write the file atomically (write a temporary file, then rename).`;
