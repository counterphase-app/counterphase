/** What plays after this. It stays open while the person puts it in order. */
import { renderTime } from '../shared/itemTime.js';
import { escapeHtml } from '../shared/html.js';
import { iconSvg } from '../shared/icons.js';
import { closeMenu, openPopover } from '../shared/menu.js';

function draw(state) {
  const waiting = state.podcast.queue.map((id) => state.items.find((item) => item.id === id)).filter(Boolean);
  return `
    <h2>Up next</h2>
    <ol>${waiting.map((item, index) => `
      <li>
        <button type="button" class="queue-play" data-do="play" data-id="${escapeHtml(item.id)}" title="Play now">${iconSvg(item.kind, 16)}<span><b>${escapeHtml(item.title)}</b><em>${[escapeHtml(item.sourceLabel), renderTime(item.publishedAt)].filter(Boolean).join(' · ')}</em></span></button>
        <button type="button" class="icon-btn" data-do="next" data-id="${escapeHtml(item.id)}" aria-label="Play next: ${escapeHtml(item.title)}" title="Play next" ${index ? '' : 'disabled'}>${iconSvg('up', 16)}</button>
        <button type="button" class="icon-btn" data-do="remove" data-id="${escapeHtml(item.id)}" aria-label="Remove from the queue: ${escapeHtml(item.title)}" title="Remove from the queue">${iconSvg('close', 16)}</button>
      </li>`).join('')}</ol>
    ${waiting.length > 1 ? '<button type="button" class="btn" data-do="empty">Empty the queue</button>' : ''}`;
}

export function openQueue(anchor, store) {
  openPopover(anchor, 'Queue', 'queue-pop', () => draw(store.getState()), (button) => {
    const { do: act, id } = button.dataset;
    if (act === 'play') {
      closeMenu();
      store.togglePodcastPlay(id);
    } else if (act === 'next') store.queuePodcast(id, { isNext: true });
    else store.unqueuePodcast(act === 'remove' ? id : undefined);
    if (!store.getState().podcast.queue.length) closeMenu();
  });
}
