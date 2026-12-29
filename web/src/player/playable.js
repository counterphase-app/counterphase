import { itemType } from '../shared/itemType.js';

/** What Counterphase can play itself. Everything else opens at the publisher. */
const YOUTUBE_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be']);
const PRIVATE_HOSTS = new Set(['youtube-nocookie.com', 'www.youtube-nocookie.com']);
const YOUTUBE_ID = /^[\w-]{11}$/;
const VIDEO_FILE = /\.(?:mp4|m4v|webm|ogv|mov)$/i;

function mediaUrl(address) {
  try {
    const url = new URL(address);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

// BBC Media Selector offers an entirely HTTPS redirect chain when the enclosure asks for it.
export function podcastSource(address) {
  const url = mediaUrl(address);
  if (!url) return null;
  if (url.hostname === 'open.live.bbc.co.uk' && !url.port
    && /^\/mediaselector\/6\/redir\/version\/2\.0\/mediaset\/audio-[^/]+\/proto\/http\/vpid\//u.test(url.pathname)) {
    url.protocol = 'https:';
    url.pathname = url.pathname.replace('/proto/http/', '/proto/https/');
    return url.href;
  }
  return url.href;
}

/** The id of one video, from the address of its page. */
export function youtubeId(address) {
  const url = mediaUrl(address);
  if (!url || url.port) return null;
  const { hostname, pathname, searchParams } = url;
  let id;
  if (PRIVATE_HOSTS.has(hostname)) id = /^\/embed\/([\w-]{11})\/?$/.exec(pathname)?.[1];
  else if (!YOUTUBE_HOSTS.has(hostname)) return null;
  else if (hostname === 'youtu.be') id = /^\/([\w-]{11})\/?$/.exec(pathname)?.[1];
  else if (pathname === '/watch' || pathname === '/watch/') id = searchParams.get('v');
  else id = /^\/(?:shorts|live|embed|v)\/([\w-]{11})\/?$/.exec(pathname)?.[1];
  return YOUTUBE_ID.test(id || '') ? id : null;
}

export function youtubeWatchUrl(id) {
  return YOUTUBE_ID.test(id || '') ? `https://www.youtube.com/watch?v=${id}` : null;
}

/**
 * @returns {{ by: 'audio' | 'video' | 'youtube' | 'timer', src?: string } | null}   The demo only pretends, with a timer
 */
export function playableOf(item, { isServerMode }) {
  if (!item) return null;
  const type = itemType(item);
  if (type === 'podcast') {
    if (!isServerMode) return { by: 'timer' };
    const src = podcastSource(item.media?.url);
    return src ? { by: 'audio', src } : null;
  }
  if (type !== 'video' || !isServerMode) return null;
  const id = youtubeId(item.media?.url) || youtubeId(item.sourceUrl);
  if (id) return { by: 'youtube', src: id };
  const enclosure = mediaUrl(item.media?.url);
  const source = mediaUrl(item.sourceUrl);
  const file = [enclosure, source].find(url => url?.protocol === 'https:' && VIDEO_FILE.test(url.pathname));
  const typed = enclosure?.protocol === 'https:' && item.media?.mimeType?.startsWith('video/') ? enclosure : null;
  return file || typed ? { by: 'video', src: (file || typed).href } : null;
}

/** Whether the open item is something to play. */
export const isEpisodeOf = (state) => !state.isReadOnly && Boolean(playableOf(state.selectedItem, state));

export const isVideo = (playable) => playable?.by === 'video' || playable?.by === 'youtube';

/** True when a YouTube URL is a vertical Short (`/shorts/<id>`). */
export function isYouTubeShort(address) {
  return Boolean(youtubeId(address) && mediaUrl(address).pathname.startsWith('/shorts/'));
}

/**
 * Detects vertical (portrait / Shorts) video from YouTube `/shorts/` URLs, item/oEmbed metadata (`height > width`),
 * or a loaded `<video>` element's intrinsic dimensions.
 *
 * @param {any} item
 * @param {{ videoWidth?: number, videoHeight?: number } | null} [media]
 */
export function isPortraitVideo(item, media = null) {
  if (!item) return false;
  if (isYouTubeShort(item.sourceUrl) || isYouTubeShort(item.media?.url)) return true;
  if (item.isShort === true || item.orientation === 'portrait' || item.aspectRatio === '9:16') return true;
  const dims = [
    item.media,
    item.extra?.oembed,
    item.extra,
    item.video,
    media && { width: media.videoWidth, height: media.videoHeight },
  ];
  for (const box of dims) {
    if (box && Number(box.height) > 0 && Number(box.width) > 0 && Number(box.height) > Number(box.width)) {
      return true;
    }
  }
  return false;
}


export function playerItem(state, id = state.podcast.currentId) {
  const linked = state.podcast.linkedVideo;
  return id && (linked?.id === id ? linked : state.items.find(item => item.id === id));
}
