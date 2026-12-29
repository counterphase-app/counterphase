/** `counterphase tool`: the tools of `counterphase mcp` one at a time, for an agent whose session started before they were there. */
import { readAgentOption, USAGE, whoIsThis } from '../agents/programs.mjs';
import { CounterphaseError } from '../errors.mjs';
import { createServerClient } from '../mcp/client.mjs';
import { checkArguments } from '../mcp/protocol.mjs';
import { createTools } from '../mcp/tools.mjs';
import { readStdin } from './stdin.mjs';

export const usage = 'counterphase tool <name>        Use one tool for agents, with one "name: value" on each line of input. Without a name: the list';

/** @param {{ argv: string[], dataDir: string, script: string, command: string }} options */
export async function run({ argv: all, dataDir, command }) {
  const { named, rest: argv } = readAgentOption(all);
  const tools = createTools({ client: createServerClient({ dataDir, startCommand: `${command} open`, whoIsIt: () => whoIsThis({ named }) }) });
  if (!argv.length) return console.log(tools.map(({ definition: { name, description } }) => `${name}: ${description}`).join('\n'));
  const tool = tools.find(({ definition }) => definition.name === argv[0]);
  if (!tool || argv.length > 1) throw new CounterphaseError(`Name one tool. The list: ${command} tool\n${USAGE}`, 'usage');
  const args = readArguments((await readStdin()).trim(), tool);
  checkArguments(args, tool.definition.inputSchema);
  console.log((await tool.run(args, AbortSignal.timeout(90_000))).join('\n\n'));
}

const NAMED = /^([a-zA-Z]+)\s*:\s*(.*)$/;

/** Plain lines, because agent programs stop commands with JSON in them to warn the person. A list has commas between its parts. */
export function readArguments(text, { definition: { inputSchema: { properties = {} } }, fromLines }) {
  if (text.startsWith('{')) {
    try {
      return JSON.parse(text);
    } catch {
      throw new CounterphaseError('That could not be read. Give one "name: value" on each line.', 'invalid_input');
    }
  }
  if (fromLines) {
    return fromLines(text.split('\n').filter((line) => line.trim()).map((line) => {
      const [, name, value] = NAMED.exec(line.trim()) || [];
      if (!name) throw new CounterphaseError('Give one "name: value" on each line.', 'invalid_input');
      return [name, value];
    }));
  }
  const args = {};
  // "task water-plants" begins an entry of the list `tasks`. The lines below it are about that one.
  const lists = new Map(Object.entries(properties).filter(([, { items }]) => items?.type === 'object').map(([name, { items }]) => [name.replace(/s$/, ''), { name, fields: items.properties }]));
  let entry = null;
  for (const line of text.split('\n').filter((one) => one.trim())) {
    const [, kind, id] = /^([a-z]+)\s+([^\s:].*)$/.exec(line.trim()) || [];
    if (lists.has(kind)) {
      const { name, fields } = lists.get(kind);
      entry = { into: { id }, fields };
      (args[name] ||= []).push(entry.into);
      continue;
    }
    const [, name, value] = NAMED.exec(line.trim()) || [];
    if (!name) throw new CounterphaseError(`Give one "name: value" on each line${lists.size ? `, below a line such as "${[...lists.keys()][0]} water-plants"` : ''}.`, 'invalid_input');
    const { into, fields } = entry && (entry.fields[name] || !properties[name]) ? entry : { into: args, fields: properties };
    into[name] = readValue(value, fields[name]);
  }
  return args;
}

function readValue(value, { type, items } = /** @type {any} */ ({})) {
  if (type === 'array') return value.split(',').map((part) => part.trim()).filter(Boolean).map((part) => readValue(part, items));
  if (type === 'integer' || type === 'number') return Number(value);
  return type === 'boolean' ? value === 'true' : value;
}
