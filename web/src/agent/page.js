/** What agents can do on this page, in one place. */
import { createRefs, describePage, describePart, isField } from './describe.js';

/** Where the person talks with the agent. Going there doesn't change what “here” means. */
export const TALKS = '.panel-body.is-ask, .ask-foot, .ask-head, .agent-bar, .panel-tabs, .nav-find';

/** @param {{ root: HTMLElement, store: any }} options */
export function createAgentPage({ root, store }) {
  const refs = createRefs(root);
  /** @type {any} */
  let field = null;
  root.addEventListener('focusin', ({ target }) => {
    const el = /** @type {HTMLElement} */ (target);
    if (!el.closest(TALKS)) field = isField(el) ? el : null;
  });
  const page = { root, store, refs, cursor: () => (field?.isConnected ? field : null) };
  return { ...page, describe: () => describePage(page), part: (wanted) => describePart(page, wanted) };
}
