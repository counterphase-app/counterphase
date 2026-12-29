/** Catch up on screen asks what its favourites have been saying, and asks again when that can have changed. */
import { isCatchUp } from './catchUpOpen.js';
import { catchUpWeek } from './catchUpRound.js';

const ROUTE = '/api/ai/source-week';
/** While Catch up stays on screen, so that the server knows that it is still wanted. */
const BEAT_MS = 5 * 60_000;
/** While an answer is being written the page looks again, for about as long as a request may take. */
const LOOK_MS = 3000;
const MAX_LOOKS = 25;

export function followCatchUpWeek({ store, call }) {
  let sent = '';
  let latest = 0;
  let timer;

  async function ask(sources, looks = 0) {
    clearTimeout(timer);
    const turn = ++latest;
    try {
      const answer = await call(ROUTE, { sources });
      if (turn !== latest) return;
      store.setCatchUpWeek(answer?.summaries || {});
      if (answer?.pending && looks < MAX_LOOKS) timer = setTimeout(() => void ask(sources, looks + 1), LOOK_MS);
    } catch {
      // No sentences, and no word about it.
    }
  }

  function update(state) {
    if (!isCatchUp(state) || !state.server?.ai) {
      sent = '';
      latest += 1;
      clearTimeout(timer);
      return;
    }
    const sources = catchUpWeek(state);
    // The number goes up when the server's answers change.
    const signature = JSON.stringify([state.server.ai.sourceWeek, sources]);
    if (signature === sent) return;
    sent = signature;
    if (sources.length) void ask(sources);
  }

  setInterval(() => {
    if (!sent || document.visibilityState !== 'visible') return;
    sent = '';
    update(store.getState());
  }, BEAT_MS);
  return store.subscribe(update);
}
