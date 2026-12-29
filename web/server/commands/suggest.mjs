/**
 * `counterphase suggest`: an agent suggests what to start with, one thing on each line of standard input: what they want in it, topics, addresses.
 * Plain lines, because agent programs stop commands with JSON in them to warn the person.
 */
import { openLiveReaderUrl } from '../../live-reader.mjs';
import { CLOSED_OFF, CounterphaseError, isRefused } from '../errors.mjs';
import { PORT_WORDS } from '../port-store.mjs';
import { createSetupEngine } from '../setup-engine.mjs';
import { openPage, sayHello } from './open.mjs';
import { readRunningServer } from './running-server.mjs';
import { readStdin } from './stdin.mjs';

export const usage = 'counterphase suggest            For agents: suggest what to start with, one thing on each line of input, and open the page';

/** Visible lines kept in one place for Comms. */
export const SUGGEST_WORDS = Object.freeze({
  badArgs: 'Give what to suggest on standard input, one thing on each line.',
  tell: 'Now tell the person that your suggestion is in the browser, where they can change it, sign in to mail and calendar, pick their AI and choose "Start with this". Nothing counts before that. Say which addresses in notFound and which topicsWithoutSources have no source yet: the person can add one on the page. Then stop. Do not guess other addresses.',
  browserFailedPrefix: 'The browser could not be opened. Give the person this link. It works once, for five minutes.',
  openFailed: 'The page could not be opened.',
  openFailedNext: 'Your suggestion is saved, but the person does not see it yet. Solve the problem, and then run the same command with open instead of suggest.',
  invalidInput: 'That could not be read. Give one topic or web address on each line.',
});

const ADDRESS = /https?:\/\/[^\s<>"]*[^\s<>"().,;]|^(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/\S*)?$|^@[\w.-]+(?:@[\w.-]+)?\.[a-z]{2,}$/i;

/** @param {{ argv: string[], dataDir: string, script: string }} options */
export async function run({ argv, dataDir, script }) {
  const noOpen = argv.includes('--no-open');
  const verbose = argv.includes('--verbose') || argv.includes('-v');
  if (argv.some((one) => !['--no-open', '--verbose', '-v'].includes(one))) throw new CounterphaseError(SUGGEST_WORDS.badArgs, 'usage');
  const engine = createSetupEngine({ dataDir });
  const text = await readStdin();
  const isFirst = (await engine.status()).state === 'new';
  const answer = await answerAgent(engine, text);
  // First who it is, so that the page can ask about this agent from the beginning.
  const reply = text.trim() && !noOpen && answer.ok && answer.state !== 'ready' ? { ...answer, ...(await show({ dataDir, script, isFirst })) } : answer;
  console.log(verbose ? JSON.stringify(reply, null, 2) : JSON.stringify(reply));
  if (!reply.ok) process.exitCode = 1;
}

const TELL = SUGGEST_WORDS.tell;

/** The page opens with the first suggestion. After that it shows by itself that there is a new one. */
async function show({ dataDir, script, isFirst }) {
  if (!isFirst && (await readRunningServer(dataDir))) {
    await sayHello({ dataDir, hasSuggested: true });
    return { next: TELL };
  }
  try {
    const { isOpen, url, port, switchedFromPort } = await openPage({ dataDir, script, openFn: openLiveReaderUrl });
    const portInfo = switchedFromPort ? { port, portNote: PORT_WORDS.switched(switchedFromPort, port) } : {};
    return isOpen
      ? { ...portInfo, next: TELL }
      : { ...portInfo, link: url, next: `${SUGGEST_WORDS.browserFailedPrefix} ${TELL}` };
  } catch (err) {
    return { problem: err instanceof CounterphaseError ? err.message : SUGGEST_WORDS.openFailed, next: SUGGEST_WORDS.openFailedNext };
  }
}

/**
 * @param {ReturnType<typeof createSetupEngine>} engine
 * @param {string} text  Empty text asks how far the first use is
 */
export async function answerAgent(engine, text) {
  try {
    return text.trim() ? await engine.suggest(readRequest(text.trim())) : await engine.status();
  } catch (err) {
    const known = err instanceof CounterphaseError;
    return { ok: false, problem: known ? err.message : `That did not work, and nothing was saved. ${isRefused(err) ? CLOSED_OFF : 'Try again.'}`, ...(known ? err.details : {}) };
  }
}

/** Some models send JSON whatever the instructions say. */
function readRequest(text) {
  if (!/^[{[]/.test(text)) return readLines(text);
  try {
    return JSON.parse(text);
  } catch {
    throw new CounterphaseError(SUGGEST_WORDS.invalidInput, 'invalid_input');
  }
}

/** "use: mail, feed" says what the person wants in it, and "AI: Claude Code" names the AI. A name with an address behind it counts as the address. */
function readLines(text) {
  const request = { topics: [], feeds: [] };
  for (const entry of text.split('\n').map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim()).filter(Boolean)) {
    const address = entry.match(ADDRESS)?.[0];
    const [, name, value] = entry.match(/^([a-z ]{2,20}):\s*(.*)$/i) || [];
    if (address) request.feeds.push(address);
    else if (name?.toLowerCase() === 'ai') request.ai = value;
    else if (name && /^work(?:\s*scope)?$/i.test(name.trim())) request.workScope = value;
    else if (name && !/^topics?$/i.test(name)) request[name.toLowerCase()] = value;
    else request.topics.push(...(name ? value.split(',').map((topic) => topic.trim()).filter(Boolean) : [entry]));
  }
  return request;
}
