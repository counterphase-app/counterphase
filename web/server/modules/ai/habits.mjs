/**
 * From single items to habits: what the person does with a source or a topic, and with its parts. Only counting.
 *
 * The parts are links of the taste graph: a creator within a source, a topic within a source, a subject. A link counts
 * only the difference from its source. When somebody finishes everything from a source, its creators add nothing;
 * otherwise one action would count three times.
 *
 * Everything here is calculated from the signals, each time again. So nothing can outlive what it is based on.
 */
import crypto from 'node:crypto';

import { ANGLE_WORDS } from '../../../src/shared/moreLess/match.js';
export { ANGLE_WORDS } from '../../../src/shared/moreLess/match.js';

import { cleanLine } from '../../text.mjs';
import { algorithm } from './algorithm.mjs';
import { creatorKey, isPersonal, subjectKey } from './names.mjs';

const DAY_MS = 86_400_000;
/** So many items about a subject, also on one day, already order what is otherwise much the same. */
const EARLY_SUBJECT_ITEMS = 3;
const MAX_HABITS = 10;
const MAX_HABIT_CHARS = 60;

/**
 * @typedef {'source' | 'topic' | 'creator' | 'here' | 'subject' | 'topicAngle' | 'subjectAngle'} LessonType   `here` is a topic within one source.
 *   `topicAngle` and `subjectAngle` are a kind of story (see ANGLES in prompt.mjs) about a topic or a subject, such as rumours about a phone maker
 * @typedef {{ id: string, type: LessonType, key: string, name: string, sourceKey?: string, source?: string, points: number, counts: Record<string, number>,
 *   total: number, first: number, last: number, items: { id: string, did: string, at: number }[] }} Lesson
 * @typedef {{ creator?: string, subjects?: string[], likely?: string, angle?: string }} Parts   What else is known of an item. `creator` and `subjects`
 *   are names, `likely` is the topic of most items of its source, when no AI has read this one, and `angle` the kind of story
 */

/** The same for every client, without the address of a source, which can be private. */
export const lessonId = (type, key) => crypto.createHash('sha256').update(`${type}:${key}`).digest('hex').slice(0, 16);

/** A signal of an earlier version has only its act. */
export const didOf = ({ did, act }) => did || (act === 'read' ? 'opened' : act);

/** How a signal remembers that the person let go of one of its subjects, without the name. */
export const subjectSkip = (name) => `subject:${lessonId('subject', subjectKey(name))}`;

const partKey = (sourceKey, name) => `${sourceKey} ${name}`;
const angleKey = (key, angle) => `${key} | ${angle}`;
/** Kinds of story that say something about money or relationships. They count for no combination, only for the source. */
const PERSONAL_ANGLES = new Set(['finance', 'personal']);
const angleName = (name, angle) => `${name}: ${ANGLE_WORDS[angle]}`;
/** The line that a combination counts the difference from. */
const PARENT = { topicAngle: 'topic', subjectAngle: 'subject' };

/** Every habit that a signal says something about. None about health, religion, politics, money or relationships, whoever
 *  chose the topic: of those only the source counts. @returns {{ type: LessonType, key: string, name: string, isIn?: boolean, skip: string }[]} */
function habitsOf({ sourceKey, source, topic: named, creator, subjects = [], angle: given, skip: skips = [] }, sameAs = (key) => key) {
  const topic = named && !isPersonal(named) ? named : undefined;
  const angle = Object.hasOwn(ANGLE_WORDS, given) && !PERSONAL_ANGLES.has(given) ? given : undefined;
  const kept = [...new Map(subjects.filter((name) => !isPersonal(name)).map((name) => [sameAs(subjectKey(name)), name])).entries()];
  return [
    { type: 'source', key: sourceKey, name: source, skip: 'source' },
    ...(topic ? [{ type: 'topic', key: topic, name: topic, skip: 'topic' }, { type: 'here', key: partKey(sourceKey, topic), name: topic, isIn: true, skip: 'here' }] : []),
    ...(creator ? [{ type: 'creator', key: partKey(sourceKey, creatorKey(creator)), name: creator, isIn: true, skip: 'creator' }] : []),
    ...kept.map(([key, name]) => ({ type: 'subject', key, name, skip: subjectSkip(name) })),
    // A kind of story about a topic or a subject. Its line goes too when the person lets the topic or subject go.
    ...(angle && topic && !skips.includes('topic') ? [{ type: 'topicAngle', key: angleKey(topic, angle), name: angleName(topic, angle), parent: topic, skip: 'topicAngle' }] : []),
    ...(angle ? kept.filter(([, name]) => !skips.includes(subjectSkip(name))).map(([key, name]) => ({ type: 'subjectAngle', key: angleKey(key, angle), name: angleName(name, angle), parent: key, skip: `${subjectSkip(name)}|angle` })) : []),
  ];
}

/**
 * Let one line start again from zero. What was done with the items stays, and still counts for the other lines. The
 * name of a creator or subject goes too, because nothing else needs it.
 * @param {Record<string, import('./learning.mjs').Signal>} signals  Changed in place
 * @param {string} id
 */
export function forgetLesson(signals, id) {
  const found = signalsOf(signals, id);
  for (const signal of found.values()) {
    for (const { type, key, skip, name } of habitsOf(signal)) {
      if (lessonId(type, key) !== id) continue;
      signal.skip = [...new Set([...(signal.skip || []), skip])];
      if (type === 'creator') delete signal.creator;
      if (type === 'subject') signal.subjects = signal.subjects.filter((one) => subjectKey(one) !== subjectKey(name));
      if (!signal.subjects?.length) delete signal.subjects;
    }
  }
  return found.size > 0;
}

/** The signals behind one line. @param {Record<string, any>} signals @param {string} id @returns {Map<string, any>} */
export const signalsOf = (signals, id) => new Map(Object.entries(signals).filter(([, signal]) => habitsOf(signal).some(({ type, key }) => lessonId(type, key) === id)));

/**
 * @param {Record<string, import('./learning.mjs').Signal>} signals
 * @param {number} at
 * @param {{ wrong?: Set<string>, sameAs?: (key: string) => string, nameOf?: (key: string) => string | undefined }} [known]
 *   `wrong` are lines that the person called not true. `sameAs` joins subjects, and `nameOf` is what one is called
 */
export function learn(signals, at, { wrong = new Set(), sameAs, nameOf = () => undefined } = {}) {
  const { evidence, habits, links } = algorithm();
  // What the person said themselves may count for more than all that was only seen.
  const { mattered: _said, pinned: _pinned, addedToBrief: _added, moreLikeThis: _more, lessLikeThis: _less, ...seen } = evidence;
  const strongest = Math.max(...Object.values(seen).map(Math.abs));
  const dayOf = (at) => new Date(at).setHours(0, 0, 0, 0);
  const found = Object.entries(signals).map(([id, signal]) => ({ ...signal, id, did: didOf(signal), day: dayOf(signal.at) })).filter(({ did }) => evidence[did]);
  const explicit = Object.entries(signals).flatMap(([id, signal]) => {
    if (!signal.feedback) return [];
    const { wish, at } = signal.feedback;
    const parts = habitsOf(signal, sameAs);
    const target = ['subjectAngle', 'topicAngle', 'subject', 'topic'].map((type) => parts.find((part) => part.type === type)).find(Boolean);
    if (!target) return [];
    return [{ ...signal, id, at, day: dayOf(at), did: wish === 'more' ? 'moreLikeThis' : 'lessLikeThis', target }];
  });

  /** How many items of a source the person judged on one day. */
  const judged = new Map();
  const sourceDay = ({ sourceKey, day }) => `${day} ${sourceKey}`;
  for (const signal of found) judged.set(sourceDay(signal), (judged.get(sourceDay(signal)) || 0) + 1);
  const weightOf = (signal) => (!signal.target && evidence[signal.did] < 0 ? Math.min(1, habits.skippedPerDay / judged.get(sourceDay(signal))) : 1);

  const addTo = (days, signal) => {
    const day = days.get(signal.day) || { sum: 0, weight: 0, at: 0 };
    const weight = weightOf(signal);
    days.set(signal.day, { sum: day.sum + evidence[signal.did] * weight, weight: day.weight + weight, at: Math.max(day.at, signal.at) });
  };
  /** Older days count less, and one day never counts for more than a few items. */
  const totalOf = (days) => {
    let sum = 0;
    let weight = 0;
    for (const day of days.values()) {
      const part = Math.min(1, habits.itemsPerDay / day.weight) * 0.5 ** (Math.max(0, at - day.at) / (habits.halfLifeDays * DAY_MS));
      sum += day.sum * part;
      weight += day.weight * part;
    }
    return { sum, weight };
  };

  /** @type {Map<string, Lesson & { sources: Set<string>, days: Map<number, { sum: number, weight: number, at: number }>, usual: { sum: number, weight: number } }>} */
  const lessons = new Map();
  /** By source, what is usual there. Also from what was forgotten, or its creators would take the place of the source. */
  const usual = new Map();
  for (const signal of found) {
    if (!usual.has(signal.sourceKey)) usual.set(signal.sourceKey, new Map());
    addTo(usual.get(signal.sourceKey), signal);
  }
  const meanOf = new Map([...usual].map(([key, days]) => [key, totalOf(days)]).map(([key, { sum, weight }]) => [key, weight ? sum / weight : 0]));

  const explicitById = new Map(explicit.map(({ id, target }) => [id, target]));
  for (const signal of [...found, ...explicit]) {
    const target = explicitById.get(signal.id);
    const parts = signal.target ? [signal.target] : habitsOf(signal, sameAs).filter(({ type, key }) => target?.type !== type || target.key !== key);
    for (const { type, key, name, isIn, skip, parent } of parts) {
      if (signal.skip?.includes(skip)) continue;
      const id = `${type}:${key}`;
      if (!lessons.has(id)) {
        lessons.set(id, {
          id: lessonId(type, key), type, key, name, ...(isIn ? { sourceKey: signal.sourceKey, source: signal.source } : {}), ...(parent ? { parent } : {}), points: 0, counts: {}, total: 0, first: signal.at, last: signal.at, items: [], sources: new Set(), days: new Map(), usual: { sum: 0, weight: 0 },
        });
      }
      const lesson = lessons.get(id);
      lesson.name = (type === 'subject' && nameOf(key)) || (type === 'subjectAngle' && nameOf(parent) && angleName(nameOf(parent), key.slice(key.lastIndexOf(' | ') + 3))) || name;
      if (isIn) lesson.source = signal.source;
      lesson.total += 1;
      lesson.sources.add(signal.sourceKey);
      lesson.counts[signal.did] = (lesson.counts[signal.did] || 0) + 1;
      lesson.first = Math.min(lesson.first, signal.at);
      lesson.last = Math.max(lesson.last, signal.at);
      lesson.items.push({ id: signal.id, did: signal.did, at: signal.at });
      addTo(lesson.days, signal);
      lesson.usual.sum += meanOf.get(signal.sourceKey) * weightOf(signal);
      lesson.usual.weight += weightOf(signal);
    }
  }
  const within = (most, points) => Math.max(-most, Math.min(most, points));
  // A kind of story about a topic counts like a topic within one source, and about a subject like a subject, with no new weights.
  const MOST = { source: habits.sourcePoints, topic: habits.topicPoints, creator: links.creatorPoints, here: links.sourceTopicPoints, subject: links.subjectPoints, topicAngle: links.sourceTopicPoints, subjectAngle: links.subjectPoints };
  const isWhole = (type) => ['source', 'topic'].includes(type);
  const isSubjectLike = (type) => type === 'subject' || type === 'subjectAngle';
  /** From here a subject may order the items of one group in the Feed. For all else it needs `subjectItems` on `subjectDays`. */
  const earlyItems = Math.min(EARLY_SUBJECT_ITEMS, links.subjectItems);
  const early = new Map();
  const hasEnough = ({ type, total, counts, days }) => (isSubjectLike(type) ? total >= links.subjectItems && days.size >= links.subjectDays : total >= habits.leastItems || (isWhole(type) && counts.mattered));
  /** What is usual for the topic or subject of a combination: one action is counted only for how it differs from that. */
  const parentMean = ({ type, parent }) => {
    const of = lessons.get(`${PARENT[type]}:${parent}`);
    const { sum, weight } = of ? totalOf(of.days) : { sum: 0, weight: 0 };
    return weight ? sum / weight : 0;
  };
  /** All that is known of this topic comes from one source that has other topics too. Then it says something about that
   *  source, and counting it as a topic as well would count the same actions twice. */
  const isOfOneSource = ({ type, key, total, counts, sources }) => type === 'topic' && !counts.mattered && !counts.moreLikeThis && !counts.lessLikeThis && sources.size === 1 && judgedIn.get([...sources][0]) > total;
  /** And then this line takes the place of the topic. */
  const isForTopic = ({ type, name }) => type === 'here' && lessons.has(`topic:${name}`) && isOfOneSource(lessons.get(`topic:${name}`));
  const judgedIn = new Map();
  for (const { sourceKey } of found) judgedIn.set(sourceKey, (judgedIn.get(sourceKey) || 0) + 1);
  for (const lesson of lessons.values()) {
    const hasFeedback = lesson.counts.moreLikeThis || lesson.counts.lessLikeThis;
    const isEarly = !hasEnough(lesson) && !hasFeedback;
    if ((isEarly && !(lesson.type === 'subject' && lesson.total >= earlyItems)) || wrong.has(lesson.id) || isOfOneSource(lesson)) continue;
    const most = MOST[lesson.type];
    const { sum, weight } = totalOf(lesson.days);
    const expected = isWhole(lesson.type) ? 0 : PARENT[lesson.type] ? weight * parentMean(lesson) : (weight * lesson.usual.sum) / lesson.usual.weight;
    const strength = hasFeedback || isWhole(lesson.type) || isForTopic(lesson) || sum >= expected ? 1 : links.lowerStrength;
    const points = Math.round(within(most, (most * (sum - expected)) / ((weight + habits.doubt) * strongest)) * strength * 10) / 10 || 0;
    // Kept apart from the lesson, so that no reason, list or place knows of it.
    if (isEarly) early.set(lesson.key, points);
    else lesson.points = points;
  }

  const lessonOf = (type, key) => lessons.get(`${type}:${key}`);
  const pointsOf = (type, key) => lessonOf(type, key)?.points || 0;
  const keyOf = (name) => (sameAs ? sameAs(subjectKey(name)) : subjectKey(name));

  return {
    /** Points to add to an item. One point is worth one hour of age, so nothing can disappear because of it. Without `parts`
     *  as if there were no links. @param {string} sourceKey @param {string} [topic] @param {Parts} [parts] */
    points(sourceKey, topic, parts) {
      const whole = pointsOf('source', sourceKey) + (topic ? pointsOf('topic', topic) : 0);
      if (!parts) return within(habits.togetherPoints, whole);
      const { creator, subjects = [], likely, angle } = parts;
      const kind = Object.hasOwn(ANGLE_WORDS, angle) ? angle : undefined;
      const more = (creator ? pointsOf('creator', partKey(sourceKey, creatorKey(creator))) : 0)
        + (topic ? pointsOf('here', partKey(sourceKey, topic)) : likely ? pointsOf('topic', likely) * links.aboutStrength : 0)
        + (topic && kind ? pointsOf('topicAngle', angleKey(topic, kind)) : 0)
        // Subjects and their kinds of story together stay within what subjects may add.
        + within(links.subjectPoints, subjects.reduce((sum, name) => sum + pointsOf('subject', keyOf(name)) + (kind ? pointsOf('subjectAngle', angleKey(keyOf(name), kind)) : 0), 0));
      return within(habits.togetherPoints, whole + more);
    },

    /** Points of subjects that are not known well enough for a lesson yet. Only for the order within a group. @param {string[]} [subjects] */
    earlyPoints: (subjects = []) => within(links.subjectPoints, subjects.reduce((sum, name) => sum + (early.get(keyOf(name)) || 0), 0)),

    /** Whether the person often reads about this subject. @param {string} name */
    likesSubject: (name) => pointsOf('subject', keyOf(name)) > 0,

    /** `kind` is the item's: a post is read, not finished. @param {string} sourceKey @param {string} [topic] @param {Parts & { kind?: string }} [parts] */
    why(sourceKey, topic, { creator, subjects = [], kind } = {}) {
      const said = (word) => (kind === 'social' ? { finish: 'read', finished: 'read' }[word] || word : word);
      const all = [
        lessonOf('source', sourceKey), topic && lessonOf('topic', topic), topic && lessonOf('here', partKey(sourceKey, topic)),
        creator && lessonOf('creator', partKey(sourceKey, creatorKey(creator))),
      ];
      const best = all.filter((lesson) => lesson?.points >= habits.reasonPoints).sort((a, b) => b.points - a.points)[0];
      const verbs = Object.entries({ pinned: 'pin', addedToBrief: 'add', saved: 'save', finished: 'finish', read: 'read', opened: 'open', later: 'keep' });
      if (!best) {
        // A subject moves an item only a little, so this is never more than a last word.
        const subject = subjects.map((name) => lessonOf('subject', keyOf(name))).filter((lesson) => lesson?.points >= links.subjectReasonPoints).sort((a, b) => b.points - a.points)[0];
        const did = subject && ['finished', 'saved', 'read', 'opened'].find((one) => subject.counts[one]);
        return did ? `About ${subject.name}, like ${subject.counts[did]} ${subject.counts[did] === 1 ? 'item' : 'items'} you ${said(did)}.` : '';
      }
      const about = { source: `from ${best.name}`, topic: `about ${best.name}`, here: `about ${best.name} from ${best.source}`, creator: `by ${best.name}` }[best.type];
      const [topDid, verb] = verbs.reduce((most, next) => ((best.counts[next[0]] || 0) > (best.counts[most[0]] || 0) ? next : most));
      if (best.counts.moreLikeThis) return `You asked to see more items ${about}.`;
      if (best.counts.mattered) return `You said that an item ${about} mattered.`;
      if (topDid === 'addedToBrief') return `You often add items ${about} to today’s Brief.`;
      return `You often ${said(verb)} items ${about}.`;
    },

    /**
     * Compact public habit summary (names of public feed sources and non-personal topics only, strongest first)
     * for the agent ranking prompt. Never includes counts, dates, titles, creators, person IDs, or private/mail/calendar sources.
     */
    habits({ isPublicSource = () => true } = {}) {
      const strong = [...lessons.values()]
        // A kind of story about a topic goes as "topic: kind". Subjects, and their kinds, stay on this computer.
        .filter((lesson) => isWhole(lesson.type) || isForTopic(lesson) || lesson.type === 'topicAngle')
        .filter((lesson) => (lesson.type === 'source'
          ? isPublicSource(lesson.key)
          : [...lesson.sources].some((sourceKey) => isPublicSource(sourceKey))))
        .filter(({ points }) => Math.abs(points) >= habits.tellAiPoints)
        .sort((a, b) => Math.abs(b.points) - Math.abs(a.points));
      const cleanHabit = (name) => cleanLine(String(name || '').replace(/[\u202A-\u202E\u2066-\u2069]/g, ''), MAX_HABIT_CHARS);
      const names = (list) => [...new Set(list.map(({ name }) => cleanHabit(name)).filter(Boolean))].slice(0, MAX_HABITS);
      return { often: names(strong.filter(({ points }) => points > 0)), seldom: names(strong.filter(({ points }) => points < 0)) };
    },

    /**
     * Anonymous engagement cue ('high' | 'medium' | 'low' | null) for one creator within a public source,
     * derived only from the creator's difference from its source. Contains zero names, IDs, counts or dates.
     */
    creatorCue(sourceKey, creator) {
      if (!sourceKey || !creator) return null;
      const pts = pointsOf('creator', partKey(sourceKey, creatorKey(creator)));
      if (pts >= habits.reasonPoints) return 'high';
      if (pts >= habits.listPoints) return 'medium';
      if (pts <= -habits.listPoints) return 'low';
      return null;
    },

    /** What has an effect, strongest first. @returns {Lesson[]} */
    all: () => [...lessons.values()].filter(({ points }) => Math.abs(points) >= habits.listPoints).sort((a, b) => Math.abs(b.points) - Math.abs(a.points)),

    /** The plain list of sources and topics. */
    list() {
      return this.all().filter(({ type }) => isWhole(type)).slice(0, 50).map((lesson) => ({
        id: lesson.id, type: lesson.type, name: lesson.name, effect: lesson.points > 0 ? 'higher' : 'lower', text: describeLesson(lesson),
      }));
    },
  };
}

/** "You finished 4 of 5 and saved 1. Shown higher." @param {Lesson} lesson */
export function describeLesson({ type, counts, total, points, source }) {
  const parts = [
    ['moreLikeThis', 'asked for more on'], ['lessLikeThis', 'asked for less on'],
    ['mattered', 'marked', 'as important'], ['pinned', 'pinned'], ['addedToBrief', 'added', 'for today'], ['finished', 'finished'], ['saved', 'saved'], ['read', 'read'], ['opened', 'opened'], ['later', 'kept', 'for later'],
    ['unpinned', 'unpinned'], ['left', 'left', 'at once'], ['passed', 'passed over'], ['dismissed', 'dismissed', 'without reading'],
  ]
    .filter(([did]) => counts[did])
    .map(([did, verb, how], index) => `${verb} ${counts[did]}${index === 0 && counts[did] < total ? ` of ${total}` : ''}${how ? ` ${how}` : ''}`);
  const did = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0];
  const effect = points > 0 ? 'Shown higher.' : type === 'here' || type === 'creator' ? `Shown a little lower. The rest of ${source} is not affected.` : 'Shown a little lower, never hidden.';
  return `You ${did}. ${effect}`;
}
