/** Which AI does what, chosen by the person on the page, and the keys for it. A key goes in here and never comes out. */
import { hasHelper, jev } from './decide.mjs';
import { isOwnNetwork, MODEL_RE, readAddress, readChoice } from '../../ai-choice.mjs';
import { detectAi } from '../../ai-detect.mjs';
import { createConfigFile } from '../../config.mjs';
import { PROVIDERS } from '../../credentials.mjs';
import { CLI_MODELS } from '../../cli-models.mjs';
import { CounterphaseError } from '../../errors.mjs';
import { looksLikeSecret } from '../../secrets-guard.mjs';
import { DEFAULT_CLAUDE_MODEL } from './claude-code.mjs';
import { bindKey } from './cloud.mjs';
import { DEFAULT_CODEX_MODEL } from './codex.mjs';
import { wallProblem } from './guarded-program.mjs';
import { effectiveExperienceLimit, effectiveUsageLevel, isLocalChoice } from './usage-level.mjs';
import { USES, usesNow } from './jobs.mjs';
import { sorterOf } from './calls.mjs';
import { CLOUD_MODELS, defaultModel, PRICES_READ_ON } from './prices.mjs';

/** The Intelligence review limit that setup suggests for a model with a daily allowance. Local models have none. */
export const DEFAULT_REVIEW_LIMIT = 24;

const CLI_DEFAULT_MODELS = Object.freeze({ claude: DEFAULT_CLAUDE_MODEL, codex: DEFAULT_CODEX_MODEL });

const MAX_MONTHLY = 10_000;
const MAX_PRICE = 1000;

const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const invalid = (message) => new CounterphaseError(message, 'invalid_request');
const isAmount = (value, max) => Number.isFinite(value) && value >= 0 && value <= max;
const redactKey = (message, secret) => {
  const text = String(message || '');
  return secret ? text.replaceAll(secret, '[redacted]') : text;
};
const validHostModel = (value) => (typeof value === 'string' && MODEL_RE.test(value.trim()) && !looksLikeSecret(value.trim()) ? value.trim() : '');

/** @param {import('./index.mjs').Desk} desk */
export function createChoices(desk) {
  const { credentials, platform = process.platform, detect = detectAi, findWallProblem = wallProblem } = desk;
  const file = createConfigFile(desk.dataDir);
  let changes = Promise.resolve();

  /** One at a time, so that two changes never overwrite each other. */
  function change(make) {
    const result = changes.then(async () => {
      const config = await file.read();
      await file.write({ ...config, ...(await make(config)) });
      desk.config = await desk.readConfig();
      desk.store.events.emit('ai-settings-changed');
      desk.store.touch();
      desk.calls.wake();
    });
    changes = result.catch(() => {});
    return result;
  }

  /** The AI that Settings offers: the programs and local models that were found, and what has a key or an address. */
  function offeredOptions({ config, found, programProblem, providers }) {
    const all = [config.ai, config.aiBackup, ...Object.values(config.aiFor || {})];
    const custom = [...new Map(all.filter((choice) => choice?.provider === 'custom')
      .map((choice) => [JSON.stringify([choice.address, choice.model]), choice])).values()];
    return [
      ...(programProblem ? [] : found.clis.filter(({ id }) => CLI_MODELS[id]).map(({ id, label: name, isHost, hostModel, signedIn }) => {
        const verifiedHostModel = validHostModel(hostModel) || validHostModel(config.aiHostModel?.[id]);
        return {
          label: name,
          choice: { type: 'cli', cli: id, model: 'default' },
          models: CLI_MODELS[id],
          defaultModel: CLI_DEFAULT_MODELS[id],
          ...(isHost ? { isHost: true } : {}),
          signedIn: signedIn === true,
          ...(verifiedHostModel ? { hostModel: verifiedHostModel } : {}),
        };
      })),
      ...found.local.flatMap((server) => server.models.map((model) => ({ label: `${model} in ${server.label}`, choice: { type: 'local', server: server.id, model }, isLocal: true }))),
      ...providers.filter(({ id, stored }) => stored && id !== 'custom').map(({ id, label: name, models }) => ({ label: `${name} key`, choice: { type: 'api', provider: id, model: 'default' }, models, defaultModel: defaultModel(id), canNameModel: true })),
      ...custom.map((choice) => {
        const { hostname } = new URL(choice.address);
        return { label: `${choice.model} · ${hostname}`, choice, isOwn: isOwnNetwork(hostname) };
      }),
    ];
  }

  /** The API providers, and whether there is a key for each. */
  const keyProviders = (hasKey) => Promise.all(Object.entries(PROVIDERS).map(async ([id, { label }]) => ({ id, label, stored: await hasKey(id), models: Object.keys(CLOUD_MODELS[id] || {}) })));

  /** What is connected now, for the model chooser of Ask. */
  async function connected() {
    const [config, found, store, programProblem] = await Promise.all([file.read(), detect(), credentials.availability(), findWallProblem(platform)]);
    const providers = store.available ? await keyProviders((id) => credentials.has(id).catch(() => false)) : [];
    return offeredOptions({ config, found, programProblem, providers });
  }

  /** Only what can work here. A choice that does nothing is not offered. */
  async function overview() {
    const [config, found, store, programProblem] = await Promise.all([file.read(), detect(), credentials.availability(), findWallProblem(platform)]);
    let canReadKeys = store.available;
    // A locked password store must not hide the AI that needs no key.
    const hasKey = (id) => credentials.has(id).catch(() => (canReadKeys = false));
    const providers = store.available ? await keyProviders(hasKey) : [];
    const all = [config.ai, config.aiBackup, ...Object.values(config.aiFor || {})];
    const label = (choice) => desk.describe(choice)?.label;
    const dailyUsed = desk.allowance ? desk.allowance.usedToday() : (desk.agentFirst?.callsToday?.() || 0);
    const dailyLimit = desk.allowance ? desk.allowance.limit() : (desk.agentFirst ? (Number.isFinite(desk.agentFirst.budget()) ? desk.agentFirst.budget() : null) : 24);
    const directUsed = desk.allowance ? desk.allowance.sharesToday().direct : 0;
    const usageOverview = desk.usage?.overview?.({ isPerson: true });
    const sorterNow = desk.limits?.provider && desk.allowance ? sorterOf(desk, 'read') : null;
    const sorterPool = sorterNow && sorterNow.pool !== 'subscription' ? { pool: sorterNow.pool, label: sorterNow.label, used: sorterNow.used, limit: sorterNow.limit } : null;
    return {
      main: config.ai?.type && label(config.ai) ? config.ai : null,
      for: config.aiFor || {},
      jobMode: modeOf(config),
      backup: config.aiBackup || null,
      uses: usesNow(),
      roles: {
        intelligence: config.ai || null,
        sorting: config.aiFor?.sorting || null,
        assistant: config.aiFor?.ask || null,
        sortingFollowsIntelligence: !config.aiFor?.sorting,
      },
      ...(desk.limits?.roleStatus ? { rolesStatus: desk.limits.roleStatus() } : {}),
      experienceLimit: desk.data.experienceLimit ?? 0,
      experienceLimitChosen: desk.data.experienceLimitChosen,
      experienceUnlimited: effectiveExperienceLimit(desk) === null,
      reviewLimits: [0, 8, 24, 48, 72],
      // What setup chooses when the person does not: enough for what the person sees first on day one.
      reviewDefault: DEFAULT_REVIEW_LIMIT,
      subscriptionPausePercent: desk.data.subscriptionPausePercent,
      ...(desk.data?.usageLevel ? { usageLevel: effectiveUsageLevel(desk) } : {}),
      daily: {
        used: dailyUsed,
        limit: dailyLimit,
        direct: directUsed,
        ...(usageOverview?.today ? { reported: usageOverview.today } : {}),
        // Automatic sorting by a decision-only or local sorter is counted apart: `{ pool, used, limit }`.
        ...(sorterPool ? { sorting: sorterPool } : {}),
      },
      options: offeredOptions({ config, found, programProblem, providers }),
      unusable: found.clis.filter(({ id }) => programProblem || !CLI_MODELS[id]).map(({ label: name }) => name),
      /** Why Claude Code and Codex can't be used here, also when they are not installed. */
      programProblem,
      glinerInstalled: hasHelper(),
      jevStored: store.available && await hasKey('jev'),
      keys: store.available ? { available: true, where: store.where, providers, ...(canReadKeys ? {} : { isLocked: true }) } : { available: false, reason: store.reason, providers: [] },
      budget: { monthly: 0, prices: {}, ...config.aiBudget },
      pricesReadOn: PRICES_READ_ON,
      unpriced: [...new Map(all.map(desk.describe).filter((ai) => ai?.isBilled && !ai.price).map((ai) => [`${ai.account}:${ai.model}`, ai.model]))].map(([id, model]) => ({ id, model })),
    };
  }

  async function readOwnChoice(input) {
    let choice;
    try {
      choice = readChoice(input);
    } catch (err) {
      throw invalid(err.message);
    }
    if (!desk.describe(choice)?.supported) throw invalid('Counterphase can’t use that AI.');
    if (choice.type === 'api' && choice.provider !== 'custom' && !(await credentials.has(choice.provider))) throw invalid(`Enter your ${PROVIDERS[choice.provider].label} key first.`);
    return choice;
  }

  function mainPatch({ aiHostModel }, next, choice) {
    const hostModel = next.type === 'cli' && next.model === 'default' ? validHostModel(choice.hostModel) : '';
    let nextHost = aiHostModel;
    if (next.type === 'cli') {
      if (hostModel) nextHost = { ...(aiHostModel || {}), [next.cli]: hostModel };
      else if (next.model !== 'default' && aiHostModel?.[next.cli]) {
        const { [next.cli]: _dropped, ...rest } = aiHostModel;
        nextHost = Object.keys(rest).length ? rest : undefined;
      }
    }
    return { ai: next, ...(nextHost !== aiHostModel ? { aiHostModel: nextHost } : {}) };
  }

  async function readSorter(choice) {
    if (choice?.type !== 'decision') return choice ? readOwnChoice(choice) : choice;
    if (!['gliner', 'jev'].includes(choice.provider)) throw invalid('Choose a classifier.');
    if (choice.provider === 'jev' && !(await credentials.has('jev'))) throw invalid('Add your Jev key first.');
    return { type: 'decision', provider: choice.provider };
  }

  const modeOf = (config) => config.aiJobMode || (Object.keys(config.aiFor || {}).length ? 'custom' : 'recommended');

  function modePatch(config, mode) {
    if (mode === modeOf(config)) return { aiJobMode: mode };
    const { ai, aiHostModel, aiFor, aiCustomJobs, aiCustomPrimary, aiRecommendedPrimary } = config;
    const primary = { ai, aiHostModel };
    return mode === 'recommended'
      ? { ...aiRecommendedPrimary, aiJobMode: mode, aiCustomPrimary: primary, aiCustomJobs: aiFor, aiFor: {} }
      : { ...aiCustomPrimary, aiJobMode: mode, aiCustomPrimary: undefined, aiRecommendedPrimary: primary,
          aiFor: aiCustomJobs ?? aiFor, aiCustomJobs: undefined };
  }

  /** Validate every onboarding role before changing the configuration. */
  async function chooseRoles({ intelligence, sorting, assistant, jobMode, localOnlySetup }) {
    const [main, sort, ask] = await Promise.all([
      readOwnChoice(intelligence),
      readSorter(sorting),
      assistant ? readOwnChoice(assistant) : assistant,
    ]);
    await change((config) => {
      const mode = sort || ask || jobMode === 'custom' ? 'custom' : jobMode === 'recommended' ? 'recommended' : modeOf(config);
      const modeChange = modePatch(config, mode);
      const active = { ...config, ...modeChange };
      const clearOverrides = localOnlySetup === true && main.type === 'local'
        && [sort, ask].every(choice => !choice || isLocalChoice(choice));
      const aiFor = clearOverrides ? {} : { ...active.aiFor };
      for (const [use, choice] of [['sorting', sort], ['ask', ask]]) {
        if (choice === null) delete aiFor[use];
        else if (choice) aiFor[use] = choice;
      }
      return {
        ...modeChange, ...mainPatch(active, main, intelligence), aiFor,
        ...(clearOverrides ? { aiBackup: undefined, aiBackupFor: undefined, aiCustomJobs: undefined,
          aiCustomPrimary: undefined, aiRecommendedPrimary: undefined } : {}),
      };
    });
  }

  /** A role or job without its own choice follows the main AI. A backup can be removed. */
  async function choose({ use, choice, roles }) {
    if (use === 'jobMode') {
      if (!['recommended', 'custom'].includes(choice)) throw invalid('Choose Recommended or Custom.');
      return change((config) => modePatch(config, choice));
    }
    if (use === 'setup' && isRecord(roles) && roles.intelligence) return chooseRoles(roles);
    if (['read', 'mail'].includes(use)) {
      if (choice && choice.type !== 'decision') throw invalid('Choose a classifier.');
      await readSorter(choice);
      return change((config) => {
        const patch = modePatch(config, 'custom');
        const { [use]: previous, ...rest } = { ...config.aiFor, ...patch.aiFor };
        return { ...patch, aiFor: choice ? { ...rest, [use]: { type: 'decision', provider: choice.provider } } : rest };
      });
    }
    const isMain = use === 'main' || use === 'intelligence';
    if (!['main', 'intelligence', 'backup', ...USES].includes(use) || (isMain && !choice)) throw invalid('That request is not valid.');
    const next = use === 'sorting' ? await readSorter(choice) : choice ? await readOwnChoice(choice) : null;
    await change((config) => {
      if (isMain) return mainPatch(config, next, choice);
      if (use === 'backup') return { aiBackup: next || undefined };
      const patch = modePatch(config, 'custom');
      const { [use]: _before, ...others } = { ...config.aiFor, ...patch.aiFor };
      return { ...patch, aiFor: next ? { ...others, [use]: next } : others };
    });
  }

  async function setBudget({ monthly, prices }) {
    const isPrice = ([id, value]) => /^[a-z]+:.{1,100}$/.test(id) && Array.isArray(value) && value.length === 2 && value.every((price) => isAmount(price, MAX_PRICE));
    const isValid = (monthly === undefined || isAmount(monthly, MAX_MONTHLY)) && (prices === undefined || (isRecord(prices) && Object.keys(prices).length <= 50 && Object.entries(prices).every(isPrice)));
    if (!isValid) throw invalid(`Enter an amount from 0 to ${MAX_MONTHLY}.`);
    await change(({ aiBudget = {} }) => ({ aiBudget: { ...aiBudget, ...(monthly === undefined ? {} : { monthly }), ...(prices ? { prices: { ...aiBudget.prices, ...prices } } : {}) } }));
  }

  /** Keys are checked before saving. Jev uses a tiny billable example. An own address can do without one, and is chosen at the same time. */
  async function addKey({ provider, key, address, model, use = 'main' }) {
    const isCustom = provider === 'custom';
    if ((provider !== 'jev' && !Object.hasOwn(PROVIDERS, provider)) || (key !== undefined && typeof key !== 'string') || (!isCustom && !key)) throw invalid('Enter the key.');
    const { available, reason } = await credentials.availability();
    if (!available) throw new CounterphaseError(reason, 'unavailable');
    let base;
    try {
      base = isCustom ? readAddress(address) : undefined;
      if (isCustom) readChoice({ type: 'api', provider, address: base, model });
    } catch (err) {
      throw invalid(err.message);
    }
    const value = (key || '').trim();
    if (value && !/^[\x21-\x7e]{8,400}$/.test(value)) throw invalid('That does not look like an API key. Nothing was saved.');
    try {
      if (provider === 'jev') await jev('A blue sky.', { blue: 'Blue', red: 'Red' }, async () => value, desk.abort.signal);
      else await desk.checkKey({ provider, address: base, key: value, signal: desk.abort.signal });
    } catch (err) {
      const safeMsg = redactKey(err?.message, value);
      if (err.kind === 'attention' || err.kind === 'limit') throw invalid(safeMsg.replace('Enter it again in Settings.', 'Nothing was saved.'));
      throw new CounterphaseError(`${err.kind ? safeMsg.split('. ')[0] : 'Counterphase couldn’t check the API key'}. Counterphase didn’t save a key.`, 'unavailable');
    }
    if (value) await credentials.set(provider, isCustom ? bindKey(base, value) : value);
    desk.limits.resume({ key: '', account: provider });
    if (isCustom) await choose({ use, choice: { type: 'api', provider, address: base, model } });
    else await change(() => ({}));
  }

  /** Keep explicit role selections visible so removing a key cannot silently change providers. */
  async function removeKey({ provider }) {
    if (provider !== 'jev' && !Object.hasOwn(PROVIDERS, provider)) throw invalid('That request is not valid.');
    await credentials.remove(provider);
    await change(({ aiFor = {}, aiBackup }) => ({
      aiFor: Object.fromEntries(Object.entries(aiFor).filter(([use, choice]) => ['sorting', 'ask', 'read', 'mail'].includes(use) || choice?.provider !== provider)),
      aiBackup: aiBackup?.provider === provider ? undefined : aiBackup,
    }));
  }

  const answer = async () => {
    desk.config = await desk.readConfig();
    return { body: { ok: true, ...(await overview()) } };
  };
  const post = (path, act) => ({
    method: 'POST', path, door: 'person',
    async handle({ body }) {
      if (!isRecord(body)) throw invalid('That request is not valid.');
      await act(body);
      return answer();
    },
  });

  /** @type {import('../../contract.mjs').Route[]} */
  const routes = [
    { method: 'GET', path: '/api/ai/choices', door: 'person', handle: answer },
    post('/api/ai/choices', choose),
    post('/api/ai/budget', setBudget),
    post('/api/ai/key', addKey),
    post('/api/ai/key/remove', removeKey),
    {
      // The person opened the page about it, so what is left is asked again when it is older than ten minutes.
      method: 'GET', path: '/api/ai/usage', door: 'none',
      async handle({ by }) {
        if (by === 'person') await Promise.all(desk.usage.ais().map((ai) => desk.meter.refresh(ai, { isOpen: true })));
        return { body: { ok: true, ...desk.usage.overview() } };
      },
    },
  ];
  return { routes, connected };
}
