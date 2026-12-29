#!/usr/bin/env node
/**
 * Local live-reader bridge CLI for Counterphase (`web/`).
 *
 * Security & privacy invariants:
 *   - Receives `{"format":"counterphase-local-reader-1","port":number,"token":"base64url-without-padding"}`
 *     ONLY via bounded stdin (e.g. `pbpaste | node web/live-reader.mjs`). Never accepts tokens via CLI args,
 *     files, or environment variables; never logs, persists, or passes the upstream token to the browser.
 *   - Fetches `GET http://127.0.0.1:<port>/v1/snapshot` with `Authorization: Bearer <token>`,
 *     no `Origin` header, no redirects, strict size (5 MiB) and time limits, and validates
 *     every response with `parseCounterphaseSnapshot`.
 *   - Serves the web UI on a fresh `127.0.0.1` ephemeral port (`0`), keeping demo `index.html`
 *     (`connect-src 'none'`) untouched on disk and serving `connect-src 'self'` ONLY for this live session.
 *   - Protects local reader data with an independent CSPRNG 256-bit tab capability passed solely in the
 *     opened URL fragment (`#cap=...`, cleared immediately in the browser) and verified via an explicit
 *     same-origin header (`X-Counterphase-Reader-Cap`) using constant-time comparison.
 *   - Enforces strict exact `Host`, strict `Origin` / `Sec-Fetch-Site`, zero CORS headers, and
 *     `Cache-Control: no-store` on all responses.
 *   - Clears the upstream token in memory immediately on Disconnect, expiry, revocation, or upstream stop.
 */

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { accessSync, constants as fsConstants, readFileSync, realpathSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  LIVE_CAPABILITY_HEADER,
  LIVE_DISCONNECT_PATH,
  LIVE_REFRESH_INTERVAL_MS,
  LIVE_SNAPSHOT_PATH,
} from './src/adapter/liveReaderAdapter.js';
import { MAX_SNAPSHOT_BYTES, parseCounterphaseSnapshot } from './src/adapter/snapshotImport.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const LOOPBACK_IP = '127.0.0.1';
export const LOCAL_READER_FORMAT = 'counterphase-local-reader-1';
export const MAX_CREDENTIALS_BYTES = 4096;
export const UPSTREAM_TIMEOUT_MS = 10_000;
/** Exit code when the Mac local reader cannot be used at launch (expired, stopped, unreachable). */
export const EXIT_READER_UNAVAILABLE = 3;
export const LIVE_MODE_MODULE_PATH = '/src/state/liveReaderMode.js';

const CREDENTIAL_ALLOWED_KEYS = new Set(['format', 'port', 'token']);
const POLLUTION_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const BASE64URL_NO_PAD_RE = /^[A-Za-z0-9_-]{16,512}$/;
const SAFE_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;
const STATIC_ASSET_EXACT = new Set([
  'index.html',
  'styles.css',
  'assets/x.svg',
  'assets/mastodon.svg',
  'assets/bluesky.svg',
]);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

export const LIVE_CSP_META =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'self'";
export const LIVE_CSP_HEADER = `${LIVE_CSP_META}; frame-ancestors 'none'`;

const LIVE_SECURITY_HEADERS = Object.freeze({
  'Content-Security-Policy': LIVE_CSP_HEADER,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cache-Control': 'no-store, no-cache, max-age=0',
  Pragma: 'no-cache',
});

export class LocalReaderError extends Error {
  /**
   * @param {string} message
   * @param {string} code
   * @param {number} [statusCode]
   */
  constructor(message, code, statusCode = 500) {
    super(message);
    this.name = 'LocalReaderError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export function formatUsage() {
  return [
    'Usage:',
    '  pbpaste | node web/live-reader.mjs [--no-open]',
    '',
    'Reads {"format":"counterphase-local-reader-1","port":<port>,"token":"<base64url>"}',
    'strictly from bounded stdin (never CLI flags or files) and opens a read-only local',
    'web reader on a fresh 127.0.0.1 ephemeral port.',
    '',
    'Needs a development build of Counterphase for Mac. No released Mac app includes the',
    'local live web reader yet. To try the sample demo instead, run: node web/serve.mjs',
    '',
    'Options:',
    '  --no-open   Print the one-time open URL instead of launching the default browser',
    '  -h, --help  Show this help text',
    '',
    'Before printing a URL or opening a browser, checks once that the Mac reader answers.',
    `If access has expired or the Mac session has stopped, exits with code ${EXIT_READER_UNAVAILABLE}.`,
  ].join('\n');
}

const RECOVERY_STEPS =
  'To reconnect: in Counterphase on this Mac, open Settings → Privacy & Storage → Local live web reader. ' +
  'Choose Start local live reader if it is off, then Copy connection details and run this command again within 60 seconds.';

/**
 * Fixed, secret-free explanation for a failed launch-time check. Never includes the token,
 * upstream port, or upstream response text.
 *
 * @param {unknown} err
 * @param {{ timeoutMs?: number }} [options]
 */
export function formatLaunchCheckFailure(err, options = {}) {
  const code = err instanceof LocalReaderError ? err.code : 'upstream_error';
  const timeoutMs =
    typeof options.timeoutMs === 'number' && options.timeoutMs > 0 ? options.timeoutMs : UPSTREAM_TIMEOUT_MS;
  let reason;
  if (code === 'access_lost') {
    reason =
      'Counterphase local reader access has expired or was revoked (the session ended or was stopped, or its token was rotated).';
  } else if (code === 'upstream_stopped') {
    reason = 'Counterphase local reader is not running on this Mac, or its session has stopped.';
  } else if (code === 'upstream_timeout') {
    reason = `Counterphase local reader did not respond within ${Math.max(1, Math.round(timeoutMs / 1000))} seconds.`;
  } else {
    reason = 'Counterphase local reader returned a response the web reader could not use.';
  }
  return [
    `Error: ${reason}`,
    'No browser was opened and no reader URL was printed.',
    RECOVERY_STEPS,
  ].join('\n');
}

/**
 * Parse CLI arguments strictly. Refuses any flags that might place credentials,
 * ports, files, or non-loopback hosts into process arguments.
 *
 * @param {string[]} argv
 */
export function parseLiveCliArgs(argv) {
  let openBrowser = true;
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      help = true;
    } else if (arg === '--no-open') {
      openBrowser = false;
    } else {
      throw new LocalReaderError(
        'Unsupported command-line argument. Only --no-open and --help are accepted; credentials must be piped via stdin.',
        'invalid_args',
      );
    }
  }

  return { openBrowser, help };
}

/**
 * Strictly validate the stdin credential payload without ever echoing secrets in error messages.
 *
 * @param {string} rawText
 * @returns {{ format: 'counterphase-local-reader-1', port: number, token: string }}
 */
export function parseLocalReaderCredentials(rawText) {
  if (typeof rawText !== 'string') {
    throw new LocalReaderError('Local reader credentials must be UTF-8 JSON on stdin.', 'invalid_json');
  }

  const byteLen = Buffer.byteLength(rawText, 'utf8');
  if (byteLen === 0 || rawText.trim().length === 0) {
    throw new LocalReaderError('Stdin was empty. Pipe counterphase-local-reader-1 JSON via stdin.', 'empty_stdin');
  }
  if (byteLen > MAX_CREDENTIALS_BYTES) {
    throw new LocalReaderError(
      `Stdin payload exceeded the ${MAX_CREDENTIALS_BYTES}-byte limit.`,
      'credentials_too_large',
    );
  }

  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new LocalReaderError(
      'Could not parse JSON from stdin. Expected counterphase-local-reader-1 JSON.',
      'invalid_json',
    );
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new LocalReaderError('Local reader credentials must be a JSON object.', 'invalid_credentials');
  }

  const keys = Object.keys(parsed);
  for (const key of keys) {
    if (POLLUTION_KEYS.has(key) || !CREDENTIAL_ALLOWED_KEYS.has(key)) {
      throw new LocalReaderError(
        'Unexpected field in local reader credentials. Allowed fields: format, port, token.',
        'invalid_credentials',
      );
    }
  }

  if (parsed.format !== LOCAL_READER_FORMAT) {
    throw new LocalReaderError(
      `Unsupported credentials format. Expected "${LOCAL_READER_FORMAT}".`,
      'unsupported_format',
    );
  }

  if (
    typeof parsed.port !== 'number' ||
    !Number.isInteger(parsed.port) ||
    parsed.port < 1 ||
    parsed.port > 65535
  ) {
    throw new LocalReaderError(
      'Invalid local reader port. Expected an integer from 1 to 65535.',
      'invalid_port',
    );
  }

  if (typeof parsed.token !== 'string' || parsed.token.includes('=') || !BASE64URL_NO_PAD_RE.test(parsed.token)) {
    throw new LocalReaderError(
      'Invalid local reader token. Expected an unpadded base64url token.',
      'invalid_token',
    );
  }

  return {
    format: LOCAL_READER_FORMAT,
    port: parsed.port,
    token: parsed.token,
  };
}

/**
 * Read bounded credentials JSON strictly from a non-TTY stdin stream.
 *
 * @param {NodeJS.ReadableStream & { isTTY?: boolean }} [stdin]
 * @param {{ maxBytes?: number }} [options]
 */
export async function readCredentialsFromStdin(stdin = process.stdin, options = {}) {
  const maxBytes = typeof options.maxBytes === 'number' ? options.maxBytes : MAX_CREDENTIALS_BYTES;

  if (stdin.isTTY) {
    throw new LocalReaderError(
      'Pipe local reader credentials JSON via stdin (for example: pbpaste | node web/live-reader.mjs).',
      'tty_stdin',
    );
  }

  const rawText = await readBoundedStream(stdin, maxBytes);
  return parseLocalReaderCredentials(rawText);
}

/**
 * Fetch a read-only snapshot from the Mac app's loopback local reader:
 *   GET http://127.0.0.1:<port>/v1/snapshot
 *
 * Enforces:
 *   - Strict 127.0.0.1 target only
 *   - `Authorization: Bearer <token>` only; explicitly NO `Origin` header
 *   - No redirects (3xx immediately refused)
 *   - Strict response byte limit (`MAX_SNAPSHOT_BYTES`) and overall deadline timeout
 *   - Strict snapshot validation through `parseCounterphaseSnapshot`
 *
 * @param {{
 *   port: number,
 *   token: string,
 *   timeoutMs?: number,
 *   maxBytes?: number,
 * }} options
 */
export function fetchUpstreamSnapshot(options) {
  const port = options.port;
  const token = options.token;
  const timeoutMs =
    typeof options.timeoutMs === 'number' && options.timeoutMs > 0
      ? options.timeoutMs
      : UPSTREAM_TIMEOUT_MS;
  const maxBytes =
    typeof options.maxBytes === 'number' && options.maxBytes > 0
      ? options.maxBytes
      : MAX_SNAPSHOT_BYTES;

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return Promise.reject(new LocalReaderError('Invalid upstream port.', 'invalid_port', 500));
  }
  if (typeof token !== 'string' || !token) {
    return Promise.reject(
      new LocalReaderError('Local reader access has ended.', 'access_lost', 401),
    );
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let totalBytes = 0;
    /** @type {Buffer[]} */
    const chunks = [];

    const finishError = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      reject(err);
    };

    const finishOk = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      resolve(result);
    };

    const req = http.request(
      {
        host: LOOPBACK_IP,
        port,
        path: '/v1/snapshot',
        method: 'GET',
        agent: false,
        headers: {
          Host: `${LOOPBACK_IP}:${port}`,
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          'Cache-Control': 'no-store',
        },
      },
      (res) => {
        const status = res.statusCode || 0;

        // Refuse all redirects; never follow Location.
        if (status >= 300 && status <= 399) {
          res.resume();
          req.destroy();
          finishError(
            new LocalReaderError(
              'Refused unexpected redirect from Counterphase local reader.',
              'upstream_redirect',
              502,
            ),
          );
          return;
        }

        if (status === 401 || status === 403) {
          res.resume();
          finishError(
            new LocalReaderError(
              'Local reader access expired or was revoked in Counterphase.',
              'access_lost',
              401,
            ),
          );
          return;
        }

        if (status === 404 || status === 410 || status === 503) {
          res.resume();
          finishError(
            new LocalReaderError(
              'Counterphase local reader is not available.',
              'upstream_stopped',
              503,
            ),
          );
          return;
        }

        if (status !== 200) {
          res.resume();
          finishError(
            new LocalReaderError(
              `Counterphase local reader returned HTTP ${status}.`,
              'upstream_error',
              502,
            ),
          );
          return;
        }

        const contentLengthRaw = res.headers['content-length'];
        if (typeof contentLengthRaw === 'string' && /^\d+$/.test(contentLengthRaw.trim())) {
          const declaredLen = Number(contentLengthRaw.trim());
          if (declaredLen > maxBytes) {
            res.destroy();
            req.destroy();
            finishError(
              new LocalReaderError(
                `Live snapshot exceeded the ${(maxBytes / (1024 * 1024)).toFixed(1)} MB limit.`,
                'snapshot_too_large',
                502,
              ),
            );
            return;
          }
        }

        res.on('data', (chunk) => {
          if (settled) return;
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          totalBytes += buf.byteLength;
          if (totalBytes > maxBytes) {
            res.destroy();
            req.destroy();
            finishError(
              new LocalReaderError(
                `Live snapshot exceeded the ${(maxBytes / (1024 * 1024)).toFixed(1)} MB limit.`,
                'snapshot_too_large',
                502,
              ),
            );
            return;
          }
          chunks.push(buf);
        });

        res.on('error', () => {
          finishError(
            new LocalReaderError(
              'Connection to Counterphase local reader was interrupted.',
              'upstream_stopped',
              503,
            ),
          );
        });

        res.on('close', () => {
          if (!settled && !res.complete) {
            finishError(
              new LocalReaderError(
                'Connection to Counterphase local reader closed before finishing.',
                'upstream_stopped',
                503,
              ),
            );
          }
        });

        res.on('end', () => {
          if (settled) return;
          const rawText = Buffer.concat(chunks).toString('utf8');
          try {
            parseCounterphaseSnapshot(rawText, {
              fileName: 'Counterphase Mac',
              byteLength: totalBytes,
              isLive: true,
            });
          } catch (err) {
            const msg =
              err && typeof err.message === 'string'
                ? err.message
                : 'Local snapshot failed safety validation.';
            finishError(new LocalReaderError(msg, 'invalid_snapshot', 502));
            return;
          }
          finishOk({ rawText, byteLength: totalBytes, fetchedAt: Date.now() });
        });
      },
    );

    const deadline = setTimeout(() => {
      req.destroy();
      finishError(
        new LocalReaderError(
          'Timed out waiting for Counterphase local reader.',
          'upstream_timeout',
          504,
        ),
      );
    }, timeoutMs);

    req.setTimeout(timeoutMs, () => {
      req.destroy();
      finishError(
        new LocalReaderError(
          'Timed out waiting for Counterphase local reader.',
          'upstream_timeout',
          504,
        ),
      );
    });

    req.on('error', () => {
      finishError(
        new LocalReaderError(
          'Counterphase local reader stopped or is unreachable.',
          'upstream_stopped',
          503,
        ),
      );
    });

    req.end();
  });
}

/**
 * Create the local live-reader loopback UI + authenticated same-origin data bridge server.
 *
 * @param {{
 *   upstreamPort: number,
 *   upstreamToken: string,
 *   rootDir?: string,
 *   timeoutMs?: number,
 *   maxBytes?: number,
 *   refreshIntervalMs?: number,
 *   onSessionEnded?: (reason: string) => void,
 * }} options
 */
export function createLiveReaderServer(options) {
  const resolvedRoot = path.resolve(options.rootDir || __dirname);
  const upstreamPort = options.upstreamPort;
  let upstreamToken = options.upstreamToken;
  const { onSessionEnded, timeoutMs, maxBytes } = options;
  let active = true;
  let endedReason = null;

  // Independent CSPRNG 256-bit tab capability (unpadded base64url).
  const tabCapability = crypto.randomBytes(32).toString('base64url');
  const tabCapabilityBuf = Buffer.from(tabCapability, 'utf8');

  const refreshIntervalMs =
    typeof options.refreshIntervalMs === 'number' && options.refreshIntervalMs > 0
      ? options.refreshIntervalMs
      : LIVE_REFRESH_INTERVAL_MS;

  const liveModeModuleSource = `export const LIVE_READER_MODE = Object.freeze(${JSON.stringify({
    enabled: true,
    snapshotPath: LIVE_SNAPSHOT_PATH,
    disconnectPath: LIVE_DISCONNECT_PATH,
    capabilityHeader: LIVE_CAPABILITY_HEADER,
    refreshIntervalMs,
  })});\n`;

  function clearSession(reason) {
    upstreamToken = null;
    if (!active) return;
    active = false;
    endedReason = reason;
    if (typeof onSessionEnded === 'function') {
      onSessionEnded(reason);
    }
  }

  function hasValidCapability(req) {
    const headerVal = req.headers[LIVE_CAPABILITY_HEADER.toLowerCase()];
    if (typeof headerVal !== 'string') return false;
    const providedBuf = Buffer.from(headerVal, 'utf8');
    if (providedBuf.length !== tabCapabilityBuf.length) return false;
    return crypto.timingSafeEqual(providedBuf, tabCapabilityBuf);
  }

  const server = http.createServer(async (req, res) => {
    try {
      const address = server.address();
      if (!address || typeof address !== 'object' || !address.port) {
        sendJson(res, 503, { ok: false, code: 'bridge_stopped', message: 'Server is not ready.' });
        return;
      }
      const expectedHost = `${LOOPBACK_IP}:${address.port}`;
      const expectedOrigin = `http://${expectedHost}`;

      // Strict exact Host enforcement (blocks DNS rebinding and cross-port confusion).
      const hostHeader = typeof req.headers.host === 'string' ? req.headers.host.trim() : '';
      if (hostHeader !== expectedHost) {
        sendText(res, 403, 'Forbidden');
        return;
      }

      // Strict Origin enforcement whenever Origin is present.
      const originHeader = req.headers.origin;
      if (originHeader !== undefined && originHeader !== expectedOrigin) {
        sendText(res, 403, 'Forbidden');
        return;
      }

      const method = (req.method || 'GET').toUpperCase();
      // Never serve CORS preflights or non-allowlisted HTTP methods.
      if (method === 'OPTIONS') {
        sendText(res, 405, 'Method Not Allowed', { Allow: 'GET, HEAD, POST' });
        return;
      }

      const rawUrl = typeof req.url === 'string' ? req.url : '/';
      const rawPath = rawUrl.split('?')[0].split('#')[0];
      if (hasUnsafeRawPath(rawPath)) {
        sendText(res, 403, 'Forbidden');
        return;
      }

      let decodedPath;
      try {
        const parsed = new URL(rawUrl, expectedOrigin);
        decodedPath = decodeURIComponent(parsed.pathname);
      } catch {
        sendText(res, 400, 'Bad Request');
        return;
      }

      if (decodedPath.includes('\0') || decodedPath.includes('\\')) {
        sendText(res, 400, 'Bad Request');
        return;
      }

      const fetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
      const fetchMode = String(req.headers['sec-fetch-mode'] || '').toLowerCase();

      // Authenticated same-origin live snapshot endpoint
      if (decodedPath === LIVE_SNAPSHOT_PATH) {
        if (method !== 'GET') {
          sendText(res, 405, 'Method Not Allowed', { Allow: 'GET' });
          return;
        }
        if (fetchSite && fetchSite !== 'same-origin') {
          sendJson(res, 403, { ok: false, code: 'forbidden_origin', message: 'Forbidden cross-origin request.' });
          return;
        }
        if (fetchMode && (fetchMode === 'navigate' || fetchMode === 'no-cors')) {
          sendJson(res, 403, { ok: false, code: 'forbidden_mode', message: 'Forbidden request mode.' });
          return;
        }
        if (!hasValidCapability(req)) {
          sendJson(res, 403, {
            ok: false,
            code: 'invalid_capability',
            message: 'Missing or invalid tab capability.',
          });
          return;
        }
        if (!active || !upstreamToken) {
          const statusCode =
            endedReason === 'access_lost'
              ? 401
              : endedReason === 'user_disconnected'
                ? 410
                : 503;
          sendJson(res, statusCode, {
            ok: false,
            code: endedReason || 'upstream_stopped',
            message: 'Live reader session has ended.',
          });
          return;
        }

        try {
          const snap = await fetchUpstreamSnapshot({
            port: upstreamPort,
            token: upstreamToken,
            timeoutMs,
            maxBytes,
          });
          // Re-check in case user disconnected while fetch was in flight.
          if (!active || !upstreamToken) {
            sendJson(res, 410, {
              ok: false,
              code: endedReason || 'user_disconnected',
              message: 'Live reader session has ended.',
            });
            return;
          }
          res.writeHead(200, {
            ...LIVE_SECURITY_HEADERS,
            'Content-Type': MIME['.json'],
          });
          res.end(snap.rawText);
          return;
        } catch (err) {
          const code = err instanceof LocalReaderError ? err.code : 'upstream_error';
          const statusCode = err instanceof LocalReaderError ? err.statusCode : 502;
          const message =
            err instanceof LocalReaderError
              ? err.message
              : 'Could not reach Counterphase local reader.';
          // The reader treats every failed refresh as terminal.
          clearSession(code);
          sendJson(res, statusCode, { ok: false, code, message });
          return;
        }
      }

      // Authenticated same-origin disconnect endpoint
      if (decodedPath === LIVE_DISCONNECT_PATH) {
        if (method !== 'POST') {
          sendText(res, 405, 'Method Not Allowed', { Allow: 'POST' });
          return;
        }
        if (originHeader !== expectedOrigin) {
          sendJson(res, 403, { ok: false, code: 'forbidden_origin', message: 'Same-origin header required.' });
          return;
        }
        if (fetchSite && fetchSite !== 'same-origin') {
          sendJson(res, 403, { ok: false, code: 'forbidden_origin', message: 'Forbidden cross-origin request.' });
          return;
        }
        if (!hasValidCapability(req)) {
          sendJson(res, 403, {
            ok: false,
            code: 'invalid_capability',
            message: 'Missing or invalid tab capability.',
          });
          return;
        }
        try {
          await drainBoundedBody(req, 1024);
        } catch {
          sendJson(res, 413, { ok: false, code: 'payload_too_large', message: 'Request body too large.' });
          return;
        }
        clearSession('user_disconnected');
        sendJson(res, 200, { ok: true, code: 'user_disconnected' });
        return;
      }

      // Static UI shell & scripts (GET/HEAD only)
      if (method !== 'GET' && method !== 'HEAD') {
        sendText(res, 405, 'Method Not Allowed', { Allow: 'GET, HEAD' });
        return;
      }

      if (fetchSite === 'cross-site' && fetchMode !== 'navigate') {
        sendText(res, 403, 'Forbidden');
        return;
      }

      // In-memory live mode config module (zero secrets, zero tokens, zero upstream port)
      if (decodedPath === LIVE_MODE_MODULE_PATH) {
        if (fetchSite === 'cross-site') {
          sendText(res, 403, 'Forbidden');
          return;
        }
        res.writeHead(200, {
          ...LIVE_SECURITY_HEADERS,
          'Content-Type': MIME['.js'],
        });
        res.end(method === 'HEAD' ? '' : liveModeModuleSource);
        return;
      }

      const assetRelPath = resolveAllowedLiveAssetPath(decodedPath);
      if (assetRelPath === 'forbidden') {
        sendText(res, 403, 'Forbidden');
        return;
      }
      if (!assetRelPath) {
        sendText(res, 404, 'Not found');
        return;
      }

      const candidatePath = path.resolve(resolvedRoot, assetRelPath);
      if (!candidatePath.startsWith(resolvedRoot + path.sep)) {
        sendText(res, 403, 'Forbidden');
        return;
      }

      const realRoot = await fs.realpath(resolvedRoot);
      let realFull;
      try {
        realFull = await fs.realpath(candidatePath);
      } catch {
        sendText(res, 404, 'Not found');
        return;
      }

      if (!realFull.startsWith(realRoot + path.sep)) {
        sendText(res, 403, 'Forbidden');
        return;
      }

      const stat = await fs.stat(realFull);
      if (!stat.isFile()) {
        sendText(res, 404, 'Not found');
        return;
      }

      const ext = path.extname(realFull);
      const mimeType = MIME[ext];
      if (!mimeType) {
        sendText(res, 404, 'Not found');
        return;
      }

      if (assetRelPath === 'index.html') {
        const rawHtml = await fs.readFile(realFull, 'utf8');
        const liveHtml = buildLiveIndexHtml(rawHtml);
        res.writeHead(200, {
          ...LIVE_SECURITY_HEADERS,
          'Content-Type': MIME['.html'],
        });
        res.end(method === 'HEAD' ? '' : liveHtml);
        return;
      }

      const data = method === 'HEAD' ? '' : await fs.readFile(realFull);
      res.writeHead(200, {
        ...LIVE_SECURITY_HEADERS,
        'Content-Type': mimeType,
      });
      res.end(data);
    } catch {
      sendText(res, 500, 'Internal Server Error');
    }
  });

  return {
    server,
    tabCapability,
    clearSession,
    isActive() {
      return active;
    },
    hasUpstreamToken() {
      return upstreamToken !== null;
    },
  };
}

/**
 * Rewrite only `connect-src 'none'` -> `connect-src 'self'` (and page title) in memory
 * for live reader mode while leaving `web/index.html` on disk completely unchanged.
 *
 * @param {string} demoHtml
 */
export function buildLiveIndexHtml(demoHtml) {
  if (typeof demoHtml !== 'string' || !demoHtml.includes("connect-src 'none'")) {
    throw new LocalReaderError('Unexpected index.html CSP template.', 'invalid_template', 500);
  }
  return demoHtml
    .replace("connect-src 'none'", "connect-src 'self'")
    .replace('<title>Counterphase — Web Demo Client</title>', '<title>Counterphase — Live Reader</title>');
}

/**
 * Launch the live-reader server on a fresh `127.0.0.1` ephemeral port (`0`).
 *
 * @param {{
 *   credentials: { format: 'counterphase-local-reader-1', port: number, token: string },
 *   rootDir?: string,
 *   timeoutMs?: number,
 *   maxBytes?: number,
 *   refreshIntervalMs?: number,
 *   onSessionEnded?: (reason: string) => void,
 * }} options
 */
export async function launchLiveReaderServer(options) {
  const creds = options.credentials;
  const validated = parseLocalReaderCredentials(JSON.stringify(creds));

  const instance = createLiveReaderServer({
    upstreamPort: validated.port,
    upstreamToken: validated.token,
    rootDir: options.rootDir || __dirname,
    timeoutMs: options.timeoutMs,
    maxBytes: options.maxBytes,
    refreshIntervalMs: options.refreshIntervalMs,
    onSessionEnded: options.onSessionEnded,
  });

  await new Promise((resolve, reject) => {
    const onError = (err) => {
      instance.server.off('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      instance.server.off('error', onError);
      resolve();
    };
    instance.server.once('error', onError);
    instance.server.once('listening', onListening);
    // Always bind to fresh 127.0.0.1 ephemeral port (0).
    instance.server.listen(0, LOOPBACK_IP);
  });

  const address = instance.server.address();
  const boundPort = typeof address === 'object' && address ? address.port : 0;
  const baseUrl = `http://${LOOPBACK_IP}:${boundPort}/`;
  const openUrl = `${baseUrl}#cap=${instance.tabCapability}`;

  return {
    server: instance.server,
    host: LOOPBACK_IP,
    port: boundPort,
    baseUrl,
    openUrl,
    tabCapability: instance.tabCapability,
    clearSession: instance.clearSession,
    isActive: instance.isActive,
    hasUpstreamToken: instance.hasUpstreamToken,
    close() {
      instance.clearSession('closed');
      return new Promise((resolve, reject) => {
        instance.server.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
}

export const WSL_CMD_PATH = '/mnt/c/Windows/System32/cmd.exe';
const LIVE_READER_URL_RE = /^http:\/\/127\.0\.0\.1:(\d+)\/#cap=[A-Za-z0-9_-]{16,128}$/;

/**
 * True when running on Linux under Windows Subsystem for Linux.
 *
 * @param {{ platform?: NodeJS.Platform, env?: NodeJS.ProcessEnv, readOsRelease?: () => string }} [options]
 */
export function isWsl(options = {}) {
  const platform = options.platform || process.platform;
  if (platform !== 'linux') return false;
  const env = options.env ?? process.env;
  if (typeof env?.WSL_DISTRO_NAME === 'string' && env.WSL_DISTRO_NAME.trim().length > 0) {
    return true;
  }
  try {
    const osRelease = options.readOsRelease
      ? options.readOsRelease()
      : readFileSync('/proc/sys/kernel/osrelease', 'utf8');
    return /microsoft/i.test(String(osRelease || ''));
  } catch {
    return false;
  }
}

function defaultIsExecutable(filePath) {
  try {
    if (!statSync(filePath).isFile()) return false;
    accessSync(filePath, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function findExecutableOnPath(name, pathValue, isExecutable) {
  if (typeof pathValue !== 'string' || !pathValue) return null;
  for (const dir of pathValue.split(':')) {
    if (!dir) continue;
    const candidate = path.posix.join(dir, name);
    if (isExecutable(candidate)) return candidate;
  }
  return null;
}

function spawnBrowserCandidate(spawnFn, command, args) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    try {
      const child = spawnFn(command, args, {
        stdio: 'ignore',
        detached: true,
      });
      child.once('error', (err) => finish({ ok: false, error: err.message }));
      child.once('spawn', () => {
        child.unref?.();
        finish({ ok: true, command, args });
      });
    } catch (err) {
      finish({ ok: false, error: err && err.message ? err.message : String(err) });
    }
  });
}

/**
 * Open a validated live-reader loopback URL (with `#cap=...` fragment) in the default browser
 * without invoking a shell.
 *
 * @param {string} url
 * @param {{
 *   platform?: NodeJS.Platform,
 *   env?: NodeJS.ProcessEnv,
 *   readOsRelease?: () => string,
 *   isExecutable?: (filePath: string) => boolean,
 *   spawnFn?: typeof spawn,
 * }} [options]
 */
export function openLiveReaderUrl(url, options = {}) {
  const match = typeof url === 'string' ? LIVE_READER_URL_RE.exec(url) : null;
  const port = match ? Number(match[1]) : 0;
  if (!match || match[1] !== String(port) || port < 1 || port > 65535) {
    throw new LocalReaderError('Refused to open non-loopback or malformed live reader URL.', 'invalid_url');
  }
  const platform = options.platform || process.platform;
  const env = options.env ?? process.env;
  const isExecutable = options.isExecutable || defaultIsExecutable;
  const spawnFn = options.spawnFn || spawn;

  /** @type {Array<[string, string[]]>} */
  const candidates = [];
  if (platform === 'darwin') {
    candidates.push(['open', [url]]);
  } else if (platform === 'win32') {
    candidates.push(['cmd', ['/c', 'start', '', url]]);
  } else if (isWsl({ platform, env, readOsRelease: options.readOsRelease })) {
    // Not explorer.exe: given an address with `=` in it, as our link has, it opens Documents instead.
    // cmd reads its line again, and LIVE_READER_URL_RE above lets nothing through that cmd reads as more than text.
    if (findExecutableOnPath('wslview', env?.PATH, isExecutable)) {
      candidates.push(['wslview', [url]]);
    }
    if (isExecutable(WSL_CMD_PATH)) {
      candidates.push([WSL_CMD_PATH, ['/c', 'start', '', url]]);
    } else if (findExecutableOnPath('cmd.exe', env?.PATH, isExecutable)) {
      candidates.push(['cmd.exe', ['/c', 'start', '', url]]);
    }
  } else {
    candidates.push(['xdg-open', [url]]);
  }

  return (async () => {
    if (!candidates.length) {
      return { ok: false, error: 'No browser opener found.' };
    }
    let lastError = 'No browser opener found.';
    for (const [command, args] of candidates) {
      const result = await spawnBrowserCandidate(spawnFn, command, args);
      if (result.ok) return result;
      lastError = result.error;
    }
    return { ok: false, error: lastError };
  })();
}

function sendText(res, statusCode, body, extraHeaders = {}) {
  res.writeHead(statusCode, {
    ...LIVE_SECURITY_HEADERS,
    'Content-Type': 'text/plain; charset=utf-8',
    ...extraHeaders,
  });
  res.end(body);
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  res.writeHead(statusCode, {
    ...LIVE_SECURITY_HEADERS,
    'Content-Type': MIME['.json'],
    ...extraHeaders,
  });
  res.end(JSON.stringify(payload));
}

function hasUnsafeRawPath(rawPath) {
  if (!rawPath || typeof rawPath !== 'string') return false;
  if (rawPath.includes('\\') || rawPath.includes('\0')) return true;
  if (/%00|%2f|%5c/i.test(rawPath)) return true;
  const segments = rawPath.split('/');
  for (const seg of segments) {
    if (!seg) continue;
    let decodedSeg;
    try {
      decodedSeg = decodeURIComponent(seg);
    } catch {
      return false;
    }
    if (decodedSeg === '.' || decodedSeg === '..' || decodedSeg.startsWith('.')) {
      return true;
    }
  }
  return false;
}

function resolveAllowedLiveAssetPath(decodedPath) {
  if (decodedPath === '/' || decodedPath === '/index.html') {
    return 'index.html';
  }
  const rel = decodedPath.replace(/^\/+/, '');
  if (!rel || rel.endsWith('/')) {
    return null;
  }
  const segments = rel.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..' || seg.startsWith('.')) {
      return 'forbidden';
    }
    if (!SAFE_SEGMENT_RE.test(seg)) {
      return null;
    }
  }
  const normalized = segments.join('/');
  if (STATIC_ASSET_EXACT.has(normalized)) {
    return normalized;
  }
  if (segments[0] === 'src' && segments.length >= 2 && /\.(?:js|css)$/.test(normalized)) {
    return normalized;
  }
  return null;
}

function readBoundedStream(stream, maxBytes) {
  return new Promise((resolve, reject) => {
    /** @type {Buffer[]} */
    const chunks = [];
    let total = 0;
    let settled = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      stream.pause?.();
      reject(err);
    };

    stream.on('data', (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
      total += buf.byteLength;
      if (total > maxBytes) {
        fail(
          new LocalReaderError(
            `Stdin payload exceeded the ${maxBytes}-byte limit.`,
            'credentials_too_large',
          ),
        );
        return;
      }
      chunks.push(buf);
    });

    stream.on('error', () => {
      fail(new LocalReaderError('Could not read credentials from stdin.', 'stdin_error'));
    });

    stream.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
  });
}

function drainBoundedBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    let total = 0;
    let settled = false;
    req.on('data', (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.byteLength;
      if (total > maxBytes) {
        settled = true;
        req.resume();
        reject(new Error('Body too large'));
      }
    });
    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve();
    });
  });
}

export async function main(argv = process.argv.slice(2)) {
  let parsedArgs;
  try {
    parsedArgs = parseLiveCliArgs(argv);
  } catch (err) {
    console.error(`Error: ${err.message}`);
    console.error('');
    console.error(formatUsage());
    process.exitCode = 2;
    return;
  }

  if (parsedArgs.help) {
    console.log(formatUsage());
    return;
  }

  let credentials;
  try {
    credentials = await readCredentialsFromStdin(process.stdin);
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exitCode = 1;
    return;
  }

  // Launch-time check: fail fast, before any URL or browser, if the Mac reader cannot be used.
  // Discard the result. The first browser request must recheck access after a stop or token rotation.
  try {
    await fetchUpstreamSnapshot({
      port: credentials.port,
      token: credentials.token,
      timeoutMs: UPSTREAM_TIMEOUT_MS,
    });
  } catch (err) {
    credentials = null;
    console.error(formatLaunchCheckFailure(err, { timeoutMs: UPSTREAM_TIMEOUT_MS }));
    process.exitCode = EXIT_READER_UNAVAILABLE;
    return;
  }

  let running;
  let shuttingDown = false;
  const shutdown = (exitCode = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    void running?.close().finally(() => process.exit(exitCode));
  };

  try {
    running = await launchLiveReaderServer({
      credentials,
      onSessionEnded(reason) {
        console.log('Live reader disconnected. Stopping local server.');
        setTimeout(() => shutdown(0), 50).unref?.();
      },
    });
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exitCode = 1;
    return;
  }

  credentials = null;
  // Bound the lifetime even if the browser exits without sending a disconnect.
  setTimeout(() => shutdown(0), 30 * 60 * 1000).unref();
  // Never log the upstream Mac token or any snapshot data.
  console.log('Counterphase local live reader ready (read-only in memory):');
  if (parsedArgs.openBrowser) {
    console.log(`Origin: ${running.baseUrl}`);
    const opened = await openLiveReaderUrl(running.openUrl);
    if (!opened.ok) {
      console.error('Could not open the browser automatically. Re-run with --no-open to print the one-time tab URL.');
    }
  } else {
    console.log(`Open URL (one-time tab capability, cleared on load): ${running.openUrl}`);
  }
  console.log('Press Ctrl+C to stop and clear the local session.');

  process.once('SIGINT', () => shutdown(0));
  process.once('SIGTERM', () => shutdown(0));
}

// Compare real paths so a symlinked install path (e.g. macOS /tmp) still runs the CLI.
function isEntryPoint(argvPath, moduleUrl) {
  if (!argvPath) return false;
  try {
    return realpathSync(argvPath) === realpathSync(fileURLToPath(moduleUrl));
  } catch {
    return false;
  }
}

if (isEntryPoint(process.argv[1], import.meta.url)) {
  void main();
}
