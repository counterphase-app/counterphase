import { escapeHtml } from '../shared/html.js';

/** A site's own page in a frame without its cookies, its storage or any way to reach this page. */
export function publisherFrame(address, title, attributes = '') {
  return `<iframe title="${escapeHtml(title)}" src="${escapeHtml(address)}" sandbox="allow-scripts" credentialless referrerpolicy="no-referrer"${attributes}></iframe>`;
}
