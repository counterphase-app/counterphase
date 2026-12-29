/**
 * Agent events module: loopback-only, token-authenticated ingest for local coding-agent hooks,
 * grouped by shared git repository (git common dir), with MCP-only updates/questions and
 * per-source contact diagnostics.
 *
 * Strictly person-only read access: agents and cloud-facing tools never see these records.
 */
import { openAgentEventsBook } from './book.mjs';
import { readAgentEvent } from './read.mjs';
import { ensureAgentEventsToken, matchesAgentEventsToken } from './token.mjs';
import { resolveWorkspace } from './workspace.mjs';

export const AGENT_EVENTS_PATH = '/api/agent-events';
const MAX_EVENT_BODY_BYTES = 16 * 1024;

/**
 * @param {{ now?: () => number }} [options]
 * @returns {import('../../contract.mjs').ServerModule}
 */
export function createAgentEventsModule(options = {}) {
  return { id: 'agent-events', start: (ctx) => startAgentEvents(ctx, options) };
}

export default createAgentEventsModule();

/** @param {import('../../contract.mjs').ModuleContext} ctx */
async function startAgentEvents(ctx, options) {
  const { store } = ctx;
  const now = options.now || ctx.now;
  const token = await ensureAgentEventsToken(ctx.dataDir);
  const book = openAgentEventsBook({ store, now, onChange: () => store.touch() });

  const onMcpUpdate = (payload) => {
    try {
      book.recordMcpUpdate(payload);
    } catch {
      // Event listeners must not throw.
    }
  };
  const onMcpMessage = (payload) => {
    try {
      book.recordMcpMessage(payload);
    } catch {
      // Event listeners must not throw.
    }
  };

  store.events?.on?.('agent-mcp-update', onMcpUpdate);
  store.events?.on?.('agent-mcp-message', onMcpMessage);

  return {
    routes: [
      {
        method: 'POST',
        path: AGENT_EVENTS_PATH,
        door: 'none',
        auth: 'local-token',
        maxBodyBytes: MAX_EVENT_BODY_BYTES,
        verifyToken: (provided) => matchesAgentEventsToken(provided, token),
        async handle({ body }) {
          const event = readAgentEvent(body, { now });
          const workspace = await resolveWorkspace(event.cwd, { branchHint: event.branch });
          const result = book.recordEvent(event, workspace);
          return {
            body: {
              ok: true,
              accepted: result.accepted,
              ...(result.duplicate ? { duplicate: true } : {}),
              ...(result.stale ? { stale: true } : {}),
            },
          };
        },
      },
    ],
    // Strictly person-only: agents and cloud-facing tools never see private agent-event records.
    status(door) {
      if (door?.name !== 'person') return {};
      return book.snapshot();
    },
    async stop() {
      store.events?.off?.('agent-mcp-update', onMcpUpdate);
      store.events?.off?.('agent-mcp-message', onMcpMessage);
    },
  };
}
