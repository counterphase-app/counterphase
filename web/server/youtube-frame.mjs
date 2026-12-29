/**
 * YouTube refuses many videos to a page whose address is a number: from http://127.0.0.1 its player answers error 150,
 * from http://localhost the same video plays. The app stays at 127.0.0.1, so its player is one page further in: this
 * small page, served under localhost, holds YouTube's player and passes messages between it and the app. It holds no
 * data, takes no access and can only frame YouTube.
 */
import { createHash } from 'node:crypto';

export const FRAME_PATH = /^\/youtube-frame\/([\w-]{11})$/;
const YOUTUBE = 'https://www.youtube-nocookie.com';

const SCRIPT = `
const YOUTUBE = '${YOUTUBE}';
const app = 'http://127.0.0.1:' + location.port;
const id = /^\\/youtube-frame\\/([\\w-]{11})$/.exec(location.pathname)[1];
const query = new URLSearchParams(location.search);
query.set('origin', location.origin);
const frame = document.createElement('iframe');
frame.title = 'YouTube video player';
frame.allow = 'autoplay; encrypted-media; fullscreen; picture-in-picture';
frame.allowFullscreen = true;
frame.referrerPolicy = 'strict-origin-when-cross-origin';
frame.width = frame.height = '100%';
frame.style.cssText = 'display:block;border:0;position:fixed;inset:0';
frame.src = YOUTUBE + '/embed/' + id + '?' + query;
addEventListener('message', (event) => {
  if (event.source === parent && event.origin === app) frame.contentWindow.postMessage(event.data, YOUTUBE);
  else if (event.source === frame.contentWindow && event.origin === YOUTUBE) parent.postMessage(event.data, app);
});
document.body.append(frame);
`;

export const FRAME_PAGE = `<!doctype html><meta charset="utf-8"><title>YouTube video player</title><body><script>${SCRIPT}</script></body>`;
const SCRIPT_HASH = `'sha256-${createHash('sha256').update(SCRIPT).digest('base64')}'`;

/** Only the app's own page may frame it, and it may frame nothing but YouTube. */
export const frameHeaders = (port) => ({
  'Content-Type': 'text/html; charset=utf-8',
  'Content-Security-Policy': `default-src 'none'; script-src ${SCRIPT_HASH}; frame-src ${YOUTUBE}; base-uri 'none'; form-action 'none'; frame-ancestors http://127.0.0.1:${port}`,
  'Permissions-Policy': `autoplay=(self "${YOUTUBE}")`,
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'no-store',
});
