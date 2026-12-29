/** Why someone could want more or less like an item: the likely reasons, most likely first. The first one acts at once. */
import { deriveSuggestedInterests } from '../../state/interests.js';
import { ANGLE_WORDS, FORMATS, minutesOf, sameName } from './match.js';

/** From here an item is long or short for its kind, in minutes. */
const LENGTHS = { podcast: { long: 60, short: 10 }, video: { long: 30, short: 3 }, reading: { long: 10, short: 1 } };
const MAX_REASONS = 4;
/** Anybody can have an address here, so the domain says nothing. */
const MAIL_HOSTS = /^(?:gmail|googlemail|outlook|hotmail|live|icloud|me|mac|yahoo|gmx|web|proton|protonmail|aol|posteo)\./;

/** @typedef {{ id: string, label: string, what: import('./match.js').Fact[], about?: string }} Reason */

/**
 * @param {any} item   As for `fits` in match.js
 * @param {'more' | 'less'} wish
 * @returns {Reason[]}
 */
export function findReasons(item, wish) {
  const known = { id: 'known', label: 'I knew this already', what: [{ by: 'item', value: [item.id, ...(item.alsoIn || []).map(({ id }) => id)] }] };
  if (item.kind === 'mail') return [...mailReasons(item), ...(wish === 'less' ? [known] : [])];
  const reasons = { ...sourceReasons(item), ...contentReasons(item) };
  const exact = labelReasons(item);
  if (exact.length) return [...exact.slice(0, 3), reasons.source];
  const fallback = ['topic', 'creator', 'source', 'length', 'format'].map((id) => reasons[id]).filter(Boolean);
  return wish === 'less' ? [...fallback.slice(0, MAX_REASONS - 1), known] : fallback.slice(0, MAX_REASONS);
}

/** Label combinations, ordered by specificity. They match labels exactly on subsequent items. */
export function labelReasons(item) {
  if (item.private || item.localLabel?.localOnly) return [];
  const subject = item.subjects?.[0];
  const topic = item.topic;
  const angle = ANGLE_WORDS[item.angle];
  const label = subject || topic;
  const by = subject ? 'subject' : 'labelTopic';
  return [
    ...(label && angle ? [{ id: 'story', label: `${angle} about ${label}`, what: [{ by, value: label }, { by: 'angle', value: item.angle }] }] : []),
    ...(subject ? [{ id: 'subject', label: subject, what: [{ by: 'subject', value: subject }] }] : []),
    ...(topic && (!subject || !sameName(topic, subject)) ? [{ id: 'labelTopic', label: topic, what: [{ by: 'labelTopic', value: topic }] }] : []),
  ];
}

function mailReasons({ sender = '', author = '', sourceLabel }) {
  const name = author.replace(/<[^>]*>\s*$/, '').trim() || sender || sourceLabel;
  sender ||= (author.match(/<([^<>]+)>\s*$/)?.[1] || (author.includes('@') ? author : '')).toLowerCase();
  const domain = sender.split('@')[1];
  return [
    { id: 'sender', label: name, what: [{ by: 'sender', value: sender || name, label: name }] },
    ...(domain && !MAIL_HOSTS.test(domain) ? [{ id: 'domain', label: `everything from ${domain}`, what: [{ by: 'sender', value: `@${domain}`, label: domain }] }] : []),
  ];
}

function sourceReasons({ sources, sourceLabel, author }) {
  const isNamed = author && !sameName(author, sourceLabel);
  return {
    source: { id: 'source', label: sourceLabel, what: [{ by: 'source', value: (sources || [sourceLabel])[0], label: sourceLabel }] },
    ...(isNamed ? { creator: { id: 'creator', label: author, what: [{ by: 'creator', value: author }] } } : {}),
  };
}

function contentReasons(item) {
  const [topic] = deriveSuggestedInterests([item], [], true);
  const length = LENGTHS[item.kind];
  const minutes = minutesOf(item);
  const format = { by: /** @type {const} */ ('format'), value: item.kind };
  const noun = FORMATS[item.kind]?.many;
  const ofLength = (label, fact) => ({ length: { id: 'length', label: `${label} ${noun}`, what: [format, fact] } });
  return {
    ...(topic ? { topic: { id: 'topic', label: topic, what: [{ by: 'topic', value: topic }] } } : {}),
    ...(length && minutes >= length.long ? ofLength('long', { by: 'longer', value: length.long - 1 }) : {}),
    ...(length && minutes !== undefined && minutes <= length.short && item.kind !== 'reading' ? ofLength('short', { by: 'shorter', value: length.short + 1 }) : {}),
    ...(noun ? { format: { id: 'format', label: noun, what: [format] } } : {}),
  };
}
