import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { renderField } from '../../shared/parts.js';

const MAX_HIDDEN = 12;
/** With a source that the person has, so that the sentence can be used as it stands. */
const exampleFor = ({ items: all }) => {
  const source = all.find(({ kind }) => ['video', 'podcast', 'reading'].includes(kind))?.sourceLabel;
  return source ? `Show me less of ${source} unless it’s an interview` : 'Show me less about football unless it’s the women’s team';
};
const since = (at) => new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
const items = (count) => `${count} ${count === 1 ? 'item' : 'items'}`;
const button = (action, label, { id = '', act = '', isFirst = false, isOff = false } = {}) =>
  `<button type="button" class="btn ${isFirst ? 'is-first' : ''}" data-action="${action}"${id ? ` data-id="${escapeHtml(id)}"` : ''}${act ? ` data-act="${act}"` : ''} ${isOff ? 'disabled' : ''}>${label}</button>`;

export function renderRules(state) {
  const { rules, ruleWork } = state;
  const written = rules.list.filter(({ origin }) => origin === 'words' || origin === 'mute');
  return `
    ${rules.proposals.filter(({ id }) => id !== ruleWork.proposal).map(renderProposal).join('')}
    ${renderSentence(ruleWork, exampleFor(state))}
    ${state.isReadOnly ? '' : button('mute-word', 'Mute a word or phrase…')}
    ${ruleWork.draft ? renderDraft(ruleWork) : ''}
    ${written.length ? `<ul class="rule-list">${written.map((rule) => renderRule(rule, ruleWork)).join('')}</ul>` : ''}
    ${renderWaiting(rules)}`;
}

const renderProposal = ({ id, text }) => `
  <div class="suggestion">
    <p><strong>Your agent suggests a rule:</strong> “${escapeHtml(text)}”</p>
    <div class="suggestion-actions">${button('decline-proposal', 'Not now', { id })}${button('open-proposal', 'Look at it', { id })}</div>
  </div>`;

function renderSentence({ text, error, isBusy, rule, proposal, draft, seq }, example) {
  return `
    <form id="rule-form" class="rule-form">
      ${renderField({ id: 'rule-text', name: 'text', label: 'A rule in your own words', hint: example, value: text, draft: `rule:${seq}`, attributes: `maxlength="240" ${proposal ? 'readonly' : ''} aria-describedby="rule-help"` })}
      <button type="submit" class="btn ${draft ? '' : 'is-first'}" ${isBusy ? 'disabled' : ''}>${isBusy ? 'Reading…' : 'Check'}</button>
      ${rule && !draft ? button('drop-rule', 'Cancel') : ''}
    </form>
    ${error ? `<p class="rule-problem" id="rule-help" role="alert">${escapeHtml(error)}</p>` : draft ? '' : `<p class="setting-note" id="rule-help">Or: “Don’t show me email from Amazon unless it’s an order update”. You see what it would change before it starts.</p>`}`;
}

const renderFound = ({ items: list, count }) => `
  <ul class="rule-found">${list.map(({ title, source, kind, when, why }) => `
    <li>${iconSvg(kind, 15)}<span><b>${escapeHtml(title)}</b><em>${escapeHtml([source, when, why].filter(Boolean).join(' · '))}</em></span></li>`).join('')}
    ${count > list.length ? `<li class="rule-rest">and ${count - list.length} more</li>` : ''}</ul>`;

/** What was understood, and which items of the last two weeks it would have moved. */
function renderDraft({ draft, isLooking }) {
  const { effect, label, unless, preview: { changed, stays, waiting } } = draft;
  const verb = { more: 'moved up', less: 'moved down', never: 'hidden' }[effect];
  return `
    <section class="rule-draft" aria-label="What this rule does">
      <h3>${escapeHtml(label)}</h3>
      ${unless ? `<p>unless: ${escapeHtml(unless)}</p>` : ''}
      ${draft.isPrivateMail ? renderPrivate(draft) : ''}
      <div aria-live="polite">
        <h4>${changed.count ? `In the last two weeks it would have ${verb} ${items(changed.count)}` : `It would not have ${verb} anything in the last two weeks`}</h4>
        ${changed.count ? renderFound(changed) : ''}
        ${stays.count ? `<h4>${items(stays.count)} would have stayed, because of “unless”</h4>${renderFound(stays)}` : ''}
        ${isLooking ? `<p class="rule-wait">Your AI is reading ${items(waiting)}…</p>` : waiting ? `<p class="rule-wait">${items(waiting)} still ${waiting === 1 ? 'has' : 'have'} to be read by your AI. Until then you see ${waiting === 1 ? 'it' : 'them'}.${draft.problem ? ` ${escapeHtml(draft.problem)}` : ''}</p>` : ''}
      </div>
      <div class="rule-buttons">${button('drop-rule', 'Cancel')}${button('save-rule', draft.rule ? 'Save' : 'Start this rule', { isFirst: true })}</div>
    </section>`;
}

const renderPrivate = ({ needsWords, words }) => `
  <div class="rule-private">
    <p>${iconSvg('lock', 14)}<span>No AI reads private mail. There, a rule only looks at the sender and the subject, on this computer.${needsWords ? ` ${words?.length ? 'It stays in view when its subject has one of these words.' : 'So private mail stays in view, unless you say which words in the subject make the exception.'}` : ''}</span></p>
    ${needsWords ? `<form id="rule-words-form" class="rule-form">${renderField({ id: 'rule-words', name: 'words', label: 'Words in the subject', hint: 'order, delivery, refund', value: (words || []).join(', '), attributes: 'maxlength="300"' })}<button type="submit" class="btn">Use these</button></form>` : ''}
  </div>`;

function renderRule({ id, at, label, unless, words, paused, proposed, mute, isMail }, { rule: editing }) {
  return `
    <li data-key="rule-${escapeHtml(id)}" class="${paused ? 'is-off' : ''} ${editing === id ? 'is-open' : ''}">
      <div><b>${escapeHtml(label)}</b>
        ${unless ? `<span>unless: ${escapeHtml(unless)}${words?.length ? ` (private mail: ${escapeHtml(words.join(', '))})` : ''}</span>` : ''}
        ${mute && isMail ? '<span>Order and delivery mail stays in view.</span>' : ''}
        <em>${paused ? (mute ? 'Unmuted · ' : 'Paused · ') : ''}Since ${since(at)}${proposed ? ' · suggested by your agent' : ''}</em></div>
      <span class="rule-tools">${mute ? '' : button('edit-rule', 'Edit', { id })}${button('change-rule', mute ? (paused ? 'Mute again' : 'Unmute') : (paused ? 'Resume' : 'Pause'), { id, act: paused ? 'resume' : 'pause' })}${button('change-rule', 'Delete', { id, act: 'delete' })}</span>
    </li>`;
}

const renderWaiting = ({ waiting, away }) =>
  waiting ? `<p class="setting-note" role="status">${items(waiting)} ${waiting === 1 ? 'waits' : 'wait'} for your AI, and you see ${waiting === 1 ? 'it' : 'them'} until then.${away ? ` ${escapeHtml(away)}` : ''}</p>` : '';

/** What the person said with “More” and “Less”. */
export const renderFelt = ({ rules }) => `
  <div class="felt-list">${rules.list.filter(({ origin }) => origin === 'click').map(({ id, effect, label }) => `
    <span class="interest-chip" data-key="felt-${escapeHtml(id)}">${iconSvg(effect === 'more' ? 'more' : 'less', 14)}<span>${escapeHtml(label)}</span>
      <button type="button" class="interest-chip-remove" data-action="change-rule" data-act="delete" data-id="${escapeHtml(id)}" aria-label="Remove ${escapeHtml(label)}" title="Remove">×</button></span>`).join('')}</div>`;

export const hiddenItems = (state) => state.items.filter((item) => item.hiddenBy);

export function renderHidden(state) {
  const hidden = hiddenItems(state);
  return `
    <ul class="rule-list">${hidden.slice(0, MAX_HIDDEN).map(({ id, title, author, sourceLabel, kind, hiddenBy }) => `
      <li data-key="hidden-${escapeHtml(id)}"><div><button type="button" class="rule-item" data-action="open-hidden" data-id="${escapeHtml(id)}">${escapeHtml(title)}</button>
        <em>${escapeHtml(kind === 'mail' ? author.replace(/<[^>]*>\s*$/, '').trim() : sourceLabel)} · ${escapeHtml(hiddenBy.label)}</em></div>
        <span class="rule-tools">${button('show-hidden', 'Show this one', { id })}</span></li>`).join('')}</ul>
    ${hidden.length > MAX_HIDDEN ? `<p class="setting-note">And ${hidden.length - MAX_HIDDEN} more, under “Hidden by rules” in Mail and Feed.</p>` : ''}`;
}

/** In the Brief only one quiet line. */
export function renderRuleProposal({ rules }) {
  const [first] = rules?.proposals || [];
  return first ? `<p class="notice-line"><span>Your agent suggests a rule: “${escapeHtml(first.text)}”</span><button type="button" class="link" data-action="open-proposal" data-id="${escapeHtml(first.id)}">Look at it</button></p>` : '';
}
