/**
 * Labs: what we are not sure about. Each is off until the person switches it on, and only the person can. One entry here
 * gives the switch under Settings, Labs, its place in the search, a closed door for agents and a flag that the server
 * keeps: what the switch is for asks `isLabOn` on the page, or its own setting `labs` on the server.
 */
export const LABS = Object.freeze([
  {
    id: 'youtubeCaptions',
    title: 'YouTube captions (unofficial, may stop working)',
    note: 'Gets a video’s captions from YouTube when you ask for its transcript, the way YouTube’s own app does. This is not an official YouTube method and may stop working. No audio or video is downloaded.',
    synonyms: ['youtube', 'captions', 'subtitles', 'transcript', 'video'],
  },
]);

export const LABS_INTRO = 'These are experiments. They may change or be removed, and each one is off until you switch it on.';

export const isLabOn = (state, id) => Boolean(state.server?.sources?.labs?.includes(id));
