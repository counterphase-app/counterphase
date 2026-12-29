/**
 * The "Choose…" window for the notes folder: the folders inside one folder, a way up, and a pick. Only the person opens
 * it: its buttons have no `data-action`, so no agent can press them, and the list comes from a route that is theirs alone.
 */
import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';

/** @param {(path?: string) => Promise<any>} list  @returns {Promise<string>} The picked folder, or ''. */
export function chooseFolder(list) {
  const dialog = document.createElement('dialog');
  dialog.className = 'ai-dialog';
  dialog.setAttribute('aria-labelledby', 'folder-choose-title');
  dialog.innerHTML = `
    <div class="ai-dialog-inner">
      <div class="ai-dialog-head"><h2 id="folder-choose-title">Choose a notes folder</h2></div>
      <p class="folder-choose-path" role="status"></p>
      <ul class="folder-choose-list" aria-label="Folders"></ul>
      <div class="keep-dialog-buttons">
        <button type="button" class="btn" data-folder-up>Up</button>
        <button type="button" class="btn" data-folder-cancel>Cancel</button>
        <button type="button" class="btn is-first" data-folder-pick>Choose this folder</button>
      </div>
    </div>`;
  const find = (css) => /** @type {HTMLButtonElement} */ (dialog.querySelector(css));
  let shown = null;
  let round = 0;

  async function show(path) {
    const mine = ++round;
    let next;
    try {
      next = await list(path);
    } catch (err) {
      find('.folder-choose-path').textContent = err?.message || 'Counterphase can’t open that folder.';
      return;
    }
    if (mine !== round) return;
    shown = next;
    find('.folder-choose-path').textContent = next.isMore ? `${next.path} (only the first folders are shown)` : next.path;
    find('.folder-choose-list').innerHTML = next.folders.length
      ? next.folders.map((folder, index) => `<li><button type="button" class="link" data-folder="${index}">${iconSvg('folder', 15)}<span>${escapeHtml(folder.name)}</span></button></li>`).join('')
      : '<li>No folders in here.</li>';
    find('[data-folder-up]').disabled = !next.parent;
    find('[data-folder-pick]').disabled = false;
  }

  return new Promise((resolve) => {
    let picked = '';
    dialog.addEventListener('keydown', (event) => event.stopPropagation());
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(picked);
    }, { once: true });
    dialog.addEventListener('click', (event) => {
      const button = /** @type {Element} */ (event.target).closest('button');
      if (!button) return;
      if (button.hasAttribute('data-folder')) void show(shown.folders[Number(button.getAttribute('data-folder'))].path);
      else if (button.hasAttribute('data-folder-up')) void show(shown.parent);
      else {
        if (button.hasAttribute('data-folder-pick') && event.isTrusted) picked = shown?.path || '';
        dialog.close();
      }
    });
    find('[data-folder-pick]').disabled = true;
    document.body.append(dialog);
    dialog.showModal();
    find('[data-folder-cancel]').focus();
    void show();
  });
}
