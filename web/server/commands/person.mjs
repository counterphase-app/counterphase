/** Some commands are only for the person at their own terminal window. */

/** What programs say about themselves when they run a command for an agent. */
const AGENT_MARKS = ['CLAUDECODE', 'CODEX_SANDBOX', 'CODEX_SANDBOX_NETWORK_DISABLED', 'GEMINI_CLI', 'CURSOR_AGENT'];

/** @param {boolean} isWindow @param {NodeJS.ProcessEnv} env */
export const isPersonHere = (isWindow, env) => isWindow && !AGENT_MARKS.some((name) => env[name]);
