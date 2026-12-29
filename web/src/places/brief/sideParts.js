/**
 * Social at the end of the side column. It takes only the height that Trending, Listen & watch and Tracking leave: its
 * box fills the rest of the column, and container queries on that box show a post when a whole one fits. Nothing is
 * measured and nothing runs on resize, as with the rows in the centre (board.js). The heading comes with the first post.
 */
import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { renderSocialPost, socialPosts, socialSection } from './social.js';

/** Fixed heights, in pixels, that the style sheet (brief.css, "Social") keeps. `tight` below TIGHT_BELOW. */
export const SIDE = Object.freeze({ heading: 34, roomy: { post: 102, gap: 10 }, tight: { post: 78, gap: 8 } });
export const TIGHT_BELOW = 268;

/** The height each number of posts needs. */
export function sideSteps(posts) {
  const heightOf = (n, { post, gap }) => SIDE.heading + n * post + (n - 1) * gap;
  return Array.from({ length: posts }, (_, index) => {
    const tight = heightOf(index + 1, SIDE.tight);
    return { level: index + 1, height: tight < TIGHT_BELOW ? tight : heightOf(index + 1, SIDE.roomy) };
  });
}

function sideStyle(steps) {
  const scope = '.route-design .bd .bd-more';
  return steps.map(({ level, height }) => `@container more (min-height: ${height}px){${scope} section[data-side="${level}"]{display:block}${scope} li[data-side="${level}"]{display:grid}${scope} .sdc[data-level]{display:none}${scope} .sdc[data-level="${level}"]{display:inline}}`).join('');
}

/** @param {any} state @param {{ shown?: any[], now?: number }} [options]   `shown`: the items in the rest of the Brief */
export function renderSideParts(state, { shown = [], now = Date.now(), limit } = {}) {
  const posts = socialPosts(state, { shown, now, limit });
  if (!posts.length) return '';
  const total = posts.length;
  const steps = sideSteps(total);
  return `<div class="bd-more"><style>${sideStyle(steps)}</style><section class="bd-social" aria-labelledby="part-social" data-side="1"><div class="bd-h"><h2 id="part-social">Social</h2><span class="bd-count"><span class="sdc is-all">${total}</span>${steps.map(({ level }) => `<span class="sdc" data-level="${level}">${level < total ? `${level} of ${total}` : total}</span>`).join('')}</span><button type="button" class="bd-all" data-action="nav" data-section="${escapeHtml(socialSection(state))}">All in Feed ${iconSvg('forward', 13)}</button></div>
<ul class="so-list">${posts.map((item, index) => renderSocialPost(state, item, index + 1)).join('')}</ul></section></div>`;
}
