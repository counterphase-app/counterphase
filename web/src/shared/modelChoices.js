import { escapeHtml } from './html.js';

export const sameModelProvider = (a, b) => Boolean(a && b)
  && ['type', 'cli', 'server', 'provider', 'address'].every((key) => a[key] === b[key])
  && (!(a.type === 'local' || a.provider === 'custom') || a.model === b.model);

export function sortingOptions(data) {
  return [...data.options,
    ...(data.jevStored ? [{ label: 'TypeSafe Jev · cloud', choice: { type: 'decision', provider: 'jev' } }] : []),
    ...(data.glinerInstalled ? [{ label: 'GLiNER · local', choice: { type: 'decision', provider: 'gliner' } }] : []),
  ];
}

export const staysLocal = (choice, options) => choice?.type === 'local' || choice?.provider === 'gliner'
  || options.some((option) => option.isOwn && sameModelProvider(option.choice, choice));

export const ROLE_COPY = {
  sorting: { label: 'Sorting', note: 'Does the basic sorting of incoming Mail and Feed items to judge relevance and importance.' },
  main: { label: 'Intelligence', note: 'Writes your Brief, item summaries, trends and suggested replies.' },
  ask: { label: 'Assistant', note: 'Answers questions in Ask and helps you change settings.' },
};

export function modelGroups(options, render) {
  return [
    ['Feed and Mail ranking', (option) => option.choice.type === 'decision'],
    ['Connected agents', (option) => option.choice.type === 'cli'],
    ['Cloud API', (option) => option.choice.type === 'api' && !option.isOwn],
    ['Local models', (option) => option.choice.type === 'local' || option.isOwn],
  ].map(([label, matches]) => {
    const entries = options.map((option, index) => matches(option) ? render(option, index) : '').join('');
    return entries ? `<optgroup label="${label}">${entries}</optgroup>` : '';
  }).join('');
}

export function modelSetup({ options = [], programProblem, unusable = [], keys } = {}, { refresh, addKey, addLocal } = {}) {
  const localModels = options.filter((option) => option.choice?.type === 'local' || option.isOwn);
  const cliCount = options.filter((option) => option.choice?.type === 'cli').length;
  const apiCount = options.filter((option) => option.choice?.type === 'api' && !option.isOwn).length;
  const parts = [];
  if (cliCount) parts.push(`${cliCount} ${cliCount === 1 ? 'agent' : 'agents'}`);
  if (localModels.length) parts.push(`${localModels.length} local`);
  if (apiCount) parts.push(`${apiCount} API`);
  const summaryRight = parts.length ? parts.join(' · ') : 'None connected';
  return `<details class="model-setup ai-disc"${options.length ? '' : ' open'}>
    <summary><span class="ai-disc-left">Connect models &amp; local servers</span><span class="ai-disc-right">${escapeHtml(summaryRight)}</span></summary>
    <div class="ai-disc-body">
      <div class="ai-source-block">
        <div class="ai-source-head">
          <strong>Connected agents</strong>
          ${refresh || ''}
        </div>
        <p class="ai-dim">${escapeHtml(programProblem || (unusable.length
          ? `Counterphase cannot use ${unusable.join(', ')} for these roles. Install and sign in to Claude Code or Codex on the computer running Counterphase.`
          : 'Install and sign in to Claude Code or Codex on the computer running Counterphase. Detection checks the program, and sign-in is checked when it runs.'))}</p>
      </div>
      <div class="ai-source-block">
        <div class="ai-source-head">
          <strong>Local models <span class="ai-loc-badge is-local">Optional</span></strong>
          ${keys?.available && addLocal ? addLocal : ''}
        </div>
        <p class="ai-dim">Load a model in llama.cpp (port 8080), Ollama (11434) or LM Studio (1234) on this computer, or add a private-network /v1 server. Then check again.</p>
        ${localModels.length ? `<div class="ai-chip-row">${localModels.map((one) => `<span class="ai-mchip">${escapeHtml(one.label)}</span>`).join('')}</div>` : ''}
      </div>
      <div class="ai-source-block">
        <div class="ai-source-head">
          <strong>Cloud API</strong>
          ${keys?.available && addKey ? addKey : ''}
        </div>
        <p class="ai-dim">${escapeHtml(keys?.available
          ? 'Add an API key from your provider. API usage may incur charges.'
          : keys?.reason || 'API key storage could not be checked.')}</p>
      </div>
    </div>
  </details>`;
}

export function choiceForOption(option, model) {
  if (!option) return null;
  if (model && (option.models?.includes(model) || option.canNameModel || model === option.hostModel)) return { ...option.choice, model };
  return option.hostModel ? { ...option.choice, hostModel: option.hostModel } : option.choice;
}

/** Prefer the lightweight model offered by the chosen provider. Other recognised sorters remain available. */
export function recommendedSorter(options, preferred) {
  const option = preferred || options.find((entry) => cheapModelOf(entry));
  return choiceForOption(option, cheapModelOf(option));
}
/** The small model of a provider, known by its name: Haiku, Luna or Flash-Lite. Undefined when none is offered. */
export const cheapModelOf = (option) => option?.models?.find((model) => /haiku|luna|flash-lite/i.test(model));

/** The server supplies the review limits it accepts. The setup can require an explicit selection. */
export function reviewOptions(limits, current, recommended = 24) {
  const advised = recommended === 0 ? undefined : (limits || []).includes(recommended) ? recommended : limits?.[1];
  return (limits || []).map((limit) => `<option value="${limit}"${limit === current ? ' selected' : ''}>${limit ? `${limit} a day${limit === advised ? ' (recommended)' : ''}` : 'Off'}</option>`).join('');
}

export const reviewLimitOptions = (limits, selection) => limits?.length
  ? `<option value="usage"${selection == null ? ' selected' : ''}>Follow usage level</option>${reviewOptions(limits, selection, 0)}`
  : '';

export const canRecommendModel = (option) => option.choice.type !== 'cli' || option.signedIn === true;

export function subscriptionModel(option) {
  if (option.choice.type !== 'cli' || !canRecommendModel(option)) return;
  const preferred = { claude: 'sonnet', codex: 'gpt-6.2-sol' }[option.choice.cli];
  return option.models?.find(name => name === preferred);
}
