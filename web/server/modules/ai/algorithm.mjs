/** Reads the weights of the order from `server/standard/algorithm.jsonc`, the only place where they are written down. */
import fs from 'node:fs';

import { CounterphaseError } from '../../errors.mjs';

const FILE = new URL('../../standard/algorithm.jsonc', import.meta.url);

/** Every name with the lowest and highest number that makes sense. */
export const LIMITS = Object.freeze({
  evidence: {
    moreLikeThis: [1, 10], lessLikeThis: [-10, -1],
    mattered: [-10, 10], pinned: [-10, 10], addedToBrief: [-10, 10], opened: [-10, 10], read: [-10, 10], finished: [-10, 10], saved: [-10, 10], later: [-10, 10], unpinned: [-10, 10], left: [-10, 10], passed: [-10, 10], dismissed: [-10, 10],
  },
  visit: {
    wordsPerMinute: [50, 1000], readShare: [0.01, 1], finishedShare: [0.01, 1], endShare: [0.01, 1], glanceSeconds: [0, 60], leftSeconds: [0, 600],
    fullTextWords: [0, 10_000], teaserReadSeconds: [1, 3600], teaserFinishedSeconds: [1, 3600], idleSeconds: [5, 600], seenShare: [0.01, 1], seenSeconds: [0, 60],
  },
  habits: {
    sourcePoints: [0, 1000], topicPoints: [0, 1000], togetherPoints: [0, 1000], halfLifeDays: [1, 3650], leastItems: [1, 100], doubt: [0, 100],
    itemsPerDay: [1, 1000], skippedPerDay: [1, 1000], reasonPoints: [0, 1000], listPoints: [0, 1000], tellAiPoints: [0, 1000],
  },
  links: {
    creatorPoints: [0, 1000], sourceTopicPoints: [0, 1000], lowerStrength: [0, 1], subjectPoints: [0, 1000], subjectItems: [1, 100], subjectDays: [1, 100], subjectReasonPoints: [0, 1000],
    aboutItems: [1, 1000], aboutShare: [0.01, 1], aboutStrength: [0, 1],
  },
  order: { morePoints: [0, 1000], neutralScore: [0, 100], liftedScore: [0, 1000], liftedItems: [0, 50], liftedDays: [0, 30], learntShare: [0, 1], learntMost: [0, 100] },
  edition: { hours: [1, 168], dayStartsHour: [0, 12], awayMinutes: [1, 720] },
  page: {
    items: [1, 50], top: [1, 50], leastTop: [0, 50], mattersScore: [0, 1000], wantedPoints: [0, 1000], wantedPlaces: [0, 50], eventPoints: [0, 1000], mailPoints: [0, 1000],
    publisherPoints: [0, 1000], publisherMost: [0, 1000], rarePoints: [0, 1000], rareItems: [0, 100], rareHours: [1, 720], leastPerSource: [1, 50], leastPerTopic: [1, 50],
    mostPerCreator: [1, 50], mostPerSubject: [1, 50], mostPerLikedSubject: [1, 50], newPlaces: [0, 50], newPoints: [0, 1000],
  },
  people: {
    contactPoints: [0, 20], followPoints: [0, 20], favouritePoints: [0, 20], familyPoints: [0, 20],
    startedThreadPoints: [0, 20], repliedPoints: [0, 20], fastReplyBonus: [0, 5], fastReplyMinReplies: [1, 100],
    readPostPoints: [0, 20], repliedPostPoints: [0, 20],
    pinnedPoints: [0, 20], addedToBriefPoints: [0, 20], unpinnedPoints: [-10, 10],
    minItems: [1, 50], minDays: [1, 30], maxPerDay: [1, 50], halfLifeDays: [1, 3650], maxPoints: [1, 100], togetherPoints: [1, 200],
  },
});

export const stripJsonc = (text) => text.replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_, quoted) => quoted || '');

const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const refuse = (message) => {
  throw new CounterphaseError(`algorithm.jsonc cannot be used: ${message}`, 'invalid_algorithm');
};

/**
 * JSON with comments, checked completely.
 * @param {string} text
 * @returns {Record<'evidence' | 'visit' | 'habits' | 'links' | 'order' | 'edition' | 'page', Record<string, number>>}
 */
export function parseAlgorithm(text) {
  let value;
  try {
    // A comment sign inside quotes belongs to the text.
    value = JSON.parse(stripJsonc(text));
  } catch (err) {
    refuse(err.message);
  }
  if (!isRecord(value) || value.counterphase !== 1) refuse('it must start with "counterphase": 1.');
  const { counterphase: _version, ...groups } = value;
  for (const group of Object.keys(groups)) if (!Object.hasOwn(LIMITS, group)) refuse(`"${group}" is not known.`);
  for (const [group, names] of Object.entries(LIMITS)) {
    if (!isRecord(groups[group])) refuse(`"${group}" is missing.`);
    for (const name of Object.keys(groups[group])) if (!Object.hasOwn(names, name)) refuse(`"${group}.${name}" is not known.`);
    for (const [name, [least, most]] of Object.entries(names)) {
      const number = groups[group][name];
      if (typeof number !== 'number' || number < least || number > most) refuse(`"${group}.${name}" must be a number from ${least} to ${most}.`);
    }
  }
  return groups;
}

let standard = null;
/** Read once. The AI feature asks for it first, when it starts. */
export const algorithm = () => (standard ??= parseAlgorithm(fs.readFileSync(FILE, 'utf8')));
