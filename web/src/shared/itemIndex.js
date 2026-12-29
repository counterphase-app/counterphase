/**
 * The items by id, worked out once for each list of items. Rows ask whether their item is still one of the items, and
 * scanning the whole list for each row made long lists slow to draw. Lists of items are replaced, never changed in
 * place, so the index of a list stays right.
 * @param {Array<{ id: string }>} items
 * @returns {Map<string, any>}
 */
export function itemsById(items) {
  let index = indexes.get(items);
  if (!index) {
    index = new Map(items.map((item) => [item.id, item]));
    indexes.set(items, index);
  }
  return index;
}

const indexes = new WeakMap();
