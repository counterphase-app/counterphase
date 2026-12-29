/** Start with the next two rows near the open item, then the previous row and the top of the list. */
export function createPrefetchRows() {
  let position = -1;
  return (items, selectedId) => {
    if (selectedId && items[position]?.id !== selectedId) position = items.findIndex(({ id }) => id === selectedId);
    const candidates = selectedId && position >= 0
      ? [...items.slice(position + 1, position + 3), ...items.slice(Math.max(0, position - 1), position), ...items.slice(0, 3)]
      : items.slice(0, 3);
    return [...new Map(candidates.filter(({ id }) => id !== selectedId).map((item) => [item.id, item])).values()];
  };
}
