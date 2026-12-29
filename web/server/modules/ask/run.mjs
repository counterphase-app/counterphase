/** One question while it is answered: what its tools may reach, and what they did. */
import { CounterphaseError } from '../../errors.mjs';
import { markContent } from '../../mcp/tools.mjs';
import { AiError } from '../ai/errors.mjs';
import { DOES, MAX_NAMED } from './actions.mjs';
import { line } from './answer.mjs';
import { newId } from './book.mjs';
import { describeThings } from '../page/clean.mjs';
import { pickMemory, readMemory } from './memory.mjs';
import { heldIn, namedIn } from './screen.mjs';
import { ASKS_FOR_TEXT } from './texts.mjs';
import { MAX_AT_ONCE } from './tools.mjs';

/** Comms, 16 Dec 2026: one change on the page that has no name of its own, and its Undo line. */
export const ONE_CHANGE = '1 change made.';
export const CHANGE_UNDONE = 'Change undone.';
/** Words of a person who wants to be taken somewhere. */
export const ASKS_TO_GO = /\b(go|goes|open|opens|show|shows|take me|bring up|switch to|navigate|visit|jump to|pull up)\b/i;
/** What the person reads for each place, as in the page. */
const PLACE_NAMES = { brief: 'Brief', mail: 'Mail', feed: 'Feed', calendar: 'Calendar', saved: 'Saved', settings: 'Settings' };

const MAX_CALLS = 40;
const MAX_NAMED_PICTURES = 8;
const PIN_BRIEF_ACTIONS = new Set(['pin', 'unpin', 'addToBrief', 'removeFromBrief']);
/** Item text must never make Ask pin or add to today's Brief; only the person's own words in this chat can authorise it. */
const ASKED_PIN_BRIEF_RE = /\b(pin|unpin|pinned|pinning|brief|top of)\b/i;
const notFound = () => new CounterphaseError('There is no such item. Use the short names that you were given, such as i3.', 'not_found');
const archived = () => new CounterphaseError('That mail is archived, so here you can only read it. The person can move it back to the inbox.', 'conflict');
const NO_NOTE = {
  none: 'This item has too little text for a detailed note. Say so, and answer from what it has.',
  private: 'This item is private, so no note is made of it.',
  failed: 'The note could not be written, or did not match the item. Say so in one sentence. The person can ask again.',
  paused: 'The AI for notes is paused for now. Say so in one sentence.',
  off: 'There is no AI for notes. Say so in one sentence.',
};
const many = (count) => (count === 1 ? '1 item' : `${count} items`);

/**
 * @param {{ ctx: any, book: ReturnType<typeof import('./book.mjs').openConversations>, actions: any, one: import('./book.mjs').Conversation, turn: import('./book.mjs').Turn,
 *   screen: any, signal: AbortSignal, onChange: () => void, show: (step: any) => void, memoryHome?: string,
 *   view: (also: string[]) => Promise<any[]> }} parts   `view`: the newest that the agent may see, and `also`
 */
export function createRun({ ctx, book, actions, one, turn, screen, signal, onChange, show, memoryHome, view }) {
  const isOpen = (id) => !one.dropped.includes(id) && (!screen.isOnly || namedIn(screen).includes(id));
  let calls = 0;
  let hasAskedForText = false;

  /** The newest that the agent may see, and whatever this conversation is about, also when that is older. @param {string[]} [found] */
  const items = async (found = []) => (await view([...heldIn(screen), ...one.refs, ...found])).filter(({ id }) => isOpen(id));
  /** Archived mail can only be read. @param {string[]} refs @param {{ isRead?: boolean }} [options] */
  async function itemsOf(refs, { isRead = false } = {}) {
    const all = new Map((await items()).map((item) => [item.id, item]));
    const found = [...new Set(refs)].map((ref) => all.get(book.itemOf(one, ref)));
    if (found.includes(undefined)) throw notFound();
    if (!isRead && found.some(({ isAway }) => isAway)) throw archived();
    return found;
  }
  const refOf = (item) => book.refOf(one, item);
  /** One receipt for everything that a question did on the page, because Undo takes it back as a whole. */
  function noteOnPage(label, about = {}) {
    const before = turn.receipts.find((receipt) => receipt.onPage);
    if (!before) return done({ id: newId(), label, ...(label === ONE_CHANGE ? { undoLabel: CHANGE_UNDONE } : {}), ...about, onPage: true });
    // A visit and then another: the latest place, and Undo still goes back to where the person was.
    if (about.isVisit && before.isVisit) {
      before.label = label;
      return onChange();
    }
    if (about.isVisit) return onChange();
    if (label === ONE_CHANGE) {
      if (before.isVisit) Object.assign(before, { label, undoLabel: CHANGE_UNDONE, isVisit: false });
      return onChange();
    }
    if (before.label === ONE_CHANGE || before.isVisit) {
      Object.assign(before, { label, ...about, isVisit: false });
      delete before.undoLabel;
      return onChange();
    }
    if (!before.label.includes(label)) before.label = `${before.label}, ${label[0].toLowerCase()}${label.slice(1)}`;
    return onChange();
  }
  const onPage = (name, body) => ctx.request('POST', `/api/page/${name}`, { ...body, viewer: turn.viewer, key: turn.id }, 'ask');
  /** Everything that the person said themselves in this conversation. Only who they named there can be added to a mail. */
  const said = () => one.turns.map(({ text }) => text).join('\n');
  function done(receipt) {
    turn.receipts.push(receipt);
    onChange();
  }
  function card(about) {
    turn.cards.push({ id: newId(), state: 'waiting', ...about });
    onChange();
    return 'This waits for the person, who sees a button for it. Nothing has happened yet. Don’t try it in another way.';
  }

  /** Notes, highlights and reminders, with the changes counted together. A text that orders forty of them gets ten at most. */
  async function make(work) {
    if (turn.changed >= MAX_AT_ONCE) throw new CounterphaseError(`That was enough for one question: ${MAX_AT_ONCE} changes. Stop here, and ask the person whether to go on.`, 'conflict');
    turn.changed += 1;
    done(await work().catch((err) => {
      turn.changed -= 1;
      throw err;
    }));
  }

  const run = {
    actions, zone: screen.zone, writing: screen.writing, open: screen.added.length === 1 ? screen.added[0] : screen.added.length ? undefined : screen.open, refOf, items, itemsOf, make, card,
    item: async (ref, options) => (await itemsOf([ref], options))[0],
    request: (path, body) => ctx.request('POST', path, body, 'ask'),
    get: (path) => ctx.request('GET', path, undefined, 'ask'),
    checkChangeLimit() {
      if (turn.changed >= MAX_AT_ONCE) throw new CounterphaseError(`That was enough for one question: ${MAX_AT_ONCE} changes. Stop here, and ask the person whether to go on.`, 'conflict');
    },
    receipt(entry) {
      const full = { id: entry.id || newId(), ...entry };
      turn.changed += 1;
      done(full);
      return full;
    },
    async knowledgeStatus() {
      const kb = (await ctx.moduleStatus(ctx.doors.person).catch(() => ({})))?.knowledge;
      return {
        hasFolder: Boolean(kb?.folder),
        isObsidian: Boolean(kb?.isObsidian),
        isAvailable: Boolean(kb?.isAvailable),
      };
    },
    async updateWork(body) {
      if (turn.changed >= MAX_AT_ONCE) throw new CounterphaseError(`That was enough for one question: ${MAX_AT_ONCE} changes. Stop here, and ask the person whether to go on.`, 'conflict');
      const result = await actions.updateWork(body);
      if (result.receipt) {
        turn.changed += 1;
        done(result.receipt);
      }
      return result;
    },
    /** Once: a save without the text that the person asked for. The second time it is what they want. */
    lacksText() {
      if (hasAskedForText || !ASKS_FOR_TEXT.test(turn.text || '')) return false;
      hasAskedForText = true;
      return true;
    },
    /** What was written for keeping stands in the conversation too, in full. */
    wrote(text, { title = '', item = '' } = {}) {
      (turn.texts ||= []).push({ id: newId(), text, ...(title ? { title } : {}), ...(item ? { item } : {}) });
      onChange();
    },
    /** The pictures of an item that the answer can show: only of what the person has open or brought in, because showing one asks its site for it. */
    async picturesOf(item) {
      if (!run.mayFetch(item.id) || !['reading', 'mail'].includes(item.kind)) return [];
      // Without them the text is still read.
      const found = await (async () => (item.kind === 'mail' ? ctx.agentMail.pictures(item.id)
        : (await ctx.request('POST', '/api/reading/pictures', { id: item.id }, 'ask')).pictures))().catch(() => []);
      const named = (found || []).slice(0, MAX_NAMED_PICTURES).map((picture, n) => [`${refOf(item)}${n ? `:${n + 1}` : ''}`, { picture: item.id, ...picture }]);
      const others = (turn.pictures || []).filter(([name]) => !named.some(([one_]) => one_ === name));
      if (named.length) turn.pictures = [...others, ...named];
      return named.map(([name, { words = '' }]) => ({ name, words }));
    },
    /** The note that the person can ask for in the reader as well: the same job, the same checks, kept with the item. */
    async detailedNote(item, { waitMs = 1500, tries = 160 } = {}) {
      for (let n = 0; n < tries; n += 1) {
        const answer = await ctx.request('POST', '/api/ai/note', { id: item.id, retry: n === 0 }, 'person');
        if (answer.state === 'done') {
          run.read(item.id);
          run.wrote(answer.note.body, { title: item.title, item: item.id });
          return;
        }
        if (!['working', 'busy'].includes(answer.state)) throw new CounterphaseError(NO_NOTE[answer.state] || NO_NOTE.failed, 'conflict');
        await new Promise((resolve, reject) => {
          const stop = () => {
            clearTimeout(timer);
            reject(new AiError('stopped', 'Stopped.'));
          };
          const timer = setTimeout(() => {
            signal.removeEventListener('abort', stop);
            resolve(undefined);
          }, waitMs);
          signal.addEventListener('abort', stop, { once: true });
        });
      }
      throw new CounterphaseError(NO_NOTE.failed, 'conflict');
    },
    hasPage: Boolean(screen.page),
    async look(ref, as) {
      if (ref) return markContent((await onPage('look', { ref, as })).text);
      const { page } = await onPage('look', {});
      const all = new Map((await items()).map((item) => [item.id, item]));
      return markContent(describeThings(page, { nameOf: (id) => (all.has(id) ? refOf(all.get(id)) : 'an item') }));
    },
    async use(steps) {
      // Marc, 16 Dec 2026: the agent never moves the person. Going elsewhere or opening something is only for words that ask for it.
      if (steps.some(({ do: what }) => what === 'go' || what === 'open') && !ASKS_TO_GO.test(turn.text || '')) {
        throw new CounterphaseError('The person did not ask to go anywhere, so they stay where they are. Change settings with change_settings and items with their tools; go or open only when the person asks to open, show or go to something.', 'conflict');
      }
      const { done: results, didChange } = await onPage('use', { steps });
      // Comms, 16 Dec: a change on the page is named as one, never by its steps; a visit names the place, and its Undo where the person goes back to.
      const went = steps.map((step, n) => ({ ...step, isDone: /^Done/.test(results[n] || '') })).filter(({ do: what, isDone }) => what === 'go' && isDone).at(-1);
      const from = screen.place;
      if (!didChange && went && PLACE_NAMES[went.place] && from) noteOnPage(`Opened ${PLACE_NAMES[went.place]}.`, { undoLabel: `Back to ${from}.`, isVisit: true });
      else if (didChange || steps.some(({ do: what }) => ['open', 'go', 'press'].includes(what))) noteOnPage(ONE_CHANGE);
      return results.map((words, n) => `${n + 1}. ${words}`).join('\n');
    },
    async write(body, label, about) {
      const { done: results, isStopped, added, notes } = await onPage('mail', { ...body, said: said() });
      if (isStopped) throw new CounterphaseError(results.at(-1), 'conflict');
      noteOnPage(label, about);
      return [added.length ? `Added: ${added.join(', ')}.` : '', ...notes].filter(Boolean).join(' ');
    },
    say(doing) {
      turn.doing = doing;
      onChange();
    },
    /** Only what the person has open or brought in is fetched from its site. Which articles the agent reads would tell that site something. */
    mayFetch: (id) => [screen.open, screen.selection?.item, ...(screen.added || [])].includes(id),
    /** Of an article all of it, when its site gives that. Of a mail what its summary may read, and `note` says what is missing and why. @returns {Promise<{ text: string, note?: string }>} */
    async textOf(item) {
      if (item.kind === 'mail') return ctx.agentMail.text(item.id);
      // Only one that is here already. Nothing is fetched for this.
      const transcript = ['podcast', 'video'].includes(item.kind) && ctx.transcriptOf?.(item.id);
      if (transcript) return { text: [item.body, `Transcript:\n${transcript}`].filter(Boolean).join('\n\n'), note: 'These are the show notes and then the transcript.' };
      const { text = '', isPreview } = item.kind === 'reading' ? await ctx.request('POST', '/api/reading/text', { id: item.id, mayFetch: run.mayFetch(item.id) }, 'ask').catch(() => ({})) : {};
      return { text: text.length > (item.body || '').length ? text : item.body || '',
        ...(isPreview ? { note: 'This is a preview only: the site did not give the whole article. Say so. The person can open it in their browser.' } : {}) };
    },
    read(id) {
      if (!turn.sources.includes(id)) turn.sources.push(id);
    },
    /** For a note or a reminder: everything that the agent was told of, also in a list. Its words can come from any of it. If
     *  one of those becomes private, so does what was made. */
    basis: () => [...one.refs],
    /** Everything in the list on the screen that the agent may see. The person hears how much was left alone, and the agent hears nothing. */
    async wholeList() {
      const ids = screen.list?.ids || [];
      const all = new Map((await items()).map((item) => [item.id, item]));
      turn.leftAlone = (turn.leftAlone || 0) + ids.filter((id) => ctx.store.privacy.isPrivate(id)).length;
      return ids.flatMap((id) => (all.has(id) && !all.get(id).isAway ? [all.get(id)] : []));
    },
    async change(action, some, { day }) {
      if (PIN_BRIEF_ACTIONS.has(action) && !ASKED_PIN_BRIEF_RE.test(said())) {
        throw new CounterphaseError('Pin, unpin or add to today’s Brief only when the person asks you to. Suggest it instead.', 'not_allowed');
      }
      // Their titles stand in the conversation now. If one becomes private, the conversation goes.
      some.slice(0, MAX_NAMED).forEach(refOf);
      if (turn.changed + some.length > MAX_AT_ONCE) {
        const single = PIN_BRIEF_ACTIONS.has(action) ? '1 item' : '1 more item';
        return card({ kind: 'many', action, ids: some.map(({ id }) => id), title: DOES[action].before.replace('# items', some.length === 1 ? single : `${some.length} items`), ...(day ? { day } : {}) });
      }
      turn.changed += some.length;
      const receipts = await actions.change(action, some, { day, zone: screen.zone });
      receipts.forEach(done);
      return receipts.length ? `${receipts.map(({ label, count }) => `${label}: ${many(count)}`).join('. ')}. The person can undo it.` : 'That was already so. Nothing changed.';
    },
    async undoLast() {
      const last = one.turns.flatMap(({ receipts }) => receipts).findLast((receipt) => (receipt.rows?.length || receipt.undo || receipt.undos?.length) && !actions.isUndone(receipt));
      if (!last) return 'There is nothing to undo.';
      const size = last.count || 1;
      // What the person pressed themselves is only for them to take back, and a large change is large in both directions.
      if (last.isPressed || turn.changed + size > MAX_AT_ONCE) return 'Only the person can undo this, with the Undo button next to it. Tell them, and stop here.';
      turn.changed += size;
      await actions.undo(last);
      last.undone = true;
      for (const each of one.turns) for (const receipt of each.receipts) if (receipt.undoWith === last.id) receipt.undone = true;
      onChange();
      return `Undone: ${last.label}.`;
    },
    /** On the screen of the window that asked. */
    show(step, about) {
      // What is opened is fetched from its site too.
      if (step.type === 'open' && turn.receipts.some(({ opened }) => opened)) throw new CounterphaseError('One item can be open at a time. Name the others in your answer.', 'conflict');
      show(step);
      done({ id: newId(), ...about, ...(step.type === 'open' ? { opened: true } : {}) });
    },
    async memory(about) {
      turn.usedMemory = true;
      onChange();
      const found = pickMemory(await readMemory(memoryHome), about);
      return found.length ? markContent(found.join('\n\n')) : 'Nothing is remembered about that.';
    },
  };

  /** For the agent: every tool with its limits. */
  return {
    make,
    card,
    tools: (list) => list.map(({ definition, run: work }) => ({
      definition,
      async run(args) {
        if (turn.cards.some((entry) => entry.kind === 'choice' && entry.state === 'waiting')) {
          throw new CounterphaseError('Wait for the person to choose an item.', 'conflict');
        }
        if (signal.aborted) throw new AiError('stopped', 'Stopped.');
        calls += 1;
        if (calls > MAX_CALLS) throw new CounterphaseError('That was enough for one question. Answer with what you have.', 'conflict');
        const answer = await work(args, run);
        // Something can become private while its text is fetched. Then the question was stopped, and this must not arrive.
        if (signal.aborted) throw new AiError('stopped', 'Stopped.');
        return answer;
      },
    })),
  };
}
