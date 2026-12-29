/** The Ask panel narrows the text, which then runs differently. The passage at the top stays at the top. */
const BLOCKS = 'article :is(h1, h2, h3, p, li, blockquote, figure, pre)';

export function holdFocusPlace(doc = globalThis.document) {
  const column = doc?.querySelector('.focus-scroll');
  if (!column?.scrollTop || typeof requestAnimationFrame !== 'function') return;
  const top = column.getBoundingClientRect().top;
  const blocks = [...column.querySelectorAll(BLOCKS)];
  const at = blocks.findIndex((block) => block.getBoundingClientRect().bottom > top + 1);
  if (at < 0) return;
  const box = blocks[at].getBoundingClientRect();
  const offset = (top - box.top) / Math.max(1, box.height);
  requestAnimationFrame(() => {
    const next = doc.querySelector('.focus-scroll');
    const block = next?.querySelectorAll(BLOCKS)[at];
    if (!block) return;
    const now = block.getBoundingClientRect();
    next.scrollTop += now.top + offset * now.height - next.getBoundingClientRect().top;
  });
}
