/** The top of the readable area, below any sticky controls in the split reader. */
export function readingTop(column) {
  const controls = [...column.querySelectorAll(':is(.reader-back, .reader-head, .commands, [data-reader-toolbar], .vtbr)')];
  const sticky = controls.filter((control) => getComputedStyle(control).position === 'sticky');
  const inset = Math.max(0, ...sticky.map((control) => Number.parseFloat(getComputedStyle(control).top) + control.offsetHeight));
  return column.getBoundingClientRect().top + inset + 8;
}

export function readingBlock(text, top) {
  return [...text.children].find((block) => block.getBoundingClientRect().bottom > top);
}

/** Keep the visible passage through a change of width, type or reading view. */
export function holdArticle(root) {
  const column = root.querySelector('.focus-scroll, .detail-col');
  const text = column?.querySelector('.article-text[data-article]');
  if (!text || !column.scrollTop || !column.clientHeight) return null;
  const top = readingTop(column);
  const block = readingBlock(text, top);
  if (!block) return null;
  const box = block.getBoundingClientRect();
  // Still at the title and the byline: the text did not start yet, so there is no passage to go back to.
  if (block === text.firstElementChild && box.top >= top) return () => {};
  const offset = (top - box.top) / Math.max(1, box.height);

  return () => {
    const next = root.querySelector('.focus-scroll, .detail-col');
    const prose = next?.querySelector('.article-text[data-article]');
    if (!next?.clientHeight || prose?.dataset.article !== text.dataset.article) return;
    const passage = prose.querySelector(`[data-block="${block.dataset.block}"]`);
    if (!passage) return;
    const bounds = passage.getBoundingClientRect();
    next.scrollTop += bounds.top + offset * bounds.height - readingTop(next);
  };
}
