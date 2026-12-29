import { answersShown } from './answers.js';
import { SETTING_SECTIONS, isArchivedSetting, noteOf, sectionOf, settingOf, settingsShown, valueOf } from './table.js';

const WEIGHTS = { start: 100, title: 60, synonym: 40, note: 20, section: 10 };
/** For a question that stands in the table as it was typed. */
const SAME_WORDS = 120;
const CLOSEST = 5;
/** What a question has around the words that matter. When nothing else was typed they count as any other. */
const SMALL_WORDS = new Set('a about all an and any are at be can change could did do does for from get go going happens happen has have how i if in into is it its know make many much me my mine of off on or please put set should some than that the their them then there these they this to turn up use want was way were what when where which who why will with would you your'.split(' '));

/** British and American spelling are the same here. */
const fold = (text) =>
  text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/isation\b/g, 'ization').replace(/is(e[sdr]?|ing)\b/g, 'iz$1').replace(/our\b/g, 'or').replace(/our(?=[a-z])/g, 'or').replace(/[^\p{L}\p{N}\]]+/gu, ' ').trim();

/** One letter too many, too few or different. */
function isNear(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let at = 0;
  while (at < a.length && a[at] === b[at]) at += 1;
  const rest = (text, skip) => text.slice(at + skip);
  return rest(a, 1) === rest(b, 1) || rest(a, 1) === rest(b, 0) || rest(a, 0) === rest(b, 1) || (rest(a, 2) === rest(b, 2) && a[at] === b[at + 1] && a[at + 1] === b[at]);
}

function scoreWord(word, parts) {
  let best = 0;
  for (const [where, text] of parts) {
    const words = text.split(' ');
    if (where === 'title' && words.some((entry) => entry.startsWith(word))) return WEIGHTS.start;
    const isHit = word.length < 3 ? words.some((entry) => entry.startsWith(word)) : text.includes(word);
    if (isHit) best = Math.max(best, WEIGHTS[where]);
    else if (word.length >= 4 && words.some((entry) => entry.length >= 4 && isNear(word, entry))) best = Math.max(best, WEIGHTS[where] / 2);
  }
  return best;
}

/** @typedef {{ id: string, title: string, note: string, section: string, value: string, score: number, hits: number, setting: any }} Found */

/** @returns {Found} */
function judge(state, setting, words, whole) {
  const section = placeOf(setting);
  const value = valueOf(setting, state);
  const note = noteOf(setting, state);
  const parts = [['title', fold(setting.title)], ...(setting.synonyms ?? []).map((synonym) => ['synonym', fold(synonym)]), ['note', fold(`${note} ${value}`)], ['section', fold(section)]];
  const scores = words.map((word) => scoreWord(word, parts));
  const isSame = parts.some(([where, text]) => ['title', 'synonym'].includes(where) && text === whole);
  return { id: setting.id, title: setting.title, note, section, value, setting, hits: scores.filter(Boolean).length, score: scores.reduce((sum, score) => sum + score, 0) + (isSame ? SAME_WORDS : 0) };
}

/** “Data & storage”, or “Data & storage › What is kept, and for how long”. */
function placeOf({ id, within }) {
  const section = SETTING_SECTIONS.find((entry) => entry.id === sectionOf(id)).title;
  return within ? `${section} › ${settingOf(within).title}` : section;
}

function search(state, query, shortest = 1) {
  const all = fold(query).split(' ').filter((word) => word.length >= shortest);
  const telling = all.filter((word) => !SMALL_WORDS.has(word));
  const words = telling.length ? telling : all;
  if (!words.length) return { words, found: [] };
  const answers = answersShown(state).filter(({ id, within }) => !isArchivedSetting(id, state) && !isArchivedSetting(within, state));
  const found = [...answers, ...settingsShown(state)].map((setting) => judge(state, setting, words, all.join(' ')));
  return { words, found: found.sort((a, b) => b.hits - a.hits || b.score - a.score) };
}

/** Every word has to match somewhere, apart from the small words of a question. @returns {Found[]} */
export function findSettings(state, query) {
  const { words, found } = search(state, query);
  return found.filter(({ hits }) => hits === words.length);
}

/** For when nothing matches every word: what has the most of them. @returns {Found[]} */
export const findClosest = (state, query) => search(state, query, 3).found.filter(({ hits }) => hits).slice(0, CLOSEST);
