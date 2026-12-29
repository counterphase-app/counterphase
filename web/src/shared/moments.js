/** "In this episode" or "In this video": where the topics are taken up, from the transcript. See server/modules/ai/moments.mjs. */
import { escapeHtml, formatTime } from './html.js';

const momentsOf = (item) => (!item?.private && item?.moments?.length ? item.moments : []);

/** The first two, under the summary of a row in the Feed. */
export function momentsLine(item) {
  const first = momentsOf(item).slice(0, 2);
  return first.length ? `<span class="mom-line">${first.map(({ at, topic }) => `<span><b>${formatTime(at)}</b> ${escapeHtml(topic)}</span>`).join('')}</span>` : '';
}

/** All of them, in the reader and beside the player. A press plays from there. */
export function renderMomentList(item) {
  const all = momentsOf(item);
  if (!all.length) return '';
  const id = escapeHtml(item.id);
  const title = item.kind === 'video' ? 'In this video' : 'In this episode';
  return `<section class="moments" aria-label="${title}"><h3>${title}</h3><ul role="list">${all.map(({ at, topic }) => `
    <li><button type="button" class="cue-row" data-action="pod-seek" data-id="${id}" data-sec="${Number(at)}"><span class="cue-time">${formatTime(at)}</span><span class="cue-text">${escapeHtml(topic)}</span></button></li>`).join('')}</ul></section>`;
}
