/** Where the small window of dictation goes: near the field, and never on top of what belongs to it. */
const GAP = 8;
const EDGE = 10;
const WHOLE = '.find-card, .cal-card, .passage-note, .modal-card';

/** The part of the screen that is free, also when a keyboard is open on a phone or a player bar is visible. */
function screen() {
  const view = window.visualViewport;
  const top = view?.offsetTop || 0;
  let bottom = top + (view?.height || window.innerHeight);
  const bar = document.querySelector('.now-playing');
  if (bar?.getClientRects().length) {
    const rect = bar.getBoundingClientRect();
    if (rect.height > 0) bottom = Math.min(bottom, rect.top - 4);
  }
  return { top, bottom, width: document.documentElement.clientWidth };
}

/**
 * @param {{ top: number, bottom: number, left: number, right: number }[]} around   What it stands near, best first
 * @param {{ width: number, height: number }} size @param {{ top: number, bottom: number, width: number }} free
 */
export function placeNear(around, { width, height }, free) {
  const left = (box) => Math.max(EDGE, Math.min(box.right - width, free.width - width - EDGE));
  for (const box of around) {
    if (box.bottom <= free.top || box.top >= free.bottom) continue;
    if (box.bottom + GAP + height <= free.bottom - EDGE) return { left: left(box), top: box.bottom + GAP };
    if (box.top - GAP - height >= free.top + EDGE) return { left: left(box), top: box.top - GAP - height };
  }
  return { left: Math.max(EDGE, (free.width - width) / 2), top: Math.max(free.top + EDGE, free.bottom - height - EDGE) };
}

export function moveTo(card, field) {
  const around = field?.getClientRects().length ? [field.closest(WHOLE), field.parentElement].filter(Boolean).map((part) => part.getBoundingClientRect()) : [];
  const { left, top } = placeNear(around, { width: card.offsetWidth, height: card.offsetHeight }, screen());
  card.style.left = `${Math.round(left)}px`;
  card.style.top = `${Math.round(top)}px`;
}
