/** Kind filter of Listen & watch: All · Podcasts · Videos. The kind is the one the cards name (`itemType`). */
import { itemType } from '../../shared/itemType.js';

export const MEDIA_KINDS = Object.freeze([
  { id: 'podcast', label: 'Podcasts', sources: 'Podcasts' },
  { id: 'video', label: 'Videos', sources: 'Video channels' },
]);

export const normalizeMediaKind = (value) => (MEDIA_KINDS.some(({ id }) => id === value) ? value : 'all');

/** Listen & watch is one list, whichever of its two addresses opened it. */
export const isMediaList = (state) => ['podcast', 'video'].includes(state?.section);

/** The chosen kind in Listen & watch; 'all' in every other list. */
export const effectiveMediaKind = (state) => (isMediaList(state) ? normalizeMediaKind(state.feed?.mediaKind) : 'all');

export const matchesMediaKind = (item, kind) => kind === 'all' || itemType(item) === kind;
