/**
 * Extra commands. Each entry loads a file that exports `run({ argv, dataDir, script, command })` and `usage`,
 * one line of help. `command` is how Counterphase is started here. Loaded on demand, so one command cannot break the others.
 *
 * @type {Record<string, () => Promise<{ usage: string, run: (options: { argv: string[], dataDir: string, script: string, command: string }) => Promise<void> }>>}
 */
export const COMMANDS = {
  'agent-setup': () => import('./agent-setup.mjs'),
  'agent-event': () => import('./agent-event.mjs'),
  'codex-hooks': () => import('./codex-hooks.mjs'),
  'delete-data': () => import('./delete-data.mjs'),
  export: () => import('./export.mjs'),
  learning: () => import('./learning.mjs'),
  mail: () => import('./mail.mjs'),
  mcp: () => import('./mcp.mjs'),
  open: () => import('./open.mjs'),
  phone: () => import('./phone.mjs'),
  resort: () => import('./resort.mjs'),
  'session-start': () => import('./session-start.mjs'),
  'session-stop': () => import('./session-stop.mjs'),
  service: () => import('./service.mjs'),
  status: () => import('./status.mjs'),
  stop: () => import('./stop.mjs'),
  suggest: () => import('./suggest.mjs'),
  tool: () => import('./tool.mjs'),
  update: () => import('./update.mjs'),
};
