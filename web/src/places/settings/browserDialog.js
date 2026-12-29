/** "Remember this browser" in `counterphase serve`. Off until the person chooses it. */
import { runIt } from '../../shared/reopen.js';
import { forgetBrowsers, REMEMBER_API, rememberBrowser } from '../../adapter/rememberedBrowser.js';
import { escapeHtml } from '../../shared/html.js';

/** @param {{ count: number, isRemembered: boolean, days: number }} status */
export function renderBrowserStatus({ count, isRemembered, days }, openCommand = null) {
  return `
    <p role="status">${
      isRemembered
        ? `This browser is remembered. A bookmark of this page opens Counterphase while it runs, for up to ${days} days.`
        : `This browser is not remembered. Each time you come back you need a new link: ask your agent, or ${escapeHtml(runIt(openCommand))}`
    }</p>
    ${
      isRemembered
        ? ''
        : `<p class="ai-dim">If you turn this on, a bookmark of this page works for ${days} days. Anyone who can use this browser can then read what is in Counterphase, including mail.</p>
           <p><strong>Only do this on a computer that nobody else has an account on.</strong></p>
           <div><button type="button" class="primary-pill" id="browser-remember">Remember this browser</button></div>`
    }
    ${
      count
        ? `<div class="ai-row"><span class="ai-dim">${count} ${count === 1 ? 'browser is' : 'browsers are'} remembered. Pages that are open now keep working until you close them.</span>
             <button type="button" class="pill-btn compact" id="browser-forget">Forget remembered browsers</button></div>`
        : ''
    }
  `;
}

/** @param {{ call: (path: string, payload?: unknown) => Promise<any> }} options */
export async function openBrowserDialog({ call, openCommand }) {
  if (document.querySelector('.ai-dialog')) return;
  const dialog = document.createElement('dialog');
  dialog.className = 'ai-dialog';
  dialog.setAttribute('aria-labelledby', 'browser-dialog-title');
  dialog.innerHTML = `
    <div class="ai-dialog-inner">
      <div class="ai-dialog-head"><h2 id="browser-dialog-title">This browser</h2><button type="button" class="text-btn" id="browser-close">Close</button></div>
      <div id="browser-content" class="ai-section"><p class="ai-dim">Loading…</p></div>
    </div>`;
  const content = dialog.querySelector('#browser-content');
  dialog.addEventListener('keydown', (event) => event.stopPropagation());
  dialog.addEventListener('close', () => dialog.remove());

  async function show(action) {
    let problem = '';
    try {
      await action?.();
    } catch (err) {
      problem = err.message;
    }
    try {
      content.innerHTML = renderBrowserStatus(await call(REMEMBER_API.status), openCommand);
    } catch (err) {
      problem ||= err.message;
    }
    if (problem) content.insertAdjacentHTML('afterbegin', `<p class="ai-problem" role="alert">${escapeHtml(problem)}</p>`);
    if (action) dialog.querySelector('#browser-close').focus();
  }

  dialog.addEventListener('click', (event) => {
    if (event.target === dialog || event.target.id === 'browser-close') dialog.close();
    else if (event.target.id === 'browser-remember') void show(() => rememberBrowser({ call }));
    else if (event.target.id === 'browser-forget') void show(() => forgetBrowsers({ call }));
  });
  document.body.append(dialog);
  dialog.showModal();
  await show();
}
