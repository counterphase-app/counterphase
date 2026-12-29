/**
 * The models that the person can switch Ask to, in one conversation: those of the providers that Settings has connected,
 * and no others. The page only ever sends back an id from this list, so it can't bring in an AI or an address of its own.
 * A switched model is asked exactly as if it were the Assistant choice of Settings, see limits.mjs.
 */
import { isOwnNetwork } from '../../ai-choice.mjs';
import { resolveChoiceFor } from './limits.mjs';

/** How long what was found on this computer is kept. Finding it runs the programs' own status commands. */
const FOUND_MS = 30_000;

/** The name that a person knows a model by: “Opus”, “Opus 5.5”, “GPT-6.2 Sol”. Another one keeps its own. */
export function modelName(model) {
  const claude = /^claude-([a-z]+)-(\d+)-(\d+)$/.exec(model);
  if (claude) return `${title(claude[1])} ${claude[2]}.${claude[3]}`;
  const gpt = /^gpt-([\d.]+)-([a-z]+)$/.exec(model);
  if (gpt) return `GPT-${gpt[1]} ${title(gpt[2])}`;
  return /^[a-z]+$/.test(model) ? title(model) : model;
}
const title = (word) => word[0].toUpperCase() + word.slice(1);

const providerOf = (choice) => choice.cli || choice.server || choice.provider;
/** One id for one model of one provider. An address of its own is part of it, a model name never decides a provider. */
export const modelId = (choice, model) => [choice.type, providerOf(choice), model, ...(choice.address ? [choice.address] : [])].join('|');
/** The model in an id, for its name after it is gone. */
export const modelOfId = (id) => String(id).split('|')[2] || '';

/** Whether the model of an id runs on this computer or the person's own network, as providers.mjs tells it for a choice. */
export function idStaysHere(id) {
  const [type, , , address] = String(id).split('|');
  if (type === 'local') return true;
  try {
    return type === 'api' && Boolean(address) && isOwnNetwork(new URL(address).hostname);
  } catch {
    return false;
  }
}

/**
 * @param {import('./index.mjs').Desk} desk
 * @param {() => Promise<any[]>} options   What Settings offers, see choices.mjs
 * @returns {() => Promise<{ defaultId: string, defaultStaysLocal: boolean, groups: { label: string, models: { id: string, name: string, choice: any, isDefault?: true, off?: string }[] }[] }>}
 */
export function createAskModels(desk, options) {
  let found = null;
  desk.store.events.on('ai-settings-changed', () => void (found = null));
  const offered = () => {
    if (!found || desk.now() - found.at >= (desk.askModelsTtlMs ?? FOUND_MS)) {
      const list = options();
      found = { at: desk.now(), list };
      list.catch(() => { found = null; });
    }
    return found.list;
  };

  return async function askModels() {
    const list = await offered();
    const { ai, aiFor = {}, aiBackup } = desk.config;
    const usual = resolveChoiceFor('ask', desk.config);
    const described = desk.describe(usual);
    const defaultId = described?.supported ? modelId(usual, described.talkModel || described.model) : '';
    const chosen = [usual, ai, ...Object.values(aiFor), aiBackup].filter((one) => one && one.type !== 'decision');

    const groups = new Map();
    const seen = new Set();
    const add = (label, choice, model) => {
      const id = modelId(choice, model);
      const one = desk.describe({ ...choice, model });
      if (seen.has(id) || !one?.supported) return;
      seen.add(id);
      // Only what would stop this very model: a pause for a while or until the person acts, or the monthly amount.
      const pause = desk.limits.blockedBy(one, { job: 'ask', isAsked: true });
      const group = groups.get(label) || groups.set(label, { label, models: [] }).get(label);
      group.models.push({
        id, name: modelName(model), choice: { ...choice, model },
        ...(id === defaultId ? { isDefault: /** @type {const} */ (true) } : {}),
        ...(pause ? { off: pause.message } : {}),
      });
    };

    for (const option of list) {
      const { type, address } = option.choice;
      const provider = providerOf(option.choice);
      const same = chosen.filter((one) => one.type === type && providerOf(one) === provider && one.address === address);
      // A program that is not signed in counts only when Settings uses it anyway.
      if (type === 'cli' && option.signedIn !== true && !same.length) continue;
      const label = type === 'cli' ? option.label : type === 'api' && provider !== 'custom' ? option.label.replace(/ key$/, '')
        : type === 'local' ? option.label.split(' in ').at(-1) : option.label.split(' · ').at(-1);
      const models = type === 'local' || provider === 'custom' ? [option.choice.model] : [
        ...(option.models || []),
        ...same.map((one) => desk.describe(one)).filter((one) => one?.supported).map((one) => one.talkModel || one.model),
      ];
      for (const model of models) add(label, option.choice, model);
    }
    return { defaultId, defaultStaysLocal: Boolean(described?.supported && described.staysLocal), groups: [...groups.values()] };
  };
}
