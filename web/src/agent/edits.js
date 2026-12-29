/** Taking back what an agent wrote, without losing what the person typed after it. */

/** Where two texts differ. @returns {{ from: number, gone: string, came: string }} */
export function changeBetween(a, b) {
  let from = 0;
  while (from < a.length && from < b.length && a[from] === b[from]) from += 1;
  let end = 0;
  while (end < a.length - from && end < b.length - from && a[a.length - 1 - end] === b[b.length - 1 - end]) end += 1;
  return { from, gone: a.slice(from, a.length - end), came: b.slice(from, b.length - end) };
}

/**
 * @param {string} before   What stood there @param {string} after   What the agent made of it @param {string} now   What stands there now
 * @returns {string} Without what the agent did, and with everything that the person typed since
 */
export function withoutEdit(before, after, now) {
  if (now === after) return before;
  const agent = changeBetween(before, after);
  const end = agent.from + agent.came.length;
  const back = (text, from, to) => text.slice(0, from) + agent.gone + text.slice(to);
  const person = changeBetween(after, now);
  const personEnd = person.from + person.gone.length;
  if (person.from >= end) return back(now, agent.from, end);
  const moved = person.came.length - person.gone.length;
  if (personEnd <= agent.from) return back(now, agent.from + moved, end + moved);
  // Typed on both sides of it.
  const at = agent.came ? now.indexOf(agent.came) : -1;
  if (at >= 0) return back(now, at, at + agent.came.length);
  // Typed in the middle of it: the words of the agent go, and those of the person stay.
  const from = Math.min(agent.from, person.from);
  return now.slice(0, from) + (person.from < agent.from ? '' : agent.gone) + person.came + now.slice(Math.max(end, personEnd) + moved);
}
