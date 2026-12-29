/** Keeps the keyboard where the person was: what they pressed is replaced by another control when the page is drawn. */
export function focusSoon(root, selector) {
  if (typeof requestAnimationFrame !== 'function') return;
  requestAnimationFrame(() => /** @type {HTMLElement | null} */ (root?.querySelector(selector))?.focus({ preventScroll: true }));
}
