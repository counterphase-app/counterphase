/** In the dialog of "Your AI": which AI does what, the backup, the keys and the monthly amount. The server sends only what can work here. */
import { USE_NAMES } from '../../panel/aiUsage.js';
import { WITHOUT_AI_LABEL, WITHOUT_AI_NOTE } from '../../shared/agentFirst.js';
import { choiceForOption, modelGroups, modelSetup, recommendedSorter, ROLE_COPY, sortingOptions, sameModelProvider, staysLocal } from '../../shared/modelChoices.js';
import { escapeHtml } from '../../shared/html.js';

const AMOUNTS = [0, 5, 10, 25, 50, 100];

/** Resolves the effective model running for a role so inherited roles still show what is actually active. */
export function describeActiveModel({ choice, fallback, options, isMain = false }) {
  const effective = choice || fallback;
  if (!effective) return { label: 'Not set', isLocal: false, isInherited: false, hasModel: false };
  const isInherited = !choice && Boolean(fallback);
  if (effective.type === 'decision') {
    const isLocal = effective.provider === 'gliner';
    return { label: isLocal ? 'GLiNER · local' : 'TypeSafe Jev · cloud', isLocal, isInherited, hasModel: true };
  }
  const option = options.find((one) => sameModelProvider(one.choice, effective));
  const rawModel = effective.model === 'default' ? '' : effective.model || '';
  const modelName = rawModel || (isMain || isInherited ? option?.hostModel : '') || option?.defaultModel || option?.models?.[0] || '';
  const isLocal = staysLocal(effective, options);
  let label;
  if (option?.isLocal) label = option.label;
  else if (option) label = modelName ? `${option.label} · ${modelName}` : option.label;
  else label = effective.model && effective.type === 'local' ? `${effective.model} (not running)` : `${effective.cli || effective.provider || 'Model'} (unavailable)`;
  return { label, isLocal, isInherited, hasModel: true };
}

function renderPickControls({ use, label, none, choice, options, canReset = false }) {
  const known = choice && options.findIndex((option) => sameModelProvider(option.choice, choice));
  const isAway = choice && known < 0;
  const option = options[known];
  const models = option?.models || [];
  const rawModel = choice?.model === 'default' ? '' : choice?.model || '';
  const shownModel = rawModel || (use === 'main' ? option?.hostModel : '') || '';
  const modelPlaceholder = option?.defaultModel || models[0] || '';
  const name = escapeHtml(label);
  return `
    <span class="ai-pick-controls">
      <select id="ai-use-${use}" data-use="${use}">
        ${none ? `<option value="" ${choice ? '' : 'selected'}>${escapeHtml(none)}</option>` : choice ? '' : '<option value="" selected>Choose an AI</option>'}
        ${modelGroups(options, (one, index) => `<option value="${index}" ${index === known ? 'selected' : ''}>${escapeHtml(one.label)}</option>`)}
        ${isAway ? `<option value="away" selected>${escapeHtml(choice.model && choice.type === 'local' ? `${choice.model}, not running` : `${choice.cli || choice.provider || 'Model'} unavailable`)}</option>` : ''}
      </select>
      ${
        option?.canNameModel
          ? `<input type="text" id="ai-model-${use}" data-model="${use}" list="ai-models-${use}" value="${escapeHtml(shownModel)}" placeholder="${escapeHtml(modelPlaceholder)}" aria-label="Model for ${name}" autocomplete="off" spellcheck="false" />
             <datalist id="ai-models-${use}">${models.map((one) => `<option value="${escapeHtml(one)}"></option>`).join('')}</datalist>`
          : models.length
            ? `<select id="ai-model-${use}" data-model="${use}" aria-label="Model for ${name}">${[...new Set([shownModel, ...models])].map((one) => `<option value="${escapeHtml(one)}" ${one === shownModel ? 'selected' : ''}>${escapeHtml(one || modelPlaceholder || 'Provider default')}</option>`).join('')}</select>`
            : ''
      }
      ${canReset && choice ? `<button type="button" class="text-btn" data-reset-use="${use}">Use role default</button>` : ''}
    </span>`;
}

/** Compact row for Backup and per-job overrides. */
function renderChoice({ use, label, note = '', none, choice, options, canReset = false, compact = false }) {
  const name = escapeHtml(label);
  return `
    <div class="ai-row ai-pick${compact ? ' ai-compact-row' : ''}">
      <label for="ai-use-${use}">${name}${note ? `<span class="ai-dim">${escapeHtml(note)}</span>` : ''}</label>
      ${renderPickControls({ use, label, none, choice, options, canReset })}
    </div>`;
}

/** Primary numbered role card (1. Sorting, 2. Intelligence, 3. Assistant). */
function renderRoleCard({ step, use, label, note, hint = '', extraChip = '', none, choice, fallback, options }) {
  const active = describeActiveModel({ choice, fallback, options, isMain: use === 'main' });
  const pillClass = !active.hasModel
    ? 'ai-active-pill is-empty'
    : active.isLocal
      ? 'ai-active-pill is-local'
      : active.isInherited
        ? 'ai-active-pill is-inherited'
        : 'ai-active-pill';
  return `
    <div class="ai-role-card" data-role-card="${use}">
      <div class="ai-role-top">
        <div class="ai-role-copy">
          <div class="ai-role-name-row">
            <span class="ai-role-step" aria-hidden="true">${step}</span>
            <label class="ai-role-name" for="ai-use-${use}">${escapeHtml(label)}</label>
            ${active.hasModel ? `<span class="ai-loc-badge ${active.isLocal ? 'is-local' : 'is-cloud'}">${active.isLocal ? 'Local' : 'Cloud'}</span>` : ''}
            ${extraChip ? `<span class="ai-ranker-chip">${escapeHtml(extraChip)}</span>` : ''}
          </div>
          <p class="ai-dim ai-role-desc">${escapeHtml(note)}</p>
        </div>
        <span class="${pillClass}" data-active-model="${use}">${escapeHtml(active.label)}${active.isInherited ? ' <span class="ai-pill-tag">· same</span>' : ''}</span>
      </div>
      <div class="ai-role-controls">
        ${renderPickControls({ use, label, none, choice, options })}
        ${hint ? `<span class="ai-dim ai-role-hint">${escapeHtml(hint)}</span>` : ''}
      </div>
    </div>`;
}

function renderRoleWarning(roleKey, health) {
  if (!health || health.available) return '';
  if (roleKey === 'intelligence' && health.reason === 'codex_tool_blocked') {
    return `<div class="ai-role-warning" data-role-warning="intelligence" role="status">
      <span>Codex tried to use a disabled tool. You can resume Intelligence with the tool still blocked.</span>
      <button type="button" class="pill-btn compact" id="brief-tool-retry">Resume Intelligence</button>
    </div>`;
  }
  return `
    <div class="ai-role-warning" data-role-warning="${roleKey}" role="status">
      <span class="ai-problem"><strong>${roleKey === 'intelligence' ? 'Intelligence' : roleKey === 'assistant' ? 'Assistant' : 'Sorting'}:</strong> ${escapeHtml(health.message || 'Model unavailable.')}</span>
      <button type="button" class="pill-btn compact" data-setup-role="${roleKey === 'intelligence' ? 'main' : roleKey === 'assistant' ? 'ask' : 'sorting'}">${roleKey === 'intelligence' ? 'Set up Intelligence' : roleKey === 'assistant' ? 'Set up Assistant' : 'Set up sorting'}</button>
    </div>`;
}

export function renderChoices(data) {
  const { main, for: own, backup, uses, options, rolesStatus } = data;
  const extraJobs = uses.filter((use) => use !== 'sorting' && use !== 'ask');
  const hasExtraOverrides = extraJobs.some((use) => Boolean(own[use]));
  const classifierOverrides = ['read', 'mail'].filter((use) => own[use]?.type === 'decision');
  const staysHere = [main, ...Object.values(own)].some((choice) => staysLocal(choice, options)) && backup && !staysLocal(backup, options);
  const roleWarnings = rolesStatus && ![rolesStatus.intelligence, rolesStatus.sorting, rolesStatus.assistant].every((role) => role?.state === 'none')
    ? `${renderRoleWarning('intelligence', rolesStatus.intelligence)}${renderRoleWarning('sorting', rolesStatus.sorting)}${renderRoleWarning('assistant', rolesStatus.assistant)}`
    : '';
  const preferred = options.find(({ choice }) => sameModelProvider(choice, own.sorting || main)) || options.find(({ isHost }) => isHost);
  const suggested = recommendedSorter(options, preferred);
  const sortActive = describeActiveModel({ choice: own.sorting, fallback: main, options });
  const sortHint = own.sorting?.type === 'decision'
    ? 'Applies to Feed and Mail ranking. Summaries use Intelligence.'
    : sortActive.isLocal
      ? 'Runs locally — does not use cloud quota.'
      : suggested?.model && suggested.model !== 'default'
        ? `Recommended for sorting: ${suggested.model}.`
        : 'Fast, low-cost models work best here.';
  const rankerChip = classifierOverrides.length
    ? classifierOverrides.map((use) => `${use === 'read' ? 'Feed' : 'Mail'}: ${own[use].provider === 'jev' ? 'Jev' : 'GLiNER'}`).join(' · ')
    : '';
  const advSummaryParts = [];
  if (rankerChip) advSummaryParts.push(rankerChip);
  const nonRankerOverrides = extraJobs.filter((use) => Boolean(own[use]) && own[use]?.type !== 'decision').length;
  if (nonRankerOverrides) advSummaryParts.push(`${nonRankerOverrides} job ${nonRankerOverrides === 1 ? 'override' : 'overrides'}`);
  const advSummary = advSummaryParts.length ? advSummaryParts.join(' · ') : 'Using defaults';

  const classifiersHtml = ['read', 'mail'].map((use) => {
    const selected = own[use]?.type === 'decision' ? own[use].provider : '';
    const label = use === 'read' ? 'Feed' : 'Mail';
    return `<div class="ai-row ai-pick"><label for="classifier-${use}">${label} ranking<span class="ai-dim">Optional specialist ranker for ${label} only. GLiNER runs locally with the helper; Jev sends eligible ${label} content${use === 'read' ? ' and preferences' : ''} to TypeSafe. Summaries always use Intelligence.</span></label>
      <select id="classifier-${use}" data-classifier="${use}">
        <option value="">${own.sorting?.type === 'decision' ? (own.sorting.provider === 'jev' ? 'Jev · cloud' : 'GLiNER · local') + ' (from Sorting)' : 'Use Sorting'}</option>
        <option value="gliner" ${selected === 'gliner' ? 'selected' : ''} ${data.glinerInstalled ? '' : 'disabled'}>GLiNER · local${data.glinerInstalled ? '' : ' (install helper)'}</option>
        <option value="jev" ${selected === 'jev' ? 'selected' : ''} ${data.jevStored ? '' : 'disabled'}>Jev · cloud${data.jevStored ? '' : ' (add key)'}</option>
      </select></div>`;
  }).join('');

  return `
    <section class="ai-section" id="ai-part-choices" aria-label="Which AI">
      <div class="ai-sec-head">
        <h3 class="ai-sec-title">Your models</h3>
      </div>
      ${rolesStatus?.withoutAi ? `<p class="ai-without-banner" data-indicator="without-ai" role="status"><strong>${escapeHtml(WITHOUT_AI_LABEL)}:</strong> ${escapeHtml(WITHOUT_AI_NOTE)}</p>` : ''}
      ${roleWarnings}
      <div class="ai-role-list">
        ${renderRoleCard({
          step: 1,
          use: 'sorting',
          ...ROLE_COPY.sorting,
          hint: sortHint,
          extraChip: rankerChip,
          none: 'Same as Intelligence',
          choice: own.sorting,
          fallback: main,
          options: sortingOptions(data),
        })}
        ${renderRoleCard({
          step: 2,
          use: 'main',
          ...ROLE_COPY.main,
          choice: main,
          fallback: null,
          options,
        })}
        ${renderRoleCard({
          step: 3,
          use: 'ask',
          ...ROLE_COPY.ask,
          none: 'Same as Intelligence',
          choice: own.ask,
          fallback: main,
          options,
        })}
      </div>
      ${renderChoice({ use: 'backup', label: 'Backup model', note: 'Takes over when a selected model is unavailable or hits its limit.', none: 'None', choice: backup, options, compact: true })}
      ${staysHere ? '<p class="ai-dim">Roles that stay on this computer or your private network can only use a local backup.</p>' : ''}
      ${extraJobs.length ? `
      <details class="ai-advanced ai-disc" id="ai-advanced"${hasExtraOverrides || classifierOverrides.length ? ' open' : ''}>
        <summary><span class="ai-disc-left">Specialist rankers &amp; per-job overrides</span><span class="ai-disc-right">${escapeHtml(advSummary)}</span></summary>
        <div class="ai-advanced-body ai-disc-body">
          ${classifiersHtml}
          ${extraJobs.map((use) => renderChoice({ use, label: USE_NAMES[use], none: 'Use role default', choice: own[use], options, canReset: true })).join('')}
        </div>
      </details>` : `
      <details class="ai-disc ai-rankers"${classifierOverrides.length ? ' open' : ''}>
        <summary><span class="ai-disc-left">Specialist rankers (optional)</span><span class="ai-disc-right">${escapeHtml(rankerChip || 'Feed & Mail follow Sorting')}</span></summary>
        <div class="ai-disc-body">
          ${classifiersHtml}
        </div>
      </details>`}
      ${modelSetup(data, {
        refresh: '<button type="button" class="pill-btn compact" id="ai-check-models">Check again</button>',
        addKey: '<button type="button" class="pill-btn compact" id="ai-open-key">Add an API key</button>',
        addLocal: '<button type="button" class="pill-btn compact" id="ai-open-local">Add local / LAN server</button>',
      })}
    </section>`;
}

export function renderKeys({ keys, jevStored, budget, unpriced, pricesReadOn }) {
  if (!keys.available) {
    return keys.reason ? `
    <section class="ai-section" id="ai-part-keys" aria-label="Keys">
      <h3 class="ai-sec-title">API keys &amp; custom servers</h3>
      <p class="ai-dim">${escapeHtml(keys.reason)} So no key of an AI service can be added.</p>
    </section>` : '';
  }
  const providers = [...keys.providers, { id: 'jev', label: 'TypeSafe Jev (ranking only)', stored: jevStored }];
  const saved = providers.filter(({ stored }) => stored);
  const read = new Date(`${pricesReadOn}T12:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  return `
    <section class="ai-section" id="ai-part-keys" aria-label="Keys">
      <h3 class="ai-sec-title">API keys &amp; custom servers</h3>
      <div class="ai-group-card">
        <div class="ai-group-item">
          <p class="ai-dim">For pay-by-use cloud services or your own OpenAI-compatible <code>/v1</code> server. Keys are kept in ${escapeHtml(keys.where)} and never shown again.</p>
          ${saved.length ? `<ul class="ai-learnt">${saved.map(({ id, label }) => `<li><strong>${escapeHtml(label)}</strong><button type="button" class="text-btn" data-remove-key="${id}" aria-label="Remove the ${escapeHtml(label)} key">Remove</button></li>`).join('')}</ul>` : ''}
          <details class="ai-add-key">
            <summary>Add an API key or local / LAN server</summary>
            <form id="ai-key-form">
              <p class="ai-dim">Counterphase checks the connection before saving. Jev uses a small paid test request. Cloud providers receive content shared with that model.</p>
              <label>From <select name="provider" id="ai-key-provider">${providers.map(({ id, label }) => `<option value="${id}">${escapeHtml(label)}</option>`).join('')}</select></label>
              <div data-own-address hidden>
                <label>Address, up to and with “/v1” <input type="url" name="address" autocomplete="off" spellcheck="false" /></label>
                <label>Model <input type="text" name="model" autocomplete="off" spellcheck="false" /></label>
                <label>Use as <select name="use"><option value="main">Intelligence</option><option value="sorting">Sorting</option><option value="ask">Assistant</option><option value="backup">Backup</option></select></label>
                <p class="ai-dim">For any service that speaks the OpenAI format. Local and private-network servers can leave the key blank.</p>
              </div>
              <label>Key <input type="password" name="key" autocomplete="off" spellcheck="false" /></label>
              <div><button type="submit" class="pill-btn compact">Check and save</button></div>
            </form>
          </details>
        </div>
        ${
          saved.length || budget.monthly
            ? `<div class="ai-group-item">
                 <div class="ai-row ai-pick">
                   <label for="ai-budget">Monthly budget for API keys<span class="ai-dim">Warns at 80%. The last part is kept for what you ask.</span></label>
                   <select id="ai-budget">${[...new Set([...AMOUNTS, budget.monthly])].sort((a, b) => a - b).map((amount) => `<option value="${amount}" ${amount === budget.monthly ? 'selected' : ''}>${amount ? `$${amount}` : 'No limit'}</option>`).join('')}</select>
                 </div>
                 <p class="ai-dim">Counted from the prices of ${escapeHtml(read)}, so it is about what you pay.</p>
               </div>`
            : ''
        }
        ${
          budget.monthly && unpriced.length
            ? `<div class="ai-group-item">${unpriced.map(({ id, model }) => `<form class="ai-row" data-price="${escapeHtml(id)}"><span>What does ${escapeHtml(model)} cost, in $ for a million tokens?</span><label>In <input type="number" name="in" min="0" max="1000" step="any" required /></label><label>Out <input type="number" name="out" min="0" max="1000" step="any" required /></label><button type="submit" class="pill-btn compact">Save</button></form>`).join('')}</div>`
            : ''
        }
      </div>
    </section>`;
}

/** @param {HTMLElement} content @param {{ get: () => any, send: (path: string, body: object) => Promise<boolean> }} options   `get` is what the server last sent */
export function bindChoices(content, { get, send }) {
  content.addEventListener('change', (event) => {
    const { id, value, dataset, name } = event.target;
    const { main, for: own, backup, options } = get() || {};
    if (dataset.classifier) {
      void send('/api/ai/choices', { use: dataset.classifier, choice: value ? { type: 'decision', provider: value } : null });
    } else if (dataset.use && value !== 'away') {
      const option = value === '' ? null : (dataset.use === 'sorting' ? sortingOptions(get()) : options)[Number(value)];
      const model = dataset.use === 'ask' ? option?.defaultModel : undefined;
      void send('/api/ai/choices', { use: dataset.use, choice: choiceForOption(option, model) });
    }
    else if (dataset.model) void send('/api/ai/choices', { use: dataset.model, choice: { ...{ main, backup }[dataset.model] || own[dataset.model], model: value.trim() || 'default' } });
    else if (id === 'ai-budget') void send('/api/ai/budget', { monthly: Number(value) });
    else if (name === 'provider') content.querySelector('[data-own-address]').hidden = value !== 'custom';
  });
  content.addEventListener('click', (event) => {
    const { removeKey, resetUse, setupRole } = event.target.dataset;
    if (event.target.id === 'ai-open-key') {
      const addKey = content.querySelector('.ai-add-key');
      if (addKey) {
        addKey.open = true;
        addKey.scrollIntoView({ block: 'nearest' });
        addKey.querySelector('select')?.focus();
      }
    } else if (event.target.id === 'ai-open-local') {
      const addKey = content.querySelector('.ai-add-key');
      if (addKey) {
        addKey.open = true;
        const providerSelect = addKey.querySelector('#ai-key-provider');
        if (providerSelect && [...providerSelect.options].some((opt) => opt.value === 'custom')) {
          providerSelect.value = 'custom';
          providerSelect.dispatchEvent(new Event('change', { bubbles: true }));
        }
        addKey.scrollIntoView({ block: 'nearest' });
        (addKey.querySelector('[name="address"]') || providerSelect)?.focus();
      }
    } else if (removeKey && window.confirm('Remove this API key? Roles using it may become unavailable.')) void send('/api/ai/key/remove', { provider: removeKey });
    else if (resetUse) void send('/api/ai/choices', { use: resetUse, choice: null });
    else if (setupRole) {
      const target = content.querySelector(`#ai-use-${setupRole}`);
      if (target && target.options.length > 1) {
        target.scrollIntoView({ block: 'nearest' });
        target.focus();
      } else {
        const addKey = content.querySelector('.ai-add-key');
        if (addKey) {
          addKey.open = true;
          addKey.scrollIntoView({ block: 'nearest' });
        }
      }
    }
  });
  content.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.target;
    const fields = Object.fromEntries(new FormData(form));
    if (form.dataset.price) return void send('/api/ai/budget', { prices: { [form.dataset.price]: [Number(fields.in), Number(fields.out)] } });
    const { provider, key, address, model, use } = fields;
    const keyInput = form.querySelector('[name=key]');
    if (keyInput) keyInput.value = '';
    const button = form.querySelector('[type=submit]');
    button.disabled = true;
    await send('/api/ai/key', provider === 'custom' ? { provider, address, model, use, ...(key ? { key } : {}) } : { provider, key });
    button.disabled = false;
  });
}
