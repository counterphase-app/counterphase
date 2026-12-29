import { tokenizeText } from '../state/interests.js';

const MAX = 3;
/** Below this only one common word is shared, which says nothing. */
const LEAST = 0.75;
const PUBLIC = ['reading', 'podcast', 'video', 'social'];
/** @type {WeakMap<object, { names: Map<string, number>, words: Map<string, number>, of: Map<string, Set<string>> }>} */
const counted = new WeakMap();

const add = (map, key) => map.set(key, (map.get(key) || 0) + 1);

/** How often each subject and each word of a title occurs. Once per list, because the panel is drawn often. */
function count(items) {
  if (counted.has(items)) return counted.get(items);
  const found = { names: new Map(), words: new Map(), of: new Map() };
  for (const item of items) {
    if (!PUBLIC.includes(item.kind)) continue;
    const words = new Set(tokenizeText(item.title).filter((word) => word.length > 3));
    found.of.set(item.id, words);
    for (const word of words) add(found.words, word);
    for (const name of item.subjects || []) add(found.names, name);
  }
  counted.set(items, found);
  return found;
}

/**
 * Other reports of the same event and mail of the same sender first. Then what is about the same subject: the rarer it is, the
 * more it says. An item that no AI has read has no subjects, so there the words of the title and the source have to do.
 * @param {any[]} items @param {any} item
 */
export function findRelated(items, item) {
  const lead = item.groupLead || item.id;
  const others = items.filter((other) => other.id !== item.id && (!other.hiddenBy || item.hiddenBy));
  const same = others.filter((other) => other.id === lead || other.groupLead === lead || (item.kind === 'mail' && other.kind === 'mail' && other.author === item.author));
  if (same.length >= MAX || !PUBLIC.includes(item.kind) || item.private) return same.slice(0, MAX);
  const { names, words, of } = count(items);
  const rarity = (map, key) => 1 / Math.log2(1 + Math.max(2, map.get(key) || 0));
  const sum = (list) => list.reduce((all, one) => all + one, 0);
  const likeness = (other) => {
    const shared = item.subjects?.length && other.subjects?.length ? item.subjects.filter((name) => other.subjects.includes(name)) : null;
    if (shared) return shared.length ? 2 + sum(shared.map((name) => rarity(names, name))) : 0;
    const common = [...(of.get(item.id) || [])].filter((word) => of.get(other.id)?.has(word));
    return common.length ? sum(common.map((word) => rarity(words, word))) + (other.sourceLabel === item.sourceLabel ? 0.2 : 0) : 0;
  };
  const alike = others.filter((other) => PUBLIC.includes(other.kind) && !other.private && !other.lowered && !same.includes(other))
    .map((other) => ({ other, value: likeness(other) })).filter(({ value }) => value >= LEAST)
    .sort((a, b) => b.value - a.value || (b.other.publishedAt || 0) - (a.other.publishedAt || 0)).map(({ other }) => other);
  return [...same, ...alike].slice(0, MAX);
}

/** Only relationships with concrete local metadata. A private note contributes only to the count. */
export function contextEvidence(items, item) {
  if (item.private || item.localLabel?.localOnly) return { related: [], privateNotes: 0 };
  const lead = item.groupLead || item.id;
  const titleWords = new Set(tokenizeText(item.title).filter((word) => word.length > 4));
  const reasonFor = (other) => {
    if (other.id === lead || other.groupLead === lead) return 'Same story';
    if (item.kind === 'mail' && other.kind === 'mail' && item.mail?.thread && item.mail.thread === other.mail?.thread) return 'Same conversation';
    if (item.kind === 'mail' && other.kind === 'mail' && item.author && item.author === other.author) return 'Same sender';
    const subject = item.subjects?.find((name) => other.subjects?.includes(name));
    if (subject) return `Shared topic · ${subject}`;
    const words = [...new Set(tokenizeText(other.title))].filter((word) => titleWords.has(word));
    return words.length >= 2 ? `Shared title words · ${words.slice(0, 3).join(', ')}` : '';
  };
  const related = [];
  let privateNotes = 0;
  for (const other of items) {
    if (other.id === item.id || other.hiddenBy || other.lowered) continue;
    const reason = reasonFor(other);
    if (!reason) continue;
    if (other.private || other.localLabel?.localOnly) {
      if (other.kind === 'note') privateNotes += 1;
      continue;
    }
    if (related.length < 5) related.push({ item: other, reason });
  }
  return { related, privateNotes };
}
