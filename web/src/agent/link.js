/**
 * The line over which agents reach this window. It is open while the person's own agent works on a question from here, and for
 * a while after an agent outside asked for something. Otherwise the line for changes of the layout tells this one to look.
 */
const WORKING_MS = 15_000;
/** One answer is often followed by the next question. */
const STAYS_MS = 45_000;
const AWAY_MS = 1500;
const HERE_MS = 20_000;

/** @param {{ store: any, call: (path: string, body?: any) => Promise<any>, page: any, hands: any, onOutside: (about: { key: string, by: string, agent: string, state: 'working' | 'done', didChange?: boolean }) => void }} parts */
export function followAgents({ store, call, page, hands, onOutside, onWrote }) {
  const read = store.peek || store.getState;
  const { viewer } = read().ask;
  let until = 0;
  let isOpen = false;
  let lookAgain = false;
  let hereAt = 0;

  const isWorking = ({ ask } = read()) => {
    return Boolean(ask.isSending || ask.awaits || ask.conversation?.isWorking);
  };
  const isWanted = () => isWorking() || Date.now() < until;

  async function doOne(one) {
    if (one.do === 'look') return page.describe();
    if (one.do === 'part') return page.part({ ref: one.ref, as: one.as });
    if (one.do === 'draft') return hands.openDraft(one.reply, { key: one.key });
    return hands.run(one.steps, { key: one.key, by: one.by });
  }
  async function take(one) {
    if (one.do === 'stream') return void hands.stream(one);
    if (one.agent) {
      until = Date.now() + STAYS_MS;
      onOutside({ key: one.key, by: one.by, agent: one.agent, state: 'working' });
    }
    const answer = await doOne(one).catch(() => null);
    await call('/api/page/answer', { viewer, n: one.n, answer });
    if (one.agent) onOutside({ key: one.key, by: one.by, agent: one.agent, state: 'done', didChange: hands.canUndo(one.key) });
    else if (answer?.didChange && one.steps?.some((step) => step.do === 'mail')) onWrote(one.key);
  }

  // A server without the page module has no line to follow.
  const isThere = () => Boolean(read().server?.page);
  async function follow({ isOnce = false } = {}) {
    if (!isThere()) return;
    if (isOpen) {
      lookAgain = true;
      return;
    }
    isOpen = true;
    let turn = Promise.resolve();
    do {
      lookAgain = false;
      try {
        const { asks } = await call(`/api/page/wait?viewer=${viewer}&wait=${isOnce && !isWanted() ? 0 : WORKING_MS}`);
        // In the order in which they came, while the line already waits for the next one.
        for (const one of asks) turn = turn.then(() => take(one)).catch(() => {});
      } catch (err) {
        if (err.code === 'access_denied') break;
        await new Promise((resolve) => setTimeout(resolve, AWAY_MS));
      }
      if (isOnce) await turn;
    } while (isWanted() || lookAgain);
    isOpen = false;
  }

  /** So that an agent outside gets the window that the person used last. */
  function here({ server } = read()) {
    if (Date.now() - hereAt < HERE_MS || document.visibilityState !== 'visible' || !server?.page) return;
    if (!server.agents?.list?.some((one) => one.state === 'approved' && one.usesPage)) return;
    hereAt = Date.now();
    void call('/api/page/here', { viewer }).catch(() => {});
  }
  for (const name of ['pointerdown', 'keydown', 'focus']) window.addEventListener(name, () => here(), { capture: true, passive: true });
  setInterval(here, HERE_MS);
  // So that the server knows this window before any agent asks.
  void follow({ isOnce: true });
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && void follow({ isOnce: true }));
  let wasThere = false;
  store.subscribe((state = read()) => {
    if (!wasThere && state.server?.page) {
      wasThere = true;
      void follow({ isOnce: true });
    }
    if (isWorking(state)) void follow();
    if (!hereAt) here(state);
  });

  return {
    /** Something is new for this page. It can be an agent that asks. */
    look: () => void follow({ isOnce: true }),
    stop(agent, key) {
      hands.stop(key);
      until = 0;
      return call('/api/page/stop', { agent });
    },
  };
}
