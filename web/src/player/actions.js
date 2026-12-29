import { canPlayStoryExcerpt, isExcerptTime } from '../places/feed/excerpt-playback.js';
import { openItem } from '../places/ask/screen.js';
import { isNarrow } from '../shared/widths.js';
import { mediaActions } from './mediaActs.js';
import { openPlayerPill } from './pillWindow.js';
import { openQueue } from './queueWindow.js';
import { transcribeActions } from './transcribe.js';

function openTranscriptFor({ store, id, root, trusted = true }) {
  const state = store.getState();
  const targetId = id || state.podcast?.currentId;
  if (!targetId) return;
  const item = state.items.find((entry) => entry.id === targetId);
  if (!item || item.private || state.isReadOnly) return;
  const readerOpen = openItem(state);
  const readerBusy = Boolean((readerOpen && readerOpen.id !== targetId) || ['today', 'event', 'settings'].includes(state.section));
  if (readerBusy && !isNarrow()) {
    store.openTranscriptPanel?.(targetId);
  } else {
    if (state.selectedId !== targetId) store.openInPlace(targetId, { isNarrow: isNarrow() });
    else if (isNarrow() && !state.mobileDetailOpen) store.selectItem(targetId, { openMobile: true });
  }
  if (trusted && item.transcriptRevision) void store.loadPublisherTranscript(targetId);
  requestAnimationFrame(() => {
    const section = root?.querySelector('.transcript-section');
    section?.scrollIntoView?.({ block: 'nearest' });
  });
}

export const playerActions = {
  ...mediaActions,
  ...transcribeActions,
  'pod-load-transcript': ({ store, id, event }) => {
    if (event?.isTrusted) void store.loadPublisherTranscript(id);
  },
  'pod-open-transcript': ({ store, id, root, event }) => openTranscriptFor({ store, id, root, trusted: event?.isTrusted !== false }),
  'open-player-pill': ({ store, el, root }) => openPlayerPill(el, store, {
    openTranscript: (targetId) => openTranscriptFor({ store, id: targetId, root, trusted: true }),
    // From the menu the episode opens first, so that how far it is can be seen.
    transcribe(targetId) {
      if (openItem(store.getState())?.id !== targetId) store.openInPlace(targetId, { isNarrow: isNarrow() });
      transcribeActions['pod-transcribe']({ store, id: targetId });
    },
    getCaptions(targetId) {
      if (openItem(store.getState())?.id !== targetId) store.openInPlace(targetId, { isNarrow: isNarrow() });
      void transcribeActions['pod-captions']({ store, id: targetId });
    },
  }),
  'pod-chapter-prev': ({ store, id }) => store.stepChapter(id || store.getState().podcast?.currentId, -1),
  'pod-chapter-next': ({ store, id }) => store.stepChapter(id || store.getState().podcast?.currentId, 1),
  'media-mark-played': ({ store, id }) => void store.markMediaPlayed(id),
  'media-play-again': ({ store, id }) => store.playMediaAgain(id),
  'pod-play': ({ store, id }) => store.togglePodcastPlay(id),
  'pod-window': ({ store, id }) => store.playInWindow(id),
  'reopen-video'({ store, root }) {
    store.openPanel('glance');
    const fold = root.querySelector('[data-widget="playing"] [data-action="fold-widget"][aria-expanded="false"]');
    if (fold) store.foldWidget('playing');
    const button = root.querySelector('.now-video .now-play');
    button?.focus({ preventScroll: true });
  },
  'pod-skip': ({ store, id, el }) => store.skipPodcast(id, Number(el.dataset.delta || 0)),
  'pod-seek'({ store, id, el }) {
    store.seekPodcast(id, Number(el.dataset.sec || 0));
    // Choosing a chapter of a real episode also plays it.
    const { isServerMode, podcast } = store.getState();
    if (isServerMode && podcast.playingId !== id) store.togglePodcastPlay(id);
  },
  'story-play-excerpt'({ store, id, el, event }) {
    if (!event?.isTrusted || !el.dataset.sec?.trim()) return;
    const state = store.getState();
    const item = state.visibleItems.find((entry) => entry.id === id);
    const seconds = Number(el.dataset.sec);
    if (!isExcerptTime(seconds) || !canPlayStoryExcerpt(item, state)) return;
    const evidence = item.storyEvidence;
    const passages = [...(evidence.passages || [evidence]), ...(evidence.alternatives || [])];
    if (!passages.some(({ timeSec }) => timeSec === seconds)) return;
    playerActions['pod-seek']({ store, id, el });
  },
  'play-queued': ({ store }) => store.playNext(),
  'open-queue': ({ store, el }) => openQueue(el, store),
  'queue-add': ({ store, id }) => store.queuePodcast(id),
  'queue-remove': ({ store, id }) => store.unqueuePodcast(id),
  'pod-close': ({ store }) => store.closePodcast(),
  'pod-minimise': ({ store }) => store.setVideoMinimised(true),
  'pod-show-video': ({ store }) => store.setVideoMinimised(false),
  'pod-speed': ({ store }) => store.cyclePodcastSpeed(),
};
