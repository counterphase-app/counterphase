/**
 * Static placeholder for the plain offline web demo.
 *
 * When launched via `web/live-reader.mjs`, the loopback live-reader bridge
 * overrides this module path in memory with live endpoint metadata (never any
 * token, upstream port, or tab capability) and serves `connect-src 'self'`
 * for that live session only.
 */
export const LIVE_READER_MODE = Object.freeze({
  enabled: false,
});
