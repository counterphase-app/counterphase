import { shortcutLabelOf } from '../../shared/shortcuts.js';
import { laterHint, laterTimes } from './laterTimes.js';

const MINUTE = 60_000;
// The Mail server accepts a snooze less than 365 days ahead.
const LIMIT = 365 * 24 * 60 * MINUTE;

export function localLaterTime(at) {
  const date = new Date(at);
  return new Date(at - date.getTimezoneOffset() * MINUTE).toISOString().slice(0, 16);
}

export function parseLaterTime(value, now = Date.now()) {
  const date = new Date(value);
  const at = date.getTime();
  // Comparing the local value also catches a time that disappears when the clocks go forward.
  return at > now && at < now + LIMIT && localLaterTime(at) === value ? at : null;
}

export function mailLaterEntries(state, anchor, schedule) {
  return [
    ...laterTimes().map(({ label, at }, index) => ({
      label, note: laterHint(at), icon: 'later',
      ...(index === 1 ? { key: shortcutLabelOf(state?.shortcuts, 'later') } : {}),
      act: () => schedule(at),
    })),
    { label: 'Choose date and time…', icon: 'calendar', act: () => openMailLaterDate(anchor, schedule) },
  ];
}

export function openMailLaterDate(anchor, schedule) {
  if (document.querySelector('.mail-later-date')) return;
  const dialog = document.createElement('dialog');
  dialog.className = 'ai-dialog mail-later-date';
  dialog.setAttribute('aria-labelledby', 'mail-later-date-title');
  dialog.innerHTML = `
    <form class="ai-dialog-inner">
      <h2 id="mail-later-date-title">When should this mail come back?</h2>
      <div class="ai-section">
        <label for="mail-later-time">Date and time</label>
        <input id="mail-later-time" type="datetime-local" required autofocus aria-describedby="mail-later-date-error">
        <p class="ai-problem" id="mail-later-date-error" role="alert"></p>
      </div>
      <div class="mail-later-date-buttons">
        <button type="button" class="btn" data-cancel>Cancel</button>
        <button type="submit" class="btn is-first">Put off</button>
      </div>
    </form>`;
  const input = dialog.querySelector('input');
  const error = dialog.querySelector('[role="alert"]');
  input.value = localLaterTime(laterTimes()[1].at);
  dialog.addEventListener('keydown', (event) => event.stopPropagation());
  dialog.addEventListener('close', () => {
    dialog.remove();
    if (anchor.isConnected) anchor.focus({ preventScroll: true });
  });
  dialog.querySelector('[data-cancel]').addEventListener('click', () => dialog.close());
  input.addEventListener('input', () => {
    error.textContent = '';
    input.removeAttribute('aria-invalid');
  });
  dialog.querySelector('form').addEventListener('submit', (event) => {
    event.preventDefault();
    const at = parseLaterTime(input.value);
    if (at === null) {
      input.setAttribute('aria-invalid', 'true');
      error.textContent = 'Choose a future time less than a year away.';
      input.focus();
      return;
    }
    dialog.close();
    schedule(at);
  });
  document.body.append(dialog);
  dialog.showModal();
}
