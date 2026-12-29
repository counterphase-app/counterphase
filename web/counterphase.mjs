#!/usr/bin/env node
/** `counterphase` command: set up real public feeds and serve them to the local web client. */
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { commandFor, runPrefix } from './server/command-words.mjs';
import { COMMANDS } from './server/commands/index.mjs';
import { CLOSED_OFF, CounterphaseError, isRefused } from './server/errors.mjs';
import { helpText, shortHelp } from './server/help.mjs';
import { resolveDataDir } from './server/storage.mjs';

const SCRIPT = fileURLToPath(import.meta.url);
const COMMAND = runPrefix();

let lastUsage = '';

const formatCount = (value) => String(Math.max(0, Math.trunc(Number(value) || 0))).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

export function formatUsageLine({ used, limit, tokens, unreported }) {
  const requests = limit === null
    ? `${formatCount(used)} automatic requests`
    : `${formatCount(used)} of ${formatCount(limit)} automatic requests`;
  return `${requests} · ${formatCount(tokens)} tokens reported · ${formatCount(unreported)} requests unreported`;
}

export async function readUsageSummary({ dataDir, now = Date.now }) {
  const [
    { openDatabaseForReading, openTable },
    { createAllowance, openAttempts },
    { dayOf },
    { createMeter, pickDays },
    { migrateUsageLevel },
  ] = await Promise.all([
    import('./server/database.mjs'),
    import('./server/modules/ai/attempts.mjs'),
    import('./server/modules/ai/limits.mjs'),
    import('./server/modules/ai/meter.mjs'),
    import('./server/modules/ai/usage-level.mjs'),
  ]);
  const db = await openDatabaseForReading(dataDir);
  try {
    let aiState = {};
    if (db) {
      try {
        aiState = Object.fromEntries(openTable(db, 'ai_state').read());
      } catch {
        aiState = {};
      }
    }
    const level = migrateUsageLevel(aiState.settings);
    let used = 0;
    let limit = level.limit;
    if (db) {
      try {
        const attempts = openAttempts(db, (work) => work());
        const allowance = createAllowance({ attempts, level: () => level, now });
        used = allowance.usedToday();
        limit = allowance.limit();
      } catch {
        // Older or minimal database without ai_attempts table.
      }
    }
    const days = pickDays(aiState);
    const meter = createMeter({ data: { days, windows: {} }, config: {}, now });
    const day = dayOf(now());
    const totals = meter.report(`usage-${day}`);
    return {
      day,
      preset: level.preset,
      used,
      limit,
      tokens: totals.totalTokens,
      unreported: totals.unreported,
    };
  } finally {
    db?.close();
  }
}

async function main() {
  const extra = process.argv[2];
  if (Object.hasOwn(COMMANDS, extra)) {
    const { run } = await COMMANDS[extra]();
    return run({ argv: process.argv.slice(3), dataDir: resolveDataDir(), script: SCRIPT, command: COMMAND });
  }
  const [{ createCredentialStore, KEY_PROVIDERS }, { DEFAULT_PORT, startServer }, { openLiveReaderUrl }, { createTerminal, enterKey }] = await Promise.all([
    import('./server/credentials.mjs'),
    import('./server/run-server.mjs'),
    import('./live-reader.mjs'),
    import('./server/setup-terminal.mjs'),
  ]);
  const USAGE = shortHelp(COMMAND, { installed: Boolean(process.env.COUNTERPHASE_LAUNCHER) });
  lastUsage = USAGE;
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      json: { type: 'boolean' },
      'no-open': { type: 'boolean' },
      port: { type: 'string' },
      version: { type: 'boolean' },
    },
  });
  const [command, argument] = positionals;
  if (values.version || (command === 'version' && !argument)) {
    console.log(await (await import('./server/commands/status.mjs')).readVersion());
    return;
  }
  if (values.help || !command || (command === 'help' && !argument)) {
    console.log(helpText({ command: COMMAND, keyProviders: KEY_PROVIDERS, defaultPort: DEFAULT_PORT, installed: Boolean(process.env.COUNTERPHASE_LAUNCHER) }));
    return;
  }
  const port = parsePort(values.port);
  const dataDir = resolveDataDir();

  // Also by the environment, so that a script or an agent testing on someone's computer never opens their browser.
  const noOpen = Boolean(values['no-open']) || ['1', 'true'].includes(process.env.COUNTERPHASE_NO_OPEN || '');
  if (command === 'serve' && !argument) return serve({ dataDir, port, open: !noOpen, startServer, openLiveReaderUrl });

  if (command === 'usage') {
    if (argument) throw new CounterphaseError(`This command takes no arguments.\n\n${USAGE}`, 'usage');
    const summary = await readUsageSummary({ dataDir });
    console.log(values.json ? JSON.stringify(summary) : formatUsageLine(summary));
    return;
  }

  const credentials = createCredentialStore({ dataDir });
  if (command === 'key') {
    // The value is not repeated, in case someone pastes the key itself here.
    if (positionals.length !== 2 || !KEY_PROVIDERS.includes(argument)) {
      throw new CounterphaseError(`Name one provider: ${KEY_PROVIDERS.join(', ')}. The key is asked for separately.`, 'usage');
    }
    if (!(await enterKey(createTerminal(), credentials, argument))) console.log('No key saved.');
    return;
  }

  if (command !== 'setup' || argument) throw new CounterphaseError(`Unknown command.\n\n${USAGE}`, 'usage');
  const { run } = await COMMANDS.open();
  return run({ argv: noOpen ? ['--no-open'] : [], dataDir, script: SCRIPT, command: COMMAND });
}

async function serve({ dataDir, port, open, startServer, openLiveReaderUrl }) {
  const { requireDesktopSession } = await import('./server/commands/open.mjs');
  requireDesktopSession();
  const running = await startServer({ dataDir, port, onWarning: (message) => console.error(message) });
  const { origin } = new URL(running.url);
  if (running.alreadyRunning) {
    console.log(`Counterphase is already running at ${origin}/. To stop it: ${commandFor('stop')}`);
    if (port && String(port) !== new URL(origin).port) console.log(`--port ${port} was ignored, because Counterphase is already running.`);
  }
  else console.log(`Counterphase is running at ${origin}/`);

  let stopping = false;
  const stop = async () => {
    if (stopping || running.alreadyRunning) return;
    stopping = true;
    await running.close();
    process.exit(0);
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, stop);

  const opened = open && (await openLiveReaderUrl(running.url)).ok;
  if (!opened) {
    if (open) console.error('The browser could not be opened automatically.');
    console.log(`Open this link within 5 minutes. It works once: ${running.url}`);
  }
  if (!running.alreadyRunning) console.log('Keep this running while you read. Run the same command again for a new link.\nTo stop it: press Ctrl+C, or run: ' + commandFor('stop'));
}

function parsePort(value) {
  if (value === undefined) return undefined;
  const port = Number(value);
  if (!/^\d{1,5}$/.test(value) || port > 65535) throw new CounterphaseError('The port must be a number from 0 to 65535.', 'usage');
  return port;
}

// Compare real paths so a symlinked install path still runs the command.
function isEntryPoint(argvPath) {
  try {
    return Boolean(argvPath) && realpathSync(argvPath) === realpathSync(SCRIPT);
  } catch {
    return false;
  }
}

if (isEntryPoint(process.argv[1])) {
  main().catch((err) => {
    if (err?.name === 'SetupInterrupted') {
      console.error('\nStopped. Nothing was changed.');
      process.exitCode = 130;
    } else if (err instanceof CounterphaseError) {
      console.error(err.message);
      process.exitCode = err.code === 'usage' ? 2 : 1;
    } else if (String(err?.code).startsWith('ERR_PARSE_ARGS')) {
      // Never echo arguments, in case one of them is a key.
      console.error(`Unsupported option.${lastUsage ? `\n\n${lastUsage}` : ''}`);
      process.exitCode = 2;
    } else if (isRefused(err)) {
      console.error(`Counterphase may not do that here.\n${CLOSED_OFF}`);
      process.exitCode = 1;
    } else {
      console.error(`Counterphase stopped unexpectedly (${err?.code || err?.name || 'error'}).`);
      process.exitCode = 1;
    }
  });
}
