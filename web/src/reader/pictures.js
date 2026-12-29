/**
 * Pictures of items, through the server of Counterphase. The page never asks a site for one, so no site sees the person.
 * The markup only says which picture belongs where. It is loaded when it comes near the screen.
 */
import { renderReaderFigure } from '../design/feed.js';
import { escapeHtml } from '../shared/html.js';
import { iconSvg } from '../shared/icons.js';
import { clearMissing, markMissing, PICTURE_LIMIT_MS, renderMissingSlot } from './missingPictures.js';

const NEAR = '400px';
/** Asked of the server at the same time. In a fast scroll the rest waits, and what is gone by its turn is not asked for. */
const AT_ONCE = 6;
const KEEP = { icon: 400, small: 400, large: 40 };
/** At most so many letters of picture data per size. A picture that went is asked of this computer's own server again. */
const KEEP_LETTERS = { icon: 1_000_000, small: 3_000_000, large: 2_000_000 };
const SQUARE = 1.3;
const FADE = { duration: 180, easing: 'ease-out' };
const wantsMotion = () => !window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export const hasPicture = (item) => Boolean(item?.hasPicture && !item.private);

/** The place of a picture. Until it is there, and when there is none after all, it shows what kind of item this is. */
function place(item, size, name) {
  const id = escapeHtml(item.id);
  return `<span class="${name} tone-${escapeHtml(item.avatarTone)}" data-picture="${id}" data-size="${size}" data-key="picture-${id}" data-kept aria-hidden="true">${iconSvg(item.kind, size === 'small' ? 20 : 34)}</span>`;
}

export const renderPriorityPicture = (item) => (hasPicture(item) ? place(item, 'large', 'priority-picture') : '');
export const renderThumb = (item, variant = '') => (hasPicture(item) ? place(item, 'small', `thumb${variant || (item.kind === 'video' ? ' is-video' : '')}`) : '');
/** Above the text. A video has its player there. */
export function renderReaderPicture(item, article = null, { designed = false } = {}) {
  // The publisher's opening figure owns its caption, alt text and position in the article when it replaces the lead.
  if (article?.state === 'ready') {
    if (article.hideLeadPicture === true) return '';
    if (article.hideLeadPicture === undefined && article.blocks?.[0]?.type === 'picture') return '';
  }
  if (!hasPicture(item) || item.kind === 'video') return '';
  const picture = place(item, 'large', `reader-picture${item.kind === 'podcast' ? ' is-cover' : ''}${designed ? ' hi' : ''}`);
  return designed ? renderReaderFigure({ picture }) + renderMissingSlot(`lead-${item.id}`, item.sourceUrl) : picture;
}

/** What the picture of a video says about its frame. It is kept here because the frame is drawn again with the page. */
const frames = new Map();
const MAX_FIT = 640;

function noteFrame(id, more) {
  const known = { ...frames.get(id), ...more };
  frames.delete(id);
  frames.set(id, known);
  if (frames.size > KEEP.small) frames.delete(frames.keys().next().value);
}

/** A poor picture gets a smaller frame: at most twice its own width. Zero when it is good enough for any frame. */
const fitOf = (width) => (width < MAX_FIT ? Math.min(width * 2, MAX_FIT) : 0);

/** The style of the frame of a video, once its picture was here. */
export function videoFrameStyle(item) {
  const { fit = 0, colour = '' } = frames.get(item.id) || {};
  const style = `${fit ? `--picture-fit: ${fit}px;` : ''}${colour ? `--video-backdrop: ${colour};` : ''}`;
  return style ? ` style="${escapeHtml(style)}"` : '';
}

/** On a video that does not play yet. The player lies over it. */
export const renderPoster = (item) => (hasPicture(item) ? place(item, 'large', 'video-poster') : '');

/**
 * @param {Element} root
 * @param {(path: string) => Promise<any>} call
 * @param {{ limitMs?: number }} [options]   For tests
 */
export function loadPictures(root, call, { limitMs = PICTURE_LIMIT_MS } = {}) {
  const loaded = { icon: new Map(), small: new Map(), large: new Map() };
  /** The addresses that were on the page before, while they are kept in `loaded`. A picture fades in once. */
  const shown = { icon: new Map(), small: new Map(), large: new Map() };
  const letters = { icon: new Map(), small: new Map(), large: new Map() };
  const keyOf = ({ picture: id, part = '' }) => JSON.stringify([id, part]);

  function release(size, key) {
    loaded[size].delete(key);
    shown[size].delete(key);
    letters[size].delete(key);
  }

  /** The pictures seen longest ago go first. The latest one always stays. */
  function weigh(size, key, address) {
    const kept = letters[size];
    kept.set(key, address.length);
    let total = 0;
    for (const count of kept.values()) total += count;
    for (const oldest of loaded[size].keys()) {
      if (total <= KEEP_LETTERS[size] || oldest === key) return;
      total -= kept.get(oldest) || 0;
      release(size, oldest);
    }
  }

  function load(id, size, part = '') {
    const all = loaded[size];
    const key = keyOf({ picture: id, part });
    const known = all.get(key) || call(`/api/reading/picture?${new URLSearchParams({ id, size, ...(part ? { part } : {}) })}`).then(
      (res) => {
        if (!res?.picture && res?.needsConnection) all.delete(key);
        else if (res?.picture && all.has(key)) weigh(size, key, res.picture);
        return { picture: res?.picture || null, needsConnection: Boolean(res?.needsConnection), reason: res?.reason };
      },
      () => {
        // The next time it comes into view, it is tried again.
        all.delete(key);
        return { picture: null, needsConnection: true };
      },
    );
    all.delete(key);
    all.set(key, known);
    if (all.size > KEEP[size]) release(size, all.keys().next().value);
    return known;
  }

  const colours = new Map();
  function colourOf(id, image) {
    if (colours.has(id)) return colours.get(id);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.drawImage(image, 0, 0, 1, 1);
    const channels = Array.from(context.getImageData(0, 0, 1, 1).data.slice(0, 3));
    const linear = (value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    const luminance = () => channels.reduce((sum, value, i) => sum + linear(value / 255) * [0.2126, 0.7152, 0.0722][i], 0);
    while (1.05 / (luminance() + 0.05) < 4.5) {
      channels.forEach((value, i) => { channels[i] = Math.floor(value * 0.9); });
    }
    const colour = `rgb(${channels.join(' ')})`;
    if (colours.size >= KEEP.small) colours.delete(colours.keys().next().value);
    colours.set(id, colour);
    return colour;
  }

  let asking = 0;
  /** @type {Element[]} */
  let waiting = [];
  function next() {
    // The latest first: that is where the person is now.
    while (asking < AT_ONCE && waiting.length) {
      const place = waiting.pop();
      if (!isStillThere(place)) continue;
      asking += 1;
      let isDone = false;
      const done = () => {
        if (isDone) return;
        isDone = true;
        clearTimeout(late);
        asking -= 1;
        next();
      };
      // An answer that never comes does not hold up the others.
      const late = setTimeout(done, limitMs);
      void show(place).finally(done);
    }
    // Rows that left the page are let go, also while others are being asked for.
    waiting = waiting.filter(isStillThere);
  }
  /** One that was only moved comes back, and is then looked at again. */
  function isStillThere(place) {
    if (!place.isConnected) seen.delete(place);
    return place.isConnected;
  }

  async function show(place) {
    const { picture: id, size, part } = place.dataset;
    const isHere = () => place.isConnected && place.dataset.picture === id && place.dataset.part === part;
    const inArticle = place.matches('.article-picture, .reader-picture');
    // It never waits for ever. A picture that comes later is still shown.
    const late = inArticle ? setTimeout(() => { if (isHere()) markMissing(place, 'slow'); }, limitMs) : 0;
    const { picture: address, needsConnection, reason } = await load(id, size, part);
    clearTimeout(late);
    if (!isHere()) return;
    if (!address) {
      if (needsConnection && typeof navigator !== 'undefined' && navigator.onLine === false && place.matches('.article-picture, .reader-picture')) {
        clearMissing(place);
        place.classList.add('is-offline-picture');
        place.removeAttribute('aria-hidden');
        const note = document.createElement('span');
        note.className = 'picture-offline';
        note.textContent = place.dataset.alt ? `${place.dataset.alt} (picture needs an internet connection)` : 'Picture needs an internet connection.';
        place.replaceChildren(note);
        return;
      }
      return inArticle ? markMissing(place, reason || (needsConnection ? 'unreachable' : '')) : place.classList.add('has-none');
    }
    const image = new Image();
    image.alt = place.dataset.alt || '';
    image.src = address;
    try {
      await image.decode();
    } catch {
      if (isHere() && inArticle) markMissing(place, 'format');
      else if (isHere()) place.classList.add('has-none');
      return;
    }
    if (!isHere()) return;
    if (inArticle) clearMissing(place);
    const isNew = !shown[size].has(keyOf(place.dataset));
    put(place, image, address);
    if (isNew && place.contains(image) && wantsMotion()) image.animate([{ opacity: 0 }, {}], FADE);
  }

  /** A row that is drawn anew gets a picture that was here before at once, before the browser paints the row without it. */
  function showAgain(place) {
    const { size } = place.dataset;
    const key = keyOf(place.dataset);
    const address = shown[size]?.get(key);
    if (!address) return false;
    const known = loaded[size].get(key);
    loaded[size].delete(key);
    loaded[size].set(key, known);
    const image = new Image();
    image.alt = place.dataset.alt || '';
    image.decoding = 'sync';
    image.src = address;
    if (!image.complete || !image.naturalWidth) return false;
    put(place, image, address);
    return true;
  }

  function put(place, image, address) {
    const { picture: id, size } = place.dataset;
    if (place.matches('.priority-picture') && image.naturalWidth < 800) return place.classList.add('has-none');
    if (place.matches('.is-cover') && image.naturalWidth / image.naturalHeight < SQUARE) place.classList.add('is-square');
    const fit = fitOf(image.naturalWidth);
    if (place.matches('.video-poster')) {
      noteFrame(id, { fit });
      if (fit) place.closest('.video-slot')?.style.setProperty('--picture-fit', `${fit}px`);
    } else if (fit && place.closest('.k-video .pim, .is-video-media')) place.style.setProperty('--picture-fit', `${fit}px`);
    place.replaceChildren(image);
    place.classList.add('is-shown');
    if (loaded[size].has(keyOf(place.dataset))) shown[size].set(keyOf(place.dataset), address);
    if (place.matches('.episode-cover, .video-poster') && address.startsWith('data:image/')) {
      const colour = colourOf(id, image);
      if (colour) {
        place.style.setProperty('--artwork-colour', colour);
        place.closest('.deck')?.style.setProperty('--tint', colour);
        if (place.matches('.video-poster')) noteFrame(id, { colour });
        place.closest('.stg')?.style.setProperty('--video-backdrop', colour);
      }
    }
  }

  const sight = new IntersectionObserver((entries) => {
    // Backwards, so that the first of them is the first to be asked for.
    for (const { isIntersecting, target } of entries.toReversed()) {
      if (!isIntersecting) continue;
      sight.unobserve(target);
      // What the person opened never waits for rows.
      if (target.matches('.article-picture, .reader-picture, .video-poster')) void show(target);
      else waiting.push(target);
    }
    next();
  }, { rootMargin: NEAR });
  const seen = new WeakSet();
  const look = () => {
    for (const place of root.querySelectorAll('[data-picture]')) {
      if (seen.has(place)) continue;
      seen.add(place);
      if (!showAgain(place)) sight.observe(place);
    }
  };
  const changes = new MutationObserver(look);
  changes.observe(root, { childList: true, subtree: true });
  look();
  return () => {
    changes.disconnect();
    sight.disconnect();
  };
}
