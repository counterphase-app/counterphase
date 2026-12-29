/**
 * What the player keeps on the server, so that every device of the person has it: what plays next, and how fast they
 * listen to a podcast. A change is seen at once, and the answer of the server counts.
 */
const PROBLEM = 'The player could not save that. Try again in a moment.';
/** The server may answer with what it knew before the last save of this page. */
const OWN_SAVE_COUNTS_MS = 10_000;

/** @param {any} core */
export function followPlayerOnServer(core) {
  const { state, prefs } = core;
  /** @type {((path: string, body: unknown) => Promise<any>) | null} */
  let call = null;
  let sending = Promise.resolve();
  let waiting = 0;
  /** What the server had last. */
  let known = /** @type {string[]} */ ([]);
  const speeds = new Map();
  let saved = { id: '', sec: 0, at: 0 };

  const sourceOf = (item) => `${item.kind} ${item.sourceLabel}`;
  const setQueue = (queue) => {
    state.podcast = { ...state.podcast, queue };
  };

  function send(path, body, { done = () => {}, undo = () => {} } = {}) {
    if (!call) return;
    waiting += 1;
    sending = sending.then(() => call(path, body)).then((answer) => {
      // A poll asked before this answer may not know of the change, and would take it back on the page when it lands.
      const adapter = core.own.activeAdapter;
      adapter?.discardSnapshotsUpTo?.(adapter.snapshotMark());
      done(answer);
    }, () => {
      undo();
      core.setToast(PROBLEM, false);
    }).then(() => {
      waiting -= 1;
      if (!waiting) setQueue(known);
      core.notify();
    });
  }

  return {
    connect(callFeature) {
      call = callFeature;
    },

    /** @param {string[]} queue   As it should be @param {object} step   What the server has to do for that */
    changeQueue(queue, step) {
      setQueue(queue);
      send('/api/reading/queue', step, { done: (answer) => void (known = answer.queue) });
    },

    changeSpeed(item, speed) {
      const source = sourceOf(item);
      const before = item.playSpeed;
      const put = (value) => state.items.forEach((one) => sourceOf(one) === source && Object.assign(one, { playSpeed: value }));
      speeds.set(source, speed);
      put(speed);
      send('/api/reading/speed', { id: item.id, speed }, {
        done: () => speeds.get(source) === speed && speeds.delete(source),
        undo() {
          speeds.delete(source);
          put(before);
        },
      });
    },

    /** New items from the server do not yet have a speed that is on its way. */
    recallSpeeds(items) {
      for (const item of items) if (speeds.has(sourceOf(item))) item.playSpeed = speeds.get(sourceOf(item));
    },

    /** @param {{ queue?: string[] } | null} player */
    apply(player) {
      known = player?.queue || [];
      if (!waiting) setQueue(known);
      // What was in the queue of this browser before the server kept it.
      const own = prefs.get('queue', []);
      if (!own.length || !call) return;
      prefs.set('queue', []);
      for (const id of own) if (!known.includes(id) && state.items.some((item) => item.id === id)) this.changeQueue([...state.podcast.queue, id], { add: id });
    },

    savedPosition(id, positionSec, { finished = false, removed = false } = {}) {
      saved = { id, sec: Math.floor(positionSec), at: Date.now(), finished: Boolean(finished), removed: Boolean(removed) };
    },

    /** Also of an episode that is only open and does not play: an answer from before the last save must not put it back. */
    recallPosition(items) {
      const item = Date.now() - saved.at <= OWN_SAVE_COUNTS_MS && items.find(({ id }) => id === saved.id);
      if (!item) return;
      if (saved.removed) {
        item.positionSec = 0;
        delete item.positionAt;
        delete item.lastPlayedAt;
        delete item.finished;
        delete item.finishedAt;
        delete item.watched;
        return;
      }
      if (saved.finished) {
        item.positionSec = 0;
        item.finished = true;
        item.finishedAt = saved.at;
        item.lastPlayedAt = saved.at;
        return;
      }
      item.positionSec = saved.sec;
      if (saved.sec >= 1) {
        item.positionAt = saved.at;
        item.lastPlayedAt = saved.at;
        item.finished = false;
      }
    },

    /** Whether the person listened on, on another device. */
    wentOnElsewhere: (item) =>
      state.podcast.playingId !== item.id && saved.id === item.id && Date.now() - saved.at > OWN_SAVE_COUNTS_MS && Math.abs((item.positionSec || 0) - saved.sec) > 2,
  };
}
