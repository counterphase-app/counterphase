/**
 * One thing plays at a time across the tabs of this server: a tab that starts playing says so, and any other that plays
 * pauses where it is and says where that was. A tab that goes on with an episode another tab had takes that place first.
 * Only tabs of the same origin in this browser hear it.
 */
export const PLAYER_CHANNEL = 'counterphase.player';

/** How long a tab taking over waits for the other one to say where it was, before it asks the server. */
const ANSWER_MS = 800;

/**
 * @param {{ getState: () => any, subscribe: Function, yieldPlayback: () => void, noteElsewhere: (id: string | null) => void, takePosition: (id: string, sec: number) => void }} store
 * @param {{ latest?: (id: string) => Promise<number | undefined>, channel?: any, now?: () => number, answerMs?: number }} [options]
 *   `latest` asks the server how far an item is
 */
export function createOtherTabs(store, { latest = async () => undefined, channel = globalThis.BroadcastChannel && new BroadcastChannel(PLAYER_CHANNEL), now = Date.now, answerMs = ANSWER_MS } = {}) {
  /** Episodes another tab has had since this one last played them. `positionSec` is null while it still plays there. */
  const behind = new Map();
  const waiting = new Map();
  let player = null;
  let playing = null;
  let startedAt = 0;
  const post = (message) => channel?.postMessage(message);
  const placeOf = (id) => player?.positionOf(id) ?? store.getState().items.find((item) => item.id === id)?.positionSec;
  const stopped = (id, more = {}) => {
    const positionSec = placeOf(id);
    if (Number.isFinite(positionSec)) post({ type: 'stopped', id, positionSec, ...more });
  };
  const take = (id, positionSec) => {
    player?.moveTo(id, positionSec);
    store.takePosition(id, positionSec);
  };

  function follow(state) {
    const { playingId } = state.podcast;
    if (playingId === playing) return;
    const before = playing;
    playing = playingId;
    if (before) stopped(before);
    if (!playingId) return;
    startedAt = now();
    post({ type: 'playing', id: playingId, at: startedAt });
  }

  function hear(data) {
    const { podcast } = store.getState();
    if (data?.type === 'playing') {
      // Two that start at the same moment must not stop each other: the later start wins.
      if (podcast.playingId && data.at >= startedAt) {
        const id = podcast.playingId;
        player?.saveNow();
        // Still waiting to hear how far another came: this tab's place is not one to pass on.
        const positionSec = behind.has(id) ? undefined : placeOf(id);
        behind.set(id, { positionSec: data.id === id ? null : positionSec ?? null });
        // Said here, with the place, and not again by `follow`.
        playing = null;
        post({ type: 'stopped', id, positionSec, takenBy: data.at });
        store.yieldPlayback();
      }
      if (podcast.playingId && data.at < startedAt) return;
      behind.set(data.id, { positionSec: null });
      if (podcast.currentId === data.id) store.noteElsewhere(data.id);
      return;
    }
    if (data?.type !== 'stopped' || !Number.isFinite(data.positionSec)) return;
    const { id, positionSec } = data;
    const answer = waiting.get(id);
    if (answer) return answer(positionSec);
    if (podcast.playingId === id) {
      // The tab this one took over from, heard late or by a tab that had not heard it start.
      if (data.takenBy === startedAt) take(id, positionSec);
      return;
    }
    behind.set(id, { positionSec });
    if (podcast.elsewhere === id) store.noteElsewhere(null);
    take(id, positionSec);
  }
  if (channel) channel.onmessage = ({ data }) => hear(data);
  let unsubscribe = () => {};

  return {
    /** @param {{ positionOf: (id: string) => number | undefined, moveTo: (id: string, sec: number) => void, saveNow: () => void }} own */
    connect(own) {
      player = own;
      playing = store.getState().podcast.playingId;
      unsubscribe = store.subscribe(follow);
    },
    /** This tab's place in it may be older than another's, so it is not to be written down. */
    isBehind: (id) => behind.has(id),
    /** Before playing: null when this tab's place is the newest, else the newest place, or a promise of it. */
    catchUp(id) {
      const known = behind.get(id);
      if (!known) return null;
      if (known.positionSec !== null) {
        behind.delete(id);
        return known.positionSec;
      }
      return new Promise((resolve) => {
        let done = false;
        const finish = (positionSec) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          waiting.delete(id);
          behind.delete(id);
          resolve(positionSec);
        };
        const timer = setTimeout(() => latest(id).then(finish, () => finish(undefined)), answerMs);
        waiting.set(id, finish);
      });
    },
    /** The person chose a place here, which makes it the newest. */
    chose(id, positionSec) {
      behind.delete(id);
      if (store.getState().podcast.playingId !== id) post({ type: 'stopped', id, positionSec });
    },
    /** Before the page goes away. */
    leave() {
      const { playingId } = store.getState().podcast;
      if (playingId) stopped(playingId);
    },
    close() {
      unsubscribe();
      channel?.close();
    },
  };
}
