export function renderList(items, renderers) {
  return items.map(({ type, props }) => renderers[type](props)).join('\n');
}
