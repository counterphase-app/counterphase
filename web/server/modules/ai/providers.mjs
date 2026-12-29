/** Turns a choice into an AI that can be asked. Nothing here decides which one is used: see limits.mjs. */
import { decisionProvider } from './decide.mjs';
import path from 'node:path';

import { isOwnNetwork } from '../../ai-choice.mjs';
import { CLIS, LOCAL_SERVERS } from '../../ai-detect.mjs';
import { PROVIDERS } from '../../credentials.mjs';
import { DEFAULT_CLAUDE_MODEL } from './claude-code.mjs';
import { DEFAULT_CODEX_MODEL } from './codex.mjs';
import { defaultModel, priceOf } from './prices.mjs';

/**
 * @typedef {Object} Ai
 * @property {string} key          The choice itself, as text
 * @property {string} account      Whose limits it uses, such as `claude`. Two models of one provider share it
 * @property {string} label
 * @property {string} model
 * @property {string} [talkModel]   The model of `talk`, when it has one
 * @property {boolean} supported
 * @property {number} batch        How many items fit in one question
 * @property {boolean} isLocal     llama.cpp, Ollama or LM Studio on this computer, seen to be local at every question
 * @property {boolean} staysLocal  The person chose an AI of their own, so nothing in the cloud may take over
 * @property {boolean} isBilled    Each answer costs money
 * @property {[number, number] | null} price
 * @property {(request: object) => Promise<{ text: string, tokens?: [number, number], cost?: number, windows?: import('./meter.mjs').Window[] }>} ask
 * @property {(request: object) => Promise<{ text: string, tokens?: [number, number], windows?: import('./meter.mjs').Window[] }>} [talk]   With tools, see modules/ask/claude.mjs
 * @property {((options: { signal: AbortSignal }) => Promise<import('./meter.mjs').Window[] | null>) | null} readLimits   Costs nothing
 */

/** @param {import('./index.mjs').Desk} desk */
export function createProviders(desk) {
  const { dataDir, now, askClaude, askCodex, askLocal, askCloud, talkClaude, readClaude, readCodex, readCloud, credentials } = desk;
  const folder = (name) => path.join(dataDir, 'modules', name);

  const programs = {
    claude: { model: DEFAULT_CLAUDE_MODEL, talkModel: 'sonnet', run: askClaude, talk: talkClaude, read: readClaude, folder: folder('ai-run') },
    codex: { model: DEFAULT_CODEX_MODEL, run: askCodex, read: readCodex, folder: folder('ai-run-codex') },
  };

  /**
   * A CLI choice keeps the model that the host actually launches, when the choice (or the Intelligence
   * choice in Settings) says so. Without it `model: 'default'` still means the usual default model.
   */
  const hostModelOf = (choice) => {
    if (choice?.model && choice.model !== 'default') return '';
    if (choice?.hostModel && typeof choice.hostModel === 'string' && choice.hostModel.trim()) return choice.hostModel.trim();
    const host = choice?.cli && desk.config?.aiHostModel?.[choice.cli];
    if (choice === desk.config?.ai && typeof host === 'string' && host.trim()) return host.trim();
    return '';
  };

  /** @param {any} choice   Saved by this or another version. @returns {Ai | null} null when there is no AI in it */
  return function describe(choice) {
    const key = JSON.stringify(choice);
    const base = { key, supported: true, batch: 10, isLocal: false, staysLocal: false, isBilled: false, price: null, readLimits: null };
    if (choice?.type === 'decision' && ['jev', 'gliner'].includes(choice.provider)) {
      return { ...base, ...decisionProvider(choice.provider, credentials) };
    }
    if (choice?.type === 'cli' && Object.hasOwn(programs, choice.cli)) {
      const program = programs[choice.cli];
      const hostModel = hostModelOf(choice);
      const model = hostModel || (choice.model === 'default' ? program.model : choice.model);
      const talkModel = choice.model === 'default' ? program.talkModel : model;
      return {
        ...base, account: choice.cli, label: CLIS[choice.cli].label, model, isCli: true,
        // Ask can use another model than the other jobs, when none was named.
        ...(program.talk ? { talkModel } : {}),
        ask: (request) => program.run({ ...request, model, folder: program.folder, now }),
        // A conversation with tools. Without it the same tools are done step by step, see modules/ask/steps.mjs.
        ...(program.talk ? { talk: (request) => program.talk({ ...request, model: talkModel, folder: folder('ask-run'), now }) } : {}),
        readLimits: program.read && (({ signal }) => program.read({ signal, folder: program.folder, now })),
      };
    }
    if (choice?.type === 'local' && Object.hasOwn(LOCAL_SERVERS, choice.server)) {
      const { server, model } = choice;
      return { ...base, account: server, label: LOCAL_SERVERS[server].label, model, batch: 4, isLocal: true, staysLocal: true, ask: (request) => askLocal({ ...request, server, model }) };
    }
    if (choice?.type === 'api' && Object.hasOwn(PROVIDERS, choice.provider)) {
      const { provider, address } = choice;
      const model = choice.model === 'default' ? defaultModel(provider) : choice.model;
      const host = address ? new URL(address).hostname : '';
      const staysLocal = Boolean(host) && isOwnNetwork(host);
      const getKey = () => credentials.get(provider);
      return {
        ...base, account: provider, label: host || `${PROVIDERS[provider].label} key`, model, batch: staysLocal ? 4 : 10, staysLocal, isBilled: !staysLocal,
        price: priceOf({ provider, model }, desk.config.aiBudget?.prices),
        ask: async (request) => askCloud({ ...request, provider, address, model, getKey }),
        readLimits: provider === 'openrouter' && readCloud ? ({ signal }) => readCloud({ provider, getKey, signal }) : null,
      };
    }
    if (choice?.type === 'cli') return { ...base, account: String(choice.cli), label: CLIS[choice.cli]?.label || 'This AI', model: choice.model, supported: false, ask: null };
    return null;
  };
}
