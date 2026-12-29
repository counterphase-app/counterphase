import { applyClearance, computeClearance, pickMiniPlacement } from './clearance.js';
import { createGrip } from './grip.js';
import { isPortraitVideo, isVideo, playableOf, playerItem } from './playable.js';
import { GRIP_HEIGHT, narrowVideoSize } from './size.js';
import { YouTubeMedia } from './youtube.js';
import { isNarrow, isSide } from '../shared/widths.js';
import { usesDesign } from '../design/production.js';

/**
 * Where the video is. It stands outside the parts that are drawn again, because moving it in the page would start it
 * again. It lies over the place that the page keeps free for it: in the open item, or, when that is not in view, in the
 * shared side player or the dock on a narrower window.
 *
 * YouTube needs a fully visible player at least 200px in each dimension, with no overlays.
 * developers.google.com/youtube/terms/required-minimum-functionality
 */
const SMALLEST_SHARE = 0.6;
const IN_FRONT = '.toast, .selection-bar:not([hidden]), .pop, .overlay-card, .find-card, .modal-card, .panel';
const PROTECTED_TARGETS = [
  'textarea',
  'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="range"])',
  '[contenteditable="true"]',
  'mail-body-editor',
  '.mail-compose',
  '.compose-foot',
  '.compose-state',
  '.bo-reply',
  '.wy-reply',
  '[data-action="draft-send"]',
  '[data-action="draft-send-archive"]',
  '[data-action="draft-send-online"]',
  '[data-action="draft-unsend"]',
  '[data-action="brief-reply-send"]',
].join(', ');
/** Small things that come and go. They are drawn over the video in the open item and do not move or stop it. */
const PASSING = '.toast, .selection-bar, .pop';
const NOTHING = { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 };

export function createStage(root, store) {
  const host = document.createElement('div');
  host.className = 'video-stage';
  host.hidden = true;
  host.setAttribute('role', 'region');
  host.setAttribute('aria-label', 'Video');
  const video = document.createElement('video');
  Object.assign(video, { playsInline: true, preload: 'none', hidden: true });
  const frame = document.createElement('div');
  frame.className = 'video-frame';
  host.append(video, frame);
  root.append(host);
  const youtube = new YouTubeMedia(frame);
  /** @type {'bottom' | 'top'} */
  let narrowDock = 'bottom';
  const grip = createGrip(root, () => place(), {
    onDockChange(next) {
      if (narrowDock === next) return;
      narrowDock = next;
      place();
    },
  });
  const setHover = (on) => root.toggleAttribute('data-player-hover', on);
  for (const el of [host, ...root.querySelectorAll('.video-grip, .video-resize')]) {
    el.addEventListener('pointerenter', () => setHover(true));
    el.addEventListener('pointerleave', () => setHover(false));
  }

  let opener = null;

  const videoOf = (state) => {
    const item = playerItem(state);
    const playable = playableOf(item, state);
    return isVideo(playable) ? { item, playable, state } : null;
  };
  // What plays, as of the last change of the page. Scrolling changes nothing in the state, so placing the video on
  // scroll needs no fresh look at it. Before the first change there is none, and the state is asked.
  let shown = null;
  const current = () => (shown ? shown.video : videoOf(store.getState()));
  const rectOf = element => element?.getClientRects().length ? element.getBoundingClientRect() : null;
  const starter = item => root.querySelector(`.video-slot[data-id="${CSS.escape(item.id)}"] .video-start`);
  const visible = element => rectOf(element) && getComputedStyle(element).visibility === 'visible' && !element.closest('[inert]');
  const focus = element => element?.focus({ preventScroll: true });
  const hasStandardPip = () => document.pictureInPictureEnabled && typeof video.requestPictureInPicture === 'function';
  const hasWebKitPip = () => typeof video.webkitSetPresentationMode === 'function' && video.webkitSupportsPresentationMode?.('picture-in-picture');

  function close() {
    const item = current()?.item;
    if (!item) return false;
    store.closePodcast();
    place();
    const fallbacks = root.querySelectorAll('.panel-rail [data-tab="glance"], #panel-tab-glance, .route-design-tabs nav .on, nav [aria-current="page"]');
    focus([starter(item), opener?.isConnected ? opener : null, ...fallbacks].find(visible));
    opener = null;
    return true;
  }

  function videoClick(event) {
    const button = event.target.closest('[data-video-control], .video-start');
    if (!button) return;
    if (button.matches('.video-start')) {
      opener = button;
      // Give focus to the reader's controls when the picture covers the poster button.
      requestAnimationFrame(() => {
        if (document.activeElement !== button && document.activeElement !== document.body) return;
        const controls = root.querySelector('.video-reader-tools');
        focus(controls?.querySelector('button:not([hidden])') || frame.querySelector('iframe'));
      });
      return;
    }
    const now = current();
    if (!now) return;
    event.stopPropagation();
    const action = button.dataset.videoControl;
    if (action === 'return' || action === 'expand-reader') {
      const linked = now.state.podcast.linkedVideo?.id === now.item.id;
      const id = linked ? now.item.linkedFrom : now.item.id;
      if (action === 'expand-reader') {
        const currentState = store.getState();
        const cameFromOther = currentState.selectedId !== id || currentState.section !== 'feed';
        store.setVideoExpandedFrom(cameFromOther ? { section: currentState.section, selectedId: currentState.selectedId, openedId: currentState.openedId } : { section: currentState.section, selectedId: id, openedId: currentState.openedId });
      } else {
        store.setVideoExpandedFrom(null);
      }
      store.setVideoMinimised(false);
      store.setVideoInMini(false);
      if (id) store.openInPlace(id, { isNarrow: isNarrow() });
      const reader = root.querySelector('.detail-col');
      if (reader && !linked) {
        root.dataset.video = 'item';
        reader.scrollTop = 0;
      }
      requestAnimationFrame(() => {
        const controls = root.querySelector('.video-reader-tools');
        const candidates = linked
          ? [opener?.isConnected ? opener : null, reader?.querySelector('.back-pill, .reader-back button, .reader-toolbar button')]
          : [controls?.querySelector('button:not([hidden])'), starter(now.item)];
        focus(candidates.find(visible));
      });
      placeSoon();
    } else if (action === 'mini-back') {
      store.returnFromExpandedVideo();
      requestAnimationFrame(() => focus([...root.querySelectorAll('.now-video [data-video-control="expand-reader"], .now-video [data-video-control="return"]')].find(visible)));
      placeSoon();
    } else if (action === 'mini') {
      store.setVideoInMini(true);
      requestAnimationFrame(() => focus([...root.querySelectorAll('.now-video [data-video-control="return"]')].find(visible)));
    } else if (action === 'minimise') {
      store.setVideoMinimised(true);
      focus([...root.querySelectorAll('.now-video [data-show-video]')].find(rectOf));
    } else if (action === 'close') {
      close();
    } else if (action === 'pip') {
      if (document.pictureInPictureElement === video) void document.exitPictureInPicture().catch(() => {});
      else if (hasStandardPip() && video.readyState >= 1) void video.requestPictureInPicture().catch(() => {});
      else if (hasWebKitPip()) video.webkitSetPresentationMode(video.webkitPresentationMode === 'picture-in-picture' ? 'inline' : 'picture-in-picture');
    } else if (action === 'expand') {
      if (document.fullscreenElement) void document.exitFullscreen?.().catch(() => {});
      else if (host.requestFullscreen) void host.requestFullscreen().catch(() => {});
      else video.webkitEnterFullscreen?.();
    }
  }

  function escapeVideo(event) {
    if (event.key !== 'Escape' || document.fullscreenElement || event.defaultPrevented) return;
    if (!event.target.closest?.('.video-stage, .video-reader-tools, .video-slot, .now-video')) return;
    if (!close()) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }
  root.addEventListener('click', videoClick);
  root.addEventListener('keydown', escapeVideo, true);

  function syncClearance(videoBox = null, gripTop = null) {
    const bar = root.querySelector('.now-playing');
    if (bar?.classList.contains('is-audio')) {
      const panels = isNarrow() && root.dataset.mobileDetail !== 'open' && !root.querySelector('.focus')
        ? [] : [...root.querySelectorAll('.episode-panel')];
      const controlsVisible = panels.some((panel) => {
        if (panel.dataset.podLive !== bar.dataset.podLive) return false;
        const controls = panel.querySelector('.play-round, .dkp')?.getBoundingClientRect();
        const column = panel.closest('.detail-col, .focus-scroll');
        if (!controls?.width || !column) return false;
        const frame = column.getBoundingClientRect();
        const toolbar = column.querySelector('.reader-toolbar, .tbr')?.getBoundingClientRect();
        return controls.bottom > Math.max(0, frame.top, toolbar?.bottom ?? 0)
          && controls.top < Math.min(window.innerHeight, frame.bottom);
      });
      bar.classList.toggle('is-open-item', controlsVisible);
    }
    const barRect = bar?.getClientRects().length ? bar.getBoundingClientRect() : null;
    const dock = root.dataset.videoDock === 'top' ? 'top' : 'bottom';
    const clearance = computeClearance({
      viewport: { width: window.innerWidth, height: window.innerHeight },
      barRect,
      videoRect: videoBox,
      gripTop,
      dock,
      isNarrow: isNarrow(),
    });
    applyClearance(document.documentElement, clearance);
  }

  let observedSlot = null;

  function observeSlot(slot) {
    if (observedSlot === slot) return;
    if (observedSlot) sizes.unobserve(observedSlot);
    observedSlot = slot;
    if (slot) sizes.observe(slot);
  }

  function place() {
    const now = current();
    const hasMedia = now && (now.playable.by === 'video'
      ? video.hasAttribute('src') : Boolean(frame.querySelector('iframe')));
    const narrow = isNarrow();
    // With the panel closed on a wide window the page's own player is the mini player, in the corner (Test 7, B4).
    const side = now && isSide() && usesDesign(now.state) && root.dataset.panel === 'open';
    const mini = root.querySelector(side ? '[data-part="panel"] .now-video' : '[data-part="player"] .now-video');
    const smallSlot = mini?.querySelector('.video-small');

    host.hidden = !hasMedia || Boolean(now?.state.podcast.problem);
    delete root.dataset.videoDock;
    delete root.dataset.videoCorner;
    root.style.removeProperty('--player-pad');
    root.style.removeProperty('--player-top-pad');
    root.style.removeProperty('--video-mini-top');
    const previousSlot = root.querySelector('[data-video-mounted]');
    if (!now) {
      observeSlot(null);
      previousSlot?.removeAttribute('data-video-mounted');
      delete root.dataset.video;
      delete root.dataset.videoOrientation;
      delete host.dataset.orientation;
      grip.show(null);
      syncClearance();
      return;
    }
    const embedded = now.playable.by === 'youtube';
    const minSize = embedded ? 200 : 1;
    const inItem = partInView(root, now.item.id);
    const here = inItem && !now.state.podcast.videoInMini;
    // The open item's video stays in the pane, however far it is scrolled: there is no mini player for what is open.
    // In Flow, a card that is scrolled past has been left, so there it still moves to the mini player.
    const inReader = Boolean(here) && (!inItem.isFlow || inItem.shown >= (embedded ? 0.999 : SMALLEST_SHARE)
      && inItem.box.width >= minSize && inItem.box.height >= minSize
      && !coversOf().some(box => overlaps(box, inItem.box)));
    // Something large in front of the open item, such as a dialog or Find. The video waits behind it, in its place.
    const behind = inReader && !inItem.isFlow && inItem.shown > 0 && coversOf(null, PASSING).some(box => overlaps(box, inItem.box));
    root.dataset.video = inReader ? 'item' : now.state.podcast.videoMinimised ? 'minimised' : 'small';
    observeSlot(inReader ? inItem.slot : smallSlot);
    video.hidden = embedded;
    frame.hidden = !embedded;
    const orientation = isPortraitVideo(now.item, embedded ? null : video) ? 'portrait' : 'landscape';
    host.dataset.orientation = orientation;
    root.dataset.videoOrientation = orientation;
    for (const button of root.querySelectorAll('[data-video-control="pip"]')) {
      button.hidden = !hasStandardPip() && !hasWebKitPip();
      button.disabled = video.readyState < 1;
    }
    const usesDesktopCard = isSide() && usesDesign(now.state);
    const floatingDesktopMini = !side && usesDesktopCard && !inReader && !now.state.podcast.videoMinimised && mini;
    const topDock = !inReader && narrow && narrowDock === 'top' && !embedded && !host.hidden && !now.state.podcast.videoMinimised;
    if (topDock) root.dataset.videoDock = 'top';
    // Narrow/mid-width dock sizing must never be stamped onto the desktop side or corner card (it overflows a 380px card).
    const size = !side && !usesDesktopCard ? narrowVideoSize({ width: window.innerWidth, height: window.innerHeight }, orientation) : null;
    if (smallSlot) {
      if (size && !embedded) {
        smallSlot.style.width = `${size.width}px`;
        smallSlot.style.height = `${size.height}px`;
      } else {
        smallSlot.style.removeProperty('width');
        smallSlot.style.removeProperty('height');
      }
    }
    let miniCardBox = null;
    if (floatingDesktopMini) {
      const cardRect = rectOf(mini);
      if (cardRect) {
        const headerRect = rectOf(root.querySelector('.hd'));
        const topOffset = Math.max(72, Math.ceil((headerRect?.bottom || 56) + 12));
        const toastRect = rectOf(root.querySelector('.toast'));
        const placed = pickMiniPlacement({
          viewport: { width: window.innerWidth, height: window.innerHeight },
          miniSize: { width: cardRect.width, height: cardRect.height },
          obstacles: protectedRects(root),
          toastRect,
          topOffset,
        });
        root.dataset.videoCorner = placed.corner;
        if (placed.customTop !== null) root.style.setProperty('--video-mini-top', `${placed.customTop}px`);
        miniCardBox = rectOf(mini);
        // Lift the toast before coversOf() measures it so a bottom-left mini player never overlaps or pauses for a toast.
        syncClearance(miniCardBox, null);
      }
    }
    let box = inReader ? inItem.box : rectOf(smallSlot) || NOTHING;
    if (topDock) {
      const left = Math.round((window.innerWidth - size.width) / 2);
      const top = GRIP_HEIGHT + 8;
      box = { left, top, width: size.width, height: size.height, right: left + size.width, bottom: top + size.height };
    }
    const panel = smallSlot?.closest('.panel-body');
    const panelBox = !inReader && panel && rectOf(panel);
    // The panel's list can scroll the card away. The picture is cut at the edge of the list, and what plays plays on.
    const above = panelBox ? Math.min(box.height, Math.max(0, panelBox.top - box.top)) : 0;
    const below = panelBox ? Math.min(box.height, Math.max(0, box.bottom - panelBox.bottom)) : 0;
    const scrolledAway = Boolean(panelBox) && box.height > 0 && above + below >= box.height - 1;
    const seen = { ...NOTHING, left: box.left, right: box.right, top: box.top + above, bottom: box.bottom - below };
    const covered = !inReader && !scrolledAway && coversOf(smallSlot?.closest('.panel')).some(other => overlaps(other, seen));
    const outOfSight = !box.width || covered || behind || document.hidden
      || !inReader && (box.width < minSize || box.height < minSize)
      || (!inReader && !scrolledAway && (seen.top < 0 || seen.bottom > window.innerHeight + 1 || seen.left < 0 || seen.right > window.innerWidth + 1));
    if (host.hidden || now.state.podcast.videoMinimised && !inReader || outOfSight || scrolledAway) {
      // Embedded playback stops behind a modal or without a place on the page, never because its list was scrolled.
      if (embedded && hasMedia && outOfSight && !now.state.podcast.problem && now.state.podcast.playingId === now.item.id) {
        store.togglePodcastPlay(now.item.id);
      }
      previousSlot?.removeAttribute('data-video-mounted');
      grip.show(null);
      host.style.visibility = 'hidden';
      syncClearance(miniCardBox, null);
      return;
    }
    if (previousSlot !== inItem?.slot || !inReader) previousSlot?.removeAttribute('data-video-mounted');
    if (inReader) inItem.slot.setAttribute('data-video-mounted', '');
    const backdrop = inReader && inItem.slot.matches('.stg') ? inItem.slot.style.getPropertyValue('--video-backdrop') : '';
    Object.assign(host.style, {
      backgroundColor: backdrop,
      top: `${box.top}px`, left: `${box.left}px`, width: `${box.width}px`, height: `${box.height}px`,
      clipPath: inReader && inItem.shown < 1 ? `inset(${inItem.above}px 0 ${inItem.below}px)`
        : above || below ? `inset(${above}px 0 ${below}px)` : '',
      visibility: '',
    });
    if (topDock) root.style.setProperty('--player-top-pad', `${Math.ceil(box.height + GRIP_HEIGHT + 16)}px`);
    grip.show(!embedded && !inReader && narrow ? box : null, { narrow, resizable: false });
    const gripEl = root.querySelector('.video-grip');
    const gripTop = gripEl && !gripEl.hidden ? gripEl.getBoundingClientRect().top : null;
    syncClearance(!side && !inReader ? (miniCardBox || box) : null, gripTop);
  }

  let isAsked = false;
  const placeSoon = () => {
    if (isAsked) return;
    isAsked = true;
    requestAnimationFrame(() => {
      isAsked = false;
      place();
    });
  };
  const unsubscribe = store.subscribe((state) => {
    shown = { state, video: videoOf(state) };
    // Once another item opens, the video can return to its reader when its item opens again.
    const { podcast, selectedId } = state;
    if (podcast.videoInMini && selectedId !== podcast.currentId) store.setVideoInMini(false);
    if (host.hidden) {
      place();
      placeSoon();
    } else {
      placeSoon();
    }
  });
  const placeIfVideo = () => {
    if (shown?.video) placeSoon();
  };
  const placeOnScroll = ({ target }) => {
    if (!shown || shown.video) return placeSoon();
    // An audio bar moves or hides only when this scroller contains its bar or the episode controls.
    if (shown.state.podcast?.currentId && target.querySelector?.('.now-playing, .episode-panel')) placeSoon();
  };
  video.addEventListener('loadedmetadata', placeSoon);
  root.addEventListener('scroll', placeOnScroll, { capture: true, passive: true });
  root.addEventListener('focusin', placeIfVideo);
  root.addEventListener('input', placeIfVideo);
  for (const moved of ['transitionend', 'animationend']) document.addEventListener(moved, placeSoon);
  window.addEventListener('resize', placeSoon);
  video.addEventListener('enterpictureinpicture', placeSoon);
  video.addEventListener('leavepictureinpicture', placeSoon);
  document.addEventListener('visibilitychange', placeSoon);
  const sizes = new ResizeObserver(placeSoon);
  sizes.observe(root);
  // Menus and the dialogs of Settings stand beside the page.
  const beside = [{ childList: true }, { subtree: true, attributeFilter: ['open'] }].map((what) => {
    const observer = new MutationObserver(placeSoon);
    observer.observe(document.body, what);
    return observer;
  });

  return {
    /** @returns {HTMLVideoElement | YouTubeMedia | null} */
    rememberOpener: element => { opener = element; },
    mediaFor: ({ by }) => ({ video, youtube })[by] || null,
    stop() {
      root.removeEventListener('click', videoClick);
      root.removeEventListener('keydown', escapeVideo, true);
      root.removeEventListener('scroll', placeOnScroll, true);
      root.removeEventListener('focusin', placeIfVideo);
      root.removeEventListener('input', placeIfVideo);
      unsubscribe();
      sizes.disconnect();
      beside.forEach((observer) => observer.disconnect());
      window.removeEventListener('resize', placeSoon);
      document.removeEventListener('visibilitychange', placeSoon);
      for (const moved of ['transitionend', 'animationend']) document.removeEventListener(moved, placeSoon);
      grip.remove();
      host.remove();
      applyClearance(document.documentElement, { micBottom: null, micRight: null, toastBottom: null });
    },
  };
}

/** The place in the open item, and how much of it is between the buttons above the text and the end of the column. */
function partInView(root, id) {
  // The last one lies in front of the others.
  const slots = [...root.querySelectorAll('.flow .video-slot, .detail-col .video-slot, .focus-scroll .video-slot')].filter((one) => one.dataset.id === id).reverse();
  return slots.map(shownPart).find(Boolean) || null;
}

function shownPart(slot) {
  const box = slot.getBoundingClientRect();
  if (!box.height || getComputedStyle(slot).visibility === 'hidden') return null;
  const column = slot.closest('.flow, .detail-col, .focus-scroll');
  const heads = [...column.querySelectorAll('.reader-back, .reader-head, .commands, [data-reader-toolbar], .vtbr')].filter((head) => getComputedStyle(head).position === 'sticky' && head.getClientRects().length);
  const edges = column.getBoundingClientRect();
  if (box.left < edges.left - 1 || box.left >= window.innerWidth) return null;
  const top = Math.max(edges.top, ...heads.map((head) => head.getBoundingClientRect().bottom));
  const above = Math.max(0, top - box.top);
  const below = Math.max(0, box.bottom - edges.bottom);
  return { slot, box, above, below, isFlow: column.matches('.flow'), shown: Math.max(0, box.height - above - below) / box.height };
}

/** What lies in front of the page now. A dialog of the browser itself covers everything. */
function coversOf(except = null, ignored = null) {
  if (document.querySelector('dialog:modal')) return [{ top: 0, left: 0, right: window.innerWidth, bottom: window.innerHeight }];
  return [...document.querySelectorAll(IN_FRONT)]
    .filter(element => element !== except && !(ignored && element.matches(ignored)) && (!element.matches('.panel') || getComputedStyle(element).position === 'fixed'))
    .map((element) => element.getBoundingClientRect());
}

/** Visible inputs, composers and send/undo controls that the floating mini player must never cover. */
function protectedRects(root) {
  const out = [];
  for (const el of root.querySelectorAll(PROTECTED_TARGETS)) {
    if (el.closest('.now-video, .video-stage, [inert]')) continue;
    if (!el.getClientRects().length) continue;
    if (getComputedStyle(el).visibility === 'hidden') continue;
    const b = el.getBoundingClientRect();
    if (!b.width || !b.height) continue;
    if (b.bottom <= 0 || b.top >= window.innerHeight || b.right <= 0 || b.left >= window.innerWidth) continue;
    out.push({ left: b.left, top: b.top, right: b.right, bottom: b.bottom });
  }
  return out;
}

const overlaps = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
