import { escapeHtml } from '../../shared/html.js';
import { overallAmountOf } from '../../frame/view.js';
import { OVERALL_AMOUNTS, OVERALL_TITLE } from '../../state/viewSettings.js';
import { brandMarkSvg, iconSvg } from '../../shared/icons.js';
import { renderMic } from '../../shared/dictation/mic.js';
import { AGENT_SORTING_HELP, formatUsageLevel, usageLevelKey, usageLevelOptions } from '../../shared/agentFirst.js';
import { canRecommendModel, modelGroups, modelSetup, recommendedSorter, reviewLimitOptions, ROLE_COPY, sortingOptions, sameModelProvider, staysLocal } from '../../shared/modelChoices.js';
import { CLOUD_WARNING } from '../settings/aiSettings.js';
import { NEW_ACCOUNT_LINE } from '../../shared/accountQuestion.js';
import { SIGN_IN_NAMES } from '../settings/signInWith.js';
import {
  accountUseOf, agentDisplayName, agentSummaryLine, choiceName, connectedAccountRows, connectedMailAccounts, connectedSourceCount,
  endOf, FEED_PARTS, hasAnySetupSource, hasFeed, hasOnlyOwnMail, isUnmeteredChoice, modelLocation, needsAgentConsent, needsReviewChoice,
  planOf, plural, reasonOf, roleChoices, roleModel, sameChoice, setupLimits, setupOf,
  shownStep, sortsOnPlan, sourcesFromAgent, sourcesOf, sourcesOn, startersOf, stepsOf, subpageOf, suggestionsOf, workNeedsAgentConsent, WORK_ACCESS_NOTE,
} from './model.js';
import { availableReminderProviders, connectedReminderProviders } from './reminderProviders.js';
import { renderStartSubscriptionPause } from './subscriptionPause.js';
import { isPhone } from '../../shared/widths.js';
import { STEP_NAMES } from '../../shared/setupSteps.js';
import { INITIAL_MAIL_DAYS } from '../../shared/intake.js';
import { renderSwitchRow } from '../settings/accountForms.js';
import { RELEASE_STAGE } from '../../shared/updates.js';
import { xStatusMessage } from '../../shared/xStatus.js';
import { formatXCostPlan } from '../../shared/xCostPlan.js';

/** Screen 1 copy in one obvious place while Marc finalises the headline. */
export const WELCOME_COPY = Object.freeze({
  headline: 'Your personal hub for mail, news and media',
  subhead: 'Your agent brings together your mail, calendar, news, newsletters, podcasts, videos and social posts, and prepares a personal Brief three times a day.',
  /** Where mail and calendars can’t be added, they aren’t promised. */
  subheadWithoutAccounts: 'Your agent brings together your news, newsletters, podcasts, videos and social posts, and prepares a personal Brief three times a day.',
});

/** On a card that would need somewhere safe to keep a password or a key, where there is none. The notice says why. */
const NO_PASSWORD_PLACE = 'Can’t be added here: nowhere safe for a password.';
const NO_KEY_PLACE = 'Can’t be added here: nowhere safe for its key.';
const AGENT_READS = 'Let my agent read this account';

/** What can’t be added on this computer, what works, and why. Said up front, so that nobody has to try a card to find out. */
function renderNoStore(start) {
  if (!start.keepProblem) return '';
  const models = start.ai?.programProblem ? 'Ollama or LM Studio' : 'Claude Code, Codex, Ollama or LM Studio';
  return `<div class="start-card start-agent-missing start-no-store" role="note"><div><b>Mail, calendars and API keys can’t be added on this computer.</b>
    <span>Feeds, podcasts, videos, Bluesky, Mastodon and reading work. For a Brief, use ${models}.</span>
    <span>${escapeHtml(start.keepProblem)}</span></div></div>`;
}

/** Claude Code and Codex are not suggested where they cannot run. */
const findAModel = (ai) => (ai?.programProblem ? 'Open Ollama or LM Studio, then look again.' : 'Sign in to Claude Code or Codex, or open Ollama or LM Studio, then look again.');

const EXAMPLE_BRIEF = Object.freeze({
  label: 'A Brief · example',
  lead: 'The Starship booster was caught on the first try overnight. Ines needs the venue by noon, and your parcel arrives today.',
  rows: [
    { kind: 'Worth opening', text: 'Booster caught on first try', meta: '4 min' },
    { kind: 'Listen', text: 'How Dickens became a writer', meta: '1 h 20' },
    { kind: 'Waiting for you', text: 'Ines Okafor, venue for Thursday?', meta: '' },
  ],
});

/** The setup covers everything, until the person is through. */
export function renderStart(state) {
  const { start } = state;
  if (!start.isOpen) return '';
  if (!start.isReady) return frame({
    title: 'Welcome to Counterphase',
    body: `<p class="${start.problem ? 'start-problem' : 'start-dim'}" role="status">${escapeHtml(start.problem || (start.isConnecting ? 'Connecting…' : 'One moment…'))}</p>`,
    go: start.problem ? goButton('Try again', 'start-retry', start.isConnecting) : '',
  });
  if (start.way === 'one') return renderOneScreen(state);
  const steps = stepsOf(state);
  const at = Math.max(0, steps.indexOf(shownStep(start.step)));
  // Outlook has a page only when signing in with Microsoft is set up on this computer.
  const asked = subpageOf(start);
  const subpage = asked === 'mail-outlook' && !start.signIn?.microsoft ? '' : asked;
  return frame({
    ...(subpage ? SUBPAGES[subpage](state) : STEPS[steps[at]](state)), start, subpage,
    progress: start.way === 'steps' ? { at, steps } : undefined,
    hasBack: at > 0 || Boolean(subpage),
  });
}

/** The setup keeps the primary action in reach without crowding 1280×800 or 1440×900. */
function frame({ title, text = '', body, go = '', skip = '', note = '', start, progress, hasBack = false, subpage = '', customHead = false, inlineFoot = false }) {
  const says = start?.problem || note;
  const retry = start?.isLost ? '<button type="button" class="link start-retry" data-action="start-retry">Try again</button>' : '';
  const place = progress ? `<span class="sr-only" id="start-place">Step ${progress.at + 1} of ${progress.steps.length}, ${STEP_NAMES[progress.steps[progress.at]]}</span>` : '';
  const stepName = progress ? progress.steps[progress.at] : 'review';
  const stageMark = RELEASE_STAGE && stepName === 'welcome' && !subpage ? `<span class="start-stage-mark">${escapeHtml(RELEASE_STAGE)}</span>` : '';
  return `
    <main class="start" role="dialog" aria-modal="true" aria-labelledby="start-title" data-stage="${stepName}"${subpage ? ` data-page="${subpage}"` : ''}>
      <div class="start-page">
        <div class="start-top">
          <span class="start-brand">${brandMarkSvg(24)}<b>Counterphase</b>${stageMark}</span>
          ${progress ? `<ol class="start-path" aria-label="Setup steps">${progress.steps.map((step, index) =>
            `<li ${index === progress.at ? 'aria-current="step"' : index < progress.at ? 'class="is-past"' : ''}><span class="sr-only">${STEP_NAMES[step]}</span></li>`).join('')}</ol>` : '<span></span>'}
          <div class="start-top-actions">
            ${hasBack ? `<button type="button" class="link start-top-back" data-action="start-back" ${start?.isBusy ? 'disabled' : ''}>Back</button>` : ''}
            ${start?.isAgain ? '<button type="button" class="link" data-action="start-close">Close setup</button>' : ''}
          </div>
        </div>
        <div class="start-stage">
          ${stepName === 'sources' && ['', 'follow'].includes(subpage) ? renderAgentNote(start) : ''}
          ${customHead ? `${place}${body}` : `
          <header class="start-head">
            ${place}
            <h1 id="start-title" tabindex="-1"${place ? ' aria-describedby="start-place"' : ''}>${escapeHtml(title)}</h1>
            ${text ? `<p>${escapeHtml(text)}</p>` : ''}
          </header>
          ${start?.hasNewer ? '<p class="notice-line" role="status"><span>Your agent has a suggestion.</span><button type="button" class="link" data-action="start-take">Show it</button></p>' : ''}
          ${body}`}
          ${(inlineFoot || (stepName === 'sources' && subpage && !go && !skip)) && (go || skip || says) ? `<div class="start-inline-foot">
            ${go}${skip}<p id="start-note" class="${start?.problem ? 'start-problem' : 'start-dim'}" role="status">${escapeHtml(says)}</p>${retry}
          </div>` : ''}
        </div>
      </div>
      ${!inlineFoot && (go || skip) ? `
      <footer class="start-foot">
        ${progress ? `<div class="start-foot-column">
          ${go}
          <div class="start-foot-side">${skip}<p id="start-note" class="${start?.problem ? 'start-problem' : 'start-dim'}" role="status">${escapeHtml(says)}</p>${retry}</div>
        </div>` : `<div>
          <div class="start-foot-actions">${skip + go}</div>
          <div class="start-foot-notes">
            <p id="start-note" class="${start?.problem ? 'start-problem' : 'start-dim'}" role="status">${escapeHtml(says)}</p>${retry}
          </div>
        </div>`}
      </footer>` : ''}
    </main>`;
}

const goButton = (label, action, isOff = false, id = '') => `<button type="button" class="btn start-go" data-key="go" data-action="${action}"${id ? ` data-id="${escapeHtml(id)}"` : ''} ${isOff ? 'disabled' : ''} aria-describedby="start-note">${escapeHtml(label)}</button>`;
const skipButton = (label, action) => `<button type="button" class="link is-dim" data-key="skip" data-action="${action}">${label}</button>`;

/** Said only when an agent really put sources here, and then which. */
function renderAgentNote(start) {
  const titles = sourcesFromAgent(start).map(({ title }) => title);
  if (!titles.length) return '';
  const named = titles.length > 4 ? [...titles.slice(0, 3), `${titles.length - 3} more`] : titles;
  const list = named.length > 1 ? `${named.slice(0, -1).join(', ')} and ${named.at(-1)}` : named[0];
  return `<p class="start-agent-note"><b>Your agent suggested ${plural(titles.length, 'source')}:</b> ${escapeHtml(list)}.</p>`;
}

function renderExampleBrief() {
  return `<aside class="start-brief-example" aria-label="${escapeHtml(EXAMPLE_BRIEF.label)}">
    <p class="start-kicker">${escapeHtml(EXAMPLE_BRIEF.label)}</p>
    <div class="start-brief-lead"><span class="start-ai-badge">AI</span> ${escapeHtml(EXAMPLE_BRIEF.lead)}</div>
    <ul class="start-brief-mini" role="list">${EXAMPLE_BRIEF.rows.map(({ kind, text, meta }) =>
      `<li><span><b>${escapeHtml(kind)}</b> · ${escapeHtml(text)}</span>${meta ? `<span class="start-dim">${escapeHtml(meta)}</span>` : ''}</li>`).join('')}</ul>
  </aside>`;
}

function renderWelcomeAgentCard(start) {
  const { ai } = start;
  const isLooking = !ai && (start.isLookingForAi || !start.hasLookedForAi);
  const setup = setupOf(ai);
  const lookAgain = `<button type="button" class="btn" data-action="start-look-again" ${start.isLookingForAi ? 'disabled' : ''}>${start.isLookingForAi ? 'Looking…' : 'Look again'}</button>`;
  if (isLooking) {
    return {
      card: '<div class="start-card is-looking" role="status"><span class="start-spinner" aria-hidden="true"></span><div><b>Looking for models on this computer…</b></div></div>',
      setup,
      isLooking,
    };
  }
  if (!setup.chosen) {
    const unconfirmed = (ai?.options || []).filter((option) => !canRecommendModel(option));
    const addKey = ai?.keys?.available ? '<button type="button" class="btn" data-action="start-ai-settings">Add an API key</button>' : '';
    return {
      card: `<div class="start-card start-agent-missing" role="status"><div>
        <b>${unconfirmed.length ? 'No model is ready yet.' : 'No models found.'} ${findAModel(ai)}</b>
        ${unconfirmed.map(({ label }) => `<span>${escapeHtml(label)} is installed, but its sign-in could not be confirmed.</span>`).join('')}
        ${ai?.programProblem ? `<span>${escapeHtml(ai.programProblem)}</span>` : ''}
      </div><div class="start-agent-missing-actions">${lookAgain}${addKey}</div></div>`,
      setup,
      isLooking: false,
    };
  }
  const name = agentDisplayName(ai, setup.chosen);
  const line = agentSummaryLine(ai, setup);
  const usesCloud = ROLES.some(([role]) => isCloudChoice(roleModel(setup, role)));
  return {
    card: `<div class="start-agent-card">
      <span class="start-agent-ico" aria-hidden="true">✦</span>
      <span class="start-agent-copy"><b>Your agent: ${escapeHtml(name)}</b><span class="start-dim">${escapeHtml(line)}</span></span>
      <button type="button" class="btn start-change-btn" data-action="start-page" data-id="setup" aria-label="Change agent">Change</button>
    </div>${usesCloud ? renderWhatIsSent() : ''}`,
    setup,
    isLooking: false,
    name,
  };
}

function relativeAge(at) {
  if (!Number.isFinite(at) || at <= 0) return '';
  const mins = Math.max(0, Math.floor((Date.now() - at) / 60_000));
  if (mins < 60) return mins <= 1 ? 'now' : `${mins} m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} h`;
  const days = Math.floor(hours / 24);
  return `${days} d`;
}

/** What each network says now, for the cards of the one screen and the rows of the steps. */
function socialFacts(start, server) {
  const { x } = server || {};
  const xState = x?.enabled ? xStatusMessage(x, { socialOn: start.use.social }) : null;
  const xHandles = Array.isArray(x?.people) ? x.people : (Array.isArray(x?.handles) ? x.handles : []);
  const xTopics = Array.isArray(x?.topics) ? x.topics : [];
  const xFoundParts = [
    xHandles[0] ? `@${String(xHandles[0]).replace(/^@/, '')}` : '',
    xHandles.length > 1 ? `${xHandles.length} accounts` : '',
    xTopics.length ? plural(xTopics.length, 'topic') : '',
  ].filter(Boolean);
  const xDetail = !x?.enabled
    ? (start.keepProblem
      ? NO_KEY_PLACE
      : x?.estimate?.runsPerDay > 0
        ? formatXCostPlan(x.estimate, x.budget?.limitUsd)
        : 'People and topics. Needs your xAI key; you see the cost first.')
    : xState?.isError ? xState.text
    : (xState?.kind === 'running' || xState?.kind === 'pending')
      ? (xFoundParts.length ? `${xFoundParts.join(' · ')} · ${xState.text}` : xState.text)
    : xFoundParts.length ? xFoundParts.join(' · ')
    : xState?.text || 'Connected';
  const network = (id, name, emptyLine) => {
    const count = sourcesOf(start).filter(({ url, isOn, isPerson }) => isPerson && isOn && url.startsWith(`social:${id}:`)).length;
    return { id, name, detail: count ? `${plural(count, 'account')} chosen` : emptyLine, isConnected: Boolean(count) };
  };
  return [
    { id: 'x', name: 'X', detail: xDetail, isConnected: Boolean(x?.enabled), isError: Boolean(xState?.isError), status: xState?.kind || 'off', isOff: !x || Boolean(start.keepProblem) },
    network('bluesky', 'Bluesky', 'Sign in and bring in people you follow'),
    network('mastodon', 'Mastodon', 'Your handle, or any public account'),
  ];
}

function renderSocialCards(start, server) {
  return `<div class="start-social-grid" aria-label="Social networks">${socialFacts(start, server).map(({ id, name, detail, isConnected, isError, status, isOff }) => `
    <div class="start-soc-card${isOff && start.keepProblem && !isConnected ? ' is-off' : ''}" data-social="${id}"${status ? ` data-x-status="${escapeHtml(status)}"` : ''}>
      <div class="start-soc-copy"><b>${name}</b><span class="${isError ? 'start-problem' : 'start-dim'}"${id === 'x' ? ' role="status"' : ''}>${escapeHtml(detail)}</span></div>
      ${isOff ? '' : `<button type="button" class="btn${isConnected ? ' is-connected' : ''}" data-key="${id === 'x' ? 'x' : `people-${id}`}" data-action="${id === 'x' ? 'open-x' : 'open-people'}"${id === 'x' ? '' : ` data-id="${id}"`}>${isConnected ? 'Connected' : 'Connect'}</button>`}
    </div>`).join('')}
  </div>`;
}

/** A whole row that opens the next page in the same place. Where nothing can be opened it is only text. */
const renderChoiceRow = ({ name, detail = '', page = '', action = 'start-page', key = '', isOff = false, isError = false, more = '' }) => {
  const text = `<span class="start-row-text"><b>${escapeHtml(name)}</b>${detail ? `<span${isError ? ' class="start-problem"' : ''}>${escapeHtml(detail)}</span>` : ''}</span>`;
  return `<li${more}>${isOff ? `<div class="start-choice-row is-off">${text}</div>`
    : `<button type="button" class="start-choice-row" data-action="${action}"${page ? ` data-id="${page}"` : ''}${key ? ` data-key="${key}"` : ''}>${text}${iconSvg('forward', 16)}</button>`}</li>`;
};
const renderChoiceRows = (label, rows) => `<ul class="start-rows start-choices-list" aria-label="${escapeHtml(label)}">${rows.map(renderChoiceRow).join('')}</ul>`;
const linkButton = (label, action, id = '', key = '', isOff = false) => `<button type="button" class="link" data-action="${action}"${id ? ` data-id="${id}"` : ''}${key ? ` data-key="${key}"` : ''}${isOff ? ' disabled' : ''}>${label}</button>`;

/** What a reminder app says while it is not connected. */
const reminderDetail = (start, { id, note }) => (id === 'todoist' && start.keepProblem ? NO_KEY_PLACE : id === 'todoist' ? 'Reminders and tasks' : note);

/** The providers that work here, as rows. Outlook is one of them only where signing in with Microsoft is set up. */
function renderProviderList(state) {
  const { start } = state;
  const mail = providersFor(start).map(({ id, name, line }) => ({
    name, detail: start.keepProblem ? NO_PASSWORD_PLACE : line, page: `mail-${id}`, isOff: Boolean(start.keepProblem), more: ` data-mail-provider="${id}"`,
  }));
  const reminders = availableReminderProviders(state).filter(({ connected }) => !connected).map((provider) => ({
    name: provider.name, detail: reminderDetail(start, provider), page: `mail-${provider.id}`, isOff: provider.id === 'todoist' && Boolean(start.keepProblem), more: ` data-reminder-provider="${escapeHtml(provider.id)}"`,
  }));
  return {
    title: 'Connect mail and calendar',
    body: `${renderNoStore(start)}
      ${renderChoiceRows('Mail and calendar providers', [...mail, ...reminders])}
      ${start.keepProblem ? '' : '<p class="start-dim start-promise">No mail is sent without you. No mail is deleted for good. You choose what your agent reads.</p>'}`,
  };
}

/** What one sign-in brings now. Counts come later: while the first mail is fetched, it says how much of it. */
function accountLine({ parts }) {
  const all = Object.values(parts);
  const names = parts.mail && parts.calendar ? 'Mail and calendar' : parts.calendar ? 'Calendar' : 'Mail';
  const isFetching = all.some(({ state: at }) => at === 'checking' || at === 'new');
  const says = all.some(({ state: at }) => !['ok', 'checking', 'new'].includes(at)) ? 'check connection'
    : isFetching ? (parts.mail ? `fetching your last ${INITIAL_MAIL_DAYS} days` : 'connecting…') : 'connected';
  return `${names} · ${says}`;
}

function renderConnectedPage(state) {
  const { start, taskApps = {} } = state;
  const accounts = connectedAccountRows(start).map((row) => {
    const name = [row.label, row.address].filter(Boolean).join(' · ');
    const isWell = Object.values(row.parts).every(({ state: at }) => ['ok', 'checking', 'new'].includes(at));
    return `<li class="start-row" data-account><span class="start-ok" aria-hidden="true">${isWell ? iconSvg('check', 16) : ''}</span>
      <span class="start-row-text"><b>${escapeHtml(name)}</b><span role="status">${escapeHtml(accountLine(row))}</span></span>
      <button type="button" class="link" data-action="start-page" data-id="mail-accounts" aria-label="Edit ${escapeHtml(name)}">Edit</button></li>`;
  });
  const reminders = connectedReminderProviders(state).map(({ provider, summary }) => `<li class="start-row" data-reminder-provider="${escapeHtml(provider.id)}"><span class="start-ok" aria-hidden="true">${iconSvg('check', 16)}</span>
      <span class="start-row-text"><b>${escapeHtml(provider.name)}</b><span role="status">${escapeHtml(summary)}</span></span>
      <button type="button" class="link" data-action="${escapeHtml(provider.disconnectAction || 'open-task-apps-settings')}" data-id="${escapeHtml(provider.id)}" aria-label="Disconnect ${escapeHtml(provider.name)}" ${(provider.id === 'apple-reminders' ? taskApps.appleBusy : taskApps.busy) ? 'disabled' : ''}>Disconnect</button></li>`);
  return {
    title: 'Connected',
    body: `<ul class="start-rows start-connected" aria-label="Connected accounts">${[...accounts, ...reminders].join('')}</ul>
      ${start.accountSaid ? `<p class="start-dim" role="status">${escapeHtml(start.accountSaid)}</p>` : ''}`,
    go: goButton('Continue', 'start-page', false, 'follow'),
    skip: linkButton('Add another account', 'start-page', 'mail-add', 'another'),
    inlineFoot: true,
  };
}

/** The one permission each account has, as a switch. It is the answer that Settings shows as “Mark as private”, the other way round. */
const agentSwitch = (start) => renderSwitchRow({ id: 'start-account-agent', name: AGENT_READS, note: 'Off until you turn it on', isOn: start.accountAgent, attrs: 'data-action="start-account-agent"' });

function renderReminderPage(state, id) {
  const { start, taskApps = {} } = state;
  const provider = availableReminderProviders(state).find((one) => one.id === id);
  if (!provider) return renderProviderList(state);
  if (provider.connected) return renderConnectedPage(state);
  const busy = Boolean(taskApps.busy);
  const say = (text, isProblem) => (text ? `<p class="${isProblem ? 'start-problem' : 'start-dim'} start-rem-msg" role="${isProblem ? 'alert' : 'status'}">${escapeHtml(text)}</p>` : '');
  if (id === 'todoist') {
    if (start.keepProblem) return { title: 'Connect Todoist', body: `<p class="start-problem">${NO_KEY_PLACE}</p>` };
    return {
      title: 'Connect Todoist', text: provider.note,
      body: `<form id="start-todoist-connect" class="start-rem-form" data-reminder-provider="todoist" aria-labelledby="start-title">
        <label for="start-todoist-token">Todoist personal token</label>
        <span class="field"><input id="start-todoist-token" name="token" type="password" autocomplete="off" placeholder="Paste Todoist personal token" ${busy ? 'disabled' : ''} /></span>
        ${agentSwitch(start)}
        ${say(taskApps.testError, true)}${say(taskApps.connectError, true)}${say(taskApps.testStatus, false)}
        <div class="start-rem-form-actions">
          <button type="submit" class="btn start-go" ${busy ? 'disabled' : ''}>Connect</button>
          <button type="button" class="btn" data-action="start-todoist-test" ${busy ? 'disabled' : ''}>Test</button>
        </div>
      </form>`,
    };
  }
  const at = provider.state || 'not-asked';
  const isWaiting = Boolean(taskApps.appleBusy) || at === 'waiting';
  return {
    title: `Connect ${provider.name}`, text: provider.note,
    body: `<div data-reminder-provider="${escapeHtml(id)}" data-state="${escapeHtml(at)}">${at === 'restricted' ? '' : agentSwitch(start)}
      ${say(provider.error && provider.error !== provider.note ? provider.error : '', true)}</div>`,
    go: at === 'restricted' ? '' : goButton(isWaiting ? 'Waiting…' : at === 'denied' ? 'Try again' : 'Connect', 'start-apple-connect', isWaiting),
    inlineFoot: true,
  };
}

/** What the added sources bring. Nothing stands here until something does. */
function renderArrivingNow(state) {
  const { start, server } = state;
  const active = sourcesOn(start);
  const rows = [];

  for (const [id, name] of [['bluesky', 'Bluesky'], ['mastodon', 'Mastodon']]) {
    const people = active.filter(({ isPerson, url }) => isPerson && url.startsWith(`social:${id}:`));
    if (people.length) {
      rows.push(`<li class="start-arriving-row"><span><b>${name}</b> · ${escapeHtml(`${plural(people.length, 'account')} ready to follow`)}</span></li>`);
    }
  }
  if (server?.x?.enabled) {
    const xState = xStatusMessage(server.x, { socialOn: start.use.social });
    rows.push(`<li class="start-arriving-row"><span><b>X</b> · ${escapeHtml(xState?.text || 'Connected')}</span></li>`);
  }
  for (const source of active.filter(({ isPerson }) => !isPerson)) {
    const newest = start.newest[source.url];
    const first = Array.isArray(newest) ? newest[0] : null;
    const headline = newest === null ? 'Does not answer at the moment'
      : first?.title ? first.title
      : !(source.url in start.newest) ? 'Looking at what is new…' : 'Connected';
    const meta = first?.at ? relativeAge(first.at) : '';
    rows.push(`<li class="start-arriving-row">
      <span><b>${escapeHtml(source.title)}</b> · ${escapeHtml(headline)}</span>
      <span class="start-arriving-meta">${meta ? `<span class="start-dim">${escapeHtml(meta)}</span>` : ''}<button type="button" class="link start-arriving-remove" data-action="start-source" data-id="${escapeHtml(source.url)}" aria-label="Remove ${escapeHtml(source.title)}">×</button></span>
    </li>`);
  }
  if (start.followed?.length) {
    rows.push(`<li class="start-arriving-row"><span><b>Existing sources</b> · ${escapeHtml(`${plural(start.followed.length, 'source')} already followed`)}</span></li>`);
  }

  if (!rows.length) return '';
  const total = connectedSourceCount(state) - connectedMailAccounts(start).length - connectedReminderProviders(state).length;
  const label = `Arriving now · ${plural(total, 'source')}`;
  return `<section class="start-arriving" aria-label="${escapeHtml(label)}">
    <p class="start-kicker">${escapeHtml(label)}</p>
    <ul class="start-arriving-list" role="list">${rows.join('')}</ul>
  </section>`;
}

/** In the words of the switch that the person left off. */
const OWN_MAIL = 'Your agent doesn’t read your mail, so you find it under Mail and not in your Brief.';
const OPENS = { today: 'Open my Brief', mail: 'Open my Mail', feed: 'Open my Feed' };

/** The end of the setup, on the first screen once there is something and on the last page. */
function finishing(state, { isLast = false } = {}) {
  const { start, goals } = state;
  const canOpen = hasAnySetupSource(state);
  const busy = Boolean(start.isBusy || start.isImporting || start.isLookingUp || goals?.isBusy);
  const end = endOf(start);
  const hasNoAi = Boolean(start.withoutAi || (start.ai && !setupOf(start.ai).chosen));
  return {
    go: canOpen || isLast ? goButton(start.isBusy ? 'Opening…' : OPENS[end], 'start-open-feed', !canOpen || busy) : '',
    skip: canOpen || busy ? '' : skipButton('Skip for now', 'start-skip-sources'),
    note: !canOpen ? (isLast ? `Add at least one source${start.keepProblem ? ' or social account' : ', social account or mail account'} to continue.` : '')
      : end === 'mail' ? OWN_MAIL
      : [!hasNoAi ? `Your first Brief is prepared in the background${hasOnlyOwnMail(start) ? '.' : ''}`
        : end === 'today' ? 'The Brief shows what is new, without summaries. You can choose an AI in Settings.'
        : 'Your Brief shows what is new too, without summaries. You can choose an AI in Settings.',
      hasOnlyOwnMail(start) ? OWN_MAIL : ''].filter(Boolean).join(' '),
    inlineFoot: true,
  };
}

/** One line in the setup: the same choice as “How much Counterphase shows” in Settings. */
const renderAmountLine = (state) => (state.view ? `<div class="start-amount-line" role="group" aria-label="${OVERALL_TITLE}"><b>${OVERALL_TITLE}</b><span class="density-seg">${OVERALL_AMOUNTS
  .map(({ value, short, note }) => `<button type="button" data-key="amount-${value}" data-action="set-overall-amount" data-amount="${value}" aria-pressed="${overallAmountOf(state) === value}" title="${note}">${short}</button>`).join('')}</span></div>` : '');

const STEPS = {
  welcome({ start }) {
    const { card, setup, isLooking, name } = renderWelcomeAgentCard(start);
    const hasModel = Boolean(setup.chosen);
    const primary = hasModel
      ? goButton(`Continue with ${name}`, 'start-use-setup', isLooking || start.isLookingForAi || start.isBusy)
      : goButton('Continue without AI', 'start-skip-ai', isLooking || start.isLookingForAi || start.isBusy);
    // The app is here; a cloud model is not. Both are said, so that neither is read as the other.
    const here = /^Mac/.test(globalThis.navigator?.platform ?? '') ? 'Mac' : 'computer';
    const where = hasModel && isCloudChoice(setup.chosen) ? `The app runs on this ${here}. ${name} runs in the cloud.` : 'Runs on your own computer';
    const secondary = hasModel ? `<span class="start-dim">${escapeHtml(where)}</span>` : '';
    return {
      title: WELCOME_COPY.headline,
      customHead: true,
      body: `<div class="start-welcome-cols">
        <div class="start-welcome-main">
          <h1 id="start-title" tabindex="-1">${escapeHtml(WELCOME_COPY.headline)}</h1>
          <p class="start-welcome-sub">${escapeHtml(start.keepProblem ? WELCOME_COPY.subheadWithoutAccounts : WELCOME_COPY.subhead)}</p>
          ${renderNoStore(start)}
          ${start.hasNewer ? '<p class="notice-line" role="status"><span>Your agent has a suggestion.</span><button type="button" class="link" data-action="start-take">Show it</button></p>' : ''}
          ${card}
          <div class="start-welcome-foot">
            ${primary}
            ${secondary}
          </div>
          <p id="start-note" class="${start.problem ? 'start-problem' : 'start-dim'}" role="status">${escapeHtml(start.problem || '')}</p>
        </div>
        ${renderExampleBrief()}
      </div>`,
    };
  },
  /** One question. Nobody has to do both. */
  sources(state) {
    const { start } = state;
    const accounts = connectedAccountRows(start).map(({ label, address }) => address || label);
    const reminders = connectedReminderProviders(state).map(({ provider }) => provider.name);
    const added = [...accounts, ...reminders];
    const followed = connectedSourceCount(state) - connectedMailAccounts(start).length - reminders.length;
    const card = (page, name, line, isDone) => `<button type="button" class="start-choice${isDone ? ' has-some' : ''}" data-action="start-page" data-id="${page}"><b>${name}</b><span>${escapeHtml(line)}</span></button>`;
    const end = finishing(state);
    return {
      title: 'What would you like to add first?',
      text: 'One is enough to start. You can add the rest later.',
      body: `${renderNoStore(start)}
        <div class="start-two">
          ${card('mail', 'Mail and calendar', added.length ? added.join(', ') : 'Google, iCloud or another mail account', added.length)}
          ${card('follow', 'Things you follow', followed ? plural(followed, 'source') : 'Sites, podcasts, YouTube, social accounts', followed)}
        </div>
        ${end.go ? renderAgentConsent(start) : ''}`,
      ...end,
      skip: linkButton(start.isImporting ? 'Reading…' : 'Import from a reader', 'start-import', '', 'import', start.isImporting) + end.skip,
    };
  },
};

/** Pages inside a step. Back returns to the page they were opened from. */
const SUBPAGES = {
  setup({ start }) {
    const { ai } = start;
    const isLooking = !ai && (start.isLookingForAi || !start.hasLookedForAi);
    const setup = setupOf(ai);
    const lookAgain = `<button type="button" class="btn" data-action="start-look-again" ${start.isLookingForAi ? 'disabled' : ''}>${start.isLookingForAi ? 'Looking…' : 'Look again'}</button>`;
    const unconfirmed = (ai?.options || []).filter((option) => !canRecommendModel(option));
    const row = ([role, name]) => {
      const choice = roleModel(setup, role);
      const reason = reasonOf(ai, role, choice, setup);
      return `<li class="start-row start-role-row"><span class="start-row-text"><b>${name} · ${escapeHtml(choiceName(ai, choice))}</b>${reason ? `<span>${escapeHtml(reason)}</span>` : ''}
        ${role === 'sorting' && sortsOnPlan(setup) ? `<span class="start-allowance-line">Sorting uses your ${escapeHtml(planOf(setup.chosen))} plan too. A large Feed or inbox uses its allowance quickly. <button type="button" class="link" data-action="start-page" data-id="sorting">Set up a separate sorter</button></span>` : ''}</span>
        <button type="button" class="link start-change" data-action="start-page" data-id="${role}" aria-label="Change ${name}">Change</button></li>`;
    };
    const body = isLooking
      ? '<div class="start-card is-looking" role="status"><span class="start-spinner" aria-hidden="true"></span><div><b>Looking for models on this computer…</b></div></div>'
      : !setup.chosen ? `<div class="start-card" role="status"><div><b>${unconfirmed.length ? 'No model is ready yet.' : 'No models found.'} ${findAModel(ai)}</b>
          ${unconfirmed.map(({ label }) => `<span>${escapeHtml(label)} is installed, but its sign-in could not be confirmed.</span>`).join('')}
          ${ai?.programProblem ? `<span>${escapeHtml(ai.programProblem)}</span>` : ''}</div>${lookAgain}</div>`
      : `<ul class="start-rows">${ROLES.map(row).join('')}</ul>
        ${ROLES.some(([role]) => isCloudChoice(roleModel(setup, role))) ? renderWhatIsSent() : ''}`;
    return {
      title: 'Choose your agent',
      body,
      go: goButton('Use this set-up', 'start-use-setup', !setup.chosen || isLooking || start.isLookingForAi),
      skip: skipButton('Continue without AI', 'start-skip-ai'),
      note: 'Without a model, nothing is sorted and no Brief is written. You can choose one later in Settings.',
    };
  },
  sorting: (state) => renderRolePage(state, 'sorting', 'Sorting', 'Ranks everything that arrives. It runs all day, so choose something on this computer or at low cost.'),
  main: (state) => renderRolePage(state, 'main', 'Intelligence', 'Writes your Brief, summaries and suggested actions. It runs all day.'),
  ask: (state) => renderRolePage(state, 'ask', 'Assistant', 'Answers and acts only when you ask, so a larger model suits it.'),
  'sorting-more': (state) => renderRolePage(state, 'sorting', 'Other models for Sorting', 'Ranks everything that arrives. It runs all day, so choose something on this computer or at low cost.', true),
  'main-more': (state) => renderRolePage(state, 'main', 'Other models for Intelligence', 'Writes your Brief, summaries and suggested actions. It runs all day.', true),
  'ask-more': (state) => renderRolePage(state, 'ask', 'Other models for the Assistant', 'Answers and acts only when you ask, so a larger model suits it.', true),
  mail: (state) => (connectedMailAccounts(state.start).length || connectedReminderProviders(state).length ? renderConnectedPage(state) : renderProviderList(state)),
  'mail-add': renderProviderList,
  'mail-accounts': ({ start }) => ({
    title: 'Your accounts',
    body: `${renderConnectedAccounts(start)}
      <p class="start-dim start-why">${iconSvg('lock', 14)}<span>On: your agent sorts it and can mention it in your Brief.<br>Off: Counterphase won’t ask your agent to read it.</span></p>`,
    go: goButton('Done', 'start-page', false, 'mail'),
    inlineFoot: true,
  }),
  'mail-google': (state) => renderProvider(state, 'google'),
  'mail-outlook': (state) => renderProvider(state, 'outlook'),
  'mail-icloud': (state) => renderProvider(state, 'icloud'),
  'mail-other': (state) => renderProvider(state, 'other'),
  'mail-todoist': (state) => renderReminderPage(state, 'todoist'),
  'mail-apple-reminders': (state) => renderReminderPage(state, 'apple-reminders'),
  follow(state) {
    const { start, goals } = state;
    const statusLine = start.lookupProblem || start.importProblem || start.importSaid || goals?.problem || '';
    const statusIsError = Boolean(start.lookupProblem || start.importProblem || goals?.problem);
    const starters = startersOf(start);
    return {
      title: 'What do you follow?',
      body: `<form id="start-add" class="start-add-inline">
          <label for="start-add-text" class="sr-only">Add a site, podcast, YouTube channel or newsletter</label>
          <span class="field" data-no-ai="true"><input type="text" id="start-add-text" data-dictation-mode="raw" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="2000" placeholder="${isPhone() ? 'Add a site or podcast' : 'Add a site, podcast, YouTube channel or newsletter'}"${start.lookupProblem ? ' aria-invalid="true"' : ''} aria-describedby="start-add-problem" />${renderMic()}</span>
          <button type="submit" class="btn" ${start.isLookingUp ? 'disabled' : ''}>${start.isLookingUp ? 'Looking…' : 'Add'}</button>
        </form>
        <p id="start-add-problem" class="${statusIsError ? 'start-problem' : 'start-dim'} start-source-status" role="status">${escapeHtml(statusLine)}</p>
        ${starters.length ? `<div class="start-starters" role="group" aria-label="Starter sets">${starters.map(({ label, name, feeds, isOn }) =>
          `<button type="button" data-action="start-starter" data-id="${escapeHtml(label)}" data-key="starter-${escapeHtml(label)}" aria-pressed="${isOn}" title="${escapeHtml(feeds.map(({ title }) => title).join(', '))}">${iconSvg(isOn ? 'check' : 'plus', 13)}${escapeHtml(name)}</button>`).join('')}</div>` : ''}
        ${renderArrivingNow(state)}
        ${renderChoiceRows('More to follow', [
          { name: 'Bluesky, Mastodon or X', detail: 'Bring in people you follow', page: 'follow-social' },
          { name: start.isImporting ? 'Reading…' : 'Import from a reader', detail: 'An OPML file from Feedly, Inoreader, Reeder and others', action: 'start-import', key: 'import' },
        ])}
        ${renderAmountLine(state)}
        ${renderAgentConsent(start)}`,
      ...finishing(state, { isLast: true }),
    };
  },
  'follow-social': ({ start, server }) => ({
    title: 'Bluesky, Mastodon or X',
    body: renderChoiceRows('Social networks', socialFacts(start, server).toSorted((a, b) => Number(a.id === 'x') - Number(b.id === 'x')).map(({ id, name, detail, isError, isOff }) => ({
      name, detail, isError, isOff, page: `follow-${id}`, key: id === 'x' ? 'x' : `people-${id}`, more: ` data-social="${id}"`,
    }))),
  }),
  'follow-bluesky': () => ({ title: 'Bluesky', body: formSlot('bluesky') }),
  'follow-mastodon': () => ({ title: 'Mastodon', body: formSlot('mastodon') }),
  'follow-x': () => ({ title: 'X', body: formSlot('x') }),
  list({ start }) {
    const sources = sourcesOf(start);
    const own = sources.filter(({ isPerson }) => !isPerson);
    const shown = start.showsAllSources ? own : own.slice(0, SHOWN_SOURCES);
    const list = (some) => `<div class="start-sources">${some.map((source) => renderSource(source, start.newest[source.url])).join('')}</div>`;
    return {
      title: 'Your sources',
      body: `<div class="start-body"><div>
        ${own.length ? `<section aria-label="Your sources">${list(shown)}
          ${shown.length < own.length ? `<button type="button" class="link start-all" data-action="start-all-sources">Show all ${own.length}</button>` : ''}</section>` : ''}
        ${start.followed.length ? `<p class="start-dim">You follow ${plural(start.followed.length, 'source')} already. They stay. You take one out in Settings, under Sources.</p>` : ''}
      </div></div>`,
      go: goButton('Done', 'start-page', false, 'follow'),
    };
  },
};

/**
 * The accounts that give mail, and calendars where the provider has both. Each opens its own short page.
 */
const PROVIDERS = [
  { id: 'google', name: 'Google', line: 'Gmail and Google Calendar', text: 'Mail and calendar, from one Google account.' },
  { id: 'icloud', name: 'iCloud', line: 'Mail and calendars' },
  { id: 'other', name: 'Another mail account', line: 'Any provider, with IMAP', text: 'Use an app password. You create one on your mail service’s website.' },
];
const OUTLOOK = { id: 'outlook', name: 'Outlook', line: 'Outlook.com and Microsoft 365', text: 'Mail from Outlook.com or Microsoft 365.' };
const SIGNS_IN = { google: 'google', outlook: 'microsoft' };
const providersFor = (start) => (start.signIn?.microsoft ? [...PROVIDERS, OUTLOOK] : PROVIDERS);

/** What is connected already, each with its permission, on a page of its own. The calendar of an account is its own row. */
function renderConnectedAccounts(start) {
  const rows = connectedAccountRows(start).flatMap(({ label, address, parts }) => Object.entries(parts).map(([type, account]) => ({ ...account, type, name: `${address || label} · ${type === 'calendar' ? 'Calendar' : 'Mail'}` })));
  return `<ul class="start-rows start-connected" aria-label="Connected accounts">${rows.map(({ type, source, name, ai, aiAnswered }) => `<li class="start-row start-account-row">
    <span class="start-mark" aria-hidden="true">${iconSvg(type === 'calendar' ? 'calendar' : 'mail', 17)}</span>
    ${renderSwitchRow({ id: `start-shared-${source}`, name, note: AGENT_READS, isOn: Boolean(aiAnswered && ai === 'agent'), attrs: `data-action="start-account-shared" data-id="${escapeHtml(source)}"` })}</li>`).join('')}</ul>`;
}

/** Where a form of its own is filled in: an account, people from a network, or X. The page itself draws nothing in it. */
const formSlot = (kind, provider = '') => `<div class="start-account-form" data-kept data-key="form-${kind}${provider && `-${provider}`}" data-form="${kind}"${provider ? ` data-provider="${provider}"` : ''}></div>`;

function renderSignInProvider(start, id) {
  const provider = SIGNS_IN[id];
  const { name, text } = providersFor(start).find((one) => one.id === id);
  const parts = id === 'outlook' ? ['mail'] : ['mail', 'calendar'];
  const use = accountUseOf(start);
  const isOff = !parts.some((part) => use[part]);
  const progress = start.signingIn?.provider === provider ? start.signingIn : null;
  const isBusy = Boolean(progress && ['opening', 'waiting', 'connecting'].includes(progress.state));
  const calendarNote = id === 'outlook' && use.calendar ? '<p class="start-dim">Outlook calendars can’t be connected yet. Add one by its web address in Settings.</p>' : '';
  return {
    title: `Connect ${name}`, text,
    body: `${start.keepProblem ? `<p class="start-problem">${escapeHtml(start.keepProblem)} So no mail account or calendar can be added.</p>` : ''}
      <div class="start-switches">${parts.map((part) => renderSwitchRow({ id: `start-part-${part}`, name: part === 'mail' ? 'Mail' : 'Calendar', isOn: Boolean(use[part]), isOff: isBusy, attrs: `data-action="start-part" data-id="${part}" data-account-part` })).join('')}
      ${agentSwitch(start)}</div>
      <div class="start-provider-help"><p class="start-dim">You sign in on ${SIGN_IN_NAMES[provider]}’s own page, in a new tab. Counterphase never sees your password.</p>${calendarNote}
      ${progress?.state === 'failed' ? `<p class="start-problem" role="alert">${escapeHtml(progress.text)}</p>` : ''}
      ${progress?.state === 'waiting' && progress.url ? `<a class="link" data-open-browser href="${escapeHtml(progress.url)}" target="_blank" rel="noopener noreferrer">Open the sign-in page again</a>` : ''}</div>`,
    go: goButton(isBusy ? 'Waiting…' : `Sign in with ${SIGN_IN_NAMES[provider]}`, 'start-sign-in', isOff || isBusy || Boolean(start.keepProblem), provider),
    skip: isBusy ? skipButton('Stop', 'start-sign-in-stop') : id === 'google' ? skipButton('Use an app password instead', 'start-app-password') : '',
    note: progress && progress.state !== 'failed' ? progress.text : '',
    inlineFoot: true,
  };
}

/** The sign-in stands where the list was: the form with its checks and messages is the one Settings uses. */
function renderProvider({ start }, id) {
  if (SIGNS_IN[id] && start.signIn?.[SIGNS_IN[id]] && !start.withAppPassword) return renderSignInProvider(start, id);
  const { name, text } = PROVIDERS.find((one) => one.id === id);
  return {
    title: id === 'other' ? 'Connect another mail account' : `Connect ${name}`, text: id === 'other' ? text : '',
    body: start.keepProblem ? `<p class="start-problem">${escapeHtml(start.keepProblem)} So no mail account or calendar can be added.</p>` : formSlot('mail', id),
  };
}

const ROLES = [
  ['sorting', 'Sorting', 'Ranks everything that arrives, all day, so it is best on this computer or at low cost.'],
  ['main', 'Intelligence', 'Writes your Brief, summaries and suggested actions, all day.'],
  ['ask', 'Assistant', 'Answers and acts only when you ask.'],
];
const isCloudChoice = (choice) => Boolean(choice) && modelLocation(choice) === 'cloud';

function renderRolePage({ start }, role, title, text, isMore = false) {
  const { ai } = start;
  const groups = roleChoices(ai, role, isMore);
  const more = isMore ? [] : roleChoices(ai, role, true);
  const rows = groups.flatMap((group) => group.rows);
  const current = roleModel(setupOf(ai), role);
  const marked = (start.rolePick?.role === role && rows.find(({ id }) => id === start.rolePick.id)) || rows.find(({ choice, isOff }) => !isOff && sameChoice(choice, current));
  const lookAgain = `<button type="button" class="link" data-action="start-look-again" ${start.isLookingForAi ? 'disabled' : ''}>${start.isLookingForAi ? 'Looking…' : 'Look again'}</button>`;
  const tile = ({ id, name, line, isRecommended, isOff, needsKey }) => `<div class="start-pick-tile${needsKey ? ' has-more' : ''}">
    <button type="button" class="start-source start-pick" data-action="start-mark" data-id="${role}:${escapeHtml(id)}" aria-pressed="${marked?.id === id}" ${isOff ? 'disabled' : ''}>
      <i aria-hidden="true">${iconSvg('check', 12)}</i><b>${escapeHtml(name)}${isRecommended ? ' <small>Recommended</small>' : ''}</b><span>${escapeHtml(line)}</span></button>
    ${needsKey && ai?.keys?.available ? '<span class="start-pick-more"><button type="button" class="link" data-action="start-ai-settings">Add key</button><a class="link" href="https://console.typesafe.ai/" target="_blank" rel="noopener noreferrer">Get a key</a></span>' : ''}</div>`;
  const hasLocal = groups.concat(more).some(({ title: heading, rows: some }) => heading === 'On this computer' && some.some(({ id }) => id.startsWith('o')));
  const extra = isMore ? {} : {
    'On this computer': hasLocal ? '' : `<p class="start-dim start-group-more">Open Ollama or LM Studio and load a model, then look again. ${lookAgain}</p>`,
    'With an API key': ai?.keys?.available ? `<button type="button" class="start-more-row" data-action="start-ai-settings"><span><b>Add an API key</b><span>Use is charged separately from any subscription.</span></span>${iconSvg('forward', 16)}</button>`
      : ai?.keys?.reason ? '<p class="start-dim start-group-more">Keys can’t be stored safely here. Use a model without a key.</p>' : '',
  };
  const unconfirmed = isMore ? [] : (ai?.options || []).filter((option) => !canRecommendModel(option));
  const hidden = more.flatMap(({ rows: some }) => some).length;
  const order = isMore ? groups : [...groups, ...['On this computer', 'With an API key', 'Signed in on this computer'].filter((heading) => !groups.some(({ title: one }) => one === heading)).map((heading) => ({ title: heading, rows: [] }))];
  return {
    title, text,
    body: `${order.map(({ title: heading, rows: some }) => some.length || extra[heading] || (heading === 'Signed in on this computer' && unconfirmed.length) || (heading === 'On this computer' && hasLocal && !isMore) ? `<section class="start-group" aria-label="${heading}"><div class="start-group-head"><h2>${heading}</h2>${heading === 'On this computer' && hasLocal && !isMore ? lookAgain : ''}</div>
        ${some.length ? `<div class="start-sources">${some.map(tile).join('')}</div>` : ''}
        ${heading === 'Signed in on this computer' ? unconfirmed.map(({ label }) => `<p class="start-dim">${escapeHtml(label)} is installed, but its sign-in could not be confirmed.</p>`).join('') : ''}
        ${extra[heading] || ''}</section>` : '').join('')}
      ${hidden ? `<button type="button" class="start-more-row" data-action="start-page" data-id="${role}-more"><span><b>Other models</b><span>${plural(hidden, 'more model')}</span></span>${iconSvg('forward', 16)}</button>` : ''}
      ${isCloudChoice(marked?.choice) ? renderWhatIsSent() : ''}`,
    go: marked ? goButton(`Use ${marked.name.replace(' · ', ' ')}`, 'start-pick', false, `${role}:${marked.id}`) : '',
  };
}

const renderWhatIsSent = () => `<div class="start-where"><span class="start-dim">Shared items are sent to the cloud.</span>
  <details data-key="what-is-sent"><summary>What is sent</summary><p class="start-dim">${escapeHtml(CLOUD_WARNING)}</p></details>
  <p class="start-dim">Counterphase never sends anything from private accounts.</p></div>`;

const capital = (text) => String(text || '').charAt(0).toUpperCase() + String(text || '').slice(1);
function personWording(phrase, sourceText) {
  const value = String(phrase || '');
  if (!value) return '';
  if (typeof sourceText === 'string' && sourceText) {
    const idx = sourceText.toLowerCase().indexOf(value.toLowerCase());
    if (idx !== -1) return capital(sourceText.slice(idx, idx + value.length));
  }
  return capital(value);
}
const PEOPLE_GROUPS = { friends: 'Friends', family: 'Family', important: 'Important people' };
/** "More: History podcasts · British politics. Less: Celebrity news." from what was understood. */
export function goalLists(goal) {
  const named = [
    ...(goal?.topics || []).map(({ name, delta }) => [personWording(name, goal?.text), delta]),
    ...(goal?.sources || []).map(({ label, sourceKey, delta }) => [label || sourceKey, delta]),
    ...(goal?.people || []).map(({ group, personId, delta }) => [PEOPLE_GROUPS[group] || capital(group || personId), delta]),
  ];
  const list = (sign) => named.filter(([, delta]) => Math.sign(delta) === sign).map(([name]) => name);
  return [['More', list(1)], ['Less', list(-1)]].filter(([, names]) => names.length).map(([title, names]) => `${title}: ${names.join(' · ')}.`).join(' ');
}

/** Everything that an agent suggested, filled in (one-screen agent proposal flow). */
function renderOneScreen(state) {
  const { start } = state;
  const note = workNeedsAgentConsent(start) ? WORK_ACCESS_NOTE : hasFeed(start) ? plural(sourcesOn(start).length, 'source') : '';
  return frame({
    title: 'Choose your AI models', text: 'Review the suggested models and choose what to bring into Counterphase.', start,
    body: `
      ${renderNoStore(start)}
      ${renderAiChoice(start)}
      <section aria-labelledby="start-parts"><h2 id="start-parts">Choose what to bring into Counterphase</h2><p class="start-dim start-why">Select all categories or just the ones you want.</p>${renderParts(start)}</section>
      ${accountsOf(start).length && !start.keepProblem ? `<section aria-labelledby="start-accounts"><h2 id="start-accounts">Sign in</h2>${renderConnect(state)}</section>` : ''}
      ${hasFeed(start) ? renderInterests(start, state.server) : ''}
      ${renderAgentConsent(start)}`,
    go: goButton(start.isBusy ? 'Starting…' : start.ai?.chosen ? 'Start Counterphase' : 'Start without AI', start.ai?.chosen ? 'start-begin' : 'start-without-ai', start.isBusy || workNeedsAgentConsent(start)), skip: start.isBusy ? '' : skipButton('Go step by step', 'start-steps'), note,
  });
}

const PARTS = [
  ['mail', 'mail', 'Mail', 'Priority emails are elevated, the rest is minimised.'],
  ['calendar', 'calendar', 'Agenda', 'See your calendar and reminders.'],
  ['feed', 'feed', 'Feed', 'Follow your favourite sources in one place, with what interests you most shown first.'],
];
const FEED_NAMES = { articles: 'Articles', podcasts: 'Podcasts', video: 'Video', social: 'Social' };

function renderParts(start, parts = PARTS.map(([part]) => part), accountUse) {
  const card = ([part, icon, title, about]) => {
    const isBlocked = part !== 'feed' && Boolean(start.keepProblem);
    const isOn = part === 'feed' ? hasFeed(start) : !isBlocked && (accountUse || start.use)[part];
    return `
      <div class="start-part" data-key="part-${part}">
        <button type="button" data-action="start-part" data-id="${part}" role="switch" aria-checked="${Boolean(isOn)}"${accountUse ? ' data-account-part' : ''}${isBlocked ? ' disabled' : ''}>${iconSvg(icon, 17)}<b>${title}</b><span>${isBlocked ? NO_PASSWORD_PLACE : about}</span><span class="switch" aria-hidden="true"><i></i></span></button>
        ${part === 'feed' && isOn ? `<div class="start-topics" role="group" aria-label="In your Feed">${FEED_PARTS.map((one) => `<button type="button" data-action="start-part" data-key="${one}" data-id="${one}" aria-pressed="${start.use[one]}">${FEED_NAMES[one]}</button>`).join('')}</div>` : ''}
      </div>`;
  };
  return `<div class="start-parts">${PARTS.filter(([part]) => parts.includes(part)).map(card).join('')}</div>`;
}

const accountsOf = ({ use }) => ACCOUNTS.filter(({ part }) => use[part]);

function renderConnect(state) {
  const hasAccounts = accountsOf(state.start).some(({ part }) => state.start[part]?.accounts);
  return `
    <ul class="first-accounts start-accounts">${renderAccountSteps(accountsOf(state.start), state, true)}</ul>
    ${hasAccounts ? '<button type="button" class="btn start-another" data-key="another" data-action="connect-account">Add another account</button>' : ''}
    ${hasAccounts
    ? `<p class="start-dim start-why">${iconSvg('lock', 14)}<span>Used in your Brief: your agent sorts it and can mention it in your Brief.<br>Private: Counterphase won’t ask your agent to read it.</span></p>`
    : `<p class="start-dim start-why">${iconSvg('lock', 14)}<span>${NEW_ACCOUNT_LINE}</span></p>`}`;
}

const SHOWN_SOURCES = 8;

function renderInterests(start, server) {
  const sources = sourcesOf(start);
  const suggestions = suggestionsOf(start);
  const suggested = new Set(suggestions.map(({ url }) => url));
  const own = sources.filter(({ url, isPerson }) => !suggested.has(url) && !isPerson);
  const shown = start.showsAllSources ? own : own.slice(0, SHOWN_SOURCES);
  const list = (some) => `<div class="start-sources">${some.map((source) => renderSource(source, start.newest[source.url])).join('')}</div>`;
  return `
    <div class="start-body">
      <div>
        ${renderSocialCards(start, server)}
        ${own.length ? `<section aria-labelledby="start-sources"><h2 id="start-sources">Your sources</h2>${list(shown)}
          ${shown.length < own.length ? `<button type="button" class="link start-all" data-action="start-all-sources">Show all ${own.length}</button>` : ''}</section>` : ''}
        ${start.followed.length ? `<p class="start-dim">You follow ${plural(start.followed.length, 'source')} already. They stay. You take one out in Settings, under Sources.</p>` : ''}
      </div>
    </div>`;
}

const SOURCE_ICONS = new Map([['podcasts', 'podcast'], ['youtube', 'video'], ['social', 'social']]);

function renderSource({ url, title, topic, isOn, module }, newest) {
  const about = newest === null ? 'Does not answer at the moment' : newest?.[0]?.title || topic || 'Your choice';
  return `
    <button type="button" class="start-source" data-key="source:${escapeHtml(url)}" data-action="start-source" data-id="${escapeHtml(url)}" aria-pressed="${isOn}">
      <i aria-hidden="true">${iconSvg('check', 12)}</i><b>${escapeHtml(title)}</b><span>${escapeHtml(about)}</span>
      ${iconSvg(SOURCE_ICONS.get(module) || 'feed', 17)}
    </button>`;
}

function renderRole(role, current, options, recommendation) {
  const { label, note } = ROLE_COPY[role];
  const id = { sorting: 'start-sorting-ai', main: 'start-intelligence-ai', ask: 'start-assistant-ai' }[role];
  const known = options.some(({ choice }) => sameModelProvider(choice, current));
  const follows = role !== 'main' && !current && options.length > 0;
  const entries = modelGroups(options, (option, index) => {
    const selected = sameModelProvider(option.choice, current);
    const models = option.models || [];
    const modelLabel = (role === 'main' ? option.hostModel : undefined) || option.defaultModel;
    const baseLabel = modelLabel ? `${option.label} · ${modelLabel} (default)` : option.label;
    const extra = selected && current.model && current.model !== option.choice.model && !models.includes(current.model)
      ? [current.model] : [];
    const showDefault = role === 'main' || !models.length || (selected && current.model === 'default');
    const base = showDefault ? `<option value="${index}"${selected && ![...models, ...extra].includes(current.model) ? ' selected' : ''}>${escapeHtml(baseLabel)}</option>` : '';
    return base
      + [...models, ...extra].map((model, i) => {
        const recommended = sameModelProvider(option.choice, recommendation) && recommendation.model === model;
        return `<option value="${index}:${i}" data-model="${escapeHtml(model)}" ${selected && current.model === model ? 'selected' : ''}>${escapeHtml(option.label)} · ${escapeHtml(model)}${recommended ? ' (recommended)' : ''}</option>`;
      }).join('');
  });
  return `<section class="start-role">
    <h2><label for="${id}">${label}</label></h2>
    <p class="start-dim" id="${id}-help">${note}</p>
    <select id="${id}" data-action="start-role" data-role="${{ sorting: 'sortingAi', main: 'ai', ask: 'assistantAi' }[role]}" aria-describedby="${id}-help"${!options.length ? ' disabled' : ''}>
      ${role !== 'main' && options.length ? `<option value=""${follows ? ' selected' : ''}>Same as Intelligence</option>` : !current ? `<option value="" selected disabled>${options.length ? 'Choose a model' : 'No model available'}</option>` : ''}
      ${current && !known ? `<option value="unavailable" selected disabled>${escapeHtml(current.model && current.model !== 'default' ? current.model : current.cli || current.provider || 'Saved model')} · unavailable</option>` : ''}
      ${entries}
    </select>
  </section>`;
}

function renderAiChoice(start) {
  const { ai } = start;
  if (!ai && (start.isLookingForAi || !start.hasLookedForAi)) return '<p class="start-dim" role="status">Looking on this computer</p>';
  if (!ai) return `<p class="start-dim" role="status">Couldn’t check for AI on this computer.</p>
    <button type="button" class="btn" data-action="start-look-again">Check again</button>`;
  const { options, chosen, sortingChosen, assistantChosen } = ai;
  const main = options.find(({ choice }) => sameModelProvider(choice, chosen));
  const sorting = options.find(({ choice }) => sameModelProvider(choice, sortingChosen));
  const recommendation = recommendedSorter(options, sorting || main);
  const selected = chosen ? [sortingChosen || chosen, chosen, assistantChosen || chosen] : [];
  const usesCloud = selected.some((choice) => !staysLocal(choice, options));
  const { usageLevel: level, experienceLimit } = setupLimits(start);
  const canUseUnlimited = selected.every(isUnmeteredChoice);
  const optionsForLevel = usageLevelOptions(level, canUseUnlimited ? 'unlimited' : 'high').filter(({ value }) => value !== 'unlimited' || canUseUnlimited);

  const reviewChoices = reviewLimitOptions(ai.reviewLimits, experienceLimit);
  return `
    <div class="start-roles">
      ${renderRole('main', chosen, options)}
      <details class="start-details" data-key="role-options"${sortingChosen || assistantChosen ? ' open' : ''}>
        <summary>Choose a model for each job</summary>
        <p class="start-dim">A small local model can handle routine sorting while another model handles summaries and questions.</p>
        ${renderRole('sorting', sortingChosen, sortingOptions(ai), recommendation)}
        ${sortingChosen?.type === 'decision' ? `<p class="start-dim">${sortingChosen.provider === 'jev' ? 'Jev sends shared Feed and Mail content and Feed preferences to TypeSafe. Each item uses one paid request.' : 'GLiNER ranks shared Feed and Mail items on this computer.'} Intelligence handles summaries and other AI tasks.</p>` : ''}
        ${renderRole('ask', assistantChosen, options)}
      </details>
    </div>
    ${!options.length ? '<p class="start-dim" role="status">Counterphase found no models it can use. Connect a model below or continue without AI.</p>' : ''}
    ${modelSetup(start.keepProblem ? { ...ai, keys: { available: false, reason: NO_KEY_PLACE } } : ai, {
      refresh: '<button type="button" class="btn" data-action="start-look-again">Check again</button>',
      addKey: '<button type="button" class="link" data-action="start-ai-settings">Add an API key</button>',
    })}
    ${selected.length ? `<section class="start-allowance" aria-label="Automatic AI">
      ${sortingChosen && reviewChoices && (experienceLimit !== undefined || needsReviewChoice(start)) ? `<div><label for="start-experience-limit"><b>Intelligence priority review</b></label>
      <select id="start-experience-limit" data-action="start-experience-limit" aria-describedby="start-review-note">
        ${reviewChoices}
      </select>
      <p id="start-review-note" class="start-dim">Intelligence can review priority items after Sorting. Each review counts as an automatic request.</p></div>` : ''}
      <div><label for="start-automatic-limit"><b>Automatic requests</b></label>
      <select id="start-automatic-limit" data-action="start-automatic-limit" aria-describedby="start-allowance-note">
        ${optionsForLevel.map(({ value, label }) => `<option value="${escapeHtml(value)}"${value === usageLevelKey(level) ? ' selected' : ''}>${escapeHtml(level.preset === 'custom' && value === usageLevelKey(level) ? formatUsageLevel(level) : label)}</option>`).join('')}
      </select>
      <p id="start-allowance-note" class="start-dim">${AGENT_SORTING_HELP(start.subscriptionPausePercent ?? ai.subscriptionPausePercent)} API keys may be charged for use.</p></div>
    </section>` : ''}
    ${renderStartSubscriptionPause(start, main, sorting)}
    ${usesCloud ? `<aside class="start-cloud-warning" aria-labelledby="cloud-heading">
      <h2 id="cloud-heading">${iconSvg('shield', 18)}What your cloud provider receives</h2>
      <p>${escapeHtml(CLOUD_WARNING)}</p>
    </aside>` : selected.length ? '<p class="start-dim">Selected models process AI requests on this computer or your private network.</p>' : ''}`;
}

function renderAgentConsent(start) {
  if (!needsAgentConsent(start)) return '';
  const { openedBy, agentConsent } = start;
  return `<label class="start-consent-row">
    <input type="checkbox" id="start-agent-consent" data-action="start-agent-consent"${agentConsent ? ' checked' : ''} />
    <span>Allow ${escapeHtml(openedBy.name)} to access shared items and use the Counterphase page. You can remove access in Settings → Privacy & agents → Connected agents.</span>
  </label>`;
}

const ACCOUNTS = [
  { part: 'mail', icon: 'mail', title: 'Your mail', connect: 'Connect your mail', action: 'connect-mail', why: 'Then the Brief can say who is waiting for an answer.', count: 'message' },
  { part: 'calendar', icon: 'calendar', title: 'Your calendar', connect: 'Connect a calendar', action: 'connect-calendar', why: 'Then the Brief knows what your day looks like.', count: 'event' },
];

const BOTH = { part: 'mail', icon: 'mail', title: 'Your mail and calendar', connect: 'Connect an account', action: 'connect-account', why: 'Then the Brief knows who is waiting for an answer and what your day looks like.', count: 'message' };
function renderAccountSteps(wanted, state, isQuiet = false) {
  const isNew = ({ part }) => !(state.start[part]?.accounts) && (state.start.isOpen || state.start[part]);
  return (wanted.length === 2 && wanted.every(isNew) ? [BOTH] : wanted).map((one) => renderAccountStep(isQuiet ? { ...one, why: '' } : one, state)).join('');
}

function renderAccountStep({ part, icon, title, connect, action, why, count }, { start, items }) {
  const at = start[part] || (start.isOpen ? { accounts: 0 } : null);
  if (!at) return '';
  const number = items.filter(({ kind }) => kind === (part === 'mail' ? 'mail' : 'event')).length;
  const says = !at.accounts ? why : at.needAttention ? 'Something needs your attention.' : `Connected, with ${plural(number, count)}.`;
  const accounts = at.list || [];
  const privacy = accounts.map(({ source, label, ai, aiAnswered, state }) => source ? `<div class="start-account-privacy">
    <label for="start-privacy-${escapeHtml(source)}">${escapeHtml(label)}</label>
    <span>${state === 'checking' ? 'Connecting…' : state === 'ok' ? 'Connected' : 'Check connection'}</span>
    <select id="start-privacy-${escapeHtml(source)}" data-action="start-account-privacy" data-id="${escapeHtml(source)}">
      <option value="agent" ${aiAnswered && ai === 'agent' ? 'selected' : ''}>Used in your Brief</option>
      <option value="none" ${aiAnswered && ai === 'agent' ? '' : 'selected'}>Private</option>
    </select></div>` : '').join('');
  const next = !at.accounts ? `<button type="button" class="btn" data-action="${action}">${connect}</button>`
    : at.needAttention ? '<button type="button" class="btn" data-action="open-mail">Look at it</button>' : iconSvg('check', 16);
  return `<li data-key="first-${part}">${iconSvg(icon, 17)}<span><b>${title}</b><span role="status">${says}</span></span>${next}${privacy}</li>`;
}

/** Legacy export kept empty: weather and work steps live in Settings, not Setup. */
export function renderFirstBrief() {
  return '';
}
