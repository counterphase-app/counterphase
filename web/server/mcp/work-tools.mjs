/** The tools for the person's tasks and projects. The server checks every field again. See docs/agent-work.md. */
import { DONE_LOOKS_LIKE_LABEL } from '../../src/shared/doneLooksLike.js';
import { FIRST_TIME } from '../modules/work/say.mjs';
import { MAX, MAX_LISTED, PROJECT_STATES, SPANS, TASK_STATES } from '../modules/work/read.mjs';

const text = (maxLength, description, minLength = 0) => ({ type: 'string', minLength, maxLength, description });
const ID = text(MAX.id, 'A short name that you choose and always repeat, such as "water-plants"', 1);
const REVISION = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER, description: 'For an entry that exists: the revision that you saw last. Leave it out for a new one' };
const DONE_LOOKS_LIKE = text(MAX.doneLooksLike, `Required for every new entry: 1 to 3 short lines for “${DONE_LOOKS_LIKE_LABEL}” so the person can check you are heading the right way. Keep it up to date if the goal shifts`, 1);
const LATEST_UPDATE = text(MAX.line, 'One short line: the latest progress update');
const DUE = text(10, 'The last day for it, such as 2026-12-31. Empty for none');
const THREAD = text(MAX.name, 'What the person calls this conversation, if anything');
const LINK = text(MAX.link, 'The original, such as an issue. Starts with https://');
const entries = (description, maxItems, properties) => ({ type: 'array', minItems: 1, maxItems, description, items: { type: 'object', properties: { id: ID, revision: REVISION, ...properties }, required: ['id'], additionalProperties: false } });

/** What an agent has to do with a change of the person. */
const changesSay = (changes) => (changes.length
  ? `The person made ${changes.length === 1 ? 'a change' : `${changes.length} changes`} that you have not confirmed: ${changes.map(({ n }) => n).join(', ')}. They count from now on. Follow them, then call update_work with "confirm": [${changes.map(({ n }) => n).join(', ')}].${changes.some(({ list }) => list) ? ' Where a change names a "list" and a "line", first make it in that line of the person’s own Markdown file. Counterphase only reads that file.' : ''}`
  : '');

/** @param {{ client: any, markContent: (content: unknown) => string, annotations: { READ_ONLY: object, CHANGES: object } }} options */
export const createWorkTools = ({ client, markContent, annotations: { READ_ONLY, CHANGES } }) => [
  {
    door: 'none',
    definition: {
      name: 'list_work',
      title: 'List tasks and projects',
      description: 'What the person changed in their tasks and projects in Counterphase that you have not confirmed, and then everything that you sent there, also from your other conversations, with ids and revisions. Call it before you use update_work, and at the start of any conversation about what the person has to do or how a project stands.',
      inputSchema: { type: 'object', properties: { from: { type: 'integer', minimum: 0, maximum: 100_000, description: 'Only when an earlier answer said that it left some out: the number that it named' } }, additionalProperties: false },
      annotations: { title: 'List tasks and projects', ...READ_ONLY },
    },
    async run({ from = 0 }, signal) {
      const { today, scope = 'new_chats', tasks, projects, changes, others, left = {} } = await client.listWork(from, signal);
      const { changes: moreChanges, ...moreEntries } = left;
      const scopeLine = scope === 'when_asked'
        ? 'Scope: Only when I ask. Do not call update_work unless the person asks in this conversation.'
        : 'Scope: In new chats. Save agreed tasks and project changes as you go with update_work (inferred ones as "proposed"), and check Counterphase accepted them before finishing.';
      return [
        [changesSay(changes), scopeLine, `Today is ${today} for the person. From you: tasks ${tasks.length}, projects ${projects.length}.`, tasks.length || projects.length || from || scope === 'when_asked' ? '' : FIRST_TIME,
          Object.keys(moreEntries).length ? `This is not everything. Left out: ${Object.entries(moreEntries).map(([what, count]) => `${count} ${what}`).join(', ')}. For the next ones call list_work with "from": ${from + MAX_LISTED}.` : '',
          moreChanges ? `${moreChanges} more changes are left out. They come when you have confirmed these.` : '', others ? 'Those under "others" are not yours, so you cannot change them.' : ''].filter(Boolean).join('\n'),
        markContent({ changes, tasks, projects, ...(others ? { others } : {}) }),
      ];
    },
  },
  {
    door: 'none',
    definition: {
      name: 'update_work',
      title: 'Update tasks and projects',
      description:
        'Keep the person’s tasks and ongoing projects in Counterphase up to date, entry by entry. Obey the scope from list_work: with "In new chats", save agreed changes as you go; with "Only when I ask", call this only when the person asks; with "Turn off", do not call this. Send only what changed: everything that you leave out stays as it is. The same id changes the entry, when you name the revision that you saw. ' +
        `Every new task or project must include "doneLooksLike" (1 to 3 short lines for “${DONE_LOOKS_LIKE_LABEL}”); creating one without it is refused. Keep "doneLooksLike" and "latestUpdate" up to date as work moves. ` +
        'What the person asked for you add directly. What you only noticed yourself gets the state "proposed", and the person keeps or drops it. ' +
        'Never invent a task, and say "done" only when you know that it is done. Before finishing, check the answer to confirm Counterphase accepted your updates.',
      inputSchema: {
        type: 'object',
        properties: {
          tasks: entries('Tasks that are new or changed. A new one needs a title and doneLooksLike (1–3 lines)', MAX.tasksAtOnce, {
            title: text(MAX.title, 'What there is to do, in the person’s own words', 1), doneLooksLike: DONE_LOOKS_LIKE, latestUpdate: LATEST_UPDATE, state: { type: 'string', enum: [...TASK_STATES], description: 'todo when left out. proposed for what you only noticed' },
            when: { type: 'string', enum: [...SPANS], description: 'When the person wants to do it. later when left out' }, day: text(10, 'Only for another day than today, such as 2026-12-31'),
            place: { type: 'integer', minimum: 1, maximum: 999, description: 'Its place in the day. 1 is first' }, due: DUE, project: text(MAX.name, 'The project that it belongs to'), link: LINK, thread: THREAD,
          }),
          projects: entries('Projects that are new or changed. A new one needs a title and doneLooksLike (1–3 lines)', MAX.projectsAtOnce, {
            title: text(MAX.title, 'What the person calls it', 1), doneLooksLike: DONE_LOOKS_LIKE, latestUpdate: LATEST_UPDATE, now: text(MAX.line, 'One line: where it stands'), next: text(MAX.line, 'One line: the next step'),
            state: { type: 'string', enum: [...PROJECT_STATES], description: 'running when left out. waiting means: it waits for the person' }, needs: text(MAX.line, 'What it needs from the person. Empty for nothing'), due: DUE, link: LINK, thread: THREAD,
          }),
          remove: entries('Your entries that should not be there. For finished work say "done" or "finished" instead', MAX.tasksAtOnce, {}),
          confirm: { type: 'array', items: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER }, minItems: 1, maxItems: MAX.confirmAtOnce, description: 'Numbers of the person’s changes that you have taken over' },
        },
        additionalProperties: false,
      },
      annotations: { title: 'Update tasks and projects', ...CHANGES, idempotentHint: true },
    },
    async run(args, signal) {
      const { changes, stored, removed, confirmed, refused, notes } = await client.updateWork(args, signal);
      const said = [stored.length && `Stored: ${stored.map(({ id, revision }) => `${id} (revision ${revision})`).join(', ')}.`, removed.length && `Removed: ${removed.join(', ')}.`, confirmed.length && `Confirmed: ${confirmed.join(', ')}.`].filter(Boolean);
      const no = refused.map(({ id, why }) => `Not stored: ${id}. ${why}`);
      const read = { ...(changes.length ? { changes } : {}), ...(refused.some(({ now }) => now) ? { present: refused.flatMap(({ now }) => (now ? [now] : [])) } : {}) };
      return [[changesSay(changes), said.join(' ') || 'Nothing was changed.', ...no, ...notes].filter(Boolean).join('\n'), ...(Object.keys(read).length ? [markContent(read)] : [])];
    },
  },
];
