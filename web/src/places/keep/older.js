const DAY_MS = 86_400_000;

export const dateOf = (at) => new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(Date.now() - at > 300 * DAY_MS ? { year: 'numeric' } : {}) });

/** What the person did last with it, in a few words. @param {{ opened?: number, saved?: number, answered?: number, played?: any }} did */
export function describeUse({ opened = 0, saved = 0, answered = 0, played }) {
  const uses = [
    [answered, 'Answered'], [saved, 'Saved'], [opened, 'Opened'],
    [played?.at || 0, played?.isFinished ? 'Finished' : `Stopped at ${Math.floor((played?.positionSec || 0) / 60)} min`],
  ];
  const [at, text] = uses.reduce((last, use) => (use[0] > last[0] ? use : last));
  return at ? `${text} · ${dateOf(at)}` : '';
}
