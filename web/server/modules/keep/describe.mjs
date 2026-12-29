/** What was done, as rows of the journal and in words. */
import { isDeepStrictEqual } from 'node:util';

import { MODULES } from '../../contract.mjs';

const FIELDS = ['status', 'saved', 'pinned', 'briefDay', 'savedBucket', 'userNote', 'sectionChoice'];
const EMPTY = { status: 'active', saved: false, pinned: false, briefDay: '', savedBucket: undefined, userNote: '', sectionChoice: '' };
const STATUS = { done: 'Marked as done', later: 'Kept for later', active: 'Brought back' };
const NAMES = { mail: 'Mail', feeds: 'Articles', youtube: 'YouTube', social: 'Social', podcasts: 'Podcasts', calendar: 'Calendar', reminders: 'Reminders', notes: 'Notes', progress: 'Progress' };

function labelOf(before, after) {
  if ('status' in after) return STATUS[after.status];
  if ('saved' in after) return after.saved ? 'Saved' : 'Took out of Saved';
  if ('pinned' in after) return after.pinned ? 'Pinned to Brief' : 'Unpinned';
  if ('briefDay' in after) return after.briefDay ? 'Added to today’s Brief' : 'Removed from today’s Brief';
  if ('savedBucket' in after) return 'Moved within Saved';
  if ('sectionChoice' in after) return 'Changed section';
  return after.userNote ? (before.userNote ? 'Changed your note on' : 'Wrote a note on') : 'Deleted your note on';
}

/**
 * One row for everything that happened to several items at once.
 * @param {{ id: string, title: string, before: any, after: any }[]} changed   States
 * @returns {Omit<import('./journal.mjs').Change, 'by'>[]}
 */
export function describeItems(changed) {
  const groups = new Map();
  for (const { id, title, before, after } of changed) {
    const value = (state, field) => state?.[field] ?? EMPTY[field];
    const fields = FIELDS.filter((field) => value(before, field) !== value(after, field));
    if (!fields.length) continue;
    const pick = (state) => Object.fromEntries(fields.map((field) => [field, value(state, field)]));
    const label = labelOf(pick(before), pick(after));
    const keyed = (state) => Object.fromEntries(fields.map((field) => [`${id}:${field}`, value(state, field) ?? null]));
    const group = groups.get(label) || { kind: 'items', label, title, count: 0, before: {}, after: {}, merges: fields.every((field) => field === 'userNote') };
    Object.assign(group.before, keyed(before));
    Object.assign(group.after, keyed(after));
    group.count += 1;
    groups.set(label, group);
  }
  return [...groups.values()];
}

const wordsOf = (note) => note && { title: note.title, body: note.body, status: note.status || 'active', saved: Boolean(note.saved), pinned: Boolean(note.pinned), briefDay: note.briefDay || '', userNote: note.userNote || '' };

/** @param {{ id: string, before?: any, after?: any }} note */
export function describeNote({ id, before, after }) {
  if (isDeepStrictEqual(wordsOf(before), wordsOf(after))) return [];
  const isText = !before || !after || before.title !== after.title || before.body !== after.body;
  const [state] = isText ? [] : describeItems([{ id, title: after.title, before, after }]);
  const label = !before ? 'Wrote a note' : !after ? 'Deleted a note' : isText ? 'Changed a note' : state?.label || 'Changed a note';
  const key = `note:${id}`;
  return [{ kind: 'note', label, title: (after || before).title, before: { [key]: wordsOf(before) ?? null }, after: { [key]: wordsOf(after) ?? null }, merges: Boolean(after) && isText }];
}

/** @param {[kind: string, id: string, value: any][]} changes @param {(kind: string, id: string) => any} get @param {(id: string) => string | undefined} titleOf */
export function describeChoices(changes, get, titleOf) {
  return changes.map(([kind, id, value]) => {
    const key = `choice:${kind}:${id}`;
    const before = get(kind, id) ?? null;
    return { kind: 'choices', ...CHOICE_LABELS[kind]?.({ id, before, value, titleOf }), before: { [key]: before }, after: { [key]: value } };
  }).filter(({ label }) => label);
}

const CHOICE_LABELS = {
  modules({ before, value }) {
    const isOn = (list, id) => list?.find((one) => one.id === id)?.on ?? MODULES[id].defaultOff !== true;
    const switched = Object.keys(MODULES).filter((id) => MODULES[id].isReady !== false && isOn(before, id) !== isOn(value, id));
    if (switched.length !== 1) return { label: 'Changed the menu' };
    return { label: isOn(value, switched[0]) ? 'Switched on' : 'Switched off', title: NAMES[switched[0]] };
  },
  account: ({ value, id, titleOf }) => value && { label: value.ai === 'agent' ? 'Let your agent read' : 'Closed to your agent', title: titleOf(id) || 'an account' },
  mark: ({ id, value, titleOf }) => ({ label: value ? 'Marked as private' : 'No longer private', title: titleOf(id) }),
  rule: ({ before, value, titleOf }) => ({ label: value ? 'Always private' : 'No longer always private', title: (value || before)?.label || titleOf((value || before)?.value) || (value || before)?.value }),
};
