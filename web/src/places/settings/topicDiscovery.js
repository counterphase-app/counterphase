import { escapeHtml } from '../../shared/html.js';
import { withMic } from '../../shared/dictation/mic.js';

const checkedTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const resultLabel = (count) => count === 0 ? 'No results' : `${count} ${count === 1 ? 'result' : 'results'}`;

function searchStatus({ enabled, lastAttemptAt, lastSuccessAt, resultCount, problem }, off) {
  if (!enabled) return 'Paused';
  if (off) return 'Social is off';
  if (!lastAttemptAt) return 'Waiting for the first search';

  const checked = checkedTime.format(lastAttemptAt);
  if (problem) {
    const previous = lastSuccessAt ? [
      `Last successful search ${checkedTime.format(lastSuccessAt)}`,
      ...(resultCount == null ? [] : [resultLabel(resultCount)]),
    ] : [];
    return [`Search failed ${checked}`, ...previous].join(' · ');
  }
  return resultCount == null ? `Checked ${checked}` : `Checked ${checked} · ${resultLabel(resultCount)}`;
}

export async function mountTopicDiscovery(section, { call, onChange }) {
  const endpoint = '/api/sources/discovery';
  section.innerHTML = `
    <details>
      <summary>Bluesky topic search</summary>
      <p class="src-dim">Find public posts beyond the accounts you follow. Each topic needs your approval.</p>
      <form hidden>
        <label for="src-discovery-query">Public search query</label>
        <div class="src-add">
          ${withMic(`<input id="src-discovery-query" data-dictation-mode="raw" maxlength="120" autocomplete="off" spellcheck="false"
            aria-describedby="src-discovery-hint" required />`, { ai: false })}
          <button type="submit" class="pill-btn">Review query</button>
        </div>
        <p id="src-discovery-hint" class="src-dim">Use a short public topic. Leave out private details, email addresses and links.</p>
      </form>
      <div data-review hidden></div>
      <p class="src-status" role="status"></p>
      <div data-topics></div>
    </details>`;
  const form = section.querySelector('form');
  const input = form.querySelector('input');
  const review = section.querySelector('[data-review]');
  const status = section.querySelector('[role="status"]');
  const list = section.querySelector('[data-topics]');
  let pending = '';
  let busy = false;

  function draw({ topics, off }) {
    form.hidden = Boolean(pending);
    list.innerHTML = `
      ${off ? '<p class="src-dim">Switch on Social in Settings to run these searches.</p>' : ''}
      ${topics.length ? `<ul class="src-list">${topics.map(({ id, query, enabled, ...check }) => `
        <li>
          <div class="src-text">
            <strong>${escapeHtml(query)}</strong>
            <span class="src-dim">${escapeHtml(searchStatus({ enabled, ...check }, off))}</span>
            ${check.problem && enabled && !off ? `<span class="src-problem">${escapeHtml(check.problem)}</span>` : ''}
          </div>
          <button type="button" class="pill-btn compact" data-topic="${escapeHtml(id)}"
            data-topic-action="${enabled ? 'pause' : 'resume'}" aria-label="${enabled ? 'Pause' : 'Resume'} ${escapeHtml(query)}">${enabled ? 'Pause' : 'Resume'}</button>
          <button type="button" class="pill-btn compact" data-topic="${escapeHtml(id)}"
            data-topic-action="remove" aria-label="Remove ${escapeHtml(query)}">Remove</button>
        </li>`).join('')}</ul>
        <p class="src-dim">Pausing clears unsaved matches. Removing a topic clears its saved matches too.</p>` : ''}
    `;
  }

  function cancel() {
    pending = '';
    review.hidden = true;
    review.replaceChildren();
    form.hidden = false;
    input.focus();
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (busy) return;
    pending = input.value.trim();
    if (!pending) return;
    status.textContent = '';
    review.innerHTML = `
      <p>Search query for Bluesky (public.api.bsky.app)</p>
      <p><strong>${escapeHtml(pending)}</strong></p>
      <p class="src-dim">Counterphase sends this query to Bluesky at most once every 12 hours while it stays enabled. The public search uses no paid API key.</p>
      <button type="button" class="primary-pill" data-topic-action="approve">Approve public search</button>
      <button type="button" class="text-btn" data-topic-action="cancel">Cancel</button>`;
    form.hidden = true;
    review.hidden = false;
    review.querySelector('button').focus();
  });

  section.addEventListener('click', async (event) => {
    const button = event.target.closest('button[data-topic-action]');
    if (!button || busy) return;
    const { topicAction: action, topic: id } = button.dataset;
    if (action === 'cancel') return cancel();
    const adding = action === 'approve';
    busy = true;
    button.disabled = true;
    status.textContent = '';
    try {
      draw(await call(endpoint, adding ? {
        action: 'add', provider: 'bluesky', query: pending, publicTopic: true,
      } : { action, id }));
      if (adding) {
        input.value = '';
        cancel();
      } else {
        const replacement = [...list.querySelectorAll('button')].find((next) => next.dataset.topic === id);
        (replacement || review.querySelector('button') || input).focus();
      }
      status.textContent = {
        approve: 'Bluesky search approved.',
        pause: 'Search paused.',
        resume: 'Search resumed.',
        remove: 'Topic removed.',
      }[action];
      onChange();
    } catch (err) {
      status.textContent = err.message;
      button.disabled = false;
      button.focus();
    } finally {
      busy = false;
    }
  });

  try {
    draw(await call(endpoint));
  } catch (err) {
    status.textContent = err.message;
  }
}
