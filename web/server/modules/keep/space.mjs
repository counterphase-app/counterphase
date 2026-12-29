/** How much each kind of thing takes, so that the person sees what clearing would give. */
import fs from 'node:fs/promises';
import path from 'node:path';

import { moduleOfItem } from '../../item-modules.mjs';
import { isKept } from './limits.mjs';

const MAX_WASTE = 0.25;
const MIN_WASTE_BYTES = 4 * 1024 * 1024;

const sizeOf = (value) => Buffer.byteLength(JSON.stringify(value));
const sum = (list) => list.reduce((total, size) => total + size, 0);

/**
 * The words are for the page. `search` is the rest of the database: what makes searching fast, and free room.
 * @param {{ db: import('node:sqlite').DatabaseSync, items: Map<string, any>, states: Map<string, any>, notes: Map<string, any> }} what
 * @returns {{ id: 'saved' | 'mail' | 'calendar' | 'feed' | 'notes' | 'history' | 'changes' | 'rules' | 'reminders' | 'work' | 'messages' | 'conversations' | 'learning' | 'search', bytes: number, count?: number }[]}
 */
export function measure({ db, items, states, notes }) {
  const groups = { saved: [], mail: [], calendar: [], feed: [] };
  for (const item of items.values()) {
    const module = moduleOfItem(item) || 'feeds';
    groups[isKept(states.get(item.id)) ? 'saved' : module in groups ? module : 'feed'].push(sizeOf(item));
  }
  const table = (name) => {
    const { bytes, count } = db.prepare(`SELECT COALESCE(SUM(LENGTH(CAST(data AS BLOB))), 0) AS bytes, COUNT(*) AS count FROM ${name}`).get();
    return { bytes: Number(bytes), count: Number(count) };
  };
  const { page_count: pages } = db.prepare('PRAGMA page_count').get();
  const { page_size: pageSize } = db.prepare('PRAGMA page_size').get();
  const ofCalendars = sum(['calendars', 'calendar_objects', 'calendar_changes'].map((name) => table(name).bytes));
  const ofMailbox = sum(['mail_messages', 'mail_made', 'mail_changes', 'mail_outgoing'].map((name) => table(name).bytes));
  const extra = { calendar: ofCalendars, mail: ofMailbox };
  const list = [
    ...Object.entries(groups).map(([id, sizes]) => ({ id, bytes: sum(sizes) + (extra[id] || 0), count: sizes.length })),
    { id: 'notes', bytes: sum([...notes.values()].map(sizeOf)), count: notes.size },
    { id: 'history', ...table('history') }, { id: 'changes', ...table('changes') },
    { id: 'rules', bytes: sum(['rules', 'rule_changes', 'rule_verdicts'].map((name) => table(name).bytes)) },
    { id: 'reminders', ...table('reminders') },
    { id: 'work', ...table('work') },
    { id: 'messages', ...table('messages') },
    { id: 'conversations', ...table('ask_conversations') },
    { id: 'learning', bytes: table('ai_signals').bytes + table('ai_state').bytes },
  ];
  const known = sum(list.map(({ bytes }) => bytes)) + table('ai_results').bytes;
  return /** @type {any} */ ([...list, { id: 'search', bytes: Math.max(0, Number(pages) * Number(pageSize) - known) }]);
}

/** A database keeps the room of what was deleted. After clearing a lot, it gives that back. */
export function giveBack(db) {
  const { freelist_count: free } = db.prepare('PRAGMA freelist_count').get();
  const { page_count: pages } = db.prepare('PRAGMA page_count').get();
  const { page_size: pageSize } = db.prepare('PRAGMA page_size').get();
  if (Number(free) * Number(pageSize) < MIN_WASTE_BYTES || Number(free) / Number(pages) < MAX_WASTE) return;
  try {
    db.exec('VACUUM');
  } catch {
    // It needs room for a moment. Without that the file only stays larger.
  }
}

/** Of a folder with everything in it. @param {string} dir @returns {Promise<number>} */
export async function folderSize(dir) {
  const files = await fs.readdir(dir, { recursive: true, withFileTypes: true }).catch(() => []);
  return sum(await Promise.all(files.filter((entry) => entry.isFile()).map((entry) => fs.stat(path.join(entry.parentPath, entry.name)).then(({ size }) => size, () => 0))));
}
