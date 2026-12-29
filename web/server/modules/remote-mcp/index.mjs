// SECURITY REVIEW REQUIRED
/**
 * Remote MCP HTTP endpoint for the Claude and ChatGPT apps.
 *
 * DRAFT ONLY: off by default (config.json `remoteMcp: { enabled: true }`, person-only), loopback-only,
 * authenticated by the agent register, and answered through the agents' door — never the person's.
 */
import { remoteMcpEnabled } from '../../config.mjs';
import { createRemoteHandler } from '../../mcp/remote.mjs';

export const REMOTE_MCP_PATH = '/api/remote-mcp';
const MAX_BODY_BYTES = 1024 * 1024;

const notFound = () => ({ status: 404, body: { ok: false, code: 'not_found', message: 'Not found.' } });

/** @param {import('../../contract.mjs').ModuleContext} ctx */
async function startRemoteMcp(ctx) {
  const handleRemote = createRemoteHandler(ctx);
  const isOn = async () => remoteMcpEnabled(await ctx.readConfig());

  return {
    routes: [
      {
        method: 'POST',
        path: REMOTE_MCP_PATH,
        door: 'none',
        auth: 'local-token',
        agentAuth: true,
        maxBodyBytes: MAX_BODY_BYTES,
        /** Checked by the live server before the body is read. */
        async guard() {
          return (await isOn()) ? null : notFound();
        },
        /** Checked again after the body was read, on dispatch. */
        async handle({ body }) {
          if (!(await isOn())) return notFound();
          return handleRemote({ body });
        },
      },
    ],
  };
}

export default { id: 'remote-mcp', start: startRemoteMcp };
