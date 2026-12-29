/** The bonsai in the side panel. The picture itself is made by picture.js. */
import { escapeHtml } from '../../shared/html.js';
import { choicesOf } from '../../places/brief/settings.js';
import { lineOf, nameOf, TREES } from './care.js';

/** Three trees to choose from, each as it is now. */
export const renderTrees = (state) => `
  <div class="trees">${TREES.map(({ id, name, about }) => `
    <button type="button" data-action="choose-tree" data-id="${id}" aria-pressed="${choicesOf(state).tree === id}" ${state.isReadOnly ? 'disabled' : ''}>
      <canvas data-bonsai="${id}" data-kept data-key="tree-${id}" aria-hidden="true"></canvas><b>${name}</b><em>${about}</em></button>`).join('')}</div>`;

export function renderBonsai(state) {
  const { bonsai, choices } = state.server.brief;
  if (!choices.tree || !bonsai) return `<div class="box bonsai"><p class="bonsai-line">Grow a tree here. It drinks when you read.</p>${renderTrees(state)}</div>`;
  const line = lineOf({ tree: choices.tree, ...bonsai }, Date.now());
  return `
    <div class="box bonsai">
      <button type="button" class="bonsai-water" data-action="water-tree" aria-label="Water the ${nameOf(choices.tree).toLowerCase()}. ${escapeHtml(line)}." title="Water the ${nameOf(choices.tree).toLowerCase()}">
        <canvas data-bonsai data-kept data-key="bonsai" aria-hidden="true"></canvas></button>
      <p class="bonsai-line">${state.bonsaiNote ? '' : escapeHtml(line)}<span role="status">${escapeHtml(state.bonsaiNote)}</span></p>
    </div>`;
}
