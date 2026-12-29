/** What `--help` says: the commands of the person first, those of agents after. No line of text passes 80 columns. */
const line = (name, about) => `  counterphase ${name.padEnd(19)} ${about}`;

/** `rollback` and `uninstall` are answered by the launcher of an installed copy, and by nothing else. */
export function helpText({ command, keyProviders, defaultPort, installed }) {
  return `Usage:
${[
    ['open', 'Start in the background and open your browser'],
    ['setup', 'Choose what to start with, in your browser'],
    ['serve', 'Run in this window until you press Ctrl+C'],
    ['stop', 'Stop Counterphase'],
    ['status', 'Show if it runs, its version and data folder'],
    ['version', 'Show the version'],
    ['key <provider>', 'Save an API key with a hidden prompt'],
    ['mail', 'Connect a mail account or calendar'],
    ['phone [what]', 'on, code, off, unpair or status: your iPhone'],
    ['usage', 'Show today’s automatic AI usage'],
    ['export <folder>', 'Save a copy of your items and notes'],
    ['service <what>', 'install, uninstall or status: run at login'],
    ['resort', 'Sort Feed and Mail again once'],
    ['learning', 'Show if what it learnt improves your order'],
    ['update', 'Install a new version after you agree'],
    ...(installed ? [['rollback', 'Go back to the other kept version'], ['uninstall', 'Remove Counterphase and keep your data']] : []),
    ['delete-data', 'Delete everything Counterphase has saved'],
  ].map(([name, about]) => line(name, about)).join('\n')}

For agents:
${[
    ['agent-setup <step>', 'Resume setup in the browser'],
    ['agent-event', 'For hooks: send lifecycle metadata'],
    ['codex-hooks on|off', 'Turn the Codex session hooks on or off'],
    ['mcp', 'Connect an agent over MCP'],
    ['session-start', 'For the hook at the start of a session'],
    ['session-stop', 'For the hook at the end of a session'],
    ['suggest', 'Suggest what to start with'],
    ['tool <name>', 'Use one tool for agents'],
  ].map(([name, about]) => line(name, about)).join('\n')}

Options:
  --no-open       Print a one-time link instead of opening the browser
                  (COUNTERPHASE_NO_OPEN=1 does the same)
  --port <port>   Use this port (default ${defaultPort})
  --json          Print usage as JSON
  --version       Show the version
  -h, --help      Show this help

Providers: ${keyProviders.join(', ')}

Run it as: ${command} <command>
Set COUNTERPHASE_DATA_DIR to keep the data in another folder.`;
}

/** Every command of the person. `--help` also says what each does, and lists those for agents. */
export const shortHelp = (command, { installed = false } = {}) => `Usage: counterphase <command>
Commands: help, open, setup, serve, stop, status, version, key, mail, phone,
  usage, export, service, resort, learning, update,${installed ? ' rollback, uninstall,' : ''}
  delete-data
To see what they do, run: ${command} --help`;
