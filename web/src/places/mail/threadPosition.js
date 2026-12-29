/** Reveal the message heading below the sticky reader controls. */
export function scrollToThreadMessage(heading, { align = false } = {}) {
  const pane = heading?.closest('.detail-col');
  if (!pane?.clientHeight || pane.closest('[inert]')) return;
  const toolbar = pane.querySelector('[data-mail-toolbar], .reader-head');
  const top = (toolbar ? toolbar.getBoundingClientRect().bottom : pane.getBoundingClientRect().top) + 8;
  const bounds = heading.getBoundingClientRect();
  if (align || bounds.top < top || bounds.bottom > pane.getBoundingClientRect().bottom) {
    pane.scrollTop += bounds.top - top;
  }
}
