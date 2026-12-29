/**
 * AI and learning in `counterphase serve`: which AI, how it is used, what is left, and what was learnt.
 *
 * A native dialog outside the app root, so that updates of the feed do not redraw it.
 */
import { feedActivity, writerPause } from '../../shared/modelActivity.js';
import { renderUsage } from '../../panel/aiUsage.js';
import { renderGrokUsage } from './grokUsage.js';
import {
  AGENT_SORTING_HELP,
  AGENT_SORTING_TITLE,
  formatCallsSavedSentence,
  formatDailyUsageLine,
  formatTokenUsage,
  parseUsageLevelKey,
  usageLevelFromStatus,
  usageLevelKey,
  usageLevelOptions,
} from '../../shared/agentFirst.js';
import { reviewLimitOptions, staysLocal } from '../../shared/modelChoices.js';
import { escapeHtml } from '../../shared/html.js';
import { renderSubscriptionPauseControl } from '../../shared/subscriptionPauseControl.js';
import { pauseTime } from '../algorithm/suggestions.js';
import { bindChoices, renderChoices, renderKeys } from './aiChoices.js';

const MODES = [
  ['background', 'In the background', 'Processes new items throughout the day within your automatic limit. It can also read items when you open them.'],
  ['open', 'Only when I open something', 'Nothing runs in the background. Your AI reads an item when you open it.'],
  ['off', 'Paused', 'Your AI does nothing until you choose something else. What it already made stays.'],
];

/** Shared cloud notice for setup and Settings. People choose their models; Counterphase does not vet providers. */
export const CLOUD_WARNING = 'Counterphase sends shared content to your cloud provider and excludes items you mark private. If you also connect your mailbox directly to your agent, it may still read those emails through that connection. Check your provider’s policy on training and data retention.';

const WHERE = {
  local: 'The model runs on this computer or at a private-network address you chose.',
  plan: 'This uses your subscription allowance. ' + CLOUD_WARNING,
  key: 'You pay for each answer. ' + CLOUD_WARNING,
};

/** @param {{ status: any, learnt: { id: string, name: string, type: string, text: string }[], failed: number, choices?: any, x?: any }} data
 *   `choices` is missing when the server did not send it */
export function renderAiSettings({ status, learnt, failed, choices, x }) {
  const roles = choices?.rolesStatus || status.roles;
  const pause = writerPause(roles);
  const activity = feedActivity(status, roles);
  const grokUsage = renderGrokUsage(x);
  const kind = status.usage?.ais.find(({ label }) => label === status.label)?.kind;
  const hasSubscription = status.usage?.ais.some(({ kind }) => kind === 'plan')
    || [choices?.main, choices?.backup, ...Object.values(choices?.for || {})].some((choice) => choice?.type === 'cli');
  const canRun = !['none', 'unsupported'].includes(status.state);
  const hasLevel = status.usageLevel !== undefined || choices?.usageLevel !== undefined || status.agentSortingBudget !== undefined;
  const currentLevel = hasLevel ? usageLevelFromStatus(status.usageLevel ? status : choices?.usageLevel ? choices : status) : null;
  const savedLevel = status.usageLevel || choices?.usageLevel;
  if (currentLevel && (savedLevel?.limit === null || Number.isInteger(savedLevel?.limit))) currentLevel.limit = savedLevel.limit;
  const configured = choices ? [choices.main, ...Object.values(choices.for || {})].filter(Boolean) : [];
  const usesPaid = configured.some(choice => choice.provider === 'jev' || choice.type === 'api' && !staysLocal(choice, choices?.options || []))
    || (!configured.length && status.usage?.ais.some(model => model.kind === 'key'));
  const levelOptions = currentLevel ? usageLevelOptions(currentLevel, usesPaid ? 'high' : 'unlimited') : [];
  const levelKey = currentLevel ? usageLevelKey(currentLevel) : '';
  const chosenReview = status.experienceLimitChosen ?? choices?.experienceLimitChosen;
  const reviewChoices = reviewLimitOptions(choices?.reviewLimits, chosenReview === false ? null : status.experienceLimit ?? choices?.experienceLimit);
  const daily = choices?.daily;
  const reportedToday = daily?.reported || status.usage?.today;
  const dailySummary = hasLevel && (daily || status.agentSortingUsed !== undefined)
    ? formatDailyUsageLine({
      used: daily?.used ?? status.agentSortingUsed ?? 0,
      limit: daily && 'limit' in daily ? daily.limit : currentLevel?.limit,
      direct: daily?.direct ?? status.directUsedToday ?? 0,

    })
    : '';
  const tokenUsage = formatTokenUsage({
    reportedTokens: reportedToday?.totalTokens,
    reportedCalls: reportedToday?.reported,
    unreported: reportedToday?.unreported,
  });
  const savedToday = status.agentSortingSaved ?? status.usage?.saved?.today ?? 0;
  const savedLine = formatCallsSavedSentence(savedToday);
  const canRetry = status.reason !== 'usage_pause' && canRun && status.mode !== 'off' && (failed > 0 || ['attention', 'paused'].includes(status.state));
  const activeRoles = choices ? [choices.for?.sorting || choices.main, choices.main, choices.for?.ask || choices.main].filter(Boolean) : [];
  const anyLocalRole = choices ? activeRoles.some((choice) => staysLocal(choice, choices.options || [])) : kind === 'local';
  const anyCloudRole = choices ? activeRoles.some((choice) => !staysLocal(choice, choices.options || [])) : Boolean(kind && kind !== 'local');
  const localityBadge = anyLocalRole && !anyCloudRole
    ? '<span class="ai-loc-badge is-local">100% local</span>'
    : anyLocalRole && anyCloudRole
      ? '<span class="ai-loc-badge is-local">Hybrid · Local + Cloud</span>'
      : anyCloudRole
        ? '<span class="ai-loc-badge is-cloud">Cloud</span>'
        : '';
  const activeMode = MODES.find(([mode]) => mode === status.mode) || MODES[0];
  const statusText = activity || (choices?.for?.sorting?.type === 'decision' && status.state === 'ready'
    ? 'Sorting ranks incoming items. Intelligence writes the Brief and summaries.'
    : status.message);
  const statusDotClass = status.state === 'attention' ? 'is-problem' : status.mode === 'off' || status.state === 'paused' || status.state === 'none' ? 'is-idle' : 'is-ready';
  const privacySummary = anyLocalRole && !anyCloudRole
    ? '<strong>Local only:</strong> Every AI role runs on this computer or your private network. Nothing is sent to the cloud.'
    : anyLocalRole && anyCloudRole
      ? `<strong>Hybrid privacy:</strong> Local roles stay on your network. Cloud roles receive shared content only and exclude items you mark private.`
      : `${WHERE[kind] ? `${WHERE[kind]} ` : ''}Models can use mail and events from accounts you share. Counterphase includes notes when you ask about them.`;
  return `
    <section class="ai-section ai-status-section" aria-label="AI">
      ${!choices?.rolesStatus && status.roles?.intelligence?.reason === 'codex_tool_blocked' ? `<div class="ai-row"><span>Codex tried to use a disabled tool. The tool stays blocked when you retry.</span><button type="button" class="pill-btn compact" id="brief-tool-retry">Resume Intelligence</button></div>` : ''}
      <div class="ai-status-strip">
        <div class="ai-status-main">
          <span class="ai-status-dot ${statusDotClass}" aria-hidden="true"></span>
          <p class="${status.state === 'attention' ? 'ai-problem' : 'ai-status-text'}" role="status">${escapeHtml(statusText)}</p>
        </div>
        ${localityBadge ? `<div class="ai-status-meta">${localityBadge}</div>` : ''}
      </div>
      ${pause ? '<p class="ai-dim">' + escapeHtml(pause) + '</p>' : ''}
      ${
        canRetry
          ? `<div class="ai-row">
               <span class="ai-dim">${failed ? `${failed} ${failed === 1 ? 'item has' : 'items have'} no usable answer.` : ''}</span>
               <button type="button" class="pill-btn compact" id="ai-retry">Try again now</button>
             </div>`
          : ''
      }
    </section>
    ${choices ? renderChoices(choices) : ''}
    ${
      canRun || hasSubscription
        ? `<section class="ai-section" aria-label="When it works">
             <h3 class="ai-sec-title">Activity &amp; limits</h3>
             <div class="ai-group-card">
               ${canRun ? `
               <div class="ai-group-item">
                 <fieldset class="ai-modes ai-mode-seg"><legend>When it works</legend>
                   <div class="ai-mode-seg-row">
                     ${MODES.map(([mode, label]) => `<label class="ai-mode-pill"><input type="radio" name="ai-mode" id="ai-mode-${mode}" value="${mode}" ${status.mode === mode ? 'checked' : ''} /><span>${label}</span></label>`).join('')}
                   </div>
                 </fieldset>
                 <p class="ai-dim">${escapeHtml(activeMode[2])}</p>
               </div>` : ''}
               ${canRun && levelOptions.length ? `
               <div class="ai-group-item" id="ai-part-daily">
                 <div class="ai-row ai-pick">
                   <label for="ai-sorting-budget">${escapeHtml(AGENT_SORTING_TITLE)}</label>
                   <select id="ai-sorting-budget"${dailySummary ? ' aria-describedby="ai-daily-summary"' : ''}>${levelOptions.map(({ value, label }) => `<option value="${escapeHtml(value)}" ${value === levelKey ? 'selected' : ''}>${escapeHtml(label)}</option>`).join('')}</select>
                 </div>
                 ${dailySummary ? `<p class="ai-dim" id="ai-daily-summary">${escapeHtml(dailySummary)}</p>` : ''}
                 <p class="ai-dim">${escapeHtml(AGENT_SORTING_HELP(status.subscriptionPausePercent ?? choices?.subscriptionPausePercent))}</p>
                 ${savedLine ? `<p class="ai-dim" id="ai-sorting-saved">${escapeHtml(savedLine)}</p>` : ''}
               </div>` : savedLine && canRun ? `<div class="ai-group-item"><p class="ai-dim" id="ai-sorting-saved">${escapeHtml(savedLine)}</p></div>` : ''}
               ${canRun && reviewChoices ? `
               <div class="ai-group-item">
                 <div class="ai-row ai-pick">
                   <label for="ai-experience-limit">Intelligence priority review<span class="ai-dim" id="ai-review-note">With different models, Intelligence can review priority items after Sorting. Each review counts as an automatic request.</span></label>
                   <select id="ai-experience-limit" aria-describedby="ai-review-note">${reviewChoices}</select>
                 </div>
               </div>` : ''}
               ${hasSubscription ? `
               <div class="ai-group-item" id="ai-part-pause">
                 ${renderSubscriptionPauseControl({ id: 'ai-subscription-pause', percent: status.subscriptionPausePercent ?? choices?.subscriptionPausePercent })}
               </div>` : ''}
               <div class="ai-group-item" aria-label="Feed excerpts">
                 <label class="ai-switch-row"><input type="checkbox" class="switch" role="switch" id="ai-longer-story-evidence" aria-describedby="ai-longer-story-note" ${status.longerStoryEvidence ? 'checked' : ''} /> <span>Use longer articles to select Feed excerpts</span></label>
                 <p class="ai-dim" id="ai-longer-story-note">In Background mode, the Sorting provider can receive up to 6,000 characters per public article supplied by its publisher, including the first 2,500 normally available. Request limits may leave less room, so excerpts cover only selected passages. Longer requests can cost more or use more of your subscription. Your automatic limits still apply.</p>
               </div>
             </div>
           </section>`
        : `<section class="ai-section" aria-label="Feed excerpts">
             <div class="ai-group-card">
               <div class="ai-group-item">
                 <label class="ai-switch-row"><input type="checkbox" class="switch" role="switch" id="ai-longer-story-evidence" aria-describedby="ai-longer-story-note" ${status.longerStoryEvidence ? 'checked' : ''} /> <span>Use longer articles to select Feed excerpts</span></label>
                 <p class="ai-dim" id="ai-longer-story-note">In Background mode, the Sorting provider can receive up to 6,000 characters per public article supplied by its publisher, including the first 2,500 normally available. Request limits may leave less room, so excerpts cover only selected passages. Longer requests can cost more or use more of your subscription. Your automatic limits still apply.</p>
               </div>
             </div>
           </section>`
    }
    ${status.usage?.ais.length || tokenUsage || grokUsage ? `<section class="ai-section" id="ai-part-usage" aria-label="Usage and limits"><h3 class="ai-sec-title">Usage and limits</h3><div class="ai-group-card"><div class="ai-group-item">${status.usage?.ais.length ? renderUsage(status.usage) : ''}${tokenUsage ? `<details><summary>Token counts today</summary><p class="ai-dim">${escapeHtml(tokenUsage)}</p></details>` : ''}${grokUsage ? `<h4>Grok usage</h4>${grokUsage}` : ''}</div></div></section>` : ''}
    ${choices ? renderKeys(choices) : ''}
    <section class="ai-section" id="ai-part-learning" aria-label="What Counterphase has learnt">
      <div class="ai-sec-head">
        <h3 class="ai-sec-title">What Counterphase has learnt</h3>
        ${learnt.length ? `<span class="ai-dim">${learnt.length} ${learnt.length === 1 ? 'source or topic active' : 'sources and topics active'}</span>` : ''}
      </div>
      <div class="ai-group-card">
        <div class="ai-group-item">
          <p class="ai-dim">Counterphase learns from your activity in Feed. Your topics and rules take priority. Counterphase keeps private items out of cloud learning requests. If your agent uses a cloud model, the learning details it uses are sent to the cloud.</p>
          <div class="ai-row">
            ${
              status.learningOff
                ? '<span id="ai-learning-off-state">Learning is off. Nothing is recorded and past learning isn’t used to rank items.</span><button type="button" class="pill-btn compact" id="ai-learning-on">Turn learning on</button>'
                : status.learningPause
                  ? `<span id="ai-learning-paused">Learning is paused${status.learningPause.until ? ` until ${escapeHtml(pauseTime(status.learningPause.until))}` : ''}. Counterphase keeps what it already learnt.</span><button type="button" class="pill-btn compact" id="ai-learning-resume">Resume learning</button>`
                  : `<label>Pause learning
                       <select id="ai-learning-pause"><option value="" selected>No</option><option value="1">For a day</option><option value="7">For a week</option><option value="30">For 30 days</option><option value="until">Until I turn it on</option></select>
                     </label><button type="button" class="pill-btn compact" id="ai-learning-off">Turn learning off</button>`
            }
          </div>
          <div class="ai-row">
            <span class="ai-dim">${learnt.length ? `${learnt.length} ${learnt.length === 1 ? 'source or topic counts' : 'sources and topics count'} in your order now.` : 'Nothing yet. It takes at least three items from a source or topic.'}</span>
            <span class="ai-btn-group">
              <button type="button" class="pill-btn compact" id="ai-learnt">See what it learnt</button>
              ${learnt.length ? '<button type="button" class="pill-btn compact" id="ai-forget">Forget all of this</button>' : ''}
            </span>
          </div>
        </div>
      </div>
      ${canRun ? `<p class="ai-privacy-bar${anyLocalRole && !anyCloudRole ? ' is-all-local' : ''}">${privacySummary}</p>` : ''}
    </section>
  `;
}

/**
 * @param {{ call: (path: string, payload?: unknown) => Promise<any>, onChange: () => void, part?: 'choices' | 'setup-keys' | 'keys' | 'usage' | 'learning' | 'daily' | 'pause', openLearnt?: () => void, x?: any }} options   `part` is shown first, and `openLearnt` goes to the page with every line
 */
export async function openAiSettings({ call, onChange, part, openLearnt, x }) {
  if (document.querySelector('.ai-dialog')) return;
  const isSetup = part === 'setup-keys';
  const dialog = document.createElement('dialog');
  dialog.className = 'ai-dialog';
  dialog.setAttribute('aria-labelledby', 'ai-dialog-title');
  dialog.innerHTML = `
    <div class="ai-dialog-inner">
      <div class="ai-dialog-head"><h2 id="ai-dialog-title">${isSetup ? 'Connect a model with an API key' : 'AI and learning'}</h2><button type="button" class="text-btn" id="ai-close">Close</button></div>
      <div id="ai-content" class="ai-section"><p class="ai-dim">Loading…</p></div>
    </div>`;
  const content = dialog.querySelector('#ai-content');
  // The page's single-key shortcuts must not act on the feed behind the dialog.
  dialog.addEventListener('keydown', (event) => event.stopPropagation());
  dialog.addEventListener('close', () => dialog.remove());

  let shown = { x };
  function draw() {
    content.innerHTML = isSetup
      ? shown.choices ? `<p class="ai-dim">After saving your key, return to setup to choose which roles use this provider.</p>${renderKeys(shown.choices)}` : '<p class="ai-problem">Couldn’t check API key storage.</p>'
      : renderAiSettings(shown);
    if (isSetup) {
      const addKey = content.querySelector('.ai-add-key');
      if (addKey) addKey.open = true;
    }
  }

  /** Routes about choices answer with the choices, all others with the state. A problem leaves what is there as it was. */
  async function load(path, payload) {
    const focused = document.activeElement?.id;
    const { scrollTop } = dialog;
    let isDone = true;
    try {
      const answer = await call(path, payload);
      if (answer.status?.roles && shown.choices) {
        shown.choices = { ...shown.choices, rolesStatus: answer.status.roles };
      }
      if (answer.options) {
        shown = { ...shown, choices: answer };
      } else {
        shown = { ...shown, ...answer };
        if (shown.choices && answer.status?.usageLevel) {
          shown = { ...shown, choices: { ...shown.choices, usageLevel: answer.status.usageLevel,
            ...(shown.choices.daily ? { daily: { ...shown.choices.daily, limit: answer.status.usageLevel.limit } } : {}),
          } };
        }
      }
      if (answer.options && payload !== undefined) shown = { ...shown, ...(await call('/api/ai/status')) };
      draw();
      dialog.scrollTop = scrollTop;
      if (payload !== undefined) onChange();
    } catch (err) {
      isDone = false;
      content.querySelector('.ai-request-problem')?.remove();
      content.insertAdjacentHTML('afterbegin', `<p class="ai-problem ai-request-problem" role="alert">${escapeHtml(err.message)}</p>`);
      content.querySelector('.ai-request-problem').scrollIntoView({ block: 'nearest' });
    }
    if (focused) (document.getElementById(focused) || dialog.querySelector('#ai-close')).focus({ preventScroll: true });
    return isDone;
  }
  bindChoices(content, { get: () => shown.choices, send: load });

  dialog.addEventListener('click', (event) => {
    if (event.target === dialog || event.target.id === 'ai-close') dialog.close();
    else if (event.target.id === 'ai-check-models') void load('/api/ai/choices');
    else if (event.target.id === 'brief-tool-retry') void load('/api/ai/retry', { scope: 'brief-tool' });
    else if (event.target.id === 'ai-retry') void load('/api/ai/retry', {});
    else if (event.target.id === 'ai-learning-resume') void load('/api/ai/learning/resume', {});
    else if (event.target.id === 'ai-learning-off') void load('/api/ai/learning/off', { off: true });
    else if (event.target.id === 'ai-learning-on') void load('/api/ai/learning/off', { off: false });
    else if (event.target.id === 'ai-learnt') {
      dialog.close();
      openLearnt?.();
    }
    else if (event.target.id === 'ai-forget' && window.confirm('Reset learning? This clears what Counterphase has learnt from your activity and cannot be undone.')) {
      void load('/api/ai/learning/reset', {});
    }
  });
  dialog.addEventListener('change', (event) => {
    if (event.target.name === 'ai-mode') void load('/api/ai/settings', { mode: event.target.value });
    else if (event.target.id === 'ai-subscription-pause') {
      void load('/api/ai/settings', { subscriptionPausePercent: Number(event.target.value) });
    } else if (event.target.id === 'ai-learning-pause' && event.target.value) {
      const days = Number(event.target.value);
      void load('/api/ai/learning/pause', { until: days ? Date.now() + days * 86_400_000 : null });
    } else if (event.target.id === 'ai-experience-limit') void load('/api/ai/settings', { experienceLimit: event.target.value === 'usage' ? null : Number(event.target.value) });
    else if (event.target.id === 'ai-longer-story-evidence') {
      const control = event.target;
      control.disabled = true;
      void load('/api/ai/settings', { longerStoryEvidence: control.checked }).then((saved) => {
        if (!saved) {
          control.checked = shown.status.longerStoryEvidence === true;
          control.disabled = false;
        }
      });
    }
    else if (event.target.id === 'ai-sorting-budget') void load('/api/ai/settings', { usageLevel: parseUsageLevelKey(event.target.value) });
  });
  document.body.append(dialog);
  dialog.showModal();
  // Usage and limits can take a moment to ask. The rest is there at once.
  const [status, choices] = await Promise.allSettled([call('/api/ai/status'), call('/api/ai/choices')]);
  shown = { x, choices: choices.status === 'fulfilled' ? choices.value : undefined };
  if (isSetup) {
    draw();
  } else if (status.status === 'fulfilled') {
    shown = { ...shown, ...status.value };
    draw();
  } else if (!await load('/api/ai/status')) return;
  if (part === 'daily') dialog.querySelector('#ai-sorting-budget')?.focus({ preventScroll: true });
  if (part === 'pause') dialog.querySelector('#ai-subscription-pause')?.focus({ preventScroll: true });
  if (part === 'keys') {
    const addKey = dialog.querySelector('.ai-add-key');
    if (addKey) addKey.open = true;
  }
  if (part) dialog.querySelector(`#ai-part-${part}`)?.scrollIntoView({ block: 'start' });
  const usage = await call('/api/ai/usage').catch(() => null);
  const place = dialog.querySelector('#ai-part-usage .use');
  if (!usage || !place) return;
  shown.status = { ...shown.status, usage };
  place.outerHTML = renderUsage(usage);
}
