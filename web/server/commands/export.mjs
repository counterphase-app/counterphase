/** `counterphase export`: everything the person has in Counterphase, as files that other programs can read. Also while the server runs. */
import fs from 'node:fs/promises';
import path from 'node:path';

import { describeRule } from '../../src/shared/moreLess/match.js';
import { AGENTS_FILE, listForExport } from '../agents/register.mjs';
import { shownWork } from '../modules/work/restore.mjs';
import { shownMessages } from '../modules/messages/restore.mjs';
import { openDatabaseForReading, openTable } from '../database.mjs';
import { CounterphaseError } from '../errors.mjs';
import { pickChecks } from '../modules/ai/daily-check.mjs';

export const usage = 'counterphase export <new folder>   Save a copy of your items, notes and choices as JSON and Markdown';
const FORMAT = 'counterphase-export-1';

/** @param {{ argv: string[], dataDir: string }} options */
export async function run({ argv, dataDir }) {
  if (argv.length !== 1 || argv[0].startsWith('-')) {
    const isHelp = argv.length === 1 && ['-h', '--help'].includes(argv[0]);
    if (!isHelp) throw new CounterphaseError(`Name one new folder.\n\nUsage:\n  ${usage}`, 'usage');
    return console.log(`Usage:\n  ${usage}`);
  }
  const { folder, items, notes } = await exportData({ dataDir, folder: path.resolve(argv[0]) });
  return console.log(`Saved ${items} items and ${notes} notes in ${folder}
It can include your mail, so keep it private. Passwords, keys and the connection to your iPhone are not in it.`);
}

/** @param {{ dataDir: string, folder: string }} options */
export async function exportData({ dataDir, folder }) {
  const { files, items, notes } = await collectExport({ dataDir });
  try {
    await fs.mkdir(folder, { mode: 0o700 });
  } catch (err) {
    throw new CounterphaseError(err.code === 'EEXIST' ? 'That folder exists already. Name a new one.' : `Could not make that folder (${err.code}).`, 'invalid_folder');
  }
  for (const { name, text, bytes } of files) {
    await fs.mkdir(path.dirname(path.join(folder, name)), { recursive: true, mode: 0o700 });
    await fs.writeFile(path.join(folder, name), bytes ?? text, { flag: 'wx', mode: 0o600 });
  }
  return { folder, items, notes };
}

/**
 * Everything, as one file for programs and the rest to read.
 * @param {{ dataDir: string }} options
 * @returns {Promise<{ files: { name: string, text: string }[], items: number, notes: number }>}   Names with `/`
 */
export async function collectExport({ dataDir }) {
  const db = await openDatabaseForReading(dataDir);
  if (!db) throw new CounterphaseError('There is nothing to export yet. Start Counterphase once, then try again.', 'nothing_to_export');
  let data;
  try {
    // One moment for all tables, also when the server is writing.
    db.exec('BEGIN');
    data = await readAll(db, dataDir);
  } finally {
    db.close();
  }
  const notes = notesToRead(data);
  const attachments = await attachmentsToExport(dataDir, data.mail?.written || []);
  return { files: [{ name: 'counterphase.json', text: `${JSON.stringify(data, null, 2)}\n` }, ...notes, ...savedToRead(data), ...highlightsToRead(data), ...listsToRead(data), ...remindersToRead(data), ...workToRead(data), ...messagesToRead(data), ...conversationsToRead(data), ...attachments], items: data.items.length, notes: notes.length };
}

async function attachmentsToExport(dataDir, written) {
  const out = [];
  const used = new Set();
  for (const draft of written) {
    for (const file of draft.files || []) {
      if (!/^att-[0-9a-f]{24}$/.test(String(file.id || ''))) continue;
      const bytes = await fs.readFile(path.join(dataDir, 'attachments', file.id)).catch(() => null);
      if (!bytes) continue;
      const clean = String(file.name || 'file').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_') || 'file';
      let rel = `attachments/${draft.id}/${clean}`;
      for (let n = 2; used.has(rel); n += 1) rel = `attachments/${draft.id}/${n}-${clean}`;
      used.add(rel);
      out.push({ name: rel, bytes });
    }
  }
  return out;
}

async function readAll(db, dataDir) {
  const read = (name) => Object.fromEntries(openTable(db, name).read());
  const states = read('states');
  const briefAdded = hasTable(db, 'brief_added') ? read('brief_added') : {};
  const results = read('ai_results');
  const stateWithBrief = (id) => {
    const st = states[id];
    const added = briefAdded[id];
    if (!st && !added) return null;
    return { ...(st || {}), ...(added?.day ? { briefDay: added.day } : {}) };
  };
  return {
    format: FORMAT,
    exportedAt: new Date().toISOString(),
    about: 'Times are milliseconds since 1970. `state` is what you did with an item. `ai` is what an AI wrote about it. `learning` is what you did with items and for how long, with the creator and subjects of each, as far as they count. `taste` is what Counterphase made of that: `things`, the `links` between them with their strength, and what you `corrected`. `basedOn` says which items a note, a highlight, or something that an AI wrote from several items, was made from. `history` is what you opened, played, saved or answered in the last year, also when the item is gone. `keptOwn` is what you saved or wrote on items of an account that you removed. `reading` has the passages you highlighted with your notes on them, where you stopped reading, what plays next and your playback speeds. `brief` is what you chose for the Brief and the side panel. `progress` is the project folders you follow and whether your agent may read them. `keeping` is how long you chose to keep things. `reminders` are your own, also those done in the last year. `work` is your tasks and projects: what your agents sent and what you added, with what you changed and an agent has not confirmed yet in `changes`. `calendars` has the events of each calendar as iCalendar text, with `waiting` for changes that had not reached it yet. `mail` has what you changed in your mailboxes, until when mail waits, what an AI wrote about it, and in `written` your drafts and what you sent that is not in your mailbox yet. `more` has what other parts of Counterphase keep. `choices` has which parts are on, what your agent may read and what you marked as private. `rules` is what you asked more or less of, or never, with its exceptions, and `ruleChanges` how you changed them in the last 30 days. `setup` also says which AI does what, never a key. `agents` are the agents that connected, by name, with whether you approved or muted them, never a key. `x` is who and what you follow on X, your monthly limit and what was spent, never a key. `dailyChecks` has, by item, its place, its place without learning, 1 for opened or 2 for finished, and its place without what was learnt about creators, subjects and parts of a source. Its `editions` say for each item that could be on a front page: its place, why it was not chosen (0 chosen, 1 too old, 2 most of one source, 3 most of one topic, 4 fewer points, 5 you asked for less, 6 same event, 7 not read by an AI yet, 8 made room for something new, 9 most of one creator, 10 most of one subject), its score, what learning added, its age in hours and other points.',
    items: Object.values(read('items')).map((item) => {
      const st = stateWithBrief(item.id);
      return { ...item, ...(st ? { state: st } : {}), ...(results[item.id]?.state === 'ok' ? { ai: results[item.id] } : {}) };
    }),
    notes: Object.values(read('notes')).map((note) => (briefAdded[note.id]?.day ? { ...note, briefDay: briefAdded[note.id].day } : note)),
    history: hasTable(db, 'history') ? db.prepare('SELECT id, at, data FROM history ORDER BY at DESC, id').all().map(({ id, at, data }) => ({ id, at, ...JSON.parse(data) })) : [],
    keeping: JSON.parse(db.prepare("SELECT value FROM meta WHERE key = 'limits'").get()?.value ?? 'null'),
    learning: read('ai_signals'),
    taste: hasTable(db, 'taste_links') ? { things: Object.entries(read('taste_things')).map(([id, one]) => ({ id, ...one })), links: Object.values(read('taste_links')), corrected: Object.values(read('taste_choices')) } : null,
    keptOwn: hasTable(db, 'kept_own') ? Object.entries(read('kept_own')).map(([id, one]) => ({ id, ...one })) : [],
    basedOn: hasTable(db, 'based_on') ? db.prepare('SELECT type, id, item FROM based_on ORDER BY type, id, item').all() : [],
    dailyChecks: pickChecks(read('ai_state')),
    choices: hasTable(db, 'choices') ? db.prepare("SELECT kind, id, data FROM choices WHERE kind IN ('modules', 'account', 'rule', 'mark') ORDER BY kind, id").all().map(({ kind, id, data: value }) => ({ kind, id, ...(kind === 'modules' ? { list: JSON.parse(value) } : JSON.parse(value)) })) : [],
    rules: hasTable(db, 'rules') ? Object.values(read('rules')).filter(({ what }) => what) : [],
    ruleChanges: hasTable(db, 'rule_changes') ? Object.values(read('rule_changes')).sort((a, b) => b.at - a.at) : [],
    reminders: hasTable(db, 'reminders') ? Object.values(read('reminders')).filter(({ title }) => title) : [],
    work: hasTable(db, 'work') ? readWork(openTable(db, 'work').read(), await readSetting(dataDir, AGENTS_FILE)) : [],
    messages: hasTable(db, 'messages') ? readMessages(openTable(db, 'messages').read(), await readSetting(dataDir, AGENTS_FILE)) : [],
    conversations: hasTable(db, 'ask_conversations') ? Object.values(read('ask_conversations')).sort((a, b) => b.changedAt - a.changedAt).map(pickConversation) : [],
    calendars: hasTable(db, 'calendars') ? readCalendars(read) : [],
    mail: readMail(db),
    more: readOtherTables(db),
    setup: await readSetting(dataDir, 'config.json'),
    layout: (await readSetting(dataDir, 'modules/layout.json'))?.layout ?? null,
    sources: await readSetting(dataDir, 'modules/sources.json'),
    reading: await readSetting(dataDir, 'modules/reading.json'),
    x: await readSetting(dataDir, 'modules/x.json'),
    agents: listForExport(await readSetting(dataDir, AGENTS_FILE)),
    brief: pickBrief(await readSetting(dataDir, 'modules/brief.json')),
    progress: await readSetting(dataDir, 'modules/progress.json'),
    // Not what is trending: the names of some days, made from headlines that are here themselves.
    // Only what they are called. How to sign in is nobody else's business.
    accounts: ((await readSetting(dataDir, 'modules/mail.json'))?.accounts || []).map(({ type, label }) => ({ type, label })),
  };
}

function readCalendars(read) {
  const of = (name, calendar) => Object.values(read(name)).filter((one) => one.calendar === calendar);
  return Object.values(read('calendars')).map(({ id, kind, name }) => ({
    name, kind, events: of('calendar_objects', id).map(({ text }) => text),
    waiting: of('calendar_changes', id).map(({ at, title, text, failed }) => ({ at, title, text, ...(failed ? { failed } : {}) })),
  }));
}

/** What was said and done, without what only the page and Undo need. */
const pickConversation = ({ id, at, changedAt, title, refs, turns }) => ({
  id, at, changedAt, title, items: refs,
  turns: turns.map(({ at: asked, text, answer, receipts, sources, by }) => ({ at: asked, text, answer, done: receipts.map(({ label, title: what, undone }) => ({ label, ...(what ? { title: what } : {}), ...(undone ? { undone } : {}) })), sources, ...(by ? { by } : {}) })),
});

/** What the person chose for the Brief and the side panel, without what it remembers for itself. */
function pickBrief(saved) {
  if (!saved) return null;
  const { format: _format, recent: _recent, seenAt: _seenAt, shown: _shown, runs: _runs, ...chosen } = saved;
  return chosen;
}

/** Drafts, and what the mailbox does not have yet. Not how it goes over the wire, which says nothing new. */
function readWritten(db) {
  if (!hasTable(db, 'mail_outgoing')) return [];
  return db.prepare("SELECT id, source, state, changed_at, data FROM mail_outgoing WHERE state NOT IN ('gone', 'binned') ORDER BY changed_at DESC").all()
    .map(({ changed_at: changedAt, data, ...row }) => ({ ...row, changedAt, ...JSON.parse(data) })).filter(({ isFresh, copy }) => !isFresh && copy !== 'done')
    .map(({ raw: _raw, ...mail }) => mail);
}

/** All other mail is still in the mailbox, so it is not here a second time. */
function readMail(db) {
  if (!hasTable(db, 'mail_changes')) return null;
  const readLater = hasTable(db, 'mail_read_later') ? db.prepare('SELECT id, source FROM mail_read_later ORDER BY id').all() : [];
  const parsed = ({ data, made_from: from, ...row }) => ({ ...row, ...JSON.parse(data), ...(from ? { madeFrom: JSON.parse(from) } : {}) });
  return {
    changes: db.prepare('SELECT * FROM mail_changes ORDER BY n DESC').all().map(parsed).map(({ mails, was: _was, ...change }) => ({ ...change, mails: mails.map(({ id }) => id) })),
    later: db.prepare('SELECT id, until FROM mail_later WHERE is_back = 0').all(),
    ...(readLater.length ? { readLater } : {}),
    made: db.prepare('SELECT * FROM mail_made ORDER BY id, kind').all().map(parsed),
    written: readWritten(db),
  };
}

/** In the lists above, or of no use outside Counterphase: how its feeds were checked, its search, what it removed, and what an AI said about exceptions to rules. */
const KNOWN_TABLES = ['items', 'states', 'notes', 'brief_added', 'ai_results', 'ai_signals', 'ai_state', 'taste_things', 'taste_links', 'taste_choices', 'local_labels', 'label_rules', 'label_priorities', 'history', 'based_on', 'choices', 'meta', 'feeds', 'changes', 'deleted', 'gone', 'kept_own', 'rules', 'rule_changes', 'rule_verdicts', 'reminders', 'work', 'messages', 'notifications', 'agent_events', 'ask_conversations', 'calendars', 'calendar_objects', 'calendar_changes',
  // The mailbox itself has this mail. What is in the lists is in `items`, and what the person did and an AI wrote is in `mail`.
  'mail_folders', 'mail_messages', 'mail_threads', 'mail_sent_recipients', 'mail_made', 'mail_changes', 'mail_later', 'mail_outgoing', 'mail_read_later',
  // Counts of AI requests (job, role, origin, tokens), no content. Of no use outside Counterphase; the daily totals are in Settings.
  'ai_attempts', 'ai_attempt_days'];

/** So that a new feature with a table of its own is never forgotten here. */
function readOtherTables(db) {
  const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE 'search%' AND name NOT LIKE 'mail\\_search%' ESCAPE '\\' ORDER BY name").all().map(({ name }) => String(name));
  // An empty table says nothing, so a feature that was never used adds nothing to the export.
  const rowsIn = (name) => db.prepare(`SELECT COUNT(*) AS n FROM "${name}"`).get().n;
  return Object.fromEntries(names.filter((name) => !KNOWN_TABLES.includes(name) && rowsIn(name) > 0).map((name) => [name, db.prepare(`SELECT * FROM "${name}"`).all().map((row) => {
    const { data, ...rest } = row;
    return typeof data === 'string' && /^[[{]/.test(data) ? { ...rest, ...asRecord(data) } : { ...row };
  })]));
}
function asRecord(text) {
  try {
    const value = JSON.parse(text);
    return Array.isArray(value) ? { data: value } : value;
  } catch {
    return { data: text };
  }
}

// ---- To read -------------------------------------------------------------------------------------

const oneLine = (text) => String(text || '').replace(/\s+/g, ' ').trim();
const dateOf = (at) => (at ? new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) : '');
/** A title is of somebody else, so it must not become a link or a heading. */
const plain = (text) => oneLine(text).replace(/[\\`*_[\]<>#|]/g, '\\$&');
const linkTo = ({ title, url }) => (/^https?:\/\/\S+$/i.test(url || '') ? `[${plain(title)}](<${url.replace(/[<>]/g, encodeURIComponent)}>)` : plain(title));

function notesToRead({ notes, items }) {
  const names = new Set();
  const texts = [
    ...notes.map((note) => ({ title: note.title, text: [note.body, note.userNote].filter(Boolean).join('\n\n') })),
    ...items.filter(({ state }) => state?.userNote).map((item) => ({ title: item.title, text: `${item.url ? `${item.url}\n\n` : ''}${item.state.userNote}` })),
  ];
  return texts.map(({ title, text }) => ({ name: `notes/${fileName(title, names)}`, text: `# ${oneLine(title)}\n\n${text}\n` }));
}

function savedToRead({ items, notes }) {
  const names = new Set();
  return [...items.filter(({ state }) => state?.saved), ...notes.filter(({ saved }) => saved)].map((item) => {
    const about = [oneLine(item.author), oneLine(item.sourceLabel), dateOf(item.publishedAt ?? item.createdAt), item.url].filter(Boolean).join(' · ');
    const remark = item.state?.userNote || item.userNote;
    return { name: `saved/${fileName(item.title, names)}`, text: `# ${oneLine(item.title)}\n\n${[about, remark && `Your note: ${remark}`, item.body || item.excerpt].filter(Boolean).join('\n\n')}\n` };
  });
}

/** By article or video, in the order in which they were made. */
function highlightsToRead({ reading }) {
  const groups = Map.groupBy([...(reading?.highlights || [])].sort((a, b) => a.at - b.at), ({ item }) => item);
  if (!groups.size) return [];
  const parts = [...groups.values()].map((list) => `## ${linkTo(list[0])}${list[0].source ? ` · ${plain(list[0].source)}` : ''}\n\n${list.map(({ quote, note }) => `> ${plain(quote)}\n${note ? `\n${note}\n` : ''}`).join('\n')}`);
  return [{ name: 'Highlights.md', text: `# Highlights\n\n${parts.join('\n')}` }];
}

const DID = [['answered', 'answered'], ['saved', 'saved'], ['opened', 'opened'], ['played', 'played']];
const RULES = { sender: 'Everything from', domain: 'Everything from', folder: 'Everything in' };

/** Short lists: what the person follows and chose, and what they did with items. */
function listsToRead({ history, choices, setup, sources, layout, accounts, keeping, rules, brief, progress }) {
  const list = (title, lines) => (lines.length ? `## ${title}\n\n${lines.map((line) => `- ${line}`).join('\n')}\n` : '');
  const removed = sources?.removedFeeds || [];
  const feeds = [...(setup?.feeds || []).filter(({ url }) => !removed.includes(url)), ...(sources?.feeds || [])];
  const about = [
    list('Topics you want more of', (layout?.interests || []).map(plain)), list('Topics you want less of', (layout?.less || []).map(plain)),
    list('More, less and rules', rules.map((rule) => `${plain(describeRule(rule))}${rule.unless ? `, unless ${plain(rule.unless.text)}` : ''}${rule.paused ? ' (paused)' : ''}`)),
    list('Sources', [...feeds.map((feed) => linkTo(feed)), ...(sources?.accounts || []).map(({ title, handle }) => plain([title, handle].filter(Boolean).join(' · ')))]),
    list('Project folders', (progress?.folders || []).map(({ folder }) => plain(folder))),
    list('Countdowns', (brief?.countdowns || []).map(({ name, day }) => `${plain(name)}: ${dateOf(Date.parse(`${day}T12:00`))}`)),
    list('Clocks', (brief?.clocks || []).map(({ name, zone }) => `${plain(name)} (${plain(zone)})`)),
    list('Accounts', accounts.map(({ label }) => plain(label))),
    list('Always private', choices.filter(({ kind }) => kind === 'rule').map(({ type, label, value }) => `${RULES[type] || ''} ${plain(label || value)}`.trim())),
    keeping ? list('How long things stay in the lists', [`Read mail: ${keeping.mailDays} days`, `Articles, videos and posts: ${keeping.feedDays} days`]) : '',
  ].filter(Boolean);
  const done = history.map((one) => `${dateOf(one.at)}: ${linkTo(one)}${one.sourceLabel ? ` · ${plain(one.sourceLabel)}` : ''} · ${DID.filter(([field]) => one.did?.[field]).map(([, word]) => word).join(', ')}`);
  return [
    ...(about.length ? [{ name: 'What you chose.md', text: `# What you chose\n\n${about.join('\n')}` }] : []),
    ...(done.length ? [{ name: 'History.md', text: `# What you opened, played, saved or answered\n\n${done.map((line) => `- ${line}`).join('\n')}\n` }] : []),
  ];
}

/** A page for each list would be many: one page, with what is open first. */
function remindersToRead({ reminders }) {
  const isOpen = ({ doneAt }) => !doneAt;
  const line = ({ title, note, when, repeat, doneAt }) => `- [${doneAt ? 'x' : ' '}] ${[plain(title), when && [dateOf(Date.parse(`${when.day}T12:00`)), when.time].filter(Boolean).join(' '), repeat && 'repeats', plain(note)].filter(Boolean).join(' · ')}`;
  const part = (name, some) => (some.length ? `## ${plain(name)}\n\n${some.map(line).join('\n')}\n` : '');
  const lists = [...new Set(reminders.filter(isOpen).map(({ list }) => list))];
  const parts = [...lists.map((name) => part(name, reminders.filter((one) => isOpen(one) && one.list === name))), part('Done', reminders.filter(({ doneAt }) => doneAt))].filter(Boolean);
  return parts.length ? [{ name: 'Reminders.md', text: `# Reminders\n\n${parts.join('\n')}` }] : [];
}

/** Entries that the person removed are gone for them. @param {Map<string, any>} rows @param {any} register */
function readWork(rows, register) {
  const nameOf = new Map((register?.agents || []).map(({ id, name }) => [id, name]));
  return [...shownWork(rows).values()].map(({ agent, agentName, formerAgent, ref, ...one }) => ({ ...one, ...(agent || formerAgent ? { from: nameOf.get(agent || formerAgent) || agentName } : {}), ...(ref ? { agentsId: ref } : {}) }));
}
function workToRead({ work }) {
  const isDone = ({ state }) => ['done', 'finished'].includes(state);
  const line = ({ title, when, due, project, link, from, ...one }) => `- [${isDone(one) ? 'x' : ' '}] ${[plain(title), when?.day && `${when.span === 'week' ? 'week of ' : ''}${when.day}`, due && `due ${due}`, project && plain(project), one.now && `now: ${plain(one.now)}`, one.next && `next: ${plain(one.next)}`, one.needs && `needs: ${plain(one.needs)}`, link, from && `from ${plain(from)}`].filter(Boolean).join(' · ')}`;
  const part = (name, some) => (some.length ? `## ${name}\n\n${some.map(line).join('\n')}\n` : '');
  const of = (kind) => work.filter((one) => one.kind === kind);
  const parts = [part('Tasks', of('task').filter((one) => !isDone(one))), part('Projects', of('project').filter((one) => !isDone(one))), part('Done', work.filter(isDone))].filter(Boolean);
  return parts.length ? [{ name: 'Tasks and projects.md', text: `# Tasks and projects\n\n${parts.join('\n')}` }] : [];
}

/** Messages from agents that the person has not removed. @param {Map<string, any>} rows @param {any} register */
function readMessages(rows, register) {
  const nameOf = new Map((register?.agents || []).map(({ id, name }) => [id, name]));
  return [...shownMessages(rows).values()].map(({ agent, agentName, formerAgent, ref, ...one }) => ({
    ...one,
    ...(agent || formerAgent ? { from: nameOf.get(agent || formerAgent) || agentName } : {}),
    ...(ref ? { agentsId: ref } : {}),
  }));
}
function messagesToRead({ messages = [] }) {
  if (!messages.length) return [];
  const line = ({ kind, priority, title, project, state, reply, link, from }) =>
    `- [${state}] ${[priority === 'urgent' ? 'URGENT' : '', kind, plain(title), project && plain(project), reply?.answer && `answer: ${plain(reply.answer)}`, link, from && `from ${plain(from)}`].filter(Boolean).join(' · ')}`;
  return [{ name: 'Messages.md', text: `# Messages from your agents\n\n${messages.map(line).join('\n')}\n` }];
}

/** One page for each. An answer can repeat words of a mail, so it is as plain as a title. */
function conversationsToRead({ conversations, items, notes }) {
  const names = new Set();
  const titles = new Map([...items, ...notes].map(({ id, title }) => [id, title]));
  return conversations.map(({ title, at, turns, items: refs }) => {
    const named = (text) => text.replace(/\[\[i(\d+)\]\]/g, (_all, n) => titles.get(refs[n - 1]) || 'an item');
    const parts = turns.map(({ text, answer, done }) => [`**You:** ${plain(text)}`, answer && plain(named(answer)), ...done.map(({ label, title: what }) => `- ${plain([label, what].filter(Boolean).join(': '))}`)].filter(Boolean).join('\n\n'));
    return { name: `conversations/${fileName(title, names)}`, text: `# ${oneLine(title)}\n\n${dateOf(at)}\n\n${parts.join('\n\n')}\n` };
  });
}

/** Data that this version has not opened yet. */
const hasTable = (db, name) => Boolean(db.prepare('SELECT 1 FROM sqlite_master WHERE name = ?').get(name));

/** A name that every system accepts, and that no other note has. */
function fileName(title, taken) {
  const base = title.toWellFormed().replace(/[\p{C}<>:"/\\|?*]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 80).replace(/^[. ]+|[. ]+$/g, '') || 'Note';
  const safe = /^(?:con|prn|aux|nul|com\d|lpt\d)$/i.test(base) ? `${base} note` : base;
  for (let n = 1; ; n += 1) {
    const name = `${safe}${n > 1 ? ` ${n}` : ''}.md`;
    const key = name.normalize('NFC').toLowerCase();
    if (taken.has(key)) continue;
    taken.add(key);
    return name;
  }
}

async function readSetting(dataDir, name) {
  try {
    return JSON.parse(await fs.readFile(path.join(dataDir, name), 'utf8'));
  } catch {
    return null;
  }
}
