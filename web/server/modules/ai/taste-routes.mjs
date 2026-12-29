/**
 * “Your algorithm”: what was learnt, from which items, and what the person can do about a line. Only for the person.
 * Every change can be taken back with its `undo`, until the server stops or something becomes private.
 */
import crypto from 'node:crypto';

import { CounterphaseError } from '../../errors.mjs';
import { ACTIONS } from './forget.mjs';
import { describeLesson, forgetLesson, lessonId, signalsOf } from './habits.mjs';
import { isPersonal, subjectKey } from './names.mjs';

const MAX_LINES = 200;
const MAX_ITEMS = 5;
const MAX_NAMES = 200;
const MAX_UNDOS = 20;
const DID = { moreLikeThis: 'Asked for more', lessLikeThis: 'Asked for less', mattered: 'You said it mattered', saved: 'Saved', finished: 'Finished', read: 'Read', opened: 'Opened', later: 'Kept for later', left: 'Left at once', passed: 'Passed over', dismissed: 'Dismissed without reading' };

const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const invalid = () => new CounterphaseError('That request is not valid.', 'invalid_request');
const isGone = () => new CounterphaseError('That line is no longer there.', 'conflict');

/** @param {import('./index.mjs').Desk} desk @returns {import('../../contract.mjs').Route[]} */
export function createTasteRoutes(desk) {
  const { store, data, undos } = desk;

  // ---- What the person sees ------------------------------------------------------------------------

  /** The facts of a rule for less of this line. @param {import('./habits.mjs').Lesson} lesson */
  function factsOf({ type, key, name, sourceKey, source }) {
    const from = (value, label) => ({ by: 'source', value, label });
    if (type === 'source') return [from(key, name)];
    if (type === 'creator') return [from(sourceKey, source), { by: 'creator', value: name }];
    if (type === 'here') return [from(sourceKey, source), { by: 'topic', value: name }];
    // A rule cannot name a kind of story. "Not true" and "Forget" still work for it.
    if (type === 'topicAngle' || type === 'subjectAngle') return null;
    return [{ by: 'topic', value: name }];
  }

  function lineOf(lesson) {
    const { id, type, key, name, source, points, last, items } = lesson;
    const there = items.sort((a, b) => b.at - a.at).map((one) => ({ ...one, item: desk.items.getItem(one.id) })).filter(({ item }) => item);
    const together = type === 'subject' ? desk.taste.together(key).slice(0, 3) : [];
    return {
      id, type, name, effect: points > 0 ? 'higher' : 'lower', text: describeLesson(lesson), last, less: factsOf(lesson), count: items.length,
      ...(source ? { source } : {}), ...(together.length ? { together } : {}),
      items: there.slice(0, MAX_ITEMS).map(({ id: item, did, item: { title } }) => ({ id: item, title, did: DID[did] || 'Opened' })),
    };
  }

  function overview() {
    const subjects = [...desk.taste.subjects()].sort(([, a], [, b]) => b.items - a.items).map(([key]) => desk.taste.nameOf(key)).filter((name) => name && !isPersonal(name));
    return {
      lines: desk.lessons.all().slice(0, MAX_LINES).map(lineOf),
      about: [...desk.taste.about()].map(([key, { topic, items, read }]) => ({ id: lessonId('about', key), name: desk.taste.sourceName(key), topic, text: `${items === read ? `All ${read}` : `${items} of the ${read}`} items that an AI read. Used for items that no AI has read.` })),
      corrected: Object.entries(data.taste).sort(([, a], [, b]) => b.at - a.at).map(([id, choice]) => ({ id, type: choice.type === 'same' ? 'same' : choice.of, name: choice.name, ...(choice.source ? { source: choice.source } : {}), ...(choice.asName ? { as: choice.asName } : {}), ...(choice.topic ? { topic: choice.topic } : {}) })),
      subjects: [...new Set(subjects)].slice(0, MAX_NAMES).sort((a, b) => a.localeCompare(b, 'en')),
      paused: desk.learning.isLearningPaused() ? { until: data.learningPause.until } : null,
      off: desk.learning.isLearningOff(),
    };
  }

  const answer = (more = {}) => ({ body: { ok: true, ...more, taste: overview(), learnt: desk.lessons.list() } });

  // ---- What the person changes ---------------------------------------------------------------------

  /** Runs `work` and remembers how it was. @param {Iterable<string>} ids   Of the signals that can change */
  async function change(ids, work) {
    const touched = [...ids];
    const before = { signals: touched.map((id) => [id, structuredClone(data.signals[id])]), taste: structuredClone(data.taste), untaught: new Set(data.untaught) };
    const outcomes = Object.entries(data.checks).flatMap(([check, { places = {} }]) => touched.flatMap((id) => (places[id]?.[2] ? [[check, id, places[id][2]]] : [])));
    const marks = work() || [];
    const taught = data.untaught.filter((id) => !before.untaught.has(id));
    const undo = crypto.randomBytes(8).toString('hex');
    undos.set(undo, { signals: before.signals, outcomes, marks, taught, taste: changed(before.taste, data.taste) });
    if (undos.size > MAX_UNDOS) undos.delete(undos.keys().next().value);
    for (const mark of marks) store.markDeleted('learning', mark);
    await settle();
    if (marks.length) void store.eraseLearnt(marks);
    return answer({ undo });
  }

  /** How each record was that is different now. Undefined for one that is new. */
  const changed = (before, now) => [...new Set([...Object.keys(before), ...Object.keys(now)])].filter((id) => JSON.stringify(before[id]) !== JSON.stringify(now[id])).map((id) => [id, before[id]]);

  async function settle() {
    desk.learning.relearn();
    await desk.saved.save();
    store.touch();
  }

  /** A joined subject is in the signals under each of its names. */
  const idsOf = ({ id, type, key }) => (type === 'subject' ? desk.taste.keysOf(key).map((one) => lessonId('subject', one)) : [id]);
  const find = (id) => desk.lessons.all().find((lesson) => lesson.id === id);

  function forget({ id, actions }) {
    if (typeof id !== 'string' || ![undefined, true, false].includes(actions)) throw invalid();
    const lesson = find(id);
    const ids = lesson ? idsOf(lesson) : [id];
    const found = new Set(ids.flatMap((one) => [...signalsOf(data.signals, one).keys()]));
    // Already forgotten in another tab is fine.
    if (!found.size) return answer();
    return change(found, () => {
      if (!actions) {
        for (const one of ids) forgetLesson(data.signals, one);
        return ids;
      }
      desk.learning.forgetActions([...found]);
      return ids.map((one) => ACTIONS + one);
    });
  }

  async function undo({ undo: token }) {
    const was = typeof token === 'string' && undos.get(token);
    if (!was) throw new CounterphaseError('There is nothing to undo.', 'conflict');
    undos.delete(token);
    const taught = new Set(was.taught);
    data.untaught = data.untaught.filter((id) => !taught.has(id));
    for (const [id, signal] of was.signals) {
      const { creator, subjects, skip } = signal;
      const { creator: _creator, subjects: _subjects, skip: _skip, ...newer } = data.signals[id] || signal;
      data.signals[id] = { ...newer, ...(creator ? { creator } : {}), ...(subjects ? { subjects } : {}), ...(skip ? { skip } : {}) };
      if (!desk.learning.isLearningPaused() && !desk.learning.isLearningOff()) desk.learning.observe(id);
    }
    for (const [check, id, outcome] of was.outcomes) if (data.checks[check]?.places?.[id]) data.checks[check].places[id][2] ||= outcome;
    for (const [id, choice] of was.taste) {
      if (choice) data.taste[id] = choice;
      else delete data.taste[id];
    }
    for (const mark of was.marks) store.markDeleted('learning', mark, false);
    await settle();
    return answer();
  }

  /** It has no effect until the person changes that. What they do with items is still counted. */
  function wrong({ id, wrong: isWrong }) {
    if (typeof id !== 'string' || typeof isWrong !== 'boolean') throw invalid();
    if (!isWrong) return change([], () => { if (data.taste[id]?.type === 'wrong') delete data.taste[id]; });
    const about = [...desk.taste.about()].find(([key]) => lessonId('about', key) === id);
    const lesson = find(id);
    if (!about && !lesson) throw isGone();
    const choice = about ? { of: 'about', name: desk.taste.sourceName(about[0]), sourceKey: about[0], topic: about[1].topic }
      : { of: lesson.type, name: lesson.name, ...(lesson.type === 'source' ? { sourceKey: lesson.key } : lesson.sourceKey ? { sourceKey: lesson.sourceKey, source: lesson.source } : {}) };
    return change([], () => { data.taste[id] = { type: 'wrong', ...choice, at: desk.now() }; });
  }

  /** Two names for one subject. @param {{ name: string, as: string | null }} body */
  function same({ name, as }) {
    if (typeof name !== 'string' || !(as === null || typeof as === 'string')) throw invalid();
    const key = subjectKey(name);
    if (as === null) return change([], () => { delete data.taste[`same ${key}`]; });
    const [from, to] = [key, subjectKey(as)].map(desk.taste.sameAs);
    const names = [from, to].map(desk.taste.nameOf);
    if (!names.every(Boolean)) throw isGone();
    if (from === to) throw new CounterphaseError('These are already the same.', 'conflict');
    return change([], () => {
      // What was joined to the first name before goes along.
      for (const one of Object.values(data.taste)) if (one.type === 'same' && one.as === from) Object.assign(one, { as: to, asName: names[1] });
      data.taste[`same ${from}`] = { type: 'same', name: names[0], as: to, asName: names[1], at: desk.now() };
    });
  }

  const post = (path, act) => ({
    method: /** @type {const} */ ('POST'), path, door: /** @type {const} */ ('person'),
    async handle({ body }) {
      if (!isRecord(body)) throw invalid();
      return act(body);
    },
  });
  return [
    { method: 'GET', path: '/api/ai/taste', door: 'person', handle: async () => answer() },
    post('/api/ai/learning/forget', forget),
    post('/api/ai/learning/undo', undo),
    post('/api/ai/taste/wrong', wrong),
    post('/api/ai/taste/same', same),
  ];
}
