import { escapeHtml as esc } from './html.js';
import { iconSvg } from './icons.js';

export function renderStoryCopies(item) {
  if (!item.storyCopies?.length) return '';
  const count = new Set(item.storyCopies.map(({ source }) => source)).size;
  return `<details class="story-copies" data-key="story-copies-${esc(item.id)}">
    <summary>${iconSvg('down', 12)}Also from ${count} other ${count === 1 ? 'source' : 'sources'}</summary>
    <ul>${item.storyCopies.map(({ id, source, title }) => `<li>
      <button type="button" data-action="select-item" data-id="${esc(id)}" aria-label="${esc(source)} · ${esc(title)}">
        ${esc(source)}${title === item.title ? '' : `<span class="story-copy-title">${esc(title)}</span>`}
      </button></li>`).join('')}</ul>
  </details>`;
}
