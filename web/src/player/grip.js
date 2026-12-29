/**
 * Moving and resizing the mini video player. The player itself takes every click, and YouTube wants nothing in front
 * of it, so there is a neutral grip bar on top to drag and a corner handle facing the centre of the screen to resize.
 * Position and snap size (S/M/L) are remembered per device in localStorage, separately for landscape and portrait,
 * and reset automatically if they no longer fit the viewport.
 */
import {
  EDGE,
  GRIP_HEIGHT,
  aspectOf,
  desktopLimits,
  nearestSnap,
  sizeForPreset,
  stepSnap,
  validateStoredLayout,
} from './size.js';

export const STORAGE_KEY = 'counterphase.web.video-place.v2';
const STEP = 24;
const SNAP_MS = 130;
const KEYS = { ArrowLeft: [-STEP, 0], ArrowRight: [STEP, 0], ArrowUp: [0, -STEP], ArrowDown: [0, STEP] };

const RESIZE_ICON = '<svg class="ic" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M2.5 9.5L9.5 2.5M5.5 9.5L9.5 5.5"/></svg>';

/**
 * Corner facing the centre of the screen.
 * @param {{ left: number, top: number, width: number, height: number }} box
 * @param {{ width: number, height: number }} viewport
 * @returns {'nw' | 'ne' | 'sw' | 'se'}
 */
export function cornerFacingCentre(box, viewport) {
  const cx = box.left + box.width / 2;
  const cy = box.top + box.height / 2;
  const v = cy >= viewport.height / 2 ? 'n' : 's';
  const h = cx >= viewport.width / 2 ? 'w' : 'e';
  return /** @type {'nw' | 'ne' | 'sw' | 'se'} */ (`${v}${h}`);
}

/** @param {HTMLElement} root @param {() => void} onMove @param {{ onDockChange?: (dock: 'top' | 'bottom') => void }} [options] */
export function createGrip(root, onMove, options = {}) {
  const grip = document.createElement('button');
  const mod = /Mac|iPhone|iPad|iPod/.test(globalThis.navigator?.platform || '') ? 'Option' : 'Alt';
  Object.assign(grip, {
    type: 'button',
    className: 'video-grip',
    hidden: true,
    title: 'Drag to move. Double-click to put it back.',
  });
  grip.setAttribute('aria-label', `Move the video with the arrow keys. Resize with ${mod}+Plus and ${mod}+Minus. Home puts it back.`);

  const handle = document.createElement('button');
  Object.assign(handle, {
    type: 'button',
    className: 'video-resize',
    hidden: true,
    title: 'Drag to resize',
  });
  handle.setAttribute('aria-label', 'Resize the video');
  handle.innerHTML = RESIZE_ICON;

  root.append(grip, handle);

  let stored = readAll();
  /** @type {'landscape' | 'portrait'} */
  let currentOrientation = 'landscape';
  let narrowMode = false;
  let held = null;
  let resizing = null;
  let liveSize = null;
  let snapTimer = null;
  /** Where it is now. */
  let box = { top: 0, left: 0, width: 0, height: 0, right: 0, bottom: 0 };

  const viewportNow = () => ({ width: window.innerWidth, height: window.innerHeight });
  const within = (value, size, whole) => Math.max(EDGE, Math.min(value, whole - size - EDGE));

  function writeAll() {
    try {
      const hasAny = stored.landscape || stored.portrait;
      if (hasAny) localStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
      else localStorage.removeItem(STORAGE_KEY);
    } catch {
      // This browser keeps nothing. It stays there until the page closes.
    }
  }

  function entryFor(orientation, viewport) {
    const raw = stored[orientation];
    if (!raw) return null;
    const valid = validateStoredLayout(raw, viewport, orientation);
    if (!valid) {
      delete stored[orientation];
      writeAll();
      return null;
    }
    return valid;
  }

  function saveOrientation(orientation, next) {
    if (next) stored[orientation] = next;
    else delete stored[orientation];
    writeAll();
  }

  function triggerSnapAnimation() {
    clearTimeout(snapTimer);
    root.dataset.videoSnap = '1';
    snapTimer = setTimeout(() => {
      delete root.dataset.videoSnap;
    }, SNAP_MS);
  }

  function putSpot(next) {
    const vp = viewportNow();
    if (!next) {
      liveSize = null;
      saveOrientation(currentOrientation, null);
      triggerSnapAnimation();
      onMove();
      return;
    }
    const existing = entryFor(currentOrientation, vp);
    const size = existing?.size || 'M';
    const left = within(next.left, box.width, vp.width);
    const top = Math.max(GRIP_HEIGHT, within(next.top, box.height, vp.height));
    saveOrientation(currentOrientation, { size, left, top });
    onMove();
  }

  function setSnapSize(nextSize) {
    const vp = viewportNow();
    const existing = entryFor(currentOrientation, vp);
    const { width, height } = sizeForPreset(nextSize, vp, currentOrientation);
    let left = existing?.left ?? null;
    let top = existing?.top ?? null;
    if (Number.isFinite(left) && Number.isFinite(top)) {
      left = within(left, width, vp.width);
      top = Math.max(GRIP_HEIGHT, within(top, height, vp.height));
    }
    liveSize = null;
    saveOrientation(currentOrientation, Number.isFinite(left) ? { size: nextSize, left, top } : { size: nextSize });
    triggerSnapAnimation();
    onMove();
  }

  function stepSize(delta) {
    if (narrowMode) return false;
    const vp = viewportNow();
    const current = entryFor(currentOrientation, vp)?.size || 'M';
    const next = stepSnap(current, delta);
    if (next !== current) setSnapSize(next);
    return true;
  }

  // ---- Moving via grip -----------------------------------------------------------------------------

  grip.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    grip.setPointerCapture(event.pointerId);
    if (narrowMode) {
      held = { narrow: true, startY: event.clientY };
    } else {
      held = { narrow: false, x: event.clientX - box.left, y: event.clientY - box.top };
    }
  });
  grip.addEventListener('pointermove', (event) => {
    if (!held) return;
    if (held.narrow) {
      const dy = event.clientY - held.startY;
      if (Math.abs(dy) >= 40) {
        options.onDockChange?.(dy < 0 ? 'top' : 'bottom');
        held.startY = event.clientY;
      }
      return;
    }
    putSpot({ left: event.clientX - held.x, top: event.clientY - held.y });
  });
  for (const end of ['pointerup', 'pointercancel']) grip.addEventListener(end, () => (held = null));

  grip.addEventListener('dblclick', () => {
    if (narrowMode) {
      options.onDockChange?.('bottom');
      return;
    }
    putSpot(null);
  });

  grip.addEventListener('keydown', (event) => {
    if (narrowMode) return;
    const by = KEYS[event.key];
    if (!by && event.key !== 'Home') return;
    event.preventDefault();
    event.stopPropagation();
    putSpot(by ? { left: box.left + by[0], top: box.top + by[1] } : null);
  });

  // ---- Resizing via corner handle ------------------------------------------------------------------

  handle.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || narrowMode) return;
    event.stopPropagation();
    handle.setPointerCapture(event.pointerId);
    const vp = viewportNow();
    const corner = handle.dataset.corner || cornerFacingCentre(box, vp);
    const anchorX = corner.includes('w') ? box.left + box.width : box.left;
    const anchorY = corner.includes('n') ? box.top + box.height : box.top;
    resizing = { corner, anchorX, anchorY, orientation: currentOrientation, hadCustomSpot: Boolean(entryFor(currentOrientation, vp)?.left != null) };
    liveSize = { left: box.left, top: box.top, width: box.width, height: box.height };
  });

  handle.addEventListener('pointermove', (event) => {
    if (!resizing) return;
    const vp = viewportNow();
    const aspect = aspectOf(resizing.orientation);
    const { minWidth, maxWidth } = desktopLimits(vp, resizing.orientation);
    const rawW = resizing.corner.includes('w') ? resizing.anchorX - event.clientX : event.clientX - resizing.anchorX;
    const rawH = resizing.corner.includes('n') ? resizing.anchorY - event.clientY : event.clientY - resizing.anchorY;
    const fromBoth = Math.max(rawW, rawH * aspect);
    const width = Math.round(Math.max(minWidth, Math.min(maxWidth, fromBoth)));
    const height = Math.round(width / aspect);
    let left = resizing.corner.includes('w') ? resizing.anchorX - width : resizing.anchorX;
    let top = resizing.corner.includes('n') ? resizing.anchorY - height : resizing.anchorY;
    left = within(left, width, vp.width);
    top = Math.max(GRIP_HEIGHT, within(top, height, vp.height));
    liveSize = { left, top, width, height };
    onMove();
  });

  function finishResize() {
    if (!resizing) return;
    const vp = viewportNow();
    const { orientation, corner, anchorX, anchorY, hadCustomSpot } = resizing;
    const finalW = liveSize ? liveSize.width : box.width;
    resizing = null;
    liveSize = null;
    const snap = nearestSnap(finalW, vp, orientation);
    const { width, height } = sizeForPreset(snap, vp, orientation);
    if (hadCustomSpot) {
      let left = corner.includes('w') ? anchorX - width : anchorX;
      let top = corner.includes('n') ? anchorY - height : anchorY;
      left = within(left, width, vp.width);
      top = Math.max(GRIP_HEIGHT, within(top, height, vp.height));
      saveOrientation(orientation, { size: snap, left, top });
    } else {
      saveOrientation(orientation, { size: snap });
    }
    triggerSnapAnimation();
    onMove();
  }
  for (const end of ['pointerup', 'pointercancel']) handle.addEventListener(end, finishResize);

  // ---- Keyboard Option+Plus / Option+Minus when player has focus -----------------------------------

  function onKeydown(event) {
    if (!event.altKey || event.ctrlKey || event.metaKey || narrowMode) return;
    const isPlus = event.code === 'Equal' || event.code === 'NumpadAdd' || event.key === '+' || event.key === '=' || event.key === '≠' || event.key === '±';
    const isMinus = event.code === 'Minus' || event.code === 'NumpadSubtract' || event.key === '-' || event.key === '−' || event.key === '–';
    if (!isPlus && !isMinus) return;
    const active = document.activeElement;
    const inPlayer = Boolean(
      active && (
        active === grip
        || active === handle
        || active.closest?.('.video-stage, .now-playing, .video-grip, .video-resize')
      ),
    );
    if (!inPlayer) return;
    event.preventDefault();
    event.stopPropagation();
    stepSize(isPlus ? 1 : -1);
  }
  window.addEventListener('keydown', onKeydown, { capture: true });

  return {
    /** Current snap preset ('S' | 'M' | 'L') for the given orientation, validating against viewport. */
    presetFor(orientation = 'landscape', viewport = viewportNow()) {
      currentOrientation = orientation;
      return entryFor(orientation, viewport)?.size || 'M';
    },
    /** The place and size for the small picture on desktop. */
    placeFor(usual, orientation = 'landscape') {
      currentOrientation = orientation;
      if (!usual.width) return usual;
      const vp = viewportNow();
      if (liveSize) {
        const { left, top, width, height } = liveSize;
        return { left, top, width, height, right: left + width, bottom: top + height };
      }
      const saved = entryFor(orientation, vp);
      const sizeName = saved?.size || 'M';
      const { width, height } = sizeForPreset(sizeName, vp, orientation);
      if (saved && Number.isFinite(saved.left) && Number.isFinite(saved.top)) {
        const left = within(saved.left, width, vp.width);
        const top = Math.max(GRIP_HEIGHT, within(saved.top, height, vp.height));
        return { left, top, width, height, right: left + width, bottom: top + height };
      }
      // Default bottom-right anchor using `usual`'s bottom-right edge.
      const left = within(usual.right - width, width, vp.width);
      const top = Math.max(GRIP_HEIGHT, within(usual.bottom - height, height, vp.height));
      return { left, top, width, height, right: left + width, bottom: top + height };
    },
    /** Programmatically step size (S/M/L) or set preset. */
    setPreset(sizeName) {
      setSnapSize(sizeName);
    },
    stepSize,
    /** On top of the picture, or away. @param {typeof box | null} at @param {{ narrow?: boolean, resizable?: boolean }} [opts] */
    show(at, { narrow = false, resizable = !narrow } = {}) {
      narrowMode = narrow;
      grip.hidden = !at;
      handle.hidden = !at || !resizable;
      if (!at) return;
      box = at;
      Object.assign(grip.style, {
        top: `${at.top - GRIP_HEIGHT}px`,
        left: `${at.left}px`,
        width: `${at.width}px`,
        height: `${GRIP_HEIGHT + 12}px`,
      });
      if (resizable) {
        const vp = viewportNow();
        const corner = resizing ? resizing.corner : cornerFacingCentre(at, vp);
        handle.dataset.corner = corner;
        const size = 28;
        const offset = 8;
        const left = corner.includes('w') ? at.left - offset : at.left + at.width - size + offset;
        const top = corner.includes('n') ? at.top - offset : at.top + at.height - size + offset;
        Object.assign(handle.style, { top: `${top}px`, left: `${left}px` });
      }
    },
    remove() {
      clearTimeout(snapTimer);
      window.removeEventListener('keydown', onKeydown, { capture: true });
      grip.remove();
      handle.remove();
    },
  };
}

function readAll() {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    return parsed && typeof parsed === 'object' ? { ...parsed } : {};
  } catch {
    return {};
  }
}
