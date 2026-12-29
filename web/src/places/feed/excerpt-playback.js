import { playableOf } from '../../player/playable.js';

export const isExcerptTime = (seconds) => Number.isFinite(seconds) && seconds >= 0;

export function canPlayStoryExcerpt(item, state) {
  return !state.isReadOnly && !item?.private && !item?.localLabel?.localOnly && !item?.hiddenBy
    && item?.storyEvidence?.type === 'transcript' && playableOf(item, state)?.by === 'audio';
}
