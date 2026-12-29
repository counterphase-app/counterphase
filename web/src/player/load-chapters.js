import { mayHaveId3Chapters } from './chapter-media.js';

export function followChapters(store, adapter) {
  const attempted = new Map();
  let playingId;

  async function load(item, embedded) {
    const key = JSON.stringify([item.id, item.media.chaptersUrl, embedded ? item.media.url : null]);
    if (store.getState().podcast.chapters[item.id]?.length || attempted.has(key)) return;
    if (attempted.size >= 100) attempted.delete(attempted.keys().next().value);
    attempted.set(key, true);
    try {
      const { chapters } = await adapter.callFeature(
        `/api/sources/chapters?id=${encodeURIComponent(item.id)}${embedded ? '&embedded=1' : ''}`,
      );
      store.setChapters(item.id, chapters);
    } catch {
      attempted.delete(key);
    }
  }

  function follow({ items, podcast }) {
    // Only fetch external chapter files or enclosure ID3 chapters when the person plays the item.
    if (playingId === podcast.playingId) return;
    playingId = podcast.playingId;
    const item = playingId && items.find(({ id }) => id === playingId);
    if (item?.kind !== 'podcast') return;
    const embedded = !item.media?.chapters?.length && mayHaveId3Chapters(item.media);
    if (embedded || item.media?.chaptersUrl) void load(item, embedded);
  }

  store.subscribe(follow);
  follow(store.getState());
}
