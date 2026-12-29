/** `counterphase mcp`: lets an agent read and tidy the feed, and arrange the page, of the running server over standard input and output. */
import { readAgentOption, USAGE, whoIsThis } from '../agents/programs.mjs';
import { createServerClient } from '../mcp/client.mjs';
import { serveStdio } from '../mcp/protocol.mjs';
import { createTools, INSTRUCTIONS } from '../mcp/tools.mjs';

export const usage = 'counterphase mcp                Connect an agent to the running Counterphase (MCP, for agents)';

/** The version of this interface, not of the product. Raise it when tools change. */
const SERVER_INFO = Object.freeze({ name: 'counterphase', title: 'Counterphase', version: '1.2.0' });

/** @param {{ argv: string[], dataDir: string, command: string }} options */
export async function run({ argv: all, dataDir, command }) {
  const { named, rest: argv } = readAgentOption(all);
  if (argv.length || process.stdin.isTTY) {
    const help = argv.length === 1 && ['-h', '--help'].includes(argv[0]);
    (help ? console.log : console.error)(
      `Usage:\n  ${usage}\n${USAGE}\n\nYour agent starts this command itself. It needs Counterphase to be running.`,
    );
    if (argv.length && !help) process.exitCode = 2;
    return;
  }
  let clientName = '';
  const client = createServerClient({ dataDir, startCommand: `${command} open`, whoIsIt: () => whoIsThis({ named, clientName }) });
  await serveStdio({
    input: process.stdin,
    output: process.stdout,
    serverInfo: SERVER_INFO,
    instructions: INSTRUCTIONS,
    tools: createTools({ client }),
    onClient: (name) => { clientName ||= name; },
  });
}
