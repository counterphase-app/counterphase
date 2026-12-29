import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  parseCustomizationConfig,
  serializeCustomizationConfig,
} from './src/state/customization.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const LOOPBACK_HOST = '127.0.0.1';
export const STAGED_PROPOSAL_PATH = '/src/state/stagedProposal.js';

const ALLOWED_LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);
const STATIC_ASSET_EXACT = new Set([
  'index.html',
  'styles.css',
  'assets/x.svg',
  'assets/Geist-Variable.woff2',
  'assets/SourceSerif4-Variable.woff2',
  'assets/mastodon.svg',
  'assets/bluesky.svg',
  'customization/catalogue.json',
  'customization/example.json',
]);
/** The places of the page have addresses of their own. All of them are the same page. */
const PLACE_PATHS = new Set(['brief', 'mail', 'calendar', 'library', 'library/notes', 'library/in-progress', 'library/history', 'library/journal', 'saved', 'saved/notes', 'projects', 'agents', 'feed', 'feed/read', 'feed/watch', 'feed/listen', 'feed/social', 'settings', 'what-it-does']);
const SAFE_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;
const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

const SECURITY_HEADERS = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Resource-Policy': 'same-origin',
});

/**
 * Enforce loopback-only binding. Public/LAN hosts such as 0.0.0.0 are refused.
 *
 * @param {string} [host]
 * @returns {string}
 */
export function assertLoopbackHost(host = LOOPBACK_HOST) {
  const raw = String(host ?? '').trim().toLowerCase();
  const normalized = raw.startsWith('[') && raw.endsWith(']') ? raw.slice(1, -1) : raw;
  if (!ALLOWED_LOOPBACK_HOSTS.has(normalized)) {
    throw new Error(
      `Refused non-loopback host "${String(host)}". Counterphase web demo binds only to loopback (127.0.0.1, ::1, localhost).`,
    );
  }
  return normalized;
}

/**
 * Validate and serialize a layout proposal into an in-memory ES module that fits
 * within the normal offline CSP (`script-src 'self'`, `connect-src 'none'`).
 *
 * @param {{
 *   rawJson?: string,
 *   config?: ReturnType<typeof parseCustomizationConfig>,
 *   fileName?: string | null,
 *   id?: string,
 * }} proposal
 */
export function buildStagedProposalModule(proposal) {
  if (!proposal || typeof proposal !== 'object') {
    throw new Error('Proposal must be an object containing rawJson or config.');
  }

  const inputJson =
    typeof proposal.rawJson === 'string'
      ? proposal.rawJson
      : proposal.config
        ? serializeCustomizationConfig(proposal.config)
        : '';

  const validated = parseCustomizationConfig(inputJson);
  const canonicalJson = serializeCustomizationConfig(validated);
  const safeId = sanitizeProposalId(proposal.id);
  const safeFileName = sanitizeSourceLabel(proposal.fileName);

  const payload = {
    id: safeId,
    fileName: safeFileName,
    rawJson: canonicalJson,
  };

  const safeLiteral = JSON.stringify(payload)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026')
    .replaceAll('\u2028', '\\u2028')
    .replaceAll('\u2029', '\\u2029');

  const moduleSource = `export const STAGED_PROPOSAL = Object.freeze(${safeLiteral});\n`;

  return {
    id: safeId,
    fileName: safeFileName,
    config: validated,
    rawJson: canonicalJson,
    moduleSource,
  };
}

/**
 * Create a loopback web-asset server rooted strictly at `rootDir`.
 * When `options.proposal` is provided, the validated layout proposal is served
 * solely in memory at `/src/state/stagedProposal.js` with zero disk writes.
 *
 * @param {string} [rootDir]
 * @param {{
 *   proposal?: Parameters<typeof buildStagedProposalModule>[0] | null,
 * }} [options]
 */
export function createStaticServer(rootDir = __dirname, options = {}) {
  const resolvedRoot = path.resolve(rootDir);
  const stagedProposal = options && options.proposal ? buildStagedProposalModule(options.proposal) : null;

  return http.createServer(async (req, res) => {
    try {
      const method = (req.method || 'GET').toUpperCase();
      if (method !== 'GET' && method !== 'HEAD') {
        sendText(res, 405, 'Method Not Allowed', { Allow: 'GET, HEAD' });
        return;
      }

      if (!isLoopbackHostHeader(req.headers.host)) {
        sendText(res, 403, 'Forbidden');
        return;
      }

      const fetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
      const fetchMode = String(req.headers['sec-fetch-mode'] || '').toLowerCase();
      if (fetchSite === 'cross-site' && fetchMode !== 'navigate') {
        sendText(res, 403, 'Forbidden');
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
        const parsed = new URL(rawUrl, `http://${LOOPBACK_HOST}`);
        decodedPath = decodeURIComponent(parsed.pathname);
      } catch {
        sendText(res, 400, 'Bad Request');
        return;
      }

      if (decodedPath.includes('\0') || decodedPath.includes('\\')) {
        sendText(res, 400, 'Bad Request');
        return;
      }

      // In-memory validated proposal module (zero disk writes, works under connect-src 'none')
      if (stagedProposal && decodedPath === STAGED_PROPOSAL_PATH) {
        if (fetchSite === 'cross-site') {
          sendText(res, 403, 'Forbidden');
          return;
        }
        res.writeHead(200, {
          ...SECURITY_HEADERS,
          'Content-Type': MIME['.js'],
          'Cache-Control': 'no-store',
        });
        res.end(method === 'HEAD' ? '' : stagedProposal.moduleSource);
        return;
      }

      const assetRelPath = resolveAllowedAssetPath(decodedPath);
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

      const data = method === 'HEAD' ? '' : await fs.readFile(realFull);
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        'Content-Type': mimeType,
        'Cache-Control': 'no-cache',
      });
      res.end(data);
    } catch {
      sendText(res, 404, 'Not found');
    }
  });
}

function sendText(res, statusCode, body, extraHeaders = {}) {
  res.writeHead(statusCode, {
    ...SECURITY_HEADERS,
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function isLoopbackHostHeader(hostHeader) {
  if (!hostHeader) return true;
  const trimmed = String(hostHeader).trim().toLowerCase();
  if (!trimmed) return false;
  let hostname;
  if (trimmed.startsWith('[')) {
    const closeIdx = trimmed.indexOf(']');
    if (closeIdx === -1) return false;
    hostname = trimmed.slice(1, closeIdx);
    const rest = trimmed.slice(closeIdx + 1);
    if (rest && !/^:\d+$/.test(rest)) return false;
  } else {
    const colonIdx = trimmed.indexOf(':');
    if (colonIdx === -1) {
      hostname = trimmed;
    } else {
      hostname = trimmed.slice(0, colonIdx);
      const portPart = trimmed.slice(colonIdx + 1);
      if (!/^\d+$/.test(portPart)) return false;
    }
  }
  return ALLOWED_LOOPBACK_HOSTS.has(hostname);
}

export function hasUnsafeRawPath(rawPath) {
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

/**
 * The place nearest to an address that does not exist: `/settings/you` is `/settings#you`, `/feed/old` is `/feed`.
 * @param {string} decodedPath @returns {string | null}   null for a file, which is simply not there
 */
export function nearestPlace(decodedPath) {
  const segments = decodedPath.split('/').filter(Boolean);
  if (segments[0] === 'src' || segments[0] === 'api' || /\.[a-z0-9]{1,8}$/i.test(decodedPath)) return null;
  const [first, second] = segments.map((one) => one.toLowerCase());
  if (!PLACE_PATHS.has(first)) return '/';
  return first === 'settings' && /^[a-z][\w.-]{0,40}$/.test(second || '') ? `/settings#${second}` : `/${first}`;
}

export function resolveAllowedAssetPath(decodedPath) {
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
  if (PLACE_PATHS.has(normalized)) {
    return 'index.html';
  }
  if (STATIC_ASSET_EXACT.has(normalized)) {
    return normalized;
  }
  if (segments[0] === 'src' && segments.length >= 2 && /\.(?:js|css)$/.test(normalized)) {
    return normalized;
  }
  // Browser modules for the Projects place: .mjs only, directly in src/places/projects.
  if (
    segments.length === 4
    && segments[0] === 'src'
    && segments[1] === 'places'
    && segments[2] === 'projects'
    && /\.mjs$/.test(segments[3])
  ) {
    return normalized;
  }
  return null;
}

function sanitizeProposalId(rawId) {
  if (typeof rawId === 'string') {
    const cleaned = rawId.trim().replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
    if (cleaned.length >= 8) {
      return cleaned;
    }
  }
  return crypto.randomBytes(16).toString('hex');
}

function sanitizeSourceLabel(rawLabel) {
  if (typeof rawLabel !== 'string') return 'local proposal';
  const base = path.basename(rawLabel).replace(CONTROL_CHARS_RE, '').replace(/\s+/g, ' ').trim();
  const clipped = base.slice(0, 60).trim();
  return clipped || 'local proposal';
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
  const port = Number(process.env.PORT || 4173);
  const host = assertLoopbackHost(process.env.HOST || LOOPBACK_HOST);
  const server = createStaticServer();
  server.listen(port, host, () => {
    const address = server.address();
    const boundPort = typeof address === 'object' && address ? address.port : port;
    const displayHost = host.includes(':') ? `[${host}]` : host;
    console.log(`Counterphase web demo client running at http://${displayHost}:${boundPort}/`);
  });
}
