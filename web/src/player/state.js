import { isMediaInProgress } from '../places/saved/inProgress.js';
import { keepScreenPlace } from '../shared/archivePlace.js';
import { MAX_UNDO } from '../shared/itemActions.js';
import { isVideoItem } from '../shared/itemType.js';
import { chaptersOf } from './chapters.js';
import { playableOf, playerItem, youtubeId } from './playable.js';
import { followPlayerOnServer } from './sync.js';
import { TRANSCRIPT_CONSENT } from './transcript-request.js';
import { openYouTubeWindow } from './youtubeWindow.js';

export const SPEEDS = [0.8, 1, 1.25, 1.5, 1.75, 2];

const MAX_REMEMBERED = 100;
/** So far into a chapter, the key for the previous one goes to its beginning. */
const INTO_CHAPTER_SEC = 4;

/** A podcast or channel can have its own. */
export const speedOf = (state, item) => item?.playSpeed || state.podcast.speed;

export function playerSlice(core) {
  const { state, isServer, prefs } = core;
  const modeOf = () => ({ isServerMode: isServer });
  const playableItem = (id) => {
    const item = id && playerItem(state, id);
    return playableOf(item, modeOf()) ? item : null;
  };
  const without = (id) => state.podcast.queue.filter((queued) => queued !== id);
  const server = isServer ? followPlayerOnServer(core) : null;
  const privateVideoPositions = new Map();

  /** @param {string[]} queue @param {{ add: string, isNext?: boolean } | { remove: string[] }} step */
  function setQueue(queue, step) {
    if (server) return server.changeQueue(queue, step);
    state.podcast = { ...state.podcast, queue };
    prefs.set('queue', queue);
  }

  core.applyPlayer = (player) => server?.apply(player);
  core.wentOnElsewhere = (item) => Boolean(server?.wentOnElsewhere(item));

  /** The server remembers positions, but not how long a video is. This browser does, so that it can say how much is left. */
  core.recallPlayed = (items) => {
    const played = prefs.get('played', {});
    server?.recallSpeeds(items);
    server?.recallPosition(items);
    for (const item of items) {
      if (isVideoItem(item) && item.positionSec && played[item.id]) item.durationSec ||= played[item.id];
    }
    return items;
  };

  /** Closing the player saves the position. Of an item just marked as played or removed, that one save is left out. */
  let forgotten = null;

  /** Forgets that these were played, and how far. */
  core.forgetPlayed = async (items) => {
    const current = items.find((item) => item.id === state.podcast.currentId);
    if (current) {
      state.podcast = { ...state.podcast, playingId: null, playOrigin: null, autoPlayed: false, currentId: null };
      forgotten = current.id;
    }
    const played = { ...prefs.get('played', {}) };
    for (const item of items) {
      item.positionSec = 0;
      for (const field of ['positionAt', 'lastPlayedAt', 'finished', 'finishedAt', 'watched']) delete item[field];
      delete played[item.id];
    }
    prefs.set('played', played);
    const last = current || items[0];
    if (last) server?.savedPosition(last.id, 0, { removed: true });
    core.notify();
    if (!isServer) return core.persist();
    await Promise.all(items.map(({ id }) => core.own.activeAdapter.callFeature('/api/sources/history', { id, action: 'remove' }).catch(() => {})));
  };

  Object.assign(state, {
    podcast: {
      playingId: /** @type {string | null} */ (null),
      playOrigin: /** @type {'person' | 'auto' | null} */ (null),
      autoPlayed: false,
      speed: SPEEDS.includes(prefs.get('speed', 1)) ? prefs.get('speed', 1) : 1,
      // The rest is only for real playback in `counterphase serve`.
      currentId: /** @type {string | null} */ (null),
      seekId: /** @type {string | null} */ (null),
      seekSeq: 0,
      loading: false,
      /** @type {Record<string, { startSec: number, title: string }[]>} */
      chapters: {},
      /** @type {Record<string, { startSec: number, title: string }[]>} */
      embedChapters: {},
      publisherTranscript: null,
      problem: /** @type {string | null} */ (null),
      /** The id of what another tab paused here by starting to play, until it plays here again. */
      elsewhere: /** @type {string | null} */ (null),
      /** What plays after this, in order. */
      queue: /** @type {string[]} */ (isServer ? [] : prefs.get('queue', [])),
      /** True when a video is minimised to the audio bar. */
      videoMinimised: false,
      /** True when the person sent the video to the mini player while its item stays open (Test 7, B4). */
      videoInMini: false,
      /** Where the person was before clicking Expand on the side-panel video widget, so they have a way back. */
      videoExpandedFrom: null,
      linkedVideo: null,
      /** YouTube videos open in a window of the browser, not in the page. */
      youtubeInWindow: prefs.get('youtubeInWindow', false) === true,
    },
  });

  core.showPlayerView = ({ playSpeed }) => {
    state.podcast = { ...state.podcast, speed: playSpeed };
    prefs.set('speed', playSpeed);
  };

  /** Of what is open, or else of what plays. */
  function speedNow() {
    const playing = playableItem(state.selectedId) || playableItem(state.podcast.currentId);
    return { playing, speed: speedOf(state, playing) };
  }

  return {
    connectPlayer: (call) => server?.connect(call),
    savedPosition: (id, positionSec, details) => server?.savedPosition(id, positionSec, details),

    openVideoLink(address, { title = 'YouTube video', isNarrow = false } = {}) {
      const videoId = youtubeId(address);
      if (!videoId || !isServer || core.isReadOnly()) return null;
      const parent = core.getState().selectedItem;
      const stored = state.items.find(item => {
        if (!isVideoItem(item) || (item.private && item.id !== parent?.id)) return false;
        const playable = playableOf(item, modeOf());
        return playable?.by === 'youtube' && playable.src === videoId;
      });
      if (stored) {
        core.actions.openInPlace(stored.id, { isNarrow });
        return stored.id;
      }
      const id = `linked-youtube-${videoId}`;
      const previous = state.podcast.linkedVideo;
      const isPrivate = Boolean(parent?.private || parent?.localLabel?.localOnly || parent?.kind === 'mail');
      if (previous?.id !== id || state.podcast.currentId !== id) {
        const recalled = isPrivate ? privateVideoPositions.get(id) : prefs.get('linkedVideoPositions', {})[id];
        const linkedVideo = {
          id, kind: 'video', title, sourceLabel: 'YouTube', sourceUrl: address, private: isPrivate,
          positionSec: recalled?.positionSec || 0, durationSec: recalled?.durationSec || 0, watched: Boolean(recalled?.watched),
          linkedFrom: parent?.id || null,
        };
        state.podcast = {
          ...state.podcast, linkedVideo, currentId: id, playingId: null, playOrigin: null, autoPlayed: false,
          videoMinimised: false, loading: false, problem: null,
        };
      } else {
        previous.private ||= isPrivate;
        previous.linkedFrom = parent?.id || previous.linkedFrom;
      }
      core.notify();
      return id;
    },

    rememberLinkedVideo(item, positionSec, watched) {
      const { id, durationSec } = item;
      const progress = { positionSec, durationSec, watched: Boolean(watched || item.watched) };
      if (item.private) {
        privateVideoPositions.delete(id);
        privateVideoPositions.set(id, progress);
        if (privateVideoPositions.size > MAX_REMEMBERED) privateVideoPositions.delete(privateVideoPositions.keys().next().value);
        return;
      }
      const { [id]: _before, ...others } = prefs.get('linkedVideoPositions', {});
      const kept = Object.entries(others).slice(-(MAX_REMEMBERED - 1));
      prefs.set('linkedVideoPositions', Object.fromEntries([...kept, [id, progress]]));
    },

    /** A YouTube video in its own window, from where the person got to. What played it in the page pauses. */
    playInWindow(id) {
      const item = playableItem(id);
      const playable = item && playableOf(item, modeOf());
      if (core.isReadOnly() || playable?.by !== 'youtube') return;
      openYouTubeWindow(playable.src, item);
      if (state.podcast.playingId === id) this.togglePodcastPlay(id);
    },

    setYouTubeInWindow(on) {
      if (core.isReadOnly()) return;
      state.podcast = { ...state.podcast, youtubeInWindow: Boolean(on) };
      prefs.set('youtubeInWindow', Boolean(on));
      core.notify();
    },

    togglePodcastPlay(id = state.selectedId, { isAuto = false, auto = false } = {}) {
      if (core.isReadOnly()) return;
      const item = playableItem(id);
      if (!item) return;
      // What the person starts, when they asked for a window. What goes on by itself may not open one.
      if (!isAuto && !auto && state.podcast.youtubeInWindow && state.podcast.currentId !== id
        && playableOf(item, modeOf()).by === 'youtube') return this.playInWindow(id);
      if (state.podcast.queue.includes(id)) setQueue(without(id), { remove: [id] });
      const playingId = state.podcast.playingId === id ? null : id;
      if (playingId === forgotten) forgotten = null;
      if (playingId) core.recordLibraryHistory?.(item);
      const flag = auto || isAuto;
      const playOrigin = playingId ? (flag === 'keep' ? state.podcast.playOrigin : flag ? 'auto' : 'person') : null;
      const autoPlayed = Boolean(playingId && playOrigin === 'auto');
      const videoMinimised = state.podcast.currentId === id ? state.podcast.videoMinimised : false;
      const videoInMini = state.podcast.currentId === id ? state.podcast.videoInMini : false;
      state.podcast = { ...state.podcast, playingId, playOrigin, autoPlayed, currentId: id, videoMinimised, videoInMini, problem: null, loading: false,
        elsewhere: playingId === state.podcast.elsewhere ? null : state.podcast.elsewhere };
      core.notify();
    },

    /** Another tab started to play: pause here and keep the place. */
    yieldPlayback() {
      const { playingId } = state.podcast;
      if (!playingId) return;
      state.podcast = { ...state.podcast, playingId: null, playOrigin: null, autoPlayed: false, loading: false, elsewhere: playingId };
      core.notify();
    },

    /** @param {string | null} id   What plays in another tab, of what this one has in its player */
    noteElsewhere(id) {
      if (state.podcast.elsewhere === id) return;
      state.podcast = { ...state.podcast, elsewhere: id };
      core.notify();
    },
    /** How far another tab came. That tab has written it down. */
    takePosition(id, positionSec) {
      const item = playerItem(state, id);
      if (!item || item.positionSec === positionSec) return;
      item.positionSec = positionSec;
      state.podcast = { ...state.podcast };
      core.notify();
    },

    seekPodcast(id, seconds) {
      if (core.isReadOnly()) return;
      const item = playableItem(id);
      if (!item || !Number.isFinite(seconds)) return;
      // Some real feeds leave out the length. The player corrects the position when it knows more.
      const max = item.durationSec || (isServer ? Infinity : 0);
      item.positionSec = Math.max(0, Math.min(max, isServer ? seconds : Math.round(seconds)));
      if (item.positionSec >= 1) {
        const now = Date.now();
        item.positionAt = now;
        item.lastPlayedAt = now;
        if (!(item.durationSec > 0) || item.positionSec < item.durationSec * 0.95) item.finished = false;
      }
      if (isServer) state.podcast = { ...state.podcast, seekId: id, seekSeq: state.podcast.seekSeq + 1 };
      else core.persist();
      core.notify();
    },

    skipPodcast(id, deltaSec) {
      if (core.isReadOnly()) return;
      const item = playableItem(id);
      if (!item) return;
      this.seekPodcast(id, (item.positionSec || 0) + deltaSec);
    },

    /** To the start of the next chapter, or of this one or the one before. */
    stepChapter(id, direction) {
      const item = playableItem(id);
      const starts = item ? chaptersOf(state, item).map(({ startSec }) => startSec) : [];
      if (!starts.length) return;
      const position = item.positionSec || 0;
      const target = direction > 0 ? starts.find((sec) => sec > position + 0.5) : starts.findLast((sec) => sec < position - INTO_CHAPTER_SEC) ?? 0;
      if (target !== undefined) this.seekPodcast(id, target);
    },

    cyclePodcastSpeed() {
      const { playing, speed } = speedNow();
      this.setPlaySpeed(playing?.id, SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]);
    },

    /** Slower or faster, without starting again at the end. */
    stepPodcastSpeed(delta) {
      const { playing, speed } = speedNow();
      this.setPlaySpeed(playing?.id, SPEEDS[SPEEDS.indexOf(speed) + delta]);
    },

    /** How fast this podcast or channel plays, from now on. */
    setPlaySpeed(id, speed) {
      const item = server && state.items.find(entry => entry.id === id) && playableItem(id);
      if (!item) return this.setPodcastSpeed(speed);
      if (core.isReadOnly() || !SPEEDS.includes(speed)) return;
      server.changeSpeed(item, speed);
      core.notify();
    },

    /** For everything without a speed of its own. */
    setPodcastSpeed(speed) {
      if (core.isReadOnly() || !SPEEDS.includes(speed)) return;
      core.showPlayerView({ playSpeed: speed });
      core.notify();
    },

    /**
     * The browser's player reports what really happens. Ordinary progress does not redraw the page.
     * @param {string} id
     * @param {{ positionSec?: number, durationSec?: number, stopped?: boolean, loading?: boolean, problem?: string | null, watched?: boolean }} report
     */
    reportPodcast(id, { positionSec, durationSec, stopped = false, loading, problem, watched, finished }) {
      const item = playerItem(state, id);
      const now = Date.now();
      if (item && Number.isFinite(positionSec)) {
        item.positionSec = Math.max(0, positionSec);
        if (item.positionSec >= 1) {
          item.positionAt = now;
          item.lastPlayedAt = now;
          if (!(item.durationSec > 0) || item.positionSec < item.durationSec * 0.95) item.finished = false;
        }
      }
      const learntLength = item && Number.isFinite(durationSec) && durationSec > 0 && Math.abs((item.durationSec || 0) - durationSec) >= 1;
      if (learntLength) item.durationSec = Math.round(durationSec);
      const newlyWatched = Boolean(item && watched && !item.watched);
      if (newlyWatched) item.watched = true;
      const newlyFinished = Boolean(item && finished && !item.finished);
      if (newlyFinished) {
        item.finished = true;
        item.finishedAt = now;
        item.lastPlayedAt = now;
        core.recordLibraryHistory?.(item, now);
      }
      if (state.podcast.currentId !== id) return;
      const hasStopped = stopped && state.podcast.playingId === id;
      const before = state.podcast;
      state.podcast = {
        ...before,
        playingId: hasStopped ? null : before.playingId,
        playOrigin: hasStopped ? null : before.playOrigin,
        autoPlayed: hasStopped ? false : before.autoPlayed,
        loading: loading ?? before.loading,
        problem: problem === undefined ? before.problem : problem,
      };
      if (newlyWatched || newlyFinished || learntLength || ['playingId', 'loading', 'problem'].some((field) => before[field] !== state.podcast[field])) core.notify();
    },

    /** Whether to leave out the save that comes from closing the player. True once. */
    skipsSaveOf(id) {
      if (forgotten !== id) return false;
      forgotten = null;
      return true;
    },

    async markMediaPlayed(id) {
      if (core.isReadOnly()) return;
      const item = state.items.find((entry) => entry.id === id);
      if (!item || !['podcast', 'video'].includes(item.kind)) return;
      const now = Date.now();
      item.positionSec = 0;
      delete item.positionAt;
      item.lastPlayedAt = now;
      item.finished = true;
      item.finishedAt = now;
      if (isVideoItem(item)) item.watched = true;
      if (state.podcast.currentId === id) {
        state.podcast = { ...state.podcast, playingId: null, playOrigin: null, autoPlayed: false, currentId: null };
        // Where it was would otherwise be saved after the mark, and bring the item back as not played.
        forgotten = id;
      }
      server?.savedPosition(id, 0, { finished: true });
      core.setToast('Marked as played.', false);
      core.notify();
      if (isServer) {
        await core.own.activeAdapter.callFeature('/api/sources/history', { id, action: 'mark-played' }).catch(() => {});
      } else {
        core.persist();
      }
    },

    /** Takes it out of In progress: how far they were is forgotten, that they played it is not. */
    removeFromInProgress(id) {
      if (core.guardReadOnly()) return;
      const before = state.items.find((entry) => entry.id === id);
      if (!before || !isMediaInProgress(before)) return;
      const lastPlayedAt = before.lastPlayedAt || before.positionAt || Date.now();
      const change = (fields) => {
        state.items = state.items.map((item) => {
          if (item.id !== id) return item;
          const next = { ...item, ...fields };
          if (!fields.positionAt) delete next.positionAt;
          return next;
        });
      };
      const tell = (body) => (isServer
        ? core.own.activeAdapter.callFeature('/api/sources/history', { id, ...body })
        : Promise.resolve(core.persist()));
      const told = (sent) => sent.catch((err) => {
        core.setToast(err.message);
        core.notify();
      });
      if (state.podcast.currentId === id) {
        state.podcast = { ...state.podcast, playingId: null, playOrigin: null, autoPlayed: false, currentId: null };
        forgotten = id;
      }
      keepScreenPlace(core, { change: () => change({ positionSec: 0, lastPlayedAt }) });
      server?.savedPosition(id, 0);
      const label = 'Removed from In progress';
      const sent = told(tell({ action: 'clear-position' }));
      const entry = {
        label, items: [], selectedId: state.selectedId,
        step: {
          async undo() {
            const positionSec = before.positionSec;
            const positionAt = before.positionAt || lastPlayedAt;
            change({ positionSec, positionAt, lastPlayedAt });
            server?.savedPosition(id, positionSec);
            core.setToast(`Undid: ${label}`, state.undoStack.length > 0);
            core.ensureSelection();
            core.notify();
            await sent;
            await told(tell({ action: 'restore-position', positionSec, positionAt }));
          },
        },
      };
      state.undoStack = [...state.undoStack.slice(-(MAX_UNDO - 1)), entry];
      core.setToast(label, true);
      core.notify();
    },

    playMediaAgain(id) {
      if (core.isReadOnly()) return;
      const item = playableItem(id);
      if (!item) return;
      const now = Date.now();
      item.positionSec = 0;
      item.finished = false;
      delete item.finishedAt;
      item.lastPlayedAt = now;
      if (isServer) state.podcast = { ...state.podcast, seekId: id, seekSeq: state.podcast.seekSeq + 1 };
      if (state.podcast.playingId !== id) this.togglePodcastPlay(id);
      else core.notify();
    },

    setVideoMinimised(minimised) {
      if (core.isReadOnly()) return;
      const next = Boolean(minimised);
      if (state.podcast.videoMinimised === next) return;
      state.podcast = { ...state.podcast, videoMinimised: next };
      core.notify();
    },

    /** Sends the video to the mini player, or brings it back into its item. */
    setVideoInMini(inMini) {
      if (core.isReadOnly()) return;
      const next = Boolean(inMini);
      if (state.podcast.videoInMini === next && !(next && state.podcast.videoMinimised)) return;
      state.podcast = { ...state.podcast, videoInMini: next, ...(next && { videoMinimised: false, videoExpandedFrom: null }) };
      core.notify();
    },

    /** Remembers where the person was before expanding the side-panel video into the reader. */
    setVideoExpandedFrom(from) {
      if (core.isReadOnly()) return;
      state.podcast = { ...state.podcast, videoExpandedFrom: from || null };
      core.notify();
    },

    /** Returns an expanded video to the side-panel mini player and restores the previous place/item when different. */
    returnFromExpandedVideo() {
      if (core.isReadOnly()) return;
      const from = state.podcast.videoExpandedFrom;
      state.podcast = { ...state.podcast, videoInMini: true, videoMinimised: false, videoExpandedFrom: null };
      if (from) {
        if (from.section && from.section !== state.section) core.actions.setSection(from.section);
        if (from.selectedId && state.items.some((entry) => entry.id === from.selectedId)) {
          core.actions.selectItem(from.selectedId, { openMobile: false });
        }
      }
      core.notify();
    },

    closePodcast() {
      const current = state.items.find((i) => i.id === state.podcast.currentId);
      if (current && current.positionSec >= 1 && !current.positionAt) current.positionAt = Date.now();
      const prev = { ...state.podcast };
      if (state.panel?.transcriptId && state.panel.transcriptId === prev.currentId) {
        state.panel = { ...state.panel, transcriptId: null };
      }
      state.podcast = { ...state.podcast, playingId: null, playOrigin: null, autoPlayed: false, currentId: null, videoMinimised: false, videoInMini: false, videoExpandedFrom: null, problem: null, loading: false, sleep: null };
      if (prev.currentId && !core.isReadOnly()) {
        state.undoStack = [...state.undoStack.slice(-39), {
          label: 'Close player',
          items: [],
          selectedId: state.selectedId,
          run: () => {
            state.podcast = {
              ...state.podcast,
              currentId: prev.currentId,
              playingId: prev.playingId,
              playOrigin: prev.playOrigin,
              autoPlayed: prev.autoPlayed,
              videoMinimised: prev.videoMinimised,
              linkedVideo: prev.linkedVideo,
              sleep: prev.sleep,
            };
            core.notify();
          },
          giveBack: () => {},
        }];
        core.setToast('Player closed', true);
      }
      core.notify();
    },

    /** At the end, or first when it should be next. */
    queuePodcast(id, { isNext = false } = {}) {
      if (core.isReadOnly() || !state.items.some(item => item.id === id) || !playableItem(id)) return;
      setQueue(isNext ? [id, ...without(id)] : [...without(id), id], { add: id, isNext });
      core.setToast(isNext ? 'Plays next' : 'Added to the queue', false);
      core.afterQueued?.();
      core.notify();
    },

    unqueuePodcast(id) {
      setQueue(id ? without(id) : [], { remove: id ? [id] : state.podcast.queue });
      core.notify();
    },

    /** What is no longer there is passed over. */
    playNext({ isAuto = false, auto = false } = {}) {
      const next = state.podcast.queue.find((id) => playableItem(id));
      const { queue } = state.podcast;
      const passed = next ? queue.slice(0, queue.indexOf(next) + 1) : queue;
      if (passed.length) setQueue(queue.slice(passed.length), { remove: passed });
      const flag = Boolean(isAuto || auto);
      if (next && next !== state.podcast.playingId) this.togglePodcastPlay(next, { isAuto: flag });
      else core.notify();
    },

    rememberPlayed(id, positionSec) {
      const item = playableItem(id);
      if (!isVideoItem(item) || !item.durationSec) return;
      const { [id]: _before, ...others } = prefs.get('played', {});
      const kept = Object.entries(others).slice(-(MAX_REMEMBERED - 1));
      prefs.set('played', Object.fromEntries(positionSec >= 1 ? [...kept, [id, item.durationSec]] : kept));
    },

    /** Answers whether the transcript is here. `again` fetches it also when this page has it and the server no longer does. */
    async loadPublisherTranscript(id, { again = false } = {}) {
      const view = core.getState();
      const item = (view.selectedItem?.id === id ? view.selectedItem : null)
        || (state.podcast.currentId === id ? playerItem(view, id) : null)
        || (state.panel?.transcriptId === id ? playerItem(view, id) : null);
      if (!isServer || core.isReadOnly() || item?.id !== id || !['podcast', 'video'].includes(item.kind) || item.private || !item.transcriptRevision) return false;
      const revision = item.transcriptRevision;
      const existing = state.podcast.publisherTranscript;
      if (existing?.id === id && existing.revision === revision && existing.state !== 'unavailable' && !(again && existing.state === 'shown')) return existing.state === 'shown';
      const adapter = core.own.activeAdapter;
      const loading = { id, revision, state: 'loading' };
      state.podcast = { ...state.podcast, publisherTranscript: loading };
      core.notify();
      const answer = await adapter.callFeature('/api/sources/transcript', { id, revision, consent: TRANSCRIPT_CONSENT }).catch(() => null);
      if (state.podcast.publisherTranscript !== loading) return false;
      const now = core.getState();
      const current = (now.selectedItem?.id === id ? now.selectedItem : null)
        || (state.podcast.currentId === id ? playerItem(now, id) : null)
        || (state.panel?.transcriptId === id ? playerItem(now, id) : null);
      const stillHere = adapter === core.own.activeAdapter && !core.isReadOnly() && current?.id === id
        && ['podcast', 'video'].includes(current.kind) && !current.private && current.transcriptRevision === revision;
      const shown = answer?.state === 'shown' && Array.isArray(answer.cues) && answer.cues.length;
      const publisherTranscript = stillHere
        ? { id, revision, state: shown ? 'shown' : 'unavailable', ...(shown ? { cues: answer.cues } : {}) }
        : null;
      state.podcast = { ...state.podcast, publisherTranscript };
      core.notify();
      return publisherTranscript?.state === 'shown';
    },

    setChapters(id, chapters) {
      if (!chapters.length) return;
      const { [id]: _previous, ...others } = state.podcast.chapters;
      const kept = Object.entries(others).slice(-(MAX_REMEMBERED - 1));
      state.podcast = { ...state.podcast, chapters: Object.fromEntries([...kept, [id, chapters]]) };
      core.notify();
    },

    setEmbedChapters(id, chapters) {
      if (!chapters?.length) return;
      const { [id]: _previous, ...others } = state.podcast.embedChapters;
      const kept = Object.entries(others).slice(-(MAX_REMEMBERED - 1));
      state.podcast = { ...state.podcast, embedChapters: Object.fromEntries([...kept, [id, chapters]]) };
      core.notify();
    },

    tickPodcast(dtSec = 1) {
      if (core.isReadOnly()) return;
      const playingId = state.podcast.playingId;
      if (!playingId) return;
      const item = playableItem(playingId);
      if (!item) {
        state.podcast.playingId = null;
        return;
      }
      const nextPos = (item.positionSec || 0) + dtSec * state.podcast.speed;
      const max = item.durationSec || 0;
      if (nextPos >= max) {
        item.positionSec = max;
        state.podcast.playingId = null;
        return this.endedPlaying();
      } else {
        item.positionSec = nextPos;
      }
      core.notify();
    },
  };
}
