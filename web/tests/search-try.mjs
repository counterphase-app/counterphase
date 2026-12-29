/** How often the right thing is first, and in the first three, over the questions of search-set.mjs. */

/** @param {{ question: string, title: string }[]} questions @param {(question: string) => Promise<{ title: string }[]>} find */
export async function trySearch(questions, find) {
  const rows = [];
  for (const { question, title, ...more } of questions) {
    const before = performance.now();
    const found = await find(question);
    rows.push({ question, title, ...more, place: found.findIndex((one) => one.title === title) + 1, ms: performance.now() - before });
  }
  const within = (n) => rows.filter(({ place }) => place > 0 && place <= n).length;
  const times = rows.map(({ ms }) => ms).sort((a, b) => a - b);
  return { rows, first: within(1), three: within(3), ten: within(10), typical: times[Math.floor(times.length / 2)], slowest: times.at(-1) };
}

/**
 * An AI that says what a real one said before. Picks are kept by title, because a match has another number as soon as the
 * search finds something more. @param {{ words: Record<string, any>, picks: Record<string, { title: string, why: string }[]> }} said
 */
export const replay = (said) => (request) => {
  const { questions } = JSON.parse(request.prompt);
  return { text: JSON.stringify({ items: questions.map(({ n, text, question, matches }) => (matches
    ? { n, picks: (said.picks[question] || []).map(({ title, why }) => ({ m: matches.findIndex((one) => one.title === title) + 1, why })).filter(({ m }) => m) }
    : { n, ...said.words[text] })) }) };
};
/** @param {{ m: number, why: string }[]} picks @param {{ title: string }[]} matches */
export const byTitle = (picks, matches) => picks.map(({ m, why }) => ({ title: matches[m - 1]?.title, why })).filter(({ title }) => title);
