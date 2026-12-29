/**
 * Settings dialog for X through Grok.
 */
import { askRemoval } from './removeDialog.js';
import { escapeHtml } from '../../shared/html.js';
import { withMic } from '../../shared/dictation/mic.js';
import { formatXBudgetProgress, formatXCostPlan } from '../../shared/xCostPlan.js';
import { renderGrokUsage } from './grokUsage.js';

export const MAX_PEOPLE = 100;
export const MAX_TOPICS = 12;
const X_CONSENT_COPY = 'Your selected X accounts, topics and dates are sent to the cloud for Grok to search X. xAI charges you for those requests.';

const X_EXACT_COPY = 'Counterphase asks X for each post it shows you, by its link. X sees your network address, not your account.';

const X_OWN_VIEW_COPY = 'Each post you open loads X’s own page for it. X sees your network address and which post you opened.';

const MAX_TOPIC_LENGTH = 300;
const HANDLE_RE = /^[A-Za-z0-9_]{1,15}$/;
const RESERVED_PATHS = new Set([
  'home', 'explore', 'i', 'search', 'settings', 'intent', 'notifications', 'messages', 'compose', 'hashtag',
  'login', 'logout', 'signup', 'tos', 'privacy', 'share', 'account', 'jobs', 'lists', 'bookmarks', 'communities',
  'premium', 'verified', 'help', 'download', 'who_to_follow',
]);
const X_HOSTS = new Set([
  'x.com', 'www.x.com', 'mobile.x.com',
  'twitter.com', 'www.twitter.com', 'mobile.twitter.com',
]);

const formatUsd = (amount) => `$${Number(amount || 0).toFixed(2)}`;
const cleanTopic = (value) => String(value || '').replace(/\s+/g, ' ').trim();
const topicKey = (value) => cleanTopic(value).toLowerCase();
const samePeople = (a, b) => a.length === b.length && a.every((handle, i) => handle === b[i]);

const EDGE_NOISE_RE = /^[*`~<>"'“”‘’]+|[*`~<>"'“”‘’.;)]+$/g;
const AFTER_AT_NOISE_RE = /^[*`~<>"'“”‘’]+/;
const MD_LINK_RE = /\[[^\]]*\]\(([^)]+)\)/g;

function stripNoise(raw) {
  let text = String(raw || '').trim();
  if (!text) return '';
  text = text.replace(/^\[[^\]]*\]\(([^)]+)\)$/, '$1').trim();
  text = text.replace(/\\(.)/g, '$1');
  let prev;
  do {
    prev = text;
    text = text.replace(EDGE_NOISE_RE, '').trim();
  } while (text !== prev);
  while (text.length > 2 && text.startsWith('_') && text.endsWith('_')) {
    text = text.slice(1, -1);
  }
  return text;
}

/** Parses "@name", "name", or an x.com / twitter.com link into a handle. */
export function parseHandle(input) {
  if (typeof input !== 'string') return { kind: 'empty' };
  let text = stripNoise(input);
  if (!text) return { kind: 'empty' };
  let isLink = false;
  const bare = text.replace(/^https?:\/\//i, '');
  if (bare !== text) {
    text = bare;
    isLink = true;
  }
  const lower = text.toLowerCase();
  const host = [...X_HOSTS].find((h) => lower === h || lower.startsWith(`${h}/`));
  if (host) {
    const rest = text.slice(host.length).replace(/^\/+/, '');
    const first = rest.split(/[/?#]/)[0] || '';
    if (!first) {
      return {
        kind: 'invalid',
        reason: 'Paste a link to an account, like x.com/name.',
        shortReason: 'use a link like x.com/name',
      };
    }
    if (RESERVED_PATHS.has(first.toLowerCase())) {
      return {
        kind: 'invalid',
        reason: `x.com/${first} is a page on X, not an account.`,
        shortReason: 'not an account page',
      };
    }
    let candidate = first.startsWith('@') ? first.slice(1) : first;
    candidate = candidate.replace(AFTER_AT_NOISE_RE, '');
    while (candidate.length > 2 && candidate.startsWith('_') && candidate.endsWith('_')) {
      candidate = candidate.slice(1, -1);
    }
    return HANDLE_RE.test(candidate)
      ? { kind: 'handle', handle: candidate }
      : {
        kind: 'invalid',
        reason: 'X handles use letters, numbers and _, up to 15 characters.',
        shortReason: 'only letters, numbers and _',
      };
  }
  if (isLink || text.includes('/')) {
    return {
      kind: 'invalid',
      reason: 'That is not an X link. Paste x.com/name or type @name.',
      shortReason: 'not an X link',
    };
  }
  if (text.startsWith('@')) {
    text = text.slice(1).replace(AFTER_AT_NOISE_RE, '');
    while (text.length > 2 && text.startsWith('_') && text.endsWith('_')) {
      text = text.slice(1, -1);
    }
  }
  text = text.split('?')[0] || '';
  if (text.toLowerCase() === 'i') {
    return {
      kind: 'invalid',
      reason: 'X handles use letters, numbers and _, up to 15 characters.',
      shortReason: 'only letters, numbers and _',
    };
  }
  return HANDLE_RE.test(text)
    ? { kind: 'handle', handle: text }
    : {
      kind: 'invalid',
      reason: 'X handles use letters, numbers and _, up to 15 characters.',
      shortReason: 'only letters, numbers and _',
    };
}

/** Splits comma-, space-, newline-, semicolon- or bullet-separated handles and appends valid new ones up to MAX_PEOPLE. */
export function addPeopleToList(current, rawText) {
  const expanded = String(rawText || '').replace(MD_LINK_RE, ' $1 ');
  const parts = expanded.split(/[,\s;•]+/).filter(Boolean);
  if (!parts.length) return { people: current, added: 0, remaining: '', error: '' };
  const seen = new Set(current.map((h) => h.toLowerCase()));
  const next = [...current];
  const invalid = [];
  const overflow = [];
  let added = 0;

  for (const part of parts) {
    const parsed = parseHandle(part);
    if (parsed.kind === 'handle') {
      const key = parsed.handle.toLowerCase();
      if (seen.has(key)) continue;
      if (next.length >= MAX_PEOPLE) {
        overflow.push(part);
      } else {
        seen.add(key);
        next.push(parsed.handle);
        added += 1;
      }
    } else if (parsed.kind === 'invalid') {
      invalid.push({ part, shortReason: parsed.shortReason || parsed.reason });
    }
  }

  const messages = [];
  if (overflow.length) {
    messages.push(
      added === 0
        ? `None added, as the limit is ${MAX_PEOPLE} people.`
        : `Added ${added}. ${overflow.length} couldn’t be added. You can follow up to ${MAX_PEOPLE} accounts.`,
    );
  }
  if (invalid.length) {
    const detail = invalid.map((item) => `${item.part} (${item.shortReason})`).join(', ');
    messages.push(`Not added: ${detail}`);
  }

  const remaining = [...invalid.map((item) => item.part), ...overflow].join(', ');
  return { people: next, added, remaining, error: messages.join(' ') };
}

/** Appends a single topic if it is non-empty, not a duplicate and within MAX_TOPICS. */
export function addTopicToList(current, rawText) {
  const query = cleanTopic(rawText);
  if (!query) return { topics: current, added: 0, remaining: '', error: '' };
  if (query.length > MAX_TOPIC_LENGTH) {
    return { topics: current, added: 0, remaining: String(rawText), error: `A topic can be at most ${MAX_TOPIC_LENGTH} characters.` };
  }
  const key = topicKey(query);
  if (current.some((topic) => topicKey(topic) === key)) {
    return { topics: current, added: 0, remaining: '', error: '' };
  }
  if (current.length >= MAX_TOPICS) {
    return { topics: current, added: 0, remaining: String(rawText), error: `You can add at most ${MAX_TOPICS} topics.` };
  }
  return { topics: [...current, query], added: 1, remaining: '', error: '' };
}

export function formatEstimate(estimate, limitUsd = null) {
  return formatXCostPlan(estimate, limitUsd);
}

/** Plain-language sentence for what is still needed before switching on, or '' when ready. */
export function missingToEnable(status, draft) {
  if (status?.enabled) return '';
  const hasTarget = (draft.people?.length || 0) > 0 || (draft.topics?.length || 0) > 0;
  const hasKeyReady = !status?.keyProblem && (Boolean(status?.hasKey) || Boolean((draft.key || '').trim()));
  const hasConsentReady = Boolean(draft.consent);
  const missing = [];
  if (!hasTarget) missing.push('a person or topic');
  if (!hasKeyReady) missing.push(status?.keyProblem ? 'a password store for your xAI key' : 'your xAI key');
  if (!hasConsentReady) missing.push('your agreement');
  if (!missing.length) return '';
  if (missing.length === 1) {
    if (!hasTarget) return 'Add at least one person or topic.';
    if (!hasKeyReady) return status?.keyProblem ? 'An xAI key cannot be saved on this computer.' : 'Enter your xAI key.';
    return 'Tick the agreement box.';
  }
  const last = missing.pop();
  return `Still needed: ${missing.join(', ')} and ${last}.`;
}

/**
 * Saves pending changes in order: people, topics (removed then added), key, limit, consent and enable.
 * Attaches the latest confirmed server `status` and `changed` flag to any thrown error so a retry skips finished steps.
 */
export async function saveXChanges({ status, draft, call, switchOn = true }) {
  let current = status;
  let changed = false;
  const send = async (path, payload) => {
    current = await call(path, payload);
    changed = true;
    return current;
  };
  try {
    // Before anything that starts a look-up.
    if (draft.exactPosts !== undefined && draft.exactPosts !== (current.exactPosts !== false)) {
      await send('/api/x/exact', { on: draft.exactPosts });
    }
    if (draft.ownView !== undefined && draft.ownView !== Boolean(current.ownView)) {
      await send('/api/x/own-view', { on: draft.ownView });
    }
    if (!samePeople(draft.people, current.people || [])) {
      await send('/api/x/people', { handles: draft.people });
    }
    const wantedTopics = new Set(draft.topics.map(topicKey));
    for (const topic of [...(current.topics || [])]) {
      if (!wantedTopics.has(topicKey(topic.query))) {
        await send('/api/x/topic-remove', { id: topic.id });
      }
    }
    const savedTopics = new Map((current.topics || []).map((t) => [topicKey(t.query), t]));
    for (const query of draft.topics) {
      const key = topicKey(query);
      const publicTopic = draft.topicLinks?.has(key) ?? false;
      const saved = savedTopics.get(key);
      if (!saved) {
        await send('/api/x/topic-add', { query, publicTopic });
      } else if (draft.topicLinks && (saved.publicTopic === true) !== publicTopic) {
        await send('/api/x/topic-links', { id: saved.id, publicTopic });
      }
    }
    const key = (draft.key || '').trim();
    if (key) {
      await send('/api/x/key', { key });
      draft.key = '';
      draft.replacingKey = false;
    }
    const model = String(draft.model ?? '').trim();
    if (model && model !== (current.model || current.defaultModel || 'grok-4.3')) {
      await send('/api/x/model', { model });
      draft.model = current.model || model;
    }
    const rawLimit = String(draft.limitText ?? '').trim();
    const limitUsd = rawLimit === '' ? NaN : Number(rawLimit);
    if (limitUsd !== current.budget?.limitUsd) {
      await send('/api/x/limit', { limitUsd });
      draft.limitText = String(current.budget?.limitUsd ?? rawLimit);
    }
    if (switchOn && !current.enabled) {
      await send('/api/x/enable', {
        ...(draft.consent ? { agreedStatement: current.consentStatement } : {}),
      });
    }
    return { status: current, changed };
  } catch (err) {
    err.status = current;
    err.changed = changed;
    throw err;
  }
}

function renderPeoplePills(people) {
  return people
    .map(
      (handle) => `<li class="x-pill"><span>@${escapeHtml(handle)}</span><button type="button" class="x-pill-remove" data-x-remove-person="${escapeHtml(handle)}" aria-label="Remove @${escapeHtml(handle)}"><span aria-hidden="true">×</span></button></li>`,
    )
    .join('');
}

function renderTopicPills(topics, topicLinks) {
  return topics
    .map(
      (topic, index) => `<li class="x-pill"><label class="x-topic-links"><input type="checkbox" class="switch" role="switch" data-x-topic-links="${index}"${topicLinks.has(topicKey(topic)) ? ' checked' : ''} /><span>Show related story links <strong>· ${escapeHtml(topic)}</strong></span></label><button type="button" class="x-pill-remove" data-x-remove-topic="${index}" aria-label="Remove ${escapeHtml(topic)}"><span aria-hidden="true">×</span></button></li>`,
    )
    .join('');
}

function renderAlerts(status) {
  const { budget, lastError, enabled } = status;
  const pct = budget?.limitUsd > 0 ? Math.min(100, Math.round((budget.spentUsd / budget.limitUsd) * 100)) : 0;
  return [
    lastError
      ? `<div class="ai-row"><p class="ai-problem" role="alert">${escapeHtml(lastError)}</p>${enabled ? '<button type="button" class="pill-btn compact" id="x-retry">Try again</button>' : ''}</div>`
      : '',
    budget?.isStopped ? '<p class="ai-problem" role="status">Your monthly X limit has been reached. Counterphase will pause X lookups until next month.</p>' : '',
    budget?.isWarning ? `<p class="ai-problem" role="status">Your tracked budget is at ${pct}% of your monthly X limit (${formatUsd(budget.spentUsd)} of ${formatUsd(budget.limitUsd)}).</p>` : '',
  ]
    .filter(Boolean)
    .join('');
}

function renderKeySection(status, state) {
  if (status.keyProblem) {
    return `<h3 class="x-label">xAI key</h3><p class="ai-problem">${escapeHtml(status.keyProblem)} So no key can be added.</p>`;
  }
  if (status.hasKey && !state.replacingKey) {
    return `
      <h3 class="x-label">xAI key</h3>
      <div class="x-key-saved">
        <p class="ai-dim">Saved in the password store of this computer.</p>
        <button type="button" class="pill-btn compact" id="x-replace-key">Replace</button>
      </div>`;
  }
  return `
    <label class="x-label" for="x-key-input">xAI key</label>
    <div class="x-add">
      <input type="password" id="x-key-input" autocomplete="off" placeholder="${status.hasKey ? 'Paste a new xAI key' : 'Paste your xAI key'}" />
      ${status.hasKey ? '<button type="button" class="text-btn" id="x-keep-key">Keep saved</button>' : ''}
    </div>`;
}

function renderConsentSection(status) {
  if (status.enabled && status.hasConsent) {
    return `<p class="ai-dim">${escapeHtml(X_CONSENT_COPY)}</p>`;
  }
  return `
    <label class="x-consent">
      <input type="checkbox" id="x-consent" />
      <span>${escapeHtml(X_CONSENT_COPY)}</span>
    </label>`;
}

/** What the last look-up found nothing for. One line for each time it looked back to. */
export function nothingNewLines(status) {
  const bySince = new Map();
  for (const { name, since } of status.nothingNew || []) {
    const when = new Date(since).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    bySince.set(when, [...(bySince.get(when) || []), name]);
  }
  return [...bySince].map(([when, names]) => {
    const shown = names.length > 4 ? [...names.slice(0, 3), `${names.length - 3} others`] : names;
    return `Nothing new for ${shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : shown[0]} since ${when}.`;
  });
}

function renderRunningSection(status) {
  const usage = renderGrokUsage(status);
  if (!usage && !status.enabled) return '';
  return `
    <section class="x-section x-running" aria-label="Grok usage and actions">
      ${usage ? `<div id="x-spent"><h3 class="x-label">Grok usage</h3>${usage}</div>` : ''}
      ${status.enabled ? nothingNewLines(status).map((line) => `<p class="ai-dim" dir="auto">${escapeHtml(line)}</p>`).join('') : ''}
      ${status.enabled ? `<div class="x-secondary">
        <button type="button" class="pill-btn compact" id="x-refresh">Check now</button>
        <button type="button" class="pill-btn compact" id="x-disable">Pause</button>
        <button type="button" class="pill-btn compact" id="x-remove-all">Remove X</button>
      </div>` : ''}
    </section>`;
}

function initialDraft(status) {
  return {
    people: [...(status.people || [])],
    topics: (status.topics || []).map((t) => (typeof t === 'string' ? t : t.query)),
    topicLinks: new Set((status.topics || []).filter((t) => t.publicTopic === true).map((t) => topicKey(t.query))),
    key: '',
    replacingKey: false,
    model: status.model || status.defaultModel || 'grok-4.3',
    limitText: String(status.budget?.limitUsd ?? 15),
    consent: false,
    exactPosts: status.exactPosts !== false,
    ownView: Boolean(status.ownView),
    estimate: status.estimate,
    peopleError: '',
    topicError: '',
    problem: '',
  };
}

/**
 * Pure renderer for the X settings dialog.
 * @param {any} status   Response from `GET /api/x/status`
 * @param {any} [draft]
 */
export function renderXSettings(status, draft) {
  const state = draft || initialDraft(status);
  const missing = missingToEnable(status, state);
  const alerts = renderAlerts(status);

  return `
    <div class="x-body">
      <div class="x-head">
        <h2 id="x-dialog-title">X</h2>
        <p class="ai-dim">Grok looks up the people and topics you choose on X with your own xAI key, up to twice a day within your monthly limit.</p>
      </div>
      <div id="x-alerts"${alerts ? '' : ' hidden'}>${alerts}</div>

      <section class="x-section" aria-labelledby="x-people-label">
        <label class="x-label" id="x-people-label" for="x-people-input">People</label>
        <div class="x-add">
          <input type="text" id="x-people-input" placeholder="@name" autocomplete="off" autocapitalize="off" spellcheck="false" aria-describedby="x-people-error" />
          <button type="button" class="pill-btn" id="x-add-people">Add</button>
        </div>
        <p class="ai-problem x-field-error" id="x-people-error" role="alert"${state.peopleError ? '' : ' hidden'}>${escapeHtml(state.peopleError || '')}</p>
        <ul class="x-pills" id="x-people-list" aria-label="People">${renderPeoplePills(state.people)}</ul>
      </section>

      <section class="x-section" aria-labelledby="x-topics-label">
        <label class="x-label" id="x-topics-label" for="x-topic-input">Topics</label>
        <div class="x-add">
          ${withMic(`<input type="text" id="x-topic-input" data-dictation-mode="raw" placeholder="What to look up on X" maxlength="${MAX_TOPIC_LENGTH}" autocomplete="off" aria-describedby="x-topic-error" />`, { ai: false })}
          <button type="button" class="pill-btn" id="x-add-topic">Add public topic</button>
        </div>
        <p class="ai-problem x-field-error" id="x-topic-error" role="alert"${state.topicError ? '' : ' hidden'}>${escapeHtml(state.topicError || '')}</p>
        <p class="ai-dim">Use public search topics. Leave out private details. Counterphase matches topic phrases to story excerpts on this computer and shows links from cached X posts.</p>
        <ul class="x-pills" id="x-topics-list" aria-label="Topics">${renderTopicPills(state.topics, state.topicLinks)}</ul>
      </section>

      <section class="x-section">
        <label class="x-consent">
          <input type="checkbox" class="switch" role="switch" id="x-exact" aria-describedby="x-exact-note"${state.exactPosts ? ' checked' : ''} />
          <span>Load exact posts from X</span>
        </label>
        <p class="ai-dim" id="x-exact-note">${X_EXACT_COPY}</p>
        <label class="x-consent">
          <input type="checkbox" class="switch" role="switch" id="x-own-view" aria-describedby="x-own-view-note"${state.ownView ? ' checked' : ''} />
          <span>Show posts in X’s own view</span>
        </label>
        <p class="ai-dim" id="x-own-view-note">${X_OWN_VIEW_COPY}</p>
      </section>

      <section class="x-section" id="x-key-section">${renderKeySection(status, state)}</section>

      <section class="x-section">
        <label class="x-label" for="x-model-input">Grok model</label>
        <div class="x-add">
          <input type="text" id="x-model-input" list="x-model-options" value="${escapeHtml(state.model || status.model || 'grok-4.3')}" autocomplete="off" autocapitalize="off" spellcheck="false" />
          <datalist id="x-model-options">${(status.modelOptions || ['grok-4.3', 'grok-4.7', 'grok-4.6', 'grok-4.5']).map((m) => `<option value="${escapeHtml(m)}"></option>`).join('')}</datalist>
        </div>
        <p class="ai-dim">Default: ${escapeHtml(status.defaultModel || 'grok-4.3')}. Change only if xAI asks for another model slug.</p>
      </section>

      <section class="x-section">
        <label class="x-label" for="x-limit-input">Monthly limit (USD)</label>
        <div class="x-limit-row">
          <input type="number" id="x-limit-input" min="1" max="500" step="1" value="${escapeHtml(state.limitText)}" />
          <p class="ai-dim x-estimate" id="x-estimate" role="status">${escapeHtml(formatEstimate(state.estimate, Number(state.limitText)))}</p>
        </div>
        ${status.budget ? `<p class="ai-dim" id="x-budget-summary">${escapeHtml(formatXBudgetProgress(status.budget))}</p>` : ''}
      </section>

      <section class="x-section" id="x-consent-section">${renderConsentSection(status)}</section>

      <div id="x-running-section">${renderRunningSection(status)}</div>
    </div>

    <div class="x-foot">
      <p class="ai-problem" id="x-problem" role="alert"${state.problem ? '' : ' hidden'}>${escapeHtml(state.problem || '')}</p>
      <div class="x-foot-row">
        <button type="button" class="primary-pill" id="x-save"${!status.enabled && missing ? ' disabled' : ''}>${status.enabled ? 'Save' : 'Switch on'}</button>
        <button type="button" class="text-btn" id="x-save-paused"${status.enabled || !state.topics.length ? ' hidden' : ''}>Save settings</button>
        <button type="button" class="text-btn" id="x-cancel">Cancel</button>
        <p class="ai-dim x-missing" id="x-missing" role="status"${missing ? '' : ' hidden'}>${escapeHtml(missing)}</p>
      </div>
    </div>
  `;
}

/**
 * Opens the X settings dialog. In the setup it stands on the page itself, in `host`, and `onClose` hears whether something changed.
 * @param {{ call: (path: string, payload?: unknown) => Promise<any>, onChange: () => void, host?: HTMLElement | null, onClose?: (hasChanged: boolean) => void }} options
 */
export async function openXSettings({ call, onChange, host = null, onClose = () => {} }) {
  if (document.querySelector('.ai-dialog')) return;
  const dialog = document.createElement('dialog');
  dialog.className = 'ai-dialog x-dialog';
  dialog.setAttribute('aria-labelledby', 'x-dialog-title');
  dialog.innerHTML = `
    <div class="x-body">
      <div class="x-head"><h2 id="x-dialog-title">X</h2><p class="ai-dim">Loading…</p></div>
    </div>
    <div class="x-foot">
      <div class="x-foot-row"><button type="button" class="text-btn" id="x-cancel">Cancel</button></div>
    </div>`;

  let status = null;
  /** Whether it closes after something was saved or removed. */
  let hasChanged = false;
  let draft = null;
  let busy = false;
  let estimateSeq = 0;

  const byId = (id) => dialog.querySelector(`#${id}`);

  function showProblem(message) {
    if (draft) draft.problem = message;
    const problem = byId('x-problem');
    if (!problem) return;
    problem.textContent = message;
    problem.hidden = !message;
  }

  function syncFooter() {
    if (!status || !draft) return;
    const missing = missingToEnable(status, draft);
    const save = byId('x-save');
    if (save) {
      save.textContent = busy ? (status.enabled ? 'Saving…' : 'Switching on…') : (status.enabled ? 'Save' : 'Switch on');
      save.disabled = busy || (!status.enabled && Boolean(missing));
    }
    const savePaused = byId('x-save-paused');
    savePaused.hidden = status.enabled || !draft.topics.length;
    savePaused.disabled = busy;
    const hint = byId('x-missing');
    if (hint) {
      hint.textContent = missing;
      hint.hidden = !missing;
    }
  }

  function syncAlerts() {
    const box = byId('x-alerts');
    if (!box || !status) return;
    const html = renderAlerts(status);
    box.innerHTML = html;
    box.hidden = !html;
  }

  function syncKeySection() {
    const box = byId('x-key-section');
    if (!box || !status || !draft) return;
    box.innerHTML = renderKeySection(status, draft);
  }

  function syncConsentAndRunning() {
    if (!status || !draft) return;
    const consentBox = byId('x-consent-section');
    if (consentBox) consentBox.innerHTML = renderConsentSection(status);
    const runningBox = byId('x-running-section');
    if (runningBox) {
      const html = renderRunningSection(status);
      runningBox.innerHTML = html;
      runningBox.hidden = !html;
    }
  }

  async function refreshEstimate() {
    if (!draft) return;
    const seq = ++estimateSeq;
    const parsedLimit = Number(String(draft.limitText ?? '').trim());
    const limitParam = Number.isFinite(parsedLimit) && parsedLimit > 0 ? `&limit=${parsedLimit}` : '';
    const query = `/api/x/estimate?people=${draft.people.length}&topics=${draft.topics.length}${limitParam}`;
    try {
      const answer = await call(query);
      if (seq !== estimateSeq || !dialog.isConnected) return;
      draft.estimate = answer.estimate || answer;
      const line = byId('x-estimate');
      if (line) line.textContent = formatEstimate(draft.estimate, Number.isFinite(parsedLimit) && parsedLimit > 0 ? parsedLimit : null);
    } catch {
      // Keep the last shown estimate if the preview request fails.
    }
  }

  function setFieldError(id, message) {
    const el = byId(id);
    if (!el) return;
    el.textContent = message;
    el.hidden = !message;
  }

  function addPeople(rawText) {
    const input = byId('x-people-input');
    if (!draft || !input) return;
    const result = addPeopleToList(draft.people, rawText ?? input.value);
    draft.people = result.people;
    draft.peopleError = result.error;
    input.value = result.remaining;
    setFieldError('x-people-error', result.error);
    if (result.added) {
      byId('x-people-list').innerHTML = renderPeoplePills(draft.people);
      syncFooter();
      void refreshEstimate();
    }
    input.focus();
  }

  function removePerson(handle) {
    if (!draft) return;
    const index = draft.people.indexOf(handle);
    if (index < 0) return;
    draft.people.splice(index, 1);
    const list = byId('x-people-list');
    list.innerHTML = renderPeoplePills(draft.people);
    const buttons = list.querySelectorAll('.x-pill-remove');
    if (buttons.length) buttons[Math.min(index, buttons.length - 1)].focus();
    else byId('x-people-input')?.focus();
    syncFooter();
    void refreshEstimate();
  }

  function addTopic() {
    const input = byId('x-topic-input');
    if (!draft || !input) return;
    const result = addTopicToList(draft.topics, input.value);
    draft.topics = result.topics;
    draft.topicError = result.error;
    input.value = result.remaining;
    setFieldError('x-topic-error', result.error);
    if (result.added) {
      byId('x-topics-list').innerHTML = renderTopicPills(draft.topics, draft.topicLinks);
      syncFooter();
      void refreshEstimate();
    }
    input.focus();
  }

  function removeTopic(index) {
    if (!draft || index < 0 || index >= draft.topics.length) return;
    draft.topicLinks.delete(topicKey(draft.topics[index]));
    draft.topics.splice(index, 1);
    const list = byId('x-topics-list');
    list.innerHTML = renderTopicPills(draft.topics, draft.topicLinks);
    const buttons = list.querySelectorAll('.x-pill-remove');
    if (buttons.length) buttons[Math.min(index, buttons.length - 1)].focus();
    else byId('x-topic-input')?.focus();
    syncFooter();
    void refreshEstimate();
  }

  async function saveAll(switchOn) {
    if (busy || !status || !draft) return;
    // What stands in a field without Enter was meant too.
    if (byId('x-people-input')?.value.trim()) addPeople();
    if (byId('x-topic-input')?.value.trim()) addTopic();
    if (draft.peopleError || draft.topicError) return;
    busy = true;
    showProblem('');
    syncFooter();
    const hadDraftKey = Boolean(draft.key.trim());
    try {
      const result = await saveXChanges({ status, draft, call, switchOn });
      status = result.status;
      if (result.changed) onChange();
      hasChanged = true;
      dialog.close();
    } catch (err) {
      if (err.status) status = err.status;
      if (err.changed) onChange();
      if (hadDraftKey && !draft.key) syncKeySection();
      syncAlerts();
      showProblem(err.message || 'Could not save your X settings.');
    } finally {
      busy = false;
      if (dialog.isConnected) syncFooter();
    }
  }

  async function checkNow() {
    if (busy || !status) return;
    const button = byId('x-refresh');
    const retryButton = byId('x-retry');
    busy = true;
    showProblem('');
    syncFooter();
    if (button) {
      button.disabled = true;
      button.textContent = 'Checking…';
    }
    if (retryButton) {
      retryButton.disabled = true;
      retryButton.textContent = 'Trying…';
    }
    try {
      const answer = await call('/api/x/refresh', { force: true });
      status = answer.status || answer;
      syncAlerts();
      syncConsentAndRunning();
      onChange();
    } catch (err) {
      showProblem(err.message || 'Could not check X right now.');
    } finally {
      busy = false;
      if (dialog.isConnected) {
        syncFooter();
        const currentButton = byId('x-refresh');
        if (currentButton) {
          currentButton.disabled = false;
          currentButton.textContent = 'Check now';
        }
        const currentRetry = byId('x-retry');
        if (currentRetry) {
          currentRetry.disabled = false;
          currentRetry.textContent = 'Try again';
        }
      }
    }
  }

  async function pauseX() {
    if (busy || !status || !draft) return;
    busy = true;
    showProblem('');
    syncFooter();
    try {
      status = await call('/api/x/disable', {});
      draft.consent = false;
      syncAlerts();
      syncConsentAndRunning();
      byId('x-consent')?.focus();
      onChange();
    } catch (err) {
      showProblem(err.message || 'Could not pause X.');
    } finally {
      busy = false;
      if (dialog.isConnected) syncFooter();
    }
  }

  async function removeAll() {
    if (busy || !status) return;
    busy = true;
    showProblem('');
    syncFooter();
    try {
      const count = await call('/api/x/removal');
      if (!await askRemoval({ label: 'X', type: 'x', count }, (choice) => call('/api/x/remove', choice))) return;
      if (draft) draft.key = '';
      onChange();
      hasChanged = true;
      dialog.close();
    } catch (err) {
      showProblem(err.message || 'Could not remove X.');
    } finally {
      busy = false;
      if (dialog.isConnected) syncFooter();
    }
  }

  dialog.addEventListener('keydown', (event) => {
    // In the setup Escape is the page's own way back.
    if (host && event.key === 'Escape') return;
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      dialog.close();
      return;
    }
    if (event.key !== 'Enter') return;
    if (event.target?.id === 'x-people-input') {
      event.preventDefault();
      addPeople();
    } else if (event.target?.id === 'x-topic-input') {
      event.preventDefault();
      addTopic();
    }
  });

  dialog.addEventListener('paste', (event) => {
    if (event.target?.id !== 'x-people-input') return;
    const pasted = event.clipboardData?.getData('text') || '';
    if (!/[,\s;•]/.test(pasted.trim())) return;
    event.preventDefault();
    const input = event.target;
    const start = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? input.value.length;
    const merged = `${input.value.slice(0, start)} ${pasted} ${input.value.slice(end)}`;
    addPeople(merged);
  });

  dialog.addEventListener('input', (event) => {
    if (!draft) return;
    const { id, value } = event.target;
    if (id === 'x-key-input') {
      draft.key = value;
      syncFooter();
    } else if (id === 'x-model-input') {
      draft.model = value;
    } else if (id === 'x-limit-input') {
      draft.limitText = value;
      const parsedLimit = Number(String(value ?? '').trim());
      const line = byId('x-estimate');
      if (line && draft.estimate) {
        line.textContent = formatEstimate(draft.estimate, Number.isFinite(parsedLimit) && parsedLimit > 0 ? parsedLimit : null);
      }
      if (Number.isFinite(parsedLimit) && parsedLimit > 0) void refreshEstimate();
    } else if (id === 'x-people-input' && draft.peopleError) {
      draft.peopleError = '';
      setFieldError('x-people-error', '');
    } else if (id === 'x-topic-input' && draft.topicError) {
      draft.topicError = '';
      setFieldError('x-topic-error', '');
    }
  });

  dialog.addEventListener('change', (event) => {
    if (!draft) return;
    if (event.target?.matches('[data-x-topic-links]')) {
      const key = topicKey(draft.topics[Number(event.target.dataset.xTopicLinks)]);
      if (event.target.checked) draft.topicLinks.add(key);
      else draft.topicLinks.delete(key);
    }
    if (event.target?.id === 'x-exact') draft.exactPosts = event.target.checked;
    if (event.target?.id === 'x-own-view') draft.ownView = event.target.checked;
    if (event.target?.id === 'x-consent') {
      draft.consent = Boolean(event.target.checked);
      syncFooter();
    }
  });

  dialog.addEventListener('close', () => {
    if (draft) draft.key = '';
    const keyInput = byId('x-key-input');
    if (keyInput) keyInput.value = '';
    const isHere = dialog.isConnected;
    dialog.remove();
    if (isHere) onClose(hasChanged);
  });

  dialog.addEventListener('click', (event) => {
    if (event.target === dialog && !host) return dialog.close();
    const button = event.target.closest('button');
    if (!button) return undefined;
    const { id, dataset } = button;
    if (id === 'x-cancel') dialog.close();
    else if (id === 'x-add-people') addPeople();
    else if (id === 'x-add-topic') addTopic();
    else if (dataset.xRemovePerson !== undefined) removePerson(dataset.xRemovePerson);
    else if (dataset.xRemoveTopic !== undefined) removeTopic(Number(dataset.xRemoveTopic));
    else if (id === 'x-replace-key') {
      draft.replacingKey = true;
      syncKeySection();
      byId('x-key-input')?.focus();
    } else if (id === 'x-keep-key') {
      draft.replacingKey = false;
      draft.key = '';
      syncKeySection();
      syncFooter();
      byId('x-replace-key')?.focus();
    } else if (id === 'x-save') void saveAll(true);
    else if (id === 'x-save-paused') void saveAll(false);
    else if (id === 'x-refresh' || id === 'x-retry') void checkNow();
    else if (id === 'x-disable') void pauseX();
    else if (id === 'x-remove-all') void removeAll();
    return undefined;
  });

  // Not `show()`, which takes the focus from the heading of the setup's page.
  if (host) dialog.setAttribute('open', '');
  (host || document.body).append(dialog);
  if (!host) dialog.showModal();
  try {
    status = await call('/api/x/status');
    if (!dialog.isConnected) return;
    draft = initialDraft(status);
    dialog.innerHTML = renderXSettings(status, draft);
    // On the setup's page its heading keeps the focus.
    if (!host) byId('x-people-input')?.focus();
  } catch (err) {
    if (!dialog.isConnected) return;
    dialog.innerHTML = `
      <div class="x-body">
        <div class="x-head"><h2 id="x-dialog-title">X</h2></div>
        <p class="ai-problem" role="alert">${escapeHtml(err.message || 'Could not load X settings.')}</p>
      </div>
      <div class="x-foot">
        <div class="x-foot-row"><button type="button" class="text-btn" id="x-cancel">Cancel</button></div>
      </div>`;
    byId('x-cancel')?.focus();
  }
}
