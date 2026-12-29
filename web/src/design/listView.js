export function renderListView(action, label, view) {
  const button = (id, title) => `<button type="button" data-action="${action}" data-view="${id}" aria-pressed="${view === id}">${title}</button>`;
  return `<div class="seg list-view" role="group" aria-label="${label}">${button('cards', 'Cards')}${button('list', 'List')}</div>`;
}
