import { escapeHtml } from '../shared/html.js';
import { iconSvg } from '../shared/icons.js';
import { shortcutLabelOf } from '../shared/shortcuts.js';
import { sleepLabel } from './sleep.js';
import { speedOf } from './state.js';

/** What is below the line of an episode: skipping, speed, the sleep timer and the queue. */
export function renderTools(state, item, play, { designed = false } = {}) {
  const id = escapeHtml(item.id);
  const { currentId, sleep } = state.podcast;
  const speed = speedOf(state, item);
  const isCurrent = currentId === item.id;
  const skip = (delta, label) =>
    `<button type="button" id="pod-skip${delta}" class="${designed ? 'dkb' : 'btn'}" data-action="pod-skip" data-id="${id}" data-delta="${delta}" aria-label="${label}" title="${label} (${escapeHtml(shortcutLabelOf(state.shortcuts, delta < 0 ? 'skipBack' : 'skipForward'))})">${delta < 0 ? '−' : '+'}${Math.abs(delta)}${designed ? '' : ' s'}</button>`;
  const menu = (name, label, content, isOn = false) =>
    `<button type="button" id="pod-${name}" class="${designed ? 'dkb' : 'btn'} ${isOn ? 'is-on' : ''}" data-action="open-menu" data-menu="${name}" data-id="${id}" aria-haspopup="menu" aria-label="${label}" title="${label}">${content}</button>`;
  const extras = `
      ${isCurrent ? menu('sleep', `Sleep timer${sleep ? `: ${sleepLabel(sleep)}` : ''}`, `${iconSvg('moon', 15)}<span>${sleepLabel(sleep)}</span>`, Boolean(sleep)) : ''}
      ${isCurrent || designed ? '' : renderEpisodeQueue(state, item)}`;
  return `
    <div class="${designed ? 'dkc' : 'pod-buttons'}" data-key="tools-${id}">
      ${menu('speed', `Playback speed ${speed}. Change`, `${speed}×`, Boolean(item.playSpeed && item.playSpeed !== state.podcast.speed))}
      ${designed ? '<span class="row">' : ''}${skip(-15, 'Back 15 seconds')}
      ${play}
      ${skip(30, 'Forward 30 seconds')}${designed ? '</span>' : ''}
      ${state.isReadOnly ? '' : `<button type="button" class="${designed ? 'dkb' : 'btn'}" data-action="add-item-note" aria-label="Note at current time" data-timed data-id="${id}">${iconSvg('note', 15)} Note</button>`}
      ${designed ? '' : extras}
    </div>${designed && extras.trim() ? `<div class="qrow w">${extras}</div>` : ''}`;
}

export function renderEpisodeQueue(state, item, designed = false) {
  const id = escapeHtml(item.id);
  const isQueued = state.podcast.queue.includes(item.id);
  return `<button type="button" class="${designed ? 'qs alt' : 'btn'} ${isQueued ? 'is-on' : ''}" data-action="${isQueued ? 'queue-remove' : 'queue-add'}" data-id="${id}" aria-pressed="${isQueued}" title="${isQueued ? 'Remove from the queue' : 'Add to the queue'}">${iconSvg('many', 15)}<span>${isQueued ? 'In the queue' : 'Queue'}</span></button>`;
}
