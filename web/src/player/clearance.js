/**
 * Keeps floating chrome (the floating mic and toasts) clear of the player — both the bottom audio bar and the
 * floating or docked mini video player — at every viewport width.
 */
const GAP = 12;
const EDGE = 12;
const MIC_SIZE = 44;

/**
 * Pure calculation so it can be verified without a DOM.
 * @param {{
 *   viewport: { width: number, height: number },
 *   barRect?: { top: number, bottom: number, left: number, right: number, width: number, height: number } | null,
 *   videoRect?: { top: number, bottom: number, left: number, right: number, width: number, height: number } | null,
 *   gripTop?: number | null,
 *   dock?: 'bottom' | 'top' | null,
 *   isNarrow?: boolean,
 *   micSize?: number,
 * }} input
 */
export function computeClearance({ viewport, barRect = null, videoRect = null, gripTop = null, dock = 'bottom', isNarrow = false, micSize = MIC_SIZE }) {
  const hasBar = Boolean(barRect && barRect.width > 0 && barRect.height > 0);
  const hasVideo = Boolean(videoRect && videoRect.width > 0 && videoRect.height > 0);
  if (!hasBar && !hasVideo) return { micBottom: null, micRight: null, toastBottom: null };

  const videoTop = hasVideo ? Math.min(videoRect.top, Number.isFinite(gripTop) ? gripTop : videoRect.top) : null;
  const barClearBottom = hasBar ? Math.round(viewport.height - barRect.top + GAP) : null;

  let micBottom = null;
  let micRight = null;

  const nearBottomRight = hasVideo && (isNarrow || (videoRect.right > viewport.width - 160 && videoRect.bottom > viewport.height - 160));
  const canSitAboveVideo = nearBottomRight && dock !== 'top' && videoTop - GAP - micSize >= 8;
  if (canSitAboveVideo) {
    const aboveVideo = Math.round(viewport.height - videoTop + GAP);
    micBottom = barClearBottom !== null ? Math.max(aboveVideo, barClearBottom) : aboveVideo;
    const rightAnchor = isNarrow && hasBar ? viewport.width - barRect.right + EDGE : viewport.width - videoRect.right;
    micRight = Math.max(EDGE, Math.min(viewport.width - micSize - EDGE, Math.round(rightAnchor)));
  } else if (hasBar) {
    micBottom = barClearBottom;
    micRight = Math.max(EDGE, Math.min(viewport.width - micSize - EDGE, Math.round(viewport.width - barRect.right + EDGE)));
  }

  let toastBottom = barClearBottom;
  if (hasVideo && dock !== 'top') {
    const aboveVideo = Math.round(viewport.height - videoTop + GAP);
    const nearBottomLeft = videoRect.left < 420 && videoRect.bottom > viewport.height - 160;
    if (isNarrow || nearBottomLeft) {
      toastBottom = toastBottom !== null ? Math.max(toastBottom, aboveVideo) : aboveVideo;
    }
  }

  return { micBottom, micRight, toastBottom };
}

const intersectionArea = (a, b, pad = 0) => {
  const x = Math.min(a.right, b.right + pad) - Math.max(a.left, b.left - pad);
  const y = Math.min(a.bottom, b.bottom + pad) - Math.max(a.top, b.top - pad);
  return x > 0 && y > 0 ? x * y : 0;
};

/**
 * Picks a desktop corner (or vertical dock above/below an obstacle) for the floating mini video player so it never
 * covers a composer, input, send/undo control, or toast. Pure so it can be unit-tested without a DOM.
 * @param {{
 *   viewport: { width: number, height: number },
 *   miniSize: { width: number, height: number },
 *   obstacles?: { left: number, top: number, right: number, bottom: number }[],
 *   toastRect?: { left: number, top: number, right: number, bottom: number, width?: number, height?: number } | null,
 *   topOffset?: number,
 *   margin?: number,
 *   gap?: number,
 * }} input
 * @returns {{ corner: 'br' | 'bl' | 'tr' | 'tl', customTop: number | null }}
 */
export function pickMiniPlacement({ viewport, miniSize, obstacles = [], toastRect = null, topOffset = 76, margin = 20, gap = 12 }) {
  const { width: W, height: H } = viewport;
  const { width: w, height: h } = miniSize;
  const rectAt = (left, top) => ({ left, top, right: left + w, bottom: top + h });
  const leftX = Math.max(0, Math.min(margin, W - w));
  const rightX = Math.max(0, Math.min(W - w, W - margin - w));
  const topY = Math.max(0, Math.min(topOffset, H - h));
  const bottomY = Math.max(topY, H - margin - h);

  /** @type {{ corner: 'br' | 'bl' | 'tr' | 'tl', customTop: number | null, rect: { left: number, top: number, right: number, bottom: number } }[]} */
  const candidates = [
    { corner: 'br', customTop: null, rect: rectAt(rightX, bottomY) },
    { corner: 'bl', customTop: null, rect: rectAt(leftX, bottomY) },
    { corner: 'tr', customTop: null, rect: rectAt(rightX, topY) },
    { corner: 'tl', customTop: null, rect: rectAt(leftX, topY) },
  ];

  // Fallback candidates docked directly above or below an obstructing composer when all four corners touch something.
  for (const obs of obstacles) {
    for (const top of [obs.top - gap - h, obs.bottom + gap]) {
      if (top < topY || top + h > H - margin) continue;
      const roundedTop = Math.round(top);
      candidates.push({ corner: 'tr', customTop: roundedTop, rect: rectAt(rightX, roundedTop) });
      candidates.push({ corner: 'tl', customTop: roundedTop, rect: rectAt(leftX, roundedTop) });
    }
  }

  const score = (candidate) => {
    let exact = 0;
    let padded = 0;
    for (const obs of obstacles) {
      exact += intersectionArea(candidate.rect, obs, 0);
      padded += intersectionArea(candidate.rect, obs, 4);
    }
    if (toastRect) {
      if (candidate.corner === 'bl' && candidate.customTop === null) {
        // In bottom-left, clearance lifts the toast directly above the mini player; check the lifted toast still fits cleanly.
        const toastH = toastRect.height ?? (toastRect.bottom - toastRect.top);
        const toastW = toastRect.width ?? (toastRect.right - toastRect.left);
        const liftedTop = candidate.rect.top - gap - toastH;
        const lifted = { left: toastRect.left, top: liftedTop, right: toastRect.left + toastW, bottom: candidate.rect.top - gap };
        if (liftedTop < topOffset) {
          exact += (topOffset - liftedTop) * Math.max(1, toastW);
          padded += (topOffset - liftedTop) * Math.max(1, toastW);
        }
        for (const obs of obstacles) {
          exact += intersectionArea(lifted, obs, 0);
          padded += intersectionArea(lifted, obs, 4);
        }
      } else {
        exact += intersectionArea(candidate.rect, toastRect, 0);
        padded += intersectionArea(candidate.rect, toastRect, 4);
      }
    }
    return { exact, padded };
  };

  let best = candidates[0];
  let bestScore = score(best);
  if (bestScore.exact === 0 && bestScore.padded === 0) return { corner: best.corner, customTop: best.customTop };

  for (let i = 1; i < candidates.length; i += 1) {
    const candidate = candidates[i];
    const next = score(candidate);
    if (next.exact === 0 && next.padded === 0) return { corner: candidate.corner, customTop: candidate.customTop };
    if (next.exact < bestScore.exact || (next.exact === bestScore.exact && next.padded < bestScore.padded)) {
      best = candidate;
      bestScore = next;
    }
  }
  return { corner: best.corner, customTop: best.customTop };
}

/**
 * Applies the computed clearance as CSS custom properties on `:root`.
 * @param {HTMLElement} target
 * @param {{ micBottom: number | null, micRight: number | null, toastBottom: number | null }} clearance
 */
export function applyClearance(target, { micBottom, micRight, toastBottom }) {
  const set = (name, value) => {
    if (value === null || value === undefined) target.style.removeProperty(name);
    else target.style.setProperty(name, `${value}px`);
  };
  set('--player-mic-bottom', micBottom);
  set('--player-mic-right', micRight);
  set('--player-toast-bottom', toastBottom);
}
