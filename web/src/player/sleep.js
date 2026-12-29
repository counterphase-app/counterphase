/** Stops what plays after a while, or at the end of the episode. */
export const SLEEP_MINUTES = [10, 20, 30, 45, 60];
const MINUTE = 60_000;

/** @typedef {{ endsAt: number, left: number } | { isAtEnd: true } | null} Sleep   `left` in whole minutes, as shown */

export function sleepSlice(core) {
  const { state } = core;
  const set = (sleep) => {
    state.podcast = { ...state.podcast, sleep };
    core.notify();
  };
  Object.assign(state.podcast, { sleep: /** @type {Sleep} */ (null) });

  return {
    /** @param {number | 'end' | null} after */
    setSleep(after, now = Date.now()) {
      if (core.isReadOnly()) return;
      set(after === 'end' ? { isAtEnd: true } : after ? { endsAt: now + after * MINUTE, left: after } : null);
    },

    tickSleep(now = Date.now()) {
      const { sleep, playingId } = state.podcast;
      if (!sleep?.endsAt) return;
      if (now < sleep.endsAt) {
        const left = Math.ceil((sleep.endsAt - now) / MINUTE);
        if (left !== sleep.left) set({ ...sleep, left });
        return;
      }
      set(null);
      if (!playingId) return;
      this.togglePodcastPlay(playingId);
      core.setToast('The sleep timer stopped it here', false);
      core.notify();
    },

    /** The episode is over. The next one starts, unless the person wanted to sleep by now. */
    endedPlaying() {
      if (!state.podcast.sleep?.isAtEnd) return this.playNext({ isAuto: true });
      set(null);
    },
  };
}

export const sleepLabel = (sleep) => (sleep?.isAtEnd ? 'End of episode' : sleep ? `${sleep.left} min` : 'Sleep');
