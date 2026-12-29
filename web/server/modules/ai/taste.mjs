/**
 * The taste graph, as far as code can find it: who made an item, its subjects, and what a source is mostly about. An AI
 * names subjects in the call that already reads an item; what belongs together is counted here. Also what the person
 * corrected, which is the only part that is kept for itself. Everything else is calculated, each time again.
 */
import { algorithm } from './algorithm.mjs';
import { lessonId } from './habits.mjs';
import { creatorOf, isPersonal, subjectKey } from './names.mjs';

/** How many names an AI is told at most, so that one thing keeps one name. */
const MAX_NAMES = 60;
const MIN_TOGETHER = { items: 3, sources: 2 };
const YOU = 'you';

/**
 * @typedef {{ type: 'wrong', of: import('./habits.mjs').LessonType | 'about', name: string, sourceKey?: string, source?: string, topic?: string, at: number }} Wrong   The person
 *   said: not true. Its id is that of the line
 * @typedef {{ type: 'same', name: string, as: string, asName: string, at: number }} Same   Two names for one subject. Its id is `same ` and the key of the first
 */

/** What an AI said about items, counted by subject and by source. @param {{ sourceKey: string, subjects: string[], topic?: string, isRead: boolean }[]} items */
export function countSubjects(items, sameAs = (key) => key) {
  const subjects = new Map();
  const pairs = new Map();
  const sources = new Map();
  for (const { sourceKey, subjects: names, topic, isRead } of items) {
    if (isRead) {
      const source = sources.get(sourceKey) || { read: 0, topics: new Map() };
      sources.set(sourceKey, source);
      source.read += 1;
      if (topic) source.topics.set(topic, (source.topics.get(topic) || 0) + 1);
    }
    const keys = new Map(names.map((name) => [sameAs(subjectKey(name)), name]));
    for (const [key, name] of keys) {
      const subject = subjects.get(key) || { items: 0, sources: new Set(), names: new Map() };
      subjects.set(key, subject);
      subject.items += 1;
      subject.sources.add(sourceKey);
      subject.names.set(name, (subject.names.get(name) || 0) + 1);
    }
    const sorted = [...keys.keys()].sort();
    for (const [index, a] of sorted.entries()) {
      for (const b of sorted.slice(index + 1)) {
        const pair = pairs.get(`${a}\n${b}`) || { a, b, items: 0, sources: new Set() };
        pairs.set(`${a}\n${b}`, pair);
        pair.items += 1;
        pair.sources.add(sourceKey);
      }
    }
  }
  return { subjects, pairs: [...pairs.values()].filter((pair) => pair.items >= MIN_TOGETHER.items && pair.sources.size >= MIN_TOGETHER.sources), sources };
}

/** @param {import('./index.mjs').Desk} desk */
export function createTaste(desk) {
  const { data, store } = desk;
  let counted = countSubjects([]);
  /** Source -> its topic, how many items have it, and how many an AI read. @type {Map<string, { topic: string, items: number, read: number }>} */
  let about = new Map();

  const choices = () => Object.entries(data.taste);
  const sameAs = (key) => data.taste[`same ${key}`]?.as ?? key;
  const wrong = () => new Set(choices().flatMap(([id, choice]) => (choice.type === 'wrong' ? [id] : [])));
  const nameOf = (key) => {
    const names = counted.subjects.get(key)?.names;
    const joined = choices().find(([, choice]) => choice.type === 'same' && choice.as === key)?.[1].asName;
    return joined || (names && [...names].reduce((best, next) => (next[1] > best[1] ? next : best))[0]);
  };

  /** After an AI read something, and when items came, went or became private. */
  function count() {
    const items = new Map();
    for (const [id, result] of Object.entries(data.results)) {
      if (result.state !== 'ok' || desk.labels?.isSensitive(id)) continue;
      const raw = desk.items.getItem(id);
      if (!raw) continue;
      const lead = desk.items.storyLead?.(id) || id;
      if (!items.has(lead) || id === lead) items.set(lead, { sourceKey: desk.learning.sourceKey(raw), subjects: result.subjects || [], topic: result.topic, isRead: true });
    }
    counted = countSubjects([...items.values()], sameAs);
    const { aboutItems, aboutShare } = algorithm().links;
    const isWrong = wrong();
    about = new Map([...counted.sources].flatMap(([key, { read, topics }]) => {
      const [topic, most] = [...topics].reduce((best, next) => (next[1] > best[1] ? next : best), ['', 0]);
      return most >= aboutItems && most / read >= aboutShare && !isWrong.has(lessonId('about', key)) ? [[key, { topic, items: most, read }]] : [];
    }));
  }

  const isPublic = (raw) => desk.events.isPublic(raw);
  const creator = (raw, feed) => (isPublic(raw) ? creatorOf(raw.author, [feed?.title, raw.sourceLabel]) : '');
  /** Those from which something may be learnt about the person. */
  const learntFrom = ({ subjects = [], isPersonal: isMarked } = {}) => (isMarked ? [] : subjects.filter((name) => !isPersonal(name)));

  return {
    count, sameAs, nameOf, wrong, sourceName,
    about: () => about,
    subjects: () => counted.subjects,
    /** A subject, and the names that the person joined to it. @param {string} key */
    keysOf: (key) => [key, ...choices().flatMap(([id, { type, as }]) => (type === 'same' && as === key ? [id.slice('same '.length)] : []))],

    /** What learning knows of an item besides its source and topic. @param {any} raw @param {string} [topic] @returns {import('./habits.mjs').Parts} */
    partsOf(raw, topic, feed = desk.learning.feedOf(raw)) {
      if (desk.labels?.isSensitive(raw.id)) return {};
      const result = data.results[raw.id];
      const name = creator(raw, feed);
      const subjects = learntFrom(result);
      const likely = !topic && result?.state !== 'ok' && isPublic(raw) ? about.get(desk.learning.sourceKey(raw))?.topic : undefined;
      // The kind of story, as the AI that read it said. Nothing about an item marked personal.
      const angle = result?.state === 'ok' && !result.isPersonal && isPublic(raw) && result.angle ? result.angle : undefined;
      return { ...(name ? { creator: name } : {}), ...(subjects.length ? { subjects } : {}), ...(likely ? { likely } : {}), ...(angle ? { angle } : {}) };
    },

    /** Of an item, as clients see them: one name for one thing. @param {string} id @returns {string[]} */
    subjectsOf: (id) => [...new Map((data.results[id]?.subjects || []).map((name) => [sameAs(subjectKey(name)), name])).entries().map(([key, name]) => nameOf(key) || name)],

    /**
     * Names in use that fit these items, for the request to an AI: those with the same words first, then the most used.
     * A name comes from a text by a stranger, so it goes along only after it occurred in two sources.
     * @param {{ title: string, text: string }[]} batch
     */
    namesFor(batch) {
      const words = new Set(batch.flatMap(({ title, text }) => subjectKey(`${title} ${text}`).split(' ')));
      return [...counted.subjects].filter(([, { sources }]) => sources.size > 1)
        .map(([key, { items }]) => ({ key, items, fits: key.split(' ').some((word) => word.length > 2 && words.has(word)) }))
        .sort((a, b) => Number(b.fits) - Number(a.fits) || b.items - a.items || (a.key < b.key ? -1 : 1)).slice(0, MAX_NAMES).map(({ key }) => nameOf(key));
    },

    /** What often occurs together with a subject, without what says something about a person. @param {string} key */
    together: (key) => counted.pairs.filter(({ a, b }) => a === key || b === key).sort((a, b) => b.items - a.items).map(({ a, b }) => nameOf(a === key ? b : a)).filter((name) => name && !isPersonal(name)),

    /** Something became private, or a source went. A name that nothing else has must not stay in what the person corrected. */
    forgetUnused() {
      const signals = Object.values(data.signals);
      const subjects = new Set([...counted.subjects.keys(), ...signals.flatMap(({ subjects: names = [] }) => names.map(subjectKey))]);
      const creators = new Set(signals.map(({ sourceKey, creator: name }) => `${sourceKey} ${name}`));
      const isUsed = ({ type, of, name, as, sourceKey }) => {
        if (type === 'same') return subjects.has(subjectKey(name)) || subjects.has(as);
        if (sourceKey && !store.privacy.isSourceOpen(sourceKey)) return false;
        return of === 'subject' ? subjects.has(subjectKey(name)) : of === 'creator' ? creators.has(`${sourceKey} ${name}`) : true;
      };
      for (const [id, choice] of choices()) if (!isUsed(choice)) delete data.taste[id];
    },

    /**
     * The graph as two linked tables: things, and links between them with their strength. Written with every change and
     * never read back, so it is only for whoever looks at it.
     */
    tables() {
      const things = { [YOU]: { type: 'person', name: 'You' } };
      const links = {};
      const thing = (type, key, name) => {
        const id = lessonId(type, key);
        things[id] ||= { type, name };
        return id;
      };
      const link = (from, to, kind, strength, items, first = null, last = null) => { links[`${from} ${to} ${kind}`] = { from, to, kind, strength, items, first, last }; };
      for (const { type, key, name, sourceKey, source, points, total, first, last } of desk.lessons.all()) {
        if (type === 'here') link(thing('source', sourceKey, source), thing('topic', name, name), 'topic here', points, total, first, last);
        else link(YOU, thing(type, key, name), type, points, total, first, last);
        if (type === 'creator') link(thing(type, key, name), thing('source', sourceKey, source), 'in', 1, total, first, last);
      }
      for (const [key, { topic, items, read }] of about) link(thing('source', key, sourceName(key)), thing('topic', topic, topic), 'mostly about', Math.round((items / read) * 100) / 100, items);
      for (const { a, b, items } of counted.pairs) if (![a, b].some((key) => isPersonal(nameOf(key) || key))) link(thing('subject', a, nameOf(a)), thing('subject', b, nameOf(b)), 'together', items, items);
      return { taste_things: things, taste_links: links };
    },
  };

  function sourceName(key) {
    return desk.feeds.find(({ url }) => url === key)?.title || Object.values(data.signals).find((signal) => signal.sourceKey === key)?.source || 'Another source';
  }
}
