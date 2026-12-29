#!/usr/bin/env node
/**
 * Lightweight local-agent CLI for launching the Counterphase web demo with a
 * validated `counterphase-web-config-1` layout proposal from stdin or an explicit JSON file.
 *
 * Security & privacy invariants:
 *   - Validates strictly through `parseCustomizationConfig` before starting any server.
 *   - Reuses `createStaticServer` bound strictly to loopback (`127.0.0.1`), serving only
 *     allowlisted web assets (no arbitrary file access over HTTP).
 *   - Keeps the validated proposal strictly in memory (zero disk writes, zero personal data in URLs).
 *   - Preserves the normal offline CSP (`connect-src 'none'`, `script-src 'self'`),
 *     snapshot isolation, and plain demo behaviour.
 *   - Never auto-applies: opening the local URL shows the existing review diff with Apply/Cancel.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  buildStagedProposalModule,
  createStaticServer,
  LOOPBACK_HOST,
} from './serve.mjs';
import {
  CustomizationConfigError,
  MAX_CONFIG_BYTES,
  parseCustomizationConfig,
} from './src/state/customization.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PORT = 4173;

export function formatUsage() {
  return [
    'Usage:',
    '  node web/propose-layout.mjs --file <path> [--port <port>] [--no-open]',
    '  node web/propose-layout.mjs --stdin [--port <port>] [--no-open]',
    '  cat proposal.json | node web/propose-layout.mjs [--port <port>] [--no-open]',
    '',
    'Options:',
    '  -f, --file <path>   Read a counterphase-web-config-1 JSON proposal from an explicit local file',
    '  --stdin, -          Read proposal JSON from standard input',
    '  -p, --port <port>   Loopback port on 127.0.0.1 (default: PORT env or 4173; use 0 for any free port)',
    '  --no-open           Print the local URL without opening the browser',
    '  -h, --help          Show this help text',
  ].join('\n');
}

/**
 * Parse CLI arguments strictly; rejects unknown flags (such as non-loopback host flags)
 * and ambiguous input combinations.
 *
 * @param {string[]} argv
 * @param {{ envPort?: string | number }} [options]
 */
export function parseCliArgs(argv, options = {}) {
  const defaultPortRaw = options.envPort ?? process.env.PORT ?? DEFAULT_PORT;
  let filePath = null;
  let useStdin = false;
  let port = parsePortValue(defaultPortRaw);
  let openBrowser = true;
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      help = true;
    } else if (arg === '--no-open') {
      openBrowser = false;
    } else if (arg === '--stdin' || arg === '-') {
      useStdin = true;
    } else if (arg === '-f' || arg === '--file') {
      const value = argv[i + 1];
      if (!value || value.startsWith('-')) {
        throw new Error(`Option ${arg} requires an explicit JSON file path.`);
      }
      if (filePath !== null) {
        throw new Error('Pass only one --file path.');
      }
      filePath = value;
      i += 1;
    } else if (arg.startsWith('--file=')) {
      const value = arg.slice('--file='.length);
      if (!value) {
        throw new Error('Option --file requires an explicit JSON file path.');
      }
      if (filePath !== null) {
        throw new Error('Pass only one --file path.');
      }
      filePath = value;
    } else if (arg === '-p' || arg === '--port') {
      const value = argv[i + 1];
      if (value === undefined) {
        throw new Error(`Option ${arg} requires a port number (0–65535).`);
      }
      port = parsePortValue(value);
      i += 1;
    } else if (arg.startsWith('--port=')) {
      port = parsePortValue(arg.slice('--port='.length));
    } else {
      throw new Error(`Unknown argument: "${arg}". Run with --help for usage.`);
    }
  }

  if (filePath && useStdin) {
    throw new Error('Choose either --file <path> or --stdin, not both.');
  }

  return { filePath, useStdin, port, openBrowser, help };
}

/**
 * Read bounded proposal JSON text from an explicit file or readable stdin stream.
 * Enforces MAX_CONFIG_BYTES before buffering oversized input.
 *
 * @param {{
 *   filePath?: string | null,
 *   useStdin?: boolean,
 *   stdin?: NodeJS.ReadableStream & { isTTY?: boolean },
 *   maxBytes?: number,
 * }} options
 */
export async function readProposalInput(options = {}) {
  const maxBytes = typeof options.maxBytes === 'number' ? options.maxBytes : MAX_CONFIG_BYTES;
  const filePath = options.filePath || null;

  if (filePath) {
    const resolved = path.resolve(filePath);
    let stat;
    try {
      stat = await fs.stat(resolved);
    } catch {
      throw new Error(`Could not find proposal file: ${filePath}`);
    }
    if (!stat.isFile()) {
      throw new Error(`Proposal path is not a regular file: ${filePath}`);
    }
    if (stat.size > maxBytes) {
      throw new CustomizationConfigError(
        `Configuration is too large (${(stat.size / 1024).toFixed(1)} KB). Maximum size is ${(maxBytes / 1024).toFixed(1)} KB.`,
        'config_too_large',
      );
    }
    const rawText = await fs.readFile(resolved, 'utf8');
    return {
      rawText,
      sourceLabel: path.basename(resolved) || 'proposal.json',
    };
  }

  const stdin = options.stdin || process.stdin;
  if (!options.useStdin && stdin.isTTY) {
    throw new Error('Provide a layout proposal via --file <path> or pipe JSON to stdin (--stdin).');
  }

  const rawText = await readBoundedStream(stdin, maxBytes);
  return {
    rawText,
    sourceLabel: 'stdin',
  };
}

/**
 * Validate a layout proposal and start the loopback-only Counterphase demo server
 * serving the validated proposal strictly in memory.
 *
 * @param {{
 *   rawText: string,
 *   sourceLabel?: string,
 *   port?: number,
 *   rootDir?: string,
 * }} options
 */
export async function launchProposalServer(options) {
  const { rawText, sourceLabel = 'local proposal', port = DEFAULT_PORT, rootDir = __dirname } = options;
  const validatedPort = parsePortValue(port);

  // Validate strictly before creating or binding any HTTP server.
  parseCustomizationConfig(rawText);
  const staged = buildStagedProposalModule({ rawJson: rawText, fileName: sourceLabel });

  const server = createStaticServer(rootDir, {
    proposal: {
      id: staged.id,
      fileName: staged.fileName,
      rawJson: staged.rawJson,
    },
  });

  await new Promise((resolve, reject) => {
    const onError = (err) => {
      server.off('listening', onListening);
      if (err && err.code === 'EADDRINUSE') {
        reject(
          new Error(
            `Port ${validatedPort} on ${LOOPBACK_HOST} is already in use. Stop the existing server or pass --port 0 for a free loopback port.`,
          ),
        );
        return;
      }
      reject(err);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(validatedPort, LOOPBACK_HOST);
  });

  const address = server.address();
  const boundPort = typeof address === 'object' && address ? address.port : validatedPort;
  const url = `http://${LOOPBACK_HOST}:${boundPort}/`;

  return {
    server,
    host: LOOPBACK_HOST,
    port: boundPort,
    url,
    proposal: {
      id: staged.id,
      fileName: staged.fileName,
      config: staged.config,
      rawJson: staged.rawJson,
    },
    close() {
      return new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
}

/**
 * Open a validated loopback URL in the local default browser without invoking a shell.
 *
 * @param {string} url
 * @param {{ platform?: NodeJS.Platform, spawnFn?: typeof spawn }} [options]
 */
export function openLocalUrl(url, options = {}) {
  if (!/^http:\/\/127\.0\.0\.1:\d+\/$/.test(url)) {
    throw new Error(`Refused to open non-loopback URL: "${url}"`);
  }
  const platform = options.platform || process.platform;
  const spawnFn = options.spawnFn || spawn;

  let command;
  let args;
  if (platform === 'darwin') {
    command = 'open';
    args = [url];
  } else if (platform === 'win32') {
    command = 'cmd';
    args = ['/c', 'start', '', url];
  } else {
    command = 'xdg-open';
    args = [url];
  }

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

function parsePortValue(raw) {
  const text = String(raw ?? '').trim();
  if (!/^\d+$/.test(text)) {
    throw new Error(`Invalid port "${String(raw)}". Expected an integer from 0 to 65535.`);
  }
  const num = Number(text);
  if (!Number.isInteger(num) || num < 0 || num > 65535) {
    throw new Error(`Invalid port "${String(raw)}". Expected an integer from 0 to 65535.`);
  }
  return num;
}

function readBoundedStream(stream, maxBytes) {
  return new Promise((resolve, reject) => {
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
          new CustomizationConfigError(
            `Configuration is too large (>${(maxBytes / 1024).toFixed(1)} KB). Maximum size is ${(maxBytes / 1024).toFixed(1)} KB.`,
            'config_too_large',
          ),
        );
        return;
      }
      chunks.push(buf);
    });

    stream.on('error', (err) => fail(err));

    stream.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
  });
}

export async function main(argv = process.argv.slice(2)) {
  let parsedArgs;
  try {
    parsedArgs = parseCliArgs(argv);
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

  let input;
  try {
    input = await readProposalInput({
      filePath: parsedArgs.filePath,
      useStdin: parsedArgs.useStdin,
    });
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exitCode = 1;
    return;
  }

  let running;
  try {
    running = await launchProposalServer({
      rawText: input.rawText,
      sourceLabel: input.sourceLabel,
      port: parsedArgs.port,
    });
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exitCode = 1;
    return;
  }

  const titleLine = running.proposal.config.title
    ? `Proposal: ${running.proposal.config.title}`
    : 'Proposal: Validated layout changes';

  console.log('Counterphase web demo layout proposal ready (review before applying):');
  console.log(`URL: ${running.url}`);
  console.log(`Source: ${running.proposal.fileName} · counterphase-web-config-1 (v1)`);
  console.log(titleLine);
  console.log('Press Ctrl+C to stop the local server.');

  if (parsedArgs.openBrowser) {
    const opened = await openLocalUrl(running.url);
    if (!opened.ok) {
      console.error(`Could not open browser automatically (${opened.error}). Open ${running.url} manually.`);
    }
  }

  const shutdown = () => {
    void running.close().finally(() => process.exit(0));
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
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
