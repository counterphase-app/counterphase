/** X's own view of one post, in its frame: as tall as X says it is, and gone again when X has nothing to show. */
const X_ORIGIN = 'https://platform.twitter.com';
export const X_FRAME_PROBLEM = 'counterphase:x-frame-problem';
const MIN_HEIGHT = 120;
const MAX_HEIGHT = 1400;
/** X says how tall a post is soon after its page has loaded. A page that stays silent is an error page or an empty one. */
const SILENT_MS = 10_000;

/**
 * What a message says about this frame. Only X's own page in this very frame counts, and only these two things.
 * @param {{ origin: string, source: any, data: any }} event @param {{ contentWindow: any }} frame
 * @returns {{ height: number } | { problem: 'gone' } | null}
 */
export function readXFrameMessage({ origin, source, data }, frame) {
  if (origin !== X_ORIGIN || !source || source !== frame?.contentWindow) return null;
  let body = data;
  if (typeof data === 'string' && data.length < 4000) {
    try { body = JSON.parse(data); } catch { return null; }
  }
  const said = body?.['twttr.embed'];
  if (said?.method === 'twttr.private.no_results') return { problem: 'gone' };
  const height = said?.method === 'twttr.private.resize' ? said.params?.[0]?.height : null;
  return typeof height === 'number' && Number.isFinite(height) && height > 0 ? { height: Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Math.ceil(height))) } : null;
}

/** Follows every frame of X on the page. A problem goes out as an event of the frame, to whoever drew it. */
export function followXFrames(store, { view = window, root = document } = {}) {
  const heard = new WeakSet();
  const tell = (frame, reason) => frame.dispatchEvent(new CustomEvent(X_FRAME_PROBLEM, { bubbles: true, detail: reason }));
  view.addEventListener('message', (event) => {
    if (event.origin !== X_ORIGIN) return;
    const frame = [...root.querySelectorAll('iframe.x-post-frame')].find((one) => one.contentWindow === event.source);
    const said = frame && readXFrameMessage(event, frame);
    if (!said) return;
    heard.add(frame);
    if ('problem' in said) tell(frame, said.problem);
    else frame.style.height = `${said.height}px`;
  });
  // The load of a frame does not bubble.
  root.addEventListener('load', ({ target: frame }) => {
    if (!frame.matches?.('iframe.x-post-frame')) return;
    setTimeout(() => {
      if (frame.isConnected && !heard.has(frame)) tell(frame, 'failed');
    }, SILENT_MS);
  }, true);
  // A linked post has its own page, see linkReader.js.
  root.addEventListener(X_FRAME_PROBLEM, ({ target, detail }) => {
    if (!target.closest('.link-page')) store.failXFrame(target.dataset.id, detail);
  });
}
