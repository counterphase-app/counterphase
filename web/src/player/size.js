/**
 * Pure sizing, snapping, height-cap, and storage validation for the mini video player.
 */
export const LANDSCAPE_SIZES = Object.freeze({ S: 320, M: 480, L: 640 });
export const PORTRAIT_SIZES = Object.freeze({ S: 200, M: 280, L: 360 });
export const SIZE_NAMES = Object.freeze(['S', 'M', 'L']);

export const DESKTOP_MAX_WIDTH_SHARE = 0.50;
export const DESKTOP_MAX_HEIGHT_SHARE = 0.40;
export const NARROW_MAX_HEIGHT_SHARE = 0.33;
export const NARROW_MARGIN = 16;
export const GRIP_HEIGHT = 22;
export const EDGE = 8;

/** @param {'landscape' | 'portrait'} orientation */
export const aspectOf = (orientation) => (orientation === 'portrait' ? 9 / 16 : 16 / 9);

/** @param {'landscape' | 'portrait'} orientation */
export const presetsOf = (orientation) => (orientation === 'portrait' ? PORTRAIT_SIZES : LANDSCAPE_SIZES);

/**
 * Min and max width for the floating desktop mini player (≥761px), honouring:
 * - min S, max L
 * - max 50% of viewport width
 * - max 40% of viewport height (portrait width follows from the height cap)
 *
 * @param {{ width: number, height: number }} viewport
 * @param {'landscape' | 'portrait'} orientation
 */
export function desktopLimits(viewport, orientation = 'landscape') {
  const presets = presetsOf(orientation);
  const aspect = aspectOf(orientation);
  const byWidth = Math.floor(viewport.width * DESKTOP_MAX_WIDTH_SHARE);
  const byHeight = Math.floor(viewport.height * DESKTOP_MAX_HEIGHT_SHARE * aspect);
  const maxWidth = Math.max(120, Math.min(presets.L, byWidth, byHeight));
  const minWidth = Math.min(presets.S, maxWidth);
  return { minWidth, maxWidth };
}

/**
 * Dimensions for a named snap size ('S' | 'M' | 'L'), clamped to the current viewport limits.
 * @param {'S' | 'M' | 'L'} name
 * @param {{ width: number, height: number }} viewport
 * @param {'landscape' | 'portrait'} orientation
 */
export function sizeForPreset(name, viewport, orientation = 'landscape') {
  const presets = presetsOf(orientation);
  const { minWidth, maxWidth } = desktopLimits(viewport, orientation);
  const target = presets[name] ?? presets.M;
  const width = Math.max(minWidth, Math.min(maxWidth, target));
  const height = Math.round(width / aspectOf(orientation));
  return { width, height };
}

/**
 * Nearest snap size ('S' | 'M' | 'L') for a dragged width.
 * @param {number} width
 * @param {{ width: number, height: number }} viewport
 * @param {'landscape' | 'portrait'} orientation
 * @returns {'S' | 'M' | 'L'}
 */
export function nearestSnap(width, viewport, orientation = 'landscape') {
  let best = /** @type {'S' | 'M' | 'L'} */ ('M');
  let bestDist = Infinity;
  for (const name of SIZE_NAMES) {
    const candidate = sizeForPreset(name, viewport, orientation).width;
    const dist = Math.abs(width - candidate);
    if (dist < bestDist) {
      bestDist = dist;
      best = name;
    }
  }
  return best;
}

/**
 * Steps a snap size up (+1) or down (-1) through S / M / L.
 * @param {'S' | 'M' | 'L'} current
 * @param {1 | -1} delta
 * @returns {'S' | 'M' | 'L'}
 */
export function stepSnap(current, delta) {
  const index = SIZE_NAMES.indexOf(current);
  const next = Math.max(0, Math.min(SIZE_NAMES.length - 1, (index < 0 ? 1 : index) + delta));
  return SIZE_NAMES[next];
}

/**
 * Docked video dimensions for narrow viewports (≤760px):
 * - 16px horizontal margins
 * - Height capped at 33% of viewport height
 * - Landscape 16:9; Portrait 9:16 (width follows from height cap)
 *
 * @param {{ width: number, height: number }} viewport
 * @param {'landscape' | 'portrait'} orientation
 */
export function narrowVideoSize(viewport, orientation = 'landscape') {
  const aspect = aspectOf(orientation);
  const maxHeight = Math.max(120, Math.floor(viewport.height * NARROW_MAX_HEIGHT_SHARE));
  const maxWidth = Math.max(120, viewport.width - NARROW_MARGIN * 2);
  if (orientation === 'portrait') {
    const width = Math.min(maxWidth, Math.round(maxHeight * aspect));
    const height = Math.round(width / aspect);
    return { width, height };
  }
  const width = Math.min(maxWidth, Math.round(maxHeight * aspect));
  const height = Math.round(width / aspect);
  return { width, height };
}

/**
 * Validates a stored layout entry `{ size, left, top }` against the current viewport.
 * Returns `null` if the stored size or position no longer fits (caller should reset storage).
 *
 * @param {{ size?: string, left?: number, top?: number } | null | undefined} stored
 * @param {{ width: number, height: number }} viewport
 * @param {'landscape' | 'portrait'} orientation
 */
export function validateStoredLayout(stored, viewport, orientation = 'landscape') {
  if (!stored || typeof stored !== 'object') return null;
  const presets = presetsOf(orientation);
  const aspect = aspectOf(orientation);
  const size = SIZE_NAMES.includes(stored.size) ? /** @type {'S' | 'M' | 'L'} */ (stored.size) : null;
  if (!size) return null;

  const { maxWidth } = desktopLimits(viewport, orientation);
  const naturalWidth = presets[size];
  // If the stored preset itself no longer fits inside the viewport caps, reset.
  if (naturalWidth > maxWidth) return null;

  const width = naturalWidth;
  const height = Math.round(width / aspect);
  const hasPos = Number.isFinite(stored.left) && Number.isFinite(stored.top);
  if (hasPos) {
    if (stored.left < 0 || stored.top < GRIP_HEIGHT || stored.left + width > viewport.width || stored.top + height > viewport.height) {
      return null;
    }
    return { size, left: stored.left, top: stored.top };
  }
  return { size, left: null, top: null };
}
