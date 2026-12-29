/** The log of what Counterphase changed in the mailboxes. A dialog of its own, like those of the accounts. */
import { escapeHtml } from '../../shared/html.js';
import { mailTime } from './list.js';

const STATES = { waiting: 'Waiting for mailbox', sending: 'Updating mailbox', refused: 'Refused', undone: 'Undone' };

/** @param {{ changes: { n: number, at: number, label: string, account: string, state: string, message?: string, canUndo?: boolean }[] }} log */
export function renderMailChanges({ changes }) {
  if (!changes.length) return '<p class="ai-dim">Nothing yet. What you archive, move, delete or mark in Mail shows here.</p>';
  return `
    <p class="ai-dim">Counterphase never deletes a mail for good. You can undo a change for 30 days.</p>
    <ul class="mail-log">
      ${changes.map(({ n, at, label, account, state, message, canUndo }) => `
        <li>
          <span><b>${escapeHtml(label)}</b><em>${escapeHtml([mailTime(at, new Date(), true), account, STATES[state], message].filter(Boolean).join(' · '))}</em></span>
          ${canUndo ? `<button type="button" class="pill-btn compact" data-undo="${n}" aria-label="Undo: ${escapeHtml(label)}">Undo</button>` : ''}
        </li>`).join('')}
    </ul>`;
}

/** @param {{ call: (path: string, payload?: unknown) => Promise<any>, onChange: () => void }} options */
export async function openMailChanges({ call, onChange }) {
  if (document.querySelector('.ai-dialog')) return;
  const dialog = document.createElement('dialog');
  dialog.className = 'ai-dialog';
  dialog.setAttribute('aria-labelledby', 'mail-log-title');
  dialog.innerHTML = `
    <div class="ai-dialog-inner">
      <div class="ai-dialog-head"><h2 id="mail-log-title">Changes made to your mailbox</h2><button type="button" class="text-btn" data-close>Close</button></div>
      <div class="ai-section" data-log><p class="ai-dim">Loading…</p></div>
    </div>`;
  const content = dialog.querySelector('[data-log]');
  async function show(problem = '') {
    try {
      content.innerHTML = renderMailChanges(await call('/api/mail/changes'));
    } catch (err) {
      problem ||= err.message;
    }
    if (problem) content.insertAdjacentHTML('afterbegin', `<p class="ai-problem" role="alert">${escapeHtml(problem)}</p>`);
  }
  dialog.addEventListener('keydown', (event) => event.stopPropagation());
  dialog.addEventListener('close', () => dialog.remove());
  dialog.addEventListener('click', async (event) => {
    if (event.target === dialog || event.target.closest('[data-close]')) return dialog.close();
    const button = event.target.closest('[data-undo]');
    if (!button) return;
    button.disabled = true;
    const problem = await call('/api/mail/undo', { n: Number(button.dataset.undo) }).then((answer) => (answer.state === 'refused' ? answer.message : ''), (err) => err.message);
    await show(problem);
    onChange();
    dialog.querySelector('[data-close]').focus();
  });
  document.body.append(dialog);
  dialog.showModal();
  await show();
}
