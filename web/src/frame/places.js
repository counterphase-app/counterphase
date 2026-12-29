/** Where the person is in the list and in the open text, also when something above it changes height. */

export const listScroller = root => root.querySelector('.feed-col .lst, .feed-col .memo, .feed-col .ag') || root.querySelector('.feed-col');

/** Keeps the first visible row where it is. */
export function holdList(root, makeVisible) {
  const column = listScroller(root);
  if (!column?.scrollTop) return () => {};
  const { top } = column.getBoundingClientRect();
  if (column.querySelector('.story-feed')) {
    const readingTop = column.querySelector('.list-head')?.getBoundingClientRect().bottom ?? top;
    const anchors = [...column.querySelectorAll('[data-story-id]')].flatMap((row) => {
      const box = row.getBoundingClientRect();
      return box.bottom > readingTop && box.height > 0 ? [{ id: row.dataset.storyId, top: box.top - top }] : [];
    }).sort((a, b) => a.top - b.top);
    return () => {
      const list = listScroller(root);
      if (!list) return false;
      const listTop = list.getBoundingClientRect().top;
      for (const anchor of anchors) {
        const row = list.querySelector(`[data-story-id="${CSS.escape(anchor.id)}"]`);
        if (!row) continue;
        const disclosure = row.closest('details');
        if (disclosure) disclosure.open = true;
        const box = row.getBoundingClientRect();
        if (!box.height) continue;
        const shift = box.top - listTop - anchor.top;
        if (Math.abs(shift) > 0.5) list.scrollTop += shift;
        return true;
      }
      return false;
    };
  }
  // The first row itself can go, for example when the person's agent asks for less of its topic.
  const rows = [...column.querySelectorAll('.item-card[data-id], [data-feed-type][data-id]')].flatMap((row) => {
    const box = row.getBoundingClientRect();
    return box.bottom > top && box.bottom > box.top ? [{ id: row.dataset.id, top: box.top - top }] : [];
  });
  // Cards and List draw new rows for the same items, so a row that went is found again by its item.
  return () => {
    const list = listScroller(root);
    if (!list) return false;
    const listTop = list.getBoundingClientRect().top;
    for (const { id, top: wanted } of rows) {
      const css = `:is(.item-card, [data-feed-type])[data-id="${CSS.escape(id)}"]`;
      let row = list.querySelector(css);
      if (!row) {
        makeVisible?.(id);
        row = list.querySelector(css);
      }
      if (!row) continue;
      const box = row.getBoundingClientRect();
      if (box.bottom <= box.top) continue;
      const shift = box.top - listTop - wanted;
      if (Math.abs(shift) > 0.5) list.scrollTop += shift;
      return true;
    }
    return false;
  };
}

/** Keeps the text of the open item where it is. */
export function holdText(root) {
  const column = root.querySelector('.detail-col');
  const text = column?.querySelector('.prose, .tx');
  // Files, notes, a picture or a player stand above the text. From the top they push the text down, not the title away.
  if (!text || (!column.scrollTop && (column.matches('.kind-mail') || !text.matches('.prose')))) return () => {};
  const { top } = text.getBoundingClientRect();
  return () => {
    if (text.isConnected) column.scrollTop += text.getBoundingClientRect().top - top;
  };
}
