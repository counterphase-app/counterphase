/** The question before an account or a source goes: what it takes, what stays, and that there is no way back. */
import { escapeHtml } from '../../shared/html.js';

const NOUNS = {
  mail: ['mail', 'mails'], calendar: ['event', 'events'], social: ['post', 'posts'], x: ['post', 'posts'], podcast: ['episode', 'episodes'],
  todoist: ['task', 'tasks'], 'apple-reminders': ['reminder', 'reminders'],
};
const ELSEWHERE = {
  mail: 'Nothing is deleted from your mailbox.', calendar: 'Nothing is deleted from your calendar.', x: 'Nothing changes in your X account.',
  todoist: 'Nothing is deleted from Todoist.', 'apple-reminders': 'Nothing is deleted from Apple Reminders.',
};
const ACCOUNTS = ['mail', 'calendar', 'x'];

/** What goes, in words. Exported for tests. @param {{ type: string, items: number }} what */
export function removalText({ type, items }) {
  const [one, many] = NOUNS[type] || ['item', 'items'];
  const thing = ACCOUNTS.includes(type) ? 'this account' : type === 'todoist' || type === 'apple-reminders' ? 'this task app' : 'this source';
  const what = items ? ` and its ${items.toLocaleString('en-GB')} ${items === 1 ? one : many}` : '';
  return `Removes ${thing}${what} from Counterphase on this device.${ELSEWHERE[type] ? ` ${ELSEWHERE[type]}` : ''}`;
}

/** What of it is theirs, in words. @param {{ saved?: number, noted?: number, highlighted?: number, own?: number }} count */
function ownText({ own = 0 }) {
  if (!own) return 'What you saved or wrote stays in Library.';
  return `${own === 1 ? '1 item that you saved, highlighted or wrote a note on stays' : `${own.toLocaleString('en-GB')} items that you saved, highlighted or wrote notes on stay`} in Library, with the title and your own words.`;
}

/**
 * @param {{ label: string, type: string, count: { items: number, own?: number }, hasOwn?: boolean }} what   Without `hasOwn` nothing of it can be saved or noted
 * @param {(choice: { withOwn: boolean, fromBackups: boolean }) => Promise<unknown>} remove   What it throws is shown, and the question stays
 * @returns {Promise<boolean>} whether it was removed
 */
export function askRemoval({ label, type, count, hasOwn = true }, remove) {
  return new Promise((resolve) => {
    const dialog = document.createElement('dialog');
    dialog.className = 'ai-dialog remove-dialog';
    dialog.setAttribute('aria-labelledby', 'remove-title');
    dialog.innerHTML = `
      <form class="ai-dialog-inner" method="dialog">
        <div class="ai-dialog-head"><h2 id="remove-title">Remove ${escapeHtml(label)}?</h2></div>
        <p>${escapeHtml(removalText({ type, items: count.items }))} You can’t undo this.</p>
        ${hasOwn ? `<p class="ai-dim">${escapeHtml(ownText(count))}</p>
        <label class="ai-check"><input type="checkbox" class="switch" role="switch" name="withOwn" /> <span>Also remove my saved items and notes from this account</span></label>` : ''}
        <p class="ai-dim">Backups made before today keep a copy until they are replaced.</p>
        <label class="ai-check"><input type="checkbox" class="switch" role="switch" name="fromBackups" /> <span>Remove from backups too</span></label>
        <p class="ai-problem" role="alert" hidden></p>
        <div class="keep-dialog-buttons"><button type="button" class="btn" data-remove-cancel>Cancel</button>
          <button type="submit" class="btn is-first is-danger">Remove</button></div>
      </form>`;
    const form = dialog.querySelector('form');
    const button = /** @type {HTMLButtonElement} */ (dialog.querySelector('[type="submit"]'));
    const problem = /** @type {HTMLElement} */ (dialog.querySelector('.ai-problem'));
    let isDone = false;
    dialog.addEventListener('keydown', (event) => event.stopPropagation());
    // While it works it stays, so that nobody thinks that it was cancelled.
    dialog.addEventListener('cancel', (event) => button.disabled && event.preventDefault());
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(isDone);
    });
    dialog.addEventListener('click', (event) => {
      const target = /** @type {HTMLElement} */ (event.target);
      if (!button.disabled && (target === dialog || target.closest('[data-remove-cancel]'))) dialog.close();
    });
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (button.disabled) return;
      const ticked = (name) => Boolean(/** @type {HTMLInputElement} */ (form.elements.namedItem(name))?.checked);
      button.disabled = true;
      button.textContent = 'Removing…';
      problem.hidden = true;
      try {
        await remove({ withOwn: ticked('withOwn'), fromBackups: ticked('fromBackups') });
        isDone = true;
        dialog.close();
      } catch (err) {
        problem.textContent = err?.message || 'That could not be removed. Try again.';
        problem.hidden = false;
        button.disabled = false;
        button.textContent = 'Remove';
      }
    });
    document.body.append(dialog);
    dialog.showModal();
    /** @type {HTMLElement} */ (dialog.querySelector('[data-remove-cancel]')).focus();
  });
}
