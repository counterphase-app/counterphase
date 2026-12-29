/** The questions before something that a person would not want by accident. */
import { PHONE_APP_AVAILABLE } from '../../shared/release.js';
import { escapeHtml } from '../../shared/html.js';
import { renderLook } from './views.js';

/**
 * @param {{ title: string, body: string, confirm: string, words?: string, offersExport?: boolean, isDanger?: boolean }} question   `body` is HTML.
 *   With `words` the button works only after the person typed them
 * @param {{ confirm: (typed: string) => Promise<void>, exportAll: () => Promise<string> }} work
 */
function ask({ title, body, confirm, words, offersExport, isDanger }, { confirm: go, exportAll }) {
  if (document.querySelector('.ai-dialog')) return;
  const dialog = document.createElement('dialog');
  dialog.className = 'ai-dialog keep-dialog';
  dialog.setAttribute('aria-labelledby', 'keep-dialog-title');
  dialog.innerHTML = `
    <form class="ai-dialog-inner" method="dialog">
      <div class="ai-dialog-head"><h2 id="keep-dialog-title">${escapeHtml(title)}</h2></div>
      ${body}
      ${offersExport ? `<div class="ai-row keep-export"><span>Keep a copy of everything first.</span><button type="button" class="btn" id="keep-export">Export everything</button></div>` : ''}
      ${words ? `<label class="keep-words"><span>Type “${escapeHtml(words)}” to go on.</span><input id="keep-words" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" /></label>` : ''}
      <p class="ai-dim" id="keep-dialog-note" role="status" hidden></p>
      <div class="keep-dialog-buttons"><button type="button" class="btn" id="keep-cancel">Cancel</button>
        <button type="submit" class="btn is-first ${isDanger ? 'is-danger' : ''}" id="keep-confirm" ${words ? 'disabled' : ''}>${escapeHtml(confirm)}</button></div>
    </form>`;
  const find = (id) => /** @type {any} */ (dialog.querySelector(`#${id}`));
  const typed = () => find('keep-words')?.value.trim().toLowerCase() || '';
  const say = (text, isProblem = false) => Object.assign(find('keep-dialog-note'), { textContent: text, hidden: !text, className: isProblem ? 'ai-problem' : 'ai-dim' });
  let isBusy = false;

  async function run(button, work) {
    if (isBusy) return;
    isBusy = true;
    button.disabled = true;
    try {
      say((await work()) || '');
    } catch (err) {
      say(err.message, true);
    }
    isBusy = false;
    button.disabled = button.id === 'keep-confirm' && Boolean(words) && typed() !== words;
  }

  dialog.addEventListener('keydown', (event) => event.stopPropagation());
  dialog.addEventListener('close', () => dialog.remove());
  dialog.addEventListener('input', () => {
    if (words) find('keep-confirm').disabled = typed() !== words;
  });
  dialog.addEventListener('click', (event) => {
    const target = /** @type {HTMLElement} */ (event.target);
    if (target === dialog || target.id === 'keep-cancel') dialog.close();
    else if (target.id === 'keep-export') void run(target, exportAll);
  });
  dialog.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!find('keep-confirm').disabled) void run(find('keep-confirm'), async () => {
      await go(typed());
      dialog.close();
    });
  });
  document.body.append(dialog);
  dialog.showModal();
  // Never start on the button that does it.
  (find('keep-words') || find('keep-cancel')).focus();
}

export const askRestore = (look, work) => ask({ title: 'Restore this backup?', body: renderLook(look), confirm: 'Restore backup' }, work);
export const askClearHistory = (work) => ask({
  title: 'Clear history?', confirm: 'Clear history', isDanger: true,
  body: '<p>This permanently clears your Counterphase activity history, including its backup copies.</p><p class="ai-dim">What is in Saved stays there. What Counterphase learnt stays too; you can forget that under Your algorithm &amp; you.</p>',
}, work);
export const askClearSaved = (count, work) => ask({
  title: 'Clear Saved?', confirm: 'Clear Saved', isDanger: true, offersExport: true,
  body: `<p>${count === 1 ? 'One item goes' : `All ${count} items go`} out of Saved. You can undo it under Recently changed for 30 days. After that, what is old leaves Counterphase.</p>`,
}, work);
export const askForgetChange = (title, work) => ask({
  title: 'Permanently delete this item?', confirm: 'Delete permanently', isDanger: true,
  body: `<p>${title ? `“${escapeHtml(title)}” will be deleted` : 'The item will be deleted'} from Counterphase and its backups. This cannot be undone.</p>`,
}, work);
export const askDeleteAll = (work) => ask({
  title: 'Delete all data?', confirm: 'Delete all data', isDanger: true, offersExport: true, words: 'delete everything',
  body: `<p>This permanently deletes your Counterphase data and backups on this computer. It removes ${PHONE_APP_AVAILABLE ? 'account sign-ins, connected agents and phone pairings' : 'account sign-ins and connected agents'}. This cannot be undone.</p>
    <p>Your mailboxes and calendars stay exactly as they are.</p>`,
}, work);
