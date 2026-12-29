/**
 * The conversations of the person with their agent. Counterphase keeps them, so nothing of one ends up in the sessions of
 * the agent's own program. What the agent was given about items is written down: when one of those becomes private or is
 * deleted, the conversation goes too, because an answer can repeat it.
 *
 * @typedef {{ id: string, label: string, undoLabel?: string, title?: string, count?: number, detail?: string, where?: string, rows?: number[], undo?: { path: string, body: object }, undos?: { path: string, body: object }[], undoWith?: string, undone?: boolean, isPressed?: boolean }} Receipt   `isPressed` came from a card
 * @typedef {{ id: string, kind: 'many' | 'delete' | 'rule' | 'choice' | 'setting' | 'reminder' | 'queue' | 'save-notes', row?: string, state: 'waiting' | 'done' | 'dismissed', title: string, action?: string, ids?: string[], text?: string }} Card
 * @typedef {{ id: string, text: string, title?: string, item?: string }} Written   What Ask wrote for keeping. The page shows all of it
 * @typedef {{ seq: number, type: 'open' | 'place' | 'filter', id?: string, place?: string, text?: string }} Step   For the window that asked
 * @typedef {{
 *   id: string, at: number, viewer: string, key?: string, text: string, state: 'working' | 'done' | 'stopped' | 'failed' | 'held', answer: string, doing?: string, message?: string,
 *   receipts: Receipt[], cards: Card[], texts?: Written[], pictures?: [string, import('./answer.mjs').Picture][], sources: string[], changed: number, heldScreen?: import('./screen.mjs').Screen, isResumed?: boolean, by?: string, model?: string, gone?: string, usedMemory?: boolean, leftAlone?: number, firstAt?: number, endedAt?: number, lacks?: string, later?: { at: number },
 * }} Turn
 * @typedef {{ id: string, at: number, changedAt: number, title: string, about?: string, zone?: string, refs: string[], added?: string[], names: Record<string, { title: string, kind: string }>, dropped: string[], turns: Turn[], model?: string }} Conversation
 *   `refs` are the items that the agent knows, as i1, i2 and so on, `names` what they are called, and `added` those that the person brought in. `dropped` are those that the person took out again
 */
import crypto from 'node:crypto';

import { MAX_BASIS } from '../../based-on.mjs';
import { CounterphaseError } from '../../errors.mjs';
import { clip } from '../../text.mjs';

const MAX_KEPT = 300;
/** How many items one conversation can know. All of them are written down, so that it goes when one becomes private. */
const MAX_REFS = MAX_BASIS;
const CUT_OFF = 'Counterphase closed before the answer was finished.';
export const newId = () => crypto.randomBytes(8).toString('hex');

/** @param {{ store: any, now: () => number, onChange: () => void }} options */
export function openConversations({ store, now, onChange }) {
  /** @type {Map<string, Conversation>} */
  const all = new Map(Object.entries(store.readRecords('ask_conversations')));
  for (const one of all.values()) {
    for (const turn of one.turns) if (turn.state === 'working') Object.assign(turn, { state: 'stopped', message: CUT_OFF, doing: undefined });
  }

  /** Still to be taken out of the copies. */
  const dropped = [];
  function save() {
    const kept = [...all.values()].sort((a, b) => b.changedAt - a.changedAt).slice(0, MAX_KEPT);
    for (const id of all.keys()) if (!kept.some((one) => one.id === id)) drop(id);
    store.saveRecords({ ask_conversations: Object.fromEntries(all) });
    if (dropped.length) void store.eraseConversations(dropped.splice(0)).catch(() => {});
  }
  function drop(id) {
    all.delete(id);
    dropped.push(id);
    store.setBasis('conversation', id, []);
    store.markDeleted('conversation', id);
  }

  const get = (id) => {
    const one = typeof id === 'string' ? all.get(id) : null;
    if (!one) throw new CounterphaseError('That conversation is no longer here.', 'not_found');
    return one;
  };

  return {
    get,
    has: (id) => all.has(id),
    list: () => [...all.values()].sort((a, b) => b.changedAt - a.changedAt),
    latestAbout: (item) => [...all.values()].filter(({ about }) => about === item).sort((a, b) => b.changedAt - a.changedAt)[0],

    /** @param {{ text: string, about?: string }} first */
    start({ text, about }) {
      const at = now();
      const one = { id: newId(), at, changedAt: at, title: clip(text.replace(/\s+/g, ' '), 60), ...(about ? { about } : {}), refs: [], names: {}, dropped: [], turns: [] };
      all.set(one.id, one);
      return one;
    },
    /** The short name of an item in this conversation. @param {Conversation} one @param {{ id: string, title: string, kind: string }} item */
    refOf(one, { id, title, kind, isAway }) {
      let index = one.refs.indexOf(id);
      if (index < 0) {
        if (one.refs.length >= MAX_REFS) throw new CounterphaseError('This conversation is about too many items now. Start a new one for the rest.', 'conflict');
        index = one.refs.push(id) - 1;
        one.names[id] = { title: clip(title, 200), kind };
        store.setBasis('conversation', one.id, one.refs);
      }
      // Archived mail is no item, so nobody tells when it becomes private. Then it is looked for by this.
      if (isAway) one.names[id].isAway = true;
      return `i${index + 1}`;
    },
    /** @param {Conversation} one @param {string} ref @returns {string | undefined} */
    itemOf: (one, ref) => one.refs[Number(/^\[*i(\d{1,5})\]*$/.exec(String(ref).trim())?.[1]) - 1],
    changed(one) {
      // Forgotten while its agent was still at work.
      if (!all.has(one.id)) return;
      one.changedAt = now();
      save();
      onChange();
    },
    remove(id) {
      get(id);
      drop(id);
      save();
      onChange();
    },
    /** @param {string[]} ids   Of items that are private or gone @returns {string[]} The conversations that went */
    forget(ids) {
      const gone = new Set(ids);
      const left = [...all.values()].filter(({ refs, about }) => refs.some((id) => gone.has(id)) || gone.has(about)).map(({ id }) => id);
      if (!left.length) return [];
      left.forEach(drop);
      save();
      onChange();
      return left;
    },
    save,
  };
}
